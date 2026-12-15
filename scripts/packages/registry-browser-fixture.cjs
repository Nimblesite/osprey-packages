// Serve the built website the way GitHub Pages does: a file, a directory's index.html, or 404.html
// with status 404 for every other path. Pages sends no security headers, so the browser enforces
// only each page's own <meta> Content-Security-Policy, exactly as in production.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');

const site = 'target/registry-site-build/hosted-fixture';
const mimes = {'.html':'text/html','.css':'text/css','.svg':'image/svg+xml','.ico':'image/x-icon','.mjs':'text/javascript','.wasm':'application/wasm','.txt':'text/plain; charset=utf-8'};

async function withHostedPage(browser, run) {
  await run(await pagesSite(browser));
}

// A fresh page that collects every uncaught page error into `errors`.
async function errorPage(browser) {
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  return {page, errors};
}

// Open `path` on the hosted website and wait until its `heading` shows.
async function open(page, website, path, heading) {
  await page.goto(website + path);
  await page.getByRole('heading', {name:heading, exact:true}).waitFor();
}

// Open `path`, which the page itself redirects to `target`. The redirect can replace the document before
// its load event, so the open waits only for the response and then for the redirect, never racing it.
async function openRedirect(page, website, path, target) {
  await page.goto(website + path, {waitUntil:'commit'});
  await page.waitForURL(website + target);
}

// Click the `role` control called `name`, then wait until the `heading` shows.
async function follow(page, role, name, heading) {
  await page.getByRole(role, {name, exact:true}).click();
  await page.getByRole('heading', {name:heading, exact:true}).waitFor();
}

// Click the `role` control called `name`, then wait until the browser reaches `url`.
async function followTo(page, role, name, url) {
  await page.getByRole(role, {name, exact:true}).click();
  await page.waitForURL(url);
}

// Fill the field labelled `label` with `value`.
const fill = (page, label, value) => page.getByLabel(label, {exact:true}).fill(value);
// Click `control`, then wait until `scope` shows the confirmation `text`.
async function clickAwaiting(control, scope, text) {
  await control.click();
  await scope.getByText(text, {exact:true}).waitFor();
}
// Whether the document, or its `root` element, fits the viewport without horizontal scrolling.
const fitsViewport = (page, root = 'documentElement') => page.evaluate(root => document[root].scrollWidth <= innerWidth, root);
// The elements whose right edge passes the viewport, so a failed fit names its cause.
const overflowing = page => page.evaluate(() => [...document.querySelectorAll('body *')]
  .filter(e => e.getBoundingClientRect().right > document.documentElement.clientWidth + 0.5)
  .map(e => `${e.tagName.toLowerCase()}.${e.className} ${Math.round(e.getBoundingClientRect().width)}px "${(e.textContent || '').trim().slice(0, 30)}"`).slice(0, 8));
// Wait until the `heading` shows, then the whole page must fit the viewport.
async function rendersWithin(page, heading) {
  await page.getByRole('heading', {name:heading}).waitFor();
  assert.equal(await fitsViewport(page, 'body'), true);
}
// The cache-busting `?v=` version an asset URL carries.
const versionOf = (page, asset) => new URL(asset, page.url()).searchParams.get('v');

// Open the home page and follow a link in its "Browse packages" navigation.
async function browseFrom(page, website, link) {
  await page.goto(website);
  await page.getByRole('navigation', {name:'Browse packages'}).getByRole('link', {name:link}).click();
}

// How many links called `name` the page shows, and the [text, href] of every link inside `scope`.
const linkCount = (page, name) => page.getByRole('link', {name, exact:true}).count();
const linksOf = scope => scope.getByRole('link').evaluateAll(nodes => nodes.map(node => [node.textContent, node.getAttribute('href')]));
// The JSON bundle a Playwright `download` saved.
const downloadedJson = async download => JSON.parse(await fs.promises.readFile(await download.path(), 'utf8'));

// The file GitHub Pages answers `pathname` with, and its status.
function served(pathname) {
  const file = path.join(site, decodeURIComponent(pathname), pathname.endsWith('/') ? 'index.html' : '');
  return fs.existsSync(file) && fs.statSync(file).isFile() ? {file, status: 200} : {file: path.join(site, '404.html'), status: 404};
}

async function pagesSite(browser) {
  const website = 'https://packages.example.test';
  const api = 'https://api.example.test';
  const {page, errors:failures} = await errorPage(browser);
  page.setDefaultTimeout(10000);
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

module.exports = { withHostedPage, routePages, errorPage, open, openRedirect, follow, followTo, fill, clickAwaiting, browseFrom, linkCount, linksOf, downloadedJson, fitsViewport, overflowing, rendersWithin, versionOf };
