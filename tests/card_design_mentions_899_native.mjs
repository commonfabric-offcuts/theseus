import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [output] = process.argv.slice(2);
assert.ok(output && process.env.AIM_CHROME_FOR_TESTING);
await mkdir(output, { recursive: true });
const { chromium } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const browser = await chromium.launch({ executablePath: process.env.AIM_CHROME_FOR_TESTING });
const child = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(child);

try {
  const { origin } = await control({ method: 'ready' });
  const solo = 'design-899-solo', shared = 'design-899-shared';
  await control({ method: 'navigation_topics', topics: [
    { id: solo, title: 'Design without a recipient' }, { id: shared, title: 'Design with a mention' },
  ] });
  const recipient = await control({ method: 'emoji_reactor', topic_id: shared, register: true });
  const second = await control({ method: 'second_reader', actor_id: recipient, workspace_id: 'w1' });
  const writer = await browser.newPage({ viewport: { width: 1280, height: 960 }, reducedMotion: 'reduce' });
  const reader = await browser.newPage({ viewport: { width: 1280, height: 960 } });
  const faults = [];
  for (const page of [writer, reader]) {
    page.setDefaultTimeout(10000);
    page.on('pageerror', error => faults.push(error.message));
  }
  const visit = async (page, host, topic) => {
    await page.goto(host + '/?topic=' + topic);
    await page.locator('body[data-ready=true]').waitFor();
  };
  const card = (page, id) => page.locator(`#messages .message-card[data-id="${id}"]`);
  const sheet = writer.locator('#new-message-sheet');
  const design = sheet.locator('#inline-design');
  const field = sheet.locator('#inline-writing-body');
  const prepare = async body => {
    await writer.locator('#new-message').click();
    await field.fill(body);
    await design.waitFor();
    assert.equal(await design.getAttribute('aria-pressed'), 'false', 'fresh pencil writing and mentions leave Design off');
    await design.click();
    assert.equal(await design.getAttribute('aria-pressed'), 'true');
    return sheet.locator('#inline-design-preview .designed-card');
  };
  const send = async () => {
    const sent = writer.waitForResponse(response => response.url().endsWith('/api/command') &&
      response.request().method() === 'POST' && response.request().postDataJSON()?.kind === 'message.send');
    await sheet.locator('#inline-send').click();
    const receipt = await (await sent).json();
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
    await writer.locator('#new-message-sheet[open]').waitFor({ state: 'hidden' });
    return receipt.result.message_id;
  };

  await visit(writer, origin, solo);
  await prepare('An opening without recipients.');
  await card(writer, await send()).locator('.designed-card').waitFor();

  await visit(writer, origin, shared);
  const token = '@cynthia';
  const body = token + ' KAPUT.';
  const preview = await prepare(body);
  await field.fill('KAPUT.');
  assert.equal(await design.getAttribute('aria-pressed'), 'true', 'removing a mention leaves Design on');
  await field.fill(body);
  assert.equal(await design.getAttribute('aria-pressed'), 'true', 'adding a mention leaves Design on');
  await preview.getByText('KAPUT.', { exact: true }).first().waitFor();
  assert.ok(!(await preview.textContent()).includes(token));
  await sheet.screenshot({ animations: 'disabled', path: join(output, 'design-preview.png') });
  const id = await send();
  const own = card(writer, id), ownFrame = own.locator('.designed-card');
  await ownFrame.getByText('KAPUT.', { exact: true }).first().waitFor();
  assert.ok(!(await ownFrame.textContent()).includes(token));
  await ownFrame.screenshot({ animations: 'disabled', path: join(output, 'design-sent.png') });
  await own.getByRole('button', { name: 'See the plain message' }).click();
  assert.ok((await own.locator(':scope > .message-preview').textContent()).includes(token));
  await own.getByRole('button', { name: 'Hide the plain message' }).click();

  await own.hover({ position: { x: 24, y: 18 } });
  await writer.getByRole('button', { name: 'More for this message', exact: true }).click();
  await writer.getByRole('menuitem', { name: 'Redesign…', exact: true }).click();
  const redesign = writer.getByRole('dialog', { name: 'Redesign this card' });
  const redesigned = redesign.locator('.design-picker-beside .designed-card');
  await redesigned.getByText('KAPUT.', { exact: true }).first().waitFor();
  assert.ok(!(await redesigned.textContent()).includes(token));
  await redesign.screenshot({ animations: 'disabled', path: join(output, 'design-redesign.png') });
  await redesign.getByRole('button', { name: 'Cancel', exact: true }).click();

  const boldBody = '**@cynthia: KAPUT**';
  const bold = await control({ method: 'agent_message', sender: 'person', operation_id: '899-bold',
    topic_id: shared, whole_topic: true, body: boldBody, post_args: {
      addressees: [recipient], intent: 'tell',
      design: { family: 'broadsheet', face: 'playfair-display', crop: 'whole', loudness: 1, seed: 17,
        palette: { ground: '#f5f0e4', ink: '#282225', accent: '#8b2e3f' } },
    } });
  assert.equal(bold.status, 'committed', JSON.stringify(bold));
  for (const [message, source] of [[id, body], [bold.result.message_id, boldBody]]) {
    await visit(reader, second.origin, shared);
    const received = card(reader, message);
    const drawn = received.locator('.designed-card [data-designed-words]').filter({ hasText: 'KAPUT' }).first();
    await drawn.waitFor();
    await drawn.hover();
    assert.ok(!(await received.locator('.designed-card').textContent()).includes(token));
    if (source === boldBody) {
      assert.equal(await drawn.locator('strong').textContent(), 'KAPUT');
      await received.locator('.designed-card').screenshot({ animations: 'disabled', path: join(output, 'design-bold.png') });
    }
    const offsets = await drawn.evaluate(async host => {
      const { drawnText, sourcePosition } = await import('/message-format.mjs');
      const walker = document.createTreeWalker(host, NodeFilter.SHOW_TEXT);
      let text = walker.nextNode();
      while (text && !text.data.includes('KAPUT')) text = walker.nextNode();
      const from = text.data.indexOf('KAPUT');
      const range = document.createRange();
      range.setStart(text, from);
      range.setEnd(text, from + 'KAPUT'.length);
      getSelection().removeAllRanges();
      getSelection().addRange(range);
      return [drawnText(host), sourcePosition(text, from), sourcePosition(text, from + 5, true)];
    });
    assert.deepEqual(offsets, [source, source.indexOf('KAPUT'), source.indexOf('KAPUT') + 5]);
    await reader.keyboard.press('Enter');
    const reply = reader.locator('#reader[open] #writing-body');
    await reply.waitFor();
    assert.match(await reply.inputValue(), /^> KAPUT(?:\n|$)/);
  }
  assert.deepEqual(faults, []);
  console.log('PASS designs with and without recipients, preview and Redesign, second-reader text and exact quote.');
} finally {
  await browser.close();
  child.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null }, errors());
}
