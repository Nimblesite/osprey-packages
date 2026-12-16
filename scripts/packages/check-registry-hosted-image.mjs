import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { request } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';

const image = process.argv[2];
assert.ok(image, 'Pass the locally built registry image');
const fixture = `registry-image-check-${randomUUID()}`;
const edge = 'fixture-edge-secret-for-container-smoke';
const host = 'api.example.test';

function docker(args, input) {
  const result = spawnSync('docker', args, { input, encoding: 'utf8', timeout: 30000 });
  assert.equal(result.status, 0, result.stderr || result.error?.message || `docker ${args[0]} failed`);
  return result.stdout.trim();
}

function mounted(target, readOnly = true) {
  return ['--mount', `type=volume,source=${fixture},target=${target}${readOnly ? ',readonly' : ''}`];
}

function port(container, number) {
  const mapping = docker(['port', container, `${number}/tcp`]);
  const match = /^127\.0\.0\.1:(\d+)$/.exec(mapping);
  assert.ok(match, `Expected a loopback mapping for ${number}`);
  return Number(match[1]);
}

// One request's status, Cache-Control and body [PACKAGE-HOSTED-AUTH].
function read(portNumber, path, headers = {}, timeout = 2000) {
  return new Promise((resolve, reject) => {
    const http = request({ hostname: '127.0.0.1', port: portNumber, path, headers, timeout }, response => {
      const chunks = [];
      response.on('data', chunk => chunks.push(chunk));
      response.once('error', reject);
      response.once('end', () => resolve({ status: response.statusCode, cacheControl: response.headers['cache-control'], body: Buffer.concat(chunks).toString('utf8') }));
    });
    http.on('error', reject);
    http.on('timeout', () => http.destroy(Error(`${path} gave no answer within ${timeout} ms`)));
    http.end();
  });
}
const get = async (portNumber, path, headers) => (await read(portNumber, path, headers)).status;

// The fixture database is dead, so warmup spends two 5 s connection attempts first. Cloud Run's startup probe allows 60 s.
async function ready(container, management) {
  for (let attempt = 0; attempt < 240; attempt++) {
    if (await get(management, '/v1/ready').catch(() => 0) === 200) return;
    if (docker(['inspect', '--format', '{{.State.Running}}', container]) !== 'true') break;
    await delay(250);
  }
  const logs = spawnSync('docker', ['logs', container], { encoding: 'utf8', timeout: 30000 });
  assert.fail(`The registry management port never became ready:\n${logs.stdout}${logs.stderr}`);
}

function prepareMount() {
  const command = [
    'cat > /fixture/runtime.json',
    'cp /etc/ssl/certs/ca-certificates.crt /fixture/ca.pem',
    `printf '%s\n' '[catalog]' 'host=127.0.0.1' 'port=1' 'dbname=fixture' 'user=registry_catalog_reader' > /fixture/pg_service.conf`,
    'chmod 0444 /fixture/runtime.json /fixture/ca.pem /fixture/pg_service.conf',
  ].join(' && ');
  const config = JSON.stringify({ apiHost: host, websiteOrigin: 'https://packages.example.test', edgeSecret: edge });
  docker(['run', '--rm', '-i', '--user', '0:0', ...mounted('/fixture', false), '--entrypoint', 'sh', image, '-ec', command], config);
}

assert.equal(docker(['image', 'inspect', '--format', '{{.Os}}/{{.Architecture}}', image]), 'linux/amd64');
assert.match(docker(['image', 'inspect', '--format', '{{ index .Config.Labels "org.opencontainers.image.revision" }}', image]), /^[a-f0-9]{40}$/);
const dependencies = docker(['run', '--rm', '--entrypoint', 'sh', image, '-ec', 'id -u; psql --version; openssl version; pgbouncer --version | head -1; haproxy -v | head -1; /usr/local/bin/osprey --version']);
assert.match(dependencies, /^65532\npsql \(PostgreSQL\) 17\..*\nOpenSSL 3\..*\nPgBouncer 1\..*\nHAProxy version 3\..*\nosprey /s);
for (const name of ['scan', 'collect']) {
  const worker = '/usr/local/bin/registry-' + name + '-once';
  const command = 'test -x /usr/local/bin/osprey-registry-' + name + ' && test -x ' + worker +
    ' && { if ' + worker + '; then exit 1; else test "$?" -eq 1; fi; }';
  docker(['run', '--rm', '--network', 'none', '--entrypoint', 'sh', image, '-ec', command]);
}
docker(['volume', 'create', fixture]);
let container;
try {
  prepareMount();
  container = docker(['run', '-d', '--read-only', '--tmpfs', '/tmp:nosuid,nodev',
    '-e', 'REGISTRY_WARMUP_ATTEMPTS=1',
    '-p', '127.0.0.1::8080', '-p', '127.0.0.1::8081', ...mounted('/run/registry'),
    ...mounted('/run/catalog-ca'), ...mounted('/run/catalog-service'), ...mounted('/run/registry-source'), image]);
  const ingress = port(container, 8080);
  const management = port(container, 8081);
  const trusted = { 'X-Edge-Host': host, 'X-Edge-Secret': edge };
  await ready(container, management);
  assert.equal(await get(management, '/v1/packages', trusted), 404);
  assert.equal(await get(ingress, '/v1/ready'), 403);
  assert.equal(await get(ingress, '/v1/ready', trusted), 404);
  // The session probe is a status check: a signed-out visitor is a normal 200 [PACKAGE-HOSTED-AUTH] ...
  const signedOut = await read(ingress, '/v1/auth/session', trusted);
  assert.deepEqual([signedOut.status, signedOut.cacheControl, signedOut.body], [200, 'no-store', '{"authenticated":false}']);
  // ... while every other session route still answers 401.
  assert.equal(await get(ingress, '/v1/account', trusted), 401);
  // A dead database answers 503 after its two 5 s attempts, and another lane answers meanwhile [PACKAGE-HOSTED-LANES].
  // The order is the proof, never a stopwatch: a 12 s limit here failed whenever the machine was busy. 60 s only ends a hang.
  let answered = false;
  const waiting = read(ingress, '/v1/packages', trusted, 60000).finally(() => { answered = true; });
  assert.equal((await read(ingress, '/v1/auth/session', trusted)).status, 200);
  assert.equal(answered, false, 'the session probe must answer while the catalog read still waits');
  assert.equal((await waiting).status, 503);
  assert.equal(docker(['exec', container, 'sh', '-ec', 'find /tmp/.osprey/scratch -type f -print']), '');
  // [PACKAGE-HOSTED-DB-POOL]: the instance pooler runs, private to the API user.
  assert.equal(docker(['exec', container, 'sh', '-ec', 'stat -c %a /tmp/registry-pool; test -S /tmp/registry-pool/.s.PGSQL.6432 && kill -0 "$(cat /tmp/registry-pool/pgbouncer.pid)" && echo up']), '700\nup');
  // [PACKAGE-HOSTED-LANES]: the proxy runs.
  assert.equal(docker(['exec', container, 'sh', '-ec', 'kill -0 "$(cat /tmp/registry-front.pid)" && echo up']), 'up');
  assert.ok(!docker(['logs', container]).includes(edge));
  console.log('Cloud Run image smoke passed for the non-root process, mounted configuration and isolated listener ports.');
} finally {
  try {
    if (container) {
      docker(['stop', '--time', '2', container]);
      docker(['container', 'rm', container]);
    }
  } finally {
    docker(['volume', 'rm', fixture]);
  }
}
