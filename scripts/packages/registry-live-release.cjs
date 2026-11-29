// The release journey against the live Osprey API and PostgreSQL [PLAN-ROLLOUT-PUBLICATION-JOURNEY]:
// sign in through the fixture GitHub callback, then create publisher atlas on the console, create package net,
// pick repository atlas/net and branch main, and release the latest commit of main as e1.r1.
// Every API request goes to the live listener; only Supabase's authorize redirect is a fixture.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { withHostedPage } = require('./registry-browser-fixture.cjs');
const { submit } = require('./registry-hosted-release.cjs');

const commit = '0123456789abcdef0123456789abcdef01234567';
const edge = {'x-edge-host': '127.0.0.1', 'x-edge-secret': 'fixture-edge-secret-at-least-32-bytes'};

function proxyApi(page, api, port, seen) {
  return page.route(url => url.origin === api, route => forward(route, api, page, port, seen)
    // A request still in flight when the page closes has nowhere to go.
    .catch(error => route.abort().catch(() => {}).then(() => { if (!page.isClosed()) throw error; })));
}

async function forward(route, api, page, port, seen) {
  const request = route.request();
  const url = new URL(request.url());
  const headers = {...await request.allHeaders(), ...edge};
  delete headers.host;
  const upstream = await page.request.fetch('http://127.0.0.1:' + port + url.pathname + url.search,
    {method: request.method(), headers, data: request.postDataBuffer() ?? undefined, maxRedirects: 0});
  seen.push(request.method() + ' ' + url.pathname + ' ' + upstream.status());
  const replied = upstream.headers();
  // Playwright routes the first navigation in a redirect chain. Let the caller
  // navigate each fixture hop explicitly while Chromium processes the real cookies.
  if (upstream.status() === 303) {
    const destination = new URL(replied.location);
    if (url.pathname.endsWith('/start')) {
      assert.equal(destination.origin + destination.pathname, 'https://project.supabase.co/auth/v1/authorize');
    } else {
      assert.equal(destination.href, 'https://packages.example.test/release/');
    }
    delete replied.location;
    return route.fulfill({status: 200, headers: replied, body: ''});
  }
  await route.fulfill({status: upstream.status(), headers: replied, body: await upstream.body()});
}

const label = (page, name) => page.getByLabel(name, {exact:true});
const statusOf = (seen, pattern) => seen.filter(line => pattern.test(line));

async function createPublisher(page, website, seen) {
  await page.goto(website + '/packages/mine/');
  await page.getByRole('link', {name:'Publish a package', exact:true}).click();
  await page.waitForURL(website + '/publishers/new/?next=package');
  await label(page, 'Handle').fill('atlas');
  await label(page, 'Display name').fill('Atlas Engineering');
  await submit(page, 'publisher-create', 'Create publisher');
  await page.waitForURL(website + '/publishers/atlas/packages/new/');
  await page.goto(website + '/publishers/new/');
  await label(page, 'Handle').fill('atlas');
  await label(page, 'Display name').fill('Atlas again');
  await submit(page, 'publisher-create', 'Create publisher');
  await page.getByText('That handle is taken. Choose another.', {exact:true}).waitFor();
  assert.deepEqual(statusOf(seen, /^POST \/v1\/organizations /), ['POST /v1/organizations 201', 'POST /v1/organizations 409']);
}

async function linkRepository(page, website, seen) {
  await page.goto(website + '/publishers/atlas/packages/new/');
  await label(page, 'Package name').fill('net');
  await submit(page, 'package-create', 'Create package');
  await page.waitForURL(website + '/packages/@atlas/net/settings/');
  await label(page, 'Repository').selectOption({label:'atlas/other'});
  await label(page, 'Release branch').waitFor();
  await submit(page, 'repository-link', 'Link repository');
  await page.getByText('Only an admin of that GitHub repository can link it.', {exact:true}).waitFor();
  assert.equal(page.url(), website + '/packages/@atlas/net/settings/');
  await label(page, 'Repository').selectOption({label:'atlas/net'});
  await label(page, 'Release branch').waitFor();
  assert.equal(await label(page, 'Release branch').inputValue(), 'main');
  await submit(page, 'repository-link', 'Link repository');
  await page.waitForURL(website + '/packages/@atlas/net/release/');
  assert.deepEqual(statusOf(seen, /\/repository \d+$/).map(line => line.slice(-3)), ['409', '201']);
}

async function releaseLatest(page, website, seen) {
  await page.getByRole('button', {name:'Release latest from main', exact:true}).click();
  await page.getByRole('heading', {name:'Resolved commit', exact:true}).waitFor();
  assert.match(await page.locator('.console-resolution').innerText(), new RegExp(commit));
  assert.equal(await label(page, 'Version').inputValue(), 'e1.r1');
  await submit(page, 'release', 'Request release');
  await page.waitForURL(website + '/packages/@atlas/net/');
  assert.equal(statusOf(seen, /^POST \/v1\/packages\/[^/]+\/releases 201$/).length, 1, seen.join(', '));
}

const checkLiveRelease = (browser, port) => withHostedPage(browser, async ({page, website, api}) => {
  assert.match(port, /^[0-9]{4,5}$/);
  const seen = [];
  await proxyApi(page, api, port, seen);
  await page.goto(api + '/v1/auth/github/start');
  assert.ok(seen.includes('GET /v1/auth/github/start 303'), seen.join(', '));
  await page.goto(api + '/v1/auth/github/callback?code=fixture-callback-code');
  assert.ok(seen.includes('GET /v1/auth/github/callback 303'), seen.join(', '));
  const cookies = await page.context().cookies(api);
  assert.ok(cookies.some(cookie => cookie.name === '__Host-registry' && cookie.httpOnly && cookie.secure), 'signed in: ' + seen.join(', '));
  // The suite signs the release intent as this browser's publisher, so it needs the session.
  fs.writeFileSync('target/live-release.cookie', cookies.find(cookie => cookie.name === '__Host-registry').value);
  await createPublisher(page, website, seen);
  await linkRepository(page, website, seen);
  await releaseLatest(page, website, seen);
  console.error('live release: ' + statusOf(seen, /releases 201$/)[0]);
});

module.exports = { checkLiveRelease };
