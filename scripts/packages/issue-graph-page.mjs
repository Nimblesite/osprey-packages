// [PACKAGE-ISSUE-GRAPH] Puts the graph drawn by issue-graph.sh into the built /docs/issue-graph/ page.
// The site's Content-Security-Policy allows no inline style or script, so the SVG's own <style> and
// Osprey's panel stylesheet are served as one hashed file and the page script as another; the facts
// travel as a JSON data block, which never runs.
// Usage: node scripts/packages/issue-graph-page.mjs PAGE.html GRAPH_DIR SITE_DIR
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const [page, graph, site] = process.argv.slice(2);
const read = name => readFileSync(join(graph, name), 'utf8');
const placeholder = /<div class="prose-issue-graph" data-issue-graph>[\s\S]*?<\/div>/u;
const style = /<style>([\s\S]*?)<\/style>\n?/u;

/** Writes `text` into the site as `stem.<digest>.ext` and returns its path. */
function asset(stem, ext, text) {
  const name = `${stem}.${createHash('sha256').update(text).digest('hex').slice(0, 12)}.${ext}`;
  writeFileSync(join(site, name), text);
  return `/${name}`;
}

const svg = read('graph.svg');
const theme = style.exec(svg);
const html = readFileSync(page, 'utf8');
if (!theme || !placeholder.test(html)) throw new Error('issue-graph-page: no SVG style or no page placeholder');
const css = asset('issue-graph', 'css', `${theme[1]}\n${read('panel.css')}`);
const script = asset('issue-graph', 'js', read('issue-graph.js'));
// Avatars dropped: img-src is 'self', so the panel shows each @login without asking GitHub for images.
// `<` escaped so no issue title can close the data block.
const facts = JSON.stringify(JSON.parse(read('graph.json'), (key, value) => (key === 'avatar' ? undefined : value)))
  .replaceAll('<', '\\u003c');
const figure = `<link rel="stylesheet" href="${css}"><figure class="prose-issue-graph">${svg.replace(style, '')}</figure>`
  + '<div class="ig-card" id="ig-card" role="tooltip" hidden></div>'
  + '<aside class="ig-panel" id="ig-panel" aria-label="Issue details" hidden><button class="ig-panel-close" type="button" aria-label="Close details">×</button><div class="ig-panel-body"></div></aside>'
  + `<script type="application/json" id="ig-data">${facts}</script><script src="${script}" defer></script>`;
writeFileSync(page, html.replace(placeholder, () => figure));
