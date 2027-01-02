// Each engine gets a disposable Core board. Simulate tab visibility, fold attributes and read refusals.
import assert from 'node:assert/strict';
import { watchPage } from './check-page-errors.mjs';
import { installClock } from './check-refresh-clock.mjs';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const { AIM_CHROME, AIM_PLAYWRIGHT_CORE, CLEW_PICTURES } = process.env;
assert(AIM_CHROME?.endsWith('/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing'));
const { chromium, webkit } = createRequire(import.meta.url)(AIM_PLAYWRIGHT_CORE);
const [scratch, checkout = fileURLToPath(new URL('../', import.meta.url))] = process.argv.slice(2);
const fixture = fileURLToPath(new URL('read-fixture.py', import.meta.url));
assert(scratch);

async function check(page, name, { origin, messages }, ask) {
  assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
  const reports = [];
  page.setDefaultTimeout(7000);
  const visits = watchPage(page);
  page.on('request', request => {
    if (request.url() === origin + '/api/command') {
      const row = request.postDataJSON();
      if (row.kind === 'topic.read_through') reports.push(row);
    }
  });
  // Stand in for a background tab and both folding modes on the Step 1 parent.
  // The sequence gap and neighbouring thread are real. The first visit uses real writes throughout.
  await page.addInitScript(ids => {
    window.showTab = visible => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: visible ? 'visible' : 'hidden' });
      Object.defineProperty(document, 'hidden', { configurable: true, value: !visible });
      document.dispatchEvent(new Event('visibilitychange'));
    };
    window.showTab(false);
    const folds = new MutationObserver(() => {
      const card = index => document.querySelector('#messages [data-id="' + ids[index] + '"]');
      if (!card(3) || !card(4)) return;
      // The real fold observer also redraws after a writer or total change.
      if (!card(3).hidden) card(3).hidden = true;
      if (!card(4).dataset.foldLines) card(4).dataset.foldLines = 'intro';
    });
    window.releaseFolds = () => folds.disconnect();
    folds.observe(document, { childList: true, subtree: true, attributes: true,
      attributeFilter: ['hidden', 'data-fold-lines'] });
  }, messages.map(m => m.id));
  const row = seq => page.locator('#messages > [data-id="' + messages[seq - 1].id + '"]');
  const line = row(2).locator('.new-line span');
  const counter = page.locator('#outline a[data-topic-id=garden]');
  const frame = () => page.evaluate(async () => {
    await document.fonts.ready;
    for (let i = 0; i < 5; i++) await new Promise(requestAnimationFrame);
  });
  const badge = n => page.locator('#outline a[data-topic-id=garden][data-unread="' + n + '"]').waitFor({ state: 'attached' });
  await visits.goto(origin + '/clew/?topic=garden');
  await counter.waitFor();
  await row(9).waitFor();
  await frame();
  assert.equal(await page.locator('#messages .message-card').count(), 7);
  assert.equal(await line.innerText(), '6 new');
  assert.equal(await row(4).isVisible(), false);
  assert.equal(await row(5).getAttribute('data-fold-lines'), 'intro');
  assert.deepEqual(reports, []);
  assert.deepEqual(await ask('unread'), [2,3,4,5,6,7,8,9]);
  async function measure(count) {
    const positions = [], counts = [];
    for (const width of [1440, 1280, 390]) {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 960 });
      await frame();
      assert.equal(await line.innerText(), '6 new');
      counts.push(await counter.getAttribute('data-unread'));
      positions.push(await line.evaluate(el => el.getBoundingClientRect().top));
      if (CLEW_PICTURES) {
        const path = join(CLEW_PICTURES, name + '-' + width + '-unread-' + count + '.png');
        await page.screenshot({ path });
      }
    }
    return { positions, counts };
  }
  const before = await measure(8);
  await page.setViewportSize({ width: 1440, height: 1100 });
  await frame();
  assert.deepEqual(reports, []);
  const numbers = () => reports.map(r => [r.args.from_seq, r.args.seq]);
  const firstReport = page.waitForRequest(request => request.url() === origin + '/api/command' &&
    request.postDataJSON().kind === 'topic.read_through', { timeout: 3000 });
  await page.evaluate(() => window.showTab(true));
  await firstReport;
  await badge(4);
  assert.deepEqual(numbers(), [[1,2],[6,7],[9,9]]);
  assert.deepEqual(await ask('unread'), [3,4,5,8]);
  assert.equal(await line.innerText(), '6 new');
  assert.equal(await page.locator('#messages .unread').count(), 6);
  const after = await measure(4);
  assert.deepEqual(before.counts, ['8', '8', '8']);
  assert.deepEqual(after.counts, ['4', '4', '4']);
  assert.deepEqual(after.positions, before.positions);
  await page.evaluate(() => window.showTab(false));
  await page.evaluate(() => window.releaseFolds());
  await row(4).evaluate(el => { el.hidden = false; });
  await row(5).evaluate(el => { delete el.dataset.foldLines; });
  await row(5).scrollIntoViewIfNeeded();
  await frame();
  assert.deepEqual(await ask('unread'), [3,4,5,8]);
  await page.evaluate(() => window.showTab(true));
  await badge(2);
  assert.deepEqual(await ask('unread'), [3,8]);
  assert.equal(await line.innerText(), '6 new');
  assert.equal(await page.locator('#messages .unread').count(), 6);
  for (const report of reports) {
    const { from_seq, seq, seen_revisions } = report.args;
    assert.equal(report.target.topic_id, 'garden');
    assert.deepEqual(seen_revisions, Object.fromEntries(messages.slice(from_seq-1,seq).map(m => [m.id, 1])));
  }
  assert.equal(new Set(reports.map(r => r.operation_id)).size, reports.length);
  assert.deepEqual(numbers(), [[1,2],[6,7],[9,9],[4,5]]);
  // With the side panels closed the phone has room for the whole thread.
  // Leave the incoming record below the viewport until the explicit scroll.
  await page.setViewportSize({ width: 390, height: 400 });
  await page.evaluate(() => window.scrollTo(0, 0));
  await frame();
  const lineTop = await line.evaluate(el => el.getBoundingClientRect().top);
  const stamp = row(2).locator('.new-line small');
  const stampTop = await stamp.evaluate(el => el.getBoundingClientRect().top);
  const arrival = await ask('arrival');
  await page.locator('#messages [data-id="' + arrival + '"]').waitFor();
  await frame();
  assert.equal(await line.innerText(), '7 new');
  assert.equal(await stamp.evaluate(el => el.getBoundingClientRect().top), stampTop);
  assert.equal(await row(2).evaluate(el => el.classList.contains('unread')), true);
  await badge(3);
  assert.equal(await line.evaluate(el => el.getBoundingClientRect().top), lineTop);
  assert.deepEqual(await ask('unread'), [3,8,10]);
  const added = page.locator('#messages [data-id="' + arrival + '"]');
  await added.scrollIntoViewIfNeeded();
  await badge(2);
  assert.deepEqual(numbers().at(-1), [10,10]);
  assert.equal(await line.innerText(), '7 new');
  assert.deepEqual(await ask('unread'), [3,8]);
  await page.waitForLoadState('networkidle');
  await visits.reload();
  await page.locator('#thread-end:not([hidden])').waitFor();
  await badge(2);
  assert.equal(await page.locator('#messages .unread').count(), 0);
  assert.deepEqual(await ask('unread'), [3,8]);

  const garden = numbers();
  await page.evaluate(() => window.releaseFolds());
  // On a fresh visit, delay the receipt for already-read 1 while the
  // reader scrolls from 4–5 to 5–6. No later gesture should be needed.
  const strip = page.locator('#messages');
  const fold = strip.locator('button.stack-run[aria-expanded="false"]');
  const gaps = strip.locator('button.history-gap:visible');
  for (let i = 0; i < 8 && await strip.locator('.message-card').count() < 8; i++) {
    if (await fold.count()) await fold.click();
    else await gaps.last().click();
    await strip.locator('.history-gap:disabled').first().waitFor({ state: 'detached' });
    await frame();
  }
  assert.equal(await strip.locator('.message-card').count(), 8);
  await strip.evaluate(host => {
    host.style.cssText = 'position:fixed;top:120px;left:50px;width:640px;height:240px;overflow:auto;z-index:10';
    for (const card of host.querySelectorAll('.message-card')) {
      card.hidden = false;
      delete card.dataset.foldLines;
      card.style.cssText = 'height:120px;box-sizing:border-box';
    }
    host.querySelectorAll('.message-card')[1].hidden = true;
    host.scrollTop = 0;
  });
  await frame();
  const delay = Promise.withResolvers();
  const command = origin + '/api/command';
  const wait = page.waitForRequest(r => r.url() === command && r.postDataJSON().kind === 'topic.read_through');
  await page.route(command, async route => {
    if (route.request().postDataJSON().kind === 'topic.read_through') await delay.promise;
    await route.continue();
  });
  await page.evaluate(() => window.showTab(true));
  const pending = await wait;
  for (const offset of [120, 240]) {
    await strip.evaluate((host, y) => { host.scrollTop = y; }, offset);
    await frame();
  }
  delay.resolve();
  await (await pending.response()).finished();
  await frame();
  await page.waitForLoadState('networkidle');
  const scrolled = numbers().slice(garden.length);
  assert.deepEqual(scrolled, [[1,1],[5,6]]);
  assert.deepEqual(await ask('unread'), [3,8]);
  await page.evaluate(() => window.showTab(false));
  await page.unroute(command);

  const meadow = await ask('gap');
  const badgeForMeadow = n => page.locator('#outline a[data-topic-id=meadow][data-unread="' + n + '"]').waitFor({ state: 'attached' });
  const unread = meadow.slice(1).map(m => m.seq);
  let refuse = true, release;
  const held = new Promise(resolve => { release = resolve; });
  const refused = [];
  await page.route(origin + '/api/command', async route => {
    const { instance_id, operation_id, kind, target, args } = route.request().postDataJSON();
    if (!refuse || kind !== 'topic.read_through' || target.topic_id !== 'meadow') return route.continue();
    refused.push([args.from_seq, args.seq]);
    await held;
    await route.fulfill({ json: { instance_id, operation_id, kind, recorded: true,
      status: 'rejected', error: { code: 'FORBIDDEN' } } });
  });
  await page.setViewportSize({ width: 1280, height: 2400 });
  await page.waitForLoadState('networkidle');
  // Refuse the optional fill once to exercise real sparse reads, then
  // let the reader manually fetch the missing records as before.
  let refusedPage = false;
  await page.route(origin + '/api/view', route => {
    const { name, args } = route.request().postDataJSON();
    if (name !== 'topic_messages' || !args.cursor || !args.dossier_id || refusedPage) return route.continue();
    refusedPage = true;
    return route.fulfill({ status: 400, json: { error: { code: 'VIEW_TOO_LARGE', message: 'Page unavailable.' } } });
  });
  await visits.goto(origin + '/clew/?topic=meadow');
  await badgeForMeadow(14);
  const cards = page.locator('#messages .message-card');
  await frame();
  const ids = await cards.evaluateAll(rows => rows.map(el => el.dataset.id));
  const omitted = meadow.filter(m => !ids.includes(m.id)).map(m => m.seq);
  assert(omitted.length > 0 && ids.includes(meadow.at(-1).id) && ids.includes(meadow[1].id));
  const original = page.locator('#messages [data-id="' + meadow[1].id + '"] .new-line span');
  await page.locator('button.history-gap:visible').last().waitFor();
  assert(refusedPage);
  assert.equal(await original.innerText(), (14 - omitted.length) + '+ new');
  const reportStart = reports.length;
  // While Core is answering the first run, hide the tab. The queued tail
  // may not start in the background even if it was previously visible.
  const blocked = page.waitForRequest(request => request.url() === origin + '/api/command' &&
    request.postDataJSON().kind === 'topic.read_through');
  await page.evaluate(() => window.showTab(true));
  const first = await blocked;
  await page.evaluate(() => window.showTab(false));
  release();
  await first.response();
  await frame();
  assert.deepEqual(refused, [[meadow[0].seq, meadow[2].seq]]);
  assert.deepEqual(numbers().slice(reportStart), refused);
  await badgeForMeadow(14);
  assert.deepEqual(await ask('remaining'), unread);

  // A fresh sighting, never a timer, retries a refused read. The hole stays unread.
  refuse = false;
  await page.evaluate(() => window.showTab(true));
  await badgeForMeadow(omitted.length);
  assert.deepEqual(await ask('remaining'), omitted);
  const sparse = numbers().slice(reportStart);
  const loaded = new Set(meadow.filter(m => ids.includes(m.id)).map(m => m.seq));
  for (const [start, end] of sparse) {
    for (let seq = start; seq <= end; seq++) assert(loaded.has(seq), 'Crossed a gap or another topic');
  }
  await page.locator('button.history-gap').last().click();
  await badgeForMeadow(0);
  assert.equal(await cards.count(), meadow.length);
  assert.equal(await original.innerText(), '14 new');
  assert.deepEqual(await ask('remaining'), []);
  assert.deepEqual(await ask('unread'), [3,8]);

  // A preview is incomplete even if all of the clipped text fits on screen.
  const preview = await ask('preview');
  const card = page.locator('#messages [data-id="' + preview.id + '"]');
  const more = card.locator('.message-more');
  await more.waitFor();
  await more.scrollIntoViewIfNeeded();
  await frame();
  await badgeForMeadow(1);
  assert.deepEqual(await ask('remaining'), [preview.seq]);
  assert(!reports.some(r => Object.hasOwn(r.args.seen_revisions, preview.id)));
  await more.click();
  await badgeForMeadow(0);
  assert.match(await card.innerText(), /The final flower/);
  assert.deepEqual(await ask('remaining'), []);
  assert.deepEqual(numbers().at(-1), [preview.seq, preview.seq]);
  assert.equal(await original.innerText(), '15 new');
  for (const { args } of reports.slice(reportStart)) {
    const covered = [...meadow, preview].filter(m => m.seq >= args.from_seq && m.seq <= args.seq);
    assert.equal(covered.length, args.seq - args.from_seq + 1);
    assert.deepEqual(args.seen_revisions, Object.fromEntries(covered.map(m => [m.id, 1])));
  }
  // Coalesce real board updates. Keep the actual history response behind
  // the loading row. Check short and sustained refusals as well as a
  // non-retryable error that should show the action immediately.
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.evaluate(() => window.scrollTo(0, 0));
  await frame();
  const position = () => original.evaluate(el => {
    const box = el.nextElementSibling.getBoundingClientRect();
    return { divider: el.getBoundingClientRect().top, next: box.top, scrollY };
  });
  const start = await position();
  assert.equal(start.scrollY, 0);
  const visibleGap = page.locator('#messages .history-gap:visible');
  const retry = visibleGap.filter({ hasText: /Messages didn’t load Retry/ });
  // The next message moves down as history fills in. The message just
  // above the button and the button itself should stay put in the window.
  const gapPosition = () => visibleGap.evaluate(button => {
    const above = button.previousElementSibling;
    const neighbor = above.getBoundingClientRect();
    const box = button.getBoundingClientRect();
    const inView = rect => rect.height > 0 && rect.top >= 0 && rect.bottom <= innerHeight;
    if (!above.matches('.message-card') || above.dataset.id !== button.dataset.after ||
        !inView(neighbor) || !inView(box)) {
      throw new Error('Expected the history gap and preceding message in view');
    }
    return { id: above.dataset.id, neighbor: neighbor.top, top: box.top, height: box.height };
  });
  const url = origin + '/api/view';
  const isHistory = ({ name, args }) =>
    name === 'topic_messages' && args.dossier_id && args.cursor && !args.exchange_layout;
  // Let the first three retries run in real time. The scroll fold and
  // opening measurements also use 250 and 1500 ms and must finish normally.
  await page.evaluate(installClock, { longOnly: true });
  let count = 15;
  for (const [n, outcome] of [[36, 'short'], [120, 'error'], [120, 'sustained']]) {
    const update = Promise.withResolvers(), history = Promise.withResolvers();
    const retried = Promise.withResolvers();
    let fail = outcome === 'error', busy = !fail, refusals = 0;
    const hold = async route => {
      await update.promise;
      if (isHistory(route.request().postDataJSON())) {
        await history.promise;
        if (fail) {
          fail = false;
          return route.fulfill({ status: 400, json: { error: { code: 'VIEW_TOO_LARGE' } } });
        }
        if (busy) {
          ++refusals;
          return route.fulfill({ status: 503, json: { recorded: false, error: { code: 'SERVER_BUSY' } } });
        }
        if (outcome !== 'short') await retried.promise;
      }
      return route.continue();
    };
    await page.route(url, hold);
    try {
      const expected = await ask('burst ' + n);
      count += n;
      update.resolve();
      await visibleGap.filter({ hasText: /^Loading messages$/ }).waitFor();
      const held = await original.innerText();
      assert.match(held, /^[0-9]+[+] new$/);
      assert.equal(await page.locator('#current-thread strong').innerText(), held);
      assert.deepEqual(await position(), start);
      let loading;
      if (outcome !== 'short') {
        await visibleGap.evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
        await frame();
        loading = await gapPosition();
      }
      history.resolve();
      if (outcome !== 'error') {
        const advance = ms => page.evaluate(ms => window.refusals.advance(ms), ms);
        const delay = async () => {
          await page.waitForFunction(() => window.refusals.delays().length > 0);
          const delays = await page.evaluate(() => window.refusals.delays());
          assert.equal(delays.length, 1, 'expected a single backoff, saw ' + delays);
          assert.equal(await visibleGap.last().textContent(), 'Loading messages');
          return delays[0];
        };
        const next = await delay();
        assert.equal(refusals, 4);
        assert(next >= 3000 && next < 4000);
        if (outcome === 'short') {
          busy = false;
          await advance(next);
        } else {
          // Still refused just before the deadline. Wake the existing
          // delay with the gap's Retry once the warning appears.
          await advance(29999);
          await delay();
          await advance(1);
          busy = false;
        }
      }
      if (loading) {
        await retry.waitFor();
        assert.deepEqual(await gapPosition(), loading);
        await Promise.all([
          page.waitForRequest(request => request.url() === url && isHistory(request.postDataJSON())),
          retry.click(),
        ]);
        // Keep the response pending until the clicked row has painted.
        await frame();
        assert.deepEqual(await gapPosition(), loading);
        retried.resolve();
      }
      await cards.nth(expected.length - 1).waitFor({ state: 'attached' });
      await frame();
      assert.deepEqual(await cards.evaluateAll(nodes => nodes.map(node => node.dataset.id)), expected);
      assert.equal(await visibleGap.count(), 0);
      assert.equal(await original.innerText(), count + ' new');
      if (loading) {
        const above = page.locator('#messages .message-card[data-id="' + loading.id + '"]');
        assert.equal(await above.evaluate(el => el.getBoundingClientRect().top), loading.neighbor);
        await page.evaluate(() => window.scrollTo(0, 0));
        await frame();
      }
      assert.deepEqual(await position(), start);
      // After the idle fold runs, replies that just loaded must still be
      // readable without opening an earlier-messages control.
      await cards.nth(expected.length - n + 3).scrollIntoViewIfNeeded();
      await page.waitForTimeout(350);
      assert.equal(await cards.evaluateAll((rows, n) => rows.slice(-n).every(row => !row.hidden), n), true);
      await page.evaluate(() => window.scrollTo(0, 0));
      await frame();
      assert.deepEqual(await position(), start);
    } finally {
      update.resolve();
      history.resolve();
      retried.resolve();
      await page.unroute(url, hold);
    }
  }
  assert.deepEqual(visits.failures(), []);
  console.log(JSON.stringify({ name, garden, scrolled, bursts: [36, 120, 120], lineTop, stableLine: before.positions, widths: [1440,1280,390], refused, sparse,
    omitted, remainingAfterPaging: [], expanded: preview.seq, otherThread: [3,8] }));
}

let failed = false;
for (const engine of [chromium, webkit]) {
  const child = spawn('/usr/bin/python3', ['-IB', fixture, checkout, scratch], { stdio: ['pipe','pipe','inherit'] });
  const exit = once(child, 'exit');
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const read = async () => JSON.parse((await lines.next()).value);
  let browser;
  try {
    const seed = await read();
    browser = await engine.launch(engine === chromium ? { executablePath: AIM_CHROME } : {});
    const page = await browser.newPage({ viewport: { width: 1440, height: 1100 } });
    await check(page, engine.name(), seed, async command => {
      child.stdin.write(command + '\n');
      return read();
    });
  } catch (error) {
    console.error(engine.name(), error);
    failed = true;
  } finally {
    await browser?.close();
    child.stdin.end();
    assert.equal((await exit)[0], 0);
  }
}
if (failed) process.exitCode = 1;
