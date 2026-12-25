// Chromium journey through the account-driven publisher, package and release console. The guest
// builds every request; these mocks assert methods, paths, canonical bodies and CSRF on each mutation.
const assert = require('node:assert/strict');
const { withHostedPage, open, openRedirect, follow, followTo, fill, fitsViewport, overflowing } = require('./registry-browser-fixture.cjs');
const { checkReleasePanel, checkSourceModal, refusalOnField } = require('./registry-hosted-release-form.cjs');

const csrfToken = 'sha256:' + 'd'.repeat(64);
const org = '22222222-2222-4222-8222-222222222222';
const otherOrg = '55555555-5555-4555-8555-555555555555';
const pkg = '33333333-3333-4333-8333-333333333333';
const member = '44444444-4444-4444-8444-444444444444';
const otherMember = '77777777-7777-4777-8777-777777777777';
const grant = '66666666-6666-4666-8666-666666666666';
const invitation = '88888888-8888-4888-8888-888888888888';
const commit = '0123456789abcdef0123456789abcdef01234567';
const tagged = 'fedcba9876543210fedcba9876543210fedcba98';
const installUrl = 'https://github.com/apps/osprey-packages/installations/new';
const intent = '99999999-9999-4999-8999-999999999999';
const flashPkg = '77777777-7777-4777-8777-777777777777';
const fsPkg = '88888888-8888-4888-8888-888888888888';
const refusedPkg = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const scope = `/v1/organizations/${org}/packages/${pkg}`;
const packagePath = '/packages/@acme/net';

function fixture() {
  return {
    organizations: [], packages: [], members: [], grants: [], pending: [], override: null, calls: [], publication: [],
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
  if (/^\/v1\/organizations\/[0-9a-f-]+\/packages\/[0-9a-f-]+\/repository-candidates$/.test(path)) return [200, {installUrl, repositories:[{id:'4242', fullName:'acme/net', defaultBranch:'main', private:false}]}];
  if (/\/repository-candidates\/4242\/branches$/.test(path)) return [200, {defaultBranch:'main', branches:['develop', 'main']}];
  if (path === `${scope}/source-resolutions?ref=branch:main`) return [200, sourceResolution()];
  if (path === `${scope}/source-resolutions?ref=tag:v2.0.0`) return [200, {...sourceResolution(), commit:tagged, message:'Tagged v2'}];
  if (path === `${scope}/manifest-preview`) return [200, {commit, name:'@acme/web', license:'MIT', summary:'Network <tools>', keywords:['http', 'web'],
    problem:'osprey.toml names @acme/web, not @acme/net, so a release would be refused.'}];
  if (path === `/v1/packages/${pkg}/workflow-publishers` && method === 'GET') return [200, {workflows:[]}];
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
    return [201, {id:pkg, name:body.name}];
  }
  return null;
}

function packageReply(state, call) {
  const bind = call.method === 'POST' && /^\/v1\/packages\/([0-9a-f-]+)\/repository$/.exec(call.path);
  if (bind) {
    // GitHub refuses the bind of a package whose repository this person does not administer.
    if (bind[1] === refusedPkg) return [403, {code:'repository.github-admin-required', status:403}];
    if (state.pendingBinding?.id === bind[1] && state.pendingBinding.times > 0) {
      state.pendingBinding.times -= 1;
      return [409, {code:'repository.verification-pending', status:409}];
    }
    Object.assign(state.packages.find(item => item.id === bind[1]), {bound:true, ...JSON.parse(call.body)});
    return [201, {}];
  }
  if (call.method === 'POST' && call.path === `/v1/packages/${pkg}/releases`) return [201, {id:intent}];
  // The release moves on while its status page is open: each read answers the next stage, holding the last.
  if (call.method === 'GET' && call.path === `/v1/publications/${intent}` && state.publication.length)
    return state.publication.length > 1 ? state.publication.shift() : state.publication[0];
  if (call.method === 'POST' && call.path === `/v1/releases/${intent}/challenges`) return [200, {publicKey:{allowCredentials:[], challenge:'Y2hhbGxlbmdl'}}];
  if (call.method === 'POST' && call.path === `${scope}/permissions`) {
    state.grants.push({id:grant, githubLogin:'octocat', permission:'publish-release', state:'active', expiresAt:'2027-01-02'});
    return [201, {}];
  }
  if (call.method === 'POST' && call.path.endsWith('/role')) {
    state.members.find(row => call.path.includes(row.id)).role = JSON.parse(call.body).role;
    return [204, {}];
  }
  return null;
}

// Choose acme/net: its default branch, main, is preselected.
async function chooseRepository(page) {
  await page.getByLabel('Repository', {exact:true}).selectOption({label:'acme/net'});
  await page.getByLabel('Release branch', {exact:true}).waitFor();
  assert.equal(await page.getByLabel('Release branch', {exact:true}).inputValue(), 'main', 'default branch preselected');
}

async function routeApi(page, api, website, state, session) {
  await page.route(url => url.origin === api, route => {
    if (route.request().method() === 'OPTIONS') return reply(route, website, 204, {});
    const call = record(state, route);
    // GitHub sign-in, collapsed: the callback lands on the configured /packages/mine/ with a session
    // (a refresh, since Playwright does not route the target of a fulfilled redirect).
    if (call.path === '/v1/auth/github/start') {
      session.value = 200;
      return route.fulfill({contentType:'text/html', body:`<meta http-equiv="refresh" content="0; url=${website}/packages/mine/">`});
    }
    if (call.path === '/v1/auth/session') return reply(route, website, session.value,
      {authenticated:session.value === 200, csrfToken, githubLogin:'ada'});
    // An override answers the next call, or the next call to its `path` when it names one.
    if (state.override && (!state.override.path || state.override.path === call.path)) {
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

// Submit the console form `action` and wait for `words` on the page.
async function submitSeeing(page, action, button, words) {
  await submit(page, action, button);
  await page.getByText(words, {exact:true}).waitFor();
}

// Submit the console form `action` and wait until the browser reaches `website` + `landed`.
async function submitAndLand(page, website, action, button, landed) {
  await submit(page, action, button);
  await page.waitForURL(website + landed);
}

// Submit the console form `action`, wait for the page it lands on, and check the request it sent.
async function submitTo(page, state, website, action, button, landed, method, path, body) {
  await submitAndLand(page, website, action, button, landed);
  lastCall(state, method, path, body);
}

// Invite `login` from the publisher settings and wait for the console's `answer`.
async function invite(page, login, answer) {
  await fill(page, 'GitHub login', login);
  await submit(page, 'invite', 'Invite member');
  await page.getByText(answer, {exact:true}).waitFor();
}

// Signed out, Publish a package keeps its destination through GitHub sign-in; a stored destination
// that is not a console page is dropped [PACKAGE-HOSTED-ROUTES-CONSOLE-PACKAGES].
async function signInJourney(page, state, website, session) {
  await openRedirect(page, website, '/packages/mine/', '/signin/');
  await page.evaluate(() => sessionStorage.setItem('registry-return', '//evil.example/'));
  session.value = 200;
  await open(page, website, '/packages/mine/', 'Your packages');
  assert.equal(page.url(), website + '/packages/mine/');
  assert.equal(await page.evaluate(() => sessionStorage.getItem('registry-return')), null);
  session.value = 401;
  await openRedirect(page, website, '/publishers/new/?next=package', '/signin/');
  assert.equal(await page.evaluate(() => sessionStorage.getItem('registry-return')), '/publishers/new/?next=package');
  await followTo(page, 'link', 'Sign in with GitHub', website + '/publishers/new/?next=package');
  await page.getByLabel('Handle', {exact:true}).waitFor();
  assert.equal(session.value, 200);
  lastCall(state, 'GET', '/v1/auth/github/start');
}

async function createJourney(page, state, website) {
  await open(page, website, '/packages/mine/', 'Your packages');
  await followTo(page, 'link', 'Publish a package', website + '/publishers/new/?next=package');
  await fill(page, 'Handle', 'acme');
  await fill(page, 'Display name', 'Acme');
  await submitTo(page, state, website, 'publisher-create', 'Create publisher', '/publishers/acme/packages/new/', 'POST', '/v1/organizations', '{"handle":"acme","name":"Acme"}');
  await page.getByRole('heading', {name:'Create a package', exact:true}).waitFor();
  await fill(page, 'Package name', 'net');
  await submitTo(page, state, website, 'package-create', 'Create package', packagePath + '/settings/', 'POST', `/v1/organizations/${org}/packages`, '{"name":"net"}');
}

// Intercept timers >= 1000 ms so tests assert exact production delays without sleeping:
// 'fast' fires a bounded quota in 1 ms (retry loops); 'manual' holds callbacks until flushed after each UI state.
async function installFastTimers(page) {
  await page.addInitScript(() => {
    const realSetTimeout = window.setTimeout.bind(window);
    window.__pendingTimers = [];
    window.__flushNextTimer = () => {
      const next = window.__pendingTimers.shift();
      if (!next) return false;
      next();
      return true;
    };
    const recordDelay = ms => {
      const recorded = JSON.parse(sessionStorage.getItem('__test_delays') || '[]');
      recorded.push(ms);
      sessionStorage.setItem('__test_delays', JSON.stringify(recorded));
    };
    window.setTimeout = (fn, delay = 0, ...args) => {
      const ms = Number(delay) || 0;
      const mode = sessionStorage.getItem('__test_timer_mode') || '';
      if (ms >= 1000 && mode === 'manual') {
        recordDelay(ms);
        const id = realSetTimeout(() => {}, 600000);
        window.__pendingTimers.push(() => { clearTimeout(id); fn(...args); });
        return id;
      }
      const quota = Number(sessionStorage.getItem('__test_timer_quota') || '0');
      if (ms >= 1000 && mode === 'fast' && quota > 0) {
        sessionStorage.setItem('__test_timer_quota', String(quota - 1));
        recordDelay(ms);
        return realSetTimeout(fn, 1, ...args);
      }
      return realSetTimeout(fn, ms, ...args);
    };
  });
}

async function armFastTimers(page, quota) {
  await page.evaluate(n => {
    sessionStorage.setItem('__test_timer_mode', 'fast');
    sessionStorage.setItem('__test_timer_quota', String(n));
    sessionStorage.setItem('__test_delays', '[]');
  }, quota);
}

async function armManualTimers(page) {
  await page.evaluate(() => {
    sessionStorage.setItem('__test_timer_mode', 'manual');
    sessionStorage.setItem('__test_timer_quota', '0');
    sessionStorage.setItem('__test_delays', '[]');
    window.__pendingTimers = [];
  });
}

async function flushTimer(page) {
  await page.waitForFunction(() => window.__pendingTimers.length > 0);
  assert.equal(await page.evaluate(() => window.__flushNextTimer()), true);
}

const recordedDelays = page => page.evaluate(() => JSON.parse(sessionStorage.getItem('__test_delays') || '[]'));

async function linkRepository(page, state, website) {
  await page.getByLabel('Repository', {exact:true}).waitFor();
  assert.equal(await page.getByRole('link', {name:'Give the registry GitHub App access to it', exact:true}).getAttribute('href'), installUrl);
  await checkControls(page);
  await chooseRepository(page);
  await fill(page, 'Subdirectory', 'packages/net');
  // The collector's GitHub check can take longer than a cold start: six pending answers still end bound with the exact production backoff schedule.
  state.pendingBinding = {id:pkg, times:6};
  await armFastTimers(page, 6);
  await submitTo(page, state, website, 'repository-link', 'Connect source repository', packagePath + '/release/', 'POST', `/v1/packages/${pkg}/repository`, '{"branch":"main","repositoryId":"4242","subdirectory":"packages/net"}');
  const attempts = state.calls.filter(call => call.method === 'POST' && call.path === `/v1/packages/${pkg}/repository`);
  assert.equal(attempts.length, 7, 'one click keeps retrying the exact binding while independent verification is pending');
  assert.equal(new Set(attempts.map(call => call.body)).size, 1, 'every retry sends the same binding');
  assert.deepEqual(await recordedDelays(page), [1500, 3000, 5000, 8000, 12000, 16000], 'pending binding retries use the production backoff schedule');
}

// [PACKAGE-HOSTED-ROUTES-CONSOLE-RELEASE-PANEL]: one panel, the branch head preselected with no input, one tap to the passkey step.
async function releaseLatest(page, state, website) {
  const latest = await latestChecked(page);
  lastCall(state, 'GET', `${scope}/source-resolutions?ref=branch:main`);
  assert.equal(await page.getByLabel('Release branch', {exact:true}).count(), 0, 'the release page has no branch picker');
  assert.match(await page.getByRole('link', {name:'Change the release branch in settings'}).getAttribute('href'), /\/settings\/$/);
  assert.equal(await page.getByRole('link', {name:'Grant a workflow in settings', exact:true}).getAttribute('href'), packagePath + '/settings/#workflow-grant');
  for (const gone of ['Resolve', 'Release latest from main']) assert.equal(await page.getByRole('button', {name:gone, exact:true}).count(), 0, gone);
  assert.equal(await page.getByLabel('Source value', {exact:true}).isVisible(), false, 'the source field lives only in the modal');
  assert.equal(await page.getByRole('button', {name:'Request release', exact:true}).isDisabled(), false);
  assert.equal(await page.locator('form[data-console-action="release"] button').count(), 1, 'Request release is the only button');
  await checkReleasePanel(page);
  assert.equal(await page.locator('.console-resolution ready').count(), 0);
  assert.match(await page.locator('.console-resolution').first().innerText(), /Network tools <ready>/);
  assert.match(await latest.locator('xpath=..').innerText(), /0123456/);
  await page.getByText('Version e1.r1', {exact:true}).waitFor();
  await checkControls(page);
  // One tap requests the intent and goes straight on to the passkey challenge; a refused challenge keeps the retry button.
  state.override = {status:403, body:{code:'forbidden'}, path:`/v1/releases/${intent}/challenges`};
  await submitSeeing(page, 'release', 'Request release', 'You need the publish-release permission to sign this release. GitHub Actions releases need no passkey, only your approval on the Approvals page (/approvals/).');
  lastCall(state, 'POST', `/v1/packages/${pkg}/releases`, `{"commit":"${commit}","epoch":1,"ordinal":1}`);
  const requested = state.calls.findLastIndex(call => call.path === `/v1/packages/${pkg}/releases`);
  assert.deepEqual(state.calls.slice(requested + 1).map(call => call.method + ' ' + call.path), [`POST /v1/releases/${intent}/challenges`]);
  assert.equal(await page.locator('form[data-console-action="sign"] input[name="intent"]').inputValue(), intent);
  assert.equal(page.url(), website + packagePath + '/release/');
  await signRefusals(page, state);
}

// The panel's preselected Latest on main radio, once the branch head has loaded into it.
async function latestChecked(page) {
  const latest = page.getByRole('radio', {name:/^Latest on main 0123456$/});
  await latest.waitFor();
  assert.equal(await latest.isChecked(), true, 'the branch head is preselected');
  return latest;
}

// With no passkey on file the retry offers enrolment.
async function signRefusals(page, state) {
  await submitSeeing(page, 'sign', 'Sign with your passkey', 'Enrol a passkey to sign releases. It stays on your device.');
  lastCall(state, 'POST', `/v1/releases/${intent}/challenges`, '{}');
  assert.equal(await page.locator('form[data-console-action="sign"]').count(), 0, await page.locator('main').innerHTML());
  assert.equal(await page.locator('form[data-console-action="enrol"] input[name="intent"]').inputValue(), intent);
  await checkControls(page);
}

// The manifest preview once it says `verdict`: it lists every `expected` field and `alerts` refusals.
async function previewShows(page, verdict, expected, alerts) {
  const preview = page.locator('#manifest-preview');
  await preview.getByText(verdict, {exact:true}).waitFor();
  const text = await preview.innerText();
  for (const field of expected) assert.ok(text.includes(field), text);
  assert.equal(await preview.locator('[role="alert"]').count(), alerts);
  return preview;
}

// The bound package's editor reads the release branch manifest and shows the refusal a release would meet.
async function manifestPreview(page, state, website) {
  await open(page, website, packagePath + '/settings/', '@acme/net settings');
  const preview = await previewShows(page, 'osprey.toml names @acme/web, not @acme/net, so a release would be refused.',
    [`Read from commit ${commit}.`, '@acme/web', 'MIT', 'Network <tools>', 'http, web'], 1);
  lastCall(state, 'GET', `${scope}/manifest-preview`);
  await page.getByText('No workflow can release this package yet.', {exact:true}).waitFor();
  lastCall(state, 'GET', `/v1/packages/${pkg}/workflow-publishers`);
  assert.equal(await preview.locator('tools').count(), 0);
  // The editor keeps what is saved: the linked repository, its branch and subdirectory stay chosen.
  await page.getByLabel('Release branch', {exact:true}).waitFor();
  assert.equal(await page.getByLabel('Repository', {exact:true}).inputValue(), '4242', 'saved repository preselected');
  assert.equal(await page.getByLabel('Release branch', {exact:true}).inputValue(), 'main', 'saved branch preselected');
  assert.equal(await page.getByLabel('Subdirectory', {exact:true}).inputValue(), 'packages/net', 'saved subdirectory kept');
  assert.equal(await page.getByText('Choose a repository from the list.').count(), 0);
  await page.getByRole('button', {name:'Change source repository', exact:true}).waitFor();
  await staleBranchesIgnored(page, website);
  await checkControls(page);
}

// A superseded branch fetch finishing late must never overwrite the newer branch list or reset the user's choice.
async function staleBranchesIgnored(page, website) {
  let holdFirst, releaseFirst, count = 0;
  const firstHeld = new Promise(resolve => { holdFirst = resolve; });
  const firstReleased = new Promise(resolve => { releaseFirst = resolve; });
  const route = '**/repository-candidates/4242/branches';
  await page.route(route, async intercepted => {
    if (++count !== 1) return intercepted.fallback();
    holdFirst();
    await firstReleased;
    return reply(intercepted, website, 200, {defaultBranch:'main', branches:['stale', 'main']});
  });
  const repository = page.getByLabel('Repository', {exact:true});
  await repository.selectOption('4242');
  await firstHeld;
  await repository.selectOption('4242');
  const branch = page.getByLabel('Release branch', {exact:true});
  await branch.waitFor();
  await branch.selectOption('develop');
  const late = page.waitForResponse(response => response.url().endsWith('/repository-candidates/4242/branches'));
  releaseFirst();
  await late;
  await page.waitForTimeout(200);
  await page.unroute(route);
  assert.equal(await branch.inputValue(), 'develop', 'a late superseded branch reply must not reset the chosen branch');
  assert.equal(await branch.locator('option[value="stale"]').count(), 0, 'a late superseded branch reply must not replace the branch list');
}

// [PACKAGE-HOSTED-ROUTES-CONSOLE-RELEASE-MODAL]: another commit, tag or branch is named and resolved only in the modal.
async function sourceDialog(page) {
  await page.getByRole('radio', {name:'Another commit, tag or branch…', exact:true}).check();
  const dialog = page.getByRole('dialog', {name:'Another commit, tag or branch'});
  await dialog.waitFor();
  return dialog;
}

// The dialog's close event is queued after it hides; wait for its handler to recheck `latest`.
async function rechecked(latest, message) {
  await latest.page().waitForFunction(radio => radio.checked, await latest.elementHandle(), {timeout:5000}).catch(() => {});
  assert.equal(await latest.isChecked(), true, message);
}

async function otherSource(page, state, website) {
  await page.goto(website + packagePath + '/release/');
  const latest = await latestChecked(page);
  let dialog = await sourceDialog(page);
  assert.equal(await dialog.getByLabel('Source value', {exact:true}).isVisible(), true);
  await checkSourceModal(dialog);
  await checkControls(page);
  await dialog.getByRole('button', {name:'Cancel', exact:true}).click();
  await dialog.waitFor({state:'hidden'});
  await rechecked(latest, 'Cancel rechecks the latest');
  dialog = await sourceDialog(page);
  await page.keyboard.press('Escape');
  await dialog.waitFor({state:'hidden'});
  await rechecked(latest, 'Escape rechecks the latest');
  dialog = await sourceDialog(page);
  await dialog.getByRole('radio', {name:'Tag', exact:true}).check();
  await dialog.getByLabel('Source value', {exact:true}).fill('v1.0.0');
  state.override = {status:409, body:{code:'source.outside-branch'}};
  await submit(page, 'resolve', 'Use this commit');
  await dialog.getByText('That tag/commit is not on the release branch main.', {exact:true}).waitFor();
  await refusalOnField(dialog, 'That tag/commit is not on the release branch main.');
  assert.equal(await dialog.isVisible(), true, 'a refusal stays in the modal');
  lastCall(state, 'GET', `${scope}/source-resolutions?ref=tag:v1.0.0`);
  await dialog.getByLabel('Source value', {exact:true}).fill('v2.0.0');
  await submit(page, 'resolve', 'Use this commit');
  await dialog.waitFor({state:'hidden'});
  const chosen = page.getByRole('radio', {name:/^Chosen commit fedcba9$/});
  assert.equal(await chosen.isChecked(), true, 'the resolved commit joins the panel checked');
  assert.equal(await latest.isChecked(), false);
  assert.match(await page.locator('#chosen-commit').innerText(), /Tagged v2/);
  await submitSeeing(page, 'release', 'Request release', 'Enrol a passkey to sign releases. It stays on your device.');
  lastCall(state, 'POST', `/v1/packages/${pkg}/releases`, `{"commit":"${tagged}","epoch":1,"ordinal":1}`);
}

// Connect packages to their GitHub source: one repository, branch and folder pattern, one ordinary bind per package.
async function linkEvery(page, state, website) {
  const unlinked = (id, name) => ({id, key:`@acme/${name}`, organizationId:org, epoch:1, nextOrdinal:1, bound:false, repositoryId:null, branch:null, subdirectory:null});
  state.packages.push(unlinked(flashPkg, 'flash-attn'), unlinked(fsPkg, 'fs'), unlinked(refusedPkg, 'web'));
  await open(page, website, '/packages/mine/', 'Your packages');
  await followTo(page, 'link', 'Connect 3 packages to their GitHub source', website + '/packages/mine/?link=all');
  await page.getByRole('heading', {name:'Connect packages to their GitHub source', exact:true}).waitFor();
  await chooseRepository(page);
  await checkControls(page);
  await fill(page, 'Folder pattern', 'src/osprey/packages/{name_}');
  const before = state.calls.length;
  await page.getByRole('button', {name:'Connect 3 packages to this repository', exact:true}).click();
  await page.getByText('Done. Reload to release the linked packages.').waitFor();
  assert.deepEqual(await page.locator('#link-results li').allTextContents(), ['@acme/flash-attn: Connected.', '@acme/fs: Connected.',
    '@acme/web: GitHub does not list your signed-in account as an admin of that repository. Sign in with an account that administers it, or ask its owner for admin access.']);
  const binds = state.calls.slice(before).filter(call => call.method === 'POST');
  assert.deepEqual(binds.map(call => call.path), [flashPkg, fsPkg, refusedPkg].map(id => `/v1/packages/${id}/repository`), 'one bind per unlinked package, never the linked one');
  assert.deepEqual(binds.map(call => JSON.parse(call.body).subdirectory), ['src/osprey/packages/flash_attn', 'src/osprey/packages/fs', 'src/osprey/packages/web']);
  assert.ok(binds.every(call => call.csrf === csrfToken && JSON.parse(call.body).branch === 'main' && JSON.parse(call.body).repositoryId === '4242'));
  state.packages[0].workflowGranted = true;
  await open(page, website, '/packages/mine/', 'Your packages');
  await page.getByRole('link', {name:'Connect 1 package to its GitHub source', exact:true}).waitFor();
  assert.equal(await page.locator('nav[aria-label="@acme/fs actions"]').getByRole('link', {name:'Release'}).count(), 1, 'a linked package can release');
  assert.equal(await page.locator('nav[aria-label="@acme/web actions"]').getByRole('link', {name:'Release'}).count(), 0, 'the refused one stays unlinked');
  await compactRows(page);
  state.packages[0].workflowGranted = false;
  state.packages.splice(1);
}

// #68, #217, #218: publisher-grouped compact rows with filter/sort controls and ungranted workflow notices; a dozen fit a laptop screen.
async function compactRows(page) {
  await page.setViewportSize({width:1440, height:900});
  const rows = page.locator('.console-row');
  assert.deepEqual(await page.locator('.console-group-head h2').allTextContents(), ['@acme']);
  assert.deepEqual(await rows.evaluateAll(items => items.map(item => [...item.querySelectorAll('h3, span')].map(node => node.textContent))), [
    ['@acme/flash-attn', 'Next e1.r1', 'Branch main · src/osprey/packages/flash_attn', 'GitHub Actions: not granted'],
    ['@acme/fs', 'Next e1.r1', 'Branch main · src/osprey/packages/fs', 'GitHub Actions: not granted'],
    ['@acme/net', 'Next e1.r1', 'Branch main · packages/net'],
    ['@acme/web', 'Next e1.r1', 'No source repository yet']]);
  assert.deepEqual(await rows.locator('a[href$="/settings/#workflow-grant"]').evaluateAll(links => links.map(a => a.getAttribute('href'))), [
    '/packages/@acme/flash-attn/settings/#workflow-grant', '/packages/@acme/fs/settings/#workflow-grant']);
  assert.equal(await page.locator('[data-console-workspace] .console-card').count(), 0, 'no package is a card');
  const heights = await rows.evaluateAll(items => items.map(item => item.getBoundingClientRect().height));
  assert.ok(heights.every(height => height <= 64), `row heights ${heights}`);
  assert.ok(12 * Math.max(...heights) < 900 - 200, 'a dozen rows fit one laptop screen');
  await checkControls(page);
  // #217: filter by status, search, and sort via the GET filter bar, then reset back to all rows.
  const applyFilter = async (statusText, expected) => {
    await page.getByRole('button', {name:'Apply', exact:true}).click();
    await page.locator('[role=status]', {hasText:statusText}).waitFor();
    assert.deepEqual(await rows.locator('h3').allTextContents(), expected);
  };
  await page.getByLabel('Status', {exact:true}).selectOption('ungranted');
  await applyFilter('Showing 2 of 4 packages', ['@acme/flash-attn', '@acme/fs']);
  await page.getByLabel('Filter', {exact:true}).fill('flash');
  await applyFilter('Showing 1 of 4 packages', ['@acme/flash-attn']);
  await page.getByRole('link', {name:'Reset', exact:true}).click();
  await page.locator('.console-row h3', {hasText:'@acme/web'}).waitFor();
  await page.getByLabel('Sort', {exact:true}).selectOption('status');
  await applyFilter('Showing 4 of 4 packages', ['@acme/web', '@acme/flash-attn', '@acme/fs', '@acme/net']);
}

async function publisherSwitcher(page, state, website) {
  state.organizations.push({id:otherOrg, handle:'atlas', name:'Atlas'});
  await open(page, website, '/publishers/mine/', '@atlas');
  const headings = await page.locator('.console-card h2').allTextContents();
  assert.deepEqual(headings.slice(0, 2), ['@acme', '@atlas']);
  await checkControls(page);
  await page.locator('nav[aria-label="@atlas actions"]').getByRole('link', {name:'Settings'}).click();
  await page.getByRole('heading', {name:'@atlas settings', exact:true}).waitFor();
  await open(page, website, '/publishers/mine/', '@atlas');
  assert.equal((await page.locator('.console-card h2').allTextContents())[0], '@atlas');
  // With a publisher, Publish a package opens the last publisher's package editor.
  await open(page, website, '/packages/mine/', 'Your packages');
  await followTo(page, 'link', 'Publish a package', website + '/publishers/atlas/packages/new/');
  await page.getByLabel('Package name', {exact:true}).waitFor();
}

async function publisherControls(page, state, website) {
  state.members = [{id:member, githubLogin:'ada', role:'custodian', state:'active'},
    {id:otherMember, githubLogin:'octocat', role:'member', state:'active'}];
  await open(page, website, '/publishers/acme/settings/', '@acme settings');
  await page.getByRole('rowheader', {name:'octocat', exact:true}).waitFor();
  await checkControls(page);
  await fill(page, 'Display name', 'Acme Labs');
  await fill(page, 'Description', 'Networking tools');
  await submit(page, 'publisher-edit', 'Save publisher');
  await page.getByText('Publisher settings saved.', {exact:true}).waitFor().catch(async error => { console.error(await page.locator('main').innerText(), state.calls); throw error; });
  lastCall(state, 'PATCH', `/v1/organizations/${org}`, '{"description":"Networking tools","name":"Acme Labs"}');
  await invite(page, 'newcat', 'Invitation sent.');
  lastCall(state, 'POST', `/v1/organizations/${org}/invitations`, '{"githubLogin":"newcat"}');
}

// Give `login` in member table row `row` the `role`, and check the request.
async function changeRole(page, state, row, login, membership, role) {
  await row.getByLabel(`Role for ${login}`, {exact:true}).selectOption(role);
  await row.getByRole('button', {name:'Change role'}).click();
  await page.getByText('Member role changed.', {exact:true}).waitFor();
  assert.equal(await page.locator('form [data-console-error]').filter({hasText:/\S/}).count(), 1, 'only the latest answer stays on screen');
  lastCall(state, 'POST', `/v1/organizations/${org}/memberships/${membership}/role`, `{"role":"${role}"}`);
}

async function memberControls(page, state) {
  await changeRole(page, state, page.locator('tr').filter({has:page.getByText('octocat', {exact:true})}), 'octocat', otherMember, 'custodian');
  state.override = {status:409, body:{code:'organization.last-custodian'}};
  const own = page.locator('tr').filter({has:page.getByText('ada', {exact:true})});
  await own.getByRole('button', {name:'Remove member'}).click();
  await page.getByText('A publisher must keep at least one custodian. Hand over custodianship first.', {exact:true}).waitFor();
  lastCall(state, 'POST', `/v1/organizations/${org}/memberships/${member}/revoke`);
  // Handover: with octocat now a custodian, ada steps down to member.
  await changeRole(page, state, own, 'ada', member, 'member');
  assert.deepEqual(state.members.map(row => row.role), ['member', 'custodian']);
  state.override = {status:403, body:{code:'organization.not-custodian'}};
  await invite(page, 'newcat', 'Only a publisher custodian can manage members.');
}

// Grant publish-release to `member` until 2027-01-02 from a package card.
async function grantPublish(page, panel, member) {
  await panel.getByLabel('Member', {exact:true}).selectOption({label:member});
  await panel.getByLabel('Expiry date (optional)', {exact:true}).fill('2027-01-02');
  await panel.getByRole('button', {name:'Grant publish-release', exact:true}).click();
  await page.getByText('Publish-release permission granted.', {exact:true}).waitFor();
}

async function assertOverrideRefusal(page, state, container, buttonName, status, code, message) {
  state.override = {status, body:{code}};
  await container.getByRole('button', {name:buttonName}).click();
  await page.getByText(message, {exact:true}).waitFor();
  state.override = null;
}

async function permissionControls(page, state) {
  const panel = page.locator('.console-card').filter({has:page.getByRole('heading', {name:'@acme/net', exact:true})});
  await grantPublish(page, panel, 'octocat');
  lastCall(state, 'POST', `${scope}/permissions`, `{"expiresAt":"2027-01-02T23:59:59Z","membershipId":"${otherMember}","permission":"publish-release"}`);
  await assertOverrideRefusal(page, state, panel, 'Grant publish-release', 403, 'package.not-administrator',
    'Only the package administrator can manage package permissions.');
  state.grants = [{id:grant, githubLogin:'octocat', permission:'publish-release', state:'active', expiresAt:'2027-01-02'}];
  await page.reload();
  const revoked = page.locator('.console-grant').filter({hasText:'octocat'});
  await revoked.getByLabel('New expiry date (optional)', {exact:true}).fill('2028-03-04');
  await revoked.getByRole('button', {name:'Renew publish-release'}).click();
  await page.getByText('Publish-release permission renewed.', {exact:true}).waitFor();
  lastCall(state, 'POST', `${scope}/permissions/${grant}/renew`, '{"expiresAt":"2028-03-04T23:59:59Z"}');
  await assertOverrideRefusal(page, state, revoked, 'Renew publish-release', 409, 'publisher.conflict',
    'Choose an expiry date after today.');
  await revoked.getByRole('button', {name:'Revoke publish-release'}).click();
  await page.getByText('Publish-release permission revoked.', {exact:true}).waitFor();
  lastCall(state, 'POST', `${scope}/permissions/${grant}/revoke`);
}

async function invitationControls(page, state, website) {
  state.pending = [{id:invitation, organizationId:otherOrg, handle:'atlas', name:'Atlas', role:'member', expiresAt:'2026-12-07T00:00:00Z'}];
  await page.goto(website + '/publishers/mine/');
  const card = page.locator('.console-card').filter({has:page.getByRole('heading', {name:'@atlas', exact:true})}).last();
  await card.getByRole('button', {name:'Decline', exact:true}).click();
  await page.getByText('Invitation declined.', {exact:true}).waitFor();
  lastCall(state, 'POST', `/v1/invitations/${invitation}/decline`);
}

// Every visible console control, as [PACKAGE-HOSTED-ROUTES-CONSOLE-CONTROLS] words it: 44 px targets, a
// visible label, hint and error ids that exist, disabled states that say why, the site's faces.
function controlFaults() {
  const faults = [];
  const shown = node => node.getClientRects().length > 0;
  const body = getComputedStyle(document.body).fontFamily;
  const workspace = document.querySelector('[data-console-workspace]');
  for (const node of workspace.querySelectorAll('input:not([type=hidden]), select, textarea, button, .console-card nav a, .console-row nav a')) {
    if (!shown(node)) continue;
    const name = node.id || node.textContent.trim() || node.name;
    const face = node.type === 'radio' ? node.closest('label') : node;
    if (face.getBoundingClientRect().height < 44) faults.push(`${name}: ${face.getBoundingClientRect().height}px tall`);
    if (getComputedStyle(face).fontFamily !== body) faults.push(`${name}: font ${getComputedStyle(face).fontFamily}`);
    if (node.localName === 'select' && getComputedStyle(node).appearance !== 'none') faults.push(`${name}: native select chrome`);
    const described = (node.getAttribute('aria-describedby') ?? node.closest('fieldset')?.getAttribute('aria-describedby') ?? '').split(' ').filter(Boolean);
    if (['input', 'select', 'textarea'].includes(node.localName) && node.type !== 'radio') {
      if (!document.querySelector(`label[for="${node.id}"]`)?.textContent.trim()) faults.push(`${name}: no visible label`);
      if (described.length < 2 || described.some(id => !document.getElementById(id))) faults.push(`${name}: hint or error missing`);
    }
    if (node.disabled && !described.some(id => shown(document.getElementById(id) ?? document.body) && document.getElementById(id)?.textContent.trim())) faults.push(`${name}: disabled without a reason`);
  }
  for (const heading of workspace.querySelectorAll('h1, h2, h3')) {
    if (/mono/i.test(getComputedStyle(heading).fontFamily) || !/Georgia/.test(getComputedStyle(heading).fontFamily)) faults.push(`${heading.textContent}: code face`);
  }
  return faults;
}

// The keyboard focus ring on the first visible field and the first visible button or switcher link the page has
// (a closed modal's fields cannot take focus).
async function focusRing(page) {
  const kinds = ['.console-field :is(input, select):visible', ':is(.console-button, .console-card nav a, .console-row nav a):visible'];
  const present = (await Promise.all(kinds.map(async selector => await page.locator(selector).count() ? selector : ''))).filter(Boolean);
  assert.ok(present.length > 0, 'a focusable console control');
  for (const selector of present) {
    await page.locator(selector).first().focus();
    await page.keyboard.press('Shift+Tab');
    await page.keyboard.press('Tab');
    const ring = await page.evaluate(() => { const style = getComputedStyle(document.activeElement); return `${style.outlineStyle} ${style.outlineWidth}`; });
    assert.equal(ring, 'solid 3px', selector);
  }
}

async function checkControls(page) {
  const size = await page.viewportSize();
  for (const width of [320, 390, 768, 1440]) {
    await page.setViewportSize({width, height:900});
    assert.deepEqual(await page.evaluate(controlFaults), [], `controls at ${width}px`);
    assert.equal(await fitsViewport(page), true, `fits ${width}px: ${page.url()} ${JSON.stringify(await overflowing(page))}`);
  }
  await focusRing(page);
  await page.setViewportSize(size);
}

// [PACKAGE-HOSTED-ROUTES-CONSOLE-RELEASE-STATUS] A signed release's page follows it through fetch, scan and review on its
// own: no reload and no spinner over the last known state.
async function followStatus(page, state, website) {
  const receipt = status => [200, {digest:'sha256:' + 'd'.repeat(64), epoch:1, ordinal:3, status, canApprove:false}];
  state.publication = [[404, {code:'publication.unknown-submission', status:404}], receipt('pending-scan'), receipt('awaiting-admin')];
  const reads = () => state.calls.filter(call => call.method === 'GET' && call.path === `/v1/publications/${intent}`).length;
  const before = reads();
  await armManualTimers(page);
  await page.goto(`${website}/packages/@acme/net/release/?release=${intent}`);
  const status = page.locator('#release-status');
  await status.getByText('Signed. The registry is fetching this commit from GitHub. This status updates on its own.', {exact:true}).waitFor();
  await flushTimer(page);
  await status.getByText('Fetched and frozen. The security scan is running.', {exact:true}).waitFor();
  assert.equal(await status.locator('[role=status] .prose-spinner, .prose-loading').count(), 0, 'a follow-up check never blanks the status');
  await flushTimer(page);
  await status.getByText('Scan passed. Waiting for a release reviewer to approve it.', {exact:true}).waitFor();
  assert.match(await status.locator('dl').innerText(), /Version\s+e1\.r3/);
  assert.equal(reads() - before, 3, 'one read per stage, without reloading the page');
  assert.deepEqual(await recordedDelays(page), [10000, 10000, 10000], 'status follow-up polls on its 10 s cadence');
  state.publication = [];
}

const checkHostedRelease = browser => withHostedPage(browser, async ({page, website, api, failures}) => {
  const state = fixture();
  const session = {value:401};
  await installFastTimers(page);
  await routeApi(page, api, website, state, session);
  await openRedirect(page, website, '/packages/mine/', '/signin/');
  await page.getByRole('link', {name:'Sign in with GitHub', exact:true}).waitFor();
  assert.equal(await page.locator('[data-console-workspace]').isVisible(), false);
  await signInJourney(page, state, website, session);
  await createJourney(page, state, website);
  await linkRepository(page, state, website);
  await releaseLatest(page, state, website);
  await manifestPreview(page, state, website);
  await otherSource(page, state, website);
  await linkEvery(page, state, website);
  await publisherSwitcher(page, state, website);
  await publisherControls(page, state, website);
  await memberControls(page, state);
  await permissionControls(page, state);
  await invitationControls(page, state, website);
  await followStatus(page, state, website);
  await openRedirect(page, website, '/release/', '/packages/mine/');
  await page.getByRole('heading', {name:'Your packages', exact:true}).waitFor();
  assert.deepEqual(failures, []);
  await page.close();
});

module.exports = { checkHostedRelease, submit, submitSeeing, submitAndLand, grantPublish, previewShows };
