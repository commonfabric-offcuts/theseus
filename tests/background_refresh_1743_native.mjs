// From each checkout, run node PATH/TO/background_refresh_1743_native.mjs OUT chromium|webkit [--before].
// The controls commit through Core outside the browser. Only the temporary
// fixture is traced. Capture its diagnostics before fixture cleanup.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine] = process.argv.slice(2), before = process.argv.includes('--before');
await mkdir(out, { recursive: true });
const build = pencilBuild(['api.mjs', 'attention.mjs', 'health-light.mjs', 'marks.mjs',
  ...before ? [] : ['change-refresh.mjs']]);
const { [engine]: driver } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const traceFixture = `
import contextlib, os, shutil, sys, time
from pathlib import Path
sys.path.insert(0, 'tests/fixtures')
import ui_http
original = ui_http.owned_scratch_directory
@contextlib.contextmanager
def traced(**kw):
    with original(**kw) as directory:
        path = Path(directory).resolve() / 'instance.sqlite3'
        start = int(time.time())
        os.environ['AIM_DEV_SQLITE_TRACE'] = f'{start}:{path}'
        try:
            yield directory
        finally:
            for suffix, name in [(f'.request-trace-{start}.jsonl', 'trace.jsonl'), ('.write-holds', 'holds.json')]:
                source = Path(str(path) + suffix)
                if source.exists():
                    shutil.copyfile(source, Path(sys.argv[1]) / name)
ui_http.owned_scratch_directory = traced
ui_http.main()
`;
const fixture = spawn('/usr/bin/python3', ['-B', '-c', traceFixture, out, '--freshness', '--live', '--opaque-people-637']);
const { control, exit, errors } = fixtureControl(fixture);
const watched = ['attention', 'health_light', 'marks', 'message_acts'];
const result = { engine, before, reads: [], frames: [], faults: [], writes: [] };
const reads = (phase, name) => result.reads.filter(row => row.phase === phase && row.name === name);
let browser, phase = 'open';
try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  const topic_id = 'harbor';
  const [started] = await control({ method: 'navigation_topics', topics: [{ id: topic_id, title: 'Harbor', participants: [agent] }] });
  assert.equal(started.status, 'committed');
  const root = await control({ method: 'agent_message', topic_id, sender: agent, source: 'topic',
    body: 'Check the morning tide.', join: true, divergence_reason: 'A separate fixture report.', operation_id: 'report' });
  assert.equal(root.status, 'committed');
  const message_id = root.result.message_id;
  browser = await driver.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  result.version = browser.version();
  const page = await browser.newPage();
  page.on('pageerror', error => result.faults.push(error.message));
  page.on('request', request => {
    if (!request.url().endsWith('/api/view')) return;
    const { name } = request.postDataJSON();
    if (watched.includes(name)) result.reads.push({ name, phase, lane: request.headers()['x-aim-read-class'], at: Date.now() });
  });
  page.on('websocket', socket => socket.on('framereceived', ({ payload }) => {
    const { seq, health } = JSON.parse(payload);
    if (Number.isSafeInteger(seq)) result.frames.push({ phase, seq, red: health?.seq === seq && Array.isArray(health.red) });
  }));
  await page.addInitScript(() => {
    window.WebSocket = class extends WebSocket {
      constructor(...args) { super(...args); window.fixtureSocket = this; }
    };
  });
  await page.goto(origin + '/?topic=' + topic_id);
  await page.locator('body[data-ready=true]').waitFor();
  result.assets = await verifyPencilBuild(page, build);
  const connected = async () => {
    for (let i = 0; i < 100; i++) {
      if (await page.evaluate(() => window.fixtureSocket?.readyState === WebSocket.OPEN)) return;
      await delay(100);
    }
    assert.fail('The live socket did not connect');
  };
  await connected();
  await delay(1200);
  assert.ok(reads('open', 'attention').some(row => row.lane === 'foreground'));
  assert.ok(reads('open', 'marks').some(row => row.lane === 'foreground'));
  assert.ok(reads('open', 'health_light').length);
  phase = 'burst';
  result.begin = Date.now();
  let marked = false, starred = false;
  for (let wave = 0; wave < 2; wave++) {
    for (let n = 0; n < 9; n++) {
      const operation_id = 'wave-' + wave + '-' + n;
      if (n === 2 || n === 6) {
        const receipt = await control({ method: 'stack_act', sender: actor, message_id, operation_id,
          kind: 'message.star', args: { starred: starred = !starred } });
        assert.equal(receipt.status, 'committed');
      } else {
        const [answer] = await control({ method: 'mark', message_ids: [message_id], operation_id, marked: marked = !marked });
        assert.equal(answer.changed, true);
      }
      result.writes.push({ operation_id, at: Date.now() });
      await delay(125);
    }
    await delay(1400);
    assert.equal(await page.locator('#topic-marks').evaluate(node => !node.hidden), marked);
  }
  result.end = Date.now();
  const frames = result.frames.filter(row => row.phase === 'burst');
  assert.ok(frames.length >= 8 && frames.every(row => row.red), JSON.stringify(frames));
  for (const name of ['marks', 'attention']) {
    const calls = reads('burst', name);
    assert.ok(calls.length >= 2);
    if (!before) {
      assert.ok(calls.every(row => row.lane === 'background'));
      assert.ok(calls.length <= Math.ceil((result.end - result.begin) / 1000));
    }
  }
  assert.equal(reads('burst', 'health_light').length > 0, before);
  phase = 'visibility';
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await delay(1000);
  for (const name of ['marks', 'attention']) assert.ok(reads(phase, name).some(row => row.lane === 'foreground'), name);
  assert.ok(reads(phase, 'health_light').length);
  phase = 'reconnect';
  await page.evaluate(() => window.fixtureSocket.close());
  await control({ method: 'mark', message_ids: [message_id], operation_id: 'while-offline', marked: true });
  await connected();
  await delay(600);
  for (const name of ['marks', 'attention']) assert.ok(reads(phase, name).some(row => row.lane === 'foreground'), name);
  assert.equal(await page.locator('#topic-marks').evaluate(node => !node.hidden), true);
  assert.deepEqual(result.faults, []);
  await page.close();
} finally {
  await browser?.close();
  fixture.stdin.end();
  const stopped = await exit;
  await writeFile(join(out, 'browser.json'), JSON.stringify(result, null, 2) + '\n');
  assert.equal(stopped.code, 0, errors());
}
const trace = (await readFile(join(out, 'trace.jsonl'), 'utf8')).trim().split('\n').map(line => JSON.parse(line));
const samples = JSON.parse(await readFile(join(out, 'holds.json'), 'utf8'));
const during = ms => result.begin <= ms && ms < result.end;
const holds = Object.entries(samples).filter(([second]) => during(Number(second) * 1000));
const totals = {};
for (const name of watched) {
  const turns = trace.filter(r => r.operation === 'view/' + name).flatMap(r => r.transactions)
    .filter(t => t.mode === 'deferred' && during(t.begin_at_ns / 1e6));
  totals[name] = { browser: reads('burst', name).length, server: turns.length,
    ms: Math.round(turns.reduce((n, t) => n + t.duration_ns, 0) / 1e6) };
  // request_trace uses a nonblocking file lock, so simultaneous transactions
  // can leave fewer samples than browser requests. Report both counts.
  assert.ok(turns.length <= totals[name].browser, name);
  if (totals[name].browser) assert.ok(turns.length, name);
}
const summary = { engine, before, duration: result.end - result.begin, changes: result.writes.length,
  frames: result.frames.filter(row => row.phase === 'burst').length, totals, holds };
await writeFile(join(out, 'summary.json'), JSON.stringify(summary, null, 2) + '\n');
console.log(JSON.stringify(summary));
