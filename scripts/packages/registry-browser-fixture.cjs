// Serve the built website the way GitHub Pages does: a file, a directory's index.html, or 404.html
// with status 404 for every other path. Pages sends no security headers, so the browser enforces
// only each page's own <meta> Content-Security-Policy, exactly as in production.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');

const site = 'target/registry-site-build/hosted-fixture';
const mimes = {'.html':'text/html','.css':'text/css','.svg':'image/svg+xml','.ico':'image/x-icon','.mjs':'text/javascript','.wasm':'application/wasm'};

async function withHostedPage(browser, run) {
  await run(await pagesSite(browser));
}

// The file GitHub Pages answers `pathname` with, and its status.
function served(pathname) {
  const file = path.join(site, decodeURIComponent(pathname), pathname.endsWith('/') ? 'index.html' : '');
  return fs.existsSync(file) && fs.statSync(file).isFile() ? {file, status: 200} : {file: path.join(site, '404.html'), status: 404};
}

async function pagesSite(browser) {
  const website = 'https://packages.example.test';
  const api = 'https://api.example.test';
  const page = await browser.newPage();
  page.setDefaultTimeout(10000);
  const failures = [];
  page.on('pageerror', error => failures.push(error.message));
  page.on('requestfailed', request => failures.push({url:request.url(), error:request.failure()?.errorText}));
  await routePages(page, website);
  return {page, website, api, failures};
}

// Answer `website` on `target` (a page or a browser context) from the built site.
function routePages(target, website) {
  return target.route(website + '/**', async route => {
    const pathname = new URL(route.request().url()).pathname;
    const {file, status} = served(pathname);
    const body = await fs.promises.readFile(file);
    const contentType = mimes[path.extname(file)];
    assert.ok(contentType, pathname);
    const hash = /\.([0-9a-f]{12})\.(?:css|mjs|wasm)$/.exec(pathname);
    if (hash) assert.equal(createHash('sha256').update(body).digest('hex').slice(0,12), hash[1]);
    await route.fulfill({status, body, contentType});
  });
}

module.exports = { withHostedPage, routePages };
