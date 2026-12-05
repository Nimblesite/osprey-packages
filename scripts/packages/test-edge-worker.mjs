// Exercises src/manager/ops/cloudflare/edge.js cache safety, rate-limit order and header overwrite
// [PACKAGE-HOSTED-EDGE] [PLAN-ROLLOUT-EDGE].
import assert from 'node:assert/strict';
import worker from '../../src/manager/ops/cloudflare/edge.js';

const store = new Map();
globalThis.caches = {
  default: {
    async match(req) { return store.get(req.url)?.clone(); },
    async put(req, res) { store.set(req.url, res.clone()); },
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

// 4. Requests with Cookie or Authorization never read from or write to cache
await worker.fetch(req('https://packages-api.ospreylang.dev/v1/packages', { Cookie: '__Host-registry=abc' }), env, ctx);
await worker.fetch(req('https://packages-api.ospreylang.dev/v1/packages', { Authorization: 'Bearer tok' }), env, ctx);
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

// 7. Content-origin per-digest API documentation caches immutably when anonymous and never shares with Cookie (#104).
const docsUrl = `https://packages-content.ospreylang.dev/v1/releases/sha256:${'a'.repeat(64)}/docs/api/index.html`;
const docsCsp = "default-src 'none'; style-src 'self'; script-src 'self'";
nextOriginResponse = () => new Response('<html><body>docs</body></html>', {
  status: 200,
  headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'public, max-age=31536000, immutable', 'Content-Security-Policy': docsCsp },
});
const docsMiss = await worker.fetch(req(docsUrl, { 'X-Edge-Host': 'evil.example' }), env, ctx);
assert.equal(docsMiss.status, 200);
assert.equal(lastOriginHeaders.get('X-Edge-Host'), 'packages-content.ospreylang.dev');
assert.equal(docsMiss.headers.get('content-security-policy'), docsCsp);
const docsHitsBeforeCache = originHits;
const docsHit = await worker.fetch(req(docsUrl), env, ctx);
assert.equal(docsHit.status, 200);
assert.equal(originHits, docsHitsBeforeCache, 'cached content-origin docs must not hit origin');
await worker.fetch(req(docsUrl, { Cookie: '__Host-registry=abc' }), env, ctx);
assert.equal(originHits, docsHitsBeforeCache + 1, 'credentialed request to content-origin docs must bypass cache');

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
for (const [path, method, expected] of [
  ['/packages/@demo/one/', 'GET', 200], ['/packages/@demo/one/', 'HEAD', 200],
  ['/packages/@demo/absent/', 'GET', 404], ['/packages/@demo/busy/', 'GET', 503],
]) {
  const request = Object.assign(new Request(env.WEBSITE_ORIGIN + path, { method, headers: { Cookie: 'website-only' } }), {
    cf: { tlsVersion: 'TLSv1.3' },
  });
  const response = await worker.fetch(request, env, ctx);
  assert.equal(response.status, expected);
  const [lookup, shell] = websiteRequests.splice(0);
  assert.equal(lookup.url.pathname, '/v1' + path.slice(0, -1));
  assert.equal(lookup.headers.get('X-Edge-Host'), env.API_HOST);
  assert.equal(lookup.headers.get('Cookie'), null);
  assert.equal(shell.url.pathname, '/404.html');
  assert.equal(shell.method, method);
  assert.equal(shell.headers.get('X-Edge-Secret'), null);
  assert.equal(response.headers.get('Cache-Control'), 'no-store');
}
await worker.fetch(req(env.WEBSITE_ORIGIN + '/packages/@demo/one/settings/'), env, ctx);
assert.equal(websiteRequests.length, 1);
assert.equal(websiteRequests[0].url.pathname, '/packages/@demo/one/settings/');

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
