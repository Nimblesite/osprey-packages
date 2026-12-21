// Browser bridge for hosted catalog, integrated API docs, README rendering and console routes.
// The guest chooses the catalog/console route, request and markup; this module fetches, renders
// pure-DOM READMEs and in-site API docs with clickable typeDiagram SVGs [PACKAGE-HOSTED-ROUTES-CONSOLE].
const binding = document.querySelector('script[data-catalog]');
const detail = document.getElementById('package-details');
const results = detail ?? document.getElementById('results');
const status = document.getElementById('catalog-status');
const field = document.querySelector('input[type=search]');
const followUrl = () => { if (field) field.value = new URLSearchParams(location.search).get('q') ?? ''; };
followUrl();
addEventListener('pageshow', followUrl);
const kind = detail ? 'detail' : 'results';
const retry = document.querySelector('[data-retry]');

const MAX_README_BYTES = 262144;
const DOCS_ROUTE_RE = /^\/packages\/(@[a-z0-9-]{1,39}\/[a-z0-9-]{1,63})(?:\/versions\/(e\d+\.r\d+))?\/docs(?:\/.*)?$/u;
const CONTENT_DOCS_RE = /\/v1\/releases\/(sha256:[0-9a-f]{64})\/docs\/(.+)$/u;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const CONSOLE_ROUTE_RE = /^\/(?:packages\/@[^/]+\/[^/]+\/(?:settings|release)|publishers\/(?:mine|new|[^/]+\/(?:settings|packages\/new))|packages\/mine|approvals)\/?$/u;
const CATALOG_CACHE_KEY = 'registry-catalog-v1';
const CATALOG_CACHE_MAX_BYTES = 2 * 1024 * 1024;
const CATALOG_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const oneLine = text => text.replace(/[\r\n]/gu, ' ');
const el = (tag, props = {}, ...kids) => { const n = Object.assign(document.createElement(tag), props); n.append(...kids); return n; };

async function reply(endpoint) {
  try {
    const response = await fetch(endpoint, { credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(10000) });
    return [String(response.status), oneLine(response.headers.get('Retry-After') ?? ''), await response.text()];
  } catch {
    return ['0', '', ''];
  }
}

// #239: start the catalog fetch right away in parallel with nav.mjs and site.wasm, before WASM loads.
function earlyCatalogEndpoint() {
  const path = location.pathname;
  if (DOCS_ROUTE_RE.test(path) || CONSOLE_ROUTE_RE.test(path)) return null;
  if (detail && path.startsWith('/publishers/')) {
    const id = path.slice('/publishers/'.length).split('/')[0];
    if (!UUID_RE.test(id)) return null;
    const url = new URL(binding.dataset.catalog);
    url.pathname = `/v1/publishers/${id}/releases`;
    return url;
  }
  return (!detail || path === '/publishers' || path === '/publishers/' || path === '/tags' || path.startsWith('/tags/') || path.startsWith('/packages/')) ? new URL(binding.dataset.catalog) : null;
}

const prefetched = (() => {
  const url = earlyCatalogEndpoint();
  if (!url) return null;
  const entry = { href: url.href, settled: false, promise: null };
  entry.promise = reply(url).then(res => { entry.settled = true; return res; });
  return entry;
})();

const { addCopyControls, setBusy, setStatusLoading, loadGuest, runGuest: guest } = await import(document.querySelector('script[type="module"][src^="/nav."]').src);

let cachedDocsMod = null;
async function loadDocsModule() {
  if (!cachedDocsMod) {
    const modPath = binding.dataset.docs || '/registry-docs.mjs';
    cachedDocsMod = await import(modPath);
  }
  return cachedDocsMod;
}

setStatusLoading(status, status.dataset.loading, true);
retry.addEventListener('click', () => {
  setBusy(retry, true);
  location.reload();
});

function offerRetry() {
  retry.hidden = false;
  for (const link of document.querySelectorAll('[data-catalog-browse] a')) {
    link.setAttribute('aria-disabled', 'true');
    link.removeAttribute('href');
  }
}

async function fetchDocResource(url) {
  const response = await fetch(url, { credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(12000) });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.text();
}

async function showConsole(wasm, runModule) {
  const out = await guest(wasm, runModule, ['console-page', location.pathname]);
  if (out.trim() === 'none') return false;
  const template = document.createElement('template');
  template.innerHTML = out.trim();
  const main = template.content.firstElementChild;
  document.querySelector('main').replaceWith(main);
  document.title = `${main.dataset.consoleTitle} · Osprey Packages`;
  await import(binding.dataset.console);
  return true;
}

function writeCatalog(out) {
  const split = out.indexOf('\n');
  const [target, canonical, robots, again] = out.slice(0, split).split('\t');
  if (again) offerRetry();
  if (robots) document.head.append(Object.assign(document.createElement('meta'), { name: 'robots', content: robots }));
  const text = out.slice(split + 1);
  if (target === 'html') writeHtml(text, canonical);
  else {
    results.replaceChildren();
    setStatusLoading(status, text.trim(), false);
  }
}

function safeHref(raw) {
  const value = raw.trim();
  if (!value) return null;
  try {
    if (value.startsWith('/')) {
      const parsed = new URL(value, location.origin);
      return parsed.origin === location.origin ? parsed : null;
    }
    const parsed = new URL(value);
    return ['https:', 'mailto:'].includes(parsed.protocol) ? parsed : null;
  } catch {
    return null;
  }
}

const INLINE_TAGS = [['`', 1, 'code'], ['**', 2, 'strong'], ['~~', 2, 'del'], ['*', 1, 'em']];

// Pure-DOM markdown renderer: never touches innerHTML, disables raw HTML and remote images, and allows only safe links.
function appendInline(parent, text) {
  const token = /(!\[[^\]]*\]\([^)]+\)|`[^`\n]+`|\*\*[^*\n]+\*\*|~~[^~\n]+~~|\*[^*\n]+\*|\[[^\]\n]+\]\([^)\n]+\))/gu;
  let cursor = 0;
  for (const match of text.matchAll(token)) {
    if (match.index > cursor) parent.append(document.createTextNode(text.slice(cursor, match.index)));
    const raw = match[0];
    const styled = INLINE_TAGS.find(([prefix]) => raw.startsWith(prefix));
    if (raw.startsWith('![')) {
      const alt = raw.slice(2, raw.indexOf(']'));
      if (alt) parent.append(document.createTextNode(alt));
    } else if (styled) {
      const node = document.createElement(styled[2]);
      node.textContent = raw.slice(styled[1], -styled[1]);
      parent.append(node);
    } else if (raw.startsWith('[')) {
      const split = raw.indexOf('](');
      const label = raw.slice(1, split);
      const href = safeHref(raw.slice(split + 2, -1));
      if (href) {
        const a = document.createElement('a');
        a.href = href.href;
        if (href.origin !== location.origin) a.rel = 'noopener noreferrer';
        a.textContent = label;
        parent.append(a);
      } else {
        parent.append(document.createTextNode(label));
      }
    }
    cursor = match.index + raw.length;
  }
  if (cursor < text.length) parent.append(document.createTextNode(text.slice(cursor)));
}

function splitTableRow(line) {
  const trimmed = line.trim().replace(/^\|/u, '').replace(/\|$/u, '');
  return trimmed.split('|').map(cell => cell.trim());
}

function isTableSeparator(line) {
  return /^\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)+\|?$/u.test(line.trim());
}

function renderReadme(section, markdown) {
  const heading = document.createElement('h2');
  heading.textContent = 'README';
  const nodes = [heading];
  const lines = markdown.replace(/\r\n?/gu, '\n').split('\n');
  const orderedItem = /^\s*\d+\.\s+([\s\S]*)$/u;
  const unorderedItem = /^\s*[-*]\s+([\s\S]*)$/u;
  const hrRule = /^(?:-{3,}|\*{3,}|_{3,})$/u;
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) { i++; continue; }
    if (line.startsWith('```')) {
      const lang = line.slice(3).trim().toLowerCase().replace(/[^a-z0-9_-]/gu, '');
      const codeLines = [];
      for (i++; i < lines.length && !lines[i].startsWith('```'); i++) codeLines.push(lines[i]);
      if (i < lines.length) i++;
      nodes.push(el('pre', {}, el('code', { ...(lang ? { className: `language-${lang}` } : {}), textContent: codeLines.join('\n') })));
      continue;
    }
    if (hrRule.test(line.trim())) { nodes.push(el('hr')); i++; continue; }
    const headingMatch = /^(#{1,6})\s+(.*)$/u.exec(line);
    if (headingMatch) {
      const h = el(`h${Math.min(headingMatch[1].length + 2, 6)}`);
      appendInline(h, headingMatch[2].trim());
      nodes.push(h);
      i++;
      continue;
    }
    if (line.includes('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
      const headers = splitTableRow(line);
      i += 2;
      const headRow = el('tr');
      for (const hCell of headers) { const th = el('th', { scope: 'col' }); appendInline(th, hCell); headRow.append(th); }
      const tbody = el('tbody');
      while (i < lines.length && lines[i].trim() && lines[i].includes('|')) {
        const tr = el('tr');
        const cells = splitTableRow(lines[i]);
        for (let c = 0; c < headers.length; c++) { const td = el('td'); appendInline(td, cells[c] ?? ''); tr.append(td); }
        tbody.append(tr);
        i++;
      }
      nodes.push(el('div', { className: 'prose-readme-table' }, el('table', {}, el('thead', {}, headRow), tbody)));
      continue;
    }
    const ordered = orderedItem.test(line);
    const itemPattern = ordered ? orderedItem : unorderedItem;
    if (itemPattern.test(line)) {
      const list = el(ordered ? 'ol' : 'ul');
      while (i < lines.length) {
        const item = itemPattern.exec(lines[i]);
        if (!item) break;
        const li = el('li');
        const task = /^\[([ xX])\]\s+([\s\S]*)$/u.exec(item[1]);
        if (task) {
          li.className = 'prose-readme-task';
          li.append(el('input', { type: 'checkbox', disabled: true, checked: task[1].toLowerCase() === 'x' }), ' ');
          appendInline(li, task[2]);
        } else appendInline(li, item[1]);
        list.append(li);
        i++;
      }
      nodes.push(list);
      continue;
    }
    if (/^>\s+/u.test(line)) {
      const parts = [];
      while (i < lines.length && /^>\s+/u.test(lines[i])) { parts.push(lines[i].replace(/^>\s+/u, '')); i++; }
      const p = el('p');
      appendInline(p, parts.join(' '));
      nodes.push(el('blockquote', {}, p));
      continue;
    }
    const para = [];
    do {
      para.push(lines[i].trim());
      i++;
    } while (
      i < lines.length
      && lines[i].trim()
      && !lines[i].startsWith('```')
      && !hrRule.test(lines[i].trim())
      && !(lines[i].includes('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1]))
      && !/^(#{1,6}\s|\s*[-*]\s|\s*\d+\.\s|>\s)/u.test(lines[i])
    );
    const p = document.createElement('p');
    appendInline(p, para.join(' '));
    nodes.push(p);
  }
  section.replaceChildren(...nodes);
  section.hidden = false;
  addCopyControls(section);
  void loadDocsModule().then(mod => {
    for (const codeEl of section.querySelectorAll('pre code')) mod.highlightCodeElement(document, codeEl);
  }).catch(() => {});
}

async function loadReadme() {
  const section = results.querySelector('[data-readme-path]');
  if (!section) return false;
  try {
    const endpoint = new URL(binding.dataset.catalog);
    endpoint.pathname = section.dataset.readmePath;
    const response = await fetch(endpoint, { credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(10000) });
    if (!response.ok) return false;
    const text = await response.text();
    if (text.trim() && text.length <= MAX_README_BYTES) {
      renderReadme(section, text);
      return true;
    }
    return false;
  } catch {
    /* older releases or transient readme failures keep the section hidden */
    return false;
  }
}

function currentPackageKey() {
  const m = /^\/packages\/(@[a-z0-9-]{1,39}\/[a-z0-9-]{1,63})(?:\/|$)/u.exec(location.pathname);
  return m ? m[1] : '';
}

// Keep visitors inside Osprey Packages when opening API docs: convert content-origin docs links
// into seamless in-site `/packages/@scope/name/docs/...` (or `/versions/eX.rY/docs/...`) links.
function integrateDocsLinks() {
  const pkgKey = currentPackageKey();
  if (!pkgKey) return;
  const onVersions = location.pathname.endsWith('/versions/') || location.pathname.endsWith('/versions');
  for (const link of results.querySelectorAll('a.prose-docs-link')) {
    const href = link.getAttribute('href') ?? '';
    const m = CONTENT_DOCS_RE.exec(href);
    if (!m) continue;
    link.dataset.contentDocsHref = href;
    link.dataset.docsDigest = m[1];
    const row = link.closest('[id]');
    const ver = row?.id ?? '';
    if (onVersions && /^e\d+\.r\d+$/u.test(ver)) {
      link.setAttribute('href', `/packages/${pkgKey}/versions/${ver}/docs/`);
    } else {
      link.setAttribute('href', `/packages/${pkgKey}/docs/`);
    }
  }
}

// Enrich a package page with clickable typeDiagram preview (and overview modules when no README exists).
async function enhancePackageWithDocsPreview(hasReadme) {
  const pkgKey = currentPackageKey();
  if (!pkgKey || !binding.dataset.content) return;
  if (location.pathname !== `/packages/${pkgKey}/` && location.pathname !== `/packages/${pkgKey}`) return;
  const docsLink = results.querySelector('.prose-release a.prose-docs-link');
  const digest = docsLink?.dataset.docsDigest;
  if (!digest) return;
  try {
    const mod = await loadDocsModule();
    const preview = await mod.loadPackageDocsPreview({
      doc: document,
      contentOrigin: binding.dataset.content,
      pkgKey,
      digest,
      docsBasePath: `/packages/${pkgKey}/docs`,
      fetchText: fetchDocResource,
    });
    if (!preview) return;
    const primary = results.querySelector('.prose-primary');
    if (!primary) return;

    if (!hasReadme && preview.modules.length > 0) {
      const list = el('ul', { className: 'prose-overview-modules' }, ...preview.modules.slice(0, 6).map(m =>
        el('li', {}, el('a', { href: `/packages/${pkgKey}/docs/${m.slug.endsWith('.html') ? m.slug : `${m.slug}.html`}`, textContent: m.title }), el('p', { textContent: m.summary }))));
      const overview = el('section', { className: 'prose-overview' }, el('h2', { textContent: 'Overview' }),
        el('pre', {}, el('code', { textContent: `osprey-pkg add ${pkgKey}` })), list);
      primary.prepend(overview);
      addCopyControls(overview);
    }

    if (preview.diagram) {
      primary.append(preview.diagram);
    }
  } catch { /* docs preview is progressive enhancement; ignore network/CORS errors */ }
}

function writeHtml(text, canonical) {
  results.innerHTML = text;
  setStatusLoading(status, '', false);
  const heading = results.querySelector('h1');
  if (heading && kind === 'detail') document.title = `${heading.textContent} · Osprey Packages`;
  if (canonical) writeCanonical(canonical);
  if (location.hash) document.getElementById(location.hash.slice(1))?.scrollIntoView();
  integrateDocsLinks();
  void loadReadme().then(hasReadme => enhancePackageWithDocsPreview(hasReadme));
}

function writeCanonical(canonical) {
  const existing = document.querySelector('link[rel=canonical]');
  const link = existing ?? document.head.appendChild(Object.assign(document.createElement('link'), { rel: 'canonical' }));
  link.href = canonical;
}

function pickRelease(releases, wantedVersion) {
  if (!Array.isArray(releases) || releases.length === 0) return null;
  if (wantedVersion) {
    return releases.find(r => `e${r.epoch}.r${r.ordinal}` === wantedVersion) ?? null;
  }
  return releases.reduce((best, r) => (
    !best || r.epoch > best.epoch || (r.epoch === best.epoch && r.ordinal > best.ordinal) ? r : best
  ), null);
}

function showMissingPage(message) {
  results.replaceChildren();
  setStatusLoading(status, message, false);
  document.head.append(Object.assign(document.createElement('meta'), { name: 'robots', content: 'noindex' }));
  return true;
}

async function showHostedDocs() {
  if (!detail || !DOCS_ROUTE_RE.test(location.pathname)) return false;
  const mod = await loadDocsModule();
  const parsed = mod.parseDocsRoute(location.pathname);
  if (!parsed) return false;

  const endpoint = new URL(binding.dataset.catalog);
  endpoint.pathname = `/v1/packages/${parsed.key}`;
  const [code, , body] = await reply(endpoint);
  if (code === '404') return showMissingPage('Package not found.');
  if (code !== '200') {
    results.replaceChildren();
    setStatusLoading(status, status.dataset.error, false);
    offerRetry();
    return true;
  }

  let pkg;
  try { pkg = JSON.parse(body); } catch { pkg = null; }
  const release = pickRelease(pkg?.releases, parsed.version);
  if (!release) return showMissingPage('Release not found.');

  if (release.docs?.state !== 'Generated' || !binding.dataset.content) {
    setStatusLoading(status, '', false);
    const note = release.docs?.state === 'Failed'
      ? `API documentation could not be generated: ${release.docs.reason ?? ''}` : 'API documentation is not available for this release yet.';
    results.replaceChildren(el('article', { className: 'prose-doc-article' }, el('h1', { textContent: `${parsed.key} API documentation` }),
      el('p', { textContent: note }), el('p', {}, el('a', { href: `/packages/${parsed.key}/`, textContent: `← Back to ${parsed.key}` }))));
    document.title = `${parsed.key} · API documentation · Osprey Packages`;
    return true;
  }

  const session = mod.createDocsSession({
    doc: document,
    container: results,
    contentOrigin: binding.dataset.content,
    pkgKey: parsed.key,
    release,
    basePath: parsed.basePath,
    fetchText: fetchDocResource,
  });
  try {
    await session.renderPage(parsed.relPath, location.hash, false);
    setStatusLoading(status, '', false);
    writeCanonical(new URL(location.pathname, location.origin).href);
    addEventListener('popstate', () => {
      const next = mod.parseDocsRoute(location.pathname);
      if (next && next.key === parsed.key && next.basePath === parsed.basePath) {
        void session.renderPage(next.relPath, location.hash, false);
      } else {
        location.reload();
      }
    });
  } catch {
    results.replaceChildren();
    setStatusLoading(status, 'API documentation could not be loaded.', false);
    offerRetry();
  }
  return true;
}

function readCachedCatalog(pathname) {
  if (pathname !== '/v1/packages') return '';
  try {
    const saved = JSON.parse(localStorage.getItem(CATALOG_CACHE_KEY) ?? 'null');
    return saved && typeof saved.body === 'string' && saved.body && Date.now() - Number(saved.at ?? 0) < CATALOG_CACHE_TTL_MS ? saved.body : '';
  } catch { return ''; }
}

function saveCachedCatalog(pathname, body) {
  if (pathname !== '/v1/packages' || body.length > CATALOG_CACHE_MAX_BYTES) return;
  try {
    const parsed = JSON.parse(body);
    if (Array.isArray(parsed?.packages) && parsed.packages.length > 0) localStorage.setItem(CATALOG_CACHE_KEY, JSON.stringify({ at: Date.now(), body }));
    else if (Array.isArray(parsed?.packages)) localStorage.removeItem(CATALOG_CACHE_KEY);
  } catch { /* ignore storage or parse errors */ }
}

async function runCatalog(wasm, runModule) {
  const path = (await guest(wasm, runModule, ['catalog-endpoint', location.pathname, kind])).trim();
  const endpoint = new URL(binding.dataset.catalog);
  endpoint.pathname = path;
  const pending = prefetched?.href === endpoint.href ? prefetched.promise : reply(endpoint);
  const render = (code, retryAfter, body) => guest(wasm, runModule, ['catalog-reply', location.pathname,
    oneLine(field?.value ?? ''), binding.dataset.content, kind, code, retryAfter, oneLine(body)]);
  let cachedBody = '';
  if (!prefetched?.settled) {
    cachedBody = readCachedCatalog(endpoint.pathname);
    if (cachedBody) {
      const cachedOut = await render('200', '', cachedBody);
      if (/^html[\t\n]/u.test(cachedOut)) writeCatalog(cachedOut);
    }
  }
  const [code, retryAfter, body] = await pending;
  if (code === '200') saveCachedCatalog(endpoint.pathname, body);
  if (code === '200' && cachedBody && body === cachedBody) return;
  writeCatalog(await render(code, retryAfter, body));
}

try {
  if (!await showHostedDocs()) {
    const [wasm, { makeWasi }] = await loadGuest(binding.dataset.guest, binding.dataset.host);
    if (!await showConsole(wasm, makeWasi)) await runCatalog(wasm, makeWasi);
  }
} catch {
  results.replaceChildren();
  setStatusLoading(status, status.dataset.error, false);
  offerRetry();
}
