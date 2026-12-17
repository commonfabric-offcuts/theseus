import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { Api } from '../web/api.mjs';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine = 'chromium', filter = ''] = process.argv.slice(2);
await mkdir(out, { recursive: true });
const { [engine]: driver } = await import(pathToFileURL(process.env.AIM_PLAYWRIGHT_CORE + '/index.mjs'));
const build = pencilBuild(['inline-composer.mjs', 'cover-ask.mjs', 'sheet-dossier-reply.mjs',
  'pencil-conversation.mjs', 'writing-helpers.mjs']);
const browser = await driver.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
const surfaces = ['dossier', 'reply', 'conversation', 'destination', 'outcome', 'inline',
  'for-you', 'agent', 'agent-ask', 'pop-out', 'cover', 'posted'];
const teamPage = name => ['agent', 'agent-ask', 'for-you'].includes(name);
const committed = answer => {
  assert.equal(answer.status, 'committed', JSON.stringify(answer.error));
  return answer.result;
};

async function open(page, control, name, destinationGate) {
  const { origin, token, instance_id, agent, actor } = await control({ method: 'ready' });
  const visit = async path => {
    await page.goto(origin + '/?' + path);
    await page.locator('body[data-ready=true]').waitFor();
    await verifyPencilBuild(page, build);
  };
  if (teamPage(name)) {
    await control({ method: name === 'for-you' ? 'agent-card-waits' : 'agent-day' });
    await visit('topic=t1');
    if (name !== 'for-you') {
      await page.locator('#topic-team-link').click();
      if (name === 'agent-ask') {
        await page.locator('[data-team-actor="agent-a"] .agent-card-ask-chip').click();
        return page.locator('#new-message-sheet[open] #inline-writing-body');
      }
      await page.locator('[data-team-actor="agent-a"] .pill-name').click();
      return page.getByRole('textbox', { name: 'Message smarter-agent' });
    }
    const panel = page.locator('.for-you-window');
    await panel.locator('.floating-window-title').click();
    await panel.getByRole('button', { name: 'Reply…', exact: true }).first().click();
    return panel.locator('.card-reply-composer textarea[id$="-writing-body"]:visible');
  }
  const api = new Api(token, (path, init) => fetch(new URL(path, origin),
    { ...init, headers: { ...init.headers, Origin: origin } }));
  const { authority: { authority_id, authority_epoch } } = await api.bootstrap();
  const command = async (kind, target, args, expected) => committed(await api.command({
    v: 1, instance_id, operation_id: randomUUID(), kind, target, args,
    expected: { authority: { authority_id, authority_epoch }, ...expected },
  }));
  if (['conversation', 'outcome', 'posted'].includes(name) || destinationGate) {
    const target = { workspace_id: 'w1' };
    const { workspace } = await api.view('workspace', target);
    const member = await command('workspace.member_set', target, { actor_id: agent, present: true }, { workspace_revision: workspace.version });
    await command('workspace.coordinator_set', target, { actor_id: agent }, { workspace_revision: member.version });
  }
  const topic_id = 'station-notes';
  const [topic] = await control({ method: 'navigation_topics', topics: [
    { id: topic_id, title: 'Station notes', participants: [agent] }, { id: 'trellis', title: 'Trellis reports' },
  ] });
  let root = committed(topic).message_id, reply;
  if (name === 'reply') await command('dossier_order.set', {}, { enabled: true }, { order_revision: 0 });
  if (['reply', 'inline', 'pop-out', 'cover'].includes(name)) {
    const post = async args => committed(await control({ method: 'agent_message', operation_id: randomUUID(),
      topic_id, body: 'The station is open.', whole_topic: true, post_args: { intent: 'tell', addressees: [actor], ...args } }));
    if (name === 'cover') root = (await post({ divergence_reason: 'Separate cover for the station.' })).message_id;
    reply = (await post({ reply_to: root, reply_without_quote: 'Another station report.' })).message_id;
    if (name === 'cover') committed(await control({ method: 'stack_act', kind: 'stack.birth', operation_id: randomUUID(),
      sender: agent, message_id: root, args: { reply_id: reply, nature: 'Build', done_when: 'Report the weather.', stands: 'The forecast is ready.' } }));
  }
  await visit(name === 'outcome' ? 'workspace=w1' : 'topic=' + topic_id);
  if (destinationGate) await page.route('**/api/view*', async route => {
    if (route.request().postDataJSON().name === 'conversation') await destinationGate;
    await route.continue();
  });
  const stack = page.locator('#messages .reply-stack[data-dossier="' + root + '"]');
  const replyField = '.card-reply-composer textarea[id$="-writing-body"]';
  if (name === 'cover') return stack.locator('.cover-ask-field');
  if (name === 'inline') {
    await stack.locator('.stack-head:visible').first().hover();
    await stack.locator(':scope > .stack-tools [data-tool="reply"]').click();
    return stack.locator(replyField);
  }
  if (name === 'pop-out') {
    const card = stack.locator('.message-card[data-id="' + reply + '"]');
    await card.locator('.message-author').hover();
    await card.getByRole('button', { name: 'Pop out message', exact: true }).click();
    const panel = page.locator('[data-window-message="' + reply + '"]');
    await panel.getByRole('button', { name: 'Reply', exact: true }).click();
    return panel.locator(replyField);
  }
  if (name === 'reply') {
    await page.locator('[data-single-dossier-view] [data-center-dossier][data-dossier="' + root + '"]').waitFor();
    await page.locator('#new-message').click();
    return page.locator('#new-message-sheet[open] #inline-center-dossier-reply').locator(replyField);
  }
  if (['conversation', 'outcome', 'posted'].includes(name) || destinationGate) await page.keyboard.press('Alt+c');
  else await page.locator('#new-message').click();
  const field = page.locator('#new-message-sheet[open] #inline-writing-body');
  if (destinationGate) await page.getByText('Reading Conversation…', { exact: true }).waitFor();
  if (name === 'posted') {
    await field.fill('What is the forecast?');
    await page.locator('#inline-send:enabled').click();
    return page.locator('.sheet-dossier-reply textarea');
  }
  if (name === 'destination') {
    await field.fill('#trellis');
    await field.press('End');
    await page.getByRole('option', { name: /Trellis reports/ }).click();
  }
  return field;
}

async function paste(field) {
  await field.focus();
  assert.ok(await field.evaluate(async node => {
    const canvas = document.createElement('canvas');
    canvas.width = 12; canvas.height = 8;
    canvas.getContext('2d').fillRect(0, 0, 12, 8);
    const png = await new Promise(resolve => canvas.toBlob(resolve));
    const data = new DataTransfer();
    data.items.add(new File([png], 'station.png', { type: 'image/png' }));
    const event = new Event('paste', { bubbles: true, cancelable: true });
    Object.defineProperty(event, 'clipboardData', { value: data });
    node.dispatchEvent(event);
    return event.defaultPrevented;
  }), 'the editor accepted the picture paste');
}

async function check(name, held, { reopen = false, slow = false } = {}) {
  const label = name + (slow ? '-slow-' : '-') + (reopen ? 'reopen' : held ? 'uploading' : 'ready');
  const child = spawn('/usr/bin/python3', teamPage(name) ? ['-IB', 'tests/fixtures/team_page.py', '--long-agent']
    : ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
  const { control, exit } = fixtureControl(child);
  const page = await browser.newPage({ viewport: { width: 1360, height: 900 }, reducedMotion: 'reduce' });
  page.setDefaultTimeout(5500);
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  let resolveDestination;
  const destination = new Promise(resolve => { resolveDestination = resolve; });
  const errors = [], commands = [];
  const sends = () => commands.filter(request => ['message.send', 'message.post'].includes(request.kind));
  page.on('pageerror', error => errors.push(error.message));
  try {
    const field = await open(page, control, name, slow && destination);
    await field.waitFor();
    await field.fill('');
    page.on('request', request => {
      if (new URL(request.url()).pathname === '/api/command') commands.push(request.postDataJSON());
    });
    await page.route('**/api/media/upload', async route => { await gate; await route.continue(); });
    const upload = page.waitForRequest('**/api/media/upload').catch(() => null);
    await paste(field);
    assert.ok(await upload, 'paste started the upload');
    const published = page.waitForResponse('**/api/media/upload').catch(() => null);
    if (!held) {
      release();
      // Cover Ask renders a file chip with readiness in its accessible name.
      if (name === 'cover') await page.locator('.cover-ask-chips .image-open[aria-label*="station.png · Ready"]').first().waitFor();
      else await page.locator('.image-choice:visible').filter({ hasText: /station.png · Ready/ }).first().waitFor();
    }
    assert.equal(await field.evaluate(node => node === document.activeElement), true, 'paste kept focus');
    const sent = page.waitForResponse(response => new URL(response.url()).pathname === '/api/command' &&
      ['message.send', 'message.post'].includes(response.request().postDataJSON().kind)).catch(() => null);
    const lookup = slow && name === 'destination' && page.waitForResponse(response =>
      new URL(response.url()).pathname === '/api/view' && response.request().postDataJSON().name === 'conversation');
    await page.keyboard.press('Meta+Enter');
    resolveDestination();
    if (lookup) await (await lookup).finished();
    if (held) {
      assert.equal(sends().length, 0, 'no premature send');
      if (reopen) {
        const sheet = page.locator('#new-message-sheet[open]');
        await page.keyboard.press('Escape');
        await sheet.waitFor({ state: 'hidden' });
        await page.keyboard.press('Alt+c');
        await field.waitFor();
      }
      release();
    }
    const media = committed(await (await published).json());
    if (reopen) {
      await page.locator('.sheet-dossier-reply .image-choice').filter({ hasText: /station.png · Ready/ }).waitFor();
      await page.locator('.sheet-dossier-reply button[type=submit]:enabled').waitFor();
      assert.equal(sends().length, 0, 'closing cancelled the queued send and kept the picture');
      await field.press('Meta+Enter');
    }
    const response = await sent;
    assert.ok(response, 'single Cmd-Return did not send');
    const receipt = committed(await response.json());
    assert.ok(receipt.message_id);
    await page.screenshot({ path: out + '/' + engine + '-' + label + '.png', animations: 'disabled' });
    assert.equal(sends().length, 1);
    assert.ok(media.media_id);
    const [send] = sends();
    const prepared = commands.filter(request => request.kind === 'submission.prepare');
    if (send.kind === 'message.send') {
      assert.equal(prepared.length, 1);
      assert.equal(prepared[0].args.submission_id, send.args.submission_id);
    }
    const writing = send.kind === 'message.post' ? send.args : prepared[0].args.visible_reply;
    assert.deepEqual(writing.attachments, [{ id: media.media_id }]);
    if (name === 'destination') assert.equal(send.target.topic_id, 'trellis');
    if (name.startsWith('agent')) assert.deepEqual(writing.addressees, ['agent-a']);
    if (name === 'agent-ask') assert.equal(writing.intent, 'ask');
    if (name === 'dossier' && held) {
      // Exercise a second send on the same editor, without a reload.
      if (!await field.isVisible()) await page.locator('#new-message').click();
      await field.fill('Another picture');
      const second = page.waitForResponse('**/api/media/upload').catch(() => null);
      await paste(field);
      const next = committed(await (await second).json());
      await page.locator('.image-choice:visible').filter({ hasText: /station.png · Ready/ }).first().waitFor();
      const sentAgain = page.waitForResponse(response => new URL(response.url()).pathname === '/api/command' &&
        response.request().postDataJSON().kind === 'message.send').catch(() => null);
      await page.keyboard.press('Meta+Enter');
      assert.notEqual(committed(await (await sentAgain).json()).message_id, receipt.message_id);
      assert.equal(sends().length, 2);
      const again = commands.filter(command => command.kind === 'submission.prepare').at(-1).args.visible_reply;
      assert.equal(again.body, 'Another picture');
      assert.deepEqual(again.attachments, [{ id: next.media_id }]);
    }
    assert.deepEqual(errors, []);
    console.log('PASS', engine, label, receipt.message_id, media.media_id);
  } catch (error) {
    await page.screenshot({ path: out + '/' + engine + '-' + label + '-failure.png' }).catch(() => {});
    console.error('FAIL', engine, label, commands.map(command => command.kind), errors, error.message.slice(0, 600));
    process.exitCode = 1;
  } finally {
    resolveDestination();
    release();
    await page.close();
    child.stdin.end();
    await exit;
  }
}

try {
  for (const held of [true, false]) for (const name of surfaces)
    if ((name + '-' + (held ? 'uploading' : 'ready')).match(filter)) await check(name, held);
  if ('posted-reopen'.match(filter)) await check('posted', true, { reopen: true });
  if ('destination-slow-uploading'.match(filter)) await check('destination', true, { slow: true });
  for (const held of [true, false])
    if (('conversation-slow-' + (held ? 'uploading' : 'ready')).match(filter))
      await check('conversation', held, { slow: true });
} finally { await browser.close(); }
