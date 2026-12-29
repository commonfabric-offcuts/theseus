// From either checkout, run node PATH/TO/edit_timing_1875_native.mjs OUT chromium|webkit [--before].
// Two visible pages, real sends, the real ten-second upload timer and the real live feed.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine] = process.argv.slice(2), before = process.argv.includes('--before');
const driver = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE)[engine];
const build = pencilBuild(['action-timing.mjs', 'message-edit.mjs', 'message-edit-writing.mjs', 'live.mjs']);
await mkdir(out, { recursive: true });

// Only the final stdin control sees a clock after the fixture runner's
// two-minute lease and handover. No live-feed timer can settle it first.
// Core must discover and publish the real notice in the upload transaction.
const fixtureSource = `
import sys, threading
from unittest.mock import patch
sys.path.insert(0, 'tests/fixtures')
import ui_http
from aim_next import delivery
from aim_next.health import HANDOVER_MS

class NoticeClock(ui_http.Store):
    def command(self, actor, envelope, **kwargs):
        if envelope.get("operation_id") != "health-record-opening":
            return super().command(actor, envelope, **kwargs)
        assert envelope["kind"] == "performance.record"
        clock, owner = delivery._now_ms, threading.get_ident()
        def due():
            return clock() + (120000 + HANDOVER_MS if threading.get_ident() == owner else 0)
        with patch.object(delivery, "_now_ms", due):
            return super().command(actor, envelope, **kwargs)

ui_http.Store = NoticeClock
ui_http.main()
`;
const child = spawn('/usr/bin/python3', ['-IB', '-c', fixtureSource, '--freshness', '--live']);
const { control, errors, exit } = fixtureControl(child);
const result = { engine, before, measurements: [], faults: [] };
const tabs = [];
let browser;
async function until(test, label, timeout = 6000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    if (test()) return;
    await delay(40);
  }
  assert.fail(label);
}

function watch(page) {
  const tab = { page, frames: [], reads: [], writes: [], uploads: [], sockets: 0 };
  tabs.push(tab);
  page.on('pageerror', error => result.faults.push(error.message));
  page.on('websocket', socket => {
    tab.sockets++;
    socket.on('framereceived', ({ payload }) => {
      const { seq, browser_versions: versions, health } = JSON.parse(payload);
      if (Number.isSafeInteger(seq)) tab.frames.push({ seq, content: versions?.content, light: health?.seq });
    });
  });
  page.on('request', request => {
    const { pathname } = new URL(request.url());
    const at = Date.now();
    if (pathname === '/api/view' || pathname === '/api/bootstrap')
      tab.reads.push({ at, name: pathname === '/api/view' ? request.postDataJSON().name : 'bootstrap' });
    if (pathname !== '/api/command') return;
    const { kind, args } = request.postDataJSON();
    if (kind === 'performance.record') tab.uploads.push({ request, records: args.records, mark: mark(), at });
    tab.writes.push({ kind, at });
  });
  return tab;
}

function mark() {
  return tabs.map(tab => ({ frame: tab.frames.at(-1), reads: tab.reads.length, writes: tab.writes.length,
    sockets: tab.sockets }));
}

async function checkWave(start, label, changed, waitUntil, uploader = null) {
  const seq = start[0].frame.seq + 1;
  assert.equal(start[0].frame.seq, start[1].frame.seq, 'both pages started on the same commit');
  await until(() => tabs.every(tab => tab.frames.at(-1)?.seq >= seq), label + ' did not reach both pages');
  await delay(Math.max(3000, waitUntil - Date.now()));
  const pages = tabs.map((tab, i) => ({
    from: start[i].frame, to: tab.frames.at(-1), reads: tab.reads.slice(start[i].reads).map(r => r.name),
    writes: tab.writes.slice(start[i].writes).map(r => r.kind), reconnects: tab.sockets - start[i].sockets,
  }));
  result.measurements.push({ label, pages });
  for (const [i, page] of pages.entries()) {
    assert.equal(await tabs[i].page.evaluate(() => document.visibilityState), 'visible');
    assert.equal(page.reconnects, 0);
    assert.deepEqual(page.writes, i === uploader ? ['performance.record'] : [], 'unrelated command');
    assert.equal(page.to.seq, seq, 'the upload must be the only commit in the window');
    assert.equal(page.to.light, seq);
    assert.ok(Number.isSafeInteger(page.from.content));
    assert.equal(page.to.content, changed ? seq : page.from.content);
    if (changed) assert.ok(page.reads.some(name => name !== 'health_light'), 'each page must read content');
    else assert.deepEqual(page.reads, [], 'a private observation woke a page');
  }
}

try {
  const { actor, agent, origin } = await control({ method: 'ready' });
  const topics = ['tide', 'harbor'];
  const opened = await control({ method: 'navigation_topics', topics: topics.map(id =>
    ({ id, title: 'Notes for ' + id, participants: [agent] })) });
  assert.ok(opened.every(receipt => receipt.status === 'committed'));
  const viewHealth = async () => (await control({ method: 'agent_view', actor, name: 'health' })).tab_performance;
  browser = await driver.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  result.version = browser.version();
  for (const id of topics) {
    const page = await browser.newPage({ viewport: { width: 1360, height: 880 }, reducedMotion: 'reduce' });
    const tab = watch(page);
    await page.goto(origin + '/?topic=' + id);
    await page.locator('body[data-ready=true]').waitFor();
    await page.waitForFunction(() => !document.querySelector('#messages').inert);
    await verifyPencilBuild(page, build);
    await until(() => tab.frames.length, 'missing opening live frame');
  }

  // Capture dispatch, before either a fast live frame or the HTTP response.
  // The owner-side Health read uses stdin and cannot inflate page read counts.
  async function uploaded(tab, kind, since) {
    const find = () => tab.uploads.find(u => u.at >= since && u.records.some(r => r.kind === kind));
    await until(find, 'missing ' + kind + ' upload', 20000);
    const { request, records, at, mark: start } = find();
    const receipt = await (await request.response()).json();
    assert.equal(receipt.status, 'committed');
    assert.equal(receipt.recorded, true);
    assert.ok(receipt.result.accepted > 0);
    const index = tabs.indexOf(tab);
    const sample = records.find(row => row.kind === kind);
    assert.equal(sample.outcome, 'complete');
    assert.ok(at - since >= 9000, 'observe the real delayed upload');
    for (const other of tabs)
      assert.ok(!other.reads.some(r => r.at >= at - 1000 && r.at < at), 'prior refresh did not settle');
    await checkWave(start, kind + ' from page ' + (index + 1), before, Math.max(since + 15500, at + 5000), index);
    const health = await viewHealth();
    const latest = kind === 'send' ? health.latest_sends : health.latest_edits;
    const saved = latest.find(row => row.id === sample.id && row.tab === sample.tab && row.kind === kind);
    assert.equal(saved?.sequence, sample.sequence, 'the observed upload must appear in Health');
    result.measurements.at(-1).upload = { after_ms: at - since, kinds: records.map(row => row.kind), inHealth: true };
    return { saved, health, sample };
  }

  let firstCard, noticeSample;
  for (const [index, tab] of tabs.entries()) {
    const { page } = tab, field = page.locator('#inline-writing-body');
    if (!await field.isVisible()) await page.locator('#new-message').click();
    await field.fill('Tide table for page ' + (index + 1));
    const since = Date.now();
    const [response] = await Promise.all([page.waitForResponse(res =>
      new URL(res.url()).pathname === '/api/command' && res.request().postDataJSON().kind === 'message.send'),
      page.locator('#inline-send').click()]);
    const receipt = await response.json();
    assert.equal(receipt.status, 'committed');
    const card = page.locator('#messages .message-card[data-id="' + receipt.result.message_id + '"]');
    await card.waitFor({ state: 'attached' });
    await page.locator('#messages [data-pending-send]').waitFor({ state: 'detached' });
    firstCard ??= card;
    const { sample, health } = await uploaded(tab, 'send', since);
    assert.equal(health.by_kind.send, index + 1);
    noticeSample = sample;
  }

  if (!before) {
    const start = Date.now();
    await firstCard.press('Enter');
    const field = firstCard.locator('.message-edit-in-card .message-edit-field');
    await field.waitFor();
    assert.ok(await field.evaluate(node => document.activeElement === node));
    await delay(1250);
    await field.fill('Corrected tide table');
    await firstCard.getByRole('button', { name: 'Done', exact: true }).click();
    await field.waitFor({ state: 'detached' });
    await firstCard.locator(':scope > .message-preview').getByText('Corrected tide table').waitFor();
    const { saved, health } = await uploaded(tabs[0], 'edit_save', start);
    const opening = health.latest_edits.find(row => row.kind === 'edit_open' && row.tab === saved.tab);
    assert.equal(opening.outcome, 'complete');
    assert.ok(saved.started_ms - opening.started_ms - opening.elapsed_ms >= 1000, 'typing is outside both clocks');
    for (const [row, end, call] of [[opening, 'edit_focused', 'message.edit_open'], [saved, 'edit_card_dom', 'message.edit']]) {
      assert.ok(Math.abs(row.elapsed_ms - row.phases.find(p => p.name === end)?.at_ms) <= 0.001);
      assert.ok(row.phases.some(p => p.name === 'fetch_dispatch' && p.call === call));
      assert.deepEqual(row.operations, []);
      assert.equal(row.submission, null);
      assert.ok(row.phases.every(p => p.operation === null));
    }
    assert.ok(saved.phases.some(p => p.name === 'edit_confirmed' && p.at_ms <= saved.elapsed_ms));
  }

  // Membership gives the runner notice a real destination. This control
  // submits a fresh sample outside the browser without touching either page.
  const member = await control({ method: 'outcome_change', workspace_id: 'w1', sender: actor,
    member: agent, present: true, operation_id: 'notice-team' });
  assert.equal(member.status, 'committed');
  const runner = action => control({ method: 'health', action });
  assert.equal((await runner('start')).runner, 'acquired');
  await delay(2000);
  assert.deepEqual(await runner('notices'), []);
  const start = mark();
  const notice = await control({ method: 'health_record_opening', record: { ...noticeSample, id: 'notice-control' } });
  assert.equal(notice.status, 'committed');
  assert.equal(notice.result.accepted, 1);
  await checkWave(start, 'upload with due notice', true, Date.now() + 3000);
  assert.ok((await runner('notices')).some(text => text.startsWith('Health: The agent runner stopped answering')));
  assert.deepEqual(result.faults, []);
} finally {
  try { await browser?.close(); }
  finally {
    child.stdin.end();
    const stopped = await exit;
    await writeFile(join(out, 'edit-timing.json'), JSON.stringify(result, null, 2) + '\n');
    assert.equal(stopped.code, 0, errors());
  }
}
