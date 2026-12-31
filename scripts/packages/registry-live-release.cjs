// The release journey against the live Osprey API and PostgreSQL [PLAN-ROLLOUT-PUBLICATION-JOURNEY]:
// sign in through the fixture GitHub callback, then create publisher atlas on the console, create package net,
// pick repository atlas/net and branch main, release the latest commit of main as e1.r1, and sign it with a
// passkey that the first release enrols on Chromium's virtual authenticator.
// Every API request goes to the live listener; only Supabase's authorize redirect is a fixture.
const assert = require('node:assert/strict');
const { withHostedPage, fill, followTo } = require('./registry-browser-fixture.cjs');
const { submit, submitSeeing, submitAndLand, grantPublish, previewShows } = require('./registry-hosted-release.cjs');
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

async function createPackage(page, website, name) {
  await page.goto(website + '/publishers/atlas/packages/new/');
  await fill(page, 'Package name', name);
  await submitAndLand(page, website, 'package-create', 'Create package', `/packages/@atlas/${name}/settings/`);
  await label(page, 'Repository').waitFor();
}

async function chooseRepository(page, repository) {
  await label(page, 'Repository').selectOption({label:repository});
  await label(page, 'Release branch').waitFor();
}

// The release panel preselects the head of `branch` with no input [PACKAGE-HOSTED-ROUTES-CONSOLE-RELEASE-PANEL].
async function latestChecked(page, branch) {
  const latest = page.getByRole('radio', {name:new RegExp(`^Latest on ${branch} [0-9a-f]{7}$`)});
  await latest.waitFor();
  assert.equal(await latest.isChecked(), true);
}

async function linkRepository(page, website, seen) {
  await createPackage(page, website, 'net');
  assert.equal(await page.getByRole('link', {name:'Give the registry GitHub App access to it', exact:true}).getAttribute('href'),
    'https://github.com/apps/osprey-packages-fixture/installations/new');
  await chooseRepository(page, 'atlas/other');
  await submit(page, 'repository-link', 'Connect source repository');
  await page.getByText('GitHub does not list your signed-in account as an admin of that repository. Sign in with an account that administers it, or ask its owner for admin access.', {exact:true}).waitFor();
  assert.equal(page.url(), website + '/packages/@atlas/net/settings/');
  await chooseRepository(page, 'atlas/net');
  assert.equal(await label(page, 'Release branch').inputValue(), 'main');
  await submitAndLand(page, website, 'repository-link', 'Connect source repository', '/packages/@atlas/net/release/');
  assert.deepEqual(statusOf(seen, /\/repository \d+$/).map(line => line.slice(-3)), ['403', '201']);
}

// The bound editor reads the release branch head's osprey.toml through the real route and session grant.
async function manifestPreview(page, website, seen) {
  await page.goto(website + '/packages/@atlas/net/settings/');
  await previewShows(page, 'A release from this branch would accept these fields.',
    [`Read from commit ${commit}.`, '@atlas/net', 'MIT', 'HTTP tools', 'http, web'], 0);
  assert.deepEqual(statusOf(seen, /manifest-preview \d+$/).map(line => line.slice(-3)), ['200']);
  await page.goto(website + '/packages/@atlas/net/release/');
}

async function releaseLatest(page, website, seen) {
  await authenticator(page);
  await latestChecked(page, 'main');
  assert.match(await page.locator('.console-resolution').innerText(), new RegExp(commit));
  await page.getByText('Version e1.r1', {exact:true}).waitFor();
  await submitSeeing(page, 'release', 'Request release', 'Enrol a passkey to sign releases. It stays on your device.');
  assert.equal(statusOf(seen, /^POST \/v1\/packages\/[^/]+\/releases 201$/).length, 1, seen.join(', '));
  await signRelease(page, website, seen);
}

// No passkey is enrolled yet: Request release reached the challenge; one tap enrols a passkey and signing follows on its own.
async function signRelease(page, website, seen) {
  await submit(page, 'enrol', 'Enrol a passkey');
  await landsOnStatus(page, website, seen);
  assert.deepEqual(statusOf(seen, /\/(enrollment-challenges|enrollments|challenges|authorizations) \d+$/).map(line => line.replace(/[0-9a-f-]{36}/, 'I')), [
    'POST /v1/releases/I/challenges 200', 'POST /v1/auth/webauthn/enrollment-challenges 200', 'POST /v1/auth/webauthn/enrollments 200',
    'POST /v1/releases/I/challenges 200', 'POST /v1/releases/I/authorizations 200']);
}

// [PACKAGE-HOSTED-ROUTES-CONSOLE-RELEASE-STATUS]: signing lands on the release page following that release, never on
// the public package page that has nothing published yet; the collector has not fetched it, so it says so.
const statusUrl = (website, id) => `${website}/packages/@atlas/net/release/?release=${id}`;
async function landsOnStatus(page, website, seen) {
  await page.waitForURL(/\/packages\/@atlas\/net\/release\/\?release=[0-9a-f-]{36}$/);
  const id = new URL(page.url()).searchParams.get('release');
  assert.equal(page.url(), statusUrl(website, id));
  await page.getByText('Signed. The registry is fetching this commit from GitHub. This status updates on its own.', {exact:true}).waitFor();
  await page.getByRole('heading', {name:'Release status', exact:true}).waitFor();
  assert.equal(await page.getByRole('button', {name:'Request release', exact:true}).count(), 0);
  assert.equal(await page.getByText('Package not found').count(), 0);
  assert.ok(seen.includes(`GET /v1/publications/${id} 404`), seen.join(', '));
}

// After the collector froze and the scanner accepted release `id` (`version`), Wren, an appointed reviewer who
// administers nothing in @atlas/net, opens its status page, sees the exact digest and approves it.
const checkLiveReview = (browser, port, id, version, digest) => signedIn(browser, port, 'fixture-callback-code-2', async ({page, website, seen}) => {
  assert.match(id, /^[0-9a-f-]{36}$/);
  await page.goto(statusUrl(website, id));
  await page.getByText('Scan passed. Waiting for a release reviewer to approve it.', {exact:true}).waitFor()
    .catch(async error => { throw new Error(`${error.message}\npage: ${await page.locator('main').innerText()}\nAPI: ${seen.join(', ')}`); });
  const facts = await page.locator('#release-status dl').innerText();
  assert.match(facts, new RegExp(`Version\\s+${version}\\s+Digest\\s+${digest}`));
  await submit(page, 'approve', 'Approve ' + version);
  // Approved, then still approved from the server after a reload: no Approve control either time.
  for (const reload of [false, true]) {
    if (reload) await page.reload();
    await page.getByText('Approved. The registry publishes it shortly, then it appears on its package page.', {exact:true}).waitFor();
    assert.equal(await page.getByRole('link', {name:'its package page', exact:true}).getAttribute('href'), '/packages/@atlas/net/');
    assert.equal(await page.getByRole('button', {name:'Approve ' + version}).count(), 0);
  }
  assert.deepEqual(statusOf(seen, /(publications|reviews)\//).map(line => line.replace(id, 'I').replace(digest, 'D')),
    ['GET /v1/publications/I 200', 'POST /v1/reviews/I/D/approve 204', 'GET /v1/publications/I 200']);
});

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
async function answerInvitation(page, website, answer, expected) {
  await page.goto(website + '/publishers/mine/');
  await clickAndSee(cardNamed(page, '@atlas').last(), page, answer, expected);
}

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

    await answerInvitation(evePage, website, 'Decline', 'Invitation declined.');

    await adaPage.reload();
    await fill(adaPage, 'GitHub login', 'wren');
    await submitSeeing(adaPage, 'invite', 'Invite member', 'Invitation sent.');

    await answerInvitation(evePage, website, 'Accept', 'No pending invitations.');

    // Eve switches between @wren and @atlas on /publishers/mine/ and the console remembers @atlas.
    await evePage.goto(website + '/publishers/mine/');
    await evePage.getByRole('navigation', {name:'@atlas actions'}).getByRole('link', {name:'Settings', exact:true}).click();
    await evePage.waitForURL(website + '/publishers/atlas/settings/');

    // As an ordinary member of @atlas, Eve is refused on publisher edit, invites and package grants.
    const expectRefused = async (field, value, action, button, message, route) => {
      await fill(evePage, field, value);
      await submitSeeing(evePage, action, button, message);
      assert.ok(eveSeen.some(line => route.test(line)), eveSeen.join(', '));
    };
    await expectRefused('Display name', 'Unauthorized edit', 'publisher-edit', 'Save publisher', 'You do not have permission to change this publisher.', /^PATCH \/v1\/organizations\/[^/]+ 403$/);
    await expectRefused('GitHub login', 'octocat', 'invite', 'Invite member', 'Only a publisher custodian can manage members.', /^POST \/v1\/organizations\/[^/]+\/invitations 403$/);
    const adminDenied = 'Only the package administrator can manage package permissions.';
    await cardNamed(evePage, '@atlas/net').getByText(adminDenied, {exact:true}).waitFor();

    // Ada promotes Eve to custodian; Eve still cannot manage package permissions on @atlas/net (not package admin).
    await setRole(adaPage, 'wren', 'custodian');
    await evePage.reload();
    await cardNamed(evePage, '@atlas/net').getByText(adminDenied, {exact:true}).waitFor();

    // Ada (sole package admin) grants, renews and revokes publish-release for wren, then demotes and removes wren.
    await adaPage.reload();
    const adaNet = cardNamed(adaPage, '@atlas/net');
    await grantPublish(adaPage, adaNet, 'wren');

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

// Rebinding [PACKAGE-HOSTED-ROUTES-CONSOLE-PACKAGES] [PACKAGE-PUBLISH]: rebinding a bound package logs an
// append-only event and records the quarantine, but while extra security is off (owner order) releases are not
// paused: the rebound branch's release panel is offered at once and the registry accepts the request.
async function rebindPackage(page, website, seen) {
  await createPackage(page, website, 'rebind');
  await chooseRepository(page, 'atlas/net');
  await label(page, 'Release branch').selectOption('release');
  await submitAndLand(page, website, 'repository-link', 'Connect source repository', '/packages/@atlas/rebind/release/');
  await page.goto(website + '/packages/@atlas/rebind/settings/');
  await label(page, 'Repository').waitFor();
  await chooseRepository(page, 'atlas/net');
  await label(page, 'Release branch').selectOption('main');
  await submitAndLand(page, website, 'repository-link', 'Change source repository', '/packages/@atlas/rebind/release/');
  const paused = /^The source repository changed, so releases are paused until \d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ UTC\. Request this release after then\.$/;
  // The release page offers the head of the rebound branch: no pause, nothing withheld.
  await latestChecked(page, 'main');
  await page.getByText('Version e1.r1', {exact:true}).waitFor();
  assert.equal(await page.getByText(paused).count(), 0);
  assert.equal(await page.getByRole('button', {name:'Request release'}).count(), 1);
  assert.equal(await page.locator('form[data-console-action="release"]').count(), 1);
  // Settings show the new branch and no pause either.
  await page.goto(website + '/packages/@atlas/rebind/settings/');
  await label(page, 'Repository').waitFor();
  assert.equal(await label(page, 'Release branch').inputValue(), 'main');
  assert.equal(await page.getByText(paused).count(), 0);
  // The registry accepts a new release for the rebound package at once.
  const before = seen.length;
  await page.goto(website + '/packages/@atlas/rebind/release/');
  await latestChecked(page, 'main');
  const [accepted] = await Promise.all([
    page.waitForResponse(response => response.request().method() === 'POST' && /\/v1\/packages\/[^/]+\/releases$/.test(new URL(response.url()).pathname)),
    submit(page, 'release', 'Request release'),
  ]);
  assert.equal(accepted.status(), 201);
  assertSingleReleaseCreated(seen, before);
}

function assertSingleReleaseCreated(seen, before) {
  const tail = seen.slice(before);
  assert.equal(statusOf(tail, /^POST \/v1\/packages\/[^/]+\/releases 201$/).length, 1, tail.join(', '));
}

// A session refusal during signing returns to the same unsigned intent and obtains a fresh challenge.
async function laterOneTapRelease(page, website, seen) {
  await page.goto(website + '/packages/@atlas/net/release/');
  await latestChecked(page, 'main');
  await page.getByText('Version e1.r2', {exact:true}).waitFor();
  const before = seen.length;
  let refusedIntent;
  await page.route('**/v1/releases/*/authorizations', async route => {
    if (route.request().method() !== 'POST' || refusedIntent) return route.fallback();
    const path = new URL(route.request().url()).pathname;
    refusedIntent = path.split('/')[3];
    seen.push('POST ' + path + ' 401');
    await route.fulfill({
      status: 401,
      headers: {'Access-Control-Allow-Origin': website, 'Access-Control-Allow-Credentials': 'true'},
      json: {code: 'auth.session-required', status: 401},
    });
  });
  await submit(page, 'release', 'Request release');
  // The fixture session is valid at sign-in, so the real console resumes immediately.
  await page.getByRole('button', {name:'Sign with your passkey', exact:true}).waitFor();
  await page.waitForFunction(() => new URLSearchParams(location.search).has('intent'));
  assert.equal(new URL(page.url()).searchParams.get('intent'), refusedIntent);
  assert.equal(await page.getByRole('button', {name:'Request release', exact:true}).count(), 0);
  await submit(page, 'sign', 'Sign with your passkey');
  await landsOnStatus(page, website, seen);
  assert.equal(new URL(page.url()).searchParams.get('release'), refusedIntent);
  assertSingleReleaseCreated(seen, before);
  assert.deepEqual(statusOf(seen.slice(before), /\/(enrollment-challenges|enrollments|challenges|authorizations) \d+$/).map(line => line.replace(refusedIntent, 'I')), [
    'POST /v1/releases/I/challenges 200', 'POST /v1/releases/I/authorizations 401',
    'POST /v1/releases/I/challenges 200', 'POST /v1/releases/I/authorizations 200']);
}

// One fixture person (`code`) signed in on a page whose API requests reach the live listener on `port`.
const signedIn = (browser, port, code, journey) => withHostedPage(browser, async ({page, website, api}) => {
  assert.match(port, /^[0-9]{4,5}$/);
  const seen = [];
  await proxyApi(page, api, port, seen);
  await signInAs(page, api, seen, code);
  await journey({page, website, seen});
});

const checkLiveRelease = (browser, port) => signedIn(browser, port, 'fixture-callback-code', async ({page, website, seen}) => {
  await createPublisher(page, website, seen);
  await linkRepository(page, website, seen);
  await twoPersonPublishers(browser, port, page, website, seen);
  await manifestPreview(page, website, seen);
  await releaseLatest(page, website, seen);
  await laterOneTapRelease(page, website, seen);
  await rebindPackage(page, website, seen);
  console.error('live release: ' + statusOf(seen, /releases 201$/)[0]);
});

module.exports = { checkLiveRelease, checkLiveReview };
