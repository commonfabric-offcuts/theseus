import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { Api } from '../web/api.mjs';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const { chromium } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const out = process.argv[2];
await mkdir(out, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const build = pencilBuild(['app.mjs', 'sheet-dossier.mjs', 'pencil-conversation.mjs', 'inline-composer.mjs', 'outcome-pencil.mjs', 'live.mjs']);
const runs = [], captures = [], repairs = [];
let browser;

async function seed() {
  const facts = await control({ method: 'ready' });
  const api = new Api(facts.token, (path, init) => fetch(new URL(path, facts.origin),
    { ...init, headers: { ...init.headers, Origin: facts.origin } }));
  const { authority: { authority_id, authority_epoch } } = await api.bootstrap();
  const target = { workspace_id: 'w1' };
  const { workspace } = await api.view('workspace', target);
  const command = (kind, version, args) => api.command({ v: 1, instance_id: facts.instance_id, operation_id: kind + '-155-live',
    kind, target, expected: { authority: { authority_id, authority_epoch }, workspace_revision: version }, args });
  const member = await command('workspace.member_set', workspace.version, { actor_id: facts.agent, present: true });
  const coordinator = await command('workspace.coordinator_set', member.result.version, { actor_id: facts.agent });
  assert.equal(coordinator.status, 'committed');
  return { ...facts, api, topic: workspace.conversation_id };
}

const deferred = () => { let resolve; const promise = new Promise(yes => { resolve = yes; }); return { promise, resolve }; };

async function verify(context, facts, run) {
  const page = await context.newPage();
  page.setDefaultTimeout(10500);
  page.on('pageerror', error => run.errors.push(error.message));
  const label = run.route === 'workspace=w1' ? 'Outcome' : 'Topic';
  const key = '155-' + [label, run.width, run.theme].join('-');
  const lifecycle = label === 'Topic' && run.width === 390 && run.theme === 'light';
  const reads = [];
  let hold = null;
  await page.addInitScript(quiet => {
    if (quiet) document.hasFocus = () => false;
    const WebSocketBase = window.WebSocket;
    window.liveSockets = [];
    window.liveFrames = 0;
    window.WebSocket = class extends WebSocketBase {
      constructor(url, protocols) {
        super(url, protocols);
        if (new URL(url).pathname === '/api/live') {
          window.liveSockets.push(this);
          this.addEventListener('message', () => { window.liveFrames++; });
        }
      }
    };
  }, lifecycle);
  await page.route('**/api/view', async route => {
    const request = route.request().postDataJSON();
    if (request?.name !== 'topic_messages' || !request.args.dossier_id) return route.continue();
    reads.push(request.args);
    if (!hold) return route.continue();
    const gate = hold; hold = null;
    const response = await route.fetch();
    gate.entered.resolve();
    await gate.release.promise;
    return route.fulfill({ response });
  });
  await page.goto(facts.origin + '/?' + run.route);
  await page.locator('body[data-ready=true]').waitFor();
  run.served = await verifyPencilBuild(page, build);
  await page.waitForFunction(() => window.liveFrames > 0);
  const sheet = page.locator('#new-message-sheet');
  const view = sheet.getByRole('region', { name: 'Posted dossier' });
  const field = sheet.locator('#inline-writing-body');
  const status = view.locator('[data-dossier-coordinator]');
  const question = 'Can you check the latest station log?';
  await page.getByRole('button', { name: 'New message', exact: true }).click();
  await sheet.getByRole('tab', { name: 'Conversation', exact: true }).click();
  await field.fill(question);
  await page.waitForFunction(() => !document.getElementById('inline-send').disabled);
  const posted = page.waitForResponse(response => response.url().endsWith('/api/command') &&
    response.request().postDataJSON()?.kind === 'message.post');
  await field.press('Meta+Enter');
  const receipt = await (await posted).json();
  assert.equal(receipt.status, 'committed');
  const root = receipt.result.message_id;
  const reply = (suffix, body, part = false) => control({ method: 'agent_message', operation_id: key + '-' + suffix,
    topic_id: facts.topic, whole_topic: true, body, post_args: { reply_to: root, part,
      reply_without_quote: 'The whole question is relevant.', addressees: [facts.actor], intent: 'tell' } });
  await status.getByText('The coordinator is reading it', { exact: true }).waitFor();
  const firstCard = await view.getByRole('article').first().elementHandle();
  const capture = out + '/' + label + ' live replies ' + run.width + ' ' + run.theme + '.png';
  if (run.theme === 'light') await page.screenshot({ path: capture, animations: 'disabled' });

  if (lifecycle) {
    const before = reads.length;
    const gate = { entered: deferred(), release: deferred() };
    hold = gate;
    let deadline;
    const entered = Promise.race([gate.entered.promise,
      new Promise((_, fail) => { deadline = setTimeout(() => fail(Error('The live dossier did not start a read')), 8500); })]);
    try {
      await reply('part-one', 'The first check is in progress.', true);
      await entered;
      await reply('part-two', 'The second check is also in progress.', true);
      await reply('part-three', 'A third check has started.', true);
      assert.equal(reads.length, before + 1, 'only one read is in flight for a commit burst');
    } finally {
      clearTimeout(deadline);
      gate.release.resolve();
    }
    await view.getByText('A third check has started.', { exact: true }).waitFor();
    await page.waitForTimeout(250);
    assert.equal(reads.length, before + 2, 'commits during the read combine into one more read');
    assert.equal(await status.textContent(), 'The coordinator is reading it');
    assert.equal(await firstCard.evaluate(node => node.isConnected), true, 'unchanged cards retain their nodes');

    await page.keyboard.press('Escape');
    await page.locator('#new-message-sheet[open]').waitFor({ state: 'hidden' });
    const closedReads = reads.length, frames = await page.evaluate(() => window.liveFrames);
    await reply('while-closed', 'A reply arrived while the sheet was closed.', true);
    await page.waitForFunction(n => window.liveFrames > n, frames);
    await page.waitForTimeout(250);
    assert.equal(reads.length, closedReads, 'a closed sheet issues no dossier reads');
    await page.keyboard.press('Alt+c');
    await view.getByText(question, { exact: true }).waitFor();
    await view.getByText('A reply arrived while the sheet was closed.', { exact: true }).waitFor();

    const sockets = await page.evaluate(() => window.liveSockets.length);
    await context.setOffline(true);
    await page.evaluate(() => window.liveSockets.at(-1).close());
    await reply('final', 'The final check confirmed the latest log.');
    assert.equal(await status.textContent(), 'The coordinator is reading it');
    await context.setOffline(false);
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await page.waitForFunction(n => window.liveSockets.length > n, sockets);
  } else await reply('final', 'The final check confirmed the latest log.');

  await view.getByText('The final check confirmed the latest log.', { exact: true }).waitFor();
  await status.getByText('The coordinator answered', { exact: true }).waitFor();
  assert.equal(await status.getAttribute('role'), 'status');
  assert.ok(reads.length >= 2);
  assert.ok(reads.every(value => value.topic_id === facts.topic && value.dossier_id === root && value.limit === 12));
  if (run.theme === 'dark') await page.screenshot({ path: capture, animations: 'disabled' });
  captures.push(capture);
  assert.deepEqual(run.errors, []);
  run.reads = reads.length;
}

async function verifyRepairs(browser, facts, repair) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, reducedMotion: 'reduce' });
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(6500);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.addInitScript(() => {
      const Socket = window.WebSocket;
      window.liveSockets = [];
      window.WebSocket = class extends Socket {
        constructor(url, protocols) {
          super(url, protocols);
          if (new URL(url).pathname === '/api/live') window.liveSockets.push(this);
        }
      };
    });
    await page.goto(facts.origin + '/?workspace=w1');
    await page.locator('body[data-ready=true]').waitFor();
    await verifyPencilBuild(page, build);
    await page.waitForFunction(() => window.liveSockets.some(socket => socket.readyState === WebSocket.OPEN));
    const sheet = page.locator('#new-message-sheet');
    const dossier = sheet.getByRole('region', { name: 'Posted dossier' });
    const more = dossier.getByRole('button', { name: 'Earlier replies' });
    await page.getByRole('button', { name: 'New message', exact: true }).click();
    const field = sheet.locator('#inline-writing-body');
    await field.fill('Please verify ' + repair);
    await page.waitForFunction(() => !document.getElementById('inline-send').disabled);
    const posted = page.waitForResponse(response => response.url().endsWith('/api/command') &&
      response.request().postDataJSON()?.kind === 'message.post');
    await field.press('Meta+Enter');
    const post = await (await posted).json();
    assert.equal(post.status, 'committed');
    const root = post.result.message_id;
    const { authority: { authority_id, authority_epoch } } = await facts.api.bootstrap();
    const command = (kind, suffix, target, args, expected = {}) => facts.api.command({
      v: 1, instance_id: facts.instance_id, operation_id: repair + '-' + suffix, kind, target, args,
      expected: { authority: { authority_id, authority_epoch }, ...expected },
    });
    const answer = (suffix, body, sender = facts.agent, part = true) =>
      control({ method: 'agent_message', operation_id: repair + '-' + suffix, topic_id: facts.topic,
        whole_topic: true, sender, body, post_args: { reply_to: root, part,
          reply_without_quote: 'This answers the whole question.', addressees: [facts.actor], intent: 'tell' } });
    if (repair === 'handoff') {
      const incoming = 'fixture-reviewing-agent', target = { workspace_id: 'w1' };
      const { workspace } = await facts.api.view('workspace', target);
      const member = await command('workspace.member_set', 'member', target, { actor_id: incoming, present: true },
        { workspace_revision: workspace.version });
      assert.equal(member.status, 'committed');
      const handoff = await command('workspace.coordinator_set', 'new', target, { actor_id: incoming },
        { workspace_revision: member.result.version });
      assert.equal(handoff.status, 'committed');
      try {
        await answer('final', 'The new coordinator completed the review.', incoming, false);
        await dossier.getByText('The new coordinator completed the review.', { exact: true }).waitFor();
        await dossier.getByText('The coordinator answered', { exact: true }).waitFor();
      } finally {
        const latest = await facts.api.view('workspace', target);
        const restored = await command('workspace.coordinator_set', 'restore', target, { actor_id: facts.agent },
          { workspace_revision: latest.workspace.version });
        assert.equal(restored.status, 'committed');
      }
    } else {
      const oldWords = 'These older words should be retracted.';
      await dossier.getByText('Please verify ' + repair, { exact: true }).waitFor();
      await context.setOffline(true);
      await page.evaluate(() => window.liveSockets.at(-1).close());
      const older = await command('message.post', 'original', { topic_id: facts.topic }, { body: oldWords, reply_to: root });
      assert.equal(older.status, 'committed');
      const oldId = older.result.message_id;
      const first = await answer('old-1', 'Prior reply 1');
      for (let n = 2; n <= 13; n++) await answer('old-' + n, 'Prior reply ' + n);
      await context.setOffline(false);
      await page.evaluate(() => window.dispatchEvent(new Event('online')));
      await dossier.getByText('Prior reply 13', { exact: true }).waitFor();
      await more.click();
      await dossier.getByText(oldWords, { exact: true }).waitFor();
      await more.waitFor({ state: 'hidden' });
      if (repair === 'retraction') {
        const prior = dossier.getByText('Prior reply 1', { exact: true });
        const priorView = await facts.api.view('topic_messages', { topic_id: facts.topic, message_ids: [first.result.message_id] });
        if (priorView.items[0].unread) {
          const seen = page.waitForResponse(response => {
            if (!response.url().endsWith('/api/command')) return false;
            const request = response.request().postDataJSON();
            return request?.kind === 'topic.read_through' && request.args.seq === first.result.seq;
          });
          await prior.scrollIntoViewIfNeeded();
          assert.equal((await (await seen).json()).status, 'committed');
        }
        const edited = await control({ method: 'agent_edit', sender: facts.agent, operation_id: repair + '-edit',
          message_id: first.result.message_id, body: '> This answers the whole question.\n\nCorrected words in an older reply.' });
        assert.equal(edited.status, 'committed', JSON.stringify(edited));
        await dossier.getByText('Prior reply 1', { exact: true }).waitFor({ state: 'hidden' });
        await more.click();
        await dossier.getByRole('article').filter({ hasText: 'added: Corrected words in an older reply.' }).waitFor();
        await dossier.getByText(oldWords, { exact: true }).waitFor();
        const removed = await command('message.retract', 'remove', { message_id: oldId }, {});
        assert.equal(removed.status, 'committed');
        await dossier.getByText(oldWords, { exact: true }).waitFor({ state: 'hidden' });
        await more.click();
        await dossier.getByText('Message retracted.', { exact: true }).waitFor();
        assert.equal(await dossier.getByText(oldWords, { exact: true }).count(), 0);
      } else {
        await context.setOffline(true);
        await page.evaluate(() => window.liveSockets.at(-1).close());
        for (let n = 1; n <= 13; n++) await answer('missed-' + n, 'Reply during reconnect ' + n);
        await context.setOffline(false);
        await page.evaluate(() => window.dispatchEvent(new Event('online')));
        await dossier.getByText('Reply during reconnect 13', { exact: true }).waitFor();
        await more.click();
        await dossier.getByText('Reply during reconnect 1', { exact: true }).waitFor();
        await more.click();
        await dossier.getByText(oldWords, { exact: true }).waitFor();
        await more.waitFor({ state: 'hidden' });
      }
    }
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
}

try {
  const facts = await seed();
  browser = await chromium.launch({ executablePath: process.env.AIM_CHROME });
  if (!process.env.AIM_LIVE_REPAIR_ONLY) for (const width of [390, 1280]) for (const theme of ['light', 'dark']) for (const route of ['topic=t1', 'workspace=w1']) {
    const context = await browser.newContext({ viewport: { width, height: width === 390 ? 844 : 900 },
      colorScheme: theme, hasTouch: width === 390, reducedMotion: 'reduce' });
    const run = { width, theme, route, errors: [] };
    runs.push(run);
    try { await verify(context, facts, run); run.passed = true; }
    finally { await context.close(); }
  }
  for (const repair of ['pagination', 'retraction', 'handoff']) {
    const row = { repair };
    repairs.push(row);
    try { await verifyRepairs(browser, facts, repair); row.passed = true; }
    catch (error) { row.error = error.stack; }
  }
  assert.ok(repairs.every(row => row.passed), JSON.stringify(repairs));
} finally {
  try { if (browser) await browser.close(); }
  finally {
    fixture.stdin.end();
    const fixtureExit = await exit;
    await writeFile(out + '/results.json', JSON.stringify({ build, runs, captures, repairs, fixtureExit, fixtureErrors: errors() }, null, 2));
    assert.deepEqual(fixtureExit, { code: 0, signal: null });
    assert.equal(errors(), '');
  }
}
console.log(runs.length + ' Chrome live dossier runs passed');
