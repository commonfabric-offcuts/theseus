import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { Api } from '../web/api.mjs';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const { chromium } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const out = process.argv[2];
await mkdir(out, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness']);
const { control, exit, errors } = fixtureControl(fixture);
const build = pencilBuild(['app.mjs', 'outcome-pencil.mjs', 'outcome-purpose.mjs', 'topic-navigation.mjs']);
const runs = [];
let browser;

async function seed() {
  const facts = await control({ method: 'ready' });
  const api = new Api(facts.token, (path, init) => fetch(new URL(path, facts.origin),
    { ...init, headers: { ...init.headers, Origin: facts.origin } }));
  const { authority: { authority_id, authority_epoch } } = await api.bootstrap();
  const target = { workspace_id: 'w1' };
  const { workspace } = await api.view('workspace', target);
  const command = (kind, version, args) => api.command({ v: 1, instance_id: facts.instance_id, operation_id: kind + '-152-recovery',
    kind, target, expected: { authority: { authority_id, authority_epoch }, workspace_revision: version }, args });
  const member = await command('workspace.member_set', workspace.version, { actor_id: facts.agent, present: true });
  const coordinator = await command('workspace.coordinator_set', member.result.version, { actor_id: facts.agent });
  assert.equal(coordinator.status, 'committed');
  return { ...facts, api, topic: workspace.conversation_id };
}

const routeOf = page => new URL(page.url()).searchParams;
const pencil = page => page.getByRole('button', { name: 'New message', exact: true });
const sheet = page => page.locator('#new-message-sheet');
const writing = page => sheet(page).locator('#inline-writing-body');
const saveLine = page => sheet(page).locator('#inline-save-state');
const draftState = ({ api, topic }) => api.view('editor_state', { source_ref: { kind: 'topic', id: topic }, topic_id: topic });

async function openOutcome(context, facts, run) {
  const page = await context.newPage();
  page.setDefaultTimeout(8500);
  page.on('pageerror', error => run.errors.push(error.message));
  await page.addInitScript(() => {
    const transaction = IDBDatabase.prototype.transaction;
    IDBDatabase.prototype.transaction = function(stores, mode, options) {
      if (window.failOutcomeJournal && this.name === 'aim-next-pending' && mode === 'readwrite')
        throw new DOMException('Local journal is unavailable', 'QuotaExceededError');
      return transaction.call(this, stores, mode, options);
    };
  });
  await page.goto(facts.origin + '/?workspace=w1');
  await page.locator('body[data-ready=true]').waitFor();
  run.served = await verifyPencilBuild(page, build);
  return page;
}

async function openWriting(page) {
  await pencil(page).click();
  await page.waitForFunction(() => document.getElementById('inline-writing-body').readOnly === false);
  return writing(page);
}

async function closePencil(page) {
  await page.keyboard.press('Escape');
  await page.locator('#new-message-sheet[open]').waitFor({ state: 'hidden' });
}

async function refusedReload(page) {
  let settle;
  const prompt = new Promise(resolve => { settle = resolve; });
  page.once('dialog', async dialog => {
    await dialog.dismiss();
    settle(dialog.type());
  });
  await page.evaluate(() => setTimeout(() => location.reload(), 0));
  assert.equal(await Promise.race([prompt, new Promise((_, reject) => setTimeout(() => reject(Error('Missing beforeunload guard')), 4500))]),
    'beforeunload');
  assert.equal(routeOf(page).get('workspace'), 'w1');
}

async function unsafeWriting(context, facts, run) {
  const page = await openOutcome(context, facts, run);
  const field = await openWriting(page);
  const body = 'Writing that only this outcome pencil holds.';
  await page.evaluate(() => { window.failOutcomeJournal = true; });
  await field.fill(body);
  await saveLine(page).getByText('Recovery copy unavailable', { exact: false }).waitFor();
  await closePencil(page);
  await page.locator('.outcome-topic-card[data-topic-id=t1]').click();
  await page.locator('#topic-navigation-status').getByText(/some writing or image bytes could not be saved/).waitFor();
  assert.equal(routeOf(page).get('workspace'), 'w1');
  await refusedReload(page);
  const reopened = await openWriting(page);
  assert.equal(await reopened.inputValue(), body);
  await page.evaluate(() => { window.failOutcomeJournal = false; });
  await reopened.fill(body + ' Ready.');
  await page.waitForFunction(() => document.getElementById('inline-save-state').dataset.save === 'saved');
  assert.equal((await draftState(facts)).draft.body, body + ' Ready.');
  await closePencil(page);
  await page.locator('.outcome-topic-card[data-topic-id=t1]').click();
  await page.waitForURL(url => url.searchParams.get('topic') === 't1');
}

async function unsafeImage(context, facts, run) {
  const page = await openOutcome(context, facts, run);
  const field = await openWriting(page);
  await page.evaluate(() => { window.failOutcomeJournal = true; });
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR4nGNgAAIAAAUAAXpeqz8AAAAASUVORK5CYII=', 'base64');
  await field.evaluate((node, bytes) => {
    const data = new DataTransfer();
    data.items.add(new File([Uint8Array.from(bytes)], 'held-image.png', { type: 'image/png' }));
    node.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: data }));
  }, [...png]);
  await sheet(page).getByText(/held-image[.]png · Bytes not saved on this device/).waitFor();
  await closePencil(page);
  await page.locator('.outcome-topic-card[data-topic-id=t1]').click();
  await page.locator('#topic-navigation-status').getByText(/image bytes could not be saved|finish, retry, or remove the selected image/).waitFor();
  assert.equal(routeOf(page).get('workspace'), 'w1');
  await refusedReload(page);
  await openWriting(page);
  await sheet(page).getByText(/held-image[.]png · Bytes not saved on this device/).waitFor();
}

async function conflict(context, facts, run) {
  const page = await openOutcome(context, facts, run);
  const field = await openWriting(page);
  const other = await context.newPage();
  await other.goto(facts.origin + '/?topic=' + encodeURIComponent(facts.topic));
  await other.locator('body[data-ready=true]').waitFor();
  await pencil(other).click();
  const remote = 'A newer version saved from the Conversation topic.';
  const local = 'An older revision changed in the outcome pencil.';
  await writing(other).fill(remote);
  await other.waitForFunction(() => document.getElementById('inline-save-state').dataset.save === 'saved');
  assert.equal((await draftState(facts)).draft.body, remote);
  await page.bringToFront();
  await field.fill(local);
  await saveLine(page).getByText('another version needs review', { exact: false }).waitFor();
  await sheet(page).getByRole('button', { name: 'Check recovery', exact: true }).click();
  const review = page.locator('#version-review[open]');
  await review.getByText(remote, { exact: true }).first().waitFor();
  await review.getByText(local, { exact: true }).first().waitFor();
  assert.equal((await draftState(facts)).draft.body, remote);
  await page.keyboard.press('Escape');
  assert.equal(await field.inputValue(), local);
}

async function purpose(context, facts, run) {
  const page = await openOutcome(context, facts, run);
  for (const [index, purpose] of ['Track the station logs in one place.', 'Track the station logs and shared checks.'].entries()) {
    await page.getByRole('button', { name: index ? 'Edit purpose' : 'Add a purpose', exact: true }).click();
    const purposeInput = page.getByRole('textbox', { name: 'Purpose of this outcome' });
    await purposeInput.fill(purpose);
    await purposeInput.press('Alt+c');
    assert.equal(await sheet(page).isVisible(), false);
    await purposeInput.press('Enter');
    await pencil(page).click();
    await sheet(page).getByRole('tab', { name: 'Dossier', exact: true, selected: true }).waitFor();
    await page.waitForFunction(words => document.getElementById('topic-description').textContent === words, purpose);
    assert.equal((await facts.api.view('workspace', { workspace_id: 'w1' })).workspace.purpose, purpose);
    await closePencil(page);
  }
}

try {
  const facts = await seed();
  browser = await chromium.launch({ executablePath: process.env.AIM_CHROME });
  for (const scenario of [unsafeWriting, unsafeImage, conflict, purpose]) {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const run = { name: scenario.name, errors: [] };
    runs.push(run);
    try { await scenario(context, facts, run); assert.deepEqual(run.errors, []); run.passed = true; }
    finally { await context.close(); }
  }
} finally {
  try { if (browser) await browser.close(); }
  finally {
    fixture.stdin.end();
    const fixtureExit = await exit;
    await writeFile(out + '/results.json', JSON.stringify({ build, runs, fixtureExit, fixtureErrors: errors() }, null, 2));
    assert.deepEqual(fixtureExit, { code: 0, signal: null });
    assert.equal(errors(), '');
  }
}
console.log(runs.length + ' Chrome outcome pencil recovery runs passed');
