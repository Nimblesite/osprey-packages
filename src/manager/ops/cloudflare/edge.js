// Implements [PACKAGE-HOSTED-EDGE] and [PLAN-ROLLOUT-EDGE]: transport only, no package policy.
// Cloud Run routes by Host, so the Worker fetches the run.app origin (the runtime sets
// Host to it) and carries the public hostname in X-Edge-Host. Both edge headers are
// overwritten, never appended, so a client cannot supply or duplicate them; the API
// checks X-Edge-Secret before it trusts X-Edge-Host. TLS floor, anonymous edge cache
// (caches.default) and per-IP rate limit live here, not in zone rules, so the registry
// never touches anything else in a shared zone.
const TLS_FLOOR = new Set(["TLSv1.2", "TLSv1.3"]);

const RELEASE_CACHE_CONTROL = "public, max-age=0, s-maxage=300, must-revalidate";

function cacheKeyFor(request, env, releaseRead) {
  const url = new URL(request.url);
  const origin = request.headers.get("Origin");
  const webOrigin = env.WEBSITE_ORIGIN && origin === env.WEBSITE_ORIGIN ? "1" : "0";
  url.searchParams.set("__cf_web_origin", webOrigin);
  // [PACKAGE-HOSTED-EDGE] Rotate the release key while keeping digest-prefix purges usable.
  if (releaseRead) url.searchParams.set("__cf_release_cache", "2");
  return new Request(url.toString(), { method: "GET" });
}

function isPublicResponse(response) {
  if (response.headers.has("Set-Cookie")) return false;
  const cc = (response.headers.get("Cache-Control") ?? "").toLowerCase();
  return cc.includes("public") && !cc.includes("no-store") && !cc.includes("private");
}

function withHeaders(response, mutate, body = response.body) {
  const headers = new Headers(response.headers);
  mutate(headers);
  return new Response(body, { status: response.status, statusText: response.statusText, headers });
}

function revalidateRelease(response) {
  if (![200, 304].includes(response.status) || !isPublicResponse(response)) return response;
  return withHeaders(response, (h) => h.set("Cache-Control", RELEASE_CACHE_CONTROL));
}

// [PACKAGE-HOSTED-EDGE] The stored copy carries the API's own Cache-Control, and every hit is answered with it:
// the zone's Browser Cache TTL would otherwise stretch max-age to hours on served hits, hiding new versions (#156).
const ORIGIN_CACHE_CONTROL = "X-Origin-Cache-Control";

function stored(response) {
  return withHeaders(response, (h) => h.set(ORIGIN_CACHE_CONTROL, response.headers.get("Cache-Control") ?? ""), response.clone().body);
}

function served(hit) {
  const original = hit.headers.get(ORIGIN_CACHE_CONTROL);
  if (original === null) return hit;
  return withHeaders(hit, (h) => { h.delete(ORIGIN_CACHE_CONTROL); h.set("Cache-Control", original); });
}

// The website must read a 429 to show its retry message, so only its own Origin gets CORS and Retry-After.
function rateLimited(request, env) {
  const headers = new Headers({ "Retry-After": "10", Vary: "Origin" });
  if (env.WEBSITE_ORIGIN && request.headers.get("Origin") === env.WEBSITE_ORIGIN) {
    headers.set("Access-Control-Allow-Origin", env.WEBSITE_ORIGIN);
    headers.set("Access-Control-Allow-Credentials", "true");
    headers.set("Access-Control-Expose-Headers", "Retry-After");
  }
  return new Response("rate limited\n", { status: 429, headers });
}

function allowed(request, env) {
  return env.LIMITER.limit({ key: request.headers.get("CF-Connecting-IP") ?? "unknown" });
}

// #218: dynamic console pages (package settings/release and publisher settings/new-package) exist before
// any public release, so the catalog cannot decide their status. Answer the Pages shell with 200, unindexed, no API call.
const CONSOLE_PAGE = /^(?:\/packages\/@[a-z0-9-]{1,39}\/[a-z0-9-]{1,63}\/(?:settings|release)|\/publishers\/[a-z0-9-]{1,39}\/(?:settings|packages\/new))\/?$/;

async function websiteShell(request, env, status, extra) {
  const shell = await fetch(new URL("/404.html", env.WEBSITE_ORIGIN), { method: request.method, redirect: "manual" }).catch(() => null);
  const mediaType = shell?.headers.get("Content-Type")?.split(";")[0].trim().toLowerCase();
  if (shell?.status !== 200 || mediaType !== "text/html") {
    await shell?.body?.cancel().catch(() => {});
    return new Response(null, { status: 503, headers: { "Cache-Control": "no-store" } });
  }
  const headers = new Headers(shell.headers);
  headers.set("Cache-Control", "no-store");
  extra(headers);
  return new Response(request.method === "HEAD" ? null : shell.body, { status, headers });
}

// [PACKAGE-HOSTED-ROUTES-CATALOG] Keep the Pages shell and take the navigation status
// from the public package lookup. The lookup carries only the Worker-issued origin headers.
async function websitePackage(request, url, env) {
  if (CONSOLE_PAGE.test(url.pathname) && ["GET", "HEAD"].includes(request.method)) {
    return websiteShell(request, env, 200, (h) => h.set("X-Robots-Tag", "noindex"));
  }
  const match = /^\/packages\/(@[a-z0-9-]{1,39}\/[a-z0-9-]{1,63})(?:\/(?:versions(?:\/e\d+\.r\d+\/docs(?:\/[A-Za-z0-9._/-]{0,200})?)?|docs(?:\/[A-Za-z0-9._/-]{0,200})?))?\/?$/.exec(url.pathname);
  if (!match || url.pathname.includes("..") || !["GET", "HEAD"].includes(request.method)) return fetch(request);

  if (!(await allowed(request, env)).success) return rateLimited(request, env);
  const lookup = await fetch(`https://${env.RUN_HOST}/v1/packages/${match[1]}`, {
    method: "GET",
    headers: { "X-Edge-Secret": env.EDGE_SECRET, "X-Edge-Host": env.API_HOST },
    redirect: "manual",
  }).catch(() => null);
  await lookup?.body?.cancel().catch(() => {});

  const status = lookup?.status === 200 ? 200 : lookup?.status === 404 ? 404 : 503;
  return websiteShell(request, env, status, () => {});
}

// [PACKAGE-HOSTED-EDGE] (#206) Every edge answer pins HTTPS for two years, so a network attacker cannot strip TLS
// from a returning visitor's sign-in or publish console. No includeSubDomains: the registry owns no zone-wide policy.
const HSTS = "max-age=63072000";

// (#245) Terraform binds EDGE_REVISION to this file's SHA-256, and every answer carries it, so the deploy can see
// when the live Worker is not the one on main: the Worker ships only through `terraform apply`.
function pinned(response, env) {
  return withHeaders(response, (h) => {
    h.set("Strict-Transport-Security", HSTS);
    if (env.EDGE_REVISION) h.set("X-Edge-Revision", env.EDGE_REVISION);
  });
}

export default {
  async fetch(request, env, ctx) {
    return pinned(await route(request, env, ctx), env);
  },
};

async function route(request, env, ctx) {
  const url = new URL(request.url);
  if (url.protocol !== "https:") {
    url.protocol = "https:";
    return Response.redirect(url.href, 308);
  }
  if (!TLS_FLOOR.has(request.cf?.tlsVersion)) return new Response("TLS 1.2 or later required\n", { status: 426 });
  if (url.hostname === env.WEBSITE_ALIAS) {
    if (!["GET", "HEAD"].includes(request.method)) return new Response(null, { status: 405, headers: { Allow: "GET, HEAD" } });
    return Response.redirect(env.WEBSITE_ORIGIN + url.pathname + url.search, 308);
  }
  if (url.origin === env.WEBSITE_ORIGIN) return websitePackage(request, url, env);
  // [PACKAGE-HOSTED-API-DOCS] (#162) The content host is cookieless: strip Cookie before the origin
  // and let cookied GETs hit the edge cache; Authorization stays unstripped and uncached.
  // Fail closed if CONTENT_HOST is absent while API_HOST is known: every other host reaching this path is content.
  const contentHost = env.CONTENT_HOST
    ? url.hostname === env.CONTENT_HOST
    : Boolean(env.API_HOST && url.hostname !== env.API_HOST);
  const hasCreds = (!contentHost && request.headers.has("Cookie")) || request.headers.has("Authorization");
  const foreignOrigin = request.headers.has("Origin") && request.headers.get("Origin") !== env.WEBSITE_ORIGIN;
  const cacheableReq = request.method === "GET" && !hasCreds && !foreignOrigin;
  const cache = typeof caches !== "undefined" ? caches.default : null;
  const releaseRead = request.method === "GET" && url.pathname.startsWith("/v1/releases/");
  const cacheKey = cacheableReq && cache ? cacheKeyFor(request, env, releaseRead) : null;
  if (cacheKey) {
    const hit = await cache.match(cacheKey);
    if (hit && (!releaseRead || hit.headers.get(ORIGIN_CACHE_CONTROL) === RELEASE_CACHE_CONTROL)) return served(hit);
  }
  if (!(await allowed(request, env)).success) return rateLimited(request, env);
  const headers = new Headers(request.headers);
  if (contentHost) headers.delete("Cookie");
  headers.set("X-Edge-Secret", env.EDGE_SECRET);
  headers.set("X-Edge-Host", url.hostname);
  url.hostname = env.RUN_HOST;
  const origin = await fetch(url, { method: request.method, headers, body: request.body, redirect: "manual" });
  const response = releaseRead ? revalidateRelease(origin) : origin;
  if (cacheKey && response.status === 200 && isPublicResponse(response)) {
    const put = cache.put(cacheKey, stored(response));
    if (ctx?.waitUntil) ctx.waitUntil(put); else await put;
  }
  return response;
}
