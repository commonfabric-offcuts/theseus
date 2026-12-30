// From either full checkout run node PATH/TO/send_card_timing_1876_native.mjs OUT.json 390|1280 paper|black [COUNT] [--frames] [--observe] [--earlier] [--rapid].
// Keep the extra per-frame geometry diagnostics separate from the timing comparison.
// No board, service profile, production origin, existing browser, or database path is accepted.
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const frames = process.argv.includes('--frames'), observe = process.argv.includes('--observe');
const earlier = process.argv.includes('--earlier'), rapid = process.argv.includes('--rapid');
const [out, w, look, n = '2'] = process.argv.slice(2).filter(arg => !['--frames','--observe','--earlier','--rapid'].includes(arg));
const width = Number(w), count = Number(n);
const { AIM_BROWSER: engine = 'chromium', AIM_PLAYWRIGHT_CORE: core, AIM_CHROME_FOR_TESTING: chrome,
  AIM_WEBKIT: webkit, AIM_TOPIC_OPENING_SEED: seed } = process.env;
assert(out && [390,1280].includes(width) && ['paper','black'].includes(look));
assert(Number.isSafeInteger(count) && count >= 2 && count <= 20);
assert(core && seed && process.env.AIM_TEST_PASSKEY_PYTHON && ['chromium','webkit'].includes(engine));
const executablePath = engine === 'chromium' ? chrome : webkit;
if (engine === 'chromium') assert(executablePath);
const api = createRequire(import.meta.url)(core);
const build = pencilBuild(['action-timing.mjs', 'pending-sends.mjs', 'stack-feed.mjs', 'session.mjs', 'card-reading.mjs']);
assert(Object.keys(build).some(path => /\/startup-app(?:-hot)?\.mjs$/.test(path)), 'Rebuild the startup archive for this source.');
const evidence = { head: execFileSync('git', ['rev-parse','HEAD'], { encoding:'utf8' }).trim(),
  engine, width, look, frames, observe, earlier, rapid, build, runs: [], pageErrors: 0, fixture: 'people_passkeys_358 on the disposable scale seed' };
const browser = await api[engine].launch({ executablePath });
evidence.version = browser.version();
// Use the scale fixture and signed-in reader without its topic-opening probes.
// Verify the unmodified bundle against this checkout before taking a sample.
const fixture = spawn('/usr/bin/python3', ['-IB', '-c', `
import os, sys, tempfile
from pathlib import Path
sys.path.insert(0, os.getcwd())
from tests.fixtures import people_passkeys_358 as people
people.measured_modules = lambda packed, source, trace: packed
with tempfile.TemporaryDirectory(prefix="send-1876-") as scratch:
    people.fixture(scratch, Path(os.environ["AIM_TEST_PASSKEY_PYTHON"]).absolute(),
                   measure_topics=True, trace_topic_reads=True, production_seed=os.environ["AIM_TOPIC_OPENING_SEED"])
`], { stdio: ['pipe','pipe','inherit'] });
const exited = once(fixture, 'exit'), replies = createInterface({input:fixture.stdout})[Symbol.asyncIterator]();
async function receive() {
  const line = await replies.next();
  assert(!line.done, 'fixture ended early');
  const reply = JSON.parse(line.value);
  assert(!reply.error, 'fixture returned an error');
  return reply;
}
const command = req => new URL(req.url()).pathname === '/api/command' && req.method() === 'POST' ? req.postDataJSON() : null;
function metrics(row, operation) {
  const phase = (name, request) => row.phases.find(p => p.name === name && (request === undefined || p.request === request));
  const interval = (before, after) => before && after ? after.at_ms - before.at_ms : null;
  const dispatch = row.phases.filter(p => p.name === 'fetch_dispatch' && p.call === 'message.send' &&
    p.operation === operation).at(-1);
  const decoded = dispatch?.request && phase('response_decoded', dispatch.request);
  const dom = phase('send_canonical_dom'), pending = phase('send_pending_dom');
  const pendingFrame = phase('frame1','send_pending_dom'), sentFrame = phase('frame1','send_canonical_dom');
  return { build: row.build, burden: row.burden, counts: row.counts, dropped: row.dropped_phases,
    calls: row.phases.filter(p => p.name === 'fetch_dispatch').map(p => p.call),
    registryPendingMs: pending?.at_ms ?? null, pendingFrameMs: pendingFrame?.at_ms ?? null,
    pendingFrameDelayMs: interval(pending, pendingFrame), pendingBusyMs: phase('send_pending_busy')?.duration_ms ?? null,
    composerMs: phase('composer_settled')?.at_ms ?? null, decodeToDOMMs: interval(decoded, dom),
    decodeToFrameMs: interval(decoded, sentFrame), decodeToSecondMs: interval(decoded, phase('frame2','send_canonical_dom')),
    detail: row.phases.filter(p => p.name.startsWith('send_') && p.duration_ms != null)
      .map(({name,at_ms,duration_ms}) => ({name,at_ms,duration_ms})) };
}
try {
  const { origin, viewer, topics } = await receive();
  assert(/^https:\/\/people\.localhost:\d+$/.test(origin));
  assert.equal(topics.target.messages, 6235);
  fixture.stdin.write(JSON.stringify({ operation:'return_session', person:viewer }) + '\n');
  const context = await browser.newContext({ ignoreHTTPSErrors:true, viewport:{ width, height: width === 390 ? 844 : 850 } });
  await context.addCookies([{ url:origin, name:'__Host-theseus-session', value:(await receive()).value,
    secure:true, httpOnly:true, sameSite:'Lax' }]);
  const page = await context.newPage();
  page.setDefaultTimeout(20000);
  page.on('pageerror', () => { evidence.pageErrors++; });
  await page.addInitScript(value => localStorage.setItem('theseus-look', value), look);
  await page.goto(origin + '/?topic=' + topics.target.id);
  await page.locator('body[data-ready=true]').waitFor();
  await page.locator('#messages .message-card').first().waitFor({state:'attached'});
  await verifyPencilBuild(page, build);
  assert.equal(await page.evaluate(() => document.documentElement.dataset.look), look);
  if (earlier) {
    const cards = page.locator('#messages .message-card');
    const before = await cards.count();
    await page.locator('[data-window-gap="dossiers"]').click();
    await cards.nth(before).waitFor({ state:'attached' });
  }
  // An older recorder drops the decode under pressure. In an explicitly
  // observed comparison, capture its timestamp before trimming on BOTH sides.
  // Preserve the uploaded interval separately, including any missing value.
  if (observe) await page.evaluate(async path => {
    const { ActionTimings } = await import(path);
    const begin = ActionTimings.prototype.begin;
    window.decodes = [];
    ActionTimings.prototype.begin = function(...args) {
      const trace = begin.apply(this, args);
      if (trace?.row.kind === 'send') {
        const mark = trace.mark;
        trace.mark = function(name, fields) {
          if (name === 'response_decoded') window.decodes.push({
            id:this.row.id, request:fields.request, operation:fields.operation, at_ms:this.owner.now() - this.start
          });
          return mark.call(this, name, fields);
        };
      }
      return trace;
    };
  }, Object.keys(build).find(path => path.endsWith('/action-timing.mjs')));
  const sent = new Set(), pendingReports = [];
  for (let index = 0; index < count; index++) {
    const words = 'Local timing sample ' + (index + 1) + ' in the busy topic.';
    const input = page.locator('#inline-writing-body');
    if (!await input.isVisible()) await page.locator('#new-message').click();
    // fill() alone can focus a box well outside WebKit's viewport on the
    // second send. Require a real hit on the composer before typing.
    await input.click();
    await input.fill(words);
    // Let the writing area finish growing before Send in the ordinary series.
    // --rapid covers the independent case of sending immediately after input.
    if (!rapid) await page.evaluate(() => new Promise(done =>
      requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => done())))));
    await input.evaluate((field, { words, frames }) => {
      const box = field.getBoundingClientRect();
      if (document.activeElement !== field || box.top < 0 || box.bottom > innerHeight)
        throw new Error('Composer not in view before Send');
      window.observed = {};
      document.addEventListener('keydown', function capture(e) {
        if (!e.isTrusted || e.key !== 'Enter' || !e.metaKey) return;
        document.removeEventListener('keydown', capture, true);
        requestAnimationFrame(() => {
          const pressToFrameMs = performance.now() - e.timeStamp;
          const card = [...document.querySelectorAll('[data-pending-send]')].find(node => node.textContent.includes(words));
          const box = card?.getBoundingClientRect();
          const observed = window.observed = { card, pressToFrameMs, top:box?.top, firstVisible:!!box && box.height > 0 &&
            getComputedStyle(card).visibility === 'visible' && Number(getComputedStyle(card).opacity) > 0 &&
            box.width > 0 && box.top < innerHeight && box.bottom > 0 && box.left < innerWidth && box.right > 0,
            cleared: field.value === '', sheetClosed: !document.querySelector('#new-message-sheet').open,
            focused: document.activeElement === field || !!card && card.contains(document.activeElement) };
          if (!frames || !card) return;
          const rows = [...document.querySelectorAll('#messages .message-card')].filter(node => {
            const rect = node.getBoundingClientRect();
            return node !== card && rect.top >= box.bottom && rect.top < innerHeight && rect.height;
          }).map(node => [node, node.getBoundingClientRect().top]);
          const samples = observed.samples = [];
          function sample() {
            const elapsed = performance.now() - e.timeStamp;
            const rect = card.getBoundingClientRect(), style = getComputedStyle(card);
            const pending = card.hasAttribute('data-pending-send');
            if (!pending && card.dataset.id) observed.pressToSentFrameMs ??= elapsed;
            samples.push({ pending,
              visible:card.isConnected && card.textContent.includes(words) && style.visibility === 'visible' &&
                Number(style.opacity) > 0 && rect.height > 0 && rect.width > 0 && rect.bottom > 0 && rect.top < innerHeight,
              movement:Math.max(...['top','left','height','width'].map(key => Math.abs(rect[key] - box[key]))),
              below:rows.map(([node, top]) => node.isConnected ? Math.abs(node.getBoundingClientRect().top - top) : null) });
            if (!observed.stop) requestAnimationFrame(sample);
          }
          sample();
        });
      }, true);
    }, { words, frames });
    let operation, sends = 0;
    const track = req => {
      const c = command(req);
      if (c?.kind === 'message.send') { operation ??= c.operation_id; sends++; }
    };
    page.on('request', track);
    const report = page.waitForResponse(response => {
      const body = command(response.request());
      return operation && body?.kind === 'performance.record' &&
        body.args.records.some(row => row.kind === 'send' && row.outcome === 'complete' && row.operations.includes(operation));
    }, { timeout:30000 });
    // A failure before the report must not leave a rejected waiter on page close.
    report.catch(() => {});
    await page.keyboard.press('Meta+Enter');
    const card = page.locator('#messages .message-card:not([data-pending-send])').filter({hasText:words});
    await card.waitFor();
    const presentation = await card.evaluate(node => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => {
      const { card, top, ...frame } = window.observed;
      window.observed.stop = true;
      done({ ...frame, sameNode:card === node, displacement:top == null ? null : node.getBoundingClientRect().top - top });
    }))));
    page.off('request', track);
    pendingReports.push({ report, operation, sends, card, presentation });
  }
  // Collect the real delayed uploads, which can include multiple sends in one batch.
  for (const { report, operation, sends, card, presentation } of pendingReports) {
    const response = await report;
    const receipt = await response.json();
    assert.equal(receipt.operation_id, command(response.request()).operation_id);
    assert.equal(receipt.recorded, true);
    assert.equal(receipt.status, 'committed');
    assert(receipt.result.accepted > 0);
    const row = command(response.request()).args.records.find(row => row.kind === 'send' &&
      row.outcome === 'complete' && row.operations.includes(operation));
    const result = { ...metrics(row, operation), ...presentation, sends, copies:await card.count() };
    if (observe) {
      const matched = await page.evaluate(({ id, operation }) => window.decodes.filter(
        d => d.id === id && d.operation === operation), { id:row.id, operation });
      assert.equal(matched.length, 1);
      const [decode] = matched;
      assert(row.phases.some(p => p.name === 'fetch_dispatch' && p.call === 'message.send' &&
        p.operation === operation && p.request === decode.request));
      const observed = metrics({ ...row, phases:[{ name:'response_decoded', ...decode }, ...row.phases] }, operation);
      result.observed = { decodeToDOMMs:observed.decodeToDOMMs, decodeToFrameMs:observed.decodeToFrameMs,
        decodeToSecondMs:observed.decodeToSecondMs };
    }
    evidence.runs.push(result);
    await writeFile(out, JSON.stringify(evidence, null, 2) + '\n');
    assert(!sent.has(operation) && sends === 1 && result.copies === 1);
    sent.add(operation);
  }
  assert.equal(evidence.pageErrors, 0);
  for (const result of evidence.runs) {
    assert(result.firstVisible && result.cleared && result.sheetClosed && result.focused && result.sameNode);
    if (frames) {
      assert(result.samples[0].pending && !result.samples.at(-1).pending);
      assert(result.pressToSentFrameMs >= result.pressToFrameMs);
      for (const frame of result.samples) {
        assert(frame.visible && frame.movement < 1 && frame.below.every(delta => delta !== null && delta < 1));
      }
    }
    assert(result.displacement != null && Math.abs(result.displacement) < 1);
  }
  // Keep the full series even when an older recorder dropped a milestone.
  for (const run of evidence.runs) {
    const result = observe ? run.observed : run;
    assert(result.decodeToDOMMs != null && result.decodeToDOMMs >= 0 && result.decodeToFrameMs != null &&
      result.decodeToFrameMs >= result.decodeToDOMMs && result.decodeToSecondMs != null && result.decodeToSecondMs >= result.decodeToFrameMs);
  }
} finally {
  fixture.stdin.end();
  await browser.close();
  const [code] = await exited;
  assert.equal(code, 0);
}
