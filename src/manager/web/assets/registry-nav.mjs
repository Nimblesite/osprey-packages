// The header follows the session [PACKAGE-HOSTED-ROUTES-CONSOLE-NAV]: Sign in while signed out;
// Publishers, Packages, signed-in identity and Sign out once signed in.
// Anonymous visitors make no API request: only a browser that signed in here asks for its session again.
// The phone menu closes on Escape or a click outside it and hands focus back to its toggle.
function addCopyControls() {
  for (const pre of document.querySelectorAll('main pre')) {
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
  for (const node of document.querySelectorAll('.prose-bar [data-session]')) node.hidden = (node.dataset.session === 'in') !== signedIn;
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
for (const button of document.querySelectorAll('[data-nav-sign-out]')) {
  button.addEventListener('click', async () => {
    const sessionUrl = localStorage.getItem(key);
    const origin = activeOrigin || (sessionUrl ? new URL(sessionUrl).origin : '');
    if (!origin || !activeCsrf) return;
    button.disabled = true;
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
      button.disabled = false;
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
