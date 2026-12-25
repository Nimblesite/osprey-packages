// Exercises src/manager/ops/cloudflare/edge.js cache safety, rate-limit order and header overwrite
// [PACKAGE-HOSTED-EDGE] [PLAN-ROLLOUT-EDGE].
import assert from 'node:assert/strict';
import worker from '../../src/manager/ops/cloudflare/edge.js';

const store = new Map();
const expiresAt = new Map();
let cacheTime = 0;
globalThis.caches = {
  default: {
    async match(req) {
      if (cacheTime >= (expiresAt.get(req.url) ?? Infinity)) return undefined;
      const hit = store.get(req.url)?.clone();
      if (!hit) return undefined;
      // The zone's Browser Cache TTL (4 h) rewrites max-age on what the cache serves, as production does (#156).
      const headers = new Headers(hit.headers);
      headers.set('Cache-Control', (headers.get('Cache-Control') ?? '').replace(/max-age=\d+/u, 'max-age=14400'));
      return new Response(hit.body, { status: hit.status, headers });
    },
    async put(req, res) {
      const ttl = /(?:^|,\s*)s-maxage=(\d+)/u.exec(res.headers.get('Cache-Control') ?? '');
      expiresAt.set(req.url, ttl ? cacheTime + Number(ttl[1]) : Infinity);
      store.set(req.url, res.clone());
    },
  },
};

let originHits = 0;
let lastOriginHeaders = null;
let nextOriginResponse = () => new Response('{"packages":[]}', {
  status: 200, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=60, s-maxage=300' },
});
globalThis.fetch = async (_url, init) => {
  originHits += 1;
  lastOriginHeaders = init.headers;
  return nextOriginResponse();
};

let allowLimit = true;
const env = {
  WEBSITE_ALIAS: 'package.ospreylang.dev',
  RUN_HOST: 'api.run.app',
  WEBSITE_ORIGIN: 'https://packages.ospreylang.dev',
  CONTENT_HOST: 'packages-content.ospreylang.dev',
  EDGE_SECRET: 's'.repeat(64),
  LIMITER: { async limit() { return { success: allowLimit }; } },
};
const ctx = { waitUntil(p) { return p; } };
const req = (url, headers = {}, tls = 'TLSv1.3') => Object.assign(new Request(url, { headers }), { cf: { tlsVersion: tls } });
// A read the website makes with its Origin; the worker must answer it 200.
const websiteRead = async path => {
  const res = await worker.fetch(req('https://packages-api.ospreylang.dev' + path, { Origin: env.WEBSITE_ORIGIN }), env, ctx);
  assert.equal(res.status, 200);
  return res;
};

// 1. HTTP redirect and TLS floor
assert.equal((await worker.fetch(req('http://packages-api.ospreylang.dev/v1/packages'), env, ctx)).status, 308);
assert.equal((await worker.fetch(req('https://packages-api.ospreylang.dev/v1/packages', {}, 'TLSv1.1'), env, ctx)).status, 426);
// #206: every edge answer pins HTTPS, whatever path produced it.
const HSTS = 'max-age=63072000';
const plainSite = await worker.fetch(req(env.WEBSITE_ORIGIN.replace('https:', 'http:') + '/docs/'), env, ctx);
assert.equal(plainSite.status, 308);
assert.equal(plainSite.headers.get('location'), env.WEBSITE_ORIGIN + '/docs/');
for (const [url, tls] of [['http://packages-api.ospreylang.dev/v1/packages', 'TLSv1.3'], ['https://packages-api.ospreylang.dev/v1/packages', 'TLSv1.1']]) {
  assert.equal((await worker.fetch(req(url, {}, tls), env, ctx)).headers.get('Strict-Transport-Security'), HSTS);
}
// #245: every answer names the Worker's revision once Terraform binds it, and none before.
const revised = { ...env, EDGE_REVISION: 'a'.repeat(64) };
const uncached = { Authorization: 'Bearer probe' };
for (const [url, tls, status] of [['http://packages-api.ospreylang.dev/v1/packages', 'TLSv1.3', 308], ['https://packages-api.ospreylang.dev/v1/packages', 'TLSv1.1', 426], ['https://packages-api.ospreylang.dev/v1/revision-probe', 'TLSv1.3', 200], ['https://package.ospreylang.dev/docs/', 'TLSv1.3', 308]]) {
  const unbound = await worker.fetch(req(url, uncached, tls), env, ctx);
  const bound = await worker.fetch(req(url, uncached, tls), revised, ctx);
  assert.equal(unbound.status, status);
  assert.equal(unbound.headers.has('X-Edge-Revision'), false);
  assert.equal(bound.status, status);
  assert.equal(bound.headers.get('X-Edge-Revision'), revised.EDGE_REVISION);
  assert.equal(bound.headers.get('Strict-Transport-Security'), HSTS);
}
originHits = 0;

for (const path of ['/', '/release/?from=home', '//another.example/path']) {
  const res = await worker.fetch(req('https://' + env.WEBSITE_ALIAS + path), env, ctx);
  assert.equal(res.status, 308);
  assert.equal(res.headers.get('location'), env.WEBSITE_ORIGIN + path);
}
assert.equal(originHits, 0);

// 2. Anonymous GET caches on miss, hits before rate limiter, and overwrites spoofed edge headers
const first = await worker.fetch(req('https://packages-api.ospreylang.dev/v1/packages', {
  'X-Edge-Secret': 'spoof', 'X-Edge-Host': 'evil.example',
}), env, ctx);
assert.equal(first.status, 200);
assert.equal(originHits, 1);
assert.equal(lastOriginHeaders.get('X-Edge-Secret'), env.EDGE_SECRET);
assert.equal(lastOriginHeaders.get('X-Edge-Host'), 'packages-api.ospreylang.dev');

allowLimit = false;
const cached = await worker.fetch(req('https://packages-api.ospreylang.dev/v1/packages'), env, ctx);
assert.equal(cached.status, 200);
assert.equal(first.headers.get('Strict-Transport-Security'), HSTS);
assert.equal(cached.headers.get('Strict-Transport-Security'), HSTS);
// A hit reaches the browser with the API's own browser lifetime, never the zone's 4-hour override, so an approved
// version is not hidden in a visitor's browser for hours (#156); the stored copy's bookkeeping header never leaks.
assert.equal(first.headers.get('Cache-Control'), 'public, max-age=60, s-maxage=300');
assert.equal(cached.headers.get('Cache-Control'), 'public, max-age=60, s-maxage=300');
assert.equal(cached.headers.get('X-Origin-Cache-Control'), null);
assert.equal(first.headers.get('X-Origin-Cache-Control'), null);
assert.equal(originHits, 1, 'cached anonymous GET must not hit origin or rate limiter');
// A rate-limited website read is a 429 the browser can read: CORS for the website only, Retry-After exposed.
const limitedHits = originHits;
for (const [path, origin, readable] of [['/v1/auth/session', env.WEBSITE_ORIGIN, true], ['/v1/packages?q=x', env.WEBSITE_ORIGIN, true],
  ['/v1/auth/session', 'https://evil.example', false], ['/v1/auth/session', null, false]]) {
  const limited = await worker.fetch(req('https://packages-api.ospreylang.dev' + path, origin ? { Origin: origin, Cookie: 'a=b' } : { Cookie: 'a=b' }), env, ctx);
  assert.equal(limited.status, 429);
  assert.equal(limited.headers.get('Retry-After'), '10');
  assert.equal(limited.headers.get('Access-Control-Allow-Origin'), readable ? env.WEBSITE_ORIGIN : null, `${path} ${origin}`);
  assert.equal(limited.headers.get('Access-Control-Expose-Headers'), readable ? 'Retry-After' : null);
  assert.equal(limited.headers.get('Access-Control-Allow-Credentials'), readable ? 'true' : null);
  assert.equal(limited.headers.get('Vary'), 'Origin');
}
assert.equal(originHits, limitedHits, 'a rate-limited request never reaches the origin');
allowLimit = true;

// 3. Website Origin uses a separate cache key from non-Origin
const corsHit = await websiteRead('/v1/packages');
assert.equal(originHits, 2);

async function assertApiForwardsCookie(targetEnv, message) {
  await worker.fetch(req('https://packages-api.ospreylang.dev/v1/packages', { Cookie: '__Host-registry=abc' }), targetEnv, ctx);
  assert.equal(lastOriginHeaders.get('Cookie'), '__Host-registry=abc', message);
}

// 4. Requests with Cookie or Authorization on the API host never read from or write to cache, and forward Cookie to origin
await assertApiForwardsCookie(env, 'API host must keep forwarding Cookie');
await worker.fetch(req('https://packages-api.ospreylang.dev/v1/packages', { Authorization: 'Bearer tok' }), env, ctx);
assert.equal(lastOriginHeaders.get('Authorization'), 'Bearer tok');
assert.equal(originHits, 4);

// 5. Responses with Set-Cookie or no-store are never stored in cache
nextOriginResponse = () => new Response('ok', {
  status: 200, headers: { 'Cache-Control': 'public, max-age=60', 'Set-Cookie': 'a=b' },
});
await worker.fetch(req('https://packages-api.ospreylang.dev/v1/set-cookie-test'), env, ctx);
assert.equal(store.size, 2, 'Set-Cookie response must never enter cache');

nextOriginResponse = () => new Response('err', {
  status: 503, headers: { 'Cache-Control': 'no-store' },
});
await worker.fetch(req('https://packages-api.ospreylang.dev/v1/unavailable-test'), env, ctx);
assert.equal(store.size, 2, '503/no-store response must never enter cache');

// 6. A signed-out session probe passes through as its origin's 200 {"authenticated":false}: never a 401 the
// browser logs as a failed request, and never cached although it is an anonymous 200 [PACKAGE-HOSTED-AUTH].
const before = originHits;
nextOriginResponse = () => new Response('{"authenticated":false}', {
  status: 200, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
});
const probe = await websiteRead('/v1/auth/session');
assert.equal(probe.headers.get('cache-control'), 'no-store');
assert.deepEqual(await probe.json(), { authenticated: false });
assert.equal(originHits, before + 1);
assert.equal(store.size, 2, 'a signed-out session probe must never enter cache');

// 6b. Public /v1/health answers 200 ok or 503 degraded and never enters edge cache (#251).
nextOriginResponse = () => new Response('{"status":"ok"}', {
  status: 200, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
});
const healthOk = await worker.fetch(req('https://packages-api.ospreylang.dev/v1/health'), env, ctx);
assert.equal(healthOk.status, 200);
assert.deepEqual(await healthOk.json(), { status: 'ok' });
assert.equal(store.size, 2, '200 no-store /v1/health must never enter edge cache');
nextOriginResponse = () => new Response('{"code":"registry.degraded","status":"degraded"}', {
  status: 503, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
});
const healthDown = await worker.fetch(req('https://packages-api.ospreylang.dev/v1/health'), env, ctx);
assert.equal(healthDown.status, 503);
assert.deepEqual(await healthDown.json(), { code: 'registry.degraded', status: 'degraded' });
assert.equal(store.size, 2, '503 no-store /v1/health must never enter edge cache');

// 7. Content-origin reads strip Cookie before the origin and serve cookied GETs from the edge cache (#104, #162);
// Authorization still bypasses cache and reaches the origin so it can be refused.
const docsUrl = `https://packages-content.ospreylang.dev/v1/releases/sha256:${'a'.repeat(64)}/docs/api/index.html`;
const docsCsp = "default-src 'none'; style-src 'self'; script-src 'self'";
nextOriginResponse = () => new Response('<html><body>docs</body></html>', {
  status: 200,
  headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'public, max-age=31536000, immutable', 'Content-Security-Policy': docsCsp },
});
const docsMiss = await worker.fetch(req(docsUrl, { 'X-Edge-Host': 'evil.example', Cookie: '__Host-registry=abc; theme=dark' }), env, ctx);
assert.equal(docsMiss.status, 200);
assert.equal(lastOriginHeaders.get('X-Edge-Host'), 'packages-content.ospreylang.dev');
assert.equal(lastOriginHeaders.get('Cookie'), null, 'edge must strip Cookie before content origin (#162)');
assert.equal(docsMiss.headers.get('content-security-policy'), docsCsp);
const docsHitsBeforeCache = originHits;
allowLimit = false;
const docsHit = await worker.fetch(req(docsUrl), env, ctx);
assert.equal(docsHit.status, 200);
assert.equal(originHits, docsHitsBeforeCache, 'cached content-origin docs must not hit origin');
const docsCookieHit = await worker.fetch(req(docsUrl, { Cookie: '__Host-registry=other' }), env, ctx);
assert.equal(docsCookieHit.status, 200);
assert.equal(originHits, docsHitsBeforeCache, 'cookied GET on content host must hit edge cache (#162)');
allowLimit = true;
await worker.fetch(req(docsUrl, { Authorization: 'Bearer tok', Cookie: '__Host-registry=abc' }), env, ctx);
assert.equal(originHits, docsHitsBeforeCache + 1, 'Authorization on content host must bypass cache');
assert.equal(lastOriginHeaders.get('Authorization'), 'Bearer tok');
assert.equal(lastOriginHeaders.get('Cookie'), null, 'edge must strip Cookie even when Authorization is present (#162)');
for (const [suffix, method] of [['/source', 'GET'], ['/license', 'GET'], ['/readme', 'GET'], ['/docs/api/index.html', 'HEAD']]) {
  const contentUrl = `https://packages-content.ospreylang.dev/v1/releases/sha256:${'c'.repeat(64)}${suffix}`;
  const contentReq = Object.assign(new Request(contentUrl, { method, headers: { Cookie: 'cf_clearance=xyz; __Host-registry=abc' } }), {
    cf: { tlsVersion: 'TLSv1.3' },
  });
  await worker.fetch(contentReq, env, ctx);
  assert.equal(lastOriginHeaders.get('Cookie'), null, `edge must strip Cookie on content ${method} ${suffix}`);
}
// #162: fail closed even when CONTENT_HOST is omitted (content-only Worker update with API_HOST set):
// any non-API host still strips Cookie and serves cookied GETs from cache, while API_HOST keeps Cookie.
const envNoContentHost = { ...env, API_HOST: 'packages-api.ospreylang.dev' };
delete envNoContentHost.CONTENT_HOST;
const fallbackDocsUrl = `https://packages-content.ospreylang.dev/v1/releases/sha256:${'d'.repeat(64)}/readme`;
await worker.fetch(req(fallbackDocsUrl, { Cookie: '__Host-registry=abc' }), envNoContentHost, ctx);
assert.equal(lastOriginHeaders.get('Cookie'), null, 'content host must strip Cookie even without CONTENT_HOST binding (#162)');
const fallbackHits = originHits;
allowLimit = false;
assert.equal((await worker.fetch(req(fallbackDocsUrl, { Cookie: '__Host-registry=other' }), envNoContentHost, ctx)).status, 200);
assert.equal(originHits, fallbackHits, 'cookied GET on content host must still hit edge cache without CONTENT_HOST (#162)');
allowLimit = true;
await assertApiForwardsCookie(envNoContentHost, 'API_HOST must still forward Cookie without CONTENT_HOST');

// [PACKAGE-HOSTED-EDGE] #141: old cache entries are isolated and new release hits expire before origin refusal.
const releaseUrl = `https://packages-api.ospreylang.dev/v1/releases/sha256:${'b'.repeat(64)}/source`;
const legacyPolicy = 'public, max-age=31536000, immutable';
const currentPolicy = 'public, max-age=0, s-maxage=300, must-revalidate';
for (const [web, headers] of [['0', {}], ['1', { Origin: env.WEBSITE_ORIGIN }]]) {
  const priorResponse = () => new Response('legacy bundle', { headers: { 'Cache-Control': legacyPolicy } });
  store.set(releaseUrl + '?__cf_web_origin=' + web, priorResponse());
  store.set(releaseUrl + '?__cf_web_origin=' + web + '&__cf_release_cache=2', priorResponse());
  nextOriginResponse = () => new Response('refused', { status: 503, headers: { 'Cache-Control': 'no-store' } });
  const priorRefusal = await worker.fetch(req(releaseUrl, headers), env, ctx);
  assert.equal(priorRefusal.status, 503, 'legacy cache policies must never serve a refused release');
  assert.equal(await priorRefusal.text(), 'refused');

  nextOriginResponse = () => new Response('checked bundle', { headers: { 'Cache-Control': legacyPolicy } });
  const admitted = await worker.fetch(req(releaseUrl, headers), env, ctx);
  assert.equal(admitted.status, 200);
  assert.equal(admitted.headers.get('Cache-Control'), currentPolicy);
  nextOriginResponse = () => new Response('refused', { status: 503, headers: { 'Cache-Control': 'no-store' } });
  const advanceAndFetch = async (delta, expectedStatus) => {
    cacheTime += delta;
    const reply = await worker.fetch(req(releaseUrl, headers), env, ctx);
    assert.equal(reply.status, expectedStatus);
    return reply;
  };
  const fresh = await advanceAndFetch(299, 200);
  assert.equal(await fresh.text(), 'checked bundle');
  const expired = await advanceAndFetch(1, 503);
  assert.equal(expired.headers.get('Cache-Control'), 'no-store');

  nextOriginResponse = () => new Response(null, {
    status: 304, headers: { 'Cache-Control': legacyPolicy, ETag: '"checked"' },
  });
  const conditional = await worker.fetch(req(releaseUrl, { ...headers, 'If-None-Match': '"checked"' }), env, ctx);
  assert.equal(conditional.status, 304);
  assert.equal(conditional.headers.get('Cache-Control'), currentPolicy);
  assert.equal(conditional.headers.get('ETag'), '"checked"');
  assert.equal(await conditional.text(), '');
}

// Public detail navigations use the catalog status and the existing Pages shell.
const websiteRequests = [];
let pagesReply = () => new Response('package shell', { headers: { 'Content-Type': 'text/html' } });
globalThis.fetch = async (input, init) => {
  const url = new URL(input.url ?? input);
  websiteRequests.push({ url, headers: new Headers(init?.headers ?? input.headers), method: init?.method ?? input.method });
  if (url.hostname === env.RUN_HOST) {
    return new Response(null, { status: url.pathname.endsWith('/one') ? 200 : url.pathname.endsWith('/busy') ? 503 : 404 });
  }
  return pagesReply();
};
env.API_HOST = 'packages-api.ospreylang.dev';
for (const [path, method, expected, lookupPath] of [
  ['/packages/@demo/one/', 'GET', 200, '/v1/packages/@demo/one'],
  ['/packages/@demo/one/', 'HEAD', 200, '/v1/packages/@demo/one'],
  ['/packages/@demo/one/versions/', 'GET', 200, '/v1/packages/@demo/one'],
  ['/packages/@demo/one/versions/', 'HEAD', 200, '/v1/packages/@demo/one'],
  ['/packages/@demo/one/docs/', 'GET', 200, '/v1/packages/@demo/one'],
  ['/packages/@demo/one/docs/api/osc-oscpacket.html', 'GET', 200, '/v1/packages/@demo/one'],
  ['/packages/@demo/one/versions/e1.r2/docs/api/index.html', 'GET', 200, '/v1/packages/@demo/one'],
  ['/packages/@demo/absent/', 'GET', 404, '/v1/packages/@demo/absent'],
  ['/packages/@demo/absent/versions/', 'GET', 404, '/v1/packages/@demo/absent'],
  ['/packages/@demo/absent/docs/', 'GET', 404, '/v1/packages/@demo/absent'],
  ['/packages/@demo/busy/', 'GET', 503, '/v1/packages/@demo/busy'],
  ['/packages/@demo/busy/versions/', 'GET', 503, '/v1/packages/@demo/busy'],
  ['/packages/@demo/busy/docs/', 'GET', 503, '/v1/packages/@demo/busy'],
]) {
  const request = Object.assign(new Request(env.WEBSITE_ORIGIN + path, { method, headers: { Cookie: 'website-only' } }), {
    cf: { tlsVersion: 'TLSv1.3' },
  });
  const response = await worker.fetch(request, env, ctx);
  assert.equal(response.status, expected);
  const [lookup, shell] = websiteRequests.splice(0);
  assert.equal(lookup.url.pathname, lookupPath);
  assert.equal(lookup.headers.get('X-Edge-Host'), env.API_HOST);
  assert.equal(lookup.headers.get('Cookie'), null);
  assert.equal(shell.url.pathname, '/404.html');
  assert.equal(shell.method, method);
  assert.equal(shell.headers.get('X-Edge-Secret'), null);
  assert.equal(response.headers.get('Cache-Control'), 'no-store');
}
// #218: a package's console pages exist before its first release, so the public catalog cannot decide their
// status. They answer the shell with 200, unindexed and uncached, and never ask the API.
for (const [path, method] of [
  ['/packages/@demo/one/settings/', 'GET'], ['/packages/@demo/absent/release/', 'GET'],
  ['/packages/@demo/busy/settings', 'HEAD'], ['/packages/@demo/one/release/', 'HEAD'],
  ['/publishers/osprey/settings/', 'GET'], ['/publishers/osprey/packages/new/', 'GET'],
  ['/publishers/osprey/settings', 'HEAD'], ['/publishers/osprey/packages/new', 'HEAD'],
]) {
  const response = await worker.fetch(Object.assign(new Request(env.WEBSITE_ORIGIN + path, { method }), { cf: { tlsVersion: 'TLSv1.3' } }), env, ctx);
  assert.equal(response.status, 200, path);
  assert.equal(response.headers.get('X-Robots-Tag'), 'noindex', path);
  assert.equal(response.headers.get('Cache-Control'), 'no-store', path);
  assert.equal(websiteRequests.length, 1, path);
  assert.equal(websiteRequests.splice(0)[0].url.pathname, '/404.html', path);
}
for (const path of ['/packages/@demo/one/settings/extra/', '/packages/@Demo/one/release/', '/packages/@demo/one/releases/', '/publishers/osprey/settings/extra/', '/publishers/Osprey/settings/', '/publishers/osprey/']) {
  await worker.fetch(req(env.WEBSITE_ORIGIN + path), env, ctx);
  assert.equal(websiteRequests.splice(0)[0].url.pathname, new URL(env.WEBSITE_ORIGIN + path).pathname, path);
}
const posted = await worker.fetch(Object.assign(new Request(env.WEBSITE_ORIGIN + '/packages/@demo/one/settings/', { method: 'POST' }), { cf: { tlsVersion: 'TLSv1.3' } }), env, ctx);
assert.equal(websiteRequests.splice(0)[0].url.pathname, '/packages/@demo/one/settings/');
assert.notEqual(posted.headers.get('X-Robots-Tag'), 'noindex');

for (const failure of [
  () => { throw new Error('Pages unreachable'); },
  () => new Response('not found', { status: 404, headers: { 'Content-Type': 'text/html' } }),
  () => new Response('unexpected data', { headers: { 'Content-Type': 'application/json' } }),
]) {
  pagesReply = failure;
  const response = await worker.fetch(req(env.WEBSITE_ORIGIN + '/packages/@demo/one/'), env, ctx);
  assert.equal(response.status, 503, 'a valid catalog record alone cannot serve a package page');
  assert.equal(response.headers.get('Cache-Control'), 'no-store');
  assert.equal(await response.text(), '');
}

console.log('edge.js cache, security and package navigation checks passed');
