// Loading spinner acceptance across catalog, auth and console screens [PACKAGE-HOSTED-ROUTES-CONSOLE].
// Holds each API request open long enough to prove a visible indeterminate <progress> spinner renders
// while waiting and clears once the response lands.
const assert = require('node:assert/strict');
const { withHostedPage } = require('./registry-browser-fixture.cjs');

const checkHostedSpinners = browser => withHostedPage(browser, checkSpinners);
const csrfToken = 'sha256:' + 'e'.repeat(64);
const orgId = '11111111-1111-4111-8111-111111111111';
const pkgId = '22222222-2222-4222-8222-222222222222';

function gate() {
  let release;
  const wait = new Promise(resolve => { release = resolve; });
  return { wait, release };
}

async function assertVisibleSpinner(locator, label) {
  const spinner = locator.locator('progress.prose-spinner').first();
  await spinner.waitFor({ state: 'visible' });
  const box = await spinner.boundingBox();
  assert.ok(box && box.width >= 10 && box.height >= 10, `${label}: spinner has visible dimensions`);
  return spinner;
}

async function checkSpinners({ page, website, api, failures }) {
  const headers = { 'access-control-allow-origin': website, 'access-control-allow-credentials': 'true' };
  const preflight = (route, methods = 'POST', reqHeaders = 'Content-Type, X-CSRF-Token') => route.fulfill({
    status: 204, headers: { ...headers, 'access-control-allow-methods': methods, 'access-control-allow-headers': reqHeaders },
  });

  // 1. Home catalog loading spinner (200, 503, and 404 package detail)
  let catalogGate = gate();
  let catalogReply = { status: 200, json: { packages: [] } };
  await page.route(api + '/v1/packages', async route => {
    await catalogGate.wait;
    await route.fulfill({ headers, ...catalogReply });
  });
  for (const [path, reply, settledText] of [
    ['/', { status: 200, json: { packages: [] } }, 'No packages published yet.'],
    ['/', { status: 503, body: '{}' }, 'The package catalog is temporarily busy. Please retry in a moment.'],
    ['/packages/@acme/missing/', { status: 404, body: '{}' }, 'Page not found.'],
  ]) {
    catalogGate = gate();
    catalogReply = reply;
    const nav = page.goto(website + path, { waitUntil: 'domcontentloaded' });
    await assertVisibleSpinner(page.locator('#catalog-status'), `catalog ${path} ${reply.status}`);
    assert.equal(await page.locator('#catalog-status').getAttribute('aria-busy'), 'true');
    catalogGate.release();
    await nav;
    await page.getByText(settledText, { exact: true }).waitFor();
    assert.equal(await page.locator('#catalog-status progress.prose-spinner').count(), 0, `catalog spinner clears on ${reply.status}`);
    assert.equal(await page.locator('#catalog-status').getAttribute('aria-busy'), null);
  }

  // 2. Sign-in session probe spinner + passkey button spinner
  let sessionGate = gate();
  let signedIn = false;
  await page.route(api + '/v1/auth/session', async route => {
    await sessionGate.wait;
    await route.fulfill({ headers, json: signedIn ? { authenticated: true, csrfToken, githubLogin: 'octocat' } : { authenticated: false } });
  });
  const passkeyGate = gate();
  await page.route(api + '/v1/auth/passkey/options', async route => {
    if (route.request().method() === 'OPTIONS') return preflight(route);
    await passkeyGate.wait;
    await route.fulfill({ status: 503, headers, contentType: 'application/problem+json', body: JSON.stringify({ code: 'auth.passkey-unavailable', status: 503 }) });
  });
  await page.goto(website + '/signin/', { waitUntil: 'domcontentloaded' });
  const panel = page.locator('[data-session-url]');
  await assertVisibleSpinner(panel.getByRole('status'), 'session check');
  assert.equal(await panel.getByRole('button', { name: 'Sign in with a passkey' }).isVisible(), true, 'passkey button stays visible during probe');
  sessionGate.release();
  await page.waitForFunction(() => !document.querySelector('[data-session-url] progress.prose-spinner'));
  const passkeyButton = panel.getByRole('button', { name: 'Sign in with a passkey' });
  await passkeyButton.click();
  await assertVisibleSpinner(passkeyButton, 'passkey sign-in');
  assert.equal(await passkeyButton.isDisabled(), true);
  passkeyGate.release();
  await panel.getByText('Passkey sign-in did not complete. Sign in with GitHub instead.', { exact: true }).waitFor();
  assert.equal(await passkeyButton.locator('progress.prose-spinner').count(), 0, 'passkey spinner clears');
  assert.equal(await passkeyButton.isDisabled(), false);

  // 3. GitHub OAuth link spinner on /register/
  await page.route(api + '/v1/auth/github/start', () => {});
  await page.goto(website + '/register/');
  const ghLink = page.getByRole('link', { name: 'Continue with GitHub' });
  await ghLink.evaluate(link => link.addEventListener('click', e => e.preventDefault()));
  await ghLink.click();
  await assertVisibleSpinner(ghLink, 'GitHub OAuth link');
  assert.equal(await ghLink.getAttribute('aria-busy'), 'true');
  await page.unroute(api + '/v1/auth/github/start');

  // 4. Signed-in console loaders (#console-root, #invitation-list) + header Sign out spinner
  signedIn = true;
  sessionGate = gate();
  sessionGate.release();
  const accountGate = gate();
  const invitationsGate = gate();
  const accountPayload = {
    organizations: [{ id: orgId, handle: 'acme', name: 'Acme', description: '' }],
    packages: [{ id: pkgId, organizationId: orgId, key: '@acme/lib', epoch: 1, nextOrdinal: 1, bound: false, subdirectory: '' }],
  };
  await page.route(api + '/v1/account', async route => {
    await accountGate.wait;
    await route.fulfill({ headers, json: accountPayload });
  });
  await page.route(api + '/v1/invitations', async route => {
    await invitationsGate.wait;
    await route.fulfill({ headers, json: { invitations: [] } });
  });
  const logoutGate = gate();
  await page.route(api + '/v1/auth/logout', async route => {
    if (route.request().method() === 'OPTIONS') return preflight(route);
    await logoutGate.wait;
    await route.fulfill({ status: 503, headers, json: { code: 'registry.not-ready', status: 503 } });
  });
  await page.goto(website + '/publishers/mine/');
  await assertVisibleSpinner(page.locator('#console-root'), 'account load');
  accountGate.release();
  await assertVisibleSpinner(page.locator('#invitation-list'), 'invitations load');
  invitationsGate.release();
  await page.getByText('No pending invitations.', { exact: true }).waitFor();
  assert.equal(await page.locator('#invitation-list progress.prose-spinner').count(), 0);
  const navSignOut = page.locator('.prose-desktop-nav [data-nav-sign-out]');
  await navSignOut.click();
  await assertVisibleSpinner(navSignOut, 'nav sign-out');
  assert.equal(await navSignOut.isDisabled(), true);
  logoutGate.release();
  await page.waitForFunction(() => !document.querySelector('.prose-desktop-nav [data-nav-sign-out] progress.prose-spinner'));
  assert.equal(await navSignOut.isDisabled(), false);

  // 5. Console form submit spinner (/publishers/new/)
  const createOrgGate = gate();
  await page.route(api + '/v1/organizations', async route => {
    if (route.request().method() === 'OPTIONS') return preflight(route);
    await createOrgGate.wait;
    await route.fulfill({ status: 409, headers, contentType: 'application/problem+json', body: JSON.stringify({ code: 'organization.exists', status: 409 }) });
  });
  await page.goto(website + '/publishers/new/');
  await page.getByLabel('Handle').fill('acme');
  await page.getByLabel('Display name').fill('Acme');
  const createBtn = page.getByRole('button', { name: 'Create publisher' });
  await createBtn.click();
  await assertVisibleSpinner(createBtn, 'create publisher submit');
  assert.equal(await createBtn.isDisabled(), true);
  createOrgGate.release();
  await page.getByText('That handle is taken. Choose another.', { exact: true }).waitFor();
  assert.equal(await createBtn.locator('progress.prose-spinner').count(), 0, 'submit spinner clears');
  assert.equal(await createBtn.isDisabled(), false);

  // 6. Repository candidates & branch select loaders (/packages/@acme/lib/settings/)
  const reposGate = gate();
  const branchesGate = gate();
  const scoped = `${api}/v1/organizations/${orgId}/packages/${pkgId}`;
  await page.route(scoped + '/repository-candidates', async route => {
    await reposGate.wait;
    await route.fulfill({ headers, json: { repositories: [{ id: '42', fullName: 'acme/lib' }] } });
  });
  await page.route(scoped + '/repository-candidates/42/branches', async route => {
    await branchesGate.wait;
    await route.fulfill({ headers, json: { defaultBranch: 'main', branches: ['main'] } });
  });
  await page.goto(website + '/packages/@acme/lib/settings/');
  await assertVisibleSpinner(page.locator('#repository-fields'), 'repositories load');
  reposGate.release();
  const repoSelect = page.getByLabel('Repository');
  await repoSelect.waitFor();
  assert.equal(await page.locator('#repository-fields progress.prose-spinner').count(), 0);
  await repoSelect.selectOption('42');
  await assertVisibleSpinner(page.locator('#branch-fields'), 'branches load');
  branchesGate.release();
  await page.getByLabel('Release branch').waitFor();
  assert.equal(await page.locator('#branch-fields progress.prose-spinner').count(), 0);

  assert.deepEqual(failures, []);
  await page.close();
}

module.exports = { checkHostedSpinners };
