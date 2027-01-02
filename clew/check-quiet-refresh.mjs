// Run with tools/clew_fixture.py and an empty scratch directory on a disposable board.
import assert from 'node:assert/strict';
import { openingFailuresKey } from './src/opening-retry.mjs';
import { installClock } from './check-refresh-clock.mjs';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readdir, rmdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const [fixture, scratch, checkout = fileURLToPath(new URL('../', import.meta.url))] = process.argv.slice(2);
const { AIM_CHROME, AIM_PLAYWRIGHT_CORE, CLEW_CAPTURE_DIR } = process.env;
const { chromium, webkit } = createRequire(import.meta.url)(AIM_PLAYWRIGHT_CORE);

async function exercise(browser, origin, engine, width) {
  const page = await browser.newPage({ viewport: { width, height: width === 390 ? 844 : 900 },
    isMobile: width === 390, hasTouch: width === 390, colorScheme: 'dark' });
  page.setDefaultTimeout(8000);
  const errors = [], refused = [], accepted = [];
  const successes = new Map();
  const buttons = { topic: page.locator('#retry'), list: page.locator('#retry-topics') };
  const words = { topic: 'Couldn’t refresh this topic.', list: 'Couldn’t refresh your topics.' };
  const note = page.locator('#connection-note');
  const capture = async name => {
    if (CLEW_CAPTURE_DIR) await page.screenshot({ path: join(CLEW_CAPTURE_DIR, engine + '-' + width + '-' + name + '.png') });
  };
  const wake = (count = 1) => page.evaluate(n => {
    for (let i = 0; i < n; i++) window.dispatchEvent(new Event('online'));
  }, count);
  const advance = ms => page.evaluate(ms => window.refusals.advance(ms), ms);
  const settle = () => page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
  async function delay() {
    await page.waitForFunction(() => window.refusals.delays().length);
    const gaps = await page.evaluate(() => window.refusals.delays());
    assert.equal(gaps.length, 1, 'each tab has one retry delay');
    return gaps[0];
  }
  const silent = async () => {
    assert.equal(await note.textContent(), '');
    for (const button of Object.values(buttons)) assert(await button.isHidden());
  };
  const manual = [];
  let openingTopicBusy = true, openingListBusy = true, block;
  const cold = { topic: 0, list: 0 }, notices = [];
  const retryWords = 'Still trying to open this topic…';
  const busy = { status: 503, json: { recorded: false, error: { code: 'SERVER_BUSY', message: 'Busy' } } };
  page.on('pageerror', error => errors.push(error.message));
  await page.route(origin + '/api/view', async route => {
    const { name, args } = route.request().postDataJSON();
    if (name === 'topic_opening') manual.push(route.request().headers()['x-aim-read-class'] ?? 'foreground');
    const scopes = (args.windows ?? [args]).map(row => row.scope?.kind);
    const side = name === 'changes' && (args.project ? 'list' : scopes.includes('topic') ? 'topic' : null);
    const opening = openingTopicBusy && name === 'topic_opening' ? 'topic' :
      openingListBusy && name === 'changes' && scopes.includes('workspace') ? 'list' : null;
    if (opening) {
      cold[opening]++;
      if (opening === 'list') return route.fulfill({ status: 503,
        json: { error: { code: 'DATABASE_BUSY', retryable: true } } });
      // Inspect the UI before returning the second and third failures.
      if (cold.topic === 2 || cold.topic === 3) {
        notices.push({ retry: await buttons.topic.isVisible(),
          message: await page.locator('#reader-status').textContent() === retryWords });
      }
      return route.fulfill(busy);
    }
    if (side && (side === block || block === 'both')) {
      refused.push(side);
      return route.fulfill(busy);
    }
    if (side) { accepted.push(side); successes.set(route.request(), side); }
    return route.continue();
  });
  try {
    const refusedList = page.waitForResponse(response => {
      const request = response.request();
      return request.url() === origin + '/api/view' && response.status() === 503 &&
        request.postDataJSON().args.windows?.some(row => row.scope.kind === 'workspace');
    });
    await Promise.all([refusedList, page.goto(origin + '/clew/?topic=trail')]);
    // Only the topic returns SERVER_BUSY. Wait until the client processes
    // failure five, when automatic recovery is still six seconds away.
    const deadline = Date.now() + 12000;
    let failedAt;
    while (!failedAt) {
      failedAt = await page.evaluate(key => JSON.parse(sessionStorage.getItem(key) ?? '[]')
        .filter(row => row.code === 'SERVER_BUSY')[4]?.at_ms, openingFailuresKey);
      assert(Date.now() < deadline, 'topic did not schedule its fifth retry');
      if (!failedAt) await settle();
    }
    assert.deepEqual(notices, [{ retry: false, message: false }, { retry: true, message: true }],
      'only the second failure should show the opening notice and Retry');
    assert.equal(await page.locator('#reader-status').textContent(), retryWords);
    assert(await buttons.topic.isEnabled());
    openingTopicBusy = false;
    await Promise.all([
      page.waitForRequest(r => r.url() === origin + '/api/view' && r.postDataJSON().name === 'topic_opening',
        { timeout: 4000 }),
      buttons.topic.click(),
    ]);
    const elapsed = await page.evaluate(at => Date.now() - at, failedAt);
    assert(elapsed >= 0 && elapsed < 6000, 'manual Retry missed the automatic retry deadline: ' + elapsed);
    await page.locator('#reply[data-journal=ready]').waitFor({ state: 'attached' });
    assert(cold.list > 0, 'the list also had to recover');
    assert(await buttons.list.isHidden(), 'the empty list retries quietly');
    openingListBusy = false;
    await page.locator('#outline [aria-current]').waitFor({ state: 'attached' });
    await page.waitForLoadState('networkidle');
    await page.evaluate(installClock);
    await silent();
    for (const side of ['topic', 'list']) {
      for (const sustained of [false, true]) {
        refused.length = accepted.length = 0;
        block = side;
        await wake();
        let age = 0;
        for (const expected of [250, 750, 1500]) {
          assert.equal(await delay(), expected);
          await silent();
          await advance(expected);
          age += expected;
        }
        if (process.env.CLEW_CONTROL) {
          await buttons[side].waitFor();
          assert.equal(refused.length, 4);
          block = null;
          await buttons[side].click();
          await buttons[side].waitFor({ state: 'hidden' });
          console.log(engine, width, side, 'control warned after four refusals');
          break;
        }
        let next = await delay();
        assert(next >= 3000 && next < 4000);
        assert.deepEqual(refused, Array(4).fill(side));
        await wake(8);
        await settle();
        assert.equal(refused.length, 4);
        await silent();
        // The eight arrivals share one follow-up. Let it finish before
        // changing which requests the next scenario will refuse.
        const retryTopic = side === 'topic' && sustained;
        manual.length = 0;
        const caughtUp = retryTopic ? null : page.waitForEvent('requestfinished', request =>
          successes.get(request) === side && accepted.filter(value => value === side).length >= 2);
        if (sustained) {
          while (age + next < 30000) {
            age += next;
            await advance(next);
            next = await delay();
          }
          await advance(29999 - age);
          await silent();
          await capture(side + '-quiet');
          await advance(1);
          await buttons[side].waitFor();
          assert.equal(await note.textContent(), words[side] + 'Retry');
          assert(await buttons[side].isEnabled());
          await capture(side + '-retry');
          if (!retryTopic) block = null;
          await buttons[side].click();
          await buttons[side].waitFor({ state: 'hidden' });
          if (retryTopic) {
            assert.deepEqual(manual, ['foreground']);
            const stopped = refused.length;
            await advance(60000);
            await settle();
            assert.equal(refused.length, stopped);
            block = null;
          }
        } else {
          block = null;
          await advance(next);
        }
        await caughtUp;
        await page.waitForFunction(() => document.querySelector('#retry-topics').getAttribute('aria-disabled') === 'false');
        await settle();
        await silent();
        if (retryTopic) {
          assert.deepEqual(manual, ['foreground']);
          assert.equal(accepted.filter(value => value === side).length, 0, 'no stale topic pass');
        } else assert.equal(accepted.filter(value => value === side).length, 2, 'one recovery and one coalesced follow-up');
        assert.equal(await page.evaluate(() => window.refusals.pending()), 0);
        if (sustained) await capture(side + '-clear');
        console.log(engine, width, side, sustained ? '30s Retry' : 'silent', refused.length, 'refusals');
      }
    }
    if (process.env.CLEW_CONTROL) return;
    refused.length = 0;
    block = 'both';
    await wake();
    await delay();
    await wake(8);
    for (let count = 1; count <= 5; count++) {
      const next = await delay();
      assert.equal(refused.length, count);
      await advance(next);
    }
    await delay();
    assert.equal(refused.length, 6);
    assert.equal(new Set(refused).size, 2);
    await silent();
    // Retire the topic while both readers have another pass queued. The
    // list still belongs to this workspace until the page itself is closed.
    await page.evaluate(() => {
      history.pushState(null, '', '/clew/?topic=orchard');
      dispatchEvent(new PopStateEvent('popstate'));
    });
    await page.locator('#clew[data-topic=orchard]').waitFor();
    await advance(await delay());
    await delay();
    assert.equal(refused.at(-1), 'list');
    await page.evaluate(() => dispatchEvent(new Event('pagehide')));
    const last = refused.length;
    await advance(60000);
    await settle();
    assert.equal(refused.length, last);
    assert.equal(await page.evaluate(() => window.refusals.pending()), 0);
    assert.deepEqual(errors, []);
    console.log(engine, width, 'overlap and queued navigation passed');
  } finally { await page.close(); }
}

const failures = [];
for (const engine of [chromium, webkit]) {
  const directory = await mkdtemp(join(scratch, 'quiet-refresh-'));
  const host = spawn('/usr/bin/python3', ['-IB', fixture, '--checkout', checkout, '--scratch', directory],
    { stdio: ['pipe', 'pipe', 'inherit'] });
  const exited = once(host, 'exit');
  const lines = createInterface({ input: host.stdout })[Symbol.asyncIterator]();
  let browser;
  try {
    const { origin, instance } = JSON.parse((await lines.next()).value);
    assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
    assert.match(instance, /^synthetic-/);
    browser = await engine.launch(engine === chromium ? { executablePath: AIM_CHROME } : {});
    for (const width of CLEW_CAPTURE_DIR ? [1280, 390] : [1440, 390]) {
      try { await exercise(browser, origin, engine.name(), width); }
      catch (error) { console.error(engine.name(), width, error); failures.push([engine.name(), width]); }
    }
  } finally {
    await browser?.close();
    if (host.exitCode === null && !host.stdin.destroyed) host.stdin.end('stop\n');
    const [code] = await exited;
    assert.equal(code, 0);
    assert.deepEqual(await readdir(directory), []);
    await rmdir(directory);
  }
}
assert.deepEqual(failures, []);
