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
const runs = [], captures = [];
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

try {
  const facts = await seed();
  browser = await chromium.launch({ executablePath: process.env.AIM_CHROME });
  for (const width of [390, 1280]) for (const theme of ['light', 'dark']) for (const route of ['topic=t1', 'workspace=w1']) {
    const context = await browser.newContext({ viewport: { width, height: width === 390 ? 844 : 900 },
      colorScheme: theme, hasTouch: width === 390, reducedMotion: 'reduce' });
    const run = { width, theme, route, errors: [] };
    runs.push(run);
    try { await verify(context, facts, run); run.passed = true; }
    finally { await context.close(); }
  }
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
console.log(runs.length + ' Chrome live dossier runs passed');
