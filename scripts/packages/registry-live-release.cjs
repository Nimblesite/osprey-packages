// The release journey against the live Osprey API and PostgreSQL [PLAN-ROLLOUT-PUBLICATION-JOURNEY]:
// sign in through the fixture GitHub callback, then create publisher atlas on the console, create package net,
// pick repository atlas/net and branch main, release the latest commit of main as e1.r1, and sign it with a
// passkey that the first release enrols on Chromium's virtual authenticator.
// Every API request goes to the live listener; only Supabase's authorize redirect is a fixture.
const assert = require('node:assert/strict');
const { withHostedPage, fill, followTo } = require('./registry-browser-fixture.cjs');
const { submit, submitSeeing, submitAndLand } = require('./registry-hosted-release.cjs');
const { authenticator } = require('./registry-hosted-passkey.cjs');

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
      assert.equal(destination.href, 'https://packages.example.test/packages/mine/');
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
  await followTo(page, 'link', 'Publish a package', website + '/publishers/new/?next=package');
  const create = async name => {
    await fill(page, 'Handle', 'atlas');
    await fill(page, 'Display name', name);
    await submit(page, 'publisher-create', 'Create publisher');
  };
  await create('Atlas Engineering');
  await page.waitForURL(website + '/publishers/atlas/packages/new/');
  await page.goto(website + '/publishers/new/');
  await create('Atlas again');
  await page.getByText('That handle is taken. Choose another.', {exact:true}).waitFor();
  assert.deepEqual(statusOf(seen, /^POST \/v1\/organizations /), ['POST /v1/organizations 201', 'POST /v1/organizations 409']);
}

async function linkRepository(page, website, seen) {
  await page.goto(website + '/publishers/atlas/packages/new/');
  await fill(page, 'Package name', 'net');
  await submitAndLand(page, website, 'package-create', 'Create package', '/packages/@atlas/net/settings/');
  await label(page, 'Repository').waitFor();
  assert.equal(await page.getByRole('link', {name:'Give the registry GitHub App access to it', exact:true}).getAttribute('href'),
    'https://github.com/apps/osprey-packages-fixture/installations/new');
  await label(page, 'Repository').selectOption({label:'atlas/other'});
  await label(page, 'Release branch').waitFor();
  await submit(page, 'repository-link', 'Link repository');
  await page.getByText('Only an admin of that GitHub repository can link it.', {exact:true}).waitFor();
  assert.equal(page.url(), website + '/packages/@atlas/net/settings/');
  await label(page, 'Repository').selectOption({label:'atlas/net'});
  await label(page, 'Release branch').waitFor();
  assert.equal(await label(page, 'Release branch').inputValue(), 'main');
  await submitAndLand(page, website, 'repository-link', 'Link repository', '/packages/@atlas/net/release/');
  assert.deepEqual(statusOf(seen, /\/repository \d+$/).map(line => line.slice(-3)), ['409', '201']);
}

// The bound editor reads the release branch head's osprey.toml through the real route and session grant.
async function manifestPreview(page, website, seen) {
  await page.goto(website + '/packages/@atlas/net/settings/');
  const preview = page.locator('#manifest-preview');
  await preview.getByText('A release from this branch would accept these fields.', {exact:true}).waitFor();
  const text = await preview.innerText();
  for (const expected of [`Read from commit ${commit}.`, '@atlas/net', 'MIT', 'HTTP tools', 'http, web']) assert.ok(text.includes(expected), text);
  assert.equal(await preview.locator('[role="alert"]').count(), 0);
  assert.deepEqual(statusOf(seen, /manifest-preview \d+$/).map(line => line.slice(-3)), ['200']);
  await page.goto(website + '/packages/@atlas/net/release/');
}

async function releaseLatest(page, website, seen) {
  await page.getByRole('button', {name:'Release latest from main', exact:true}).click();
  await page.getByRole('heading', {name:'Resolved commit', exact:true}).waitFor();
  assert.match(await page.locator('.console-resolution').innerText(), new RegExp(commit));
  assert.equal(await label(page, 'Version').inputValue(), 'e1.r1');
  await submit(page, 'release', 'Request release');
  await page.getByText('Release requested. Sign it with your passkey to send it for review.', {exact:true}).waitFor();
  assert.equal(statusOf(seen, /^POST \/v1\/packages\/[^/]+\/releases 201$/).length, 1, seen.join(', '));
  await signRelease(page, website, seen);
}

// No passkey is enrolled yet: the first tap enrols one on the device, the second signs the exact intent.
async function signRelease(page, website, seen) {
  await authenticator(page);
  await submitSeeing(page, 'sign', 'Sign with your passkey', 'Enrol a passkey to sign releases. It stays on your device.');
  await submitSeeing(page, 'enrol', 'Enrol a passkey', 'Passkey enrolled. Sign the release with it.');
  await submit(page, 'sign', 'Sign with your passkey');
  await page.waitForURL(website + '/packages/@atlas/net/');
  assert.deepEqual(statusOf(seen, /\/(enrollment-challenges|enrollments|challenges|authorizations) \d+$/).map(line => line.replace(/[0-9a-f-]{36}/, 'I')), [
    'POST /v1/releases/I/challenges 200', 'POST /v1/auth/webauthn/enrollment-challenges 200', 'POST /v1/auth/webauthn/enrollments 200',
    'POST /v1/releases/I/challenges 200', 'POST /v1/releases/I/authorizations 200']);
}

async function signInAs(page, api, seen, code) {
  for (const [hop, query] of [['start', ''], ['callback', '?code=' + code]]) {
    await page.goto(`${api}/v1/auth/github/${hop}${query}`);
    assert.ok(seen.includes(`GET /v1/auth/github/${hop} 303`), seen.join(', '));
  }
  const cookies = await page.context().cookies(api);
  assert.ok(cookies.some(cookie => cookie.name === '__Host-registry' && cookie.httpOnly && cookie.secure), 'signed in: ' + seen.join(', '));
}

const cardNamed = (page, name) => page.locator('.console-card').filter({has: page.getByRole('heading', {name, exact: true})});
const rowFor = (page, login) => page.locator('tr').filter({has: page.getByText(login, {exact: true})});
async function clickAndSee(scope, page, button, expected) {
  await scope.getByRole('button', {name: button, exact: true}).click();
  await page.getByText(expected, {exact: true}).waitFor();
}
async function setRole(page, login, role) {
  await page.reload();
  const row = rowFor(page, login);
  await row.getByLabel(`Role for ${login}`, {exact: true}).selectOption(role);
  await clickAndSee(row, page, 'Change role', 'Member role changed.');
}
async function removeMember(page, login, expected) {
  await page.reload();
  await clickAndSee(rowFor(page, login), page, 'Remove member', expected);
}

// Live two-person publisher governance [PACKAGE-HOSTED-ROUTES-CONSOLE-PUBLISHERS]: two signed-in people
// (octocat + wren) and two publishers (@atlas + @wren), exercising edit, invite, decline/accept,
// switcher, non-custodian and non-administrator refusals, custodian promotion, grant/renew/revoke, and removal.
async function twoPersonPublishers(browser, port, adaPage, adaWebsite, adaSeen) {
  await adaPage.goto(adaWebsite + '/publishers/atlas/settings/');
  await fill(adaPage, 'Display name', 'Atlas Engineering');
  await fill(adaPage, 'Description', 'Networking tools');
  await submitSeeing(adaPage, 'publisher-edit', 'Save publisher', 'Publisher settings saved.');
  await fill(adaPage, 'GitHub login', 'wren');
  await submitSeeing(adaPage, 'invite', 'Invite member', 'Invitation sent.');

  await withHostedPage(browser, async ({page: evePage, website, api}) => {
    const eveSeen = [];
    await proxyApi(evePage, api, port, eveSeen);
    await signInAs(evePage, api, eveSeen, 'fixture-callback-code-2');

    // Eve creates a second publisher (@wren) and declines then accepts Ada's invitation to @atlas.
    await evePage.goto(website + '/publishers/new/');
    await fill(evePage, 'Handle', 'wren');
    await fill(evePage, 'Display name', 'Wren Tools');
    await submitAndLand(evePage, website, 'publisher-create', 'Create publisher', '/publishers/wren/settings/');

    await evePage.goto(website + '/publishers/mine/');
    await clickAndSee(cardNamed(evePage, '@atlas').last(), evePage, 'Decline', 'Invitation declined.');

    await adaPage.reload();
    await fill(adaPage, 'GitHub login', 'wren');
    await submitSeeing(adaPage, 'invite', 'Invite member', 'Invitation sent.');

    await evePage.goto(website + '/publishers/mine/');
    await clickAndSee(cardNamed(evePage, '@atlas').last(), evePage, 'Accept', 'No pending invitations.');

    // Eve switches between @wren and @atlas on /publishers/mine/ and the console remembers @atlas.
    await evePage.goto(website + '/publishers/mine/');
    await evePage.getByRole('navigation', {name:'@atlas actions'}).getByRole('link', {name:'Settings', exact:true}).click();
    await evePage.waitForURL(website + '/publishers/atlas/settings/');

    // As an ordinary member of @atlas, Eve is refused on publisher edit, invites and package grants.
    await fill(evePage, 'Display name', 'Unauthorized edit');
    await submitSeeing(evePage, 'publisher-edit', 'Save publisher', 'You do not have permission to change this publisher.');
    assert.ok(eveSeen.some(line => /^PATCH \/v1\/organizations\/[^/]+ 403$/.test(line)), eveSeen.join(', '));
    await fill(evePage, 'GitHub login', 'octocat');
    await submitSeeing(evePage, 'invite', 'Invite member', 'Only a publisher custodian can manage members.');
    assert.ok(eveSeen.some(line => /^POST \/v1\/organizations\/[^/]+\/invitations 403$/.test(line)), eveSeen.join(', '));
    const adminDenied = 'Only the package administrator can manage package permissions.';
    await cardNamed(evePage, '@atlas/net').getByText(adminDenied, {exact:true}).waitFor();

    // Ada promotes Eve to custodian; Eve still cannot manage package permissions on @atlas/net (not package admin).
    await setRole(adaPage, 'wren', 'custodian');
    await evePage.reload();
    await cardNamed(evePage, '@atlas/net').getByText(adminDenied, {exact:true}).waitFor();

    // Ada (sole package admin) grants, renews and revokes publish-release for wren, then demotes and removes wren.
    await adaPage.reload();
    const adaNet = cardNamed(adaPage, '@atlas/net');
    await adaNet.getByLabel('Member', {exact:true}).selectOption({label:'wren'});
    await adaNet.getByLabel('Expiry date (optional)', {exact:true}).fill('2027-01-02');
    await clickAndSee(adaNet, adaPage, 'Grant publish-release', 'Publish-release permission granted.');

    await adaPage.reload();
    const wrenGrant = adaPage.locator('.console-grant').filter({hasText:'wren'}).first();
    await wrenGrant.getByLabel('New expiry date (optional)', {exact:true}).fill('2028-03-04');
    await clickAndSee(wrenGrant, adaPage, 'Renew publish-release', 'Publish-release permission renewed.');

    await adaPage.reload();
    const activeGrant = adaPage.locator('.console-grant').filter({hasText:'wren'}).filter({has: adaPage.getByRole('button', {name:'Revoke publish-release'})}).first();
    await clickAndSee(activeGrant, adaPage, 'Revoke publish-release', 'Publish-release permission revoked.');

    await setRole(adaPage, 'wren', 'member');
    await removeMember(adaPage, 'wren', 'Member removed.');
    await removeMember(adaPage, 'octocat', 'A publisher must keep at least one custodian. Hand over custodianship first.');
    assert.ok(adaSeen.some(line => /^POST \/v1\/organizations\/[^/]+\/memberships\/[^/]+\/revoke 409$/.test(line)), adaSeen.join(', '));
  });
}

// Rebinding [PACKAGE-HOSTED-ROUTES-CONSOLE-PACKAGES] [PACKAGE-PUBLISH]: rebinding a bound package
// logs an append-only event, starts a 24-hour release quarantine, and refuses new releases during it.
async function rebindPackage(page, website, seen) {
  await page.goto(website + '/publishers/atlas/packages/new/');
  await fill(page, 'Package name', 'rebind');
  await submitAndLand(page, website, 'package-create', 'Create package', '/packages/@atlas/rebind/settings/');
  await label(page, 'Repository').waitFor();
  await label(page, 'Repository').selectOption({label:'atlas/net'});
  await label(page, 'Release branch').waitFor();
  await submitAndLand(page, website, 'repository-link', 'Link repository', '/packages/@atlas/rebind/release/');
  await page.goto(website + '/packages/@atlas/rebind/settings/');
  await label(page, 'Repository').waitFor();
  await label(page, 'Repository').selectOption({label:'atlas/net'});
  await label(page, 'Release branch').waitFor();
  await label(page, 'Release branch').selectOption('release');
  await submitAndLand(page, website, 'repository-link', 'Rebind repository', '/packages/@atlas/rebind/release/');
  await page.goto(website + '/packages/@atlas/rebind/settings/');
  await page.getByText(/Rebinding quarantine active until .*; releases are paused for 24 hours\./).waitFor();
  await page.goto(website + '/packages/@atlas/rebind/release/');
  await page.getByRole('button', {name:'Release latest from release', exact:true}).click();
  await page.getByRole('heading', {name:'Resolved commit', exact:true}).waitFor();
  const before = seen.length;
  await submitSeeing(page, 'release', 'Request release', 'That version already exists, or the resolved commit is no longer eligible.');
  assert.ok(seen.slice(before).some(line => /^POST \/v1\/packages\/[^/]+\/releases 409$/.test(line)), seen.slice(before).join(', '));
}

// A later one-tap release [PACKAGE-HOSTED-ROUTES-CONSOLE-RELEASE]: Version defaults to e1.r2 and signs
// directly with the already-enrolled passkey (no second enrolment).
async function laterOneTapRelease(page, website, seen) {
  await page.goto(website + '/packages/@atlas/net/release/');
  await page.getByRole('button', {name:'Release latest from main', exact:true}).click();
  await page.getByRole('heading', {name:'Resolved commit', exact:true}).waitFor();
  assert.equal(await label(page, 'Version').inputValue(), 'e1.r2');
  const before = seen.length;
  await submitSeeing(page, 'release', 'Request release', 'Release requested. Sign it with your passkey to send it for review.');
  assert.equal(statusOf(seen.slice(before), /^POST \/v1\/packages\/[^/]+\/releases 201$/).length, 1, seen.slice(before).join(', '));
  const beforeSign = seen.length;
  await submit(page, 'sign', 'Sign with your passkey');
  await page.waitForURL(website + '/packages/@atlas/net/');
  assert.deepEqual(statusOf(seen.slice(beforeSign), /\/(enrollment-challenges|enrollments|challenges|authorizations) \d+$/).map(line => line.replace(/[0-9a-f-]{36}/, 'I')), [
    'POST /v1/releases/I/challenges 200', 'POST /v1/releases/I/authorizations 200']);
}

const checkLiveRelease = (browser, port) => withHostedPage(browser, async ({page, website, api}) => {
  assert.match(port, /^[0-9]{4,5}$/);
  const seen = [];
  await proxyApi(page, api, port, seen);
  await signInAs(page, api, seen, 'fixture-callback-code');
  await createPublisher(page, website, seen);
  await linkRepository(page, website, seen);
  await twoPersonPublishers(browser, port, page, website, seen);
  await manifestPreview(page, website, seen);
  await releaseLatest(page, website, seen);
  await laterOneTapRelease(page, website, seen);
  await rebindPackage(page, website, seen);
  console.error('live release: ' + statusOf(seen, /releases 201$/)[0]);
});

module.exports = { checkLiveRelease };
