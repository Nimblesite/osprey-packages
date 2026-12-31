// [PACKAGE-HOSTED-ROUTES-CONSOLE-CONTROLS] on the release page, in Chromium: named groups, the commit format before
// validation, a refusal on the field it is about, and a button that says why it is off.
const assert = require('node:assert/strict');

const commitFormat = 'Commit: all 40 hexadecimal characters of its hash (0–9, a–f). Tag or branch: a valid Git ref.';
const untilRegistry = name => `Once pressed, ${name} stays unavailable until the registry answers.`;
const enabled = {shown:false, opacity:'1', cursor:'pointer'};
const off = {shown:true, opacity:'0.55', cursor:'not-allowed'};

// What the button `name` and the reason that describes it look like before, while and after it is turned off,
// the way the bridge turns a working button off.
function offStates(name) {
  const button = [...document.querySelectorAll('button')].find(node => node.textContent.trim() === name);
  const reason = document.getElementById(button.getAttribute('aria-describedby'));
  const seen = () => ({shown: reason.getClientRects().length > 0, opacity: getComputedStyle(button).opacity, cursor: getComputedStyle(button).cursor});
  const before = seen();
  button.disabled = true;
  const during = seen();
  button.disabled = false;
  return {before, during, after: seen(), reason: reason.textContent, beside: button.nextElementSibling === reason};
}

async function offButtonSaysWhy(page, name) {
  assert.deepEqual(await page.evaluate(offStates, name), {before:enabled, during:off, after:enabled, reason:untilRegistry(name), beside:true}, name);
}

const errorIds = locator => locator.evaluateAll(nodes => nodes.map(node => node.id).join());

// The panel's commit group is named and described by the form's one error line; its button says why it is off.
async function checkReleasePanel(page) {
  const group = page.getByRole('group', {name:'Commit to release', exact:true});
  assert.equal(await group.getAttribute('aria-describedby'), 'release-error');
  assert.equal(await errorIds(page.locator('form[data-console-action="release"] [data-console-error]')), 'release-error');
  await offButtonSaysWhy(page, 'Request release');
}

// The modal's source group is named, and the commit format shows before anything is typed or refused; an empty
// source is then flagged on its field.
async function checkSourceModal(dialog) {
  const field = dialog.getByLabel('Source value', {exact:true});
  assert.equal(await dialog.getByRole('group', {name:'Source', exact:true}).getAttribute('aria-describedby'), 'source-hint');
  assert.equal(await field.inputValue(), '');
  assert.equal(await field.getAttribute('aria-describedby'), 'source-reference-hint source-reference-error');
  assert.equal(await dialog.locator('#source-reference-hint').isVisible(), true);
  assert.equal(await dialog.locator('#source-reference-hint').innerText(), commitFormat);
  assert.equal(await dialog.locator('#source-reference-error').isVisible(), false, 'no error before validation');
  await offButtonSaysWhy(dialog.page(), 'Use this commit');
  await dialog.getByRole('button', {name:'Use this commit', exact:true}).click();
  assert.equal(await field.getAttribute('aria-invalid'), 'true', 'an empty source is flagged on its field');
  assert.notEqual(await dialog.locator('#source-reference-error').innerText(), '');
}

// A refused source is said on the error line that Source value names, the modal form's only one, and stays there
// when focus leaves a field the browser had flagged earlier; the field is marked invalid for as long as it shows.
async function refusalOnField(dialog, words) {
  assert.equal(await errorIds(dialog.locator('[data-console-error]')), 'source-reference-error');
  const field = dialog.getByLabel('Source value', {exact:true});
  assert.equal(await dialog.locator('#source-reference-error').innerText(), words);
  assert.equal(await field.getAttribute('aria-invalid'), 'true', 'a refused field is marked invalid');
  await field.focus();
  await dialog.page().keyboard.press('Tab');
  assert.equal(await dialog.locator('#source-reference-error').innerText(), words, 'the refusal outlives leaving its field');
  assert.equal(await field.getAttribute('aria-invalid'), 'true', 'and the field stays marked invalid');
}

module.exports = { checkReleasePanel, checkSourceModal, refusalOnField };
