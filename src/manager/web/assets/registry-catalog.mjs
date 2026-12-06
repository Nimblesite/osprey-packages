// Browser bridge for hosted catalog and console routes. The guest chooses the route, request and
// markup; this module only fetches and writes [PACKAGE-HOSTED-ROUTES-CONSOLE].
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
const { setBusy, setStatusLoading, loadGuest, runGuest: guest } = await import(document.querySelector('script[type="module"][src^="/nav."]').src);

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
const oneLine = text => text.replace(/[\r\n]/gu, ' ');

async function reply(endpoint) {
  try {
    const response = await fetch(endpoint, {credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(10000)});
    return [String(response.status), oneLine(response.headers.get('Retry-After') ?? ''), await response.text()];
  } catch {
    return ['0', '', ''];
  }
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
  if (robots) document.head.append(Object.assign(document.createElement('meta'), {name:'robots', content:robots}));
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

// Pure-DOM markdown renderer: never touches innerHTML, disables raw HTML and remote images, and allows only safe links.
function appendInline(parent, text) {
  const token = /(!\[[^\]]*\]\([^)]+\)|`[^`\n]+`|\*\*[^*\n]+\*\*|\*[^*\n]+\*|\[[^\]\n]+\]\([^)\n]+\))/gu;
  let cursor = 0;
  for (const match of text.matchAll(token)) {
    if (match.index > cursor) parent.append(document.createTextNode(text.slice(cursor, match.index)));
    const raw = match[0];
    if (raw.startsWith('![')) {
      const alt = raw.slice(2, raw.indexOf(']'));
      if (alt) parent.append(document.createTextNode(alt));
    } else if (raw.startsWith('`')) {
      const code = document.createElement('code');
      code.textContent = raw.slice(1, -1);
      parent.append(code);
    } else if (raw.startsWith('**')) {
      const strong = document.createElement('strong');
      strong.textContent = raw.slice(2, -2);
      parent.append(strong);
    } else if (raw.startsWith('*')) {
      const em = document.createElement('em');
      em.textContent = raw.slice(1, -1);
      parent.append(em);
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

function renderReadme(section, markdown) {
  const heading = document.createElement('h2');
  heading.textContent = 'README';
  const nodes = [heading];
  const lines = markdown.replace(/\r\n?/gu, '\n').split('\n');
  const orderedItem = /^\d+\.\s+([\s\S]*)$/u;
  const unorderedItem = /^[-*]\s+([\s\S]*)$/u;
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) { i++; continue; }
    if (line.startsWith('```')) {
      const codeLines = [];
      i++;
      while (i < lines.length && !lines[i].startsWith('```')) { codeLines.push(lines[i]); i++; }
      if (i < lines.length) i++;
      const pre = document.createElement('pre');
      const code = document.createElement('code');
      code.textContent = codeLines.join('\n');
      pre.append(code);
      nodes.push(pre);
      continue;
    }
    const headingMatch = /^(#{1,6})\s+(.*)$/u.exec(line);
    if (headingMatch) {
      const level = Math.min(headingMatch[1].length + 2, 6);
      const h = document.createElement(`h${level}`);
      appendInline(h, headingMatch[2].trim());
      nodes.push(h);
      i++;
      continue;
    }
    const ordered = orderedItem.test(line);
    const itemPattern = ordered ? orderedItem : unorderedItem;
    if (itemPattern.test(line)) {
      const list = document.createElement(ordered ? 'ol' : 'ul');
      while (i < lines.length) {
        const item = itemPattern.exec(lines[i]);
        if (!item) break;
        const li = document.createElement('li');
        appendInline(li, item[1]);
        list.append(li);
        i++;
      }
      nodes.push(list);
      continue;
    }
    if (/^>\s+/u.test(line)) {
      const quote = document.createElement('blockquote');
      const parts = [];
      while (i < lines.length && /^>\s+/u.test(lines[i])) { parts.push(lines[i].replace(/^>\s+/u, '')); i++; }
      const p = document.createElement('p');
      appendInline(p, parts.join(' '));
      quote.append(p);
      nodes.push(quote);
      continue;
    }
    const para = [];
    do {
      para.push(lines[i].trim());
      i++;
    } while (i < lines.length && lines[i].trim() && !lines[i].startsWith('```') && !/^(#{1,6}\s|[-*]\s|\d+\.\s|>\s)/u.test(lines[i]));
    const p = document.createElement('p');
    appendInline(p, para.join(' '));
    nodes.push(p);
  }
  section.replaceChildren(...nodes);
  section.hidden = false;
}

async function loadReadme() {
  const section = results.querySelector('[data-readme-path]');
  if (!section) return;
  try {
    const endpoint = new URL(binding.dataset.catalog);
    endpoint.pathname = section.dataset.readmePath;
    const response = await fetch(endpoint, {credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(10000)});
    if (!response.ok) return;
    const text = await response.text();
    if (text.trim() && text.length <= 65536) renderReadme(section, text);
  } catch { /* older releases or transient readme failures keep the section hidden */ }
}

function writeHtml(text, canonical) {
  results.innerHTML = text;
  setStatusLoading(status, '', false);
  const heading = results.querySelector('h1');
  if (heading && kind === 'detail') document.title = `${heading.textContent} · Osprey Packages`;
  if (canonical) writeCanonical(canonical);
  if (location.hash) document.getElementById(location.hash.slice(1))?.scrollIntoView();
  void loadReadme();
}

function writeCanonical(canonical) {
  const existing = document.querySelector('link[rel=canonical]');
  const link = existing ?? document.head.appendChild(Object.assign(document.createElement('link'), {rel:'canonical'}));
  link.href = canonical;
}

async function runCatalog(wasm, runModule) {
  const path = await guest(wasm, runModule, ['catalog-endpoint', location.pathname, kind]);
  const endpoint = new URL(binding.dataset.catalog);
  endpoint.pathname = path.trim();
  const [code, retryAfter, body] = await reply(endpoint);
  const out = await guest(wasm, runModule, ['catalog-reply', location.pathname, oneLine(field?.value ?? ''),
    binding.dataset.content, kind, code, retryAfter, oneLine(body)]);
  writeCatalog(out);
}

try {
  const [wasm, {makeWasi}] = await loadGuest(binding.dataset.guest, binding.dataset.host);
  if (!await showConsole(wasm, makeWasi)) await runCatalog(wasm, makeWasi);
} catch {
  results.replaceChildren();
  setStatusLoading(status, status.dataset.error, false);
  offerRetry();
}
