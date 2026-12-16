// Browser acceptance for the packaged hosted account page [PACKAGE-HOSTED-ROUTES-CATALOG].
const assert = require('node:assert/strict');
const { withHostedPage, open, follow, browseFrom, linkCount, linksOf, downloadedJson, fitsViewport, versionOf } = require('./registry-browser-fixture.cjs');
const { checkHostedPasskey } = require('./registry-hosted-passkey.cjs');
const { checkHostedCatalog } = require('./registry-hosted-catalog.cjs');
const { checkHostedRelease } = require('./registry-hosted-release.cjs');
const { checkHostedSpinners } = require('./registry-hosted-spinners.cjs');
const { checkHostedWorkflows } = require('./registry-hosted-workflows.cjs');
const checkHostedAccount = async (browser, livePort) => {
  if (livePort) {
    await withHostedPage(browser, fixture => checkPackagedAccount(fixture, livePort));
    return;
  }
  await Promise.all([
    withHostedPage(browser, fixture => checkPackagedAccount(fixture, livePort)),
    checkHostedPasskey(browser),
    checkHostedCatalog(browser),
    checkHostedRelease(browser),
    checkHostedSpinners(browser),
    checkHostedWorkflows(browser),
  ]);
};
async function checkPackagedAccount({page, website, api, failures}, livePort) {
  await page.route('https://www.ospreylang.dev/**', route => route.abort('blockedbyclient'));
  const headers = {'access-control-allow-origin':website,'access-control-allow-credentials':'true'};
  // A release's card (package page) or row (/versions/) with its license rendered.
  async function waitForRelease(label) {
    await page.locator(`[id="${label}"] .prose-license`).first().waitFor();
  }
  async function assertPublicCatalogUnavailable() {
    await page.goto(website);
    await page.getByText('The public catalog is unavailable.').waitFor();
    assert.equal(await page.locator('#results article').count(), 0);
  }
  if (livePort) {
    assert.match(livePort, /^[0-9]{4,5}$/);
    await page.route(url => url.origin === api && (url.pathname.startsWith('/v1/packages') || url.pathname.startsWith('/v1/publishers/') || url.pathname.endsWith('/readme')), async route => {
      let upstream;
      try {
        upstream = await page.request.get('http://127.0.0.1:' + livePort + new URL(route.request().url()).pathname, {
          headers:{'X-Edge-Host':'127.0.0.1','X-Edge-Secret':'fixture-edge-secret-at-least-32-bytes',Origin:website}, timeout:5000,
        });
      } catch (error) {
        // A read still in flight when the check closes its page has no one left to answer.
        if (page.isClosed()) return;
        throw error;
      }
      const isReadme = new URL(route.request().url()).pathname.endsWith('/readme');
      assert.ok(upstream.status() === 200 || (isReadme && (upstream.status() === 404 || upstream.status() === 422)));
      assert.equal(upstream.headers()['access-control-allow-origin'], website);
      await route.fulfill({response:upstream});
    });
    await browseFrom(page, website, 'By tag');
    await page.getByRole('heading', {name:'Tags', exact:true}).waitFor();
    await page.getByText('No tags have five packages yet.').waitFor();
    assert.equal(await linkCount(page, 'graphics'), 0);
    assert.equal(await page.title(), 'Tags · Osprey Packages');
    assert.deepEqual(await page.locator('link[rel=canonical]').evaluateAll(nodes => nodes.map(node => node.href)), ['https://packages.ospreylang.dev/tags/']);
    await open(page, website, '/tags/graphics/', 'Tag not found');
    assert.equal(await page.title(), 'Tag not found · Osprey Packages');
    assert.equal(await page.locator('meta[name=robots]').getAttribute('content'), 'noindex');
    for (const [label, href] of [['Search packages', '/'], ['package guide', '/docs/packages/']])
      assert.equal(await page.getByRole('link', {name:label, exact:true}).getAttribute('href'), href);
    await browseFrom(page, website, 'By publisher');
    await page.getByRole('heading', {name:'Publishers'}).waitFor();
    // The hero is static (#70): wait for the directory the catalog renders under it.
    await page.locator('#package-details .prose-credits').waitFor();
    assert.equal(await linkCount(page, 'Atlas Engineering'), 1);
    await page.goto(website + '/?q=http');
    await page.getByRole('link', {name:'@atlas/net'}).click();
    await page.getByRole('heading', {name:'e1.r2'}).waitFor();
    await waitForRelease('e1.r2');
    assert.equal(await page.getByRole('heading', {name:'e1.r1'}).count(), 0);
    // #160: package page shows only the latest release card (e1.r2); earlier releases live on /versions/.
    assert.equal(await page.locator('.prose-release').count(), 1);
    assert.equal(await page.locator('[id="e1.r2"] .prose-license').textContent(), "Apache-2.0");
    await page.getByText('Network access', {exact:true}).waitFor();
    await page.getByRole('link', {name:'Atlas Labs'}).waitFor();
    assert.equal(await linkCount(page, 'networking'), 0);
    const content = 'https://content.example.test';
    async function atContent(path, credential) {
      return page.request.get('http://127.0.0.1:' + livePort + path, {
        headers:{'X-Edge-Host':'content.example.test','X-Edge-Secret':'fixture-edge-secret-at-least-32-bytes',...credential},
        timeout:5000,
      });
    }
    await page.route(content + '/**', async route => {
      await route.fulfill({response:await atContent(new URL(route.request().url()).pathname)});
    });
    const corrupted = new URL(await page.getByRole('link', {name:'Download e1.r2', exact:true}).getAttribute('href'));
    assert.equal((await atContent(corrupted.pathname)).status(), 422);
    await page.getByRole('link', {name:'All 2 versions', exact:true}).click();
    await page.locator('.prose-version-list').waitFor();
    assert.equal(new URL(page.url()).pathname, '/packages/@atlas/net/versions/');
    await page.getByText("NOTICE.md", {exact:true}).first().click();
    await page.getByText("Adapted from Atlas upstream.", {exact:false}).waitFor();
    const licenseBadge = page.locator('[id="e1.r1"] a.prose-license');
    assert.equal(await licenseBadge.count(), 1);
    const licenseUrl = new URL(await licenseBadge.getAttribute('href'));
    assert.equal(licenseUrl.origin, content);
    const license = await atContent(licenseUrl.pathname);
    assert.equal(license.status(), 200);
    assert.match(license.headers()['content-type'], /^text\/plain/);
    assert.equal(license.headers()['x-content-type-options'], 'nosniff');
    assert.match(await license.text(), /Atlas license <terms>/);
    assert.match(await license.text(), /Extra license terms/);
    assert.doesNotMatch(await license.text(), /Attribution only/);
    // [PACKAGE-HOSTED-API-DOCS] The content host ignores cookies (#161); credentials stay refused.
    const licenseWithCookie = await atContent(licenseUrl.pathname, {Cookie:'__Host-registry=opaque; _ga=GA1.1.1'});
    assert.equal(licenseWithCookie.status(), 200);
    assert.match(await licenseWithCookie.text(), /Atlas license <terms>/);
    assert.equal(licenseWithCookie.headers()['set-cookie'], undefined);
    assert.equal((await atContent(licenseUrl.pathname, {Authorization:'Bearer opaque'})).status(), 421);
    const readmePath = licenseUrl.pathname.replace(/\/license$/, '/readme');
    const readme = await atContent(readmePath);
    assert.equal(readme.status(), 404);
    assert.equal((await readme.json()).code, 'release.readme-unavailable');
    const readmeWithCookie = await atContent(readmePath, {Cookie:'__Host-registry=opaque'});
    assert.equal(readmeWithCookie.status(), 404);
    assert.equal((await readmeWithCookie.json()).code, 'release.readme-unavailable');
    const downloadLink = page.getByRole('link', {name:'Download e1.r1', exact:true});
    const href = new URL(await downloadLink.getAttribute('href'));
    assert.equal(href.origin, content);
    const downloaded = page.waitForEvent('download');
    await downloadLink.click();
    const file = await downloaded;
    assert.equal(file.suggestedFilename(), 'osprey-source.json');
    const source = await downloadedJson(file);
    assert.equal(source.key, '@atlas/net');
    assert.equal(source.digest, href.pathname.split('/')[3]);
    assert.equal(source.files.find(item => item.path === 'src/main.osp').text, 'fn main() = 0\n');
    const sourceWithCookie = await atContent(href.pathname, {Cookie:'__Host-registry=opaque'});
    assert.equal(sourceWithCookie.status(), 200);
    assert.equal(JSON.parse(await sourceWithCookie.text()).key, '@atlas/net');
    assert.equal((await atContent(href.pathname, {Authorization:'Bearer opaque'})).status(), 421);
    assert.equal((await atContent('/v1/packages')).status(), 421);

    await page.getByRole('link', {name:'Atlas Engineering'}).click();
    await page.getByRole('heading', {name:'Atlas Engineering'}).waitFor();
    assert.equal(await page.getByRole('link', {name:'@atlas/net e1.r2'}).count(), 0);
    await page.getByText('Network access', {exact:true}).waitFor();
    await page.getByRole('link', {name:'@atlas/net e1.r1'}).click();
    assert.equal(new URL(page.url()).pathname, '/packages/@atlas/net/versions/');
    assert.equal(new URL(page.url()).hash, '#e1.r1');
    await waitForRelease('e1.r1');
    await page.getByText("NOTICE.md", {exact:true}).first().waitFor();
    assert.deepEqual(failures.filter(failure => !(failure.url === href.href && failure.error === "net::ERR_ABORTED")), []);
    await page.close();
    return;
  }
  await page.route(api + '/v1/packages', route => route.fulfill({headers,json:{packages:[]}}));
  const csrfToken = 'sha256:' + 'a'.repeat(64);
  // A CSRF-guarded POST: returns the CORS preflight's answer, otherwise asserts the method and token.
  const preflight = route => {
    if (route.request().method() === 'OPTIONS') return route.fulfill({status:204,headers:{...headers,
      'access-control-allow-methods':'POST','access-control-allow-headers':'X-CSRF-Token'}});
    assert.equal(route.request().method(), 'POST');
    assert.equal(route.request().headers()['x-csrf-token'], csrfToken);
  };
  let signOutRequests = 0;
  await page.route(api + '/v1/auth/logout', route => {
    const answered = preflight(route);
    if (answered) return answered;
    assert.equal(route.request().postData(), null);
    signOutRequests++;
    if (signOutRequests === 1) return route.fulfill({status:503,headers,json:{code:'registry.not-ready',status:503}});
    return route.fulfill({status:204,headers});
  });
  await page.route(api + '/v1/account', route => route.fulfill({status:200,headers,json:{organizations:[],packages:[]}}));
  // 'out' is today's signed-out probe (200 {"authenticated":false}); 401 is an older API's answer.
  for (const answer of ['out', 401, 503, 200]) {
    const code = answer === 401 || answer === 'out' ? 401 : answer;
    const json = answer === 'out' ? {authenticated:false} : {authenticated:code === 200,csrfToken};
    await page.route(api + '/v1/auth/session', route => route.fulfill({status:answer === 'out' ? 200 : code,headers,json}));
    await page.goto(website + '/packages/mine/');
    // Signed out, the console has no sign-in controls of its own: it sends the browser to /signin/.
    if (code === 401) await page.waitForURL(website + '/signin/');
    const osprey = page.locator('footer.prose-footer').getByRole('link', { name: 'A package registry for the Osprey language' });
    assert.equal(await osprey.getAttribute('href'), 'https://www.ospreylang.dev/');
    const mark = await osprey.locator('img').getAttribute('src');
    const markHash = require('node:crypto').createHash('sha256').update(require('node:fs').readFileSync('src/manager/web/assets/osprey-mark.svg')).digest('hex');
    assert.equal(versionOf(page, mark), markHash.slice(0, 12));
    assert.equal(await osprey.locator('img').evaluate(img => img.naturalWidth > 0 && getComputedStyle(img).opacity < 1), true);
    if (code === 401) await checkFooter(page);
    const panel = page.locator('[data-session-url]');
    const login = panel.getByRole('link', {includeHidden:true});
    if (code === 401) {
      await login.waitFor();
      assert.equal(await login.getAttribute('href'), api + '/v1/auth/github/start');
      assert.equal(await page.evaluate(() => sessionStorage.getItem('registry-return')), '/packages/mine/');
    } else {
      if (code === 503) await panel.getByText(/could not verify/).waitFor();
      assert.equal(new URL(page.url()).pathname, '/packages/mine/');
      assert.equal(await login.count(), 0, 'the console never offers sign-in buttons of its own');
    }
    if (code === 200) {
      // [PACKAGE-HOSTED-ROUTES-CONSOLE-PACKAGES] With no publisher, Publish a package starts at publisher creation.
      const workspace = page.locator('[data-console-workspace]');
      await workspace.getByRole('heading', {name:'Your packages', level:1}).waitFor();
      assert.equal(await page.getByText('Signed in. Publication requires a package grant and signature.').count(), 0, 'no status banner above console content (#43)');
      assert.equal(await page.getByRole('button', {name:'Sign out'}).count(), 1, 'exactly one Sign out button, in the nav (#43)');
      assert.equal(await workspace.getByRole('link', {name:'Publish a package'}).getAttribute('href'), '/publishers/new/?next=package');
      const logout = page.locator('.prose-desktop-nav [data-nav-sign-out]');
      await logout.click();
      await page.waitForFunction(() => !document.querySelector('.prose-desktop-nav [data-nav-sign-out] progress.prose-spinner'));
      assert.equal(new URL(page.url()).pathname, '/packages/mine/', 'a failed sign-out stays put');
      await logout.click();
      // Signing out leaves the console for the home page; nothing re-offers sign-in in place.
      await page.waitForURL(website + '/');
      assert.equal(signOutRequests, 2);
    }
    if (answer === 'out') {
      // A page without an account panel drops a remembered session the probe reports as ended.
      await page.evaluate(url => localStorage.setItem('registry-session', url), api + '/v1/auth/session');
      await page.goto(website + '/');
      await page.waitForFunction(() => localStorage.getItem('registry-session') === null);
      assert.equal(await page.locator('.prose-desktop-nav [data-session="in"]:visible').count(), 0);
    }
    await page.unroute(api + '/v1/auth/session');
  }
  await page.unroute(api + '/v1/auth/logout');
  await page.unroute(api + '/v1/packages');
  const entry = {key:'@atlas/net',keywords:['networking','web'],releases:[{digest:'sha256:' + 'a'.repeat(64),epoch:1,ordinal:1,publisherId:"11111111-1111-4111-8111-111111111111",publisherName:"Atlas Engineering",licenseExpression:"MIT",notices:[{path:"NOTICE.md",text:"Upstream <img src=x>"}]}],summary:'HTTP tools <img src=x>',warnings:['Network access']};
  entry.releases.unshift({...entry.releases[0], digest:'sha256:' + 'b'.repeat(64), ordinal:2, licenseExpression:'Apache-2.0', notices:[]});
  entry.releases[1].epoch = 2;
  entry.releases[1].notices[0].path = 'NOTICES.md';
  let payload = {packages:[entry]};
  await page.route(api + '/v1/packages', route => route.fulfill({headers,json:payload}));
  await page.route(api + '/v1/releases/*/readme', route => route.fulfill({status:404, headers, contentType:'application/problem+json', body:'{"code":"release.readme-unavailable","status":404}'}));
  await page.goto(website + '/?q=http');
  const homePanel = await page.locator('.prose-intro').boundingBox();
  assert.equal(await page.locator('#results .prose-license').textContent(), 'MIT');
  await page.getByRole('link', {name:entry.key}).click();
  assert.equal(new URL(page.url()).pathname, '/packages/@atlas/net/');
  await page.getByText('Network access', {exact:true}).waitFor();
  // Each rendered package page is its own document: its title, canonical URL and indexable state.
  assert.equal(await page.title(), '@atlas/net · Osprey Packages');
  assert.equal(await page.locator('link[rel=canonical]').getAttribute('href'), 'https://packages.ospreylang.dev/packages/@atlas/net/');
  assert.equal(await page.locator('meta[name=robots]').count(), 0);
  assert.deepEqual(await page.locator('#package-details .prose-cover').boundingBox(), homePanel);
  const metadata = page.locator('.prose-facts');
  assert.equal(await metadata.locator('.prose-license').textContent({timeout:2000}), 'MIT');
  const notices = metadata.getByRole('link', {name:'Notices and attribution'});
  await notices.click();
  assert.equal(new URL(page.url()).hash, '#e2.r1-notices');
  await page.getByText('NOTICES.md', {exact:true}).click();
  await page.getByText('Upstream <img src=x>', {exact:true}).waitFor();
  assert.equal(await page.locator('.prose-notice img').count(), 0);
  await page.goBack();
  await page.goBack();
  assert.equal(await page.locator('#q').inputValue(), 'http');
  // Search [PLAN-DISCOVERY-SITE-FIXES]: a trimmed query, an echoed heading with the count, a distinct
  // no-match state that clears the search, and the field following the URL on Back and Forward.
  const results = page.locator('#results');
  for (const [query, heading, count] of [['http', 'Results for “http”', '1 package'], ['%20%20HTTP%20', 'Results for “HTTP”', '1 package']]) {
    await page.goto(website + '/?q=' + query);
    await results.getByRole('heading', {name:heading, exact:true}).waitFor();
    assert.equal(await results.locator('[role=status]').textContent(), count);
    assert.equal(await results.locator('.prose-package').count(), 1);
  }
  await page.goto(website + '/?q=%3Cb%3Eunknown');
  await results.getByRole('heading', {name:'No packages match “<b>unknown”', exact:true}).waitFor();
  assert.equal(await results.locator('b').count(), 0);
  assert.equal(await results.locator('[role=status]').textContent(), '0 packages');
  await results.getByRole('link', {name:'Clear search', exact:true}).click();
  await page.waitForURL(website + '/');
  const browsesEverything = async why => {
    await results.locator('.prose-package').first().waitFor();
    assert.equal(await results.getByRole('heading', {name:/^(Results for|No packages match)/}).count(), 0, why);
  };
  await browsesEverything('browsing all packages shows no results heading');
  await page.goto(website + '/?q=%20%20');
  await browsesEverything('a blank query browses everything');
  await page.fill('#q', '   ');
  await page.press('#q', 'Enter');
  assert.equal(await page.locator('#q').evaluate(input => input.validity.valid), false, 'a blank search is refused');
  assert.equal(page.url(), website + '/?q=%20%20');
  await page.fill('#q', 'net');
  await page.press('#q', 'Enter');
  await page.waitForURL(website + '/?q=net');
  for (const [step, query, value] of [['goBack', '%20%20', '  '], ['goForward', 'net', 'net']]) {
    await page[step]();
    await page.waitForURL(website + '/?q=' + query);
    assert.equal(await page.locator('#q').inputValue(), value);
  }
  payload = {packages:[]};
  for (const query of ['', '?q=http']) {
    await page.goto(website + '/' + query);
    await page.getByText('No packages published yet.', {exact:true}).waitFor();
    assert.equal(await page.getByText('No packages match').count(), 0);
    for (const [name, href] of [['release your first package', '/packages/mine/'], ['publishing guide', '/docs/publishing/']])
      assert.equal(await page.locator('#results').getByRole('link', {name, exact:true}).getAttribute('href'), href);
    assert.equal(await page.getByText('The public catalog is unavailable.').count(), 0);
  }
  const tagged = Array.from({length:4}, (_, i) => ({
    ...entry, key: '@atlas/fixture-' + i, keywords: i === 3 ? ['networking'] : entry.keywords,
  }));
  payload = {packages:[entry, ...tagged, tagged[0]]};
  await open(page, website, '/tags/', 'Tags');
  // The static page carries the hero before data arrives (#70); the rendered directory never repeats it.
  await page.locator('#package-details .prose-chip').first().waitFor();
  assert.deepEqual(await page.locator('main > header.prose-cover').boundingBox(), homePanel);
  assert.equal(await page.locator('#package-details .prose-cover').count(), 0, 'one hero per tags page');
  await follow(page, 'link', 'networking', 'networking');
  assert.equal(await page.locator('.prose-package').count(), 5);
  await page.getByRole('link', {name:entry.key, exact:true}).click();
  await page.getByRole('link', {name:'networking', exact:true}).waitFor();
  assert.equal(await linkCount(page, 'web'), 0);
  await open(page, website, '/tags/web/', 'Tag not found');
  for (const keywords of [null, ['../escape'], ['web', 'networking'], ['web', 'web']]) {
    payload = {packages:[{...entry,keywords}]};
    await assertPublicCatalogUnavailable();
  }
  payload = {packages:[entry, {key:'@atlas/incomplete',summary:'Missing warnings'}]};
  await assertPublicCatalogUnavailable();
  assert.deepEqual(failures, []);
  await page.close();
}

const footerColumns = {
  Packages: [['Browse packages', '/'], ['By publisher', '/publishers/'], ['By tag', '/tags/'], ['Release a package', '/packages/mine/']],
  Docs: [['All docs', '/docs/'], ['Package guide', '/docs/packages/'], ['Publishing guide', '/docs/publishing/'], ['Package manager docs', '/docs/package-manager/'], ['For AI', '/docs/for-ai/']],
  Osprey: [['Website', 'https://www.ospreylang.dev/'], ['Install', 'https://www.ospreylang.dev/docs/installation/'], ['Documentation', 'https://www.ospreylang.dev/docs/'], ['Specification', 'https://www.ospreylang.dev/spec/']],
  Community: [['Discord', 'https://discord.gg/VvFk7kuBNE'], ['GitHub', 'https://github.com/Nimblesite/osprey-packages'], ['Issues', 'https://github.com/Nimblesite/osprey-packages/issues']],
};

// The footer [PACKAGE-HOSTED-ROUTES]: four labelled link columns side by side on a desktop, stacked on a phone, then the copyright line.
async function checkFooter(page) {
  const footer = page.locator('footer.prose-footer');
  const headings = await footer.locator('nav h2').allTextContents();
  assert.deepEqual(headings, Object.keys(footerColumns));
  for (const [heading, links] of Object.entries(footerColumns)) {
    const column = footer.getByRole('navigation', { name: heading });
    const found = await linksOf(column);
    assert.deepEqual(found, links);
  }
  const tops = async () => footer.locator('nav').evaluateAll(navs => navs.map(n => Math.round(n.getBoundingClientRect().top)));
  assert.equal(new Set(await tops()).size, 1);
  assert.match(await footer.locator('p').last().textContent(), /^© 2026 Nimblesite$/);
  const size = page.viewportSize();
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(new Set(await tops()).size, 4);
  assert.equal(await fitsViewport(page), true);
  await page.setViewportSize(size);
}

module.exports = { checkHostedAccount };
