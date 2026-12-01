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
const { setBusy, setStatusLoading } = await import(document.querySelector('script[type="module"][src^="/nav."]').src);

setStatusLoading(status, status.dataset.loading, true);
retry.addEventListener('click', () => {
  setBusy(retry, true);
  location.reload();
});

function offerRetry() {
  retry.hidden = false;
  for (const link of document.querySelectorAll('.prose-browse a')) {
    link.setAttribute('aria-disabled', 'true');
    link.removeAttribute('href');
  }
}
const oneLine = text => text.replace(/[\r\n]/gu, ' ');

async function guest(wasm, runModule, lines) {
  let out = '';
  await runModule(wasm, part => { out += part; }, lines.join('\n') + '\n');
  return out;
}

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

function writeHtml(text, canonical) {
  results.innerHTML = text;
  setStatusLoading(status, '', false);
  const heading = results.querySelector('h1');
  if (heading && kind === 'detail') document.title = `${heading.textContent} · Osprey Packages`;
  if (canonical) writeCanonical(canonical);
  if (location.hash) document.getElementById(location.hash.slice(1))?.scrollIntoView();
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
  const [module, {runModule}] = await Promise.all([fetch(binding.dataset.guest), import(binding.dataset.host)]);
  if (!module.ok) throw Error('Guest unavailable');
  const wasm = await module.arrayBuffer();
  if (!await showConsole(wasm, runModule)) await runCatalog(wasm, runModule);
} catch {
  results.replaceChildren();
  setStatusLoading(status, status.dataset.error, false);
  offerRetry();
}
