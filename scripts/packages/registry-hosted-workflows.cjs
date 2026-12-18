// "Release from GitHub Actions" in package settings [PACKAGE-HOSTED-PUBLISH-CI-GRANT]: the administrator names the
// workflow, signs the grant with a real WebAuthn assertion from Chromium's virtual authenticator, lists and revokes it.
// The guest validates every field before any request; the routed API asserts canonical bodies and CSRF.
const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { withHostedPage, open, fill } = require('./registry-browser-fixture.cjs');
const { virtualAuthenticator } = require('./registry-hosted-passkey.cjs');

const csrfToken = 'sha256:' + 'e'.repeat(64);
const pkg = '33333333-3333-4333-8333-333333333333';
const unbound = '44444444-4444-4444-8444-444444444444';
const org = '22222222-2222-4222-8222-222222222222';
const grantId = '66666666-6666-4666-8666-666666666666';
// Bound to the same repository as @osprey/json, so one signature can grant both; @osprey/synth is bound elsewhere.
const twin = '55555555-5555-4555-8555-555555555555';
const stranger = '77777777-7777-4777-8777-777777777777';
const grants = `/v1/packages/${pkg}/workflow-publishers`;
const quarantineClear = `/v1/packages/${pkg}/quarantine-clear`;
const badGrant = 'Check the workflow path (.github/workflows/<file>.yml), ref (refs/heads/<branch> or refs/tags/<prefix>*) and days (1 to 365).';
const notAdmin = 'Only the package administrator can grant a workflow, only for the bound repository, and only with their enrolled passkey.';
const clearDenied = 'Only the package administrator can clear an active quarantine, and only with their enrolled passkey.';
const failed = 'The passkey step was cancelled or failed. Try again.';
const b64u = bytes => Buffer.from(bytes).toString('base64url');

function account(publishesFrom = null, quarantineUntil = null) {
  const bound = {id:pkg, key:'@osprey/json', organizationId:org, epoch:1, nextOrdinal:1, bound:true, publishesFrom, quarantineUntil, repositoryId:'4242', branch:'main', subdirectory:'src/osprey/packages/json'};
  const twinPackage = {...bound, id:twin, key:'@osprey/graphics', subdirectory:'src/osprey/packages/graphics'};
  const strangerPackage = {...bound, id:stranger, key:'@osprey/synth', publishesFrom:null, repositoryId:'9999', subdirectory:'src/synth'};
  return {organizations:[{id:org, handle:'osprey', name:'Osprey'}], packages:[bound, twinPackage, strangerPackage,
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
    if (path === '/v1/account') return json(account(state.publishesFrom, state.quarantineUntil));
    if (path === '/v1/packages' || path === '/v1/invitations') return json(path === '/v1/packages' ? {packages:[]} : {invitations:[]});
    if (path.endsWith('/repository-candidates')) return json({repositories:[{id:'4242', fullName:'Nimblesite/osprey', defaultBranch:'main', private:false}]});
    if (path.endsWith('/branches')) return json({defaultBranch:'main', branches:['main']});
    if (path.endsWith('/manifest-preview')) return json({commit:'0'.repeat(40), name:'@osprey/json', license:'MIT', summary:'JSON', keywords:['json']});
    if (path.endsWith('/source-resolutions')) return json({commit:'0'.repeat(40), message:'Ready', author:'Ada', date:'2026-12-04'});
    if (path === grants && request.method() === 'GET') return json({workflows:state.rows});
    if (path === grants + '/challenges') return challenge(state, json, JSON.parse(request.postData()));
    if (path === grants) return granted(state, json, JSON.parse(request.postData()));
    if (path === `${grants}/${grantId}/revoke`) { state.rows[0] = {...state.rows[0], active:false, revokedAt:'2026-12-04T10:00:00Z'}; return json({id:grantId}); }
    if (path === quarantineClear + '/challenges') return quarantineChallenge(state, json, JSON.parse(request.postData()));
    if (path === quarantineClear) return cleared(state, json, JSON.parse(request.postData()));
    return json({code:'not-found'}, 404);
  });
}

function challenge(state, json, grant) {
  state.challenge = b64u(randomBytes(32));
  const allow = state.answers.shift() ?? 'known';
  if (allow === 403) return json({code:'ci.grant-denied', status:403}, 403);
  const allowCredentials = allow === 'none' ? [] : [{type:'public-key', id:allow === 'known' ? state.credentialId : b64u(randomBytes(16))}];
  // The API names the bound repository as GitHub spells it; the request never carries a name.
  assert.equal(grant.repositoryFullName, undefined);
  return json({publicKey:{challenge:state.challenge, rpId:state.rpId, allowCredentials, userVerification:'required', timeout:3000}, grant:{...grant, repositoryFullName:'Nimblesite/osprey'}});
}

function granted(state, json, body) {
  const client = JSON.parse(Buffer.from(body.credential.response.clientDataJSON, 'base64url').toString('utf8'));
  assert.deepEqual([client.type, client.challenge], ['webauthn.get', state.challenge]);
  assert.equal(body.credential.id, state.credentialId);
  state.rows.unshift({id:grantId, ...body.grant, createdAt:'2026-12-04T09:00:00Z', expiresAt:'2027-12-04T09:00:00Z', revokedAt:'', active:true});
  return json({id:grantId, repositoryFullName:body.grant.repositoryFullName, workflowPath:body.grant.workflowPath, refPattern:body.grant.refPattern, environment:body.grant.environment}, 201);
}

function quarantineChallenge(state, json, body) {
  state.challenge = b64u(randomBytes(32));
  const allow = state.answers.shift() ?? 'known';
  if (allow === 403) return json({code:'ci.grant-denied', status:403}, 403);
  return json({publicKey:{challenge:state.challenge, rpId:state.rpId, allowCredentials:[{type:'public-key', id:state.credentialId}], userVerification:'required', timeout:3000}, quarantineClear:{reason:body.reason}});
}

function cleared(state, json, body) {
  const client = JSON.parse(Buffer.from(body.credential.response.clientDataJSON, 'base64url').toString('utf8'));
  assert.deepEqual([client.type, client.challenge], ['webauthn.get', state.challenge]);
  assert.equal(body.credential.id, state.credentialId);
  assert.equal(body.reason, 'verified migration');
  state.quarantineUntil = null;
  return json({id:grantId}, 200);
}

// #124: quarantined package settings offer a passkey-signed early clear; 403 explains quarantine clear, and a signed clear lands on release.
async function quarantineClearJourney(page, website, state) {
  state.quarantineUntil = '2026-12-20T09:00:00Z';
  await open(page, website, '/packages/@osprey/json/settings/', '@osprey/json settings');
  await page.getByText('The source repository changed, so releases are paused until 2026-12-20T09:00:00Z UTC. Request this release after then.', {exact:true}).waitFor();
  await page.locator('details summary', {hasText:'End quarantine early (passkey required)'}).click();
  const clearForm = page.locator('form[data-console-action="quarantine-clear"]');
  const sentBefore = state.posts.length;
  await fill(page, 'Reason', '   ');
  await clearForm.getByRole('button', {name:'Clear quarantine with passkey', exact:true}).click();
  await clearForm.locator('[data-console-error]').getByText('Give a short reason for clearing the quarantine (1 to 500 characters).', {exact:true}).waitFor();
  assert.equal(state.posts.length, sentBefore, 'blank quarantine clear reason must not POST');
  state.answers.push(403);
  await fill(page, 'Reason', 'verified migration');
  await clearForm.getByRole('button', {name:'Clear quarantine with passkey', exact:true}).click();
  await clearForm.locator('[data-console-error]').getByText(clearDenied, {exact:true}).waitFor();
  await clearForm.getByRole('button', {name:'Clear quarantine with passkey', exact:true}).click();
  await page.waitForURL(website + '/packages/@osprey/json/release/');
  await page.locator('.console-flash[role=status]').getByText('Quarantine cleared and recorded in the audit log.', {exact:true}).waitFor();
  assert.deepEqual(state.posts.slice(-2).map(p => p.path), [quarantineClear + '/challenges', quarantineClear]);
  assert.equal(state.quarantineUntil, null);
}

async function grantWith(page, fields, words) {
  for (const [label, value] of Object.entries(fields)) await fill(page, label, value);
  await page.locator('form[data-console-action="workflow-grant"]').getByRole('button', {name:'Grant with your passkey', exact:true}).click();
  if (words) await page.locator('form[data-console-action="workflow-grant"] [data-console-error]').getByText(words, {exact:true}).waitFor();
}

const valid = {'Workflow file':'.github/workflows/publish-packages.yml', 'Ref':'refs/heads/main', 'GitHub environment (optional)':'', 'Days valid':'365'};
const requestFor = ids => JSON.stringify({environment:'', expiresDays:365, packageIds:ids, refPattern:'refs/heads/main', repositoryId:'4242', workflowPath:'.github/workflows/publish-packages.yml'});
// The box is ticked by default: the grant covers this package and its repository's other package.
const canonical = requestFor([pkg, twin]);
const every = 'Also grant the 1 other package bound to this repository: @osprey/graphics';

// Native constraint failures (empty required fields, out-of-range days) must show visible inline errors,
// sync aria-invalid, send nothing, and clear once the visitor fixes the field.
async function constraintRefusals(page, state) {
  const cases = [
    ['Workflow file', 'workflow-path', ''],
    ['Ref', 'workflow-ref', ''],
    ['Days valid', 'workflow-days', ''],
    ['Days valid', 'workflow-days', '0'],
    ['Days valid', 'workflow-days', '366'],
  ];
  for (const [label, id, value] of cases) {
    await grantWith(page, {...valid, [label]:value});
    const error = page.locator(`#${id}-error`);
    await error.waitFor({state:'visible', timeout:2000});
    assert.ok((await error.textContent()).trim().length > 0, `${id} should show a validation message for ${JSON.stringify(value)}`);
    assert.equal(await page.locator(`#${id}`).getAttribute('aria-invalid'), 'true', `${id} should be aria-invalid`);
    assert.equal(state.posts.length, 0, `${id}=${value} must not POST`);
    await fill(page, label, valid[label]);
    assert.equal((await error.textContent()).trim(), '', `${id} error should clear once valid`);
    assert.equal(await page.locator(`#${id}`).getAttribute('aria-invalid'), 'false', `${id} aria-invalid should clear`);
  }
  await grantWith(page, {...valid, 'Workflow file':'', 'Ref':''});
  for (const id of ['workflow-path', 'workflow-ref']) {
    await page.locator(`#${id}-error`).waitFor({state:'visible', timeout:2000});
    assert.equal(await page.locator(`#${id}`).getAttribute('aria-invalid'), 'true', `${id} invalid in multi-field submit`);
  }
  assert.equal(state.posts.length, 0, 'multi-field invalid submit must not POST');
  // Editing an invalid field into a different constraint failure updates its message live; blurring an emptied field flags it.
  await grantWith(page, {...valid, 'Days valid':'0'});
  const lowMessage = (await page.locator('#workflow-days-error').textContent()).trim();
  await fill(page, 'Days valid', '366');
  const highMessage = (await page.locator('#workflow-days-error').textContent()).trim();
  assert.ok(highMessage.length > 0 && highMessage !== lowMessage, `expected updated message for 366, got ${JSON.stringify(highMessage)}`);
  await fill(page, 'Days valid', valid['Days valid']);
  await fill(page, 'Workflow file', '');
  await page.locator('#workflow-path').blur();
  await page.locator('#workflow-path-error').waitFor({state:'visible', timeout:2000});
  assert.equal(await page.locator('#workflow-path').getAttribute('aria-invalid'), 'true', 'blurring emptied required field sets aria-invalid');
  await fill(page, 'Workflow file', valid['Workflow file']);
  assert.equal((await page.locator('#workflow-path-error').textContent()).trim(), '', 'fixing blurred field clears error');
}

// Every malformed field is refused by the guest with the same guidance, and nothing is sent.
async function refusals(page, state) {
  await constraintRefusals(page, state);
  for (const wrong of [{'Workflow file':'publish.yml'}, {'Workflow file':'.github/publish.yml'},
    {'Ref':'main'}, {'Ref':'heads/main'}]) {
    await grantWith(page, {...valid, ...wrong}, badGrant);
    assert.equal(state.posts.length, 0, JSON.stringify(wrong));
  }
}

// Once the repository's packages publish from one workflow, the form opens with it filled in: granting is the passkey alone.
// Another workflow sends nothing until the administrator ticks that it is meant.
async function usualWorkflow(page, website, state) {
  state.publishesFrom = {workflowPath:'.github/workflows/publish-packages.yml', refPattern:'refs/heads/main', environment:'registry-release'};
  const sent = state.posts.length;
  await open(page, website, '/packages/@osprey/json/settings/', '@osprey/json settings');
  for (const [label, value] of [['Workflow file', state.publishesFrom.workflowPath], ['Ref', 'refs/heads/main'], ['GitHub environment (optional)', 'registry-release'], ['Days valid', '365']])
    assert.equal(await page.getByLabel(label, {exact:true}).inputValue(), value, `${label} is filled in`);
  const different = page.getByLabel('Grant a different workflow from the one this repository\'s packages release from', {exact:true});
  assert.equal(await different.isChecked(), false);
  const refusal = 'This repository\'s packages release from .github/workflows/publish-packages.yml on refs/heads/main in environment registry-release. Use those values, or tick the box to grant a different workflow.';
  for (const wrong of [{'Workflow file':'.github/workflows/release.yml'}, {'GitHub environment (optional)':''}]) {
    await grantWith(page, wrong, refusal);
    await fill(page, 'Workflow file', state.publishesFrom.workflowPath);
    await fill(page, 'GitHub environment (optional)', 'registry-release');
  }
  assert.equal(state.posts.length, sent, 'a differing grant sends nothing');
  state.answers.push(403);
  await grantWith(page, {}, notAdmin);
  assert.equal(state.posts.at(-1).body, canonical.replace('"environment":""', '"environment":"registry-release"'));
  state.answers.push(403);
  await different.check();
  await grantWith(page, {'Workflow file':'.github/workflows/release.yml'}, notAdmin);
  assert.equal(JSON.parse(state.posts.at(-1).body).workflowPath, '.github/workflows/release.yml');
}

const checkHostedWorkflows = browser => withHostedPage(browser, async ({page, website, api, failures}) => {
  const state = {posts:[], rows:[], answers:[], rpId:new URL(website).hostname};
  state.credentialId = (await virtualAuthenticator(page, state.rpId, org)).credentialId;
  await routeApi(page, api, website, state);
  await open(page, website, '/packages/@osprey/fs/settings/', '@osprey/fs settings');
  assert.equal(await page.getByRole('heading', {name:'Release from GitHub Actions'}).count(), 0, 'an unbound package has no workflow grants');
  await open(page, website, '/packages/@osprey/json/settings/', '@osprey/json settings');
  await page.getByRole('heading', {name:'Release from GitHub Actions', exact:true}).waitFor();
  await page.getByText('No workflow can release this package yet.', {exact:true}).waitFor();
  assert.deepEqual([await page.getByLabel('Ref', {exact:true}).inputValue(), await page.getByLabel('Workflow file', {exact:true}).inputValue(),
    await page.getByLabel('Days valid', {exact:true}).inputValue()], ['refs/heads/main', '', '365']);
  assert.equal(await page.getByLabel(every, {exact:true}).isChecked(), true, 'the repository\'s other packages are granted by default');
  assert.equal(await page.getByText('@osprey/synth').count(), 0, 'a package bound to another repository is never offered');
  await refusals(page, state);
  // No enrolled passkey, a refused administrator and a passkey the authenticator does not hold each stop before any grant.
  state.answers.push('none', 403, 'unknown');
  await grantWith(page, valid, 'Enrol a passkey first: release this package once from its release page, which enrols one.');
  await grantWith(page, valid, notAdmin);
  await grantWith(page, valid, failed);
  assert.deepEqual(state.posts.map(p => [p.path, p.body]), Array(3).fill([grants + '/challenges', canonical]));
  // The enrolled passkey signs the exact grant; the page reloads listing it as active, with a Revoke control.
  await grantWith(page, {...valid, 'GitHub environment (optional)':'release'});
  await page.getByText('Nimblesite/osprey/.github/workflows/publish-packages.yml', {exact:true}).waitFor();
  // The reloaded page says what happened, once: the confirmation is a status line, not a silent reload.
  await page.locator('.console-flash[role=status]').getByText('Workflow granted: Nimblesite/osprey/.github/workflows/publish-packages.yml on refs/heads/main (environment release).', {exact:true}).waitFor();
  const signed = JSON.parse(state.posts.at(-1).body);
  assert.equal(state.posts.at(-1).path, grants);
  assert.deepEqual(signed.grant, {...JSON.parse(canonical), environment:'release', repositoryFullName:'Nimblesite/osprey'});
  assert.equal(await page.getByLabel('GitHub repository (owner/name)').count(), 0, 'the repository is the bound one, never typed');
  const row = page.locator('.console-grant').first();
  assert.match(await row.innerText(), /refs\/heads\/main · environment release · active until 2027-12-04T09:00:00Z/);
  await row.getByRole('button', {name:'Revoke', exact:true}).click();
  await page.locator('.console-grant').filter({hasText:'revoked'}).waitFor();
  await page.locator('.console-flash[role=status]').getByText('Workflow grant revoked.', {exact:true}).waitFor();
  assert.equal(await page.locator('.console-flash').count(), 1, 'each confirmation replaces the last, shown once');
  assert.equal(state.posts.at(-1).path, `${grants}/${grantId}/revoke`);
  assert.equal(await page.locator('.console-grant').getByRole('button', {name:'Revoke'}).count(), 0, 'a revoked grant has no Revoke control');
  // Unticked, the grant covers this package alone.
  state.answers.push(403);
  await page.getByLabel(every, {exact:true}).uncheck();
  await grantWith(page, valid, notAdmin);
  assert.deepEqual([state.posts.at(-1).path, state.posts.at(-1).body], [grants + '/challenges', requestFor([pkg])]);
  // The settings page of the package bound elsewhere offers no other package.
  await open(page, website, '/packages/@osprey/synth/settings/', '@osprey/synth settings');
  await page.getByRole('heading', {name:'Release from GitHub Actions', exact:true}).waitFor();
  assert.equal(await page.locator('input[name="everyPackage"]').count(), 0, 'no other package shares its repository');
  await usualWorkflow(page, website, state);
  await quarantineClearJourney(page, website, state);
  assert.deepEqual(failures, []);
  await page.close();
});

module.exports = { checkHostedWorkflows };
