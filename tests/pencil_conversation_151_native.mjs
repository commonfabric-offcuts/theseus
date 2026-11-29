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
const build = pencilBuild(['pencil-keys.mjs', 'pencil-conversation.mjs', 'inline-composer.mjs', 'sheet-dense.css', 'write-touch.css']);
const runs = [], captures = [];
let browser;

async function seed() {
  const facts = await control({ method: 'ready' });
  const api = new Api(facts.token, (path, init) => fetch(new URL(path, facts.origin),
    { ...init, headers: { ...init.headers, Origin: facts.origin } }));
  const { authority: { authority_id, authority_epoch } } = await api.bootstrap();
  const authority = { authority_id, authority_epoch };
  const { workspace } = await api.view('workspace', { workspace_id: 'w1' });
  const target = { workspace_id: 'w1' };
  const command = (kind, operation_id, version, args) => api.command({ v: 1, instance_id: facts.instance_id,
    operation_id, kind, target, expected: { authority, workspace_revision: version }, args });
  const agent = 'fixture-notebook-agent';
  const member = await command('workspace.member_set', '151-member', workspace.version, { actor_id: agent, present: true });
  assert.equal(member.status, 'committed');
  const coordinator = await command('workspace.coordinator_set', '151-coordinator', member.result.version, { actor_id: agent });
  assert.equal(coordinator.status, 'committed');
  const { conversation } = await api.view('conversation', target);
  assert.equal(conversation.coordinator.actor_id, agent);
  return { api, origin: facts.origin, topic: conversation.topic_id, instance: facts.instance_id };
}

async function verify(context, facts, run) {
  const page = await context.newPage();
  page.setDefaultTimeout(7000);
  page.on('pageerror', error => run.errors.push(error.message));
  const attempts = [];
  let loseAnswer = true, original;
  const writing = `Could we check the instrument logs for ${run.width} ${run.theme}?`;
  await page.route('**/api/command', async route => {
    const envelope = route.request().postDataJSON();
    if (envelope?.kind !== 'message.post') return route.continue();
    attempts.push(envelope);
    if (!loseAnswer) return route.continue();
    loseAnswer = false;
    const response = await route.fetch();
    original = await response.json();
    assert.equal(original.status, 'committed');
    await route.abort();
  });
  if (run.width === 1280 && run.theme === 'light') await page.addInitScript(() => {
    const write = Storage.prototype.setItem;
    Storage.prototype.setItem = function(key, value) {
      if (window.failPencilStorage && key.startsWith('["pencil-conversation",')) throw new DOMException('Storage is full', 'QuotaExceededError');
      return write.call(this, key, value);
    };
  });
  await page.goto(facts.origin + '/?topic=t1');
  await page.locator('body[data-ready=true]').waitFor();
  run.served = await verifyPencilBuild(page, build);
  const sheet = page.locator('#new-message-sheet');
  const field = sheet.locator('#inline-writing-body');
  const tab = name => sheet.getByRole('tab', { name, exact: true });
  const capture = async label => {
    const path = out + '/' + label + ' ' + run.width + ' ' + run.theme + '.png';
    await page.mouse.move(run.width - 3, 3);
    await page.screenshot({ path, animations: 'disabled' });
    captures.push({ label, path, width: run.width, theme: run.theme });
  };
  await page.locator('#new-message').click();
  await field.fill(writing);
  await field.evaluate(node => node.setSelectionRange(6, 11, 'backward'));
  await field.press('Alt+c');
  assert.equal(await tab('Conversation').getAttribute('aria-selected'), 'true');
  await page.keyboard.insertText('ç');
  assert.deepEqual(await field.evaluate(node => [node.value, node.selectionStart, node.selectionEnd, node.selectionDirection]),
    [writing, 6, 11, 'backward']);
  const tops = await sheet.getByRole('tab').evaluateAll(nodes => nodes.map(node => Math.round(node.getBoundingClientRect().top)));
  assert.equal(tops.length, 4);
  assert.equal(new Set(tops).size, 1, 'the mode strip stays on one row');
  if (run.width === 390) {
    const separate = await sheet.evaluate(node => {
      const tabs = node.querySelector('#inline-kind').getBoundingClientRect();
      const status = node.querySelector('.save-status').getBoundingClientRect();
      return status.top >= tabs.bottom;
    });
    assert.equal(separate, true, 'the save status sits below the mode strip');
  }
  await sheet.getByText('To Isolated wiring · Conversation', { exact: true }).waitFor();
  const send = sheet.getByRole('button', { name: 'Send', exact: true });
  await send.waitFor();
  await page.waitForFunction(() => !document.getElementById('inline-send').disabled);
  await field.evaluate(node => node.setSelectionRange(node.value.length, node.value.length));
  await capture('Writing to Conversation');
  if (run.width === 1280 && run.theme === 'light') {
    await page.evaluate(() => { window.failPencilStorage = true; });
    await field.press('Meta+Enter');
    await sheet.getByText('The post could not be saved for retry. Your draft is kept.', { exact: false }).waitFor();
    assert.equal(attempts.length, 0, 'storage must accept the operation before it is sent');
    assert.equal(await field.inputValue(), writing);
    await page.evaluate(() => { window.failPencilStorage = false; });
  }
  await field.press('Meta+Enter');
  await sheet.getByRole('button', { name: 'Retry send', exact: true }).waitFor();
  assert.equal(await field.inputValue(), writing, 'an uncertain post keeps the draft');
  assert.equal(attempts.length, 1);

  if (run.width === 390 && run.theme === 'light') {
    await page.reload();
    await page.locator('body[data-ready=true]').waitFor();
    await page.locator('#new-message').click();
    await field.press('Alt+c');
    await sheet.getByRole('button', { name: 'Retry send', exact: true }).waitFor();
    assert.equal(await field.inputValue(), writing);
  }
  const newer = run.width === 390 && run.theme === 'dark' ? 'A newer pencil draft, still to send.' : '';
  if (newer) await field.fill(newer);
  await sheet.getByRole('button', { name: 'Retry send', exact: true }).click();
  const open = sheet.getByRole('link', { name: 'Open in Conversation', exact: true });
  await open.waitFor();
  if (run.width === 390) assert.ok((await open.boundingBox()).height >= 44, 'the Conversation link has a full touch target');
  assert.equal(await sheet.locator('#inline-conversation-status').textContent(), 'Sent');
  assert.equal(attempts.length, 2);
  assert.deepEqual(attempts[0], attempts[1], 'retry uses the original operation and frozen request');
  const url = new URL(await open.getAttribute('href'), facts.origin);
  assert.equal(url.searchParams.get('topic'), facts.topic);
  assert.equal(url.searchParams.get('message'), original.result.message_id);
  assert.equal(url.searchParams.get('land'), 'dossier');
  const actual = await facts.api.view('topic_messages', { topic_id: facts.topic, limit: 30 });
  assert.deepEqual(actual.items.filter(row => row.body === writing).map(row => row.id), [original.result.message_id]);
  await capture('Conversation sent');
  if (run.width === 1280 && run.theme === 'dark') {
    await open.focus();
    await Promise.all([page.waitForURL(url => url.searchParams.get('topic') === facts.topic), page.keyboard.press('Enter')]);
  } else {
    await sheet.getByRole('button', { name: 'New question' }).focus();
    await page.keyboard.press('Enter');
    await field.waitFor();
    assert.equal(await field.inputValue(), newer, 'the retry consumes only the original draft');
  }
  if (run.width === 390 && run.theme === 'light') {
    let conversation = null;
    await page.route('**/api/view', route => {
      if (route.request().postDataJSON()?.name !== 'conversation') return route.continue();
      return route.fulfill({ json: { instance_id: facts.instance, conversation } });
    });
    const draft = 'Keep my draft if this destination is unavailable.';
    await field.fill(draft);
    for (const [record, words] of [
      [null, 'This outcome has no Conversation.'],
      [{ topic_id: facts.topic, coordinator: null }, 'This Conversation has no coordinator.'],
    ]) {
      conversation = record;
      await tab('Dossier').click();
      await tab('Conversation').click();
      await sheet.getByText(words, { exact: true }).waitFor();
      assert.equal(await send.isDisabled(), true);
      assert.equal(await field.inputValue(), draft);
    }
    assert.equal(attempts.length, 2);
  }
  assert.deepEqual(run.errors, []);
  run.operation = original.operation_id;
}

async function readerDuringConfirmation(facts) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(9000);
    const posts = [];
    let release, posted;
    const waiting = new Promise(resolve => { posted = resolve; });
    const gate = new Promise(resolve => { release = resolve; });
    await page.route('**/api/command', async route => {
      const envelope = route.request().postDataJSON();
      if (envelope?.kind !== 'message.post') return route.continue();
      posts.push(envelope);
      const response = await route.fetch();
      posted(await response.json());
      await gate;
      await route.fulfill({ response });
    });
    await page.goto(facts.origin + '/?topic=t1');
    await page.locator('body[data-ready=true]').waitFor();
    const sheet = page.locator('#new-message-sheet'), field = sheet.locator('#inline-writing-body');
    await page.locator('#new-message').click();
    const original = 'A draft whose confirmation arrives while Reader is open.';
    await field.fill(original);
    await page.waitForFunction(() => document.getElementById('inline-save-state').dataset.save === 'saved');
    await field.press('Alt+c');
    await page.waitForFunction(() => !document.getElementById('inline-send').disabled);
    await field.press('Meta+Enter');
    const receipt = await waiting;
    assert.equal(receipt.status, 'committed');
    await page.keyboard.press('Escape');
    await page.locator('#new-message-sheet[open]').waitFor({ state: 'hidden' });
    await page.locator('.message-card .message-preview .md-p:visible').first().hover({ position: { x: 20, y: 10 } });
    await page.keyboard.press('Enter');
    await page.locator('#reader[open]').waitFor();
    const kept = page.waitForResponse(response => {
      const data = response.request().postDataJSON();
      return data?.kind === 'draft.save' && data.args.body === '';
    });
    release();
    assert.equal((await (await kept).json()).status, 'committed');
    assert.equal(await page.locator('#reader[open]').isVisible(), true);
    await page.reload();
    await page.locator('body[data-ready=true]').waitFor();
    await page.locator('#new-message').click();
    assert.equal(await field.inputValue(), '');
    await field.press('Alt+c');
    await sheet.getByText('To Isolated wiring · Conversation', { exact: true }).waitFor();
    assert.equal(await sheet.getByRole('button', { name: 'Send', exact: true }).isDisabled(), true);
    assert.equal(posts.length, 1);
  } finally { await context.close(); }
}

try {
  const facts = await seed();
  browser = await chromium.launch({ executablePath: process.env.AIM_CHROME });
  for (const width of [390, 1280]) for (const theme of ['light', 'dark']) {
    const context = await browser.newContext({ viewport: { width, height: width === 390 ? 844 : 900 },
      colorScheme: theme, hasTouch: width === 390, reducedMotion: 'reduce' });
    const run = { width, theme, errors: [] };
    runs.push(run);
    try { await verify(context, facts, run); run.passed = true; }
    finally { await context.close(); }
  }
  await readerDuringConfirmation(facts);
  runs.push({ name: 'Reader open during confirmation and reload', passed: true });
} finally {
  try { if (browser) await browser.close(); }
  finally {
    fixture.stdin.end();
    const fixtureExit = await exit;
    await writeFile(out + '/results.json', JSON.stringify({ build, runs, captures, fixtureExit, fixtureErrors: errors() }, null, 2));
    assert.deepEqual(fixtureExit, { code: 0, signal: null });
    assert.equal(errors(), '');
  }
}
console.log(`${runs.length} Chrome Conversation runs passed, ${captures.length} previews written`);
