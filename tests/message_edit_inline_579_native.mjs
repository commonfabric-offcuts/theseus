import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { fixtureControl } from './fixture_control.mjs';

const [out, only = '.*'] = process.argv.slice(2);
const { chromium } = await import(pathToFileURL(join(process.env.AIM_PLAYWRIGHT_CORE, 'index.mjs')));
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit } = fixtureControl(fixture);
const observations = [];
let browser;

async function committed(request) {
  const answer = await control(request);
  assert.equal(answer.status, 'committed', JSON.stringify(answer));
  return answer.result;
}

async function holdCommand(page, kind) {
  const resume = Promise.withResolvers();
  let intercepted = false;
  await page.route('**/api/command', async route => {
    if (intercepted || route.request().postDataJSON()?.kind !== kind) return route.continue();
    intercepted = true;
    await resume.promise;
    await route.continue();
  });
  const sent = page.waitForRequest(request => new URL(request.url()).pathname === '/api/command' &&
    request.postDataJSON()?.kind === kind);
  sent.catch(() => {});
  return { sent, release: resume.resolve };
}

async function check({ origin, actor, agent }, width, look) {
  const key = width + '-' + look, topic = 'message-edit-' + key;
  const context = await browser.newContext({
    viewport: { width, height: 930 }, hasTouch: width === 390, isMobile: width === 390,
    colorScheme: look === 'paper' ? 'light' : 'dark', reducedMotion: 'reduce',
  });
  await context.addInitScript(look => localStorage.setItem('theseus-look', look), look);
  const page = await context.newPage();
  page.setDefaultTimeout(6500);
  const errors = [], reads = [], edits = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', request => {
    const url = new URL(request.url());
    if (request.method() !== 'POST') return;
    if (url.pathname === '/api/view') reads.push(request.postDataJSON()?.name);
    if (url.pathname === '/api/command' && request.postDataJSON()?.kind === 'message.edit') edits.push(request.postDataJSON());
  });
  try {
    await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Editing a planning note' }] });
    const { message_id: root } = await committed({
      method: 'agent_message', sender: agent, operation_id: topic + '-root', topic_id: topic, join: true,
      whole_topic: true, read: true, body: 'What should we bring to the afternoon session?',
      post_args: { divergence_reason: 'A planning dossier for the editing fixture.' },
    });
    await committed({
      method: 'stack_act', kind: 'stack.cover', sender: agent, message_id: root,
      operation_id: topic + '-cover', args: { nature: 'Tracking', stands: 'The session is on Friday.' },
    });
    await committed({
      method: 'agent_message', sender: agent, operation_id: topic + '-earlier', topic_id: topic,
      reply_to: root, reply_without_quote: 'Earlier planning context for this fixture.',
      body: 'Bring whatever is ready to share.', read: true,
    });
    const { message_id: other } = await committed({
      method: 'agent_message', sender: agent, operation_id: topic + '-separate', topic_id: topic,
      join: true, whole_topic: true, read: true, body: 'A separate message for the newer reply.',
      post_args: { divergence_reason: 'A separate reply composer for the focus check.' },
    });

    await page.goto(origin + '/?topic=' + topic);
    await page.locator('body[data-ready=true]').waitFor();
    await page.waitForFunction(() => !document.querySelector('#messages').inert);
    const press = locator => width === 390 ? locator.tap() : locator.click();
    await press(page.locator('.message-card[data-id="' + root + '"] > .message-preview'));
    const writing = page.locator('#reply-' + root + '-writing-body');
    const original = 'Thanks for the update.';
    await writing.fill(original);
    await page.locator('#reply-' + root + '-send .send-word').getByText('Tell', { exact: true }).waitFor();
    const sentResponse = page.waitForResponse(reply => {
      try { return reply.request().postDataJSON()?.kind === 'message.send'; } catch { return false; }
    });
    await press(page.locator('#reply-' + root + '-send'));
    const sent = await (await sentResponse).json();
    assert.equal(sent.status, 'committed');
    const id = sent.result.message_id;
    const card = page.locator('#messages .message-card[data-id="' + id + '"]');
    const foldedWords = card.locator('.folded-words');
    const preview = card.locator(':scope > .message-preview');
    const field = card.locator('.message-edit-in-card .message-edit-field');
    const save = card.getByRole('button', { name: 'Done' });
    const cancel = card.getByRole('button', { name: 'Cancel' });

    const openEdit = async words => {
      const readFrom = reads.length;
      await words.click({ button: 'right' });
      await page.getByRole('menuitem', { name: 'Edit', exact: true }).click();
      await field.waitFor();
      assert.equal(await page.locator('#reader').evaluate(reader => reader.open), false);
      assert.equal(await field.evaluate(node => node === document.activeElement), true);
      assert.equal(reads.slice(readFrom).filter(name => name === 'source').length, 0, 'loaded words need no source request');
    };
    await foldedWords.or(preview).filter({ visible: true }).first().waitFor();
    const sentFolded = await foldedWords.isVisible();
    await openEdit(sentFolded ? foldedWords : preview);
    assert.equal(await field.evaluate(el => el.value), original);
    await field.fill('Text that stays after Escape');
    await field.press('Escape');
    await field.waitFor({ state: 'detached' });
    assert.equal(await card.evaluate(node => node === document.activeElement), true);
    assert.equal(await preview.textContent(), original);

    if (!await foldedWords.isVisible()) {
      await card.hover();
      await press(page.getByRole('button', { name: 'More for this message', exact: true }));
      await press(page.getByRole('menuitem', { name: 'Fold', exact: true }));
      await foldedWords.waitFor();
    }
    await openEdit(foldedWords);
    assert.equal(await field.evaluate(el => el.value), 'Text that stays after Escape');
    if (width === 390) {
      assert.ok((await save.boundingBox()).height >= 44);
      assert.ok((await cancel.boundingBox()).height >= 44);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth === innerWidth), true);
    }
    const changed = 'I will bring annotated notes.';
    await field.fill(changed);
    await page.screenshot({ path: join(out, key + '-editing.png') });
    await field.press('Meta+Enter');
    await field.waitFor({ state: 'detached' });
    await card.getByText(changed, { exact: true }).waitFor();
    await card.getByText('Edited', { exact: false }).first().waitFor();
    const source = () => control({ method: 'agent_view', actor, name: 'source', args: { source_ref: { kind: 'message', id } } });
    assert.equal((await source()).revision, 2);
    assert.equal(edits.length, 1, 'one operation saves the new revision');
    assert.equal(await card.evaluate(node => node === document.activeElement), true);

    await openEdit(preview);
    await field.fill('Words from this field');
    await committed({ method: 'agent_edit', sender: actor, operation_id: topic + '-elsewhere',
      message_id: id, revision: 2, body: 'Printed labels are ready elsewhere.' });
    await press(save);
    await card.getByText('This message was edited elsewhere', { exact: true }).waitFor();
    await card.getByText('Printed labels are ready elsewhere.', { exact: true }).filter({ visible: true }).waitFor();
    await page.screenshot({ path: join(out, key + '-conflict.png') });
    await press(card.getByRole('button', { name: 'Use saved', exact: true }));
    await field.waitFor({ state: 'detached' });
    assert.equal((await source()).body, 'Printed labels are ready elsewhere.');
    assert.equal((await source()).revision, 3);
    assert.equal(await card.evaluate(node => node === document.activeElement), true);
    await openEdit(preview);
    await field.fill('Text that stays after Cancel');
    await press(cancel);
    await field.waitFor({ state: 'detached' });
    assert.equal(await card.evaluate(node => node === document.activeElement), true);
    await openEdit(preview);
    assert.equal(await field.evaluate(el => el.value), 'Text that stays after Cancel');
    await field.press('Escape');
    await field.waitFor({ state: 'detached' });
    assert.equal((await source()).revision, 3);

    // A person who opens a message link and chooses Edit in the Reader keeps
    // the Reader's controls and its own Cancel behavior.
    await page.goto(origin + '/?' + new URLSearchParams({ topic, message: id }));
    const reader = page.locator('#reader[open]');
    await reader.getByText('Printed labels are ready elsewhere.', { exact: true }).filter({ visible: true }).waitFor();
    await press(reader.locator('#reader-menu'));
    await page.getByRole('menuitem', { name: 'Edit', exact: true }).click();
    const readerField = reader.locator('#message-edit-field');
    await readerField.waitFor();
    assert.equal(await readerField.inputValue(), 'Text that stays after Cancel');
    await press(reader.getByRole('button', { name: 'Cancel' }));
    await readerField.waitFor({ state: 'hidden' });
    assert.equal(await reader.isVisible(), true);
    assert.equal(await reader.locator('#reader-menu').evaluate(menu => menu === document.activeElement), true);
    await press(reader.locator('#reader-menu'));
    await page.getByRole('menuitem', { name: 'Edit', exact: true }).click();
    await readerField.waitFor();
    assert.equal(await readerField.inputValue(), 'Printed labels are ready elsewhere.');
    assert.equal((await source()).revision, 3);
    await press(reader.getByRole('button', { name: 'Cancel' }));
    await readerField.waitFor({ state: 'hidden' });
    await press(reader.getByRole('button', { name: 'Close reader' }));
    await reader.waitFor({ state: 'hidden' });

    const otherWords = page.locator('.message-card[data-id="' + other + '"] > .message-preview');
    await otherWords.waitFor();
    const replyField = page.locator('#reply-' + other + '-writing-body');
    const replyHasFocus = () => replyField.evaluate(node => node === document.activeElement);
    const visibleWords = foldedWords.or(preview).filter({ visible: true }).first();
    await openEdit(visibleWords);
    await field.fill('Keep this draft when I move on.');
    await card.getByText('Editing in place · saved as you type', { exact: true }).waitFor();
    await field.press('Escape');
    await field.waitFor({ state: 'detached' });

    const openHeld = await holdCommand(page, 'message.edit_open');
    const releasedSession = page.waitForResponse(response => {
      const command = response.request().postDataJSON();
      return command?.kind === 'message.edit_close' && command.target?.message_id === id;
    });
    releasedSession.catch(() => {});
    try {
      await visibleWords.click({ button: 'right' });
      await page.getByRole('menuitem', { name: 'Edit', exact: true }).click();
      await openHeld.sent;
      await press(otherWords);
      await replyField.fill('This reply owns focus now.');
      assert.equal(await replyHasFocus(), true);
    } finally { openHeld.release(); }
    await Promise.race([releasedSession, field.waitFor({ state: 'visible' })]);
    assert.equal(await replyHasFocus(), true, 'starting an old edit must not take focus from a newer reply');
    assert.equal(await field.count(), 0, 'the older edit never mounts');
    assert.equal((await (await releasedSession).json()).status, 'committed', 'the abandoned edit releases its session');

    await openEdit(visibleWords);
    assert.equal(await field.evaluate(el => el.value), 'Keep this draft when I move on.', 'abandoning a delayed edit keeps the confirmed draft');
    await field.fill('A change saved while another reply is open.');
    const saveHeld = await holdCommand(page, 'message.edit');
    try {
      await press(save);
      await saveHeld.sent;
      await press(replyField);
      await replyField.evaluate(field => field.setSelectionRange(field.value.length, field.value.length));
      await page.keyboard.insertText(' Continued in this reply.');
      assert.equal(await replyHasFocus(), true);
    } finally { saveHeld.release(); }
    await field.waitFor({ state: 'detached' });
    assert.equal(await replyHasFocus(), true, 'a settled Save must not take focus from a newer reply');
    assert.equal(await replyField.inputValue(), 'This reply owns focus now. Continued in this reply.');
    assert.equal((await source()).revision, 4);
    assert.deepEqual(errors, []);
    observations.push({
      key, folded: true, sentFolded, exactSave: true, conflict: true, focus: true, noSourceOnEdit: true,
      readerCancel: true, heldOpenYieldsFocus: true, abandonedDraftKept: true, heldSaveYieldsFocus: true,
    });
  } catch (error) {
    await page.screenshot({ path: join(out, key + '-failure.png') });
    throw error;
  } finally { await context.close(); }
}

try {
  await mkdir(out, { recursive: true });
  const facts = await control({ method: 'ready' });
  browser = await chromium.launch({ executablePath: process.env.AIM_CHROME });
  for (const width of [390, 1280]) for (const look of ['paper', 'bookends']) {
    if (new RegExp(only).test(width + '-' + look)) await check(facts, width, look);
  }
  assert.ok(observations.length);
} finally {
  await browser?.close();
  fixture.stdin.end();
  const fixtureExit = await exit;
  await writeFile(join(out, 'observations.json'), JSON.stringify({ observations, fixtureExit }, null, 2) + '\n');
  assert.deepEqual(fixtureExit, { code: 0, signal: null });
}
console.log(JSON.stringify(observations));
