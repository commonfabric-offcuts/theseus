// Exercise the normal browser entry, writer, live feed and command receipts.
// Only the response order, a missed opening and busy reads are synthetic.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const [fixture, scratch, checkout = fileURLToPath(new URL('../', import.meta.url)), ...cases] = process.argv.slice(2);
const { AIM_PLAYWRIGHT_CORE, AIM_CHROME } = process.env;
assert(fixture && scratch && AIM_CHROME?.endsWith('/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing'));
const { chromium, webkit } = createRequire(import.meta.url)(AIM_PLAYWRIGHT_CORE);
const seed = fileURLToPath(new URL('check-for-you.py', import.meta.url));
const host = spawn('/usr/bin/python3', ['-IB', seed, fixture, scratch, '--checkout', checkout],
  { stdio: ['pipe', 'pipe', 'inherit'] });
const exit = once(host, 'exit');
const lines = createInterface({ input: host.stdout })[Symbol.asyncIterator]();
async function board(command) {
  if (command) host.stdin.write(command + '\n');
  return JSON.parse((await lines.next()).value);
}

// Keep the app's CSP intact. The browser driver can otherwise compile
// polling strings with eval, which is disabled on this page.
async function until(page, predicate, value, { timeout = 6500 } = {}) {
  const end = Date.now() + timeout;
  while (!await page.evaluate(predicate, value)) {
    if (Date.now() > end) throw Error('Condition not reached: ' + predicate);
    await page.waitForTimeout(30);
  }
}

function instrument({ ask, second }) {
  const fetch = window.fetch.bind(window);
  const now = () => Math.round(performance.now());
  let delay, until = 0, start, previous, missing, release, expected;
  const data = window.trial = { reads: [], commands: [], counts: [], warnings: 0 };
  window.hold = what => { delay = what; };
  window.resume = () => release();
  window.miss = () => { missing = true; };
  const pause = () => new Promise(resolve => { release = resolve; data.held = true; });
  window.begin = (blocked, words) => {
    expected = words;
    data.visible = null;
    start = now();
    if (blocked) until = start + 10000;
    data.reads = [];
    data.commands = [];
    data.counts = [];
    data.warnings = 0;
    data.listWarning = null;
    data.topicWarning = null;
    data.panelWarning = null;
    data.rechecked = false;
    data.removed = null;
    data.restored = false;
    data.reconciled = false;
    data.count = null;
    previous = document.querySelector('#for-you-waiting').textContent.trim();
  };
  window.elapsed = () => now() - start;
  window.fetch = async (url, options) => {
    const path = new URL(url.url || url, location.href).pathname;
    if (path !== '/api/view' && path !== '/api/command') return fetch(url, options);
    const { name, args, kind } = JSON.parse(options.body);
    const lane = new Headers(options.headers).get('x-aim-read-class') || 'foreground';
    const blocked = name && lane === 'background' && now() < until;
    const named = args?.message_ids;
    const global = name === 'for_you' && !args.window && !args.workspace_id;
    if (start && name) data.reads.push({ name, lane, at: elapsed(), blocked, global, named: named?.length });
    if (blocked) return Response.json({ recorded: false, error: { code: 'SERVER_BUSY' } }, { status: 503 });
    if (missing && name === 'topic_opening') {
      missing = false;
      return Response.json({ error: { code: 'MISSED_TEST_READ' } });
    }
    const response = await fetch(url, options);
    if (start && kind && ['message.send', 'message.edit', 'message.choose', 'ask.snooze'].includes(kind)) {
      const receipt = await response.clone().json();
      if (delay === 'receipt' && (receipt.result?.answered_ask?.id === ask || kind === 'ask.snooze')) {
        delay = null;
        await pause();
      }
      data.commands.push({ kind, at: elapsed(), status: receipt.status, readsBefore: data.reads.length });
    }
    const panel = delay === 'panel' && name === 'for_you' && args.window && lane === 'background';
    if (panel || delay === name && name || delay === 'initial' && name === 'for_you' && args.window && !args.workspace_id && lane === 'foreground') {
      delay = null;
      const value = await response.json();
      data.older = value.count;
      // A pre-answer panel can have the same Ask with a different title.
      // A full-row equality check alone would restore the obsolete row.
      if (name === 'for_you' && args.window) {
        const old = value.items?.find(item => item.wait?.message_id === ask);
        if (old) old.topic_title = data.changedTitle = 'Earlier title';
        // A late read must not overwrite the surviving row either.
        const survivor = value.items.find(item => item.wait?.message_id === second);
        if (survivor) {
          survivor.wait.text = 'Held panel marker';
          survivor.wait.ask_context = { ...survivor.wait.ask_context, body: survivor.wait.text };
        }
      }
      await pause();
      data.released = true;
      return Response.json(value);
    }
    if (start && named && lane === 'foreground' && window.recheck) {
      const value = await response.json();
      const card = value.items.find(item => item.id === window.recheck.id);
      if (card) {
        card.body = window.recheck.body;
        data.rechecked = true;
      }
      return Response.json(value);
    }
    return response;
  };
  new MutationObserver(() => {
    if (!start) return;
    if (expected && data.visible == null && [...document.querySelectorAll('#messages .message-card')]
        .some(el => el.textContent.includes(expected))) data.visible = elapsed();
    if (document.querySelector('#topics-failure:not([hidden])')) data.listWarning ??= elapsed();
    if (document.querySelector('#retry:not([hidden])')) data.topicWarning ??= elapsed();
    if ([...document.querySelectorAll('#for-you-dialog[open] .for-you-content > button:not([hidden])')]
        .some(el => el.textContent === 'Retry')) data.panelWarning ??= elapsed();
    if (data.topicWarning != null || data.panelWarning != null) data.warnings++;
    const count = document.querySelector('#for-you-waiting')?.textContent.trim();
    if (count !== previous) {
      data.counts.push(count);
      previous = count;
      if (count === '2') data.count ??= elapsed();
    }
    const row = document.querySelector('#for-you-dialog article[data-message="' + ask + '"]');
    if (!row) data.removed ??= elapsed();
    else if (data.removed != null) data.restored = true;
    if (data.released && document.querySelector('#for-you-dialog article[data-message="' + second + '"]')
        ?.parentElement.querySelector('.for-you-words')?.textContent === 'Held panel marker') data.reconciled = true;
  }).observe(document, { childList: true, subtree: true, characterData: true, attributes: true });
}

const begin = (page, block = false, words) => page.evaluate(args => window.begin(...args), [block, words]);
const pauseOver = page => until(page, () => elapsed() >= 10000, null, { timeout: 12000 });
const settle = page => page.evaluate(() => new Promise(resolve =>
  requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
const snapshot = page => page.evaluate(() => trial);
function checkOpening(log, command) {
  const openings = log.reads.filter(row => row.name === 'topic_opening');
  assert.deepEqual(openings.filter(row => row.lane === 'foreground').map(row => row.lane), ['foreground']);
  if (command) {
    assert.deepEqual(log.commands.map(row => [row.kind, row.status]), [[command, 'committed']]);
    // A passive fetch and the receipt can share a rounded millisecond.
    const after = log.reads.slice(log.commands[0].readsBefore);
    assert.deepEqual(after.filter(r => r.name === 'topic_opening').map(r => r.lane), ['foreground']);
  }
}

async function later(page, row, scenario) {
  const liveFirst = scenario === 'later-live-first';
  const stale = scenario === 'later-local' || scenario === 'later-everywhere';
  if (scenario === 'later-everywhere') {
    await begin(page);
    await page.evaluate(() => hold('panel'));
    await board('tell');
    await until(page, () => trial.held);
    const passive = await snapshot(page);
    assert.equal(passive.changedTitle, 'Earlier title');
    assert.equal(passive.older, 3);
    assert(passive.reads.length);
    assert(passive.reads.every(r => r.lane === 'background'));
  }
  await row.getByRole('button', { name: 'Later', exact: true }).click();
  if (liveFirst) await page.evaluate(() => hold('receipt'));
  await begin(page, !liveFirst);
  await page.getByRole('dialog', { name: 'Snooze until' }).getByRole('button', { name: /In 1 hour/ }).click();
  if (liveFirst) {
    await until(page, () => trial.held && trial.count != null);
    assert.deepEqual((await snapshot(page)).commands, []);
    await page.evaluate(() => resume());
  }
  await until(page, () => trial.commands.length && trial.removed != null);
  if (!liveFirst) await pauseOver(page);
  if (stale) {
    await page.evaluate(() => resume());
    await until(page, () => trial.released);
    await page.locator('#for-you-dialog .for-you-content:not([aria-busy])').waitFor({ timeout: 15000 });
    assert(!(await snapshot(page)).reconciled);
    assert.equal(await page.locator('#for-you-dialog .for-you-waiting article[data-message]').count(), 2);
  }
  await settle(page);
  const log = await snapshot(page);
  assert.deepEqual(log.commands.map(r => [r.kind, r.status]), [['ask.snooze', 'committed']]);
  assert.deepEqual(log.reads.filter(r => r.lane === 'foreground').map(r => [r.name, r.global]), [['for_you', true]]);
  assert(!log.reads.slice(0, log.commands[0].readsBefore).some(r => r.lane === 'foreground'));
  assert.deepEqual(log.counts, ['2']);
  assert.equal(await row.count(), 0);
  assert(!log.restored && !log.warnings);
  if (!liveFirst) {
    assert(log.reads.some(r => r.blocked));
    assert(log.count != null && log.count < 1000 && log.removed < 1000);
  }
  return log;
}

async function answer(page, { origin, ask, elsewhere, preview }, scenario) {
  const local = scenario === 'local' || scenario === 'later-local', blocked = local || scenario === 'everywhere';
  await page.goto(origin + '/clew/?topic=orchard&message=' + ask);
  await until(page, () => document.querySelector('#for-you-waiting').textContent.trim() === '3');
  await page.locator('#reply[data-journal=ready] textarea').waitFor();
  // Hold the initial global walk while the local Ask is already usable.
  if (local || scenario === 'scope') {
    await begin(page);
    await page.evaluate(() => hold('initial'));
  }
  await page.locator('#for-you').click();
  const panel = page.locator('#for-you-dialog');
  const target = scenario === 'later-ready' ? preview : ask;
  const row = panel.locator('article[data-message="' + target + '"]');
  await row.waitFor({ state: 'attached' });
  if (local || scenario === 'scope') {
    await until(page, () => trial.held);
    const before = await snapshot(page);
    assert.equal(before.older, 3);
    assert.equal(before.changedTitle, 'Earlier title');
    assert.equal(before.reads.filter(r => r.name === 'for_you' && !r.global && r.lane === 'foreground').length, 2);
    assert.equal(await panel.locator('.for-you-waiting article[data-message]').count(), 2);
  } else await panel.locator('.for-you-content:not([aria-busy])').waitFor();
  if (scenario === 'scope') {
    // A Tell during the initial walk must queue exactly one passive replay.
    await begin(page, true);
    await board('tell');
    await until(page, () => trial.reads.some(r => r.name === 'changes' && r.blocked));
    assert(!(await snapshot(page)).reads.some(r => r.name === 'for_you' && !r.global));
    await page.evaluate(() => resume());
    await panel.locator('article[data-message="' + elsewhere + '"]').waitFor({ state: 'attached' });
    await until(page, () => trial.reads.some(r => r.name === 'for_you' && !r.global && r.blocked));
    const log = await snapshot(page);
    assert(!log.reads.some(r => r.name === 'for_you' && r.lane === 'foreground'));
    assert(!log.warnings);
    return log;
  }
  if (scenario === 'later-ready') await row.locator('..').locator('.for-you-line-button').click();
  await row.waitFor();
  if (scenario.startsWith('later-')) return later(page, row, scenario);
  const choice = scenario === 'choice';
  const field = row.getByRole('textbox', { name: 'Write a reply' });
  if (!choice) {
    await row.getByRole('button', { name: 'Answer in your own words' }).click();
    await field.fill('Start with the south wall after the survey.');
  }
  if (scenario === 'older-last') {
    await page.evaluate(() => hold('for_you'));
    await board('tell');
    await until(page, () => trial.held);
    assert.equal((await snapshot(page)).older, 3);
    assert.equal((await snapshot(page)).changedTitle, 'Earlier title');
  }
  if (scenario === 'live-first') await page.evaluate(() => hold('receipt'));
  await begin(page, blocked || scenario === 'older-last');
  if (choice) await row.locator('.clew-ask-choice').first().click();
  else await field.press('Meta+Enter');
  if (scenario === 'live-first') {
    // Order both Live effects before releasing the response to the writer.
    await until(page, () => trial.held && trial.count != null &&
      trial.reads.some(r => r.name === 'topic_opening' && r.lane === 'background'));
    assert.deepEqual((await snapshot(page)).commands, []);
    await page.evaluate(() => resume());
  }
  await until(page, () => trial.count != null && trial.removed != null && trial.commands.length);
  if (scenario === 'older-last' || local) {
    await page.evaluate(() => resume());
    await until(page, () => trial.released);
  }
  if (blocked) await pauseOver(page);
  await settle(page);
  const log = await snapshot(page);
  assert.equal(await row.count(), 0);
  assert(!log.restored && !log.reconciled);
  assert.equal((await page.locator('#for-you-waiting').textContent()).trim(), '2');
  assert.deepEqual(log.counts, ['2']);
  checkOpening(log, choice ? 'message.choose' : 'message.send');
  assert.equal(log.reads.filter(r => r.global && r.lane === 'foreground').length, 1);
  if (blocked) {
    assert(log.reads.some(r => r.blocked));
    assert(log.count < 1000 && log.removed < 1000 && !log.warnings);
  }
  return log;
}

async function topic(page, { origin, harbor }, scenario) {
  const history = scenario === 'history', stale = scenario === 'stale', edit = scenario === 'edit';
  const root = history ? (await board('history')).root : harbor;
  await page.goto(origin + '/clew/?topic=harbor&message=' + root);
  const field = page.locator('#reply[data-journal=ready] textarea');
  await field.waitFor();
  const cards = page.locator('#messages .message-card');
  const card = id => page.locator('#messages .message-card[data-id="' + id + '"]');
  await page.locator('#outline a[aria-current=page]').waitFor({ state: 'attached' });
  if (scenario === 'passive' || stale || scenario === 'retry') {
    await settle(page);
    await begin(page);
    if (stale) await page.evaluate(() => hold('topic_opening'));
    if (scenario === 'retry') await page.evaluate(() => miss());
    const { arrival } = await board('arrive');
    if (stale) await until(page, () => trial.held);
    else {
      if (scenario === 'retry') {
        await page.locator('#retry').waitFor();
        await begin(page, true);
        await page.locator('#retry').click();
      }
      await card(arrival).waitFor({ state: 'attached' });
      await settle(page);
      const log = await snapshot(page);
      if (scenario === 'passive') {
        assert(log.reads.some(r => r.name === 'topic_opening'));
        assert(!log.reads.some(r => r.lane === 'foreground'));
      } else {
        checkOpening(log);
        assert(await page.locator('#retry').isHidden());
      }
      return log;
    }
  }
  let older;
  if (history) {
    const ids = () => cards.evaluateAll(rows => rows.map(row => row.dataset.id));
    const original = await ids();
    const fold = page.locator('#messages button.stack-run').first();
    await (await fold.isVisible() ? fold : page.locator('#earlier')).click();
    await until(page, count => document.querySelectorAll('#messages .message-card').length > count, original.length);
    older = (await ids()).find(id => !original.includes(id));
    assert(older);
  }
  const all = [];
  for (let n = 1; n <= (edit || stale ? 1 : 2); ++n) {
    const words = 'New timetable ' + n;
    const replacement = 'Confirmed replacement ' + n;
    if (history) await page.evaluate(value => { window.recheck = value; }, { id: older, body: replacement });
    await field.fill(words);
    await begin(page, !stale && !edit && n === 1, words);
    await field.press('Meta+Enter');
    const sent = cards.filter({ hasText: words }).last();
    await sent.waitFor({ state: 'attached' });
    const shown = await page.evaluate(() => trial.visible);
    if (history) await card(older).filter({ hasText: replacement }).waitFor({ state: 'attached' });
    if (stale) {
      await page.evaluate(() => resume());
      await until(page, () => trial.released);
    }
    await settle(page);
    const log = await snapshot(page);
    checkOpening(log, 'message.send');
    assert(shown != null && shown < 1500 && !log.warnings);
    assert.equal(log.reads.filter(row => row.name === 'topic_opening').length, 1);
    if (history) {
      assert(log.rechecked);
      assert(log.reads.some(row => row.named && row.lane === 'foreground'));
      assert(!log.reads.some(row => row.named && row.lane === 'background'));
    }
    if (stale) assert.equal(await sent.count(), 1);
    all.push({ ...log, shown });
    if (edit) {
      await sent.evaluate(el => { el.tabIndex = -1; el.focus(); });
      await page.keyboard.press('Shift+F10');
      await page.locator('[role=menu] [data-command=reader]').click();
      const room = page.locator('dialog.room[open]');
      await room.locator('.room-side textarea').waitFor();
      for (let revision = 1; revision <= 2; revision++) {
        const text = 'Corrected timetable ' + revision;
        await room.getByRole('button', { name: 'Edit', exact: true }).click();
        const entry = room.getByRole('textbox', { name: 'Your message' });
        await entry.fill(text);
        await begin(page, revision === 1, text);
        await entry.press('Meta+Enter');
        await cards.filter({ hasText: text }).waitFor({ state: 'attached' });
        const saved = await snapshot(page);
        checkOpening(saved, 'message.edit');
        assert(saved.visible != null && saved.visible < 1500 && !saved.warnings);
        all.push(saved);
      }
    }
  }
  if (!stale) {
    await pauseOver(page);
    const log = await snapshot(page);
    checkOpening(log, edit ? 'message.edit' : 'message.send');
    assert(!log.warnings && [...all, log].some(item => item.reads.some(r => r.blocked)));
    all.push(log);
  }
  return all;
}

let first = true;
const scenarios = ['send', 'history', 'stale', 'passive', 'edit', 'retry',
  'everywhere', 'local', 'choice', 'live-first', 'older-last', 'scope',
  'later-everywhere', 'later-local', 'later-live-first', 'later-ready'];
assert(cases.every(s => scenarios.includes(s)));
try {
  for (const engine of [chromium, webkit]) {
    const browser = await engine.launch(engine === chromium ? { executablePath: AIM_CHROME } : {});
    try {
      for (const width of [390, 1440]) for (const scenario of cases.length ? cases : scenarios) {
        const info = await board(first ? undefined : 'fresh');
        first = false;
        assert.match(info.origin, /^http:\/\/127\.0\.0\.1:\d+$/);
        assert.match(info.instance, /^synthetic-/);
        const phone = width === 390;
        const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 900 },
          hasTouch: phone, isMobile: phone });
        const errors = [], label = { engine: engine.name(), width, scenario };
        page.on('pageerror', error => errors.push(error.message));
        page.setDefaultTimeout(5500);
        try {
          await page.addInitScript(instrument, scenario === 'later-ready' ? { ask: info.preview } : info);
          const check = scenarios.indexOf(scenario) < 6 ? topic : answer;
          const result = await check(page, info, scenario);
          assert.deepEqual(errors, []);
          // Test both outcomes independently. The list can warn even if
          // the topic and the panel never do. Either failure stops a release.
          const listPass = [result].flat().every(row => row.listWarning == null);
          if (!listPass) process.exitCode = 1;
          console.log(JSON.stringify({ ...label, pass: listPass, foregroundPass: true, listPass, result }));
        } catch (error) {
          process.exitCode = 1;
          const result = await snapshot(page).catch(() => null);
          console.error(JSON.stringify({ ...label, pass: false, foregroundPass: false,
            listPass: result?.listWarning == null, error: error.stack, errors, result }));
        } finally {
          await page.close();
        }
      }
    } finally { await browser.close(); }
  }
} finally {
  host.stdin.end();
  const [code] = await exit;
  assert.equal(code, 0);
}
