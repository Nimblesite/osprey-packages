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
  ['/docs/package-manager/', 200, 'Package manager reference · Osprey Packages'], ['/docs/for-ai/', 200, 'For AI agents · Osprey Packages'], ['/guide/', 404, 'Package · Osprey Packages'],
  ['/privacy/', 200, 'Privacy · Osprey Packages'],
  ['/packages/mine/', 200, 'Your packages · Osprey Packages'], ['/publishers/mine/', 200, 'Your publishers · Osprey Packages'], ['/publishers/new/', 200, 'Create a publisher · Osprey Packages'],
  ['/signin/', 200, 'Sign in · Osprey Packages'], ['/register/', 200, 'Create your account · Osprey Packages'], ['/recover/', 200, 'Lost your passkey? · Osprey Packages']];
const site = 'https://packages.ospreylang.dev';
const canonical = Object.fromEntries(['/', '/publishers/', '/tags/', '/docs/', '/docs/packages/', '/docs/publishing/', '/docs/package-manager/', '/docs/for-ai/', '/privacy/', '/packages/mine/', '/publishers/mine/', '/publishers/new/', '/signin/', '/register/', '/recover/'].map(path => [path, site + path]));

// The guides are for hosted-registry visitors: the installed client against this registry, releases through the console.
// Guides live in the footer only: `nav` links to neither.
async function noGuideLinks(nav, where) {
  for (const name of ['Package guide', 'Publishing guide']) assert.equal(await nav.getByRole('link', {name}).count(), 0, `${where} has no ${name} link`);
}

async function assertLinkHrefs(container, pairs) {
  for (const [name, href, exact] of pairs)
    assert.equal(await container.getByRole('link', {name, ...(exact ? {exact:true} : {})}).getAttribute('href'), href);
}

async function mainTextAt(page, url, label, phrases) {
  await page.goto(url);
  const text = await page.locator('main').innerText();
  for (const phrase of phrases) assert.ok(text.includes(phrase), `${label} names ${phrase}`);
  return text;
}

// The site's own policy lets the package guide, and no other page, load its video, poster and captions (#277).
async function checkGuideFilm(page, website) {
  const films = 'https://www.ospreylang.dev/assets/videos/osprey-package-manager';
  const asked = [];
  const answer = route => { asked.push(route.request().url()); return route.fulfill({status:200, headers:{'Access-Control-Allow-Origin':'*'}, body:''}); };
  await page.route(films + '**', answer);
  await page.addInitScript(() => { window.refused = []; document.addEventListener('securitypolicyviolation', event => window.refused.push(event.blockedURI)); });
  await page.goto(website + '/docs/packages/');
  // The source is set directly, so a browser without the codec still asks for the file.
  await page.locator('video').evaluate(video => { video.src = video.querySelector('source').src; video.textTracks[0].mode = 'showing'; video.load(); video.play().catch(() => {}); });
  for (const suffix of ['-poster.jpg', '.mp4', '.en.vtt']) await assert.doesNotReject(async () => {
    for (let tries = 0; !asked.includes(films + suffix); tries++) { if (tries === 50) throw new Error(`the guide never loads ${films + suffix}`); await page.waitForTimeout(100); }
  });
  assert.deepEqual(await page.evaluate(() => window.refused), [], 'the policy refuses nothing on the guide');
  await page.unroute(films + '**', answer);
  for (const path of ['/', '/docs/', '/signin/', '/privacy/']) {
    await page.goto(website + path);
    assert.doesNotMatch(await page.locator('meta[http-equiv=Content-Security-Policy]').getAttribute('content'), /ospreylang\.dev\/?;|media-src/, `${path} loads media from nowhere else`);
  }
}

async function checkGuides(page, website) {
  await checkGuideFilm(page, website);
  await mainTextAt(page, website + '/privacy/', 'privacy page', ['We don\'t count downloads yet', 'no account, name or IP address', 'Cloudflare, Google Cloud and GitHub Pages', 'email address', 'Contact Nimblesite']);
  const guide = await mainTextAt(page, website + '/docs/packages/', 'guide', ['Install Osprey', 'osprey-pkg', 'osprey-pkg add @osprey/json', 'osprey-pkg fetch', 'osprey-pkg verify --offline', 'https://packages-api.ospreylang.dev']);
  const publishing = await mainTextAt(page, website + '/docs/publishing/', 'publishing guide', ['Request release', 'Another commit, tag or branch', 'license = "MIT"', 'summary =', 'keywords =', 'up to twelve tags']);
  // Each publishing step links to the page it happens on.
  await assertLinkHrefs(page.locator('main'), [['Create a publisher and its package', '/publishers/new/?next=package', true], ['Your packages', '/packages/mine/', true]]);
  // [PACKAGE-HOSTED-ROUTES-CONSOLE-NAV] The retired four-step form redirects into the console.
  await page.goto(website + '/release/');
  await page.waitForURL(website + '/packages/mine/');
  assert.ok(guide.includes('audit status unverified') && guide.includes('nobody has vouched for it'), 'guide explains audit unverified');
  for (const text of [guide, publishing]) for (const stale of ['127.0.0.1', 'make registry-serve', './target/osprey-pkg', 'in development'])
    assert.ok(!text.includes(stale), `guides drop ${stale}`);
  const primary = page.locator('.prose-desktop-nav');
  await noGuideLinks(primary, 'header');
  await assertLinkHrefs(primary, [['Sign in', '/signin/'], ['Docs', '/docs/']]);
  const footer = page.locator('footer.prose-footer');
  await assertLinkHrefs(footer, [['Package guide', '/docs/packages/'], ['Package manager docs', '/docs/package-manager/'], ['Publishing guide', '/docs/publishing/'], ['For AI', '/docs/for-ai/']]);
  // The Docs sub-navigation belongs to Docs pages: it lists every guide and marks the open one.
  await page.goto(website + '/docs/publishing/');
  assert.deepEqual(await page.locator('nav.prose-doc-menu a').allTextContents(), ['Docs', 'Package guide', 'Publishing guide', 'Package manager reference', 'For AI agents', 'Issue graph']);
  assert.deepEqual(await page.locator('nav.prose-doc-menu [aria-current=page]').allTextContents(), ['Publishing guide']);
  // [PACKAGE-ISSUE-GRAPH] Only the production build draws the graph; every other build says how to draw one.
  await mainTextAt(page, website + '/docs/issue-graph/', 'issue graph page', ['Every open issue in Osprey Packages', 'This build has no graph.', 'make _issue-graph', '@osprey/issue-graph']);
  assert.deepEqual(await page.locator('nav.prose-doc-menu [aria-current=page]').allTextContents(), ['Issue graph']);
  assert.equal(await page.locator('main svg, script#ig-data').count(), 0, 'no graph outside the production build');
  await mainTextAt(page, website + '/docs/for-ai/', 'For AI doc', ['For AI agents', 'osprey-pkg add @osprey/json', 'osprey-extra-security', '/approvals/', 'max-parallel: 1', 'ci.grant']);
  assert.equal(await page.locator('article img, article video').count(), 0, 'For AI doc has no images or videos');
  const llmsReply = await page.goto(website + '/llms.txt');
  assert.equal(llmsReply.status(), 200, 'llms.txt is served');
  assert.ok((await llmsReply.text()).includes('https://packages.ospreylang.dev/docs/for-ai/'), 'llms.txt indexes /docs/for-ai/');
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
    '',
    '---',
    '',
    '| Feature | Status |',
    '| --- | --- |',
    '| Docs | **Integrated** |',
    '',
    '- [x] Verified release',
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
  assert.equal(await docsLink.getAttribute('href'), '/packages/@demo/one/docs/');
  assert.equal(await docsLink.getAttribute('data-docs-digest'), digest);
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
  // #142: every list line is consumed, a list switches kind without a blank line, and prose after a list is a paragraph;
  // plus horizontal rule, GFM table, task list, and Copy control before code blocks render as pure DOM nodes.
  assert.deepEqual(await readme.locator(':scope > *').evaluateAll(nodes => nodes.map(n => n.tagName)),
    ['H2', 'H3', 'P', 'P', 'P', 'BLOCKQUOTE', 'P', 'H4', 'UL', 'OL', 'P', 'UL', 'OL', 'BUTTON', 'PRE', 'HR', 'DIV', 'UL']);
  assert.equal(await readme.locator('button.prose-copy').count(), 1, 'README code block gets a Copy button');
  assert.deepEqual(await readme.locator('ul').evaluateAll(lists => lists.map(l => [...l.children].map(li => li.textContent.trim()))),
    [['First item', 'Second item'], ['Unordered again'], ['Verified release']]);
  assert.equal(await readme.locator('table th').count(), 2);
  assert.equal((await readme.locator('table td strong').textContent()).trim(), 'Integrated');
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
  assert.equal(await page.locator('[id="e1.r3"] a.prose-docs-link').getAttribute('href'), '/packages/@demo/one/versions/e1.r3/docs/');
  const failedDocs = page.locator('[id="e1.r2"] .prose-docs-failed');
  assert.equal((await failedDocs.textContent()).trim(), `API documentation could not be generated: ${docsReason}`);
  assert.equal(await failedDocs.locator('img').count(), 0, 'the compiler reason renders as text, never markup');
  assert.equal(await page.locator('[id="e1.r2"] a.prose-docs-link').count(), 0, 'failed docs never link (#161)');
  assert.equal(await page.locator('[id="e1.r1"] a.prose-docs-link, [id="e1.r1"] .prose-docs-failed').count(), 0, 'no recorded outcome shows nothing (#161)');
  assert.equal(await page.locator('.prose-version-row a.prose-docs-link').count(), 1);
  // Seamless in-site API docs & clickable typeDiagram SVG inside Osprey Packages shell.
  const docsBase = `https://content.example.test/v1/releases/${digest}/docs`;
  const mockNav = '<div id="tree"><details class="nav-group" open><summary>Types<span class="nav-count">2</span></summary><ul class="nav"><li><a href="../api/demo-packet.html" data-slug="api/demo-packet" title="demo::DemoPacket">demo::DemoPacket</a></li><li><a href="../api/demo-message.html" data-slug="api/demo-message" title="demo::DemoMessage">demo::DemoMessage</a></li></ul></details></div>';
  const mockDocs = {
    // A deduplicated bundle: every api/ page keeps an empty #tree, and the sidebar lives once in assets/nav.html.
    'api/index.html': `<!doctype html><html><head><title>API Reference — Osprey documentation</title></head><body><div id="tree"></div><div class="article"><h1 id="api">API Reference</h1><table><thead><tr><th>Name</th><th>Kind</th><th>Description</th></tr></thead><tbody><tr><td><a href="demo-packet.html">DemoPacket</a></td><td>Type</td><td>Wire packet.</td></tr></tbody></table><script>window.__docsXss = 1;</script></div><nav class="toc"></nav></body></html>`,
    'api/demo-packet.html': `<!doctype html><html><head><title>demo::DemoPacket — Osprey documentation</title></head><body><div class="article"><p class="crumb"><span class="kind">Type</span></p><h1 id="demo-packet">demo::DemoPacket</h1><details class="signature-panel" open><summary>Signature</summary><pre><code class="language-osprey">type demo::DemoPacket</code></pre></details><h3 id="single">Single</h3><ul><li><code>msg: DemoMessage</code></li></ul><h3 id="batch">Batch</h3><ul><li><code>items: List&lt;DemoPacket&gt;</code></li></ul><a href="javascript:alert(1)">bad</a></div><nav class="toc"></nav></body></html>`,
    'api/demo-message.html': `<!doctype html><html><head><title>demo::DemoMessage — Osprey documentation</title></head><body><div class="article"><p class="crumb"><span class="kind">Type</span></p><h1 id="demo-message">demo::DemoMessage</h1><details class="signature-panel" open><summary>Signature</summary><pre><code class="language-osprey">type demo::DemoMessage</code></pre></details><h3 id="demomessage">DemoMessage</h3><ul><li><code>topic: string</code></li></ul></div><nav class="toc"></nav></body></html>`,
    'assets/nav.html': mockNav,
    'assets/search-index.js': 'window.OSPREY_SEARCH=[{"slug":"api/demo-packet","title":"demo::DemoPacket","group":"Type","summary":"Wire packet","body":"single batch"},{"slug":"api/demo-message","title":"demo::DemoMessage","group":"Type","summary":"Message payload","body":"topic"}];',
  };
  await page.route(`${docsBase}/**`, route => {
    const rel = route.request().url().slice(docsBase.length + 1);
    const body = mockDocs[rel];
    return route.fulfill({
      status: body ? 200 : 404,
      headers: { 'access-control-allow-origin': website },
      contentType: rel.endsWith('.js') ? 'application/javascript' : 'text/html; charset=utf-8',
      body: body ?? 'not found',
    });
  });
  await page.route(`${api}/v1/packages/@demo/one`, route => route.fulfill({
    status: 200,
    headers: { 'access-control-allow-origin': website },
    contentType: 'application/json',
    body: JSON.stringify(JSON.parse(current.reply.body).packages[0]),
  }));
  const openDocs = async (rel = '') => {
    await page.goto(`${website}/packages/@demo/one/docs/${rel}`);
    await page.locator('.prose-doc-article h1').waitFor();
  };
  await openDocs();
  assert.equal(await page.locator('.prose-bar').count(), 1, 'integrated docs keep Osprey Packages header');
  assert.equal(await page.locator('.prose-footer').count(), 1, 'integrated docs keep Osprey Packages footer');
  assert.equal(await page.locator('.prose-doc-trail a', { hasText: '@demo/one' }).getAttribute('href'), '/packages/@demo/one/');
  assert.equal(await page.evaluate(() => window.__docsXss), undefined, 'integrated docs never execute untrusted script');
  // The sidebar groups by module and shows short names with full qualified titles (#241).
  const sidebar = page.locator('.prose-doc-menu');
  assert.deepEqual(await sidebar.locator('a[data-slug]').evaluateAll(links => links.map(a => [a.querySelector('.prose-doc-sym-name').textContent.trim(), a.getAttribute('title'), a.getAttribute('href')])), [
    ['DemoMessage', 'demo::DemoMessage', '/packages/@demo/one/docs/api/demo-message.html'],
    ['DemoPacket', 'demo::DemoPacket', '/packages/@demo/one/docs/api/demo-packet.html'],
  ]);
  assert.deepEqual(await sidebar.locator('[aria-current=page]').allTextContents(), ['Overview'], 'the overview marks Overview current');
  // Click types inside interactive typeDiagram SVGs -> navigate seamlessly to each Type page.
  for (const [targetPath, heading, short] of [
    ['/packages/@demo/one/docs/api/demo-packet.html', 'demo::DemoPacket', 'DemoPacket'],
    ['/packages/@demo/one/docs/api/demo-message.html', 'demo::DemoMessage', 'DemoMessage'],
  ]) {
    await page.locator(`svg.prose-td-svg a[href="${targetPath}"]`).first().click();
    await page.locator('.prose-doc-article h1', { hasText: heading }).waitFor();
    assert.equal(new URL(page.url()).pathname, targetPath);
    assert.equal(await page.locator('a[href^="javascript:"]').count(), 0, 'javascript: links stripped from docs');
    assert.equal(await sidebar.locator('[aria-current=page]').getAttribute('title'), heading, `${heading} is the sidebar's current page`);
    assert.equal((await sidebar.locator('[aria-current=page] .prose-doc-sym-name').textContent()).trim(), short, 'sidebar shows short name under module');
  }
  // Verify sidebar search finds symbols cleanly.
  await page.locator('#prose-doc-q').fill('DemoPacket');
  await page.locator('.prose-doc-results a[title="demo::DemoPacket"]').waitFor();
  // Osprey v0.43 collapsed groups: viewer builds sidebar from search index, unsafe slugs left out.
  const collapsed = (group, label, count) => `<details class="nav-group" open data-group="${group}"><summary>${label}<span class="nav-count">${count}</span></summary><ul class="nav"><li><a href="../index.html#group-${group.toLowerCase()}">Browse all ${count}</a></li></ul></details>`;
  const collapsedTree = `<div id="tree"><a class="overview-link" href="../index.html">Overview</a>${collapsed('Type', 'Types', 2)}${collapsed('Function', 'Functions', 1)}</div>`;
  for (const rel of ['api/index.html', 'api/demo-packet.html']) mockDocs[rel] = mockDocs[rel].replace('<div id="tree"></div>', '').replace('<body>', `<body>${collapsedTree}`);
  mockDocs['assets/search-index.js'] = mockDocs['assets/search-index.js'].replace('}];', '},{"slug":"../../secret","title":"escape","group":"Type","summary":"","body":""}];');
  delete mockDocs['assets/nav.html'];
  for (const [rel, currentTitle] of [['api/demo-packet.html', 'demo::DemoPacket'], ['api/index.html', null]]) {
    await openDocs(rel);
    assert.deepEqual(await sidebar.locator('.nav-group a[data-slug]').evaluateAll(links => links.map(a => [a.getAttribute('title'), a.getAttribute('href')])), [
      ['demo::DemoMessage', '/packages/@demo/one/docs/api/demo-message.html'],
      ['demo::DemoPacket', '/packages/@demo/one/docs/api/demo-packet.html'],
    ], `${rel}: search index fills sidebar and drops unsafe slugs`);
    assert.equal(await sidebar.locator('[aria-current=page]').getAttribute('title'), currentTitle, `${rel}: current page`);
  }
  // #240: 158 types + long variant name: diagram sits below table, shows "12 of 158", text stays inside box, fits desktop & phone, keyboard/variant links work, and unrelated types omit diagram.
  const genDocs = (n, pfx, titlePfx, group, body = '') => Array.from({ length: n }, (_, i) => ({
    slug: `api/${pfx}-${i}`, title: `${titlePfx}${i}`, group, summary: group, body,
  }));
  const longName = 'AutoCompleteFilterModeStartsWithCaseSensitive';
  const extraTypes = genDocs(156, 'type', 'demo::ExtraType', 'Type');
  mockDocs['api/demo-packet.html'] = mockDocs['api/demo-packet.html'].replace('<h3 id="single">', `<h3 id="long-variant">${longName}</h3><h3 id="single">`);
  mockDocs['assets/search-index.js'] = `window.OSPREY_SEARCH=${JSON.stringify([
    { slug: 'api/demo-packet', title: 'demo::DemoPacket', group: 'Type', summary: 'Wire packet', body: 'single' },
    { slug: 'api/demo-message', title: 'demo::DemoMessage', group: 'Type', summary: 'Payload', body: 'topic' },
    ...extraTypes,
  ])};`;
  await page.goto(`${website}/packages/@demo/one/docs/`);
  await page.locator('.prose-td-svg').waitFor();
  assert.ok((await page.locator('.prose-td-caption').textContent()).includes('12 of 158'), 'caption names shown of total (#240)');
  const layoutOk = await page.evaluate(name => {
    const tbl = document.querySelector('.prose-doc-article table').getBoundingClientRect();
    const td = document.querySelector('.prose-td').getBoundingClientRect();
    const text = [...document.querySelectorAll('.prose-td-variant')].find(n => n.textContent === name);
    const box = text?.closest('.prose-td-node')?.querySelector('.prose-td-box');
    return { below: tbl.bottom <= td.top + 1, fits: Boolean(text && box && text.getBoundingClientRect().right <= box.getBoundingClientRect().right + 1) };
  }, longName);
  assert.deepEqual(layoutOk, { below: true, fits: true }, 'diagram below table and long label inside box (#240)');
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 844 });
    assert.equal(await fitsViewport(page), true, `diagram fits ${width}px without clipping (#240)`);
  }
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.locator('svg.prose-td-svg a[href$="/api/demo-packet.html#long-variant"]').click();
  await page.locator('.prose-doc-article h1', { hasText: 'demo::DemoPacket' }).waitFor();
  assert.equal(new URL(page.url()).hash, '#long-variant', 'variant row clicks to its anchor (#240)');
  await page.locator('.prose-doc-article .prose-td-svg').waitFor();
  assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll('.prose-doc-article h3, .prose-doc-article > ul')]
    .map(n => `${n.tagName}${n.id ? '#' + n.id : ''}:${n.checkVisibility() ? 'shown' : 'hidden'}`)),
  ['H3#long-variant:shown', 'H3#single:hidden', 'UL:hidden', 'H3#batch:hidden', 'UL:hidden'], 'a type page hides the field lists its diagram draws');
  await page.locator('svg.prose-td-svg a[href$="/api/demo-message.html"]').first().focus();
  await page.keyboard.press('Enter');
  await page.locator('.prose-doc-article h1', { hasText: 'demo::DemoMessage' }).waitFor();
  mockDocs['api/demo-packet.html'] = mockDocs['api/demo-packet.html'].replace('msg: DemoMessage', 'code: int').replace('List&lt;DemoPacket&gt;', 'int');
  await openDocs();
  assert.equal(await page.locator('.prose-td').count(), 0, 'overview diagram omitted when types have no relations (#240)');
  // #241: 5,720 functions + 893 externs + 158 types: lazy windowed render, module groups with short single-line names, filters, sort, ranked search + Show all, keyboard & phone fit.
  mockDocs['api/drop-shadow-effect.html'] = '<!doctype html><html><body><div class="article"><p class="crumb"><span class="kind">Function</span></p><h1 id="drop-shadow-effect">ferroobjects::dropShadowEffect</h1></div></body></html>';
  mockDocs['assets/search-index.js'] = `window.OSPREY_SEARCH=${JSON.stringify([
    ...genDocs(100, 'body', 'ferroobjects::alpha', 'Function', 'uses dropShadow helper'),
    ...genDocs(5590, 'fn', 'ferroobjects::fn_', 'Function'),
    ...genDocs(28, 'ds', 'ferrodraw::dropShadowOpt', 'Function'),
    { slug: 'api/drop-shadow-effect', title: 'ferroobjects::dropShadowEffect', group: 'Function', summary: 'Drop shadow', body: '' },
    { slug: 'api/drop-shadow', title: 'ferroobjects::dropShadow', group: 'Function', summary: 'Exact drop shadow', body: '' },
    ...genDocs(893, 'ext', 'ferroobjects::ext_', 'Extern'),
    ...genDocs(158, 'type', 'ferrotypes::Type', 'Type'),
  ])};`;
  await openDocs();
  assert.equal(await sidebar.locator('a[data-slug]').count(), 0, 'large package draws 0 hidden links on load (#241)');
  assert.deepEqual(await sidebar.locator('.nav-group').evaluateAll(gs => gs.map(g => [g.getAttribute('data-module'), g.querySelector('.nav-count').textContent])), [
    ['ferrodraw', '28'], ['ferroobjects', '6585'], ['ferrotypes', '158'],
  ]);
  const ferroDetails = sidebar.locator('details[data-module="ferroobjects"]');
  await ferroDetails.locator('summary').click();
  await ferroDetails.locator('a[data-slug]').first().waitFor();
  const drawnCount = await ferroDetails.locator('a[data-slug]').count();
  assert.ok(drawnCount > 0 && drawnCount <= 50, `opening 6585-symbol module draws bounded window (${drawnCount}) (#241)`);
  await ferroDetails.locator('.prose-doc-letter', { hasText: /^D$/ }).click();
  const dropLink = ferroDetails.locator('a[title="ferroobjects::dropShadowEffect"]');
  await dropLink.waitFor();
  assert.equal((await dropLink.locator('.prose-doc-sym-name').textContent()).trim(), 'dropShadowEffect', 'module group shows short name without prefix (#241)');
  assert.ok((await dropLink.locator('.prose-doc-sym-name').boundingBox()).height <= 28, 'short symbol name stays on one line without mid-word break (#241)');
  await dropLink.click();
  await page.locator('.prose-doc-article h1', { hasText: 'ferroobjects::dropShadowEffect' }).waitFor();
  assert.equal(await sidebar.locator('[aria-current=page]').getAttribute('title'), 'ferroobjects::dropShadowEffect');
  await sidebar.locator('#prose-doc-kind').selectOption('Extern');
  assert.equal((await sidebar.locator('details[data-module="ferroobjects"] .nav-count').textContent()).trim(), '893', 'kind filter narrows to Extern (#241)');
  await sidebar.locator('#prose-doc-kind').selectOption('');
  await sidebar.locator('#prose-doc-sort').selectOption('name');
  const flatCount = await sidebar.locator('a[data-slug]').count();
  assert.ok(flatCount > 0 && flatCount <= 50, `sort by name draws bounded window (${flatCount}) (#241)`);
  await page.locator('.prose-doc-article h1').click();
  await page.keyboard.press('/');
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'prose-doc-q', '/ focuses symbol filter (#241)');
  await page.locator('#prose-doc-q').fill('dropShadow');
  const resultsHead = await sidebar.locator('.prose-doc-results-head').textContent();
  assert.ok(resultsHead.includes('Showing 20 of 130 matches'), `search shows exact total (${resultsHead}) (#241)`);
  assert.equal(await sidebar.locator('.prose-doc-results a[data-slug]').first().getAttribute('title'), 'ferroobjects::dropShadow', 'exact short-name match ranks #1 ahead of 100 earlier body matches (#241)');
  await sidebar.locator('.prose-doc-show-all').click();
  assert.equal(await sidebar.locator('.prose-doc-results a[data-slug]').count(), 130, 'Show all reveals all 130 matches (#241)');
  await page.locator('#prose-doc-q').focus();
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('#prose-doc-q').inputValue(), '', 'Escape clears filter (#241)');
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await fitsViewport(page), true, 'large docs sidebar fits 390px phone without horizontal scroll (#241)');
  await page.setViewportSize({ width: 1280, height: 720 });
  // #238: /publishers/ shows one card per publisher organization with handle, display name and package count,
  // and its profile page lists every package of that organization.
  const secondDigest = 'sha256:' + 'd'.repeat(64);
  const demoCatalog = JSON.parse(current.reply.body);
  demoCatalog.packages.push({
    key: '@demo/two',
    summary: 'Second demo package',
    keywords: [],
    warnings: [],
    releases: [{ digest: secondDigest, epoch: 1, ordinal: 1, licenseExpression: 'MIT', notices: [], publisherId: '11111111-1111-4111-8111-111111111111', publisherName: 'Demo' }],
  });
  current.reply = { status: 200, body: JSON.stringify(demoCatalog) };
  await page.goto(website + '/publishers/');
  const cards = page.locator('.prose-credits li');
  await cards.first().waitFor();
  assert.equal(await cards.count(), 1, 'one card per publisher organization (#238)');
  assert.equal((await cards.first().locator('a').textContent()).trim(), 'Demo');
  assert.equal((await cards.first().locator('code').textContent()).trim(), '@demo');
  assert.equal((await cards.first().locator('p').textContent()).trim(), '2 packages');
  await cards.first().locator('a').click();
  await page.locator('.prose-publisher h1', { hasText: 'Demo' }).waitFor();
  assert.equal(new URL(page.url()).pathname, '/publishers/11111111-1111-4111-8111-111111111111/');
  assert.equal((await page.locator('.prose-publisher p').textContent()).trim(), '@demo · 2 packages');
  assert.deepEqual(await page.locator('.prose-package h3 a').allTextContents(), ['@demo/one', '@demo/two']);
  await page.unroute(`${docsBase}/**`);
  await page.unroute(`${api}/v1/packages/@demo/one`);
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
