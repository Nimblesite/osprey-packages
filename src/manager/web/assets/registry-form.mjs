// Authenticated registry requests and the generic console bridge. The Osprey guest owns every API
// path, body, validation message and HTML fragment [PACKAGE-HOSTED-ROUTES-CONSOLE].
function accountRequest(url, options, timeoutMs = 10000) {
  return fetch(url, {
    ...options, credentials: 'include', cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(timeoutMs),
  });
}
// Approve all decides up to 50 releases in one request: wait as long as the edge does (100 s), not 10 s (#154).
const actionTimeoutMs = {'approve-all': 90000};

const passkeySupported = () => typeof PublicKeyCredential === 'function'
  && typeof PublicKeyCredential.parseRequestOptionsFromJSON === 'function';
const { spinner, setBusy: setControlBusy, setStatusLoading, loadGuest, runGuest } = await import(document.querySelector('script[type="module"][src^="/nav."]').src);

function report(parts, signedIn, csrfToken = '', identity = '') {
  if (signedIn) localStorage.setItem('registry-session', parts.panel.dataset.sessionUrl);
  else localStorage.removeItem('registry-session');
  const origin = new URL(parts.panel.dataset.sessionUrl).origin;
  document.dispatchEvent(new CustomEvent('registry-session', {detail: {signedIn, csrfToken, origin, identity}}));
}

// The sign-in screen offers its actions; any other page has none of its own, so a signed-out
// visitor goes to /signin/ and comes back to this page afterwards.
function offer(parts, shown) {
  if (parts.passkey) parts.passkey.hidden = !shown || !passkeySupported();
  if (parts.login) parts.login.hidden = !shown;
}

function signedOut(parts, destination = location.pathname + location.search) {
  report(parts, false);
  parts.csrfToken = '';
  parts.console?.close();
  if (parts.signOut) parts.signOut.hidden = true;
  if (!parts.login) {
    sessionStorage.setItem(returnKey, destination);
    location.replace('/signin/');
    return;
  }
  offer(parts, true);
}

function signedIn(parts, csrfToken, identity = '') {
  report(parts, true, csrfToken, identity);
  if (parts.login) {
    location.replace('/packages/mine/');
    return;
  }
  setStatusLoading(parts.status, '', false);
  parts.panel.hidden = true;
  if (parts.signOut) parts.signOut.hidden = true;
  parts.csrfToken = csrfToken;
  void parts.console?.open();
}

async function postJson(url, body) {
  return accountRequest(url, {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body)});
}

async function passkeySignIn(parts) {
  const options = await postJson(parts.panel.dataset.passkeyOptions, {});
  if (options.status !== 200) throw Error(await options.text());
  const {publicKey} = await options.json();
  const credential = await navigator.credentials.get({publicKey: PublicKeyCredential.parseRequestOptionsFromJSON(publicKey)});
  const verified = await postJson(parts.panel.dataset.passkeyVerify, credential.toJSON());
  if (verified.status !== 204) throw Error(await verified.text());
  await showSession(parts);
}

function bindPasskey(parts) {
  parts.passkey?.addEventListener('click', async () => {
    setControlBusy(parts.passkey, true);
    try {
      await passkeySignIn(parts);
    } catch {
      setStatusLoading(parts.status, parts.panel.dataset.passkeyError, false);
      parts.login.focus();
    } finally {
      setControlBusy(parts.passkey, false);
    }
  });
}

function bindLogout(parts) {
  if (!parts.login) {
    document.addEventListener('registry-session', event => {
      if (event.detail?.signedIn === false && parts.csrfToken) {
        parts.csrfToken = '';
        parts.console?.close();
        location.replace('/');
      }
    });
  }
  parts.signOut?.addEventListener('click', async () => {
    setControlBusy(parts.signOut, true);
    try {
      const response = await accountRequest(parts.panel.dataset.logoutUrl, {
        method: 'POST', headers: {'X-CSRF-Token': parts.csrfToken},
      });
      if (response.status !== 204) throw Error('Logout unavailable');
      if (!parts.login) {
        report(parts, false);
        location.replace('/');
        return;
      }
      setStatusLoading(parts.status, parts.panel.dataset.signedOut, false);
      signedOut(parts);
      parts.signOut.remove();
      (parts.passkey && !parts.passkey.hidden ? parts.passkey : parts.login)?.focus();
    } catch {
      setStatusLoading(parts.status, parts.panel.dataset.logoutError, false);
    } finally {
      setControlBusy(parts.signOut, false);
    }
  });
}

async function showSession(parts) {
  parts.panel.setAttribute('aria-busy', 'true');
  if (parts.login) {
    setStatusLoading(parts.status, parts.panel.dataset.checking ?? 'Checking session…', true);
  } else {
    parts.panel.hidden = true;
  }
  try {
    const response = await accountRequest(parts.panel.dataset.sessionUrl);
    if (response.status !== 200 && response.status !== 401) throw Error('Session unavailable');
    const session = response.status === 200 ? await response.json() : {authenticated: false};
    // [PACKAGE-HOSTED-AUTH] The probe answers 200 {"authenticated":false} without a live session.
    if (session.authenticated === false) {
      setStatusLoading(parts.status, '', false);
      signedOut(parts);
      return;
    }
    if (session.authenticated !== true || !/^sha256:[0-9a-f]{64}$/.test(session.csrfToken)) throw Error('Invalid session');
    signedIn(parts, session.csrfToken, session.githubLogin ?? session.identity ?? '');
  } catch {
    parts.panel.hidden = false;
    parts.console?.close();
    setStatusLoading(parts.status, parts.panel.dataset.error, false);
    offer(parts, true);
  } finally {
    parts.panel.removeAttribute('aria-busy');
  }
}

function absolute(value, api) {
  return value.startsWith('/') && api ? new URL(value, api).href : value;
}

function accountParts(panel) {
  const api = document.querySelector('script[data-api]')?.dataset.api ?? '';
  for (const key of ['sessionUrl', 'logoutUrl', 'passkeyOptions', 'passkeyVerify']) {
    panel.dataset[key] = absolute(panel.dataset[key], api);
  }
  const login = panel.querySelector('a');
  if (login) login.href = absolute(login.getAttribute('href'), api);
  return {panel, status: panel.querySelector('[role=status]'), login, passkey: panel.querySelector('[data-passkey]'),
    signOut: panel.querySelector('[data-sign-out]'), csrfToken: ''};
}

const oneLine = text => text.replace(/[\r\n\t]/gu, ' ');

// A loader that carries its own fields sends only those, never its form's; a bare loader sends its form's.
function readFields(element) {
  const own = element.matches('[data-console-load]:not(select)') && element.querySelector('[name]');
  const form = own ? null : element.closest('form');
  const local = element.matches('form') ? [] : [...element.querySelectorAll('[name]')];
  const controls = [...new Set([...(form ? [...form.elements] : []), ...local])];
  const named = controls.filter(control => control.name && !control.disabled
    && (!['radio', 'checkbox'].includes(control.type) || control.checked));
  return {values: named.map(control => oneLine(control.value)), named};
}

function contextPath(state, named) {
  const params = new URLSearchParams(location.search);
  const publisher = localStorage.getItem('registry-publisher');
  if (publisher) params.set('publisher', publisher);
  for (const control of named) {
    if (['package', 'version', 'intent'].includes(control.name)) params.set(control.name, control.value);
  }
  const pkg = state.packages?.find(item => location.pathname.startsWith(`/packages/${item.key}/`));
  if (pkg?.branch) params.set('branch', pkg.branch);
  const query = params.toString();
  return location.pathname + (query ? '?' + query : '');
}

// One adapter for all console forms and loaders. `data-console-target` names where a returned
// fragment goes; selects with data-console-load load on change, other loaders load when shown.
const returnKey = 'registry-return';
const flashKey = 'registry-flash';
function bindConsole(parts) {
  const workspace = document.querySelector('[data-console-workspace]');
  const script = document.querySelector('script[data-guest]');
  if (!workspace || !script) return {open() {}, close() {}};
  const state = {account: '', packages: [], generation: 0, active: false, targetSeq: new WeakMap()};
  const loaded = loadGuest(script.dataset.guest, script.dataset.host);
  loaded.catch(() => {});
  async function guest(lines) {
    const [wasm, {makeWasi}] = await loaded;
    return runGuest(wasm, makeWasi, lines);
  }
  const loadLabels = {
    account: 'Loading your account…', invitations: 'Loading invitations…', members: 'Loading members…',
    permissions: 'Loading permissions…', candidates: 'Loading repositories…', branches: 'Loading branches…',
    manifest: 'Reading manifest…', receipt: 'Loading release status…',
  };
  function targetOf(element) {
    return document.getElementById(element.dataset.consoleTarget) ?? element;
  }
  function submitButtonOf(element) {
    return element.matches('form') ? element.querySelector('button:not([type=button])') : null;
  }
  function showLoading(element, action) {
    // A follow-up check keeps the status it is refreshing on screen instead of flashing a spinner.
    if (element.dataset.consoleDelay) return () => {};
    const button = submitButtonOf(element);
    if (button) {
      element.setAttribute('aria-busy', 'true');
      setControlBusy(button, true);
      return () => { element.removeAttribute('aria-busy'); setControlBusy(button, false); };
    }
    const target = targetOf(element);
    const label = loadLabels[action] ?? 'Loading…';
    const note = document.createElement('p');
    note.className = action === 'account' ? 'prose-loading console-loading' : 'prose-loading';
    note.setAttribute('role', 'status');
    note.append(spinner(), document.createTextNode(label));
    target.setAttribute('aria-busy', 'true');
    // Keep the static console heading on screen while the account request loads (#70).
    const hero = action === 'account' ? target.querySelector(':scope > .console-cover') : null;
    target.replaceChildren(...(hero ? [hero, note] : [note]));
    return () => { target.removeAttribute('aria-busy'); };
  }
  function showError(element, message) {
    const error = element.closest('form')?.querySelector('[data-console-error]') ?? targetOf(element);
    error.textContent = message;
    // A refusal on a field's own error line marks that field invalid until the next submission.
    const field = error.id?.endsWith('-error') ? document.getElementById(error.id.slice(0, -'-error'.length)) : null;
    if (field?.matches('input, select, textarea')) {
      field.setAttribute('aria-invalid', 'true');
      field.dataset.consoleRefused = '';
    }
  }
  async function send(path, body, method, action) {
    const mutation = method !== 'GET';
    const headers = mutation ? {'X-CSRF-Token': parts.csrfToken} : {};
    if (body) headers['Content-Type'] = 'application/json';
    return accountRequest(script.dataset.api + path, {method, headers, body: body || undefined}, actionTimeoutMs[action]);
  }
  function waitingForBinding(action, code, body) {
    if (code !== 409 || !['repository-link', 'link-each'].includes(action)) return false;
    try { return JSON.parse(body).code === 'repository.verification-pending'; }
    catch { return false; }
  }
  async function replyTo(request, action, current) {
    const [method, path, payload = ''] = request;
    let result = ['0', ''];
    // A new binding waits on the collector's independent GitHub check, which can include a cold start: keep asking
    // for about 90 s before showing the pending message [PACKAGE-HOSTED-PUBLISH-FLOW].
    for (const wait of [0, 1500, 3000, 5000, 8000, 12000, 16000, 20000, 25000]) {
      if (wait) await new Promise(resolve => setTimeout(resolve, wait));
      if (!current()) return ['0', ''];
      const response = await send(path, payload, method, action);
      const body = oneLine(await response.text());
      result = [String(response.status), body];
      if (!waitingForBinding(action, response.status, body)) break;
    }
    return result;
  }
  async function call(element, action, given) {
    const generation = state.generation;
    const target = targetOf(element);
    const seq = (state.targetSeq.get(target) ?? 0) + 1;
    state.targetSeq.set(target, seq);
    const current = () => generation === state.generation && state.targetSeq.get(target) === seq;
    const {values: read, named} = readFields(element);
    const values = given ?? read;
    const done = showLoading(element, action);
    let keepBusy = false;
    try {
      const request = (await guest(['console-request', action, location.pathname + location.search, state.account, values.join('\t')])).split('\n');
      if (!current()) return;
      if (request[0] === 'invalid') { showError(element, request[1]); return; }
      let code = '0', body = '';
      try {
        [code, body] = await replyTo(request, action, current);
      } catch { /* the guest words an uncompleted request */ }
      if (!current()) return;
      if (code === '401') {
        const intent = named.find(control => control.name === 'intent')?.value;
        const destination = intent ? location.pathname + '?' + new URLSearchParams({intent}) : location.pathname + location.search;
        signedOut(parts, destination);
        return;
      }
      if (action === 'account' && code === '200') rememberAccount(body);
      const reply = await guest(['console-reply', action, code, body, contextPath(state, named)]);
      if (current()) keepBusy = applyReply(element, action, reply, done);
    } finally {
      if (!keepBusy && current()) done();
    }
  }
  function rememberAccount(body) {
    state.account = body;
    try { state.packages = JSON.parse(body).packages ?? []; } catch { state.packages = []; }
  }
  // The guest's WebAuthn step: run the browser ceremony it names, then hand the credential to `next`.
  async function ceremony(element, [kind, options, next, intent, failure], done) {
    try {
      const publicKey = JSON.parse(options);
      const credential = kind === 'create'
        ? await navigator.credentials.create({publicKey: PublicKeyCredential.parseCreationOptionsFromJSON(publicKey)})
        : await navigator.credentials.get({publicKey: PublicKeyCredential.parseRequestOptionsFromJSON(publicKey)});
      await call(element, next, [intent, JSON.stringify(credential.toJSON())]);
    } catch {
      showError(element, failure);
      done();
    }
  }
  function applyReply(element, action, reply, done) {
    const [outcome, message = '', next = '', ...html] = reply.split('\n');
    if (outcome === 'webauthn') { void ceremony(element, [message, next, ...html], done); return true; }
    if (outcome !== 'ok') { showError(element, message); return false; }
    const target = targetOf(element);
    const fragment = html.join('\n').trim();
    // A fragment brings its own status line for the words; without one they share the target and the fragment wins.
    if (fragment) target.innerHTML = fragment;
    const status = fragment ? target.querySelector('[data-console-error]') : null;
    if (message && status) status.textContent = message;
    else if (message && !(fragment && (target === element || !element.isConnected))) showError(element, message);
    const marker = target.querySelector('[data-console-publisher]');
    if (marker) localStorage.setItem('registry-publisher', marker.dataset.consolePublisher);
    // The words outlive the navigation: the next page shows them once at the top of the workspace.
    if (next) { if (message) sessionStorage.setItem(flashKey, message); location.assign(next); return true; }
    if (fragment) { element.closest('dialog')?.close('resolved'); loadWithin(target); restoreSaved(target); startAuto(target); }
    return false;
  }
  // A fragment's data-console-auto form submits itself once, chaining one tap into the next step (the passkey prompt).
  function startAuto(target) {
    const auto = target.querySelector('form[data-console-auto]');
    if (!auto) return;
    auto.removeAttribute('data-console-auto');
    call(auto, auto.dataset.consoleAction).catch(error => showError(auto, error.message));
  }
  // The package editor keeps what is saved: reselect the linked repository, then its branch.
  function restoreSaved(target) {
    const form = target.closest('form[data-saved-repository]');
    if (!form) return;
    const chosen = (select, value) => select && [...select.options].some(option => option.value === value) && ((select.value = value), true);
    const repository = target.querySelector('#repository-candidate');
    if (repository && !repository.value && chosen(repository, form.dataset.savedRepository)) {
      call(repository, repository.dataset.consoleLoad).catch(error => showError(repository, error.message));
    }
    chosen(target.querySelector('#repository-branch'), form.dataset.savedBranch);
  }
  function loadWithin(root) {
    for (const loader of root.querySelectorAll('[data-console-load]:not(select)')) {
      if (!loader.dataset.loading) {
        loader.dataset.loading = 'true';
        const load = () => call(loader, loader.dataset.consoleLoad).catch(error => showError(loader, error.message));
        // A delayed loader re-checks a moving state in place, and stops once its page or fragment is gone
        // or an interactive action on its target is already in flight.
        const delay = Number(loader.dataset.consoleDelay ?? 0) * 1000;
        if (delay > 0) setTimeout(() => {
          const target = targetOf(loader);
          if (loader.isConnected && state.active && target.getAttribute('aria-busy') !== 'true' && !target.querySelector('[aria-busy="true"]')) load();
        }, delay);
        else load();
      }
    }
  }
  // One form, many packages: send the form's action once per key in data-console-each, listing each outcome.
  async function callEach(form) {
    const results = form.querySelector('ol');
    const status = form.querySelector('[data-console-error]');
    const named = form.elements.package;
    results.replaceChildren();
    for (const key of form.dataset.consoleEach.split(' ')) {
      named.value = key;
      status.textContent = '';
      await call(form, form.dataset.consoleAction);
      const row = document.createElement('li');
      row.textContent = `${key}: ${status.textContent || 'No answer.'}`;
      results.append(row);
    }
    status.textContent = 'Done. Reload to release the linked packages.';
  }
  function fieldError(control) {
    return (control.id && document.getElementById(`${control.id}-error`))
      || control.closest('form')?.querySelector('[data-console-error]');
  }
  // Sync inline error text and aria-invalid with native constraint validation (:user-invalid after interaction,
  // or immediately on submit's non-bubbling `invalid` event).
  function syncValidity(control, active = false) {
    if (!control?.matches?.('input, select, textarea') || !control.closest('form[data-console-action]')) return;
    const invalid = active ? !control.validity.valid : control.matches(':user-invalid');
    const slot = fieldError(control);
    if (invalid) {
      control.setAttribute('aria-invalid', 'true');
      delete control.dataset.consoleRefused;
      if (slot) slot.textContent = control.validationMessage;
    } else if (control.getAttribute('aria-invalid') === 'true' && !('consoleRefused' in control.dataset)) {
      // Only the browser's own message is cleared: a refusal from the guest or the registry stays, with its field
      // still marked invalid, until the next submission.
      control.setAttribute('aria-invalid', 'false');
      if (slot) slot.textContent = '';
    }
  }
  workspace.addEventListener('invalid', event => syncValidity(event.target, true), true);
  workspace.addEventListener('blur', event => syncValidity(event.target), true);
  workspace.addEventListener('input', event => {
    if (event.target?.getAttribute?.('aria-invalid') === 'true') syncValidity(event.target, true);
  });
  workspace.addEventListener('submit', event => {
    const form = event.target.closest('form[data-console-action]');
    if (!form) return;
    event.preventDefault();
    // One answer on screen at a time: a new submission clears every form's earlier status.
    for (const stale of workspace.querySelectorAll('form [data-console-error]')) stale.textContent = '';
    for (const field of workspace.querySelectorAll('[data-console-refused]')) {
      delete field.dataset.consoleRefused;
      field.setAttribute('aria-invalid', 'false');
    }
    for (const field of form.querySelectorAll('[aria-invalid="true"]')) field.setAttribute('aria-invalid', 'false');
    const sent = form.dataset.consoleEach ? callEach(form) : call(form, form.dataset.consoleAction);
    sent.catch(error => showError(form, error.message));
  });
  // A radio with data-console-dialog opens its modal; cancelling it rechecks the group's first real choice.
  workspace.addEventListener('click', event => {
    event.target.closest('[data-console-close]')?.closest('dialog')?.close();
  });
  workspace.addEventListener('close', event => {
    const opener = workspace.querySelector(`[data-console-dialog="${event.target.id}"]`);
    if (opener?.checked && event.target.returnValue !== 'resolved') {
      [...opener.form.elements[opener.name]].find(radio => radio.value)?.click();
    }
    event.target.returnValue = '';
  }, true);
  workspace.addEventListener('change', event => {
    syncValidity(event.target);
    const opener = event.target.closest('[data-console-dialog]');
    if (opener?.checked) document.getElementById(opener.dataset.consoleDialog)?.showModal();
    const loader = event.target.closest('select[data-console-load]');
    if (loader) call(loader, loader.dataset.consoleLoad).catch(error => showError(loader, error.message));
  });
  // GitHub sign-in leaves the site; remember the console page it left so sign-in can come back to it.
  document.addEventListener('click', event => {
    if (event.target.closest('a[href$="/v1/auth/github/start"]')) sessionStorage.setItem(returnKey, location.pathname + location.search);
  });
  function showFlash() {
    const message = sessionStorage.getItem(flashKey);
    sessionStorage.removeItem(flashKey);
    if (!message) return;
    const note = document.createElement('p');
    note.className = 'console-flash';
    note.setAttribute('role', 'status');
    note.textContent = message;
    workspace.prepend(note);
  }
  async function resume() {
    const saved = sessionStorage.getItem(returnKey);
    sessionStorage.removeItem(returnKey);
    if (!saved || saved === location.pathname + location.search) return false;
    const destination = (await guest(['console-return', saved])).trim();
    if (destination === 'none') return false;
    location.replace(destination);
    return true;
  }
  return {
    async open() {
      if (state.active) return;
      state.active = true;
      if (await resume()) return;
      workspace.hidden = false;
      showFlash();
      loadWithin(workspace);
    },
    close() {
      state.active = false;
      state.generation++;
      state.account = '';
      workspace.hidden = true;
      document.getElementById('console-root')?.replaceChildren();
    },
  };
}

const account = document.querySelector('[data-session-url]');
if (account) {
  const parts = accountParts(account);
  parts.console = bindConsole(parts);
  bindPasskey(parts);
  bindLogout(parts);
  offer(parts, true);
  void showSession(parts);
}
