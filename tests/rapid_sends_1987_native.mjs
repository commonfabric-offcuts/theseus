// From either checkout, run node PATH/rapid_sends_1987_native.mjs OUT 390|1280 paper|black light|dark rapid|paused [--shots].
// Use a disposable copy of the production-shaped tools/scale_1250.py fixture.
// Keep screenshots separate from the regular runs so a slow capture cannot hide a jump.
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, w, look, colorScheme, pace, shotFlag] = process.argv.slice(2);
const width = Number(w), height = width === 390 ? 844 : 850;
const { AIM_BROWSER: engine, AIM_PLAYWRIGHT_CORE: core, AIM_CHROME_FOR_TESTING: chrome,
  AIM_WEBKIT: webkit, AIM_TOPIC_OPENING_SEED: seed, AIM_TEST_PASSKEY_PYTHON: helper } = process.env;
assert(out && [390, 1280].includes(width) && ['paper', 'black'].includes(look));
assert(['light', 'dark'].includes(colorScheme) && ['rapid', 'paused'].includes(pace));
assert(!shotFlag || shotFlag === '--shots');
assert(core && seed && helper && (engine === 'webkit' || engine === 'chromium' && chrome));
await mkdir(out, { recursive: true });
const build = pencilBuild(['pending-sends.mjs', 'stack-feed.mjs', 'wheelhouse.mjs']);
assert(Object.keys(build).some(path => path.endsWith('/startup-app.mjs')));
const evidence = { head: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
  engine, width, height, look, colorScheme, pace, build, runs: [], sends: [], errors: [] };
const driver = createRequire(import.meta.url)(core)[engine];
const browser = await driver.launch({ executablePath: engine === 'chromium' ? chrome : webkit });
evidence.version = browser.version();
const fixture = spawn('/usr/bin/python3', ['-IB', '-c', `
import os, sys, tempfile
from pathlib import Path
sys.path.insert(0, os.getcwd())
from tests.fixtures import people_passkeys_358 as people
people.measured_modules = lambda packed, source, trace: packed
with tempfile.TemporaryDirectory(prefix="rapid-sends-1987-") as scratch:
    people.fixture(scratch, Path(os.environ["AIM_TEST_PASSKEY_PYTHON"]).absolute(),
                   measure_topics=True, trace_topic_reads=True, production_seed=os.environ["AIM_TOPIC_OPENING_SEED"])
`], { stdio: ['pipe', 'pipe', 'inherit'] });
const exited = once(fixture, 'exit'), replies = createInterface({ input: fixture.stdout })[Symbol.asyncIterator]();
async function receive() {
  const line = await replies.next();
  assert(!line.done, 'fixture ended early');
  const result = JSON.parse(line.value);
  assert(!result.error);
  return result;
}

// Observe real paints, including the feed refresh after canonical placement.
// Keep the reference to the original pending node even if it disappears.
function observe(field, words) {
  const list = document.querySelector('#messages');
  const box = el => {
    const { top, bottom, left, right, height } = el.getBoundingClientRect();
    return { top, height, visible: height > 0 && top < innerHeight && bottom > 0 && right > 0 && left < innerWidth };
  };
  const composer = () => box(document.querySelector('#new-message-sheet'));
  const view = () => {
    const line = list.querySelector(':scope > [data-line]');
    return { y: scrollY, composer: composer(), field: box(field),
      line: line && { kind: line.dataset.line, ...box(line) } };
  };
  const area = field.getBoundingClientRect();
  if (!area.width || !area.height || field.value !== words || document.activeElement !== field || area.top < 0 || area.bottom > innerHeight ||
      area.left < 0 || area.right > innerWidth) throw Error('Discard send outside the focused composer');
  document.addEventListener('keydown', function start(event) {
    if (!event.isTrusted || !event.metaKey || event.key !== 'Enter') return;
    document.removeEventListener('keydown', start, true);
    const run = window.sendProbe = { before: view(), frames: [], rows: [] };
    let card, previous, confirm;
    run.confirmed = new Promise(resolve => { confirm = resolve; });
    function sample() {
      if (run.done) return;
      if (!card) {
        card = [...list.querySelectorAll('[data-pending-send]')].find(node => node.textContent.includes(words));
        if (!card) throw Error('No pending node at first paint');
        run.card = card;
        run.cleared = field.value === '';
      }
      const pending = card.hasAttribute('data-pending-send');
      if (pending !== previous) {
        run.neighbors = [...list.querySelectorAll('.message-card[data-id]')].filter(el => el !== card && box(el).visible);
        run.rows.push(run.neighbors.map(el => el.dataset.id));
        previous = pending;
        if (!pending) confirm();
      }
      const style = getComputedStyle(card), rect = box(card);
      const frame = { ms: Math.round(performance.now() - event.timeStamp), pending, ...view(), ...rect,
        shown: card.isConnected && rect.visible && style.visibility === 'visible' && Number(style.opacity) > 0 &&
          card.textContent.includes(words),
        focus: card.contains(document.activeElement) ? 'card' : document.activeElement === field ? 'field' :
          document.activeElement === document.body ? 'body' : document.activeElement.tagName,
        neighbors: run.neighbors.map(node => node.isConnected ? box(node).top : null) };
      run.frames.push(frame);
      requestAnimationFrame(sample);
    }
    requestAnimationFrame(sample);
  }, true);
}

try {
  const { origin, viewer, topics } = await receive();
  assert(/^https:\/\/people\.localhost:\d+$/.test(origin));
  assert.equal(topics.target.messages, 6235);
  fixture.stdin.write(JSON.stringify({ operation: 'return_session', person: viewer }) + '\n');
  const context = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width, height }, colorScheme });
  await context.addCookies([{ url: origin, name: '__Host-theseus-session', value: (await receive()).value,
    secure: true, httpOnly: true, sameSite: 'Lax' }]);
  const page = await context.newPage();
  page.setDefaultTimeout(20000);
  page.on('pageerror', error => evidence.errors.push(error.message));
  page.on('request', request => {
    if (request.method() !== 'POST' || new URL(request.url()).pathname !== '/api/command') return;
    const body = request.postDataJSON();
    if (body.kind === 'message.send') evidence.sends.push(body.operation_id);
  });
  await page.addInitScript(value => localStorage.setItem('theseus-look', value), look);
  await page.goto(origin + '/?topic=' + topics.target.id);
  await page.locator('body[data-ready=true]').waitFor();
  const cards = page.locator('#messages .message-card');
  await cards.first().waitFor({ state: 'attached' });
  await verifyPencilBuild(page, build);
  assert.equal(await page.evaluate(() => document.documentElement.dataset.look), look);
  assert.equal(await page.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches), colorScheme === 'dark');
  const initialCount = await cards.count();
  await page.locator('[data-window-gap="dossiers"]').click();
  await cards.nth(initialCount).waitFor({ state: 'attached' });
  const field = page.locator('#inline-writing-body');
  for (let index = 1; index <= 3; index++) {
    const words = 'Local timing sample ' + index + ' in the busy topic.';
    const shot = tag => page.screenshot({ path: join(out, index + '-' + tag + '.png') });
    if (!await field.isVisible()) await page.locator('#new-message').click();
    await field.scrollIntoViewIfNeeded();
    await field.click();
    await field.evaluate(el => {
      const box = el.getBoundingClientRect();
      if (document.activeElement !== el || box.top < 0 || box.bottom > innerHeight || !box.height)
        throw Error('Discard trial with offscreen typing');
    });
    await page.keyboard.type(words);
    if (pace === 'paused') await page.waitForTimeout(400);
    if (shotFlag) await shot('typing');
    await field.evaluate(observe, words);
    await page.keyboard.press('Meta+Enter');
    if (shotFlag) await shot('sending');
    const sent = page.locator('#messages .message-card[data-id]:not([data-pending-send])').filter({ hasText: words });
    await sent.waitFor();
    // WebKit can reject waitForFunction under the page security policy.
    // Observe the first confirmed paint directly, with a deadline outside the page.
    let timer;
    try {
      await Promise.race([
        page.evaluate(() => window.sendProbe.confirmed),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(Error('No confirmed card frame')), 20000);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
    if (pace === 'paused' || index === 3 || shotFlag) await page.waitForTimeout(950);
    if (shotFlag) await shot('settled');
    const run = await sent.evaluate(node => {
      const probe = window.sendProbe;
      probe.done = true;
      return { before: probe.before, cleared: probe.cleared, rows: probe.rows, frames: probe.frames,
        same: probe.card === node, id: node.dataset.id, sequence: Number(node.dataset.seq) };
    });
    evidence.runs.push(run);
  }
  const order = await cards.evaluateAll(nodes => nodes.map(node => node.dataset.id));
  evidence.order = order.filter(id => evidence.runs.some(run => run.id === id));
  await writeFile(join(out, 'frames.json'), JSON.stringify(evidence) + '\n');
  assert.deepEqual(evidence.errors, []);
  assert.equal(evidence.sends.length, 3);
  assert(evidence.sends.every(Boolean));
  assert.equal(new Set(evidence.sends).size, 3);
  assert.deepEqual(evidence.order, evidence.runs.map(row => row.id).reverse());
  let last = 0;
  for (const { before, frames, same, cleared, sequence, rows } of evidence.runs) {
    assert(sequence > last);
    last = sequence;
    assert.equal(before.line?.kind, 'new');
    assert.equal(rows.length, 2, 'one handoff from pending to the new root');
    assert(same && cleared && frames[0].pending && !frames.at(-1).pending);
    const placed = frames.find(frame => !frame.pending);
    for (const frame of frames) {
      assert(frame.shown, JSON.stringify(frame));
      // On confirmation Live can release focus to the body when it moves
      // the same card to the top of the feed. Never jump to another control.
      assert(frame.focus === 'card' || !frame.pending && frame.focus === 'body', frame.focus);
      assert.equal(frame.line?.kind, 'new');
      assert(Math.abs(frame.top - frames[0].top) < 1, 'Sent card moved from ' + frames[0].top + ' to ' + frame.top);
      // The root changes neighbors once. Check each set against its own first paint.
      const first = frame.pending ? frames[0] : placed;
      assert(frame.neighbors.every((top, i) => top !== null && Math.abs(top - first.neighbors[i]) < 1),
        'a visible neighbor moved or disappeared');
    }
  }
} finally {
  fixture.stdin.end();
  await browser.close();
  const [code] = await exited;
  assert.equal(code, 0);
}
