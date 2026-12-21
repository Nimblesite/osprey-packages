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
  'language-osprey', 'language-osprey-ml', 'language-osprey-python', 'language-osprey-ts', 'language-osprey-dart',
  'language-python', 'language-typescript', 'language-dart', 'language-typediagram',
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
  let rawRel = (m[3] ?? '').replace(/^\/+|\/+$/gu, '');
  if (!rawRel || rawRel === 'index.html' || rawRel === 'api') rawRel = 'api/index.html';
  else if (!rawRel.endsWith('.html')) rawRel = `${rawRel}.html`;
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

const asStr = v => (typeof v === 'string' ? v : '');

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
        group: asStr(entry.group),
        summary: asStr(entry.summary),
        body: asStr(entry.body),
      }));
  } catch {
    return [];
  }
}

const KIND_LABELS = {
  Function: 'Functions',
  Extern: 'External functions',
  Type: 'Types',
  Module: 'Modules',
  Effect: 'Effects',
};
const KIND_SHORT = { Function: 'fn', Extern: 'extern', Type: 'type', Module: 'mod', Effect: 'effect' };
const BROWSE_PAGE_SIZE = 50;
const SEARCH_INITIAL_SIZE = 20;
const SEARCH_EXPAND_LIMIT = 200;
const SEARCH_PAGE_SIZE = 100;
const AUTO_OPEN_LIMIT = 40;

/**
 * Parse a search-index entry into a normalized sidebar symbol (#241).
 * Drops overview entries and unsafe relative slugs.
 */
export function parseSymbolEntry(entry, basePath) {
  if (!entry || typeof entry.slug !== 'string' || typeof entry.title !== 'string') return null;
  const slug = entry.slug.replace(/^\/+/u, '').replace(/\.html$/u, '');
  const relPath = `${slug}.html`;
  if (!isSafeRelPath(relPath) || entry.group === 'Overview' || slug === 'api/index') return null;
  const rawKind = String(entry.group ?? '').trim();
  const kind = /^external/iu.test(rawKind) ? 'Extern' : (rawKind || 'Symbol');
  const title = entry.title.trim();
  if (!title) return null;
  const sep = kind === 'Module' ? -1 : title.lastIndexOf('::');
  const moduleName = kind === 'Module' ? title : (sep >= 0 ? title.slice(0, sep) : '');
  const shortName = sep >= 0 ? title.slice(sep + 2) : title;
  const first = shortName.charAt(0).toUpperCase();
  const summary = asStr(entry.summary);
  const body = asStr(entry.body);
  return {
    slug,
    relPath,
    href: `${basePath}/${relPath}`,
    title,
    shortName,
    moduleName,
    kind,
    summary,
    body,
    shortLower: shortName.toLowerCase(),
    moduleLower: moduleName.toLowerCase(),
    titleLower: title.toLowerCase(),
    summaryLower: summary.toLowerCase(),
    bodyLower: body.toLowerCase(),
    letter: /^[A-Z]$/u.test(first) ? first : '#',
  };
}

function extractNavSymbols(navDoc, basePath) {
  if (!navDoc) return [];
  const out = [];
  for (const a of navDoc.querySelectorAll('a[data-slug]')) {
    const groupEl = a.closest('details.nav-group');
    const rawGroup = groupEl?.getAttribute('data-group') || groupEl?.querySelector('summary')?.textContent || '';
    const group = /^types/iu.test(rawGroup) ? 'Type'
      : /^external/iu.test(rawGroup) ? 'Extern'
        : /^functions/iu.test(rawGroup) ? 'Function'
          : /^modules/iu.test(rawGroup) ? 'Module' : rawGroup.trim();
    const sym = parseSymbolEntry({
      slug: a.getAttribute('data-slug') ?? '',
      title: a.getAttribute('title') || a.textContent.trim(),
      group,
    }, basePath);
    if (sym) out.push(sym);
  }
  return out;
}

function scoreToken(sym, token) {
  if (sym.shortLower === token) return 1;
  if (sym.titleLower === token) return 2;
  if (sym.shortLower.startsWith(token)) return 3;
  if (sym.titleLower.startsWith(token)) return 4;
  if (sym.shortLower.includes(token)) return 5;
  if (sym.moduleLower === token || sym.moduleLower.startsWith(token)) return 6;
  if (sym.titleLower.includes(token)) return 7;
  if (sym.summaryLower.includes(token)) return 8;
  if (sym.bodyLower.includes(token)) return 9;
  return 0;
}

/**
 * Filter symbols by kind/module and rank query matches with exact and prefix short names first (#241).
 */
export function rankSymbolMatches(symbols, query, filters = {}) {
  const kind = filters.kind || '';
  const mod = filters.moduleName || '';
  const filtered = symbols.filter(s => (!kind || s.kind === kind) && (!mod || (s.moduleName || 'Top-level') === mod));
  const q = String(query ?? '').trim().toLowerCase();
  if (!q) return filtered;
  const tokens = q.split(/\s+/u).filter(Boolean);
  const scored = [];
  for (const sym of filtered) {
    let score = 0;
    for (const token of tokens) {
      const part = scoreToken(sym, token);
      if (!part) { score = 0; break; }
      score += part;
    }
    if (score > 0) scored.push({ sym, score });
  }
  scored.sort((a, b) => a.score - b.score
    || a.sym.shortLower.length - b.sym.shortLower.length
    || a.sym.shortLower.localeCompare(b.sym.shortLower)
    || a.sym.moduleLower.localeCompare(b.sym.moduleLower));
  return scored.map(x => x.sym);
}

const compareByName = (a, b) => a.shortLower.localeCompare(b.shortLower)
  || a.moduleLower.localeCompare(b.moduleLower)
  || a.kind.localeCompare(b.kind)
  || a.titleLower.localeCompare(b.titleLower);

/**
 * Group symbols by module name, sorted alphabetically within each module (#241).
 */
export function groupSymbolsByModule(symbols) {
  const map = new Map();
  for (const sym of symbols) {
    const key = sym.moduleName || 'Top-level';
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(sym);
  }
  const names = [...map.keys()].sort((a, b) => {
    if (a === 'Top-level') return 1;
    if (b === 'Top-level') return -1;
    return a.localeCompare(b);
  });
  return names.map(name => ({ name, items: map.get(name).slice().sort(compareByName) }));
}

/**
 * Pure-DOM syntax highlighter for Osprey/typeDiagram code blocks. Never uses innerHTML.
 */
export function highlightCodeElement(doc, codeEl) {
  const cls = codeEl.className || '';
  if (!/language-(?:osprey|python|typescript|dart|typediagram)/u.test(cls)) return;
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

function buildSymbolItem(doc, sym, { activeSlug, onNavigate, showModule, showKind }) {
  const nameSpan = htmlEl(doc, 'span', { className: 'prose-doc-sym-name', textContent: sym.shortName });
  const linkKids = [nameSpan];
  const metaText = showModule && sym.moduleName
    ? sym.moduleName
    : (showKind ? (KIND_SHORT[sym.kind] ?? sym.kind) : '');
  if (metaText) linkKids.push(htmlEl(doc, 'span', { className: 'prose-doc-sym-meta', textContent: metaText }));
  const a = htmlEl(doc, 'a', {
    className: 'prose-doc-symbol-link',
    href: sym.href,
    title: sym.title,
    'data-slug': sym.slug,
  }, linkKids);
  if (sym.slug === activeSlug) a.setAttribute('aria-current', 'page');
  bindNavigate(a, sym.href, onNavigate);
  return htmlEl(doc, 'li', { className: 'prose-doc-sym-item' }, [a]);
}

function mountWindowedList(doc, host, items, { activeSlug, onNavigate, pageSize, showModule, showKind, showLetters }) {
  const activeIdx = activeSlug ? items.findIndex(s => s.slug === activeSlug) : -1;
  let offset = activeIdx >= 0 ? Math.floor(activeIdx / pageSize) * pageSize : 0;

  const letterOffsets = showLetters && items.length > pageSize ? new Map() : null;
  if (letterOffsets) {
    items.forEach((sym, i) => { if (!letterOffsets.has(sym.letter)) letterOffsets.set(sym.letter, i); });
  }

  function draw() {
    const end = Math.min(offset + pageSize, items.length);
    const slice = items.slice(offset, end);
    const kids = [];
    if (letterOffsets && letterOffsets.size > 1) {
      const currentLetter = slice[0]?.letter ?? '';
      const bar = htmlEl(doc, 'div', { className: 'prose-doc-letters', role: 'group', 'aria-label': 'Jump to letter' });
      for (const [letter, idx] of letterOffsets) {
        const btn = htmlEl(doc, 'button', { type: 'button', className: 'prose-doc-letter', textContent: letter });
        if (letter === currentLetter) btn.setAttribute('aria-pressed', 'true');
        btn.addEventListener('click', () => { offset = idx; draw(); });
        bar.append(btn);
      }
      kids.push(bar);
    }
    const ul = htmlEl(doc, 'ul', { className: 'nav prose-doc-list' },
      slice.map(sym => buildSymbolItem(doc, sym, { activeSlug, onNavigate, showModule, showKind })));
    kids.push(ul);
    if (items.length > pageSize) {
      const prev = htmlEl(doc, 'button', { type: 'button', className: 'prose-doc-page-btn', textContent: 'Previous' });
      const next = htmlEl(doc, 'button', { type: 'button', className: 'prose-doc-page-btn', textContent: 'Next' });
      if (offset <= 0) prev.setAttribute('disabled', '');
      if (end >= items.length) next.setAttribute('disabled', '');
      prev.addEventListener('click', () => { offset = Math.max(0, offset - pageSize); draw(); });
      next.addEventListener('click', () => { if (offset + pageSize < items.length) { offset += pageSize; draw(); } });
      kids.push(htmlEl(doc, 'div', { className: 'prose-doc-pager' }, [
        htmlEl(doc, 'span', { className: 'prose-doc-page-range', textContent: `${offset + 1}–${end} of ${items.length.toLocaleString()}` }),
        htmlEl(doc, 'span', { className: 'prose-doc-page-btns' }, [prev, next]),
      ]));
    }
    host.replaceChildren(...kids);
  }

  draw();
}

function buildSelectControl(doc, id, labelText, options, value, onChange) {
  const label = htmlEl(doc, 'label', { className: 'prose-sr-only', for: id, textContent: labelText });
  const select = htmlEl(doc, 'select', { id, 'aria-label': labelText });
  for (const [optVal, optLabel] of options) {
    const opt = htmlEl(doc, 'option', { value: optVal, textContent: optLabel });
    if (optVal === value) opt.setAttribute('selected', '');
    select.append(opt);
  }
  select.value = value;
  select.addEventListener('change', () => onChange(select.value));
  return htmlEl(doc, 'div', { className: 'prose-doc-control' }, [label, select]);
}

/**
 * Build the scalable, lazy API docs sidebar with live filter, kind/module filters, sort & ranked search (#241).
 */
export function buildDocsSidebar(doc, { symbols, basePath, activeRelPath, onNavigate, state, pkgKey = '' }) {
  const activeSlug = activeRelPath.replace(/\.html$/u, '');
  const aside = htmlEl(doc, 'aside', {
    className: 'prose-doc-menu',
    'aria-label': pkgKey ? `${pkgKey} API navigation` : 'API navigation',
  });

  const overviewHref = `${basePath}/api/index.html`;
  const overviewLink = htmlEl(doc, 'a', { className: 'overview-link', href: overviewHref, textContent: 'Overview' });
  if (activeSlug === 'api/index') overviewLink.setAttribute('aria-current', 'page');
  bindNavigate(overviewLink, overviewHref, onNavigate);

  const searchLabel = htmlEl(doc, 'label', { className: 'prose-sr-only', for: 'prose-doc-q', textContent: 'Filter symbols by name or module' });
  const input = htmlEl(doc, 'input', {
    id: 'prose-doc-q',
    type: 'search',
    placeholder: 'Filter symbols…',
    autocomplete: 'off',
    'aria-keyshortcuts': '/',
  });
  input.value = state.query || '';

  const kindCounts = new Map();
  const modCounts = new Map();
  for (const s of symbols) {
    kindCounts.set(s.kind, (kindCounts.get(s.kind) ?? 0) + 1);
    const modKey = s.moduleName || 'Top-level';
    modCounts.set(modKey, (modCounts.get(modKey) ?? 0) + 1);
  }
  const kindOrder = ['Function', 'Extern', 'Type', 'Module', 'Effect', ...[...kindCounts.keys()].filter(k => !KIND_LABELS[k])];
  const kindOptions = [['', `All kinds (${symbols.length.toLocaleString()})`]];
  for (const k of kindOrder) {
    if (kindCounts.has(k)) kindOptions.push([k, `${KIND_LABELS[k] ?? k} (${kindCounts.get(k).toLocaleString()})`]);
  }
  const modNames = [...modCounts.keys()].sort((a, b) => (a === 'Top-level' ? 1 : b === 'Top-level' ? -1 : a.localeCompare(b)));
  const modOptions = [['', `All modules (${modNames.length})`], ...modNames.map(m => [m, `${m} (${modCounts.get(m).toLocaleString()})`])];

  const status = htmlEl(doc, 'p', { className: 'prose-doc-status', role: 'status' });
  const results = htmlEl(doc, 'div', { className: 'prose-doc-results', role: 'region', 'aria-label': 'Search results' });
  const tree = htmlEl(doc, 'div', { id: 'tree', className: 'prose-doc-tree' });
  let showAllResults = false;

  const showEmpty = (target, text) => {
    status.textContent = 'No matching symbols.';
    target.replaceChildren(htmlEl(doc, 'p', { className: 'prose-doc-empty', textContent: text }));
  };

  function renderResults(matches) {
    if (matches.length === 0) { showEmpty(results, 'No matching symbols.'); return; }
    const truncated = !showAllResults && matches.length > SEARCH_INITIAL_SIZE;
    const summaryText = truncated
      ? `Showing ${SEARCH_INITIAL_SIZE} of ${matches.length.toLocaleString()} matches`
      : `${matches.length.toLocaleString()} ${matches.length === 1 ? 'match' : 'matches'}`;
    status.textContent = summaryText;
    const header = htmlEl(doc, 'div', { className: 'prose-doc-results-head' }, [
      htmlEl(doc, 'span', { textContent: summaryText }),
    ]);
    if (truncated) {
      const btn = htmlEl(doc, 'button', {
        type: 'button',
        className: 'prose-doc-show-all',
        textContent: `Show all (${matches.length.toLocaleString()})`,
      });
      btn.addEventListener('click', () => { showAllResults = true; renderResults(matches); });
      header.append(btn);
    }
    const listHost = htmlEl(doc, 'div', { className: 'prose-doc-results-body' });
    const shown = truncated ? matches.slice(0, SEARCH_INITIAL_SIZE) : matches;
    const pageSize = truncated ? SEARCH_INITIAL_SIZE : (matches.length <= SEARCH_EXPAND_LIMIT ? matches.length : SEARCH_PAGE_SIZE);
    mountWindowedList(doc, listHost, shown, {
      activeSlug, onNavigate, pageSize, showModule: true, showKind: !state.kind, showLetters: false,
    });
    results.replaceChildren(header, listHost);
  }

  function renderBrowse(filtered) {
    results.replaceChildren();
    if (filtered.length === 0) { showEmpty(tree, 'No symbols match these filters.'); return; }
    if (state.sort === 'name') {
      const sorted = filtered.slice().sort(compareByName);
      status.textContent = `${sorted.length.toLocaleString()} symbols sorted by name`;
      const host = htmlEl(doc, 'div', { className: 'prose-doc-flat' });
      mountWindowedList(doc, host, sorted, {
        activeSlug, onNavigate, pageSize: BROWSE_PAGE_SIZE, showModule: !state.moduleName, showKind: !state.kind, showLetters: true,
      });
      tree.replaceChildren(host);
      return;
    }
    const groups = groupSymbolsByModule(filtered);
    status.textContent = `${filtered.length.toLocaleString()} symbols in ${groups.length} ${groups.length === 1 ? 'module' : 'modules'}`;
    const autoOpen = Boolean(state.moduleName) || filtered.length <= AUTO_OPEN_LIMIT;
    const nodes = groups.map(group => {
      const hasActive = group.items.some(s => s.slug === activeSlug);
      const details = htmlEl(doc, 'details', { className: 'nav-group', 'data-module': group.name }, [
        htmlEl(doc, 'summary', {}, [
          htmlEl(doc, 'span', { className: 'prose-doc-mod-name', textContent: group.name }),
          htmlEl(doc, 'span', { className: 'nav-count', textContent: String(group.items.length) }),
        ]),
      ]);
      const body = htmlEl(doc, 'div', { className: 'prose-doc-group-body' });
      details.append(body);
      let rendered = false;
      const syncOpen = () => {
        if (details.open) {
          if (!rendered) {
            rendered = true;
            mountWindowedList(doc, body, group.items, {
              activeSlug, onNavigate, pageSize: BROWSE_PAGE_SIZE, showModule: false, showKind: !state.kind, showLetters: true,
            });
          }
        } else if (rendered) {
          rendered = false;
          body.replaceChildren();
        }
      };
      if (hasActive || autoOpen) {
        details.open = true;
        syncOpen();
      }
      details.addEventListener('toggle', syncOpen);
      return details;
    });
    tree.replaceChildren(...nodes);
  }

  function update() {
    const query = (state.query || '').trim();
    const matches = rankSymbolMatches(symbols, query, { kind: state.kind, moduleName: state.moduleName });
    if (query) {
      tree.replaceChildren();
      renderResults(matches);
    } else {
      showAllResults = false;
      renderBrowse(matches);
    }
  }

  input.addEventListener('input', () => { state.query = input.value; showAllResults = false; update(); });
  input.addEventListener('keydown', ev => {
    if (ev.key === 'Escape' && input.value) {
      ev.preventDefault?.();
      input.value = '';
      state.query = '';
      showAllResults = false;
      update();
    }
  });

  const controls = htmlEl(doc, 'div', { className: 'prose-doc-controls' });
  for (const [id, labelText, opts, field] of [
    ['prose-doc-kind', 'Filter by kind', kindOptions, 'kind'],
    ['prose-doc-module', 'Filter by module', modOptions, 'moduleName'],
  ]) {
    if (opts.length > 2) {
      controls.append(buildSelectControl(doc, id, labelText, opts, state[field] || '', v => {
        state[field] = v; showAllResults = false; update();
      }));
    }
  }
  controls.append(buildSelectControl(doc, 'prose-doc-sort', 'Sort symbols', [
    ['module', 'Group by module'],
    ['name', 'Sort by name'],
  ], state.sort || 'module', v => { state.sort = v; update(); }));

  const searchWrap = htmlEl(doc, 'div', { className: 'prose-doc-search' }, [searchLabel, input, controls, status, results]);
  aside.append(overviewLink, searchWrap, tree);
  update();
  return aside;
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
  let symbols = [];
  let typeIndex = { index: new Map(), list: [] };
  let activeRelPath = 'api/index.html';
  const sidebarState = { query: '', kind: '', moduleName: '', sort: 'module' };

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
      symbols = searchEntries.map(entry => parseSymbolEntry(entry, basePath)).filter(Boolean);
      if (symbols.length === 0 && navHtml) {
        symbols = extractNavSymbols(parseHtml(navHtml), basePath);
      }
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

    // Build scalable, lazy sidebar directly from normalized symbols (#241); never draw hidden entries.
    const parsedNav = navHtml ? parseHtml(navHtml) : null;
    typeIndex = buildTypeIndex(searchEntries, parsedNav, basePath);
    const aside = symbols.length > 0
      ? buildDocsSidebar(doc, { symbols, basePath, activeRelPath: relPath, onNavigate: navigate, state: sidebarState, pkgKey })
      : htmlEl(doc, 'aside', { className: 'prose-doc-menu', 'aria-label': `${pkgKey} API navigation` });
    if (symbols.length === 0 && parsedNav) {
      const cleanTree = sanitizeNode(doc, parsedNav.querySelector('#tree') ?? parsedNav.body, { currentRelPath: navRel, basePath, onNavigate: navigate });
      if (cleanTree) aside.append(cleanTree);
    }
    if (!doc.__proseDocSlashBound) {
      doc.__proseDocSlashBound = true;
      doc.addEventListener?.('keydown', ev => {
        if (ev.key !== '/' || ev.ctrlKey || ev.metaKey || ev.altKey) return;
        const tag = doc.activeElement?.tagName;
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
        const box = doc.getElementById?.('prose-doc-q');
        if (box) { ev.preventDefault(); box.focus(); }
      });
    }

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
