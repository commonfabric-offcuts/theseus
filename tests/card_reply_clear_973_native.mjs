// Isolated real HTTP/Core and native browser input; no live account or records.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
const { chromium } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const evidence = process.argv[2]; await mkdir(evidence, { recursive: true });
const child = spawn('/usr/bin/python3', ['tests/fixtures/ui_http.py', '--freshness']);
let serial = 0, stderr = ''; const pending = new Map();
child.stderr.on('data', b => { stderr += b; });
createInterface({ input: child.stdout }).on('line', line => { const r = JSON.parse(line), p = pending.get(r.id); pending.delete(r.id); r.failure ? p.reject(Error(r.failure)) : p.resolve(r.answer); });
const exited = new Promise(resolve => child.on('exit', resolve));
const control = args => new Promise((resolve, reject) => { const id = ++serial; pending.set(id, { resolve, reject }); child.stdin.write(JSON.stringify({ ...args, id }) + '\n'); });
const browser = await chromium.launch({ executablePath: process.env.AIM_CHROME, headless: true });
const results = []; let page;
try {
  const facts = await control({ method: 'ready' });
  const request = async (route, body) => (await fetch(facts.origin + '/api/' + route, {
    method: 'POST',
    headers: { Authorization: `Bearer ${facts.token}`, Origin: facts.origin, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })).json();
  const { authority } = await request('view', { name: 'capabilities', args: {} });
  const png = await readFile(new URL('./fixtures/media/one.png', import.meta.url));
  for (const width of [1280, 390]) {
    const topic = `reply-clear-973-${width}`;
    await control({ method: 'navigation_topics', topics: [{ id: topic, title: `Reply clear ${width}` }] });
    const context = await browser.newContext({ viewport: { width, height: 900 }, isMobile: width < 760, hasTouch: width < 760 });
    const source = await control({ method: 'agent_message', sender: 'person', whole_topic: true, topic_id: topic,
      body: `Subject for draft clear ${width}.`, operation_id: `973-source-${width}` });
    const question = 'Is the room ready for tomorrow?';
    await control({ method: 'agent_message', sender: facts.agent, topic_id: topic, join: true, whole_topic: true,
      body: question, operation_id: `973-ask-${width}`,
      post_args: { addressees: [facts.actor], intent: 'ask', go_ahead: false,
        divergence_reason: 'A separate question for the For you control.',
        ask_wait: { root_id: null, cover_revision: 0, questions: [{ actor_id: facts.actor, text: question,
          options: ['Ready', 'Needs work'], default: 'Ready', reason: null }] } } });
    const id = source.result.message_id, sourceRef = { kind: 'message', id };
    const read = async () => (await request('view', { name: 'editor_state', args: { source_ref: sourceRef, topic_id: topic } })).draft;
    const quote = { source: sourceRef, revision: 1, start: 0, end: 7, text: 'Subject' };
    const seeded = await request('command', {
      v: 1, instance_id: facts.instance_id, operation_id: `973-draft-${width}`, kind: 'draft.save',
      target: { draft_id: `973-draft-${width}` }, expected: { draft_revision: 0, authority: {
        authority_id: authority.authority_id, authority_epoch: authority.authority_epoch } },
      args: { source_ref: sourceRef, topic_id: topic, generation: `973-draft-${width}`,
        body: '', quotes: [quote], addressees: [facts.agent], intent: 'ask', reply_to: id },
    });
    assert.equal(seeded.status, 'committed', JSON.stringify(seeded));
    page = await context.newPage();
    page.setDefaultTimeout(8500);
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    const press = locator => width < 760 ? locator.tap() : locator.click();
    const replyAt = async (tab, message) => {
      const stack = tab.locator(`#messages .reply-stack[data-stack="${message}"]`);
      const tools = stack.locator(':scope > .stack-tools');
      if (width >= 760) await tools.locator('[data-tool="reply"]').click();
      else {
        const card = stack.locator('.message-card:visible').last();
        if (!await card.evaluate(element => element.classList.contains('lit'))) {
          await card.locator('.message-author').tap();
          await card.and(tab.locator('.lit')).waitFor();
        }
        await tools.getByRole('button', { name: 'More for this dossier' }).tap();
        await tab.getByRole('menuitem', { name: 'Reply', exact: true }).tap();
      }
    };
    const root = page.locator(`[id="reply-${id}-composer"]`);
    const field = page.locator(`[id="reply-${id}-writing-body"]`);
    const close = root.locator('.card-reply-close');
    const clearKept = async () => {
      if (await root.getAttribute('data-reply-pill-composer') !== null) {
        await press(root.locator(`[id="reply-${id}-plus-button"]`));
        await press(root.getByRole('button', { name: 'Clear reply', exact: true }));
      } else await press(close);
    };
    const named = root.locator(`[id="reply-${id}-recipient-chips"] [data-name="${facts.agent}"]:is(.chip, [aria-pressed="true"])`);
    const undo = page.getByRole('button', { name: 'Undo', exact: true });
    await page.goto(facts.origin + '/?topic=' + topic);
    await page.locator('body[data-ready="true"]').waitFor();
    const forYou = page.locator(width < 760 ? '#phone-for-you' : '.for-you-window[data-folded="true"]');
    await forYou.waitFor();
    if (!await field.isVisible()) await replyAt(page, id);
    await field.waitFor();
    assert.equal(await field.inputValue(), '');
    assert.equal(await named.count(), 1);
    await clearKept();
    await undo.waitFor();
    assert.equal(await field.isVisible(), false);
    const toast = page.locator('.card-reply-undo-tray');
    const toastBox = await toast.boundingBox();
    if (width >= 760) assert.ok(toastBox.y + toastBox.height <= (await forYou.boundingBox()).y, 'Undo clears the For you window');
    else assert.ok(toastBox.y + toastBox.height <= 900 - 44, 'Undo leaves the bottom touch targets clear');
    await page.screenshot({ path: path.join(evidence, `reply-cleared-${width}.png`) });
    const cleared = await read();
    for (const list of ['quotes', 'attachments', 'addressees']) assert.deepEqual(cleared[list], []);
    assert.equal(cleared.intent ?? null, null);
    assert.equal(cleared.reply_to ?? null, null);
    await replyAt(page, id);
    await field.waitFor();
    assert.equal(await named.count(), 0, 'manual reopen has no old explicit recipient chip');
    await field.press('Escape');
    await field.waitFor({ state: 'hidden' });
    await press(undo);
    await field.waitFor();
    assert.equal(await named.count(), 1, 'Undo restores the explicit recipient chip');

    const exact = 'Words and image – exactly.';
    await field.fill(exact);
    await press(page.locator(`[id="reply-${id}-plus-button"]`));
    const pick = page.waitForEvent('filechooser');
    await press(page.locator(`[id="reply-${id}-choose-image"]`));
    await (await pick).setFiles({ name: '973-fixture.png', mimeType: 'image/png', buffer: png });
    await root.locator('.image-choice').waitFor();
    const wantImage = async () => {
      for (let n = 0; n < 100; n++) {
        const draft = await read();
        if (draft?.body === exact && draft.attachments.length === 1) return draft;
        await new Promise(resolve => setTimeout(resolve, 50));
      }
      assert.fail('The image and words did not reach Core.');
    };
    const original = await wantImage();
    assert.deepEqual(original.quotes, [quote]);
    assert.deepEqual(original.addressees, [facts.agent]);
    assert.equal(original.intent, 'ask');
    await clearKept();
    await undo.waitFor();
    assert.equal(await field.isVisible(), false);
    assert.deepEqual((await read()).attachments, []);
    await press(undo);
    await field.waitFor();
    assert.equal(await field.inputValue(), exact);
    assert.equal(await field.evaluate(el => el.selectionStart), exact.length);
    await page.screenshot({ path: path.join(evidence, `reply-restored-${width}.png`) });
    const restored = await wantImage();
    for (const key of ['quotes', 'attachments', 'addressees', 'intent', 'reply_to']) assert.deepEqual(restored[key], original[key]);
    await field.press('Escape');
    await field.waitFor({ state: 'hidden' });
    assert.equal((await read()).body, exact, 'Escape closes and keeps the saved writing');
    await replyAt(page, id);
    await field.waitFor();
    assert.equal(await field.inputValue(), exact);
    const pendingName = `973-pending-${width}.png`;
    let holdUpload;
    const paused = new Promise(resolve => { holdUpload = resolve; });
    await page.route('**/api/media/upload', route => { holdUpload(route); }, { times: 1 });
    await press(page.locator(`[id="reply-${id}-plus-button"]`));
    const pickPending = page.waitForEvent('filechooser');
    await press(page.locator(`[id="reply-${id}-choose-image"]`));
    await (await pickPending).setFiles({ name: pendingName, mimeType: 'image/png', buffer: png });
    const uploadRoute = await paused;
    const originalUpload = JSON.parse(uploadRoute.request().headers()['x-aim-command']);
    const pendingImage = root.locator('.image-choice').filter({ hasText: pendingName });
    await pendingImage.waitFor();
    try {
      await clearKept();
      await undo.waitFor();
      assert.equal(await field.isVisible(), false, 'Clear reply closes during an active attachment upload');
      assert.deepEqual((await read()).attachments, []);
    } finally { await uploadRoute.abort().catch(() => {}); }
    await press(undo);
    await field.waitFor();
    assert.equal(await field.inputValue(), exact);
    await pendingImage.waitFor();
    const imageOptions = pendingImage.locator('.image-open');
    if (width < 760) await imageOptions.tap({ position: { x: 22, y: 33 } });
    else await imageOptions.click();
    await press(pendingImage.getByRole('button', { name: 'Check confirmation', exact: true }));
    const [retryRequest] = await Promise.all([
      page.waitForRequest(req => req.url().endsWith('/api/media/upload')),
      press(pendingImage.getByRole('button', { name: /^(Continue|Retry) upload$/ })),
    ]);
    const retriedUpload = JSON.parse(retryRequest.headers()['x-aim-command']);
    assert.deepEqual(retriedUpload, originalUpload, 'Undo keeps the exact image operation and its bytes');
    await pendingImage.filter({ hasText: 'Ready' }).waitFor();
    for (let n = 0; n < 100 && (await read()).attachments.length !== 2; n++)
      await new Promise(resolve => setTimeout(resolve, 50));
    assert.equal((await read()).attachments.length, 2, 'the resumed selection reaches the restored draft');
    await clearKept();
    await undo.waitFor();
    assert.deepEqual((await read()).attachments, []);
    await page.close();

    page = await context.newPage();
    page.setDefaultTimeout(8500);
    page.on('pageerror', e => errors.push(e.message));
    await page.goto(facts.origin + '/?topic=' + topic);
    await page.locator(`[data-id="${id}"].message-card > .message-preview`).waitFor();
    const reopenedField = page.locator(`[id="reply-${id}-writing-body"]`);
    assert.equal(await reopenedField.isVisible(), false, 'the cleared reply does not reopen on a new tab');
    assert.equal((await read()).body, '');
    await replyAt(page, id);
    await reopenedField.waitFor();
    assert.equal(await reopenedField.inputValue(), '', 'manual Reply cannot recover cleared words');
    assert.equal(await page.locator(`[id="reply-${id}-composer"] .image-choice`).count(), 0);
    const pendingSource = await control({ method: 'agent_message', sender: 'person', whole_topic: true, topic_id: topic,
      body: `A prepared reply stays in doubt ${width}.`,
      operation_id: `973-pending-source-${width}` });
    const pendingId = pendingSource.result.message_id;
    const pendingReply = await control({ method: 'agent_message', sender: 'person', unsent: true, reply_to: pendingId, topic_id: topic,
      body: `Prepared reply at ${width}.`, operation_id: `973-prepared-${width}` });
    const review = page.getByRole('button', { name: '1 reply may not have sent. Review', exact: true }).first();
    await page.reload();
    await page.locator('body[data-ready="true"]').waitFor();
    const held = page.locator(`[id="reply-${pendingId}-composer"]`);
    if (!await held.isVisible()) await replyAt(page, pendingId);
    await held.waitFor();
    await review.waitFor();
    await press(held.locator('.card-reply-close'));
    await held.waitFor({ state: 'hidden' });
    await review.waitFor();
    assert.equal(await page.locator('.card-reply-undo-tray').count(), 0);
    const doubt = await request('view', { name: 'submission', args: { submission_id: pendingReply.submission_id } });
    assert.equal(doubt.body, `Prepared reply at ${width}.`);
    assert.equal(doubt.send_receipt, null);
    if (width >= 760) {
      const incoming = await control({ method: 'agent_message', sender: facts.agent, topic_id: topic, join: true, source: 'topic',
        body: 'Source for reply in a message window.', operation_id: '973-window-source',
        divergence_reason: 'Separate source for the message window.' });
      const windowId = incoming.result.message_id;
      await page.reload();
      const folded = page.locator('.for-you-window[data-folded="true"]');
      const title = folded.locator('.floating-window-title');
      await title.waitFor();
      const dragForYou = async destination => {
        const { x, y, width, height } = await title.boundingBox();
        await page.mouse.move(x + width / 2, y + height / 2);
        await page.mouse.down();
        await page.mouse.move(x + width / 2, destination, { steps: 8 });
        await page.mouse.up();
      };
      await dragForYou(650);
      const middle = await folded.boundingBox();
      assert.ok(middle.y >= 600 && middle.y <= 650, 'For you moved into the middle of the lower right');
      const windowCard = page.locator(`#messages .message-card[data-id="${windowId}"]`);
      await windowCard.locator('.message-author').hover();
      await windowCard.getByRole('button', { name: 'Pop out message', exact: true }).click();
      const panel = page.locator(`[data-window-message="${windowId}"]`);
      await panel.getByRole('button', { name: 'Reply', exact: true }).click();
      const windowField = panel.locator(`[id="reply-${windowId}-writing-body"]`);
      await windowField.fill('Writing in a message window.');
      await panel.getByRole('button', { name: 'Close and clear the reply' }).click();
      await windowField.waitFor({ state: 'hidden' });
      const undoInWindow = page.getByRole('button', { name: 'Undo', exact: true });
      await undoInWindow.waitFor();
      const tray = page.locator('.card-reply-undo-tray');
      const above = await tray.boundingBox();
      assert.ok(above.y >= 0 && above.y + above.height <= middle.y, 'Undo sits above the moved For you window');
      await dragForYou(14);
      const top = await folded.boundingBox();
      assert.ok(top.y < 50, 'For you moved to the top');
      const below = await tray.boundingBox();
      assert.ok(below.y >= top.y + top.height && below.y + below.height <= 900, 'Undo fits below For you at the top edge');
      await press(undoInWindow);
      await windowField.waitFor();
      assert.equal(await windowField.inputValue(), 'Writing in a message window.');
      await page.screenshot({ path: path.join(evidence, 'reply-restored-window.png') });
    }
    assert.deepEqual(errors, []);
    results.push({ width, quoteRestored: true, imageRestored: true, interruptedUploadRestored: true, reopenStaysEmpty: true, doubtRetained: true });
    await context.close();
  }
} catch (error) {
  if (page) { await page.screenshot({ path: path.join(evidence, 'failure.png'), fullPage: true }); await writeFile(path.join(evidence, 'failure.html'), await page.content()); }
  results.push({ error: error.stack }); throw error;
} finally {
  await writeFile(path.join(evidence, 'results.json'), JSON.stringify(results, null, 2));
  await browser.close(); child.stdin.end(); assert.equal(await exited, 0, stderr);
}
