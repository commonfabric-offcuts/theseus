import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, readFile } from 'node:fs/promises';
import { Api } from '../web/api.mjs';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const { chromium, webkit } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const build = pencilBuild(['sheet-dossier.mjs', 'sheet-dossier-reply.mjs', 'sheet-dense.css']);
const output = process.argv[2];
const png = await readFile(new URL('fixtures/media/one.png', import.meta.url));
const question = 'Could you check the weather station notes?';
const passage = 'weather station notes';
const paragraphs = ['The north station reported clear skies.', 'The afternoon summary is ready.'];
const long = Array.from({ length: 22 }, (_, i) => 'Station reading number ' + (i + 1) + ' was recorded.');

function geometry(node) {
  const card = node.closest('article').getBoundingClientRect();
  const scroll = node.closest('[data-dossier-scroll]').getBoundingClientRect();
  return { top: card.top - scroll.top, bottom: card.bottom - scroll.bottom, height: card.height,
    viewport: scroll.height };
}

async function verify(page, facts, key) {
  page.setDefaultTimeout(10000);
  await page.goto(facts.origin + '/?workspace=w1');
  await page.locator('body[data-ready=true]').waitFor();
  await verifyPencilBuild(page, build);
  const sheet = page.locator('#new-message-sheet');
  await page.getByRole('button', { name: 'New message', exact: true }).click();
  await sheet.getByRole('tab', { name: 'Conversation', exact: true }).click();
  const field = sheet.locator('#inline-writing-body');
  await field.fill(question);
  await page.waitForFunction(() => !document.getElementById('inline-send').disabled);
  const response = page.waitForResponse(reply => reply.url().endsWith('/api/command') &&
    reply.request().postDataJSON()?.kind === 'message.post');
  await field.press('Meta+Enter');
  const post = await (await response).json();
  assert.equal(post.status, 'committed');
  const root = post.result.message_id;
  const scroll = sheet.getByRole('region', { name: 'Dossier messages' });
  await scroll.getByText(question, { exact: true }).waitFor();
  const composer = sheet.getByRole('region', { name: 'Posted dossier' });
  const replyField = composer.getByRole('textbox', { name: 'Reply', exact: true });
  const target = composer.locator('#inline-dossier-reply-target');
  await replyField.waitFor();
  await target.filter({ hasText: question }).waitFor();
  assert.equal(await composer.getByRole('button', { name: 'Reply', exact: true }).count(), 0);
  assert.equal(await replyField.evaluate(field => field === document.activeElement), false, 'opening the reply does not steal focus');

  async function reply(name, body) {
    const result = await control({ method: 'agent_message', operation_id: key + '-' + name, topic_id: facts.topic,
      whole_topic: true, body, post_args: { reply_to: root, part: true, addressees: [facts.actor], intent: 'tell',
        reply_passage: { source: { kind: 'message', id: root, revision: 1 },
          start: question.indexOf(passage), end: question.indexOf(passage) + passage.length } } });
    assert.equal(result.status, 'committed', JSON.stringify(result));
    return result.result.message_id;
  }

  const cue = sheet.getByRole('button', { name: 'New below', exact: true });
  const atBottom = () => scroll.evaluate(node => { node.scrollTop = node.scrollHeight; });
  await reply('initial', ['Initial details start here.', ...long].join('\n\n'));
  await scroll.getByText(long.at(-1), { exact: true }).waitFor();
  await atBottom();
  await reply('two-paragraphs', paragraphs.join('\n\n'));
  const short = scroll.getByText(paragraphs[1], { exact: true });
  await short.waitFor();
  const visible = await short.evaluate(geometry);
  assert.ok(visible.top >= -2 && visible.bottom <= 2, JSON.stringify(visible));
  assert.equal(await cue.isVisible(), false);

  await atBottom();
  await reply('tall', ['Long report starts here.', ...long].join('\n\n'));
  const tall = scroll.getByText('Long report starts here.', { exact: true });
  await tall.waitFor();
  const start = await tall.evaluate(geometry);
  assert.ok(Math.abs(start.top) <= 2 && start.height > start.viewport, JSON.stringify(start));

  await scroll.evaluate(node => { node.scrollTop = 60; });
  const top = await scroll.evaluate(node => node.scrollTop);
  await reply('cue', 'The report has been filed.');
  await cue.waitFor();
  assert.ok(Math.abs(await scroll.evaluate(node => node.scrollTop) - top) <= 2, 'live arrival preserves the scroll position');
  await cue.click();
  const last = await scroll.getByText('The report has been filed.', { exact: true }).evaluate(geometry);
  assert.ok(last.top >= -2 && last.bottom <= 2, JSON.stringify(last));
  assert.equal(await cue.isVisible(), false);

  for (let n = 1; n <= 7; n++) await reply('filler-' + n, 'Follow-up number ' + n);
  await scroll.getByText('Follow-up number 7', { exact: true }).waitFor();
  const initial = scroll.getByText('Initial details start here.', { exact: true });
  await initial.evaluate(node => {
    const scroll = node.closest('[data-dossier-scroll]');
    scroll.scrollTop += node.closest('article').getBoundingClientRect().top - scroll.getBoundingClientRect().top + 32;
  });
  const position = await initial.evaluate(geometry);
  const boundary = 'The newest note crossed the page boundary.';
  const parent = await reply('boundary', boundary);
  await cue.waitFor();
  assert.ok(Math.abs((await initial.evaluate(geometry)).top - position.top) <= 2, 'the visible card survives a page rollover');
  await target.filter({ hasText: boundary }).waitFor();
  if (output) await page.screenshot({ path: output + '/' + key + '-new-below.png', animations: 'disabled' });
  await cue.click();

  const plus = composer.getByRole('button', { name: 'Add to this message', exact: true });
  const send = composer.getByRole('button', { name: 'Send reply', exact: true });
  const size = await plus.boundingBox();
  assert.ok(size.width >= 44 && size.height >= 44, 'the plus is at least 44px square');
  await plus.click();
  if (output) await page.screenshot({ path: output + '/' + key + '-plus.png', animations: 'disabled' });
  const fileChooser = page.waitForEvent('filechooser');
  await composer.getByRole('button', { name: 'Add image', exact: true }).click();
  await (await fileChooser).setFiles({ name: 'chosen.png', mimeType: 'image/png', buffer: png });
  await composer.getByRole('button', { name: 'chosen.png · Ready', exact: true }).waitFor();
  const newer = 'A newer note arrived during image selection.';
  await reply('image-pin', newer);
  await scroll.getByText(newer, { exact: true }).waitFor();
  assert.match(await target.innerText(), /crossed the page boundary/);
  assert.equal(await replyField.inputValue(), '');

  async function transfer(type, name) {
    const handled = await replyField.evaluate((field, { type, name, bytes }) => {
      const dt = new DataTransfer();
      dt.items.add(new File([Uint8Array.from(atob(bytes), char => char.charCodeAt(0))], name, { type: 'image/png' }));
      const event = type === 'paste'
        ? new ClipboardEvent(type, { bubbles: true, cancelable: true, clipboardData: dt })
        : new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: dt });
      return !field.dispatchEvent(event);
    }, { type, name, bytes: png.toString('base64') });
    assert.equal(handled, true);
    await composer.getByRole('button', { name: name + ' · Ready', exact: true }).waitFor();
  }
  await transfer('paste', 'pasted.png');
  await transfer('drop', 'dropped.png');
  await composer.getByRole('button', { name: 'Remove chosen.png', exact: true }).click();
  await composer.getByRole('button', { name: 'chosen.png · Ready', exact: true }).waitFor({ state: 'detached' });
  if (output) await page.screenshot({ path: output + '/' + key + '-images.png', animations: 'disabled' });
  const published = page.waitForResponse(result => result.url().endsWith('/api/command') &&
    result.request().postDataJSON()?.kind === 'message.send');
  await send.click();
  const receipt = await (await published).json();
  assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
  const message = await facts.api.view('source', { kind: 'message', id: receipt.result.message_id });
  assert.equal(message.reply_to, parent);
  assert.equal(message.body, '');
  assert.deepEqual(message.attachments.map(item => item.name).sort(), ['dropped.png', 'pasted.png']);
  await composer.getByText('Reply sent', { exact: true }).waitFor();
  assert.equal(await replyField.evaluate(field => field === document.activeElement), true);
  assert.equal(await replyField.inputValue(), '');
}

try {
  if (output) await mkdir(output, { recursive: true });
  const facts = await control({ method: 'ready' });
  const api = new Api(facts.token, (path, init) => fetch(new URL(path, facts.origin),
    { ...init, headers: { ...init.headers, Origin: facts.origin } }));
  const { authority: { authority_id, authority_epoch } } = await api.bootstrap();
  const target = { workspace_id: 'w1' };
  const { workspace } = await api.view('workspace', target);
  const command = (kind, operation_id, version, args) => api.command({ v: 1,
    instance_id: facts.instance_id, operation_id, kind, target, args,
    expected: { authority: { authority_id, authority_epoch }, workspace_revision: version } });
  const member = await command('workspace.member_set', '169-member', workspace.version,
    { actor_id: facts.agent, present: true });
  assert.equal(member.status, 'committed');
  const coordinator = await command('workspace.coordinator_set', '169-coordinator', member.result.version,
    { actor_id: facts.agent });
  assert.equal(coordinator.status, 'committed');
  facts.topic = workspace.conversation_id;
  facts.api = api;
  for (const [name, engine, executablePath] of [
    ['webkit', webkit, process.env.AIM_WEBKIT], ['chromium', chromium, process.env.AIM_CHROME],
  ]) {
    const browser = await engine.launch({ executablePath });
    try {
      for (const width of [390, 1280]) {
        const theme = (name === 'webkit') === (width === 390) ? 'light' : 'dark';
        const context = await browser.newContext({ viewport: { width, height: 844 }, hasTouch: width === 390,
          colorScheme: theme, reducedMotion: 'reduce' });
        try { await verify(await context.newPage(), facts, name + '-' + width + '-' + theme); }
        finally { await context.close(); }
        console.log(name + ' ' + width + ' dossier arrivals and reply images passed');
      }
    } finally { await browser.close(); }
  }
} finally {
  fixture.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null });
  assert.equal(errors(), '');
}
