// [PACKAGE-HOSTED-LANES] The shipped proxy config never parks a request behind a busy lane while another is idle, and
// never answers one request with another's reply. Sixteen one-at-a-time backends stand in for the API's lanes; each
// burst of fifteen must be held by fifteen different lanes at once. Two proxy threads fail about one burst in ten.
// Usage: test-registry-front.mjs [bursts] [config]
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, get } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const bursts = Number(process.argv[2] ?? 500);
const source = process.argv[3] ?? new URL('./registry-front.cfg', import.meta.url);
const burst = 15;
const held = [];
const listen = server => new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', () => resolve(server.address().port)));

const shipped = readFileSync(source, 'utf8');
const lanes = [...shipped.matchAll(/^ {2}server lane\d+ (127\.0\.0\.1:\d+)$/gm)].map(match => match[1]);
assert.equal(lanes.length, 16, 'the config names sixteen lanes');
const backends = lanes.map(() => createServer((request, response) => held.push({ request, response })));
const ports = await Promise.all(backends.map(listen));
const spares = [createServer(), createServer()];
const [front, management] = await Promise.all(spares.map(listen));
await Promise.all(spares.map(spare => new Promise(resolve => spare.close(resolve))));
const config = lanes.reduce((text, lane, n) => text.replace(`${lane}\n`, `127.0.0.1:${ports[n]}\n`), shipped)
  .replace('bind :8080', `bind 127.0.0.1:${front}`).replace('bind :8081', `bind 127.0.0.1:${management}`);

const ask = path => new Promise((resolve, reject) => {
  get({ host: '127.0.0.1', port: front, path, agent: false }, reply => {
    let body = '';
    reply.on('data', chunk => { body += chunk; });
    reply.on('end', () => resolve({ status: reply.statusCode, body }));
  }).on('error', reject);
});
const release = () => { for (const { request, response } of held.splice(0)) response.end(request.url); };
/// Polls `done` for up to ten seconds: a passing burst takes milliseconds, a parked request never arrives.
async function until(done) {
  for (let n = 0; n < 2000 && !done(); n++) await delay(n < 20 ? 1 : 5);
  return done();
}

const work = mkdtempSync(join(tmpdir(), 'registry-front-'));
const file = join(work, 'haproxy.cfg');
writeFileSync(file, config);
const proxy = spawn('haproxy', ['-db', '-f', file], { stdio: 'inherit' });
try {
  let up = false;
  for (let n = 0; n < 100 && !up; n++) {
    await delay(50);
    assert.equal(proxy.exitCode, null, 'haproxy accepts the config');
    const probe = ask('/up').then(reply => reply.status === 200, () => false);
    const settled = probe.then(() => true);
    while (!await Promise.race([settled, delay(5, false)])) release();
    up = await probe;
  }
  assert.ok(up, 'the proxy answers');
  for (let n = 0; n < bursts; n++) {
    const paths = Array.from({ length: burst }, (_, i) => `/burst-${n}-${i}`);
    const replies = Promise.all(paths.map(ask));
    const all = await until(() => held.length === burst);
    assert.ok(all, `burst ${n}: ${held.length} of ${burst} requests got a lane; the rest wait behind a busy lane while others are idle`);
    assert.equal(new Set(held.map(({ request }) => request.socket.localPort)).size, burst, 'each request has its own lane');
    release();
    assert.deepEqual(await replies, paths.map(path => ({ status: 200, body: path })), `burst ${n}: every reply belongs to its request`);
  }
  console.log(`Request lanes: ${bursts} bursts of ${burst} requests, each held by its own lane and answered with its own reply.`);
} finally {
  proxy.kill();
  for (const { response } of held.splice(0)) response.destroy();
  for (const backend of backends) { backend.closeAllConnections(); backend.close(); }
  rmSync(work, { recursive: true, force: true });
}
