import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { Api } from '../web/api.mjs';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine = 'chromium', filter = '', look = 'black'] = process.argv.slice(2);
await mkdir(out, { recursive: true });
const { [engine]: driver } = await import(pathToFileURL(process.env.AIM_PLAYWRIGHT_CORE + '/index.mjs'));
const build = pencilBuild(['inline-composer.mjs', 'cover-ask.mjs', 'sheet-dossier-reply.mjs',
  'pencil-conversation.mjs', 'writing-helpers.mjs', 'reader.mjs', 'opening-view.mjs', 'opening.mjs',
  'uploads.mjs', 'upload-state.mjs', 'editor.mjs']);
const browser = await driver.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
const surfaces = ['dossier', 'reply', 'conversation', 'destination', 'outcome', 'inline',
  'for-you', 'agent', 'agent-ask', 'pop-out', 'cover', 'posted', 'reader', 'opening'];
const teamPage = name => ['agent', 'agent-ask', 'for-you'].includes(name);
const committed = answer => {
  assert.equal(answer.status, 'committed', JSON.stringify(answer.error));
  return answer.result;
};

async function open(page, control, name, destinationGate, facts) {
  const { origin, token, instance_id, agent, actor } = await control({ method: 'ready' });
  const visit = async path => {
    await page.goto(origin + '/?' + path);
    await page.locator('body[data-ready=true]').waitFor();
    assert.equal(await page.locator('html').getAttribute('data-look'), look);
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
  Object.assign(facts, { api, agent });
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
  if (name === 'opening') {
    await visit('workspace=w1&opening=' + randomUUID() + '&opening_topic=' + randomUUID());
    await page.locator('#opening-title-input').fill('Arrival times');
    return page.locator('#opening-body');
  }
  if (name === 'reader') {
    await visit('topic=' + topic_id + '&message=' + root);
    return page.locator('#reader[open] #writing-body');
  }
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
    await page.locator('#new-message-sheet[open]').getByRole('tab', { name: 'Reply', exact: true }).click();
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

async function paste(field, count = 1, onEnter = false, empty = false) {
  await field.focus();
  await field.evaluate(async (node, { count, onEnter, empty }) => {
    const canvas = document.createElement('canvas');
    canvas.width = 12; canvas.height = 8;
    canvas.getContext('2d').fillRect(0, 0, 12, 8);
    const png = await new Promise(resolve => canvas.toBlob(resolve));
    const data = new DataTransfer();
    for (let i = 0; i < count; ++i)
      data.items.add(new File(empty ? [] : [png], i ? 'second.png' : 'station.png', { type: 'image/png' }));
    const event = new Event('paste', { bubbles: true, cancelable: true });
    Object.defineProperty(event, 'clipboardData', { value: data });
    const dispatch = () => {
      window.pasteStart = performance.now();
      node.dispatchEvent(event);
      if (!event.defaultPrevented) throw Error('The editor did not accept the picture paste');
    };
    if (onEnter) window.pasteOnEnter = dispatch;
    else dispatch();
  }, { count, onEnter, empty });
}

async function check(name, held, { reopen = false, slow = false, gap, count = 1, body = '', click = false, edit = false, rejected = false } = {}) {
  const action = rejected ? 'rejected' : edit ? 'edit' : click ? 'button' : reopen ? 'reopen' : gap != null ? 'gap' + gap : held ? 'uploading' : 'ready';
  const label = name + (slow ? '-slow-' : '-') + action;
  const child = spawn('/usr/bin/python3', teamPage(name) ? ['-IB', 'tests/fixtures/team_page.py', '--long-agent']
    : ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
  const { control, exit } = fixtureControl(child);
  const page = await browser.newPage({ viewport: { width: 1360, height: 900 }, reducedMotion: 'reduce' });
  await page.addInitScript(value => {
    localStorage.setItem('theseus-look', value);
    // Dispatch the zero-gap paste just before the app sees a real Cmd-Return.
    // No Playwright round trip, repaint or upload response can intervene.
    window.addEventListener('keydown', event => {
      if (event.key !== 'Enter' || !event.metaKey) return;
      window.pasteOnEnter?.();
      delete window.pasteOnEnter;
      if (window.pasteStart != null)
        window.pasteToEnter = Math.round(performance.now() - window.pasteStart);
    }, true);
  }, look);
  page.setDefaultTimeout(5500);
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  let resolveDestination;
  const destination = new Promise(resolve => { resolveDestination = resolve; });
  const errors = [], commands = [];
  const isSend = request => ['message.send', 'message.post', 'opening.publish'].includes(request.kind);
  const sends = () => commands.filter(isSend);
  page.on('pageerror', error => errors.push(error.message));
  try {
    const facts = {};
    const field = await open(page, control, name, slow && destination, facts);
    await field.waitFor();
    await field.fill(body);
    page.on('request', request => {
      if (new URL(request.url()).pathname === '/api/command') commands.push(request.postDataJSON());
    });
    if (rejected) {
      await paste(field, 1, true, true);
      await page.keyboard.press('Meta+Enter');
      const failure = page.locator('.image-choice:visible').filter({ hasText: /empty image/i }).first();
      await failure.waitFor();
      assert.equal(sends().length, 0, 'the caption must not be sent on its own');
      await page.screenshot({ path: out + '/' + engine + '-' + label + '-warning.png', animations: 'disabled' });
      if (name !== 'opening') await failure.locator('.image-open').click();
      await failure.getByRole('button', { name: /^Remove/ }).click();
      await failure.waitFor({ state: 'hidden' });
      assert.equal(await field.inputValue(), body);
    }
    await page.route('**/api/media/upload', async route => { await gate; await route.continue(); });
    const upload = page.waitForRequest('**/api/media/upload').catch(() => null);
    const published = [];
    page.on('response', response => {
      if (new URL(response.url()).pathname === '/api/media/upload') published.push(response.json().then(committed));
    });
    if (!held) release();
    const sent = page.waitForResponse(response => new URL(response.url()).pathname === '/api/command' &&
      isSend(response.request().postDataJSON())).catch(() => null);
    await paste(field, count, gap === 0 && !click);
    // Do not wait for media.begin, a repaint or even the first request before pressing Send.
    if (gap) await page.waitForTimeout(gap);
    if (gap == null) assert.ok(await upload, 'paste started the upload');
    if (gap == null && !held) {
      // Cover Ask renders a file chip with readiness in its accessible name.
      if (name === 'cover') await page.locator('.cover-ask-chips .image-open[aria-label*="station.png · Ready"]').first().waitFor();
      else await page.locator('.image-choice:visible').filter({ hasText: /station.png · Ready/ }).first().waitFor();
    }
    const lookup = slow && name === 'destination' && page.waitForResponse(response =>
      new URL(response.url()).pathname === '/api/view' && response.request().postDataJSON().name === 'conversation');
    if (gap == null) assert.equal(await field.evaluate(node => node === document.activeElement), true, 'paste kept focus');
    if (click) await page.locator(name === 'reader' ? '#send-reply' : '#opening-send').click();
    else await page.keyboard.press('Meta+Enter');
    const elapsed = await page.evaluate(() => window.pasteToEnter);
    if (!click) assert.ok(Number.isFinite(elapsed), 'the page received Cmd-Return after paste');
    assert.ok(await upload, 'paste started the upload');
    resolveDestination();
    if (lookup) await (await lookup).finished();
    if (held) {
      assert.equal(sends().length, 0, 'no premature send');
      if (['reader', 'opening'].includes(name)) {
        const status = page.locator(name === 'reader' ? '#save-state' : '#opening-save-state');
        assert.match(await status.textContent(), /Sending/);
        await page.screenshot({ path: out + '/' + engine + '-' + label + '-waiting.png', animations: 'disabled' });
        if (edit) await field.fill('New writing');
      }
      if (reopen) {
        const sheet = page.locator('#new-message-sheet[open]');
        await page.keyboard.press('Escape');
        await sheet.waitFor({ state: 'hidden' });
        await page.keyboard.press('Alt+c');
        await field.waitFor();
      }
      release();
    }
    if (edit) {
      await page.locator('.image-choice:visible').filter({ hasText: /station.png · Ready/ }).first().waitFor();
      await page.locator(name === 'reader' ? '#send-reply:enabled' : '#opening-send:enabled').waitFor();
      assert.equal(await field.inputValue(), 'New writing');
      assert.equal(sends().length, 0, 'editing cancelled the queued send');
      await field.press('Meta+Enter');
    }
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
    if (name === 'opening') {
      await page.waitForURL(url => url.searchParams.get('topic') === receipt.topic.id);
      await page.locator('body[data-ready=true]').waitFor();
    }
    await page.screenshot({ path: out + '/' + engine + '-' + label + '.png', animations: 'disabled' });
    assert.equal(sends().length, 1);
    const media = await Promise.all(published);
    assert.equal(media.length, count);
    assert.equal(new Set(media.map(file => file.media_id)).size, count);
    const [send] = sends();
    const prepared = commands.filter(request => request.kind === 'submission.prepare');
    if (send.kind === 'message.send') {
      assert.equal(prepared.length, 1);
      assert.equal(prepared[0].args.submission_id, send.args.submission_id);
    }
    const writing = name === 'opening' ? commands.filter(command => command.kind === 'opening.save').at(-1).args
      : send.kind === 'message.post' ? send.args : prepared[0].args.visible_reply;
    const order = ['station.png', 'second.png'].slice(0, count)
      .map(name => media.find(file => file.name === name).media_id);
    assert.deepEqual(writing.attachments.map(ref => ref.id), order);
    if (body || edit) assert.equal(writing.body, edit ? 'New writing' : name === 'cover' ? '> Separate cover for the station.\n\n' + body : body);
    if (body.startsWith('@')) {
      const message = await facts.api.view('source', { kind: 'message', id: receipt.message_id });
      assert.deepEqual(message.addressees, [facts.agent]);
    }
    if (name === 'destination') assert.equal(send.target.topic_id, 'trellis');
    if (name.startsWith('agent')) assert.deepEqual(writing.addressees, ['agent-a']);
    if (name === 'agent-ask') assert.equal(writing.intent, 'ask');
    if (name === 'dossier' && held && gap == null) {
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
    console.log('PASS', engine, look, label, click ? 'click' : elapsed + 'ms', receipt.message_id, media.map(file => file.media_id).join(','));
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
  for (const name of ['reader', 'opening', 'dossier', 'reply', 'conversation', 'destination', 'inline', 'cover', 'posted']) {
    if ((name + '-gap0').match(filter)) await check(name, true, { gap: 0, count: 2,
      body: ['reader', 'dossier', 'inline'].includes(name) ? '@fixture-notebook-agent Two pictures' : 'Two pictures' });
    if ((name + '-gap30').match(filter)) await check(name, false, { gap: 30 });
    if ((name + '-rejected').match(filter)) await check(name, true, { rejected: true, body: 'Picture caption', gap: 0 });
    if (['reader', 'opening'].includes(name) && (name + '-edit').match(filter)) await check(name, true, { edit: true, gap: 0 });
    if (['reader', 'opening'].includes(name) && (name + '-button').match(filter)) await check(name, true, { click: true, gap: 0 });
  }
  for (const held of [true, false]) for (const name of surfaces)
    if ((name + '-' + (held ? 'uploading' : 'ready')).match(filter)) await check(name, held);
  if ('posted-reopen'.match(filter)) await check('posted', true, { reopen: true });
  if ('destination-slow-uploading'.match(filter)) await check('destination', true, { slow: true });
  for (const held of [true, false])
    if (('conversation-slow-' + (held ? 'uploading' : 'ready')).match(filter))
      await check('conversation', held, { slow: true });
} finally { await browser.close(); }
