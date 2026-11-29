// Chromium journey through the account-driven publisher, package and release console. The guest
// builds every request; these mocks assert methods, paths, canonical bodies and CSRF on each mutation.
const assert = require('node:assert/strict');
const { withHostedPage } = require('./registry-browser-fixture.cjs');

const csrfToken = 'sha256:' + 'd'.repeat(64);
const org = '22222222-2222-4222-8222-222222222222';
const otherOrg = '55555555-5555-4555-8555-555555555555';
const pkg = '33333333-3333-4333-8333-333333333333';
const member = '44444444-4444-4444-8444-444444444444';
const otherMember = '77777777-7777-4777-8777-777777777777';
const grant = '66666666-6666-4666-8666-666666666666';
const invitation = '88888888-8888-4888-8888-888888888888';
const commit = '0123456789abcdef0123456789abcdef01234567';
const scope = `/v1/organizations/${org}/packages/${pkg}`;
const packagePath = '/packages/@acme/net';

function fixture() {
  return {
    organizations: [], packages: [], members: [], grants: [], pending: [], override: null, calls: [],
  };
}

function headers(website) {
  return {'access-control-allow-origin': website, 'access-control-allow-credentials': 'true',
    'access-control-allow-methods': 'GET,POST,PATCH', 'access-control-allow-headers': 'Content-Type,X-CSRF-Token'};
}

function reply(route, website, status, body = {}) {
  return route.fulfill({status, headers: headers(website), contentType: 'application/json', body: JSON.stringify(body)});
}

function record(state, route) {
  const request = route.request();
  const url = new URL(request.url());
  const call = {method: request.method(), path: url.pathname + url.search,
    body: request.postData(), csrf: request.headers()['x-csrf-token']};
  if (!['GET', 'OPTIONS'].includes(call.method)) assert.equal(call.csrf, csrfToken, call.method + ' ' + call.path);
  state.calls.push(call);
  return call;
}

function sourceResolution() {
  return {commit, message: 'Network tools <ready>', author: 'Ada <ada@example.test>', date: '2026-11-29'};
}

function publicCatalog() {
  return {packages: [{key:'@acme/net', summary:'Network tools', keywords:['networking'], warnings:[], releases:[{
    digest:'sha256:' + 'a'.repeat(64), epoch:1, ordinal:1, publisherId:org, publisherName:'Acme', licenseExpression:'MIT', notices:[],
  }]}]};
}

function controlReply(state, call) {
  const {method, path} = call;
  if (path === '/v1/account') return [200, {organizations:state.organizations, packages:state.packages}];
  if (path === '/v1/invitations' && method === 'GET') return [200, {invitations:state.pending}];
  if (path === '/v1/packages' && method === 'GET') return [200, publicCatalog()];
  if (path === `/v1/organizations/${org}` && method === 'GET') return [200, {members:state.members}];
  if (path === `${scope}/permissions` && method === 'GET') return [200, {permissions:state.grants, members:state.members}];
  if (path === `${scope}/repository-candidates`) return [200, {candidates:[{repositoryId:'4242', fullName:'acme/net', defaultBranch:'main'}]}];
  if (path === `${scope}/repository-candidates/4242/branches`) return [200, {defaultBranch:'main', branches:['develop', 'main']}];
  if (path === `${scope}/source-resolutions?ref=branch:main`) return [200, sourceResolution()];
  return null;
}

function organizationReply(state, call) {
  if (call.method === 'POST' && call.path === '/v1/organizations') {
    const body = JSON.parse(call.body);
    state.organizations.push({id:org, handle:body.handle, name:body.name});
    return [201, {id:org, handle:body.handle, name:body.name}];
  }
  if (call.method === 'POST' && call.path === `/v1/organizations/${org}/packages`) {
    const body = JSON.parse(call.body);
    state.packages.push({id:pkg, key:`@acme/${body.name}`, organizationId:org, epoch:1, nextOrdinal:1,
      bound:false, repositoryId:null, branch:null, subdirectory:null});
    return [201, {id:pkg, key:`@acme/${body.name}`}];
  }
  return null;
}

function packageReply(state, call) {
  if (call.method === 'POST' && call.path === `/v1/packages/${pkg}/repository`) {
    Object.assign(state.packages[0], {bound:true, ...JSON.parse(call.body)});
    return [201, {}];
  }
  if (call.method === 'POST' && call.path === `/v1/packages/${pkg}/releases`) return [201, {}];
  if (call.method === 'POST' && call.path === `${scope}/permissions`) {
    state.grants.push({id:grant, githubLogin:'octocat', permission:'publish-release', state:'active', expiresAt:'2027-01-02'});
    return [201, {}];
  }
  if (call.method === 'POST' && call.path.endsWith('/role')) {
    state.members[0].role = JSON.parse(call.body).role;
    return [204, {}];
  }
  return null;
}

async function routeApi(page, api, website, state, session) {
  await page.route(url => url.origin === api, route => {
    if (route.request().method() === 'OPTIONS') return reply(route, website, 204, {});
    const call = record(state, route);
    if (call.path === '/v1/auth/session') return reply(route, website, session.value,
      {authenticated:session.value === 200, csrfToken, githubLogin:'ada'});
    if (state.override) {
      const override = state.override;
      state.override = null;
      return reply(route, website, override.status, override.body);
    }
    const result = controlReply(state, call) ?? organizationReply(state, call) ?? packageReply(state, call);
    if (result) return reply(route, website, ...result);
    if (['POST', 'PATCH'].includes(call.method)) return reply(route, website, 204, {});
    return reply(route, website, 404, {code:'not-found'});
  });
}

function lastCall(state, method, path, body) {
  const call = state.calls.findLast(item => item.method === method && item.path === path);
  assert.ok(call, `${method} ${path} was requested`);
  assert.equal(call.body, body === undefined ? null : body);
  if (method !== 'GET') assert.equal(call.csrf, csrfToken);
}

async function submit(page, action, button) {
  const form = page.locator(`form[data-console-action="${action}"]`).last();
  await form.getByRole('button', {name:button, exact:true}).click();
}

async function createJourney(page, state, website) {
  await page.goto(website + '/packages/mine/');
  await page.getByRole('heading', {name:'Your packages', exact:true}).waitFor();
  await page.getByRole('link', {name:'Publish a package', exact:true}).click();
  await page.waitForURL(website + '/publishers/new/?next=package');
  await page.getByLabel('Handle', {exact:true}).fill('acme');
  await page.getByLabel('Display name', {exact:true}).fill('Acme');
  await submit(page, 'publisher-create', 'Create publisher');
  await page.waitForURL(website + '/publishers/acme/packages/new/');
  lastCall(state, 'POST', '/v1/organizations', '{"handle":"acme","name":"Acme"}');
  await page.getByRole('heading', {name:'Create a package', exact:true}).waitFor();
  await page.getByLabel('Package name', {exact:true}).fill('net');
  await submit(page, 'package-create', 'Create package');
  await page.waitForURL(website + packagePath + '/settings/');
  lastCall(state, 'POST', `/v1/organizations/${org}/packages`, '{"name":"net"}');
}

async function linkRepository(page, state, website) {
  await page.getByLabel('Repository', {exact:true}).waitFor();
  await checkControls(page);
  await page.getByLabel('Repository', {exact:true}).selectOption({label:'acme/net'});
  await page.getByLabel('Release branch', {exact:true}).waitFor();
  assert.equal(await page.getByLabel('Release branch', {exact:true}).inputValue(), 'main');
  await page.getByLabel('Subdirectory', {exact:true}).fill('packages/net');
  await submit(page, 'repository-link', 'Link repository');
  await page.waitForURL(website + packagePath + '/release/');
  lastCall(state, 'POST', `/v1/packages/${pkg}/repository`, '{"branch":"main","repositoryId":"4242","subdirectory":"packages/net"}');
}

async function releaseLatest(page, state, website) {
  await page.getByRole('button', {name:'Release latest from main', exact:true}).waitFor();
  assert.equal(await page.getByRole('button', {name:'Request release', exact:true}).isDisabled(), true);
  assert.equal(await page.getByText('Resolve a source to enable release.').isVisible(), true);
  await page.getByRole('button', {name:'Release latest from main', exact:true}).click();
  await page.getByRole('heading', {name:'Resolved commit', exact:true}).waitFor();
  assert.equal(await page.locator('.console-resolution ready').count(), 0);
  assert.match(await page.locator('.console-resolution').innerText(), /Network tools <ready>/);
  assert.equal(await page.getByLabel('Version', {exact:true}).inputValue(), 'e1.r1');
  await submit(page, 'release', 'Request release');
  await page.waitForURL(website + packagePath + '/');
  lastCall(state, 'POST', `/v1/packages/${pkg}/releases`, `{"commit":"${commit}","epoch":1,"ordinal":1}`);
  await page.getByRole('heading', {name:'@acme/net', exact:true}).waitFor();
}

async function outsideBranch(page, state, website) {
  await page.goto(website + packagePath + '/release/');
  await page.getByRole('radio', {name:'Tag', exact:true}).check();
  await page.getByLabel('Source value', {exact:true}).fill('v1.0.0');
  state.override = {status:409, body:{code:'source.outside-branch'}};
  await submit(page, 'resolve', 'Resolve');
  await page.getByText('That tag/commit is not on the release branch main.', {exact:true}).waitFor();
  lastCall(state, 'GET', `${scope}/source-resolutions?ref=tag:v1.0.0`);
}

async function publisherSwitcher(page, state, website) {
  state.organizations.push({id:otherOrg, handle:'atlas', name:'Atlas'});
  await page.goto(website + '/publishers/mine/');
  await page.getByRole('heading', {name:'@atlas', exact:true}).waitFor();
  const headings = await page.locator('.console-card h2').allTextContents();
  assert.deepEqual(headings.slice(0, 2), ['@acme', '@atlas']);
  await page.locator('nav[aria-label="@atlas actions"]').getByRole('link', {name:'Settings'}).click();
  await page.getByRole('heading', {name:'@atlas settings', exact:true}).waitFor();
  await page.goto(website + '/publishers/mine/');
  await page.getByRole('heading', {name:'@atlas', exact:true}).waitFor();
  assert.equal((await page.locator('.console-card h2').allTextContents())[0], '@atlas');
}

async function publisherControls(page, state, website) {
  state.members = [{id:member, githubLogin:'ada', role:'custodian', state:'active'},
    {id:otherMember, githubLogin:'octocat', role:'member', state:'active'}];
  await page.goto(website + '/publishers/acme/settings/');
  await page.getByRole('heading', {name:'@acme settings', exact:true}).waitFor();
  await page.getByLabel('Display name', {exact:true}).fill('Acme Labs');
  await page.getByLabel('Description', {exact:true}).fill('Networking tools');
  await submit(page, 'publisher-edit', 'Save publisher');
  await page.getByText('Publisher settings saved.', {exact:true}).waitFor().catch(async error => { console.error(await page.locator('main').innerText(), state.calls); throw error; });
  lastCall(state, 'PATCH', `/v1/organizations/${org}`, '{"description":"Networking tools","name":"Acme Labs"}');
  await page.getByLabel('GitHub login', {exact:true}).fill('newcat');
  await submit(page, 'invite', 'Invite member');
  await page.getByText('Invitation sent.', {exact:true}).waitFor();
  lastCall(state, 'POST', `/v1/organizations/${org}/invitations`, '{"githubLogin":"newcat"}');
}

async function memberControls(page, state) {
  const row = page.locator('tr').filter({has:page.getByText('octocat', {exact:true})});
  await row.getByLabel('Role for octocat', {exact:true}).selectOption('custodian');
  await row.getByRole('button', {name:'Change role'}).click();
  await page.getByText('Member role changed.', {exact:true}).waitFor();
  lastCall(state, 'POST', `/v1/organizations/${org}/memberships/${otherMember}/role`, '{"role":"custodian"}');
  state.override = {status:409, body:{code:'organization.last-custodian'}};
  const own = page.locator('tr').filter({has:page.getByText('ada', {exact:true})});
  await own.getByRole('button', {name:'Remove member'}).click();
  await page.getByText('A publisher must keep at least one custodian. Hand over custodianship first.', {exact:true}).waitFor();
  lastCall(state, 'POST', `/v1/organizations/${org}/memberships/${member}/revoke`);
  state.override = {status:403, body:{code:'organization.not-custodian'}};
  await page.getByLabel('GitHub login', {exact:true}).fill('newcat');
  await submit(page, 'invite', 'Invite member');
  await page.getByText('Only a publisher custodian can manage members.', {exact:true}).waitFor();
}

async function permissionControls(page, state) {
  const panel = page.locator('.console-card').filter({has:page.getByRole('heading', {name:'@acme/net', exact:true})});
  await panel.getByLabel('Member', {exact:true}).selectOption({label:'octocat'});
  await panel.getByLabel('Expiry date (optional)', {exact:true}).fill('2027-01-02');
  await panel.getByRole('button', {name:'Grant publish-release'}).click();
  await page.getByText('Publish-release permission granted.', {exact:true}).waitFor();
  lastCall(state, 'POST', `${scope}/permissions`, `{"expiresAt":"2027-01-02","membershipId":"${otherMember}","permission":"publish-release"}`);
  state.override = {status:403, body:{code:'package.not-administrator'}};
  await panel.getByRole('button', {name:'Grant publish-release'}).click();
  await page.getByText('Only the package administrator can manage package permissions.', {exact:true}).waitFor();
  state.override = null;
  state.grants = [{id:grant, githubLogin:'octocat', permission:'publish-release', state:'active', expiresAt:'2027-01-02'}];
  await page.reload();
  const revoked = page.locator('.console-grant').filter({hasText:'octocat'});
  await revoked.getByRole('button', {name:'Revoke publish-release'}).click();
  await page.getByText('Publish-release permission revoked.', {exact:true}).waitFor();
  lastCall(state, 'POST', `${scope}/permissions/${grant}/revoke`);
}

async function invitationControls(page, state, website) {
  state.pending = [{id:invitation, organizationHandle:'atlas', organizationName:'Atlas'}];
  await page.goto(website + '/publishers/mine/');
  const card = page.locator('.console-card').filter({has:page.getByRole('heading', {name:'@atlas', exact:true})}).last();
  await card.getByRole('button', {name:'Decline', exact:true}).click();
  await page.getByText('Invitation declined.', {exact:true}).waitFor();
  lastCall(state, 'POST', `/v1/invitations/${invitation}/decline`);
}

async function checkControls(page) {
  const size = await page.viewportSize();
  for (const width of [390, 768, 1440]) {
    await page.setViewportSize({width, height:900});
    const select = page.getByLabel('Repository', {exact:true});
    assert.equal(await select.evaluate(node => getComputedStyle(node).appearance), 'none');
    assert.ok((await select.boundingBox()).height >= 44);
    assert.match(await page.locator('h1').evaluate(node => getComputedStyle(node).fontFamily), /Georgia/);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  }
  await page.setViewportSize(size);
}

const checkHostedRelease = browser => withHostedPage(browser, async ({page, website, api, failures}) => {
  const state = fixture();
  const session = {value:401};
  await routeApi(page, api, website, state, session);
  await page.goto(website + '/packages/mine/');
  await page.getByRole('link', {name:'Sign in with GitHub', exact:true}).waitFor();
  assert.equal(await page.locator('[data-console-workspace]').isVisible(), false);
  session.value = 200;
  await createJourney(page, state, website);
  await linkRepository(page, state, website);
  await releaseLatest(page, state, website);
  await outsideBranch(page, state, website);
  await publisherSwitcher(page, state, website);
  await publisherControls(page, state, website);
  await memberControls(page, state);
  await permissionControls(page, state);
  await invitationControls(page, state, website);
  await page.goto(website + '/release/');
  await page.waitForURL(website + '/packages/mine/');
  await page.getByRole('heading', {name:'Your packages', exact:true}).waitFor();
  assert.deepEqual(failures, []);
});

module.exports = { checkHostedRelease, submit };
