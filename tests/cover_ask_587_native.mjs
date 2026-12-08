import assert from 'node:assert/strict';
import { setTimeout as pause } from 'node:timers/promises';

const longName = 'Survey of the northern shoreline and all its small harbors.txt';
const file = { name: longName, mimeType: 'text/plain', buffer: Buffer.from('The northern shore survey.') };

export async function checkCoverAttachments({ page, context, cover, field, ask, open, normal, agent, actor, width,
  first, topic, origin, out, label, control, ready }) {
  const phone = width === 390;
  const press = locator => phone ? locator.tap() : locator.click();
  const plus = cover.getByRole('button', { name: 'Add to this Ask' });
  const panel = cover.locator('.cover-ask-panel');
  const chips = cover.locator('.cover-ask-chips .image-choice');
  const shot = name => cover.screenshot({ path: out + '/' + label + '-' + name + '.png' });
  const emptyHeight = (await field.boundingBox()).height;
  assert.equal(emptyHeight, phone ? 44 : 28);
  assert.equal(await plus.isVisible(), false);
  await shot('empty');
  await field.focus();
  await plus.waitFor();
  assert.equal((await plus.boundingBox()).height, phone ? 44 : 28);
  await shot('focused');

  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin });
  await page.evaluate(async () => {
    const canvas = Object.assign(document.createElement('canvas'), { width: 12, height: 8 });
    const ink = canvas.getContext('2d');
    ink.fillStyle = '#0B7D74';
    ink.fillRect(0, 0, 12, 8);
    const image = await new Promise(resolve => canvas.toBlob(resolve));
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': image })]);
  });

  await press(plus);
  await panel.waitFor();
  const close = panel.getByRole('button', { name: 'Close', exact: true });
  const choose = panel.getByRole('button', { name: 'Add file', exact: true });
  const square = plus.locator(':scope > span');
  assert.equal(await square.evaluate(node => getComputedStyle(node).transform), 'none', 'only the open glyph rotates');
  assert.notEqual(await square.locator('span').evaluate(node => getComputedStyle(node).transform), 'none');
  assert.equal((await close.boundingBox()).y, (await choose.boundingBox()).y, 'Close shares the tile row');
  const hint = panel.locator('.plus-path-hint');
  assert.equal(await hint.isVisible(), !phone && process.platform === 'darwin');
  await shot('panel');
  await field.fill('Could @' + agent.slice(0, 3));
  const mention = cover.locator('.mention-pick [data-actor-id="' + agent + '"]');
  await mention.waitFor();
  assert.equal(await panel.isVisible(), false);
  await shot('mention');
  await field.press('Enter');
  assert.equal(await field.inputValue(), 'Could @' + agent + ' ');
  const drafting = 'Could @' + agent + ' review the survey?';
  await field.fill(drafting);
  await press(plus);
  const picker = page.waitForEvent('filechooser');
  await press(choose);
  await (await picker).setFiles(file);
  const readyChip = name => chips.filter({ has: page.getByRole('button', { name: 'Remove ' + name, exact: true }) })
    .locator('.image-open[aria-label*=" · Ready"]');
  await readyChip(longName).waitFor();
  const paste = panel.getByRole('button', { name: 'Paste image', exact: true });
  await press(plus);
  await paste.waitFor();
  await press(paste);
  await readyChip('pasted.png').waitFor();
  await field.fill('Check the files.');
  assert.equal((await field.boundingBox()).height, emptyHeight, 'attachments leave the field at rest height');
  const longSuffix = readyChip(longName).locator('.file-chip-stem[data-truncated] + .file-chip-suffix');
  await longSuffix.waitFor();
  assert.ok(await longSuffix.evaluate(node => parseFloat(getComputedStyle(node).marginInlineStart) > 0));
  const shortSuffix = readyChip('pasted.png').locator('.file-chip-suffix');
  assert.equal(await shortSuffix.evaluate(node => getComputedStyle(node).marginInlineStart), '0px');
  await shot('two-chips');
  const lines = Array.from({ length: 8 }, (_, i) => 'Station line ' + (i + 1));
  await field.fill(lines.slice(0, 6).join('\n'));
  assert.equal((await field.boundingBox()).height, emptyHeight + 90);
  await shot('six-lines');
  await field.fill(lines.join('\n'));
  assert.equal((await field.boundingBox()).height, emptyHeight + 90);
  await field.fill(drafting);
  await page.reload();
  await field.waitFor();
  await page.evaluate(() => releaseCoverHold());
  await ready();
  await readyChip('pasted.png').waitFor();
  await readyChip(longName).waitFor();
  assert.equal(await field.inputValue(), drafting);

  // Hold the failure callback for a real aborted removal. A ready chip is
  // blocked as soon as its Remove starts and stays blocked until retried.
  await page.evaluate(() => {
    const tx = IDBTransaction.prototype;
    const abort = Object.getOwnPropertyDescriptor(tx, 'onabort');
    let removing;
    Object.defineProperty(tx, 'onabort', { ...abort, set(callback) {
      abort.set.call(this, event => {
        if (this === removing) window.finishFailedRemove = () => callback.call(this, event);
        else callback.call(this, event);
      });
    } });
    const error = Object.getOwnPropertyDescriptor(tx, 'onerror');
    Object.defineProperty(tx, 'onerror', { ...error, set(callback) {
      error.set.call(this, event => { if (this !== removing) callback.call(this, event); });
    } });
    const remove = IDBObjectStore.prototype.delete;
    IDBObjectStore.prototype.delete = function (id) {
      const request = remove.call(this, id);
      removing ??= this.transaction;
      return request;
    };
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (row) {
      const request = put.call(this, row);
      if (this.transaction === removing) removing.abort();
      return request;
    };
  });
  const removeFile = cover.getByRole('button', { name: 'Remove ' + longName, exact: true });
  await press(removeFile);
  await page.waitForFunction(() => Boolean(window.finishFailedRemove));
  assert.equal(await ask.isDisabled(), true, 'Ask waits for removal');
  assert.equal(await open.isDisabled(), true, 'composer handoff waits for removal');
  await field.press('Meta+Enter');
  await page.evaluate(() => finishFailedRemove());
  await cover.locator('.cover-answer-status').filter({ hasText: /abort|interrupt/i }).waitFor();
  assert.equal(await ask.isDisabled(), true, 'Ask stays blocked after a failed removal');
  assert.equal(await open.isDisabled(), true);
  assert.equal(await normal.isVisible(), false);

  await page.reload();
  await field.waitFor();
  await page.evaluate(() => releaseCoverHold());
  await ready();
  await removeFile.waitFor();
  assert.equal(await field.inputValue(), drafting);
  assert.equal(await ask.isDisabled(), true, 'Ask stays blocked after reloading a failed removal');
  assert.equal(await open.isDisabled(), true, 'composer handoff stays blocked after reloading a failed removal');
  await field.press('Meta+Enter');
  await press(removeFile);
  await removeFile.waitFor({ state: 'hidden' });
  assert.equal(await ask.isEnabled(), true, 'retrying removal unblocks the remaining draft');
  await press(plus);
  const afterRemoval = page.waitForEvent('filechooser');
  await press(choose);
  await (await afterRemoval).setFiles(file);
  await readyChip(longName).waitFor();

  let refusedMedia = 0;
  const failMediaRead = route => {
    if (route.request().method() === 'POST' && route.request().postDataJSON()?.name === 'media') {
      refusedMedia++;
      return route.abort();
    }
    return route.continue();
  };
  await page.route('**/api/view', failMediaRead);
  await press(open);
  await cover.locator('.cover-answer-status').filter({ hasText: /failed|network|interrupted/i }).waitFor();
  await page.unroute('**/api/view', failMediaRead);
  assert.ok(refusedMedia, 'the attempted transfer checked an attachment');
  assert.equal(await field.inputValue(), drafting, 'failed verification leaves the exact Ask draft');
  assert.equal(await chips.count(), 2);
  assert.equal(await normal.isVisible(), false, 'failed verification does not expose another sendable draft');

  if (phone) await press(ask); else await field.press('Meta+Enter');
  let sent;
  for (let i = 0; i < 40 && !sent; ++i) {
    const record = await control({ method: 'agent_view', actor, name: 'topic_messages',
      args: { topic_id: topic, limit: 20, direction: 'before' } });
    sent = record.items.find(item => item.body?.includes(drafting));
    if (!sent) await pause(150);
  }
  assert.ok(sent, 'sent attachment Ask reaches the record');
  assert.equal(sent.reply_to, first.id);
  const source = await control({ method: 'agent_view', actor, name: 'source',
    args: { source_ref: { kind: 'message', id: sent.id } } });
  assert.equal(source.intent, 'ask');
  assert.deepEqual(source.addressees, [agent]);
  assert.deepEqual(source.attachments.map(attachment => attachment.name).sort(), [longName, 'pasted.png'].sort());
  assert.equal(await field.inputValue(), '');
  assert.equal(await chips.count(), 0);

  await field.fill('Open the next file in the full composer.');
  await press(plus);
  const nextPicker = page.waitForEvent('filechooser');
  await press(choose);
  await (await nextPicker).setFiles(file);
  await readyChip(longName).waitFor();
  let allowSave, seenSave;
  const holdingSave = new Promise(resolve => { allowSave = resolve; });
  const saving = new Promise(resolve => { seenSave = resolve; });
  const holdSave = async route => {
    const command = route.request().postDataJSON();
    if (command?.kind === 'draft.save' && command.args?.body.includes('Open the next file')) {
      seenSave();
      await holdingSave;
    }
    return route.continue();
  };
  await page.route('**/api/command', holdSave);
  try {
    await press(open);
    await Promise.race([saving, pause(2400).then(() => assert.fail('the reply transfer did not save'))]);
    assert.equal(await normal.evaluate(node => node.readOnly), true, 'the destination is read-only until the cover retires');
    assert.equal(await page.locator('#reply-' + first.id + '-send').isDisabled(), true);
    assert.equal(await chips.count(), 0, 'the device transfer leaves one owner before the server save');
  } finally {
    allowSave();
    await page.unrouteAll({ behavior: 'wait' });
  }
  await normal.waitFor();
  assert.match(await normal.inputValue(), /Open the next file in the full composer\./);
  const reply = page.locator('.card-reply-composer').filter({ has: normal });
  await reply.getByRole('button', { name: 'Remove ' + longName, exact: true }).waitFor();
  assert.equal(await chips.count(), 0);
}
