// Comprehensive tests for clickable typeDiagram SVG generation, XSS-proof in-site API docs
// sanitizer/router/highlighter, and Osprey Packages design system integration.
import assert from 'node:assert/strict';
import {
  extractTypeRefs,
  formatTypeDiagramDsl,
  mountTypeDiagram,
  parseTypeFromArticle,
  renderTypeDiagram,
  shortTypeName,
  stubTypeNode,
} from '../../src/manager/web/assets/type-diagram.mjs';
import {
  highlightCodeElement,
  isSafeRelPath,
  parseDocsRoute,
  parseSearchIndex,
  resolveRelativeDocPath,
  sanitizeNode,
} from '../../src/manager/web/assets/registry-docs.mjs';

// Minimal pure-JS DOM implementation so we test real pure-DOM node trees in Node without extra deps.
class MiniNode {
  constructor(nodeType, tagName = '', nodeValue = '') {
    this.nodeType = nodeType;
    this.tagName = tagName;
    this.nodeValue = nodeValue;
    this.attrs = new Map();
    this.childNodes = [];
    this.listeners = new Map();
  }
  get children() { return this.childNodes.filter(c => c.nodeType === 1); }
  get className() { return this.attrs.get('class') ?? ''; }
  set className(v) { this.attrs.set('class', String(v)); }
  get id() { return this.attrs.get('id') ?? ''; }
  set id(v) { this.attrs.set('id', String(v)); }
  get textContent() {
    if (this.nodeType === 3) return this.nodeValue;
    return this.childNodes.map(c => c.textContent).join('');
  }
  set textContent(v) {
    this.childNodes = v === '' ? [] : [new MiniNode(3, '', String(v))];
  }
  setAttribute(k, v) { this.attrs.set(k, String(v)); }
  getAttribute(k) { return this.attrs.has(k) ? this.attrs.get(k) : null; }
  hasAttribute(k) { return this.attrs.has(k); }
  append(...items) {
    for (const item of items) {
      if (item === null || item === undefined) continue;
      if (typeof item === 'string') {
        this.childNodes.push(new MiniNode(3, '', item));
      } else if (item.nodeType === 11) {
        this.childNodes.push(...item.childNodes);
        item.childNodes = [];
      } else {
        this.childNodes.push(item);
      }
    }
  }
  replaceChildren(...items) { this.childNodes = []; this.append(...items); }
  addEventListener(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type).push(fn);
  }
  click() {
    let prevented = false;
    const ev = { button: 0, preventDefault() { prevented = true; } };
    for (const fn of this.listeners.get('click') ?? []) fn(ev);
    return prevented;
  }
  findAll(pred, out = []) {
    for (const c of this.childNodes) {
      if (c.nodeType === 1) {
        if (pred(c)) out.push(c);
        c.findAll(pred, out);
      }
    }
    return out;
  }
  querySelector(sel) { return this.querySelectorAll(sel)[0] ?? null; }
  querySelectorAll(sel) {
    const parts = sel.split(',').map(s => s.trim());
    return this.findAll(el => parts.some(p => matchesSimple(el, p)));
  }
}

function matchesSimple(el, sel) {
  const tokens = sel.replace(/^:scope\s*>\s*/u, '').split(/\s+/u);
  const last = tokens[tokens.length - 1];
  if (last.startsWith('.')) return el.className.split(/\s+/u).includes(last.slice(1));
  if (last.includes('.')) {
    const [tag, cls] = last.split('.');
    return el.tagName.toLowerCase() === tag.toLowerCase() && el.className.split(/\s+/u).includes(cls);
  }
  return el.tagName.toLowerCase() === last.toLowerCase();
}

const miniDoc = {
  createElement: tag => new MiniNode(1, tag.toUpperCase()),
  createElementNS: (_ns, tag) => new MiniNode(1, tag),
  createTextNode: text => new MiniNode(3, '', text),
  createDocumentFragment: () => new MiniNode(11, '#fragment'),
};

function el(tag, attrs = {}, children = []) {
  const node = miniDoc.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  for (const c of children) node.append(c);
  return node;
}

// 1. shortTypeName and extractTypeRefs
assert.equal(shortTypeName('osc::OscPacket'), 'OscPacket');
assert.equal(shortTypeName('Manifest'), 'Manifest');
assert.deepEqual(extractTypeRefs('int'), []);
assert.deepEqual(extractTypeRefs('string'), []);
assert.deepEqual(extractTypeRefs('List<int>'), []);
assert.deepEqual(extractTypeRefs('OscMessage'), [{ name: 'OscMessage', qualified: 'OscMessage', card: '1' }]);
assert.deepEqual(extractTypeRefs('List<OscArgument>'), [{ name: 'OscArgument', qualified: 'OscArgument', card: '*' }]);
assert.deepEqual(extractTypeRefs('Option<registry::Manifest>'), [{ name: 'Manifest', qualified: 'registry::Manifest', card: '?' }]);
assert.deepEqual(extractTypeRefs('Result<osc::OscPacket, ParseError>'), [
  { name: 'OscPacket', qualified: 'osc::OscPacket', card: '?' },
  { name: 'ParseError', qualified: 'ParseError', card: '!' },
]);
assert.deepEqual(extractTypeRefs('Map<string, List<Node>>'), [{ name: 'Node', qualified: 'Node', card: '*' }]);

const typeArticle = (id, name, body, lang = 'language-osprey-ml') => el('article', {}, [
  el('p', { class: 'crumb' }, [el('span', { class: 'kind' }, ['Type'])]),
  el('h1', { id }, [name]),
  el('details', { class: 'signature-panel', open: '' }, [el('summary', {}, ['Signature']), el('pre', {}, [el('code', { class: lang }, [`type ${name}`])])]),
  ...body,
]);

// 2. parseTypeFromArticle — union (OscPacket with self-recursion) and struct (OscMessage)
const oscPacketArticle = typeArticle('osc-oscpacket', 'osc::OscPacket', [
  el('h3', { id: 'oscsingle' }, ['OscSingle']),
  el('ul', {}, [el('li', {}, [el('code', {}, ['message: OscMessage'])])]),
  el('h3', { id: 'oscbundle' }, ['OscBundle']),
  el('ul', {}, [
    el('li', {}, [el('code', {}, ['seconds: int'])]),
    el('li', {}, [el('code', {}, ['fraction: int'])]),
    el('li', {}, [el('code', {}, ['elements: List<OscPacket>'])]),
  ]),
]);

const oscMessageArticle = typeArticle('osc-oscmessage', 'osc::OscMessage', [
  el('h3', { id: 'oscmessage' }, ['OscMessage']),
  el('ul', {}, [
    el('li', {}, [el('code', {}, ['address: string'])]),
    el('li', {}, [el('code', {}, ['arguments: List<OscArgument>'])]),
  ]),
]);

const fnArticle = el('article', {}, [
  el('p', { class: 'crumb' }, [el('span', { class: 'kind' }, ['Function'])]),
  el('h1', {}, ['osc::Osc::decode']),
  el('details', { class: 'signature-panel' }, [el('pre', {}, [el('code', {}, ['osc::Osc::decode : List<int> -> Result<OscPacket, string>'])])]),
]);

const parsedPacket = parseTypeFromArticle(oscPacketArticle, 'api/osc-oscpacket.html');
assert.equal(parsedPacket.kind, 'union');
assert.equal(parsedPacket.shortName, 'OscPacket');
assert.equal(parsedPacket.variants.length, 2);
assert.equal(parsedPacket.variants[0].fields[0].refs[0].name, 'OscMessage');
assert.equal(parsedPacket.variants[1].fields[2].refs[0].card, '*');

const parsedMessage = parseTypeFromArticle(oscMessageArticle, 'api/osc-oscmessage.html');
assert.equal(parsedMessage.kind, 'struct');
assert.equal(parsedMessage.fields.length, 2);
assert.equal(parseTypeFromArticle(fnArticle), null, 'function pages never parse as types');

// 3. formatTypeDiagramDsl
const dsl = formatTypeDiagramDsl([parsedPacket, parsedMessage]);
assert.ok(dsl.startsWith('typeDiagram\n'));
assert.ok(dsl.includes('union OscPacket {'));
assert.ok(dsl.includes('OscSingle {\n    message: OscMessage\n  }'));
assert.ok(dsl.includes('type OscMessage {'));

// 4. renderTypeDiagram — clickable SVG nodes, field links, self-loop & cross-card edges, zero inline styles
const clicked = [];
const hrefs = {
  OscPacket: '/packages/@osprey/osc/docs/api/osc-oscpacket.html',
  OscMessage: '/packages/@osprey/osc/docs/api/osc-oscmessage.html',
  OscArgument: '/packages/@osprey/osc/docs/api/osc-oscargument.html',
};
const figure = renderTypeDiagram(miniDoc, {
  types: [parsedPacket, parsedMessage],
  focusName: 'OscPacket',
  resolveHref: ref => hrefs[ref.shortName] ?? null,
  onNavigate: href => clicked.push(href),
  heading: 'OscPacket · typeDiagram',
});
assert.ok(figure);
const svg = figure.querySelector('svg');
assert.ok(svg, 'figure contains an SVG');
assert.equal(svg.getAttribute('role'), 'img');
assert.ok(Number(svg.getAttribute('width')) >= 320);
assert.ok(Number(svg.getAttribute('height')) >= 140);
assert.equal(figure.findAll(n => n.hasAttribute('style')).length, 0, 'strict CSP: zero inline style attributes');

const links = svg.findAll(n => n.tagName === 'a');
assert.ok(links.length >= 4, `expected clickable type cards and field refs, got ${links.length}`);
const msgLink = links.find(a => a.getAttribute('href') === hrefs.OscMessage);
assert.ok(msgLink, 'OscMessage is clickable inside the SVG');
assert.equal(msgLink.click(), true, 'SPA click handler intercepts navigation');
assert.deepEqual(clicked, [hrefs.OscMessage]);

const edges = svg.findAll(n => n.tagName === 'path' && n.className === 'prose-td-edge');
assert.equal(edges.length, 2, 'renders both OscPacket->OscMessage edge and OscPacket self-loop edge');

// 5. Route parsing & relative link resolution
assert.deepEqual(parseDocsRoute('/packages/@osprey/osc/docs/'), {
  key: '@osprey/osc', version: '', relPath: 'api/index.html', basePath: '/packages/@osprey/osc/docs',
});
assert.deepEqual(parseDocsRoute('/packages/@osprey/osc/docs/api/osc-oscpacket.html'), {
  key: '@osprey/osc', version: '', relPath: 'api/osc-oscpacket.html', basePath: '/packages/@osprey/osc/docs',
});
assert.deepEqual(parseDocsRoute('/packages/@osprey/osc/versions/e1.r2/docs/api/osc-osc.html'), {
  key: '@osprey/osc', version: 'e1.r2', relPath: 'api/osc-osc.html', basePath: '/packages/@osprey/osc/versions/e1.r2/docs',
});
assert.equal(parseDocsRoute('/packages/@osprey/osc/docs/../../etc/passwd'), null);
assert.equal(isSafeRelPath('../secret.html'), false);
assert.equal(isSafeRelPath('api/osc-osc.html'), true);

assert.deepEqual(resolveRelativeDocPath('../api/osc-oscpacket.html#oscbundle', 'api/osc-osc.html'), {
  relPath: 'api/osc-oscpacket.html', hash: '#oscbundle',
});
assert.deepEqual(resolveRelativeDocPath('osc-osc-decode.html', 'api/osc-osc.html'), {
  relPath: 'api/osc-osc-decode.html', hash: '',
});
assert.equal(resolveRelativeDocPath('../../../../escape.html', 'api/osc-osc.html'), null);
assert.equal(resolveRelativeDocPath('javascript:alert(1)', 'api/osc-osc.html'), null);

// 6. Search index parsing without eval
const parsedSearch = parseSearchIndex('window.OSPREY_SEARCH=[{"slug":"api/osc-oscpacket","title":"osc::OscPacket","group":"Type","summary":"An OSC packet"}];');
assert.equal(parsedSearch.length, 1);
assert.equal(parsedSearch[0].title, 'osc::OscPacket');
assert.deepEqual(parseSearchIndex('alert(1); window.OSPREY_SEARCH=[]'), [], 'rejects non-JSON JS payloads');

// 7. Pure-DOM sanitizer neutralizes XSS, inline styles, event handlers, iframes, and unsafe links
const hostile = el('div', { class: 'article evil-class', style: 'position:fixed', onclick: 'alert(1)' }, [
  el('script', {}, ['window.__xss = 1']),
  el('iframe', { src: 'https://evil.example' }, []),
  el('img', { src: 'x', onerror: 'alert(1)' }, []),
  el('h1', { id: 'osc-osc' }, ['osc::Osc']),
  el('p', {}, [
    el('a', { href: '../api/osc-oscpacket.html', onclick: 'evil()' }, ['OscPacket']),
    ' ',
    el('a', { href: 'javascript:alert(1)' }, ['bad link']),
    ' ',
    el('a', { href: 'https://www.ospreylang.dev/' }, ['Osprey']),
  ]),
]);
const navigated = [];
const clean = sanitizeNode(miniDoc, hostile, {
  currentRelPath: 'api/osc-osc.html',
  basePath: '/packages/@osprey/osc/docs',
  onNavigate: href => navigated.push(href),
});
assert.equal(clean.findAll(n => ['SCRIPT', 'IFRAME', 'IMG'].includes(n.tagName)).length, 0);
assert.equal(clean.findAll(n => n.hasAttribute('style') || n.hasAttribute('onclick') || n.hasAttribute('onerror')).length, 0);
const cleanLinks = clean.findAll(n => n.tagName === 'A');
assert.equal(cleanLinks.length, 2, 'unsafe javascript: link downgraded to plain span');
assert.equal(cleanLinks[0].getAttribute('href'), '/packages/@osprey/osc/docs/api/osc-oscpacket.html');
assert.equal(cleanLinks[0].click(), true);
assert.deepEqual(navigated, ['/packages/@osprey/osc/docs/api/osc-oscpacket.html']);
assert.equal(cleanLinks[1].getAttribute('href'), 'https://www.ospreylang.dev/');
assert.equal(cleanLinks[1].getAttribute('rel'), 'noopener noreferrer');
assert.ok(clean.textContent.includes('bad link'), 'downgraded link keeps readable text');

// 8. Pure-DOM Osprey syntax highlighter (including v0.41 try / finally / use)
const codeEl = el('code', { class: 'language-osprey' }, ['fn f(x) = try { use y <- andThen(x); y + 1 } finally { 0 }']);
highlightCodeElement(miniDoc, codeEl);
const tokenKinds = codeEl.findAll(n => n.tagName === 'SPAN').map(s => [s.className, s.textContent]);
assert.ok(tokenKinds.some(([c, t]) => c === 'token keyword' && t === 'try'));
assert.ok(tokenKinds.some(([c, t]) => c === 'token keyword' && t === 'use'));
assert.ok(tokenKinds.some(([c, t]) => c === 'token keyword' && t === 'finally'));
assert.ok(tokenKinds.some(([c, t]) => c === 'token operator' && t === '<-'));

// 9. #240: long names never overflow box, every element clickable & keyboard-focusable, unrelated overview omitted, partial counts shown, placed after tables
const longVariant = 'AutoCompleteFilterModeStartsWithCaseSensitive';
const longUnionArticle = typeArticle('filter-mode', 'ui::AutoCompleteFilterMode', [
  el('h3', { id: 'starts-with-case-sensitive' }, [longVariant]),
  el('h3', { id: 'contains' }, ['AutoCompleteFilterModeContains']),
], '');
const parsedLong = parseTypeFromArticle(longUnionArticle, 'api/filter-mode.html');
const longClicked = [];
const longFig = renderTypeDiagram(miniDoc, {
  types: [parsedLong],
  focusName: 'AutoCompleteFilterMode',
  resolveHref: () => '/packages/@osprey/ferroui/docs/api/filter-mode.html',
  onNavigate: href => longClicked.push(href),
  heading: 'AutoCompleteFilterMode · typeDiagram',
  totalTypes: 158,
});
assert.ok(longFig, 'focused type renders even without edges');
assert.ok(longFig.querySelector('figcaption').textContent.includes('1 of 158'), 'partial count names shown of total (#240)');
const longBox = longFig.querySelector('rect.prose-td-box');
assert.ok(Number(longBox.getAttribute('width')) >= longVariant.length * 8.2 + 24, `card width ${longBox.getAttribute('width')} fits ${longVariant} (#240)`);
const longLinks = longFig.querySelector('svg').findAll(n => n.tagName === 'a');
assert.ok(longLinks.every(a => a.getAttribute('tabindex') === '0'), 'every SVG diagram link is keyboard-focusable (#240)');
const variantLink = longLinks.find(a => a.getAttribute('href') === '/packages/@osprey/ferroui/docs/api/filter-mode.html#starts-with-case-sensitive');
assert.ok(variantLink, 'variant row links to its anchor (#240)');
variantLink.click();
const cardBodyLink = longLinks.find(a => a.className.includes('prose-td-card-link'));
assert.ok(cardBodyLink, 'whole card body is clickable (#240)');
cardBodyLink.click();
assert.deepEqual(longClicked, [
  '/packages/@osprey/ferroui/docs/api/filter-mode.html#starts-with-case-sensitive',
  '/packages/@osprey/ferroui/docs/api/filter-mode.html',
]);
const fieldAnchorLink = links.find(a => a.getAttribute('href') === `${hrefs.OscPacket}#oscbundle`);
assert.ok(fieldAnchorLink, 'union variant/field row links to its anchor on the type page (#240)');
assert.equal(renderTypeDiagram(miniDoc, {
  types: [parsedLong, stubTypeNode('ui::Unrelated', 'Unrelated')],
  resolveHref: () => '/packages/@osprey/ferroui/docs/api/x.html',
  heading: 'Types',
  requireRelations: true,
}), null, 'overview diagram omitted when types have no relations (#240)');
const overviewArticle = el('article', {}, [el('h1', {}, ['API Reference']), el('table', {}, []), el('p', {}, ['Summary'])]);
const mounted = mountTypeDiagram(miniDoc, overviewArticle, {
  types: [parsedPacket, parsedMessage],
  resolveHref: ref => hrefs[ref.shortName] ?? null,
  heading: 'Types in @osprey/osc',
  totalTypes: 158,
  requireRelations: true,
}, true);
assert.ok(mounted, 'overview diagram with relations mounts (#240)');
assert.equal(overviewArticle.children.at(-1), mounted, 'overview diagram mounts after content/tables, never above them (#240)');
assert.ok(mounted.querySelector('figcaption').textContent.includes('2 of 158'), 'overview caption shows partial count (#240)');

console.log('docs sanitizer, router, highlighter and clickable typeDiagram SVG checks passed');
