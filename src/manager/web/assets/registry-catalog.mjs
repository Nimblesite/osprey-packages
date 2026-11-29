// Browser bridge for the hosted catalog: it only fetches and writes. Which API path to read and what
// each reply becomes on the page are decided by the Osprey guest (CatalogReply) [PACKAGE-HOSTED-ROUTES-CATALOG].
const binding = document.querySelector('script[data-catalog]');
const detail = document.getElementById('package-details');
const results = detail ?? document.getElementById('results');
const status = document.getElementById('catalog-status');
const field = document.querySelector('input[type=search]');
// The field follows the URL, including when Back or Forward restores the page from the cache.
const followUrl = () => { if (field) field.value = new URLSearchParams(location.search).get('q') ?? ''; };
followUrl();
addEventListener('pageshow', followUrl);
const kind = detail ? 'detail' : 'results';
const retry = document.querySelector('[data-retry]');
status.textContent = status.dataset.loading;
retry.addEventListener('click', () => location.reload());

// A failed read offers Retry and disables the browse links that would fail the same way.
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

try {
  const [module, {runModule}] = await Promise.all([fetch(binding.dataset.guest), import(binding.dataset.host)]);
  if (!module.ok) throw Error('Guest unavailable');
  const wasm = await module.arrayBuffer();
  const path = await guest(wasm, runModule, ['catalog-endpoint', location.pathname, kind]);
  const endpoint = new URL(binding.dataset.catalog);
  endpoint.pathname = path.trim();
  const [code, retryAfter, body] = await reply(endpoint);
  const out = await guest(wasm, runModule, ['catalog-reply', location.pathname, oneLine(field?.value ?? ''), binding.dataset.content, kind, code, retryAfter, oneLine(body)]);
  const split = out.indexOf('\n');
  const [target, canonical, robots, again] = out.slice(0, split).split('\t');
  if (again) offerRetry();
  if (robots) document.head.append(Object.assign(document.createElement('meta'), {name:'robots', content:robots}));
  const text = out.slice(split + 1);
  if (target === 'html') {
    results.innerHTML = text;
    status.textContent = '';
    const heading = results.querySelector('h1');
    if (heading && kind === 'detail') document.title = `${heading.textContent} · Osprey Packages`;
    if (canonical) {
      const link = document.querySelector('link[rel=canonical]') ?? document.head.appendChild(Object.assign(document.createElement('link'), {rel:'canonical'}));
      link.href = canonical;
    }
    if (location.hash) document.getElementById(location.hash.slice(1))?.scrollIntoView();
  } else {
    results.replaceChildren();
    status.textContent = text.trim();
  }
} catch {
  results.replaceChildren();
  status.textContent = status.dataset.error;
  offerRetry();
}
