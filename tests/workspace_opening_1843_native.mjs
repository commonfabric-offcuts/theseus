// Real HTTP, Live and committed writes. Hold completed responses in the page
// so the fixture can still serve requests and report the intervening commits.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const { chromium } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const out = process.argv[2];
await mkdir(out, { recursive: true });
const child = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--other-person']);
const { control, exit, errors } = fixtureControl(child);
const report = { cases: [], errors: [] };
const workspace = 'w1843', topic = 't1843', other = 'fixture-other-person';
const card = '.outcome-topic-card[data-topic-id="t1843"]';
let browser, active, serial = 0;
const commit = async fields => {
  const result = await control({ operation_id: 'opening-' + ++serial, ...fields });
  assert.equal(result.status, 'committed', JSON.stringify(result));
};
const waitHeld = page => page.waitForFunction(() => window.testOpening.held && window.testOpening.seq != null);
async function whileHeld(page, change) {
  const before = await page.evaluate(() => window.testOpening.seq);
  await change();
  await page.waitForFunction(seq => window.testOpening.seq > seq, before);
  const after = await page.evaluate(() => window.testOpening.seq);
  assert.ok(after > before);
  return { before, after };
}
const visibility = (page, state) => page.evaluate(value => {
  Object.defineProperty(document, 'visibilityState', { configurable: true, value });
  document.dispatchEvent(new Event('visibilitychange'));
}, state);
const frames = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
const release = page => page.evaluate(() => window.testOpening.release());
const ready = page => page.locator('body[data-ready=true]').waitFor();
const trace = page => page.evaluate(() => {
  const { reads, frames, flashes, title, start, firstCard } = window.testOpening;
  return { reads, frames, flashes, title, start, firstCard };
});
async function open(origin, hold, name, width = 1280) {
  const context = await browser.newContext({ viewport: { width, height: 900 }, reducedMotion: 'reduce' });
  const page = active = await context.newPage();
  page.setDefaultTimeout(8000);
  page.on('pageerror', e => report.errors.push(e.message));
  await page.addInitScript(({ hold, name }) => {
    const state = window.testOpening = { reads: [], frames: 0, flashes: 0, start: null };
    window.WebSocket = class extends WebSocket {
      constructor(...args) {
        super(...args);
        this.addEventListener('message', event => {
          const seq = JSON.parse(event.data).seq;
          if (Number.isSafeInteger(seq)) state.seq = seq;
        });
      }
    };
    const fetchView = window.fetch;
    window.fetch = async (url, init) => {
      const data = typeof init?.body === 'string' ? JSON.parse(init.body) : null;
      if (!data?.name) return fetchView(url, init);
      const read = { name: data.name, args: data.args, start: performance.now() };
      state.reads.push(read);
      const response = await fetchView(url, init);
      if (read.name === 'workspace_opening' && name === 'legacy') {
        const { instance_id } = await response.clone().json();
        return new Response(JSON.stringify({ instance_id, error: { code: 'UNKNOWN_VIEW', message: 'Unsupported view' } }));
      }
      if (read.name === hold && !state.held) {
        const answer = await response.clone().json();
        state.title = answer.topics?.items?.find(row => row.id === 't1843')?.title;
        state.held = true;
        await new Promise(resolve => { state.release = resolve; });
        state.start = performance.now();
      }
      read.end = performance.now();
      return response;
    };
    function frame() {
      state.frames++;
      if ([...document.querySelectorAll('.outcome-topic-card')].some(node =>
        node.getClientRects().length && getComputedStyle(node).visibility === 'visible')) {
        state.flashes++;
        state.firstCard ??= performance.now();
      }
      requestAnimationFrame(frame);
    }
    requestAnimationFrame(frame);
  }, { hold, name });
  await page.goto(origin + '/?workspace=' + workspace);
  return page;
}
async function finish(page, name) {
  const result = { name, ...await trace(page) };
  report.cases.push(result);
  console.log(name, result.frames, result.flashes, result.reads.map(row => row.name).join(' '));
  await page.context().close();
  active = null;
}
try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  await commit({ method: 'light_outcome', outcome: workspace, title: 'Opening tests', topic: { id: topic, title: 'Initial' } });
  const rename = title => commit({ method: 'agent_state', topic_id: topic, sender: agent, args: { title } });
  const member = present => commit({ method: 'outcome_change', workspace_id: workspace, sender: actor, member: other, present });
  const reader = await control({ method: 'second_reader', actor_id: other });
  browser = await chromium.launch({ executablePath: process.env.AIM_CHROME });
  report.version = browser.version();

  await rename('Before snapshot');
  let page = await open(origin, 'workspace_opening', 'replay');
  await waitHeld(page);
  assert.equal((await trace(page)).title, 'Before snapshot');
  report.visibleCommit = await whileHeld(page, () => rename('After snapshot'));
  const held = await trace(page);
  assert.equal(held.flashes, 0);
  assert.deepEqual(held.reads.map(r => r.name).filter(n => n !== 'health_light' && n !== 'attention'), ['workspace_opening']);
  await release(page);
  await page.locator(card).filter({ hasText: 'After snapshot' }).waitFor();
  await ready(page);
  const replay = await trace(page);
  assert.ok(replay.reads.some(r => r.name === 'changes' && r.args.cursor?.scope.kind === 'workspace'));
  assert.ok(replay.reads.some(r => r.name === 'changes' && r.args.cursor?.scope.kind === 'actor'));
  await finish(page, 'replay');

  page = await open(origin, 'workspaces', 'outside');
  await waitHeld(page);
  report.outsideCommit = await whileHeld(page, () => commit({ method: 'team_outcome', workspace_id: 'after-list', title: 'Workspace added during list read' }));
  await release(page);
  await page.locator('.ol-outcome[data-workspace-id="after-list"]').waitFor({ state: 'attached' });
  await ready(page);
  assert.ok((await trace(page)).reads.filter(r => r.name === 'workspaces').length >= 2);
  await finish(page, 'outside');

  page = await open(origin, 'workspace_opening', 'hidden');
  await waitHeld(page);
  await visibility(page, 'hidden');
  report.hiddenCommit = await whileHeld(page, () => member(true));
  await release(page);
  await ready(page);
  await frames(page);
  await visibility(page, 'visible');
  // A sidebar refresh alone cannot update the outcome's own team.
  await page.waitForFunction(() => window.testOpening.reads.filter(row => row.name === 'workspace_members' && row.end).length >= 2);
  assert.ok((await trace(page)).reads.some(r => r.name === 'workspace' && r.end));
  await finish(page, 'hidden');
  await member(false);

  page = await open(reader.origin, 'outcome_light', 'refusal');
  await page.waitForFunction(() => document.querySelector('#topic-title').textContent === 'Outcome unavailable');
  await frames(page);
  report.forbiddenFrames = (await trace(page)).flashes;
  assert.equal(report.forbiddenFrames, 0);
  await member(true);
  await waitHeld(page);
  await frames(page);
  report.recoveringFrames = (await trace(page)).flashes;
  assert.equal(report.recoveringFrames, 0, 'recovery must wait for standing before revealing cards');
  await release(page);
  await page.locator(card).waitFor();
  await finish(page, 'refusal');

  page = await open(origin, null, 'legacy');
  await ready(page);
  await page.locator(card).waitFor();
  const names = (await trace(page)).reads.map(r => r.name);
  for (const view of ['workspace_opening', 'workspace', 'workspace_topics', 'changes']) assert.ok(names.includes(view), view);
  await finish(page, 'legacy');

  for (const width of [1280, 390]) {
    page = await open(origin, null, 'ordinary', width);
    await ready(page);
    await page.locator(card).waitFor();
    await frames(page);
    const { reads, firstCard } = await trace(page);
    const opening = reads.find(r => r.name === 'workspace_opening');
    assert.ok(opening && firstCard >= opening.end);
    assert.equal(reads.filter(r => r.name === 'workspace_topics' && r.start < firstCard).length, 0);
    for (const read of reads.filter(r => !['workspace_opening', 'health_light'].includes(r.name)))
      assert.ok(read.start >= opening.end, read.name + ' preceded the snapshot reply');
    assert.equal(reads.filter(r => r.name === 'attention').length, 1);
    assert.equal(reads.filter(r => r.name === 'workspace').length, 0);
    assert.equal(reads.filter(r => r.name === 'changes' && !r.args.cursor &&
      (r.args.scope?.id === workspace || r.args.scope?.kind === 'actor')).length, 0);
    await page.screenshot({ path: join(out, 'outcome-' + width + '.png') });
    await finish(page, 'ordinary-' + width);
  }
  assert.deepEqual(report.errors, []);
  report.passed = true;
} finally {
  try {
    if (active && !active.isClosed()) {
      report.failed = await trace(active);
      report.state = await active.evaluate(() => ({ title: document.querySelector('#topic-title')?.textContent,
        status: document.querySelector('#app-status')?.textContent, cards: document.querySelectorAll('.outcome-topic-card').length }));
    }
  } finally {
    await browser?.close();
    report.browserClosed = !browser?.isConnected();
    child.stdin.end();
    report.exit = await exit;
    await writeFile(join(out, 'report.json'), JSON.stringify(report, null, 2));
    assert.equal(report.exit.code, 0, errors());
  }
}
