import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { fixtureControl } from './fixture_control.mjs';
import { watchWikiPageErrors } from './wiki_navigation_errors.mjs';

const [out, only = '.*'] = process.argv.slice(2);
const engines = await import(pathToFileURL(join(process.env.AIM_PLAYWRIGHT_CORE, 'index.mjs')));
const engine = process.env.AIM_ENGINE ?? 'chromium';
const controlSaveDisplay = process.env.AIM_SAVE_DISPLAY_CONTROL === '1';
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit } = fixtureControl(fixture);
const observations = [];
let browser;

async function committed(request) {
  const answer = await control(request);
  assert.equal(answer.status, 'committed', JSON.stringify(answer));
  return answer.result;
}

async function holdCommand(page, kind, { loseReply = false } = {}) {
  const resume = Promise.withResolvers();
  let operation, receiptGate, reads = 0, block = loseReply === 'manual';
  if (loseReply) await page.route('**/api/view*', async route => {
    const view = route.request().postDataJSON();
    // Losing the response alone lets CommandChecks recover the real receipt.
    // For manual Retry, also lose only this edit's automatic receipt checks.
    if (operation && view.name === 'operation' && view.args.operation_id === operation) {
      reads++;
      if (block) return route.fulfill({ status: 500, json: { error: { code: 'REQUEST_UNCONFIRMED' } } });
      if (receiptGate) await receiptGate;
    }
    return route.continue();
  });
  await page.route('**/api/command', async route => {
    const command = route.request().postDataJSON();
    if (operation || command?.kind !== kind) return route.continue();
    operation = command.operation_id;
    await resume.promise;
    if (loseReply) {
      await route.fetch();
      await route.abort('failed');
    } else await route.continue();
  });
  const sent = page.waitForRequest(request => new URL(request.url()).pathname === '/api/command' &&
    request.postDataJSON()?.kind === kind);
  sent.catch(() => {});
  return { sent, release: resume.resolve, get reads() { return reads; }, allowReceipt(gate) { receiptGate = gate; block = false; } };
}

async function checkPlan(words, day) {
  for (const [selector, text] of [
    ['strong', 'The harbor sign is ready.'],
    ['.md-list > .md-item > .md-marker', '•'],
    ['.md-list > .md-item > .md-item-words', 'Hang it on ' + day + '.'],
    ['a[href="https://example.test/plan"]', 'See the plan'],
  ]) {
    const part = words.locator(selector);
    await part.waitFor();
    assert.equal(await part.textContent(), text);
  }
}

async function captureSaveDisplay(page, origin, topic, key, edits) {
  const imageName = 'Harbor sign.png';
  const { message_id: id } = await committed({
    method: 'agent_message', sender: 'person', source: 'topic', topic_id: topic, operation_id: topic + '-photo',
    body: 'The harbor sign is ready.', attachments: [{ name: imageName, png: [60, 40] }],
    divergence_reason: 'An existing image for the edit fixture.',
  });
  await page.goto(origin + '/?topic=' + topic);
  await page.locator('body[data-ready=true]').waitFor();
  const card = page.locator(`#messages .message-card[data-id="${id}"]`);
  const preview = card.locator(':scope > .message-preview');
  const image = card.getByAltText(imageName, { exact: true });
  await image.waitFor();
  await preview.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Edit', exact: true }).click();
  const field = card.locator('.message-edit-field');
  const pending = card.locator('.message-edit-saving-words');
  const retry = card.getByRole('button', { name: 'Try again', exact: true });
  await field.waitFor();
  const fillPlan = day => field.evaluate((node, words) => {
    node.value = words;
    node.dispatchEvent(new Event('input', { bubbles: true }));
  }, '**The harbor sign is ready.**\n\n- Hang it on ' + day + '.\n\n[See the plan](https://example.test/plan).');
  await fillPlan('Friday');
  const frame = async (name, words) => {
    assert.equal(await image.isVisible(), true);
    const dimensions = await words.evaluate(node => ({
      cardTop: node.closest('.message-card').getBoundingClientRect().top,
      top: (node.firstElementChild ?? node).getBoundingClientRect().top,
      height: node.closest('.message-card').getBoundingClientRect().height,
    }));
    dimensions.image = await image.boundingBox();
    await page.screenshot({ path: join(out, key + '-save-' + name + '.png') });
    return dimensions;
  };
  const editing = await frame('toolbar', field);
  if (controlSaveDisplay) {
    await field.press('Meta+Enter');
    await field.waitFor({ state: 'detached' });
    await preview.locator('strong').waitFor();
    const confirmed = await frame('confirmed', preview);
    return { editing, confirmed, toolbarMotion: Math.abs(confirmed.top - editing.top) };
  }
  // Losing the receipt does not stop the normal refresh from delivering
  // the committed revision. Check the time and reservation in one snapshot.
  const checkReservation = async active => {
    const actual = await card.locator(':scope > .message-author').evaluate(author => ({
      revised: Boolean(author.querySelector('.message-edited time')),
      placeholder: Boolean(author.querySelector('.message-edit-revision-space')),
      reservation: author.getAttribute('data-edit-reservation'),
      hasTime: Boolean(author.style.getPropertyValue('--edit-time')),
    }));
    assert.equal(actual.hasTime, active);
    assert.equal(actual.placeholder, active && !actual.revised);
    assert.equal(actual.reservation, active ? (actual.revised ? 'revised' : 'first') : null);
  };
  const prior = edits.length;
  const held = await holdCommand(page, 'message.edit', { loseReply: 'manual' });
  const since = Date.now();
  const saveTimings = page.waitForResponse(response => {
    if (new URL(response.url()).pathname !== '/api/command') return false;
    const command = response.request().postDataJSON();
    return command?.kind === 'performance.record' &&
      command.args.records.some(row => row.kind === 'edit_save' && row.started_ms >= since && row.outcome === 'failed');
  }, { timeout: 25000 });
  saveTimings.catch(() => {});
  let done, releasedAt;
  try {
    await field.press('Meta+Enter');
    await held.sent;
    await pending.waitFor();
    done = await frame('done', pending);
    await checkReservation(true);
    await checkPlan(pending, 'Friday');
    assert.equal(await card.locator('.message-edited, .message-edit-history-button').count(), 0,
      'a first save cannot show a revision or Changes before confirmation');
    await new Promise(resolve => setTimeout(resolve, 2000));
    const still = await frame('held', pending);
    assert.deepEqual(still, done, 'the pending text and image hold their positions');
  } finally {
    releasedAt = Date.now();
    held.release();
  }
  await retry.waitFor();
  await checkReservation(false);
  assert.equal(await page.locator('#page-notices .command-check').count(), 0, 'only the editor offers retry');
  assert.equal(await retry.evaluate(node => node === document.activeElement), true);
  await frame('retry', field);
  const blocked = held.reads;
  assert.ok(blocked > 0);
  // Reaching the retry button can scroll the page. Hold the lookup to
  // compare the handover in the viewport where the person pressed Retry.
  const receiptGate = Promise.withResolvers();
  held.allowReceipt(receiptGate.promise);
  let retrying;
  try {
    await retry.click();
    await pending.waitFor();
    assert.equal(await page.locator('#page-notices .command-check').count(), 0);
    retrying = await frame('retrying', pending);
    await checkReservation(true);
  } finally { receiptGate.resolve(); }
  await field.waitFor({ state: 'detached' });
  assert.ok(held.reads > blocked, 'Retry reads the receipt for this operation again');
  assert.equal(edits.length, prior + 1, 'manual recovery issued only one edit');
  await checkPlan(preview, 'Friday');
  await card.locator(':scope > .message-author .message-edited time').waitFor();
  await card.locator(':scope > .message-author .message-edit-history-button').waitFor();
  const confirmed = await frame('confirmed', preview);
  await checkReservation(false);
  for (const heldFrame of [done, retrying]) {
    const delta = heldFrame === done ? confirmed.cardTop - done.cardTop : 0;
    const detail = JSON.stringify({ done, retrying, confirmed });
    assert.ok(Math.abs(confirmed.top - heldFrame.top - delta) <= 1, detail);
    assert.ok(Math.abs(confirmed.height - heldFrame.height) <= 1, detail);
    for (const axis of ['x', 'y', 'width', 'height'])
      assert.ok(Math.abs(confirmed.image[axis] - heldFrame.image[axis] - (axis === 'y' ? delta : 0)) <= 1, detail);
  }
  const upload = await saveTimings;
  const receipt = await upload.json();
  assert.equal(receipt.status, 'committed');
  const failed = upload.request().postDataJSON().args.records.find(
    row => row.kind === 'edit_save' && row.started_ms >= since && row.outcome === 'failed');
  const shown = failed.phases.filter(phase => phase.name === 'edit_shown');
  assert.equal(shown.length, 1, 'the held preview marks its first visible frame once');
  assert.equal(shown[0].clock, 'browser');
  assert.ok(failed.started_ms + shown[0].at_ms < releasedAt, 'the pending words paint before releasing the save');
  assert.ok(!failed.phases.some(phase => phase.name === 'edit_confirmed'), 'a preview does not confirm a save');
  // Repeat on the same card, this time without any failure. Sample every
  // frame across the handover, including the two after the editor is gone.
  await preview.locator('strong').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Edit', exact: true }).click();
  await field.waitFor();
  await fillPlan('Monday');
  const normal = await holdCommand(page, 'message.edit');
  try {
    await card.getByRole('button', { name: 'Done', exact: true }).click();
    await normal.sent;
    await checkPlan(pending, 'Monday');
    await frame('again', pending);
    await checkReservation(true);
    // Replay the Chrome rounding case without changing the fixture clock,
    // the real history or the visible byline.
    const fit = await card.locator(':scope > .message-author').evaluate(author => {
      const copy = author.cloneNode(true);
      copy.style.visibility = 'hidden';
      copy.style.setProperty('--edit-time', '"10:28 AM"');
      const time = copy.querySelector('.message-edited time');
      time.textContent = '10:28 AM';
      author.after(copy);
      try {
        const line = time.parentElement;
        return { overflow: getComputedStyle(line).overflowX,
          fits: time.getBoundingClientRect().right <= line.getBoundingClientRect().right };
      } finally { copy.remove(); }
    });
    assert.deepEqual(fit, { overflow: 'visible', fits: true });
    await card.evaluate(node => {
      window.editFrames = [];
      let saved = 0;
      const sample = () => {
        const words = [...node.querySelectorAll(':scope > .message-preview, .message-edit-saving-words')]
          .filter(el => el.getClientRects().length);
        const image = node.querySelector('img[alt="Harbor sign.png"]')?.getBoundingClientRect();
        const top = words[0]?.firstElementChild?.getBoundingClientRect().top;
        const height = node.getBoundingClientRect().height;
        const confirmed = !node.querySelector('.message-edit-in-card');
        window.editFrames.push({ texts: words.map(el => el.textContent), top, height,
          image: image && [image.x, image.y, image.width, image.height], confirmed });
        if (confirmed) saved++;
        if (saved < 2 && window.editFrames.length < 500) requestAnimationFrame(sample);
      };
      sample();
    });
  } finally { normal.release(); }
  await field.waitFor({ state: 'detached' });
  await checkPlan(preview, 'Monday');
  await page.waitForFunction(() => window.editFrames.filter(row => row.confirmed).length >= 2);
  const frames = await page.evaluate(() => window.editFrames);
  assert.equal(frames[0].confirmed, false);
  for (const row of frames) {
    assert.equal(row.texts.length, 1);
    assert.match(row.texts[0], /Hang it on Monday\./);
    assert.doesNotMatch(row.texts[0], /Friday/);
    assert.ok(Math.abs(row.top - frames[0].top) <= 1 && Math.abs(row.height - frames[0].height) <= 1,
      JSON.stringify({ first: frames[0], row }));
    assert.ok(row.image && row.image.every((v, i) => Math.abs(v - frames[0].image[i]) <= 1));
  }
  await frame('again-confirmed', preview);
  await checkReservation(false);
  return { editing, done, retrying, confirmed, blocked, reads: held.reads, frames, shownMs: shown[0].at_ms, toolbarMotion: Math.abs(done.top - editing.top) };
}

async function captureChatSave(page, origin, actor, agent, topic, key, press, edits) {
  const { message_id: root } = await committed({
    method: 'agent_message', sender: agent, operation_id: topic + '-chat-root', topic_id: topic, join: true,
    whole_topic: true, read: true, body: 'Harbor opening hours',
    post_args: { divergence_reason: 'A separate opening for the Chat check.' },
  });
  const { message_id: id } = await committed({
    method: 'agent_message', sender: 'person', topic_id: topic, operation_id: topic + '-chat-reply',
    reply_to: root, body: 'Meet at ten.', read: true,
  });
  await committed({ method: 'stack_act', sender: actor, kind: 'stack.level', operation_id: topic + '-chat-view',
    message_id: root, args: { level: 'open', view: 'chat' } });
  await page.goto(origin + '/?topic=' + topic);
  await page.locator('body[data-ready=true]').waitFor();
  const stack = page.locator('#messages .reply-stack[data-view=chat][data-stack="' + root + '"]');
  const card = stack.locator('.message-card[data-id="' + id + '"]');
  const preview = card.locator(':scope > .message-preview');
  const field = card.locator('.message-edit-field');
  const results = [];
  for (const [step, next, bubble] of [
    ['chat', 'Meet at noon.', 'own'], ['chat-list', '- Bring lunch.\n- Bring water.', null],
    ['chat-plain', 'Meet at one.', 'own'],
  ]) {
    await preview.click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Edit', exact: true }).click();
    await field.waitFor();
    await field.evaluate((node, source) => {
      node.value = source;
      node.dispatchEvent(new Event('input', { bubbles: true }));
    }, next);
    if (!results.length) assert.equal(await preview.isVisible(), true, 'Chat keeps its bubble above the open editor');
    const prior = edits.length;
    const held = await holdCommand(page, 'message.edit', { loseReply: step === 'chat' && 'automatic' });
    const styles = {};
    const capture = async (words, phase) => {
      await words.waitFor();
      styles[phase] = await words.evaluate(node => {
        const { fontSize, lineHeight } = getComputedStyle(node);
        return { fontSize, lineHeight };
      });
      await page.screenshot({ path: join(out, key + '-' + step + '-' + phase + '.png') });
      assert.equal(await card.getAttribute('data-chat-bubble'), bubble, step + ' ' + phase);
      if (bubble) assert.equal(await words.textContent(), next);
      else assert.deepEqual(await words.locator('.md-item-words').allTextContents(), ['Bring lunch.', 'Bring water.']);
      return words.boundingBox();
    };
    let pending;
    try {
      await press(card.getByRole('button', { name: 'Done', exact: true }));
      await held.sent;
      pending = await capture(card.locator('.message-edit-saving-words'), 'done');
      assert.equal(await preview.isVisible(), false);
    } finally { held.release(); }
    await field.waitFor({ state: 'detached' });
    const confirmed = await capture(preview, 'confirmed');
    if (!results.length) assert.ok(held.reads > 0, 'automatic confirmation used the saved operation');
    assert.equal(edits.length, prior + 1);
    assert.deepEqual(styles.done, styles.confirmed, step + ' typography');
    for (const axis of ['x', 'y', 'width', 'height'])
      assert.ok(Math.abs(confirmed[axis] - pending[axis]) <= 1, JSON.stringify({ step, axis, pending, confirmed }));
    results.push({ step, pending, confirmed, styles, reads: held.reads });
  }
  return { ...results[0], transitions: results.slice(1) };
}

async function check({ origin, actor, agent }, width, look) {
  const key = width + '-' + look, topic = 'message-edit-' + key;
  const context = await browser.newContext({
    viewport: { width, height: 930 }, hasTouch: width === 390, isMobile: width === 390,
    colorScheme: look === 'paper' ? 'light' : 'dark', reducedMotion: 'reduce',
  });
  await context.addInitScript(look => localStorage.setItem('theseus-look', look), look);
  const errors = [], reads = [], edits = [], cancelledReads = [];
  let page;
  async function freshPage() {
    // Each independent capture owns its routes. A held edit on an earlier
    // page must never intercept the next capture's commands or receipt reads.
    await page?.close();
    page = await context.newPage();
    page.setDefaultTimeout(6500);
    let leaving = false;
    const frame = page.mainFrame();
    const main = request => request.isNavigationRequest() && request.frame() === frame;
    await watchWikiPageErrors(page, { engine, origin, leaving: () => leaving, errors, cancelledReads });
    page.on('requestfailed', request => { if (main(request)) leaving = false; });
    page.on('framenavigated', navigated => { if (navigated === frame) leaving = false; });
    page.on('request', request => {
      if (main(request)) leaving = true;
      const url = new URL(request.url());
      if (request.method() !== 'POST') return;
      if (url.pathname === '/api/view') reads.push(request.postDataJSON()?.name);
      if (url.pathname === '/api/command' && request.postDataJSON()?.kind === 'message.edit') edits.push(request.postDataJSON());
    });
    return page;
  }
  await freshPage();
  try {
    await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Editing a planning note' }] });
    // A focused capture can run on its own, including on a control that
    // predates the pending preview. The default run exercises both paths.
    const press = locator => width === 390 ? locator.tap() : locator.click();
    if (process.env.AIM_CHAT_SAVE_ONLY === '1') {
      observations.push({ key, engine, chat: await captureChatSave(page, origin, actor, agent, topic, key, press, edits) });
      assert.deepEqual(errors, []);
      return;
    }
    if (controlSaveDisplay || process.env.AIM_SAVE_DISPLAY_ONLY === '1') {
      if (look !== 'bookends') observations.push({ key, engine, saveDisplay: await captureSaveDisplay(page, origin, topic, key, edits) });
      assert.deepEqual(errors, []);
      return;
    }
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
      // Escape left focus on the card. Its message-only menu has no Fold.
      await page.keyboard.press('x');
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
    const firstSave = await holdCommand(page, 'message.edit', { loseReply: 'manual' });
    try {
      await field.press('Meta+Enter');
      await firstSave.sent;
      const firstFrame = await card.evaluate(node => new Promise(resolve => requestAnimationFrame(() => {
        const pending = node.querySelector('.message-edit-saving-words');
        const old = node.querySelector(':scope > .message-preview');
        resolve({ body: pending.textContent, shown: pending.getClientRects().length > 0,
          oldShown: old.getClientRects().length > 0, edited: Boolean(node.querySelector('.message-edited')) });
      })));
      assert.deepEqual(firstFrame, { body: changed, shown: true, oldShown: false, edited: false });
    } finally { firstSave.release(); }
    await field.waitFor({ state: 'visible' });
    const retry = card.getByRole('button', { name: 'Try again', exact: true });
    await retry.waitFor();
    assert.equal(await field.evaluate(node => node.value), changed);
    assert.ok(firstSave.reads > 0);
    firstSave.allowReceipt();
    await press(retry);
    await field.waitFor({ state: 'detached' });
    await card.getByText(changed, { exact: true }).waitFor();
    await card.locator(':scope > .message-author .message-edited time').waitFor();
    const source = () => control({ method: 'agent_view', actor, name: 'source', args: { source_ref: { kind: 'message', id } } });
    assert.equal((await source()).revision, 2);
    assert.equal(edits.length, 1, 'retry looks up the original operation after the lost answer');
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
    const saveDisplay = look === 'bookends' ? null : await captureSaveDisplay(await freshPage(), origin, topic, key, edits);
    const chat = look === 'bookends' ? null : await captureChatSave(await freshPage(), origin, actor, agent, topic, key, press, edits);
    assert.deepEqual(errors, []);
    observations.push({
      key, engine, cancelledReads, folded: true, sentFolded, exactSave: true, pendingPaint: true, lostReply: true, conflict: true, focus: true, noSourceOnEdit: true,
      readerCancel: true, heldOpenYieldsFocus: true, abandonedDraftKept: true, heldSaveYieldsFocus: true, saveDisplay, chat,
    });
  } catch (error) {
    await page.screenshot({ path: join(out, key + '-failure.png') });
    throw error;
  } finally { await context.close(); }
}

try {
  await mkdir(out, { recursive: true });
  const facts = await control({ method: 'ready' });
  browser = await engines[engine].launch({ executablePath: engine === 'webkit' ? process.env.AIM_WEBKIT : process.env.AIM_CHROME });
  for (const width of [390, 1280]) for (const look of ['paper', 'black', 'bookends']) {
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
