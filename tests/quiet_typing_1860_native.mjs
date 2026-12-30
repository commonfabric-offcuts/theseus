// Run from the checkout under test. The identical harness accepts --control on the base.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine = 'chromium', mode] = process.argv.slice(2);
assert.ok(out && ['chromium', 'webkit'].includes(engine));
await mkdir(out, { recursive: true });
const report = { engine, head: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
  requests: [], peerWrites: [], saves: [], errors: [], connections: 0 };
const build = pencilBuild(['api.mjs', 'app-session.mjs', 'live.mjs']);
const { [engine]: launcher } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const browser = await launcher.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
const child = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--opaque-people-637']);
const { control, exit, errors } = fixtureControl(child);
const post = async args => {
  const result = await control({ method: 'agent_message', operation_id: crypto.randomUUID(), whole_topic: true, ...args });
  assert.equal(result.status, 'committed', JSON.stringify(result.error));
  return result.result.message_id;
};
const words = 'Measuring the reply editor while typing a few words. '.repeat(4).slice(0, 121);
let a, b;
try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  const addressed = { intent: 'tell', addressees: [actor] };
  const id = await post({ sender: agent, body: 'Quiet typing fixture',
    post_args: { ...addressed, divergence_reason: 'Independent typing exercise.' } });
  await post({ sender: agent, body: 'First reply',
    post_args: { ...addressed, reply_to: id, reply_without_quote: 'This concerns the whole fixture.' } });
  const composer = '#messages .reply-stack[data-dossier="' + id + '"] .card-reply-composer';
  const field = composer + ' textarea:not([readonly])';
  const value = (page, text) => page.waitForFunction(([selector, expected]) =>
    document.querySelector(selector)?.value === expected, [field, text]);
  const saved = page => page.waitForFunction(selector =>
    document.querySelector(selector)?.dataset.save === 'saved', composer + ' [id$="-save-state"]');
  const core = async () => (await control({ method: 'agent_view', actor, name: 'editor_state',
    args: { source_ref: { kind: 'message', id }, topic_id: 't1' } })).draft.body;
  let socket;
  const open = async writer => {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce' });
    page.setDefaultTimeout(12000);
    page.on('pageerror', error => report.errors.push(error.message));
    if (writer) await page.routeWebSocket('**/api/live', route => {
      socket = route;
      route.connectToServer();
      report.connections++;
    });
    await page.goto(origin + '/?topic=t1');
    await page.locator('body[data-ready=true]').waitFor();
    const feed = page.locator('.dock-view-button[data-view=feed][aria-pressed=false]:visible');
    if (await feed.isVisible()) await feed.click();
    const subject = page.locator('#messages .message-card[data-id="' + id + '"]').first();
    await subject.locator('.stack-head').first().hover();
    await subject.locator(':scope > .message-preview .md-p').first().click();
    await page.locator(field).waitFor().catch(async error => {
      report.composers = await page.locator('textarea').evaluateAll(fields => fields.map(field =>
        [field.id, field.closest('.reply-stack')?.dataset.dossier, field.readOnly]));
      await page.screenshot({ path: join(out, 'open.png') });
      throw error;
    });
    await page.waitForLoadState('networkidle');
    return page;
  };
  a = await open(true);
  report.assets = await verifyPencilBuild(a, build);
  b = await open(false);
  await a.bringToFront();
  await a.locator(field).click();
  await a.waitForLoadState('networkidle');
  const responses = [];
  let phase = 'keys';
  const start = performance.now();
  b.on('request', request => {
    if (new URL(request.url()).pathname === '/api/command')
      report.peerWrites.push({ phase, name: request.postDataJSON().kind, ms: Math.round(performance.now() - start) });
  });
  a.on('request', request => {
    const path = new URL(request.url()).pathname;
    if (!path.startsWith('/api/')) return;
    const sent = request.postData() && request.postDataJSON();
    const name = sent?.name ?? sent?.kind ?? path;
    report.requests.push({ phase, name, ms: Math.round(performance.now() - start),
      cause: request.headers()['x-aim-read-cause'], scope: sent?.args?.scope?.kind });
    if (name === 'draft.save') {
      const row = { phase, size: sent.args.body.length, matches: words.startsWith(sent.args.body) };
      report.saves.push(row);
      responses.push(request.response().then(async response => {
        const answer = await response.json();
        row.status = answer.status;
        row.hint = Number.isSafeInteger(answer.reply_commit_seq);
      }).catch(error => report.errors.push(error.message)));
    }
  });
  await a.keyboard.press(words[0]);
  const firstKey = performance.now();
  for (let i = 1; i < words.length; i++) {
    await a.waitForTimeout(Math.max(0, Math.ceil(firstKey + i * 100 - performance.now())));
    await a.keyboard.press(words[i]);
  }
  report.typingMs = Math.round(performance.now() - firstKey);
  phase = 'settling';
  await saved(a);
  await value(b, words);
  await a.waitForLoadState('networkidle');
  await Promise.all(responses);
  assert.equal(await core(), words);
  const keySaves = report.saves.filter(row => row.phase === 'keys');
  assert.equal(keySaves.length, 5);
  assert.ok(report.saves.every(row => row.status === 'committed' && row.matches));
  assert.equal(report.saves.at(-1).size, words.length);
  report.keyRequests = report.requests.filter(row => row.phase === 'keys').length;
  // Both pages publish timing samples, which may wake the other page.
  // Record the whole cost here. The single-page walkthrough scores the budget.
  if (mode !== '--control') assert.ok(keySaves.some(row => row.hint));
  phase = 'peer';
  await b.bringToFront();
  await b.locator(field).fill('Peer edits these words');
  await saved(b);
  await value(a, 'Peer edits these words');
  report.crossTab = true;
  await a.bringToFront();
  await a.locator(field).fill('Still typing');
  await saved(a);
  phase = 'arrival';
  const delivery = post({ sender: agent, body: 'Message during writing',
    post_args: { intent: 'tell', addressees: [actor], divergence_reason: 'A separate update for the fixture.' } });
  const more = ' after another message arrives.';
  await a.keyboard.type(more, { delay: 95 });
  const incoming = await delivery;
  const arrived = a.locator('#messages [data-id="' + incoming + '"]').first();
  await arrived.waitFor({ state: 'attached' });
  // The feed can hold the new dossier above an active editor. In that
  // case follow the visible arrival notice, then check the same card.
  if (!await arrived.isVisible()) {
    const notice = a.locator('button.new-above:visible');
    await a.locator('button.new-above:visible, #messages [data-id="' + incoming + '"]:visible').first().waitFor();
    if (!await arrived.isVisible()) await notice.click();
  }
  await arrived.waitFor({ state: 'visible' });
  const complete = 'Still typing' + more;
  await value(a, complete);
  await saved(a);
  await value(b, complete);
  assert.equal(await core(), complete);
  report.incoming = true;
  phase = 'reconnect';
  const before = report.connections;
  await socket.close();
  await b.locator(field).fill('Written on the other device');
  await saved(b);
  await value(a, 'Written on the other device');
  assert.ok(report.connections > before);
  assert.equal(await core(), 'Written on the other device');
  report.reconnected = true;
  await Promise.all(responses);
  assert.deepEqual(report.errors, []);
  console.log(JSON.stringify({ engine, keys: report.keyRequests, sizes: keySaves.map(row => row.size),
    final: words.length, peer: report.crossTab, incoming: report.incoming, reconnected: report.reconnected }));
} catch (error) {
  report.failure = error.stack;
  if (a) await a.screenshot({ path: join(out, 'writer.png') }).catch(() => {});
  if (b) await b.screenshot({ path: join(out, 'peer.png') }).catch(() => {});
  throw error;
} finally {
  await browser.close();
  child.stdin.end();
  report.stopped = await exit;
  report.fixtureErrors = errors();
  await writeFile(join(out, 'observations.json'), JSON.stringify(report, null, 2));
  assert.deepEqual(report.stopped, { code: 0, signal: null });
  assert.equal(report.fixtureErrors, '');
}
