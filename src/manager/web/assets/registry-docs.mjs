// Integrated in-site API documentation viewer for Osprey Packages.
// Renders compiler-generated package docs directly inside the Osprey Packages shell
// using pure DOM reconstruction (zero innerHTML, zero eval, strict CSP).
import {
  bindNavigate,
  collectTableTypes,
  extractTypeRefs,
  htmlEl,
  mountTypeDiagram,
  parseTypeFromArticle,
  renderTypeDiagram,
  shortTypeName,
  stubTypeNode,
} from './type-diagram.mjs';

const SAFE_TAGS = new Set([
  'H1', 'H2', 'H3', 'H4', 'H5', 'H6',
  'P', 'A', 'CODE', 'PRE', 'SPAN', 'STRONG', 'EM', 'DEL',
  'UL', 'OL', 'LI',
  'TABLE', 'THEAD', 'TBODY', 'TR', 'TH', 'TD',
  'DETAILS', 'SUMMARY', 'BLOCKQUOTE', 'DL', 'DT', 'DD',
  'HR', 'BR', 'NAV', 'DIV', 'SECTION',
]);

const SAFE_CLASSES = new Set([
  'crumb', 'kind', 'summary', 'signature-panel',
  'nav-group', 'nav-count', 'nav', 'overview-link', 'toc',
  'language-osprey', 'language-osprey-ml', 'language-osprey-python', 'language-osprey-ts',
  'language-python', 'language-typescript', 'language-typediagram',
  'token', 'keyword', 'string', 'function', 'type', 'number', 'operator', 'interpolation', 'punctuation', 'comment',
]);

const ROUTE_RE = /^\/packages\/(@[a-z0-9-]{1,39}\/[a-z0-9-]{1,63})(?:\/versions\/(e\d+\.r\d+))?\/docs(?:\/(.*))?$/u;
const SAFE_REL_RE = /^[A-Za-z0-9._/-]{1,200}$/u;

const HIGHLIGHT_RULES = [
  { kind: 'comment', re: /\/\*[\s\S]*?(?:\*\/|$)|\/\/[^\n]*|#[^\n]*/gu },
  { kind: 'string', re: /"(?:[^"\\]|\\.)*"/gu },
  { kind: 'keyword', re: /\b(?:fn|let|mut|match|type|export|effect|perform|handler|handle|static|control|abort|once|many|replayable|resume|return|in|extern|spawn|await|yield|if|else|import|module|namespace|try|finally|use|true|false|where|def|class|from|as|async|interface|enum|const|function|union|alias|typeDiagram)\b/gu },
  { kind: 'type', re: /\b(?:int|float|string|bool|unit|never|List|Map|Set|Option|Result|Success|Error|Some|None|Ok|Err|Ptr|Channel|Fiber|Json|HttpResponse|ArithFault|DeadlineExceeded|String|Int|Bool|DateTime|Uuid)\b/gu },
  { kind: 'number', re: /\b(?:0x[\da-f]+|\d+(?:\.\d+)?)\b/giu },
  { kind: 'operator', re: /\|>|->|=>|<-|\?:|==|!=|<=|>=|&&|\|\||[+\-*/%=<>!]/gu },
  { kind: 'function', re: /\b[a-z_][a-zA-Z0-9_]*(?=\s*\()/gu },
];

export function parseDocsRoute(pathname) {
  const m = ROUTE_RE.exec(pathname);
  if (!m) return null;
  const key = m[1];
  const version = m[2] ?? '';
  let rawRel = (m[3] ?? '').replace(/^\/+/u, '');
  if (!rawRel || rawRel === 'index.html') rawRel = 'api/index.html';
  else if (!rawRel.endsWith('.html')) rawRel = `${rawRel.replace(/\/+$/u, '')}.html`;
  if (!isSafeRelPath(rawRel)) return null;
  const basePath = version ? `/packages/${key}/versions/${version}/docs` : `/packages/${key}/docs`;
  return { key, version, relPath: rawRel, basePath };
}

export function isSafeRelPath(rel) {
  if (!SAFE_REL_RE.test(rel)) return false;
  if (rel.startsWith('/') || rel.includes('..') || rel.includes('\\') || rel.includes('//')) return false;
  return rel.endsWith('.html') || rel.endsWith('.js') || rel.endsWith('.json') || rel.endsWith('.svg');
}

export function resolveRelativeDocPath(rawHref, currentRelPath) {
  const trimmed = String(rawHref ?? '').trim();
  if (!trimmed) return null;
  const hashIdx = trimmed.indexOf('#');
  const hash = hashIdx >= 0 ? trimmed.slice(hashIdx) : '';
  const pathPart = hashIdx >= 0 ? trimmed.slice(0, hashIdx) : trimmed;
  if (!pathPart) return { relPath: currentRelPath, hash };
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/u.test(pathPart) || pathPart.startsWith('//')) return null;

  const baseSegments = currentRelPath.split('/').slice(0, -1);
  const parts = pathPart.startsWith('/') ? pathPart.slice(1).split('/') : [...baseSegments, ...pathPart.split('/')];
  const stack = [];
  for (const seg of parts) {
    if (!seg || seg === '.') continue;
    if (seg === '..') {
      if (stack.length === 0) return null;
      stack.pop();
    } else {
      stack.push(seg);
    }
  }
  let resolved = stack.join('/');
  if (!resolved || resolved === 'index.html') resolved = 'api/index.html';
  if (!isSafeRelPath(resolved)) return null;
  return { relPath: resolved, hash };
}

export function safeExternalHref(raw) {
  const value = String(raw ?? '').trim();
  if (!value) return null;
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'https:' || parsed.protocol === 'mailto:' ? parsed.href : null;
  } catch {
    return null;
  }
}

/**
 * Parse `window.OSPREY_SEARCH=[...]` safely as JSON without eval or script execution.
 */
export function parseSearchIndex(rawText) {
  const trimmed = String(rawText ?? '').trim();
  if (!trimmed) return [];
  let json = trimmed;
  const prefix = 'window.OSPREY_SEARCH=';
  if (json.startsWith(prefix)) json = json.slice(prefix.length).trim();
  if (json.endsWith(';')) json = json.slice(0, -1).trim();
  try {
    const parsed = JSON.parse(json);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(entry => entry && typeof entry.slug === 'string' && typeof entry.title === 'string')
      .map(entry => ({
        slug: entry.slug.replace(/^\/+/u, ''),
        title: entry.title,
        group: typeof entry.group === 'string' ? entry.group : '',
        summary: typeof entry.summary === 'string' ? entry.summary : '',
        body: typeof entry.body === 'string' ? entry.body : '',
      }));
  } catch {
    return [];
  }
}

/**
 * Fill the compiler's collapsed sidebar groups, which hold only a `Browse all` link, from the search index,
 * as the compiler's own script does. `navRel` is the page the sidebar's relative links are written for.
 */
function filledNav(navDoc, entries, navRel) {
  const root = navRel.includes('/') ? '../' : '';
  for (const group of navDoc.querySelectorAll('.nav-group[data-group]')) {
    const pages = entries.filter(entry => entry.group === group.dataset.group && isSafeRelPath(`${entry.slug}.html`));
    if (pages.length === 0) continue;
    group.removeAttribute('open');
    group.querySelector('.nav')?.replaceChildren(...pages.map(({ slug, title }) => {
      const link = htmlEl(navDoc, 'a', { href: `${root}${slug}.html`, title, textContent: title });
      link.setAttribute('data-slug', slug);
      return htmlEl(navDoc, 'li', {}, [link]);
    }));
  }
  return navDoc.querySelector('#tree')?.outerHTML ?? '';
}

/**
 * Pure-DOM syntax highlighter for Osprey/typeDiagram code blocks. Never uses innerHTML.
 */
export function highlightCodeElement(doc, codeEl) {
  const cls = codeEl.className || '';
  if (!/language-(?:osprey|python|typescript|typediagram)/u.test(cls)) return;
  const text = codeEl.textContent ?? '';
  if (!text || text.length > 65536) return;

  const matches = [];
  for (const { kind, re } of HIGHLIGHT_RULES) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(text)) !== null) {
      if (m[0].length === 0) break;
      matches.push({ start: m.index, end: m.index + m[0].length, kind });
    }
  }
  matches.sort((a, b) => a.start - b.start || (b.end - b.start) - (a.end - a.start));

  const frag = doc.createDocumentFragment();
  let cursor = 0;
  for (const m of matches) {
    if (m.start < cursor) continue;
    if (m.start > cursor) frag.append(doc.createTextNode(text.slice(cursor, m.start)));
    const span = doc.createElement('span');
    span.className = `token ${m.kind}`;
    span.textContent = text.slice(m.start, m.end);
    frag.append(span);
    cursor = m.end;
  }
  if (cursor < text.length) frag.append(doc.createTextNode(text.slice(cursor)));
  codeEl.replaceChildren(frag);
}

/**
 * Strict allowlist pure-DOM node sanitizer for compiler-generated doc HTML.
 * Rewrites doc-relative links into in-site package docs URLs and drops all scripts,
 * styles, event handlers, images, and unsafe schemes.
 */
function appendSanitizedChildren(doc, source, target, ctx) {
  for (const child of source.childNodes) {
    const clean = sanitizeNode(doc, child, ctx);
    if (clean) target.append(clean);
  }
  return target;
}

export function sanitizeNode(doc, node, ctx) {
  const { currentRelPath, basePath, onNavigate } = ctx;
  if (!node) return null;
  if (node.nodeType === 3) return doc.createTextNode(node.nodeValue ?? '');
  if (node.nodeType !== 1) return null;

  const tag = node.tagName.toUpperCase();
  if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'IFRAME' || tag === 'OBJECT' || tag === 'EMBED' || tag === 'IMG' || tag === 'SVG' || tag === 'FORM' || tag === 'INPUT' || tag === 'BUTTON') {
    return null;
  }

  if (!SAFE_TAGS.has(tag)) {
    return appendSanitizedChildren(doc, node, doc.createDocumentFragment(), ctx);
  }

  const out = doc.createElement(tag.toLowerCase());
  const id = node.getAttribute('id');
  if (id && /^[A-Za-z0-9_-]{1,128}$/u.test(id)) out.id = id;

  const rawClass = node.getAttribute('class');
  if (rawClass) {
    const kept = rawClass.split(/\s+/u).filter(c => SAFE_CLASSES.has(c));
    if (kept.length > 0) out.className = kept.join(' ');
  }

  if (tag === 'DETAILS' && node.hasAttribute('open')) out.setAttribute('open', '');
  if (node.getAttribute('aria-hidden') === 'true') out.setAttribute('aria-hidden', 'true');
  const ariaLabel = node.getAttribute('aria-label');
  if (ariaLabel) out.setAttribute('aria-label', ariaLabel.slice(0, 160));
  const titleAttr = node.getAttribute('title');
  if (titleAttr) out.setAttribute('title', titleAttr.slice(0, 200));
  const slug = node.getAttribute('data-slug');
  if (slug && /^[A-Za-z0-9._/-]{1,160}$/u.test(slug)) out.setAttribute('data-slug', slug);

  if (tag === 'A') {
    const rawHref = node.getAttribute('href') ?? '';
    const rel = resolveRelativeDocPath(rawHref, currentRelPath);
    if (rel) {
      const href = `${basePath}/${rel.relPath}${rel.hash}`;
      out.setAttribute('href', href);
      bindNavigate(out, href, onNavigate);
    } else {
      const ext = safeExternalHref(rawHref);
      if (ext) {
        out.setAttribute('href', ext);
        out.setAttribute('rel', 'noopener noreferrer');
      } else {
        return appendSanitizedChildren(doc, node, doc.createElement('span'), ctx);
      }
    }
  }

  return appendSanitizedChildren(doc, node, out, ctx);
}

function addCopyButtons(doc, container) {
  for (const pre of container.querySelectorAll('pre')) {
    if (pre.previousElementSibling?.classList.contains('prose-copy')) continue;
    const btn = doc.createElement('button');
    btn.type = 'button';
    btn.className = 'prose-copy';
    btn.textContent = 'Copy';
    btn.addEventListener('click', async () => {
      try {
        await navigator.clipboard?.writeText(pre.textContent ?? '');
        btn.textContent = 'Copied';
        setTimeout(() => { btn.textContent = 'Copy'; }, 1500);
      } catch {
        btn.textContent = 'Copy failed';
        setTimeout(() => { btn.textContent = 'Copy'; }, 1500);
      }
    });
    pre.before(btn);
  }
}

function buildToc(doc, article) {
  const headings = [...article.querySelectorAll('h2[id], h3[id]')];
  if (headings.length === 0) return null;
  const nav = doc.createElement('nav');
  nav.className = 'toc';
  nav.setAttribute('aria-label', 'On this page');
  const title = doc.createElement('p');
  title.className = 'prose-doc-toc-title';
  title.textContent = 'On this page';
  nav.append(title);
  for (const h of headings) {
    const a = doc.createElement('a');
    a.href = `#${h.id}`;
    a.textContent = h.textContent.trim();
    if (h.tagName === 'H3') a.className = 'prose-doc-toc-sub';
    nav.append(a);
  }
  return nav;
}

function buildSearchUi(doc, entries, basePath, onNavigate) {
  const wrap = doc.createElement('div');
  wrap.className = 'prose-doc-search';

  const label = doc.createElement('label');
  label.className = 'prose-sr-only';
  label.htmlFor = 'prose-doc-q';
  label.textContent = 'Search API reference';

  const input = doc.createElement('input');
  input.id = 'prose-doc-q';
  input.type = 'search';
  input.placeholder = 'Search symbols…';
  input.autocomplete = 'off';
  input.setAttribute('aria-keyshortcuts', '/');

  const results = doc.createElement('div');
  results.className = 'prose-doc-results';
  results.setAttribute('role', 'region');
  results.setAttribute('aria-label', 'Search results');
  results.setAttribute('aria-live', 'polite');

  function renderHits(query) {
    const q = query.trim().toLowerCase();
    if (!q) { results.replaceChildren(); return; }
    const hits = entries
      .filter(e => e.title.toLowerCase().includes(q) || e.summary.toLowerCase().includes(q) || e.body.toLowerCase().includes(q))
      .slice(0, 12);
    if (hits.length === 0) {
      const empty = doc.createElement('p');
      empty.className = 'prose-doc-empty';
      empty.textContent = 'No matching symbols.';
      results.replaceChildren(empty);
      return;
    }
    const list = doc.createElement('ul');
    for (const hit of hits) {
      const li = doc.createElement('li');
      const a = doc.createElement('a');
      const rel = hit.slug.endsWith('.html') ? hit.slug : `${hit.slug}.html`;
      const href = `${basePath}/${rel}`;
      a.href = href;
      a.textContent = hit.title;
      bindNavigate(a, href, onNavigate);
      li.append(a);
      if (hit.group) {
        const badge = doc.createElement('span');
        badge.className = 'nav-count';
        badge.textContent = hit.group;
        li.append(badge);
      }
      list.append(li);
    }
    results.replaceChildren(list);
  }

  input.addEventListener('input', () => renderHits(input.value));
  wrap.append(label, input, results);
  return { wrap, input };
}

function buildTypeIndex(searchEntries, navRoot, basePath) {
  const index = new Map();
  const list = [];
  const register = (fullName, slug, summary = '') => {
    const cleanRel = slug.endsWith('.html') ? slug : `${slug}.html`;
    if (!isSafeRelPath(cleanRel)) return;
    const shortName = shortTypeName(fullName);
    const entry = { fullName, shortName, relPath: cleanRel, href: `${basePath}/${cleanRel}`, summary };
    if (!index.has(fullName)) list.push(entry);
    index.set(fullName, entry);
    if (!index.has(shortName)) index.set(shortName, entry);
  };

  for (const e of searchEntries) {
    if (e.group === 'Type') register(e.title, e.slug, e.summary);
  }
  if (navRoot) {
    for (const group of navRoot.querySelectorAll('details.nav-group')) {
      const label = group.querySelector('summary')?.textContent ?? '';
      if (!/Types/i.test(label)) continue;
      for (const a of group.querySelectorAll('a[data-slug]')) {
        const title = a.getAttribute('title') || a.textContent.trim();
        register(title, a.getAttribute('data-slug') ?? '');
      }
    }
  }
  return { index, list };
}

/**
 * Create a self-contained in-site documentation session for one package release.
 */
export function createDocsSession({
  doc = document,
  container,
  contentOrigin,
  pkgKey,
  release,
  basePath,
  fetchText,
}) {
  const digest = release.digest;
  const version = `e${release.epoch}.r${release.ordinal}`;
  const docsOrigin = `${contentOrigin}/v1/releases/${digest}/docs`;
  const htmlCache = new Map();
  const parsedTypeCache = new Map();
  let navHtml = null;
  // The page the sidebar's relative links were written for: a shared assets/nav.html is an api/ page's tree.
  let navRel = 'api/index.html';
  let searchEntries = [];
  let typeIndex = { index: new Map(), list: [] };
  let activeRelPath = 'api/index.html';

  async function loadText(relPath) {
    if (htmlCache.has(relPath)) return htmlCache.get(relPath);
    const text = await fetchText(`${docsOrigin}/${relPath}`);
    htmlCache.set(relPath, text);
    return text;
  }

  function parseHtml(html) {
    return new DOMParser().parseFromString(html, 'text/html');
  }

  async function ensureSharedAssets(firstDoc, firstRel) {
    if (!navHtml) {
      // A deduplicated bundle leaves its api/ pages an empty #tree and keeps the whole sidebar in assets/nav.html.
      const inlineTree = firstDoc?.querySelector('#tree');
      if (inlineTree && inlineTree.querySelector('a')) {
        navHtml = inlineTree.outerHTML;
        navRel = firstRel;
      } else {
        try {
          navHtml = await loadText('assets/nav.html');
        } catch {
          navHtml = '';
        }
      }
    }
    if (searchEntries.length === 0) {
      try {
        searchEntries = parseSearchIndex(await loadText('assets/search-index.js'));
      } catch {
        searchEntries = [];
      }
      if (navHtml) navHtml = filledNav(parseHtml(navHtml), searchEntries, navRel);
    }
  }

  async function fetchTypeDecl(entry) {
    if (parsedTypeCache.has(entry.relPath)) return parsedTypeCache.get(entry.relPath);
    try {
      const raw = await loadText(entry.relPath);
      const parsedDoc = parseHtml(raw);
      const article = parsedDoc.querySelector('.article') ?? parsedDoc.body;
      const decl = parseTypeFromArticle(article, entry.relPath);
      if (decl) parsedTypeCache.set(entry.relPath, decl);
      return decl;
    } catch {
      return null;
    }
  }

  async function injectTypeDiagram(article, relPath, navigate) {
    const resolveHref = ref => {
      const hit = typeIndex.index.get(ref.fullName) ?? typeIndex.index.get(ref.shortName);
      return hit ? hit.href : null;
    };

    const currentType = parseTypeFromArticle(article, relPath);
    if (currentType) {
      parsedTypeCache.set(relPath, currentType);
      const nodes = [currentType];
      const seen = new Set([currentType.shortName]);
      const neighborRefs = [];
      const addRef = r => {
        if (seen.has(r.name)) return;
        const entry = typeIndex.index.get(r.qualified) ?? typeIndex.index.get(r.name);
        if (!entry) return;
        seen.add(r.name);
        neighborRefs.push(entry);
      };
      for (const f of currentType.fields) for (const r of f.refs) addRef(r);
      for (const v of currentType.variants) for (const f of v.fields) for (const r of f.refs) addRef(r);
      if (currentType.aliasTarget) for (const r of currentType.aliasTarget.refs) addRef(r);

      const loaded = await Promise.all(neighborRefs.slice(0, 6).map(fetchTypeDecl));
      loaded.forEach((decl, idx) => {
        const entry = neighborRefs[idx];
        nodes.push(decl ?? stubTypeNode(entry.fullName, entry.shortName, entry.relPath, entry.summary || 'Click to inspect type'));
      });

      mountTypeDiagram(doc, article, {
        types: nodes,
        focusName: currentType.shortName,
        resolveHref,
        onNavigate: navigate,
        heading: `${currentType.shortName} · typeDiagram`,
      }, false);
      return;
    }

    // On overview / module / namespace pages, render a clickable typeDiagram map of the page's Types.
    const pageTypeEntries = collectTableTypes(article)
      .map(item => typeIndex.index.get(item.shortName) ?? typeIndex.list.find(e => e.href === item.href))
      .filter(Boolean);
    const candidates = relPath === 'api/index.html' && typeIndex.list.length > 0
      ? typeIndex.list
      : pageTypeEntries;
    if (candidates.length === 0) return;

    // #240: hydrate up to 12 types, report total when truncated, and omit when there are no relations to draw.
    const slice = candidates.slice(0, 12);
    const hydrated = await Promise.all(slice.map(fetchTypeDecl));
    const nodes = slice.map((entry, idx) => hydrated[idx] ?? stubTypeNode(entry.fullName, entry.shortName, entry.relPath, entry.summary || 'Click to inspect type'));

    mountTypeDiagram(doc, article, {
      types: nodes,
      resolveHref,
      onNavigate: navigate,
      heading: `Types in ${pkgKey} · typeDiagram`,
      includeSource: hydrated.some(Boolean),
      totalTypes: candidates.length,
      requireRelations: true,
    }, true);
  }

  function buildBreadcrumb(navigate) {
    const aRef = htmlEl(doc, 'a', { href: `${basePath}/api/index.html`, textContent: 'API Reference' });
    bindNavigate(aRef, `${basePath}/api/index.html`, navigate);
    return htmlEl(doc, 'nav', { className: 'prose-doc-trail', 'aria-label': 'Breadcrumb' }, [
      htmlEl(doc, 'a', { href: '/', textContent: 'Packages' }),
      doc.createTextNode(' / '),
      htmlEl(doc, 'a', { href: `/packages/${pkgKey}/`, textContent: pkgKey }),
      doc.createTextNode(' / '),
      aRef,
      htmlEl(doc, 'code', { textContent: version }),
      htmlEl(doc, 'a', { className: 'prose-doc-versions', href: `/packages/${pkgKey}/versions/`, textContent: 'All versions' }),
    ]);
  }

  async function renderPage(relPath, hash = '', push = false) {
    activeRelPath = relPath;
    if (push && typeof history !== 'undefined') {
      history.pushState({ docsRel: relPath }, '', `${basePath}/${relPath}${hash}`);
    }

    const rawHtml = await loadText(relPath);
    const parsedDoc = parseHtml(rawHtml);
    await ensureSharedAssets(parsedDoc, relPath);

    const navigate = targetHref => {
      const url = new URL(targetHref, location.origin);
      const next = parseDocsRoute(url.pathname);
      if (next && next.key === pkgKey && next.basePath === basePath) {
        void renderPage(next.relPath, url.hash, true);
      } else {
        location.assign(targetHref);
      }
    };

    const sourceArticle = parsedDoc.querySelector('.article') ?? parsedDoc.body;
    const article = doc.createElement('article');
    article.id = 'content';
    article.className = 'article prose-doc-article';
    for (const child of sourceArticle.childNodes) {
      const clean = sanitizeNode(doc, child, { currentRelPath: relPath, basePath, onNavigate: navigate });
      if (clean) article.append(clean);
    }

    const h1 = article.querySelector('h1');
    if (h1 && h1.textContent.trim() === 'Osprey documentation') {
      h1.textContent = `${pkgKey} documentation`;
    }

    for (const codeEl of article.querySelectorAll('pre code')) highlightCodeElement(doc, codeEl);
    addCopyButtons(doc, article);

    // Build sidebar nav cleanly from cached navHtml.
    const aside = doc.createElement('aside');
    aside.className = 'prose-doc-menu';
    aside.setAttribute('aria-label', `${pkgKey} API navigation`);

    const navFragment = doc.createElement('div');
    if (navHtml) {
      const navDoc = parseHtml(navHtml);
      const treeSource = navDoc.querySelector('#tree') ?? navDoc.body;
      const cleanTree = sanitizeNode(doc, treeSource, { currentRelPath: navRel, basePath, onNavigate: navigate });
      if (cleanTree) navFragment.append(cleanTree);
    }
    typeIndex = buildTypeIndex(searchEntries, navFragment, basePath);

    // Mark active link in sidebar.
    const activeSlug = relPath.replace(/\.html$/u, '');
    for (const a of navFragment.querySelectorAll('a')) {
      const slug = a.getAttribute('data-slug') ?? '';
      if (slug === activeSlug || a.getAttribute('href') === `${basePath}/${relPath}`) {
        a.setAttribute('aria-current', 'page');
        a.closest('details')?.setAttribute('open', '');
      } else {
        a.removeAttribute('aria-current');
      }
    }

    if (searchEntries.length > 0) {
      const { wrap } = buildSearchUi(doc, searchEntries, basePath, navigate);
      aside.append(wrap);
    }
    if (navFragment.childNodes.length > 0) aside.append(navFragment);

    await injectTypeDiagram(article, relPath, navigate);

    const toc = buildToc(doc, article);
    if (toc) aside.append(toc);

    const wrapper = doc.createElement('div');
    wrapper.className = 'prose-docs';
    wrapper.append(buildBreadcrumb(navigate));

    const grid = doc.createElement('div');
    grid.className = 'prose-doc-grid';
    grid.append(aside, article);
    wrapper.append(grid);

    container.replaceChildren(wrapper);

    const pageTitle = h1?.textContent?.trim() || 'API Reference';
    doc.title = `${pageTitle} · ${pkgKey} · Osprey Packages`;

    if (hash) {
      doc.getElementById(hash.slice(1))?.scrollIntoView();
    } else if (push && typeof scrollTo === 'function') {
      scrollTo(0, 0);
    }
  }

  return {
    renderPage,
    getTypeIndex: () => typeIndex,
    getSearchEntries: () => searchEntries,
    getActiveRelPath: () => activeRelPath,
  };
}

/**
 * Build a compact package overview & clickable typeDiagram preview for the package detail page
 * (used both to preview types on `/packages/@scope/name/` and to provide overview documentation
 * when an older release bundle shipped without a README.md).
 */
export async function loadPackageDocsPreview({
  doc = document,
  contentOrigin,
  pkgKey,
  digest,
  docsBasePath,
  fetchText,
}) {
  const docsOrigin = `${contentOrigin}/v1/releases/${digest}/docs`;
  const rawSearch = await fetchText(`${docsOrigin}/assets/search-index.js`);
  const entries = parseSearchIndex(rawSearch);
  if (entries.length === 0) return null;

  const modules = entries.filter(e => e.group === 'Module' && e.summary);
  const types = entries.filter(e => e.group === 'Type');
  const resolveHref = ref => {
    const hit = types.find(t => t.title === ref.fullName || shortTypeName(t.title) === ref.shortName);
    if (!hit) return null;
    const rel = hit.slug.endsWith('.html') ? hit.slug : `${hit.slug}.html`;
    return isSafeRelPath(rel) ? `${docsBasePath}/${rel}` : null;
  };

  let diagram = null;
  if (types.length > 0) {
    const slice = types.slice(0, 8);
    const hydrated = await Promise.all(slice.map(async entry => {
      const rel = entry.slug.endsWith('.html') ? entry.slug : `${entry.slug}.html`;
      if (!isSafeRelPath(rel)) return null;
      try {
        const html = await fetchText(`${docsOrigin}/${rel}`);
        const parsedDoc = new DOMParser().parseFromString(html, 'text/html');
        return parseTypeFromArticle(parsedDoc.querySelector('.article') ?? parsedDoc.body, rel);
      } catch {
        return null;
      }
    }));
    const nodes = slice.map((entry, idx) => hydrated[idx] ?? stubTypeNode(entry.title, shortTypeName(entry.title), entry.slug, entry.summary || 'Click to inspect type'));
    diagram = renderTypeDiagram(doc, {
      types: nodes,
      resolveHref,
      heading: `${pkgKey} types · typeDiagram`,
      includeSource: hydrated.some(Boolean),
      totalTypes: types.length,
      requireRelations: true,
    });
  }

  return { modules, types, diagram, entries };
}

export { extractTypeRefs };
