// Sign-in hierarchy on the packaged website [PACKAGE-HOSTED-AUTH]: passkey first and largest when
// WebAuthn exists, GitHub second, no third method; every passkey failure fails closed to GitHub.
// Chromium's virtual authenticator signs real WebAuthn assertions; the API is routed.
const assert = require('node:assert/strict');
const { generateKeyPairSync, randomBytes } = require('node:crypto');
const { withHostedPage, openRedirect, linksOf, fitsViewport } = require('./registry-browser-fixture.cjs');

const checkHostedPasskey = browser => withHostedPage(browser, checkPasskeySignIn);
const csrfToken = 'sha256:' + 'c'.repeat(64);
const base64url = bytes => Buffer.from(bytes).toString('base64url');

// A user-verifying platform authenticator that holds no credential until one is created or added.
async function authenticator(page) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  const {authenticatorId} = await cdp.send('WebAuthn.addVirtualAuthenticator', {options:{
    protocol:'ctap2', transport:'internal', hasResidentKey:true, hasUserVerification:true,
    isUserVerified:true, automaticPresenceSimulation:true}});
  return {cdp, authenticatorId};
}

// That authenticator holding one resident P-256 credential for `rpId` and `userHandle`.
async function virtualAuthenticator(page, rpId, userHandle = '11111111-1111-4111-8111-111111111111') {
  const {cdp, authenticatorId} = await authenticator(page);
  const privateKey = generateKeyPairSync('ec', {namedCurve:'P-256'}).privateKey.export({format:'der', type:'pkcs8'});
  const credentialId = randomBytes(16);
  await cdp.send('WebAuthn.addCredential', {authenticatorId, credential:{credentialId:credentialId.toString('base64'),
    isResidentCredential:true, rpId, privateKey:privateKey.toString('base64'),
    userHandle:Buffer.from(userHandle).toString('base64'), signCount:0}});
  return {cdp, authenticatorId, credentialId:base64url(credentialId)};
}

// The routed API: options hand out a fresh challenge, verify records each assertion and answers
// the scenario's status; a session exists only after a verify the scenario accepts.
async function routeApi(page, website, api, state) {
  const headers = {'access-control-allow-origin':website, 'access-control-allow-credentials':'true'};
  const preflight = route => route.fulfill({status:204, headers:{...headers,
    'access-control-allow-methods':'POST', 'access-control-allow-headers':'Content-Type'}});
  // A preflight gets its CORS answer; every other request on the path must be the POST `handle` answers.
  const post = (path, handle) => page.route(api + path, route => {
    if (route.request().method() === 'OPTIONS') return preflight(route);
    assert.equal(route.request().method(), 'POST');
    return handle(route);
  });
  const problem = (route, code, status) => route.fulfill({status, headers, contentType:'application/problem+json', body:JSON.stringify({code, status})});
  await page.route(api + '/v1/packages', route => route.fulfill({headers, json:{packages:[]}}));
  await page.route(api + '/v1/account', route => route.fulfill({headers, json:{organizations:[], packages:[]}}));
  await page.route(api + '/v1/invitations', route => route.fulfill({headers, json:{invitations:[]}}));
  await page.route(api + '/v1/auth/passkey/enrollment/list', route => state.listStatus === 200
    ? route.fulfill({headers, json:{passkeys:state.passkeys}}) : problem(route, 'auth.passkey-unavailable', state.listStatus));
  // A stalled probe never answers; a failed one is the cold-start 503.
  await page.route(api + '/v1/auth/session', route => state.session === 'stall' ? undefined
    : state.session === 'fail' ? problem(route, 'registry.not-ready', 503)
    : route.fulfill({headers, json:state.signedIn ? {authenticated:true, csrfToken} : {authenticated:false}}));
  await post('/v1/auth/passkey/options', route => {
    state.options++;
    if (state.optionsStatus !== 200) return problem(route, 'auth.passkey-unavailable', state.optionsStatus);
    state.challenge = base64url(randomBytes(32));
    return route.fulfill({headers, json:{publicKey:{challenge:state.challenge, rpId:state.rpId,
      timeout:60000, userVerification:'required', allowCredentials:[]}}});
  });
  const recordPasskey = (list, challenge, route) => list.push({challenge, credential:JSON.parse(route.request().postData())});
  await post('/v1/auth/passkey/verify', route => {
    recordPasskey(state.verified, state.challenge, route);
    if (state.verifyStatus === 204) { state.signedIn = true; return route.fulfill({status:204, headers}); }
    return problem(route, 'auth.passkey-rejected', state.verifyStatus);
  });
  // Enrolment for sign-in [PACKAGE-HOSTED-AUTH]: creation options, then the attestation to keep.
  await post('/v1/auth/passkey/enrollment/options', route => {
    state.enrolChallenge = base64url(randomBytes(32));
    state.enrolHeaders.push(route.request().headers());
    return route.fulfill({headers, json:{publicKey:{challenge:state.enrolChallenge, rp:{id:state.rpId, name:'Osprey packages'},
      user:{id:base64url(Buffer.from('octocat')), name:'octocat', displayName:'octocat'}, pubKeyCredParams:[{type:'public-key', alg:-7}],
      authenticatorSelection:{residentKey:'required', userVerification:'required'}, excludeCredentials:[], timeout:60000}}});
  });
  await post('/v1/auth/passkey/enrollment/verify', route => {
    recordPasskey(state.enrolled, state.enrolChallenge, route);
    return state.enrolStatus === 204 ? route.fulfill({status:204, headers}) : problem(route, 'auth.passkey-rejected', state.enrolStatus);
  });
}

function assertClientData(credential, type, challenge, website) {
  const client = JSON.parse(Buffer.from(credential.response.clientDataJSON, 'base64url').toString('utf8'));
  assert.deepEqual([client.type, client.challenge, client.origin], [type, challenge, website]);
}

async function tryAddPasskey(page, website, section, add, expected) {
  await page.goto(website + '/publishers/mine/');
  await add.click();
  await section.getByText(expected, {exact:true}).waitFor();
}

// A signed-in person adds a sign-in passkey from their publishers page; the API receives Chromium's
// attestation over its own challenge from the website origin, and a refusal or cancel says so.
async function assertEnrols(page, state, website, cdp, authenticatorId) {
  const add = page.getByRole('button', {name:'Add a passkey for sign-in'});
  const section = page.locator('section', {has:page.getByRole('heading', {name:'Sign-in passkey'})});
  await tryAddPasskey(page, website, section, add, 'Passkey added. Next time, sign in with it.');
  assert.equal(state.enrolled.length, 1);
  const {challenge, credential} = state.enrolled[0];
  assert.equal(credential.type, 'public-key');
  assert.equal(credential.id, credential.rawId);
  for (const field of ['attestationObject', 'clientDataJSON']) assert.match(credential.response[field], /^[A-Za-z0-9_-]+$/u, field);
  assertClientData(credential, 'webauthn.create', challenge, website);
  assert.equal(state.enrolHeaders.at(-1)['x-csrf-token'], csrfToken, 'enrolment is a CSRF-guarded mutation');
  const {credentials} = await cdp.send('WebAuthn.getCredentials', {authenticatorId});
  assert.ok(credentials.some(c => Buffer.from(c.credentialId, 'base64').toString('base64url') === credential.id), 'the authenticator holds the new passkey');
  state.enrolStatus = 400;
  await tryAddPasskey(page, website, section, add, 'Your passkey could not be added, or it is already added. Try again.');
  await cdp.send('WebAuthn.setUserVerified', {authenticatorId, isUserVerified:false});
  const before = state.enrolled.length;
  await tryAddPasskey(page, website, section, add, 'The passkey step was cancelled or failed. Try again.');
  assert.equal(state.enrolled.length, before, 'a refused ceremony never reaches the API');
  await cdp.send('WebAuthn.setUserVerified', {authenticatorId, isUserVerified:true});
  state.enrolStatus = 204;
  await assertEnrolled(page, state, website, section, add);
}

// #71: an enrolled person sees their passkeys, not the call to add one; an unreadable list still offers it.
async function assertEnrolled(page, state, website, section, add) {
  state.passkeys = [{name:'Chromium <virtual>', createdAt:'2026-12-04T08:00:00Z'}];
  await page.goto(website + '/publishers/mine/');
  await section.getByText('Chromium <virtual>, added 2026-12-04', {exact:true}).waitFor();
  assert.equal(await add.count(), 0, 'no primary Add button once a passkey is enrolled');
  await section.getByText('Add a passkey on another device', {exact:true}).click();
  await section.getByRole('button', {name:'Add this device'}).waitFor();
  state.listStatus = 503;
  await page.goto(website + '/publishers/mine/');
  await section.getByText('Your sign-in passkeys could not be read just now.', {exact:true}).waitFor();
  await add.waitFor();
  state.passkeys = [];
  state.listStatus = 200;
}

function actions(page) {
  const panel = page.locator('[data-session-url]');
  return {panel, status:panel.getByRole('status'),
    passkey:panel.getByRole('button', {name:'Sign in with a passkey', includeHidden:true}),
    github:panel.getByRole('link', {name:'Sign in with GitHub', includeHidden:true})};
}

// The panel, its status line and both buttons as rounded [x, y, width, height] boxes.
async function layout(page) {
  const {panel, status, passkey, github} = actions(page);
  return Promise.all([panel, status, passkey, github].map(async node => {
    const box = await node.boundingBox();
    return [box.x, box.y, box.width, box.height].map(Math.round);
  }));
}

// One sign-in screen, two equal buttons that never move: not on hover, not as the status changes.
async function assertHierarchy(page) {
  assert.equal(new URL(page.url()).pathname, '/signin/', 'sign-in lives on /signin/ only');
  const {panel, passkey, github} = actions(page);
  await passkey.waitFor();
  await github.waitFor();
  const order = await panel.locator('button:visible, a:visible').evaluateAll(nodes => nodes.map(node => node.textContent.trim()));
  assert.deepEqual(order, ['Sign in with a passkey', 'Sign in with GitHub'], 'passkey first, GitHub second, nothing else');
  const [, , passkeyBox, githubBox] = await layout(page);
  assert.deepEqual(passkeyBox.slice(2), githubBox.slice(2), 'both sign-in buttons are the same size');
  assert.equal(passkeyBox[0], githubBox[0], 'both sign-in buttons share one left edge');
  const still = await layout(page);
  await passkey.hover();
  assert.deepEqual(await layout(page), still, 'hovering the passkey button moves nothing');
  await github.hover();
  assert.deepEqual(await layout(page), still, 'hovering the GitHub button moves nothing');
  await page.mouse.move(0, 0);
  assert.equal(await github.getAttribute('href'), page.api + '/v1/auth/github/start');
  return still;
}

// Signed out, a console page has no sign-in controls of its own: it sends the browser to /signin/
// and remembers where it was.
async function assertSentToSignIn(page, website, path) {
  await openRedirect(page, website, path, '/signin/');
  assert.equal(await page.evaluate(() => sessionStorage.getItem('registry-return')), path);
}

// A failed passkey path never signs in: the status says so and GitHub stays offered and focused.
async function assertFailsClosed(page, state, before) {
  const {status, passkey, github} = actions(page);
  await passkey.click();
  await status.getByText('Passkey sign-in did not complete. Sign in with GitHub instead.', {exact:true}).waitFor();
  assert.equal(await github.isVisible(), true);
  assert.equal(await github.evaluate(link => document.activeElement === link), true);
  assert.equal(state.signedIn, false);
  assert.equal(await page.getByText(/Signed in/).count(), 0);
  assert.equal(await passkey.isDisabled(), false, 'the passkey action can be retried');
  assert.ok(state.options > before.options, 'each attempt asks the API for a fresh challenge');
}

async function assertSignedIn(page, state, website, credentialId) {
  const {passkey, github} = actions(page);
  const attempts = state.verified.length;
  await passkey.click();
  await page.waitForURL(url => url.origin === website && url.pathname !== '/signin/');
  await page.waitForLoadState('networkidle');
  await page.locator('.prose-desktop-nav [data-nav-sign-out]').waitFor({state:'visible'});
  assert.equal(state.verified.length, attempts + 1);
  const {challenge, credential} = state.verified.at(-1);
  assert.equal(credential.type, 'public-key');
  assert.equal(credential.id, credentialId);
  assert.equal(credential.rawId, credentialId);
  for (const field of ['authenticatorData', 'clientDataJSON', 'signature', 'userHandle']) assert.match(credential.response[field], /^[A-Za-z0-9_-]+$/u, field);
  assertClientData(credential, 'webauthn.get', challenge, website);
  assert.equal(await passkey.isVisible(), false);
  assert.equal(await github.isVisible(), false);
  assert.equal(await page.getByRole('button', {name:'Sign out'}).count(), 1, 'exactly one Sign out button, in the nav (#43)');
  assert.equal(await page.getByText('Signed in. Publication requires a package grant and signature.').count(), 0, 'no status banner under nav (#43)');
}

async function checkPasskeySignIn({page, website, api, failures}) {
  const rpId = new URL(website).hostname;
  const state = {rpId, session:'answer', signedIn:false, options:0, optionsStatus:200, verifyStatus:204, verified:[], challenge:'',
    enrolChallenge:'', enrolStatus:204, enrolled:[], enrolHeaders:[], passkeys:[], listStatus:200};
  page.api = api;
  await routeApi(page, website, api, state);
  const {cdp, authenticatorId, credentialId} = await virtualAuthenticator(page, rpId);
  // The auth screens [PACKAGE-HOSTED-ROUTES-CONSOLE-NAV]: signed out, the header offers only Sign in;
  // signing in swaps the header to Publishers, Packages, identity and Sign out everywhere.
  const bar = page.locator('.prose-desktop-nav');
  const signInLink = bar.getByRole('link', {name:'Sign in'});
  const publishersLink = bar.getByRole('link', {name:'Publishers'});
  const packagesLink = bar.getByRole('link', {name:'Packages'});
  const navSignOut = bar.getByRole('button', {name:'Sign out'});
  for (const [screen, heading, action] of [['register', 'Create your account', 'Continue with GitHub'], ['recover', 'Lost your passkey?', 'Sign in with GitHub']]) {
    await page.goto(website + '/' + screen + '/');
    await page.getByRole('heading', {name:heading, level:1}).waitFor();
    assert.equal(await page.getByRole('link', {name:action}).getAttribute('href'), api + '/v1/auth/github/start');
    assert.equal(await signInLink.isVisible(), true);
    assert.equal(await publishersLink.count(), 0, 'no Publishers link while signed out');
    assert.equal(await packagesLink.count(), 0, 'no Packages link while signed out');
    assert.equal(await navSignOut.count(), 0, 'no Sign out button while signed out');
    assert.equal(await fitsViewport(page), true);
  }
  // Sign-in is offered from first paint: while the session probe is pending, and after it fails.
  // The panel keeps one fixed shape whatever the session probe says: checking, failed or answered.
  const shapes = [];
  for (const session of ['stall', 'fail', 'answer']) {
    state.session = session;
    await page.goto(website + '/signin/');
    await page.getByRole('heading', {name:'Sign in', level:1}).waitFor();
    shapes.push(await assertHierarchy(page));
  }
  assert.deepEqual(shapes[1], shapes[0], 'a failed session check moves nothing');
  assert.deepEqual(shapes[2], shapes[0], 'an answered session check moves nothing');
  const account = page.getByRole('navigation', {name:'Account'});
  assert.deepEqual(await linksOf(account), [['Create an account', '/register/'], ['Lost your passkey?', '/recover/']]);
  assert.equal(await signInLink.count(), 0, 'the sign-in page offers no second Sign in in its header');
  for (const path of ['/packages/mine/', '/publishers/mine/', '/publishers/new/?next=package']) await assertSentToSignIn(page, website, path);
  assert.equal(await publishersLink.count(), 0, 'no Publishers link while signed out');
  await assertSignedIn(page, state, website, credentialId);
  assert.equal(await publishersLink.isVisible(), true);
  assert.equal(await publishersLink.getAttribute('href'), '/publishers/mine/');
  assert.equal(await packagesLink.isVisible(), true);
  assert.equal(await packagesLink.getAttribute('href'), '/packages/mine/');
  assert.equal(await navSignOut.isVisible(), true);
  assert.equal(await signInLink.count(), 0);
  await page.goto(website + '/register/');
  await publishersLink.waitFor();
  assert.equal(await packagesLink.isVisible(), true);
  assert.equal(await navSignOut.isVisible(), true);
  assert.equal(await signInLink.count(), 0, 'a signed-in browser keeps Publishers and Packages on every page');
  state.signedIn = false;
  await page.goto(website + '/recover/');
  await signInLink.waitFor();
  assert.equal(await publishersLink.count(), 0, 'an expired session takes Publishers and Packages away');
  await assertSentToSignIn(page, website, '/packages/mine/');
  await assertHierarchy(page);
  for (const [optionsStatus, verifyStatus] of [[503, 204], [429, 204], [200, 400], [200, 401], [200, 503]]) {
    Object.assign(state, {optionsStatus, verifyStatus});
    await assertSentToSignIn(page, website, '/packages/mine/');
    await assertHierarchy(page);
    await assertFailsClosed(page, state, {...state});
  }
  Object.assign(state, {optionsStatus:200, verifyStatus:204});
  await cdp.send('WebAuthn.setUserVerified', {authenticatorId, isUserVerified:false});
  const verifiedBefore = state.verified.length;
  await assertSentToSignIn(page, website, '/packages/mine/');
  await assertFailsClosed(page, state, {...state});
  assert.equal(state.verified.length, verifiedBefore, 'a refused ceremony never reaches verify');
  await cdp.send('WebAuthn.setUserVerified', {authenticatorId, isUserVerified:true});
  await assertSentToSignIn(page, website, '/packages/mine/');
  await assertSignedIn(page, state, website, credentialId);
  await assertEnrols(page, state, website, cdp, authenticatorId);
  state.signedIn = false;
  await page.addInitScript(() => { delete window.PublicKeyCredential; });
  await assertSentToSignIn(page, website, '/packages/mine/');
  const {passkey, github} = actions(page);
  await github.waitFor();
  assert.equal(await passkey.isVisible(), false, 'without WebAuthn the screen offers GitHub only');
  assert.deepEqual(failures, []);
  await page.close();
}

module.exports = { checkHostedPasskey, authenticator, virtualAuthenticator };
