// [PACKAGE-ISSUE-GRAPH] issue-graph-page.mjs puts a drawn graph into the built page without one inline
// style, without asking GitHub for images, and without letting an issue title end the data block.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const script = new URL('./issue-graph-page.mjs', import.meta.url).pathname;
const placeholder = '<div class="prose-issue-graph" data-issue-graph><p><strong>This build has no graph.</strong></p></div>';
const hostile = '</script><script>alert(1)</script>';
const graph = {
  repo: 'a/b',
  issues: [{ number: 7, title: hostile, author: { login: 'x', avatar: 'https://avatars.githubusercontent.com/u/1?v=4' } }],
};
const svg = '<svg class="ig"><title>&lt;script&gt;</title>\n<style>\n.ig { --idle: .42; }\n</style>\n<g class="ig-node" id="ig-n7"></g></svg>';

/** Builds a site and graph directory, runs the script and returns what it left behind. */
function run({ page = `<html><body><main>${placeholder}<p>after</p></main></body></html>`, drawn = svg } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'issue-graph-page-'));
  const files = { 'graph.svg': drawn, 'graph.json': JSON.stringify(graph), 'panel.css': '.ig-panel { color: red }', 'issue-graph.js': 'void 0;' };
  for (const [name, text] of Object.entries(files)) writeFileSync(join(root, name), text);
  writeFileSync(join(root, 'page.html'), page);
  const result = spawnSync(process.execPath, [script, join(root, 'page.html'), root, root], { encoding: 'utf8' });
  const html = readFileSync(join(root, 'page.html'), 'utf8');
  const assets = readdirSync(root).filter(name => /^issue-graph\.[0-9a-f]{12}\.(css|js)$/u.test(name));
  const read = ext => readFileSync(join(root, assets.find(name => name.endsWith(ext))), 'utf8');
  const out = { status: result.status, html, assets, css: assets.length ? read('.css') : '', js: assets.length ? read('.js') : '' };
  rmSync(root, { recursive: true, force: true });
  return out;
}

const built = run();
assert.equal(built.status, 0);
assert.equal(built.assets.length, 2);
assert.match(built.assets.join(' '), /^issue-graph\.[0-9a-f]{12}\.css issue-graph\.[0-9a-f]{12}\.js$/u);
assert.match(built.css, /\.ig \{ --idle: \.42; \}/u);
assert.match(built.css, /\.ig-panel \{ color: red \}/u);
assert.equal(built.js, 'void 0;');
assert.ok(!built.html.includes('This build has no graph'));
assert.ok(!built.html.includes('<style'));
const [css, js] = built.assets;
for (const part of ['<p>after</p>', `<link rel="stylesheet" href="/${css}">`, `<script src="/${js}" defer></script>`,
  '<figure class="prose-issue-graph"><svg class="ig"><title>&lt;script&gt;</title>\n<g class="ig-node" id="ig-n7"></g></svg></figure>',
  '<aside class="ig-panel" id="ig-panel" aria-label="Issue details" hidden>', '<div class="ig-card" id="ig-card" role="tooltip" hidden></div>']) {
  assert.ok(built.html.includes(part), part);
}
// The facts arrive whole, minus avatars, and a title cannot close the data block.
const block = /<script type="application\/json" id="ig-data">([\s\S]*?)<\/script>/u.exec(built.html);
assert.ok(block);
assert.ok(!block[1].includes('<'));
assert.ok(!built.html.includes('avatars.githubusercontent.com'));
assert.deepEqual(JSON.parse(block[1]), { repo: 'a/b', issues: [{ number: 7, title: hostile, author: { login: 'x' } }] });
assert.equal((built.html.match(/<script/gu) ?? []).length, 2);
// The same input always names the same files.
assert.deepEqual(run().assets, built.assets);

// A page without the placeholder, or an SVG without its style, is refused and leaves the page as it was.
const bare = '<html><body><main><p>no graph here</p></main></body></html>';
const noPlaceholder = run({ page: bare });
assert.notEqual(noPlaceholder.status, 0);
assert.equal(noPlaceholder.html, bare);
assert.deepEqual(noPlaceholder.assets, []);
const noStyle = run({ drawn: '<svg class="ig"></svg>' });
assert.notEqual(noStyle.status, 0);
assert.ok(noStyle.html.includes(placeholder));
console.log('issue-graph-page: ok');
