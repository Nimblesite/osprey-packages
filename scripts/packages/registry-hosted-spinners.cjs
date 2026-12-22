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
  return { wait: new Promise(resolve => { release = resolve; }), release };
}

async function assertVisibleSpinner(locator, label) {
  const spinner = locator.locator('progress.prose-spinner').first();
  let box = null;
  // No box: the page swapped its static spinner for the live one after the wait, so wait for that one.
  while (!box) {
    await spinner.waitFor({ state: 'visible' });
    box = await spinner.boundingBox();
  }
  assert.ok(box.width >= 10 && box.height >= 10, `${label}: spinner has visible dimensions`);
}

async function assertButtonFlow(button, label, pending, waitSettled) {
  await button.click();
  await assertVisibleSpinner(button, label);
  assert.equal(await button.isDisabled(), true);
  pending.release();
  await waitSettled();
  assert.equal(await button.locator('progress.prose-spinner').count(), 0, `${label}: spinner clears`);
  assert.equal(await button.isDisabled(), false);
}

// The frame never moves while a page loads: the header is pinned at the top at one height, and <main> fills the
// viewport below it whether a spinner or content shows, so the footer never rides up into view and then drops away.
async function steadyFrame(page, label) {
  const frame = await page.evaluate(() => {
    const bar = document.querySelector('.prose-bar').getBoundingClientRect();
    const main = document.querySelector('main').getBoundingClientRect();
    const footer = document.querySelector('.prose-footer').getBoundingClientRect();
    return { barTop: bar.top, barHeight: bar.height, mainTop: main.top + scrollY, mainHeight: main.height, footerTop: footer.top + scrollY, viewport: innerHeight };
  });
  assert.equal(frame.barTop, 0, `${label}: header pinned to the top`);
  assert.equal(Math.round(frame.barHeight), 76, `${label}: header keeps its fixed height`);
  assert.ok(frame.mainHeight >= frame.viewport - frame.barHeight - 1, `${label}: main fills the viewport below the header (${JSON.stringify(frame)})`);
  assert.ok(frame.footerTop >= frame.viewport - 1, `${label}: footer stays below the fold (${JSON.stringify(frame)})`);
}

async function assertCompiledOnce(page, minInstantiates, label) {
  const stats = await page.evaluate(() => window.__wasmStats);
  assert.equal(stats.bytesInstantiates, 0, `${label}: never recompile site.wasm via WebAssembly.instantiate(bytes)`);
  assert.equal(stats.compiles, 1, `${label}: compile site.wasm exactly once per page load`);
  assert.ok(stats.moduleInstantiates >= minInstantiates, `${label}: reused compiled Module (${stats.moduleInstantiates} >= ${minInstantiates})`);
}

// The console page has one Sign out, in the nav (#43), and a modest heading (#45).
async function modestConsole(page, where) {
  assert.equal(await page.getByRole('button', { name: 'Sign out' }).count(), 1, `${where}: single Sign out in nav (#43)`);
  const size = await page.locator('h1.console-heading').evaluate(el => parseFloat(getComputedStyle(el).fontSize));
  assert.ok(size <= 44, `${where} heading size modest (${size}px <= 44) (#45)`);
}

// `region` shows no spinner any more.
async function spinnerCleared(page, region, note = `${region} spinner clears`) {
  assert.equal(await page.locator(`${region} progress.prose-spinner`).count(), 0, note);
}

const assertHeadingVisible = async (page, name, why) =>
  assert.equal(await page.getByRole('heading', { level: 1, name, exact: true }).isVisible(), true, why);
const assertButtonText = (scope, button, label, pending, text) =>
  assertButtonFlow(scope.getByRole('button', { name: button }), label, pending, () => scope.getByText(text, { exact: true }).waitFor());

// #239: /v1/packages starts in parallel with site.wasm (not after WASM loads), heading and search stay visible
// while loading, cold-cache load meets its budget, and a cached catalog paints while a fresh one loads.
async function checkCatalogFastStart(page, website, api, headers) {
  const pkgBody = name => JSON.stringify({ packages: [{ key: `@acme/${name}`, summary: `${name} tools`, keywords: [], warnings: [],
    releases: [{ digest: 'sha256:' + 'a'.repeat(64), epoch: 1, ordinal: 1, publisherId: orgId, publisherName: 'Acme', licenseExpression: 'MIT', notices: [] }] }] });
  const waitPkg = name => page.getByRole('link', { name: `@acme/${name}`, exact: true }).waitFor();
  let wasmGate = gate();
  let catalogGate = gate();
  let catalogReply = pkgBody('fast');
  let catalogArrived = gate();
  await page.unroute(api + '/v1/packages');
  await page.route('**/*.wasm', async route => { await wasmGate.wait; await route.fallback(); });
  await page.route(api + '/v1/packages', async route => {
    catalogArrived.release();
    await catalogGate.wait;
    await route.fulfill({ headers, contentType: 'application/json', body: catalogReply });
  });
  const started = Date.now();
  const nav = page.goto(website + '/', { waitUntil: 'domcontentloaded' });
  await Promise.race([catalogArrived.wait, page.waitForTimeout(3000).then(() => { throw Error('catalog fetch waited for site.wasm (#239)'); })]);
  await assertHeadingVisible(page, 'Osprey Packages', 'heading stays visible while loading');
  assert.equal(await page.locator('#q').isVisible(), true, 'search box stays visible while loading');
  wasmGate.release();
  catalogGate.release();
  await nav;
  await waitPkg('fast');
  const coldMs = Date.now() - started;
  assert.ok(coldMs < 3000, `cold-cache catalog load ${coldMs}ms exceeds 3000ms budget (#239)`);
  // Repeat visit while network is slow: cached catalog renders immediately, then swaps to fresh reply.
  await page.unroute('**/*.wasm');
  catalogGate = gate();
  catalogReply = pkgBody('fresh');
  const reload = page.goto(website + '/', { waitUntil: 'domcontentloaded' });
  await waitPkg('fast');
  catalogGate.release();
  await reload;
  await waitPkg('fresh');
  await page.unroute(api + '/v1/packages');
}

async function checkSpinners({ page, website, api, failures }) {
  await page.addInitScript(() => {
    const stats = { compiles: 0, bytesInstantiates: 0, moduleInstantiates: 0 };
    window.__wasmStats = stats;
    for (const name of ['compile', 'compileStreaming'].filter(n => WebAssembly[n])) {
      const original = WebAssembly[name].bind(WebAssembly);
      WebAssembly[name] = (...args) => { stats.compiles++; return original(...args); };
    }
    const origInst = WebAssembly.instantiate.bind(WebAssembly);
    WebAssembly.instantiate = (target, ...rest) => {
      if (target instanceof WebAssembly.Module) stats.moduleInstantiates++;
      else { stats.compiles++; stats.bytesInstantiates++; }
      return origInst(target, ...rest);
    };
  });
  const headers = { 'access-control-allow-origin': website, 'access-control-allow-credentials': 'true' };
  const problemReply = (code, status) => () => ({ status, contentType: 'application/problem+json', body: JSON.stringify({ code, status }) });
  const routeGated = async (url, replyFn) => {
    const g = gate();
    await page.route(url, async route => {
      if (route.request().method() === 'OPTIONS') {
        return route.fulfill({ status: 204, headers: { ...headers,
          'access-control-allow-methods': 'POST', 'access-control-allow-headers': 'Content-Type, X-CSRF-Token' } });
      }
      await g.wait;
      await route.fulfill({ headers, ...replyFn() });
    });
    return g;
  };

  // 1. Home catalog loading spinner (200, 503, and 404 package detail)
  let catalogGate = gate();
  let catalogReply = { status: 200, json: { packages: [] } };
  await page.route(api + '/v1/packages', async route => {
    await catalogGate.wait;
    await route.fulfill({ headers, ...catalogReply });
  });
  for (const [path, reply, settledText, hero] of [
    ['/', { status: 200, json: { packages: [] } }, 'No packages published yet.'],
    ['/', { status: 503, body: '{}' }, 'The package catalog is temporarily busy. Please retry in a moment.'],
    ['/packages/@acme/missing/', { status: 404, body: '{}' }, 'Page not found.'],
    ['/publishers/', { status: 200, json: { packages: [] } }, 'No publisher has released a package yet.', 'Publishers'],
    ['/tags/', { status: 200, json: { packages: [] } }, 'No tags have five packages yet.', 'Tags'],
  ]) {
    catalogGate = gate();
    catalogReply = reply;
    const nav = page.goto(website + path, { waitUntil: 'domcontentloaded' });
    await assertVisibleSpinner(page.locator('#catalog-status'), `catalog ${path} ${reply.status}`);
    assert.equal(await page.locator('#catalog-status').getAttribute('aria-busy'), 'true');
    // #70: an index page's hero is in the static HTML, so it shows before the catalog answers without a duplicate cover.
    if (hero) {
      await assertHeadingVisible(page, hero, `${path}: hero on first paint`);
      assert.equal(await page.locator('.prose-cover').count(), 1, `${path}: single hero cover while loading (#70)`);
    }
    await steadyFrame(page, `catalog ${path} while loading`);
    catalogGate.release();
    await nav;
    await page.getByText(settledText, { exact: true }).waitFor();
    await steadyFrame(page, `catalog ${path} loaded`);
    await spinnerCleared(page, '#catalog-status');
    assert.equal(await page.locator('#catalog-status').getAttribute('aria-busy'), null);
    await assertCompiledOnce(page, 3, `catalog ${path} ${reply.status}`);
  }

  // 2. Sign-in session probe spinner + passkey button spinner
  let sessionGate = gate();
  let signedIn = false;
  await page.route(api + '/v1/auth/session', async route => {
    await sessionGate.wait;
    await route.fulfill({ headers, json: signedIn ? { authenticated: true, csrfToken, githubLogin: 'octocat' } : { authenticated: false } });
  });
  const passkeyGate = await routeGated(api + '/v1/auth/passkey/options', problemReply('auth.passkey-unavailable', 503));
  await page.goto(website + '/signin/', { waitUntil: 'domcontentloaded' });
  const panel = page.locator('[data-session-url]');
  await assertVisibleSpinner(panel.getByRole('status'), 'session check');
  assert.equal(await panel.getByRole('button', { name: 'Sign in with a passkey' }).isVisible(), true);
  sessionGate.release();
  await page.waitForFunction(() => !document.querySelector('[data-session-url] progress.prose-spinner'));
  await assertButtonText(panel, 'Sign in with a passkey', 'passkey sign-in', passkeyGate,
    'Passkey sign-in did not complete. Sign in with GitHub instead.');

  // 3. GitHub OAuth link spinner on /register/
  await page.route(api + '/v1/auth/github/start', () => {});
  await page.goto(website + '/register/');
  const ghLink = page.getByRole('link', { name: 'Continue with GitHub' });
  await ghLink.evaluate(link => link.addEventListener('click', e => e.preventDefault()));
  await ghLink.click();
  await assertVisibleSpinner(ghLink, 'GitHub OAuth link');
  assert.equal(await ghLink.getAttribute('aria-busy'), 'true');
  await page.unroute(api + '/v1/auth/github/start');

  // 4. Signed-in /packages/mine/ loading spinner (#42), single Sign out (#43), modest heading (#45), and console loaders
  signedIn = true;
  sessionGate = gate();
  sessionGate.release();
  let accountGate = gate();
  await page.route(api + '/v1/account', async route => {
    await accountGate.wait;
    await route.fulfill({
      headers,
      json: {
        organizations: [{ id: orgId, handle: 'acme', name: 'Acme', description: '' }],
        packages: [{ id: pkgId, organizationId: orgId, key: '@acme/lib', epoch: 1, nextOrdinal: 1, bound: false, subdirectory: '' }],
      },
    });
  });
  const invitationsGate = await routeGated(api + '/v1/invitations', () => ({ json: { invitations: [] } }));
  // The signed-in console lists the account's passkeys beside its packages.
  await page.route(api + '/v1/auth/passkey/enrollment/list', route => route.fulfill({ headers, json: { passkeys: [] } }));
  const logoutGate = await routeGated(api + '/v1/auth/logout', () => ({ status: 503, json: { code: 'registry.not-ready', status: 503 } }));
  const assertAccountHero = async (path, heading) => {
    await assertVisibleSpinner(page.locator('#console-root'), `${path} account load (#42)`);
    await assertHeadingVisible(page, heading, `${path}: hero visible while account loads (#70)`);
  };
  const packagesNav = page.goto(website + '/packages/mine/', { waitUntil: 'domcontentloaded' });
  await assertAccountHero('/packages/mine/', 'Your packages');
  await page.locator('#console-root [role="status"]').waitFor({ state: 'visible' });
  await steadyFrame(page, '/packages/mine/ while the account loads');
  const loadingBox = await page.locator('#console-root').boundingBox();
  assert.ok(loadingBox && loadingBox.height >= 200, `console loading holds vertical space (${loadingBox?.height}px >= 200) (#42)`);
  accountGate.release();
  await packagesNav;
  await page.getByRole('heading', { name: '@acme', level: 2 }).waitFor();
  await page.getByRole('heading', { name: '@acme/lib', level: 3 }).waitFor();
  await spinnerCleared(page, '#console-root', '/packages/mine/ spinner clears (#42)');
  await modestConsole(page, '/packages/mine/');
  await steadyFrame(page, '/packages/mine/ loaded');

  accountGate = gate();
  await page.goto(website + '/publishers/mine/');
  await assertAccountHero('/publishers/mine/', 'Your publishers');
  await steadyFrame(page, '/publishers/mine/ while the account loads');
  accountGate.release();
  await assertVisibleSpinner(page.locator('#invitation-list'), 'invitations load');
  invitationsGate.release();
  await page.getByText('No pending invitations.', { exact: true }).waitFor();
  await spinnerCleared(page, '#invitation-list');
  await steadyFrame(page, '/publishers/mine/ loaded');
  assert.equal(await page.getByRole('button', { name: 'Sign out' }).count(), 1, '/publishers/mine/: single Sign out in nav (#43)');
  await assertCompiledOnce(page, 4, 'console /publishers/mine/');
  await assertButtonFlow(page.locator('.prose-desktop-nav [data-nav-sign-out]'), 'nav sign-out', logoutGate,
    () => page.waitForFunction(() => !document.querySelector('.prose-desktop-nav [data-nav-sign-out] progress.prose-spinner')));

  // On desktop and on a phone the frame holds: the header keeps its height and the footer stays below the fold.
  const desktop = page.viewportSize();
  for (const [size, suffix] of [[desktop, ''], [{ width: 390, height: 844 }, ' on a phone']]) {
    await page.setViewportSize(size);
    for (const path of ['/docs/', '/docs/publishing/', '/publishers/new/']) {
      await page.goto(website + path);
      await steadyFrame(page, `${path}${suffix}`);
    }
  }
  await page.setViewportSize(desktop);
  // 5. Console form submit spinner (/publishers/new/)
  const createOrgGate = await routeGated(api + '/v1/organizations', problemReply('organization.exists', 409));
  await page.goto(website + '/publishers/new/');
  await page.getByLabel('Handle').fill('acme');
  await page.getByLabel('Display name').fill('Acme');
  await assertButtonText(page, 'Create publisher', 'create publisher', createOrgGate, 'That handle is taken. Choose another.');

  // 6. Repository candidates & branch select loaders (/packages/@acme/lib/settings/)
  const scoped = `${api}/v1/organizations/${orgId}/packages/${pkgId}`;
  const reposGate = await routeGated(scoped + '/repository-candidates', () => ({ json: { repositories: [{ id: '42', fullName: 'acme/lib' }] } }));
  const branchesGate = await routeGated(scoped + '/repository-candidates/42/branches', () => ({ json: { defaultBranch: 'main', branches: ['main'] } }));
  await page.goto(website + '/packages/@acme/lib/settings/');
  await assertVisibleSpinner(page.locator('#repository-fields'), 'repositories load');
  reposGate.release();
  const repoSelect = page.getByLabel('Repository');
  await repoSelect.waitFor();
  await spinnerCleared(page, '#repository-fields');
  await page.waitForTimeout(300);
  await spinnerCleared(page, '#branch-fields', 'no branches load before a repository is chosen');
  assert.equal(await page.getByText('Choose a repository from the list.').count(), 0, 'no repository error before the user acts');
  await repoSelect.selectOption('42');
  await assertVisibleSpinner(page.locator('#branch-fields'), 'branches load');
  branchesGate.release();
  await page.getByLabel('Release branch').waitFor();
  await spinnerCleared(page, '#branch-fields');
  await modestConsole(page, 'package settings');
  await assertCompiledOnce(page, 7, '404 console /packages/@acme/lib/settings/');

  await checkCatalogFastStart(page, website, api, headers);
  assert.deepEqual(failures, []);
  await page.close();
}

module.exports = { checkHostedSpinners };
