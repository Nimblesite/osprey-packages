// What the packaged website shows for every hosted catalog reply [PACKAGE-HOSTED-ROUTES-CATALOG]: the
// Osprey guest (CatalogReply) picks the API path and turns each status into the page's words.
const assert = require('node:assert/strict');
const { withHostedPage, routePages, fitsViewport, clickAwaiting } = require('./registry-browser-fixture.cjs');

const busy = 'The package catalog is temporarily busy.';
const unavailable = 'The public catalog is unavailable.';
const pageFailed = 'The registry could not load this page.';

// [path the visitor opens, API path the page must read, reply, status text the page must show]
const cases = [
  ['/', '/v1/packages', {status:429, headers:{'retry-after':'7'}}, 'Too many requests. Please retry in 7 seconds.'],
  ['/', '/v1/packages', {status:429}, 'Too many requests. Please retry in a moment.'],
  ['/', '/v1/packages', {status:503, headers:{'retry-after':' 30 '}}, `${busy} Please retry in 30 seconds.`],
  ['/', '/v1/packages', {status:503, headers:{'retry-after':'Fri, 31 Dec 2027 23:59:59 GMT'}}, `${busy} Please retry in a moment.`],
  ['/', '/v1/packages', {status:503, headers:{'retry-after':'-5'}}, `${busy} Please retry in a moment.`],
  ['/', '/v1/packages', {status:500}, unavailable],
  ['/', '/v1/packages', {status:404}, unavailable],
  ['/', '/v1/packages', {status:200, body:'not json'}, unavailable],
  ['/', '/v1/packages', 'abort', unavailable],
  ['/packages/@demo/one/', '/v1/packages', {status:404}, 'Page not found.'],
  ['/packages/@demo/one/', '/v1/packages', {status:500}, pageFailed],
  ['/packages/@demo/one/', '/v1/packages', {status:429, headers:{'retry-after':'2'}}, 'Too many requests. Please retry in 2 seconds.'],
  ['/packages/@demo/one/', '/v1/packages', 'abort', pageFailed],
  ['/publishers/11111111-1111-4111-8111-111111111111/', '/v1/publishers/11111111-1111-4111-8111-111111111111/releases', {status:404}, 'Page not found.'],
  ['/publishers/11111111-1111-4111-8111-111111111111/', '/v1/publishers/11111111-1111-4111-8111-111111111111/releases', {status:503}, `${busy} Please retry in a moment.`],
  // GitHub Pages answers every unknown path with 404.html, the catalog page: only catalog routes render.
  ['/no-such-page/', '/v1/packages', {status:200, body:'{"packages":[]}'}, 'Page not found.'],
  ['/packagesx/@demo/one/', '/v1/packages', {status:200, body:'{"packages":[]}'}, 'Page not found.'],
];

// GitHub Pages answers a path it has no file for with 404.html and status 404; the index pages are 200.
const pagesStatuses = [['/', 200, 'Osprey Packages'], ['/publishers/', 200, 'Publishers · Osprey Packages'], ['/tags/', 200, 'Tags · Osprey Packages'],
  ['/packages/@demo/one/', 404, 'Package · Osprey Packages'], ['/no-such-page/', 404, 'Package · Osprey Packages'],
  ['/docs/', 200, 'Docs · Osprey Packages'], ['/docs/packages/', 200, 'Package guide · Osprey Packages'], ['/docs/publishing/', 200, 'Publishing guide · Osprey Packages'],
  ['/docs/package-manager/', 200, 'Package manager reference · Osprey Packages'], ['/guide/', 404, 'Package · Osprey Packages'],
  ['/packages/mine/', 200, 'Your packages · Osprey Packages'], ['/publishers/mine/', 200, 'Your publishers · Osprey Packages'], ['/publishers/new/', 200, 'Create a publisher · Osprey Packages'],
  ['/signin/', 200, 'Sign in · Osprey Packages'], ['/register/', 200, 'Create your account · Osprey Packages'], ['/recover/', 200, 'Lost your passkey? · Osprey Packages']];
const site = 'https://packages.ospreylang.dev';
const canonical = Object.fromEntries(['/', '/publishers/', '/tags/', '/docs/', '/docs/packages/', '/docs/publishing/', '/docs/package-manager/', '/packages/mine/', '/publishers/mine/', '/publishers/new/', '/signin/', '/register/', '/recover/'].map(path => [path, site + path]));

// The guides are for hosted-registry visitors: the installed client against this registry, releases through the console.
// Guides live in the footer only: `nav` links to neither.
async function noGuideLinks(nav, where) {
  for (const name of ['Package guide', 'Publishing guide']) assert.equal(await nav.getByRole('link', {name}).count(), 0, `${where} has no ${name} link`);
}

async function checkGuides(page, website) {
  await page.goto(website + '/docs/packages/');
  const guide = await page.locator('main').innerText();
  for (const text of ['Install Osprey', 'osprey-pkg', 'add @osprey/json --registry https://packages-api.ospreylang.dev', 'fetch --registry https://packages-api.ospreylang.dev', 'verify --offline'])
    assert.ok(guide.includes(text), `guide names ${text}`);
  await page.goto(website + '/docs/publishing/');
  const publishing = await page.locator('main').innerText();
  // Each publishing step links to the page it happens on.
  assert.equal(await page.locator('main').getByRole('link', {name:'Create a publisher and its package', exact:true}).getAttribute('href'), '/publishers/new/?next=package');
  assert.equal(await page.locator('main').getByRole('link', {name:'Your packages', exact:true}).getAttribute('href'), '/packages/mine/');
  // [PACKAGE-HOSTED-ROUTES-CONSOLE-NAV] The retired four-step form redirects into the console.
  await page.goto(website + '/release/');
  await page.waitForURL(website + '/packages/mine/');
  for (const text of ['Request release', 'Another commit, tag or branch', 'license = "MIT"', 'summary =', 'keywords =', 'up to twelve tags'])
    assert.ok(publishing.includes(text), `publishing guide names ${text}`);
  assert.ok(guide.includes('audit status unverified') && guide.includes('nobody has vouched for it'), 'guide explains audit unverified');
  for (const text of [guide, publishing]) for (const stale of ['127.0.0.1', 'make registry-serve', './target/osprey-pkg', 'in development'])
    assert.ok(!text.includes(stale), `guides drop ${stale}`);
  const primary = page.locator('.prose-desktop-nav');
  await noGuideLinks(primary, 'header');
  assert.equal(await primary.getByRole('link', {name:'Sign in'}).getAttribute('href'), '/signin/');
  const footer = page.locator('footer.prose-footer');
  assert.equal(await footer.getByRole('link', {name:'Package guide'}).getAttribute('href'), '/docs/packages/');
  assert.equal(await footer.getByRole('link', {name:'Package manager docs'}).getAttribute('href'), '/docs/package-manager/');
  assert.equal(await primary.getByRole('link', {name:'Docs'}).getAttribute('href'), '/docs/');
  // The Docs sub-navigation belongs to Docs pages: it lists every guide and marks the open one.
  await page.goto(website + '/docs/publishing/');
  assert.deepEqual(await page.locator('nav.prose-doc-menu a').allTextContents(), ['Docs', 'Package guide', 'Publishing guide', 'Package manager reference']);
  assert.deepEqual(await page.locator('nav.prose-doc-menu [aria-current=page]').allTextContents(), ['Publishing guide']);
  assert.equal(await footer.getByRole('link', {name:'Publishing guide'}).getAttribute('href'), '/docs/publishing/');
}

// Retry reloads the page: once the catalog answers, the packages and the browse links come back.
async function checkRetry(page, website, current) {
  current.reply = {status:503};
  await page.goto(website + '/');
  const retry = page.getByRole('button', {name:'Retry', exact:true});
  await retry.waitFor();
  // Only the catalog's own browse links depend on the catalog; the signed-in "Your work" links stay usable.
  assert.deepEqual(await page.locator('[data-catalog-browse] a').evaluateAll(nodes => nodes.map(node => [node.getAttribute('href'), node.getAttribute('aria-disabled')])),
    [[null, 'true'], [null, 'true']]);
  assert.deepEqual(await page.locator('.prose-your-work a').evaluateAll(nodes => nodes.map(node => node.getAttribute('href'))),
    ['/packages/mine/', '/publishers/mine/', '/docs/publishing/']);
  current.reply = {status:200, body:'{"packages":[]}'};
  await clickAwaiting(retry, page, 'No packages published yet.');
  assert.equal(await retry.isVisible(), false);
  assert.deepEqual(await page.locator('[data-catalog-browse] a').evaluateAll(nodes => nodes.map(node => node.getAttribute('href'))), ['/publishers/', '/tags/']);
}

// Without JavaScript the catalog pages explain why nothing loads instead of promising packages forever.
async function checkWithoutScript(page, website) {
  const context = await page.context().browser().newContext({javaScriptEnabled:false});
  await routePages(context, website);
  const plain = await context.newPage();
  for (const path of ['/', '/tags/', '/packages/@demo/one/']) {
    await plain.goto(website + path);
    assert.equal(await plain.getByText('Loading packages…').count(), 0, `${path} promises nothing without JavaScript`);
    assert.ok(await plain.getByText('Turn on JavaScript and WebAssembly to browse packages.', {exact:true}).isVisible(), `${path} explains itself`);
  }
  await context.close();
}

// The phone menu closes on Escape and on a click outside, handing focus back to its toggle; the current
// page is marked in it.
async function checkMenu(page, website) {
  await page.setViewportSize({width:390, height:844});
  await page.goto(website + '/tags/');
  const menu = page.locator('.prose-mobile-menu');
  const toggle = menu.locator('summary');
  const isOpen = () => menu.evaluate(node => node.open);
  const toggleFocused = () => toggle.evaluate(node => node === document.activeElement);
  await toggle.click();
  assert.equal(await isOpen(), true);
  assert.equal(await menu.getByRole('link', {name:'By tag'}).getAttribute('aria-current'), 'page');
  assert.equal(await menu.getByRole('link', {name:'By publisher'}).getAttribute('aria-current'), null);
  await noGuideLinks(menu, 'menu');
  for (const [how, close] of [['Escape', () => page.keyboard.press('Escape')], ['an outside click', () => page.mouse.click(8, 800)]]) {
    await menu.getByRole('link', {name:'By tag'}).focus();
    await close();
    assert.equal(await isOpen(), false, `${how} closes the menu`);
    assert.equal(await toggleFocused(), true, `${how} returns focus to the toggle`);
    await toggle.click();
  }
  await menu.locator('nav').click({position:{x:4, y:4}});
  assert.equal(await isOpen(), true, 'a click inside keeps the menu open');
  await page.keyboard.press('Escape');
  await page.setViewportSize({width:1280, height:720});
}

async function checkCopies(page) {
  const blocks = page.locator('main pre');
  for (let index = 0; index < await blocks.count(); index++) {
    const block = blocks.nth(index);
    const copy = block.locator('xpath=preceding-sibling::button[1]');
    assert.equal(await copy.textContent(), 'Copy');
    const expected = await block.textContent();
    await copy.click();
    await copy.filter({hasText:'Copied'}).waitFor();
    assert.equal(await copy.textContent(), 'Copied');
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), expected);
  }
}

async function checkTargets(page) {
  const targets = page.locator('.prose-brand, .prose-chip, .prose-browse a, .prose-bar nav a, button, .prose-download, a[href*="/v1/auth/github/start"]');
  for (let index = 0; index < await targets.count(); index++) {
    const target = targets.nth(index);
    if (!await target.isVisible()) continue;
    const box = await target.boundingBox();
    assert.ok(box.width >= 44 && box.height >= 44, `${await target.textContent()} is at least 44×44`);
  }
}

async function checkDarkMode(page) {
  const read = () => page.evaluate(() => {
    const style = getComputedStyle(document.body);
    const luminance = value => {
      const rgb = value.match(/[\d.]+/g).slice(0, 3).map(channel => { const c = Number(channel) / 255; return c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4; });
      return .2126 * rgb[0] + .7152 * rgb[1] + .0722 * rgb[2];
    };
    const text = luminance(style.color), background = luminance(style.backgroundColor);
    return {background:style.backgroundColor, contrast:(Math.max(text, background) + .05) / (Math.min(text, background) + .05)};
  });
  await page.emulateMedia({colorScheme:'light'});
  const light = await read();
  await page.emulateMedia({colorScheme:'dark'});
  const dark = await read();
  assert.notEqual(dark.background, light.background, 'dark mode changes the body background');
  assert.ok(light.contrast >= 4.5, `light body contrast is ${light.contrast}`);
  assert.ok(dark.contrast >= 4.5, `dark body contrast is ${dark.contrast}`);
}

// Narrow and 200%-zoom layouts keep every control reachable and both color schemes readable.
async function checkAccessibility(page, website) {
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], {origin:website});
  for (const size of [{width:390, height:844}, {width:640, height:360}]) {
    await page.setViewportSize(size);
    for (const path of ['/', '/docs/packages/', '/docs/publishing/', '/packages/mine/']) {
      await page.goto(website + path);
      assert.ok(await fitsViewport(page), `${path} has no horizontal scroll`);
      await checkCopies(page);
      await checkTargets(page);
      await checkDarkMode(page);
    }
  }
  await page.emulateMedia({colorScheme:'light'});
  await page.setViewportSize({width:1280, height:720});
}

// One API route serves every case; `current` holds the reply the case under test wants.
async function checkCase({page, website}, current, [visit, read, reply, expected]) {
  current.reply = reply;
  current.requested = [];
  await page.goto(website + visit);
  const status = page.locator('#catalog-status');
  await page.waitForFunction(() => !['', 'Loading packages…'].includes(document.getElementById('catalog-status').textContent));
  assert.equal((await status.textContent()).trim(), expected, `${visit} ${JSON.stringify(reply)}`);
  assert.deepEqual(current.requested, [read], `${visit} reads ${read}`);
  const results = page.locator('#package-details, #results').first();
  assert.equal(await results.evaluate(node => node.childElementCount), 0, `${visit} shows no stale results`);
  // A failed or busy read offers Retry and disables the browse links that would fail too; a missing page does not.
  const retryable = expected !== 'Page not found.';
  assert.equal(await page.getByRole('button', {name:'Retry', exact:true}).isVisible(), retryable, `${visit} ${JSON.stringify(reply)} retry`);
  if (visit === '/') {
    const links = page.locator('[data-catalog-browse] a');
    assert.deepEqual(await links.evaluateAll(nodes => nodes.map(node => [node.getAttribute('aria-disabled'), node.hasAttribute('href')])),
      [['true', false], ['true', false]], 'dead browse links are disabled');
  }
  // Only a missing page leaves the search index; a busy or failed read stays indexable.
  const robots = await page.locator('meta[name=robots]').evaluateAll(nodes => nodes.map(node => node.content));
  assert.deepEqual(robots, expected === 'Page not found.' ? ['noindex'] : [], `${visit} ${JSON.stringify(reply)} robots`);
}

async function checkPackageDocsLink(page, website, api, current) {
  const digest = 'sha256:' + 'a'.repeat(64);
  const readmeUrl = `${api}/v1/releases/${digest}/readme`;
  const readmeBody = [
    '# Demo One',
    '',
    'Install with `osprey-pkg add @demo/one` for **fast** and *safe* builds.',
    '',
    'See [package guide](/docs/packages/) and [Osprey](https://www.ospreylang.dev/) — never [evil](javascript:alert(1)), [data](data:text/html,hi), [proto](//evil.example), [slash](/\\evil.example) or ![pic](https://evil.example/a.png).',
    '',
    'Also [plain](http://insecure.example/), [mail](mailto:team@example.com), [relative](docs/x.md) and [spaced]( /docs/spaced/ ).',
    '',
    '>\tTab quote',
    '',
    '<script>window.__readmeXss = 1;</script><img src="x" onerror="window.__readmeXss = 2">',
    '',
    '## Quickstart',
    '',
    '- First item',
    '* Second item',
    '1. Start',
    '2. Stop',
    'Prose after the lists.',
    '- Unordered again',
    '3. Ordered again',
    '',
    '```osprey',
    'fn main() = 0',
    '```',
  ].join('\n');
  let readmeStatus = 200;
  await page.route(readmeUrl, route => route.fulfill({
    status: readmeStatus,
    headers: { 'access-control-allow-origin': website },
    contentType: 'text/plain; charset=utf-8',
    body: readmeStatus === 200 ? readmeBody : '{"code":"release.readme-unavailable","status":404}',
  }));
  const olderDigest = 'sha256:' + 'b'.repeat(64);
  const oldestDigest = 'sha256:' + 'c'.repeat(64);
  // #161: a docs link only for generated docs, the compiler's reason for failed ones, nothing while none is recorded.
  const docsReason = 'unknown symbol path ui::Pick <img src=x onerror=alert(1)>';
  current.reply = {
    status: 200,
    body: JSON.stringify({
      packages: [{
        key: '@demo/one',
        summary: 'Demo package',
        keywords: [],
        warnings: [],
        releases: [
          { digest: oldestDigest, epoch: 1, ordinal: 1, licenseExpression: 'MIT', notices: [], publisherId: '11111111-1111-4111-8111-111111111111', publisherName: 'Demo' },
          { digest, epoch: 1, ordinal: 3, licenseExpression: 'MIT', notices: [], publisherId: '11111111-1111-4111-8111-111111111111', publisherName: 'Demo', docs: { state: 'Generated', reason: '' } },
          { digest: olderDigest, epoch: 1, ordinal: 2, licenseExpression: 'Apache-2.0', notices: [], publisherId: '11111111-1111-4111-8111-111111111111', publisherName: 'Demo', docs: { state: 'Failed', reason: docsReason } },
        ],
      }],
    }),
  };
  await page.goto(website + '/packages/@demo/one/');
  const docsLink = page.locator('.prose-release a.prose-docs-link');
  await docsLink.waitFor();
  // #160: package page renders only the latest release card, linking earlier versions on /versions/.
  assert.equal(await page.locator('.prose-release').count(), 1, 'package page renders only the latest release card (#160)');
  assert.equal((await page.locator('.prose-release h3').textContent()).trim(), 'e1.r3');
  assert.equal((await docsLink.textContent()).trim(), 'API documentation');
  assert.equal(await docsLink.getAttribute('href'), `https://content.example.test/v1/releases/${digest}/docs/api/index.html`);
  const allVersionsLink = page.getByRole('link', { name: 'All 3 versions', exact: true });
  assert.equal(await allVersionsLink.getAttribute('href'), '/packages/@demo/one/versions/');
  // README renders safe markdown prose and neutralizes raw HTML, images, and unsafe link schemes.
  const readme = page.locator('.prose-readme');
  await readme.waitFor({ state: 'visible' });
  assert.equal((await readme.locator('h2').textContent()).trim(), 'README');
  assert.equal((await readme.locator('h3').first().textContent()).trim(), 'Demo One');
  assert.equal((await readme.locator('h4').first().textContent()).trim(), 'Quickstart');
  assert.equal((await readme.locator('strong').first().textContent()).trim(), 'fast');
  assert.equal((await readme.locator('em').first().textContent()).trim(), 'safe');
  // #142: every list line is consumed, a list switches kind without a blank line, and prose after a list is a paragraph.
  assert.deepEqual(await readme.locator(':scope > *').evaluateAll(nodes => nodes.map(n => n.tagName)),
    ['H2', 'H3', 'P', 'P', 'P', 'BLOCKQUOTE', 'P', 'H4', 'UL', 'OL', 'P', 'UL', 'OL', 'PRE']);
  assert.deepEqual(await readme.locator('ul').evaluateAll(lists => lists.map(l => [...l.children].map(li => li.textContent))),
    [['First item', 'Second item'], ['Unordered again']]);
  assert.deepEqual(await readme.locator('ol').evaluateAll(lists => lists.map(l => [...l.children].map(li => li.textContent))),
    [['Start', 'Stop'], ['Ordered again']]);
  assert.equal(await readme.locator(':scope > p', { hasText: 'Prose after the lists.' }).textContent(), 'Prose after the lists.');
  assert.equal(await readme.locator(':scope > p', { hasText: 'Also' }).textContent(), 'Also plain, mail, relative and spaced.');
  assert.equal((await readme.locator('blockquote').textContent()).trim(), 'Tab quote');
  assert.equal((await readme.locator('pre code').textContent()).trim(), 'fn main() = 0');
  assert.deepEqual(await readme.locator('a').evaluateAll(nodes => nodes.map(n => [n.textContent, n.getAttribute('href'), n.rel])), [
    ['package guide', new URL('/docs/packages/', website).href, ''],
    ['Osprey', 'https://www.ospreylang.dev/', 'noopener noreferrer'],
    ['mail', 'mailto:team@example.com', 'noopener noreferrer'],
    ['spaced', new URL('/docs/spaced/', website).href, ''],
  ]);
  assert.equal(await readme.locator('script, img').count(), 0, 'raw HTML and remote images are never rendered');
  assert.equal(await page.evaluate(() => window.__readmeXss), undefined, 'README never executes script');
  // Older releases without a README keep the section hidden without errors.
  readmeStatus = 404;
  await page.goto(website + '/packages/@demo/one/');
  await docsLink.waitFor();
  assert.equal(await readme.isVisible(), false, 'missing README hides the README section');
  // Navigating to /versions/ shows all versions newest-first in a compact list (#160).
  await page.getByRole('link', { name: 'All 3 versions', exact: true }).click();
  await page.locator('.prose-version-list').waitFor();
  assert.equal(new URL(page.url()).pathname, '/packages/@demo/one/versions/');
  assert.deepEqual(await page.locator('.prose-version-row .prose-version-head strong').allTextContents(), ['e1.r3', 'e1.r2', 'e1.r1']);
  assert.equal(await page.locator('.prose-version-row .prose-version-latest').count(), 1);
  assert.equal(await page.locator('[id="e1.r1"] a.prose-version-download').getAttribute('href'), `https://content.example.test/v1/releases/${oldestDigest}/source`);
  assert.equal(await page.locator('[id="e1.r3"] a.prose-docs-link').getAttribute('href'), `https://content.example.test/v1/releases/${digest}/docs/api/index.html`);
  const failedDocs = page.locator('[id="e1.r2"] .prose-docs-failed');
  assert.equal((await failedDocs.textContent()).trim(), `API documentation could not be generated: ${docsReason}`);
  assert.equal(await failedDocs.locator('img').count(), 0, 'the compiler reason renders as text, never markup');
  assert.equal(await page.locator('[id="e1.r2"] a.prose-docs-link').count(), 0, 'failed docs never link (#161)');
  assert.equal(await page.locator('[id="e1.r1"] a.prose-docs-link, [id="e1.r1"] .prose-docs-failed').count(), 0, 'no recorded outcome shows nothing (#161)');
  assert.equal(await page.locator('.prose-version-row a.prose-docs-link').count(), 1);
  await page.unroute(readmeUrl);
}

const checkHostedCatalog = browser => withHostedPage(browser, async fixture => {
  const {page, website, api} = fixture;
  const current = {reply:null, requested:[]};
  await page.route(url => url.origin === api, route => {
    current.requested.push(new URL(route.request().url()).pathname);
    if (current.reply === 'abort') return route.abort('connectionrefused');
    const headers = {'access-control-allow-origin':website, 'access-control-expose-headers':'Retry-After', ...current.reply.headers};
    return route.fulfill({status:current.reply.status, headers, contentType:'application/json', body:current.reply.body ?? '{"code":"x"}'});
  });
  // The API refuses the connection here, so the bridge leaves each static page's own head untouched.
  current.reply = 'abort';
  for (const [visit, status, title] of pagesStatuses) {
    assert.equal((await page.goto(website + visit, {waitUntil:'domcontentloaded'})).status(), status, visit);
    assert.equal(await page.title(), title, `${visit} title`);
    const link = await page.locator('link[rel=canonical]').evaluateAll(nodes => nodes.map(node => node.href));
    assert.deepEqual(link, canonical[visit] ? [canonical[visit]] : [], `${visit} canonical`);
    assert.equal(await page.locator('meta[name=description]').count(), 1, `${visit} description`);
  }
  await checkGuides(page, website);
  await checkRetry(page, website, current);
  await checkPackageDocsLink(page, website, api, current);
  await checkWithoutScript(page, website);
  await checkMenu(page, website);
  await checkAccessibility(page, website);
  for (const testCase of cases) await checkCase(fixture, current, testCase);
});

module.exports = { checkHostedCatalog };
