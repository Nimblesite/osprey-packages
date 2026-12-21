// The header follows the session [PACKAGE-HOSTED-ROUTES-CONSOLE-NAV]: Sign in while signed out;
// Publishers, Packages, signed-in identity and Sign out once signed in; the home page's Your work panel follows it too.
// Anonymous visitors make no API request: only a browser that signed in here asks for its session again.
// The phone menu closes on Escape or a click outside it and hands focus back to its toggle.
export function addCopyControls(root = document) {
  for (const pre of root.querySelectorAll(root === document ? 'main pre' : 'pre')) {
    if (pre.previousElementSibling?.classList.contains('prose-copy')) continue;
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'prose-copy';
    button.textContent = 'Copy';
    button.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(pre.textContent);
        button.textContent = 'Copied';
      } catch {
        button.textContent = 'Select and copy';
      }
      setTimeout(() => { button.textContent = 'Copy'; }, 2000);
    });
    pre.before(button);
  }
}
addCopyControls();
const menu = document.querySelector('.prose-mobile-menu');
const close = () => { if (menu?.open) { menu.open = false; menu.querySelector('summary').focus(); } };
document.addEventListener('keydown', event => { if (event.key === 'Escape') close(); });
document.addEventListener('click', event => { if (!menu?.contains(event.target)) close(); });
const key = 'registry-session';
let activeCsrf = '';
let activeOrigin = '';
const show = (signedIn, identity = '') => {
  for (const node of document.querySelectorAll('.prose-bar [data-session], main [data-session]')) node.hidden = (node.dataset.session === 'in') !== signedIn;
  for (const node of document.querySelectorAll('.prose-bar [data-session-identity]')) {
    node.textContent = signedIn ? (identity || 'Signed in') : '';
  }
};
document.addEventListener(key, event => {
  const detail = event.detail;
  if (detail && typeof detail === 'object') {
    activeCsrf = detail.csrfToken ?? '';
    activeOrigin = detail.origin ?? '';
    show(detail.signedIn === true, detail.identity ?? '');
  } else {
    if (detail !== true) { activeCsrf = ''; activeOrigin = ''; }
    show(detail === true);
  }
});
// Compile the Osprey WASM guest once per page and reuse the compiled Module across every run.
const compiledGuests = new Map();
async function compileGuest(url) {
  const response = await fetch(url);
  if (!response.ok) throw Error('Guest unavailable');
  if (typeof WebAssembly.compileStreaming === 'function' && (response.headers.get('content-type') ?? '').includes('application/wasm')) {
    return WebAssembly.compileStreaming(response);
  }
  return WebAssembly.compile(await response.arrayBuffer());
}
export function loadGuest(guestUrl, hostUrl) {
  const cacheKey = `${guestUrl}\0${hostUrl}`;
  let entry = compiledGuests.get(cacheKey);
  if (!entry) {
    entry = Promise.all([compileGuest(guestUrl), import(hostUrl)]);
    entry.catch(() => compiledGuests.delete(cacheKey));
    compiledGuests.set(cacheKey, entry);
  }
  return entry;
}
// One run of the pre-compiled Osprey guest over `lines`; its whole standard output.
export async function runGuest(compiled, makeWasi, lines) {
  let out = '';
  const wasi = makeWasi(part => { out += part; }, lines.join('\n') + '\n');
  const instance = await WebAssembly.instantiate(compiled, { wasi_snapshot_preview1: wasi.imports });
  wasi.setMemory(instance.exports.memory);
  instance.exports._start();
  wasi.flush();
  return out;
}

export function spinner(label = '') {
  const node = document.createElement('progress');
  node.className = 'prose-spinner';
  if (label) node.setAttribute('aria-label', label);
  else node.setAttribute('aria-hidden', 'true');
  return node;
}

export function setBusy(control, busy) {
  if (!control) return;
  if ('disabled' in control) control.disabled = busy;
  if (busy) {
    control.setAttribute('aria-busy', 'true');
    if (!control.querySelector('.prose-spinner')) control.prepend(spinner());
  } else {
    control.removeAttribute('aria-busy');
    control.querySelector('.prose-spinner')?.remove();
  }
}

export function setStatusLoading(node, text, loading) {
  if (!node) return;
  node.classList.toggle('prose-loading', loading);
  if (loading) {
    node.setAttribute('aria-busy', 'true');
    node.replaceChildren(spinner(), document.createTextNode(text));
  } else {
    node.removeAttribute('aria-busy');
    node.textContent = text;
  }
}

document.addEventListener('click', event => {
  const link = event.target.closest('a[href$="/v1/auth/github/start"]');
  if (link) setBusy(link, true);
});
document.addEventListener('submit', event => {
  const form = event.target.closest('form[role="search"]');
  if (form && form.checkValidity()) setBusy(form.querySelector('button'), true);
});
addEventListener('pageshow', () => {
  for (const node of document.querySelectorAll('[aria-busy="true"]')) {
    if (node.matches('a[href$="/v1/auth/github/start"], form[role="search"] button')) setBusy(node, false);
  }
});

for (const button of document.querySelectorAll('[data-nav-sign-out]')) {
  button.addEventListener('click', async () => {
    const sessionUrl = localStorage.getItem(key);
    const origin = activeOrigin || (sessionUrl ? new URL(sessionUrl).origin : '');
    if (!origin || !activeCsrf) return;
    setBusy(button, true);
    try {
      const response = await fetch(origin + '/v1/auth/logout', {
        method: 'POST', credentials: 'include', cache: 'no-store', redirect: 'error',
        headers: {'X-CSRF-Token': activeCsrf}, signal: AbortSignal.timeout(10000),
      });
      if (response.status !== 204) throw Error('Logout failed');
      localStorage.removeItem(key);
      activeCsrf = '';
      activeOrigin = '';
      show(false);
      document.dispatchEvent(new CustomEvent(key, {detail: {signedIn: false}}));
    } catch { /* stay signed in so the user can retry */ } finally {
      setBusy(button, false);
    }
  });
}
const url = localStorage.getItem(key);
// A page with an account panel reports its own session through the event above.
if (url && !document.querySelector('[data-session-url]')) {
  try {
    const parsed = new URL(url);
    if (parsed.pathname !== '/v1/auth/session') throw Error('Invalid session URL');
    const response = await fetch(url, {credentials: 'include', cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(10000)});
    if (response.status === 200) {
      const session = await response.json();
      if (session.authenticated === true) {
        activeCsrf = session.csrfToken ?? '';
        activeOrigin = parsed.origin;
        show(true, session.githubLogin ?? session.identity ?? '');
      } else localStorage.removeItem(key);
    } else if (response.status === 401) localStorage.removeItem(key);
  } catch {
    localStorage.removeItem(key);
  }
}
