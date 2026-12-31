// Only the workspace refresh is refused, on a disposable loopback board.
import assert from 'node:assert/strict';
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
  const button = page.locator('#retry-topics'), box = page.locator('#inline-writing-body');
  const card = page.locator('#messages .message-card').first();
  const top = () => card.evaluate(el => el.getBoundingClientRect().top);
  const settle = () => page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
  const focus = () => page.evaluate(() => document.activeElement.id || document.activeElement.tagName);
  const errors = [];
  let fail = false, hold, reads = 0, openings = 0;
  page.on('pageerror', err => errors.push(err.message));
  await page.route(origin + '/api/view', async route => {
    const { name, args } = route.request().postDataJSON();
    if (name === 'topic_opening') openings++;
    if (name !== 'changes' || !(args.windows ?? [args]).some(row => row.scope.kind === 'workspace'))
      return route.continue();
    reads++;
    if (hold) await hold.promise;
    if (!fail) return route.continue();
    return route.fulfill({ status: 400, json: { error: { code: 'INVALID_ARGUMENT', message: 'Synthetic refusal' } } });
  });
  try {
    await page.goto(origin + '/clew/?topic=trail');
    await page.locator('#reply[data-journal=ready]').waitFor({ state: 'attached' });
    await page.locator('#outline [aria-current]').waitFor({ state: 'attached' });
    // Let the writer's first focus publish read marks before counting Retry reads.
    await box.evaluate(el => el.focus({ preventScroll: true }));
    await settle();
    await box.blur();
    await page.waitForLoadState('networkidle');
    await page.evaluate(() => document.fonts.ready);
    const before = await top();
    const documentTop = () => card.evaluate(el => el.getBoundingClientRect().top + scrollY);
    const original = await documentTop();
    fail = true;
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await button.waitFor();
    await settle();
    const attempts = reads, topicReads = openings;
    await button.focus();
    const start = await top();
    const noticeHeight = (await button.boundingBox()).height;
    await card.evaluate(el => {
      const initial = el.getBoundingClientRect().top;
      window.shift = 0;
      function frame() {
        window.shift = Math.max(window.shift, Math.abs(el.getBoundingClientRect().top - initial));
        requestAnimationFrame(frame);
      }
      frame();
    });
    const ready = () => page.waitForFunction(() => {
      const button = document.getElementById('retry-topics');
      return !button.disabled && button.getAttribute('aria-disabled') !== 'true';
    });
    for (let count = 1; count <= 2; count++) {
      hold = Promise.withResolvers();
      const request = page.waitForRequest(req => req.url() === origin + '/api/view' &&
        req.postDataJSON().name === 'changes' && req.postDataJSON().args.windows?.some(w => w.scope.kind === 'workspace'));
      // A locator press would refocus the button and mask the regression.
      await page.keyboard.press('Enter');
      await request;
      assert(await button.isDisabled());
      const during = await focus();
      await page.keyboard.press('Enter');
      await page.keyboard.press('Space');
      await button.evaluate(el => el.click());
      hold.resolve();
      hold = null;
      await ready();
      await settle();
      const after = await focus();
      assert.deepEqual({ during, after }, { during: 'retry-topics', after: 'retry-topics' });
      assert.equal(reads, attempts + count, 'A busy Retry queued another list read');
      assert.equal(await top(), start);
    }
    if (CLEW_CAPTURE_DIR) await page.screenshot({ path: join(CLEW_CAPTURE_DIR, engine + '-' + width + '-focus.png') });
    // A deliberate move to the writer during a slower failure must survive it.
    hold = Promise.withResolvers();
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => {
      const retry = document.getElementById('retry-topics');
      return retry.disabled || retry.getAttribute('aria-disabled') === 'true';
    });
    await box.evaluate(el => el.focus({ preventScroll: true }));
    hold.resolve();
    hold = null;
    await ready();
    await settle();
    assert.equal(await focus(), 'inline-writing-body');
    assert.equal(reads, attempts + 3);
    assert.equal(await page.evaluate(() => window.shift), 0);
    fail = false;
    await button.focus();
    await page.keyboard.press('Enter');
    await button.waitFor({ state: 'hidden' });
    // Let the workspace repaint finish. Keep sampling each frame across dismissal.
    await page.waitForLoadState('networkidle');
    await settle();
    assert.equal(reads, attempts + 4);
    assert.equal(openings, topicReads);
    const after = await top(), peak = await page.evaluate(() => window.shift);
    // The floating notice also keeps the card still on appearance and dismissal.
    if (await page.locator('#topics-failure').count()) {
      assert.equal(before, start);
      assert.equal(peak, 0);
      assert.equal(after, before);
    } else {
      // The original inline button takes up one row. WebKit can leave
      // the viewport scrolled when that row goes away on success.
      assert(peak <= noticeHeight);
      assert.equal(await documentTop(), original);
    }
    assert.deepEqual(errors, []);
    console.log(JSON.stringify({ engine, width, before, start, after, peak, reads: reads - attempts, stayed: true }));
  } finally {
    hold?.resolve();
    await page.close();
  }
}

const failures = [];
for (const engine of [chromium, webkit]) {
  const directory = await mkdtemp(join(scratch, 'list-retry-'));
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
    for (const width of [1440, 390]) {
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
