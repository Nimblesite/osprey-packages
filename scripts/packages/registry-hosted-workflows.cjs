// "Release from GitHub Actions" in package settings [PACKAGE-HOSTED-PUBLISH-CI-GRANT]: the administrator names the
// workflow, signs the grant with a real WebAuthn assertion from Chromium's virtual authenticator, lists and revokes it.
// The guest validates every field before any request; the routed API asserts canonical bodies and CSRF.
const assert = require('node:assert/strict');
const { generateKeyPairSync, randomBytes } = require('node:crypto');
const { withHostedPage, open, fill } = require('./registry-browser-fixture.cjs');

const csrfToken = 'sha256:' + 'e'.repeat(64);
const pkg = '33333333-3333-4333-8333-333333333333';
const unbound = '44444444-4444-4444-8444-444444444444';
const org = '22222222-2222-4222-8222-222222222222';
const grantId = '66666666-6666-4666-8666-666666666666';
const grants = `/v1/packages/${pkg}/workflow-publishers`;
const badGrant = 'Check the repository (owner/name), workflow path (.github/workflows/<file>.yml), ref (refs/heads/<branch> or refs/tags/<prefix>*) and days (1 to 365).';
const failed = 'The passkey step was cancelled or failed. Try again.';
const b64u = bytes => Buffer.from(bytes).toString('base64url');

async function passkey(page, rpId) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  const {authenticatorId} = await cdp.send('WebAuthn.addVirtualAuthenticator', {options:{protocol:'ctap2', transport:'internal',
    hasResidentKey:true, hasUserVerification:true, isUserVerified:true, automaticPresenceSimulation:true}});
  const id = randomBytes(16);
  const privateKey = generateKeyPairSync('ec', {namedCurve:'P-256'}).privateKey.export({format:'der', type:'pkcs8'});
  await cdp.send('WebAuthn.addCredential', {authenticatorId, credential:{credentialId:id.toString('base64'), isResidentCredential:true, rpId,
    privateKey:privateKey.toString('base64'), userHandle:Buffer.from(org).toString('base64'), signCount:0}});
  return b64u(id);
}

function account() {
  const bound = {id:pkg, key:'@osprey/json', organizationId:org, epoch:1, nextOrdinal:1, bound:true, repositoryId:'4242', branch:'main', subdirectory:'src/osprey/packages/json'};
  return {organizations:[{id:org, handle:'osprey', name:'Osprey'}], packages:[bound,
    {id:unbound, key:'@osprey/fs', organizationId:org, epoch:1, nextOrdinal:1, bound:false, repositoryId:null, branch:null, subdirectory:null}]};
}

// Each mutation must carry the session's CSRF token; `state.answers` scripts the next challenge or grant status.
async function routeApi(page, api, website, state) {
  const headers = {'access-control-allow-origin':website, 'access-control-allow-credentials':'true',
    'access-control-allow-methods':'GET,POST', 'access-control-allow-headers':'Content-Type,X-CSRF-Token'};
  await page.route(url => url.origin === api, route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    const json = (body, status = 200) => route.fulfill({status, headers, contentType:'application/json', body:JSON.stringify(body)});
    if (request.method() === 'OPTIONS') return route.fulfill({status:204, headers});
    if (request.method() === 'POST') { assert.equal(request.headers()['x-csrf-token'], csrfToken, path); state.posts.push({path, body:request.postData()}); }
    if (path === '/v1/auth/session') return json({authenticated:true, csrfToken, githubLogin:'ada'});
    if (path === '/v1/account') return json(account());
    if (path === '/v1/packages' || path === '/v1/invitations') return json(path === '/v1/packages' ? {packages:[]} : {invitations:[]});
    if (path.endsWith('/repository-candidates')) return json({repositories:[{id:'4242', fullName:'Nimblesite/osprey', defaultBranch:'main', private:false}]});
    if (path.endsWith('/branches')) return json({defaultBranch:'main', branches:['main']});
    if (path.endsWith('/manifest-preview')) return json({commit:'0'.repeat(40), name:'@osprey/json', license:'MIT', summary:'JSON', keywords:['json']});
    if (path === grants && request.method() === 'GET') return json({workflows:state.rows});
    if (path === grants + '/challenges') return challenge(state, json, JSON.parse(request.postData()));
    if (path === grants) return granted(state, json, JSON.parse(request.postData()));
    if (path === `${grants}/${grantId}/revoke`) { state.rows[0] = {...state.rows[0], active:false, revokedAt:'2026-12-04T10:00:00Z'}; return json({id:grantId}); }
    return json({code:'not-found'}, 404);
  });
}

function challenge(state, json, grant) {
  state.challenge = b64u(randomBytes(32));
  const allow = state.answers.shift() ?? 'known';
  if (allow === 403) return json({code:'ci.grant-denied', status:403}, 403);
  const allowCredentials = allow === 'none' ? [] : [{type:'public-key', id:allow === 'known' ? state.credentialId : b64u(randomBytes(16))}];
  return json({publicKey:{challenge:state.challenge, rpId:state.rpId, allowCredentials, userVerification:'required', timeout:3000}, grant});
}

function granted(state, json, body) {
  const client = JSON.parse(Buffer.from(body.credential.response.clientDataJSON, 'base64url').toString('utf8'));
  assert.deepEqual([client.type, client.challenge], ['webauthn.get', state.challenge]);
  assert.equal(body.credential.id, state.credentialId);
  state.rows.unshift({id:grantId, ...body.grant, createdAt:'2026-12-04T09:00:00Z', expiresAt:'2027-12-04T09:00:00Z', revokedAt:'', active:true});
  return json({id:grantId}, 201);
}

async function grantWith(page, fields, words) {
  for (const [label, value] of Object.entries(fields)) await fill(page, label, value);
  await page.locator('form[data-console-action="workflow-grant"]').getByRole('button', {name:'Grant with your passkey', exact:true}).click();
  if (words) await page.locator('form[data-console-action="workflow-grant"] [data-console-error]').getByText(words, {exact:true}).waitFor();
}

const valid = {'GitHub repository (owner/name)':'Nimblesite/osprey', 'Workflow file':'.github/workflows/publish-packages.yml', 'Ref':'refs/heads/main', 'GitHub environment (optional)':'', 'Days valid':'365'};
const canonical = '{"environment":"","expiresDays":365,"refPattern":"refs/heads/main","repositoryFullName":"Nimblesite/osprey","repositoryId":"4242","workflowPath":".github/workflows/publish-packages.yml"}';

// Every malformed field is refused by the guest with the same guidance, and nothing is sent.
async function refusals(page, state) {
  for (const wrong of [{'GitHub repository (owner/name)':'osprey'}, {'GitHub repository (owner/name)':'a/b/c'}, {'Workflow file':'publish.yml'}, {'Workflow file':'.github/publish.yml'},
    {'Ref':'main'}, {'Ref':'heads/main'}]) {
    await grantWith(page, {...valid, ...wrong}, badGrant);
    assert.equal(state.posts.length, 0, JSON.stringify(wrong));
  }
}

const checkHostedWorkflows = browser => withHostedPage(browser, async ({page, website, api, failures}) => {
  const state = {posts:[], rows:[], answers:[], rpId:new URL(website).hostname};
  state.credentialId = await passkey(page, state.rpId);
  await routeApi(page, api, website, state);
  await open(page, website, '/packages/@osprey/fs/settings/', '@osprey/fs settings');
  assert.equal(await page.getByRole('heading', {name:'Release from GitHub Actions'}).count(), 0, 'an unbound package has no workflow grants');
  await open(page, website, '/packages/@osprey/json/settings/', '@osprey/json settings');
  await page.getByRole('heading', {name:'Release from GitHub Actions', exact:true}).waitFor();
  await page.getByText('No workflow can release this package yet.', {exact:true}).waitFor();
  assert.deepEqual([await page.getByLabel('Ref', {exact:true}).inputValue(), await page.getByLabel('Workflow file', {exact:true}).inputValue(),
    await page.getByLabel('Days valid', {exact:true}).inputValue()], ['refs/heads/main', '.github/workflows/release.yml', '365']);
  await refusals(page, state);
  // No enrolled passkey, a refused administrator and a passkey the authenticator does not hold each stop before any grant.
  state.answers.push('none', 403, 'unknown');
  await grantWith(page, valid, 'Enrol a passkey first: release this package once from its release page, which enrols one.');
  await grantWith(page, valid, 'Only the package administrator can grant a workflow, only for the bound repository, and only with their enrolled passkey.');
  await grantWith(page, valid, failed);
  assert.deepEqual(state.posts.map(p => [p.path, p.body]), Array(3).fill([grants + '/challenges', canonical]));
  // The enrolled passkey signs the exact grant; the page reloads listing it as active, with a Revoke control.
  await grantWith(page, {...valid, 'GitHub environment (optional)':'release'});
  await page.getByText('Nimblesite/osprey/.github/workflows/publish-packages.yml', {exact:true}).waitFor();
  const signed = JSON.parse(state.posts.at(-1).body);
  assert.equal(state.posts.at(-1).path, grants);
  assert.deepEqual(signed.grant, {...JSON.parse(canonical), environment:'release'});
  const row = page.locator('.console-grant').first();
  assert.match(await row.innerText(), /refs\/heads\/main · environment release · active until 2027-12-04T09:00:00Z/);
  await row.getByRole('button', {name:'Revoke', exact:true}).click();
  await page.locator('.console-grant').filter({hasText:'revoked'}).waitFor();
  assert.equal(state.posts.at(-1).path, `${grants}/${grantId}/revoke`);
  assert.equal(await page.locator('.console-grant').getByRole('button', {name:'Revoke'}).count(), 0, 'a revoked grant has no Revoke control');
  assert.deepEqual(failures, []);
  await page.close();
});

module.exports = { checkHostedWorkflows };
