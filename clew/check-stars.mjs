// Optimistic star and cross-tab checks against a disposable board. The optional checkout
// lets the same driver demonstrate the missing behavior on its parent.
import { beforePreload } from './check-cold.mjs';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readdir, rmdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const [fixture, scratch, checkout = fileURLToPath(new URL('../', import.meta.url))] = process.argv.slice(2);
const { AIM_CHROME, AIM_PLAYWRIGHT_CORE, CLEW_PICTURES } = process.env;
assert(fixture && scratch && AIM_PLAYWRIGHT_CORE && AIM_CHROME?.endsWith(
  '/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing'));
const { chromium, webkit } = createRequire(import.meta.url)(AIM_PLAYWRIGHT_CORE);

async function check(browser, origin, width) {
  const phone = width === 390, errors = [];
  const context = await browser.newContext({ colorScheme: 'dark', hasTouch: phone, isMobile: phone,
    viewport: { width, height: phone ? 844 : 900 } });
  context.setDefaultTimeout(7000);
  context.on('page', p => p.on('pageerror', error => errors.push(error.message)));
  const tap = control => phone ? control.tap() : control.click();
  const photo = async (p, name) => {
    if (CLEW_PICTURES) await p.screenshot({
      path: join(CLEW_PICTURES, browser.browserType().name() + '-' + width + '-' + name + '.png') });
  };
  const open = async () => {
    const p = await context.newPage();
    await beforePreload(p);
    await p.goto(origin + '/clew/?topic=orchard');
    await p.locator('#reply[data-journal=ready]').waitFor({ state: 'attached' });
    return p;
  };
  const page = await open();
  const rows = page.locator('#messages > .message-card');
  const repeated = rows.locator('> .message-meta[hidden]').last();
  const id = await (await repeated.count() ? repeated.locator('..') : rows.nth(1)).getAttribute('data-id');
  const row = p => p.locator('.message-card[data-id="' + id + '"]');
  const mark = p => row(p).locator('.message-link .message-star');
  const room = p => p.locator('dialog.room[open][data-message="' + id + '"]');
  const choose = async (p, key) => {
    const card = row(p);
    if (phone) {
      if (!await card.locator('.message-actions').isVisible()) await card.locator('.message-words').tap();
      await card.locator('.message-actions').tap();
    } else {
      await card.evaluate(el => { el.tabIndex = -1; el.focus(); });
      await p.keyboard.press('Shift+F10');
    }
    await tap(p.locator('[role=menu] [data-command=' + key + ']'));
  };
  async function leftOfTime(star) {
    const geometry = await star.evaluate(el => {
      const time = el.nextElementSibling, a = el.getBoundingClientRect(), b = time.getBoundingClientRect();
      const meta = el.closest('.message-meta');
      return { glyph: el.textContent, tag: time.localName, gap: b.left - a.right, left: a.left, right: b.right,
        aligned: a.top < b.bottom && a.bottom > b.top,
        clearance: meta && getComputedStyle(el.parentNode).position === 'absolute'
          ? meta.getBoundingClientRect().left - b.right : null };
    });
    assert.equal(geometry.glyph, '★');
    assert.equal(geometry.tag, 'time');
    assert(geometry.aligned && geometry.gap >= 0 && geometry.left >= 0 && geometry.right <= width &&
      (geometry.clearance === null || geometry.clearance >= 4), JSON.stringify(geometry));
    return geometry;
  }
  async function wideStamp(p) {
    const time = row(p).locator('.message-link time'), saved = await time.textContent();
    try {
      await time.evaluate(el => { el.textContent = '12:48 PM'; });
      return await leftOfTime(mark(p));
    } finally {
      await time.evaluate((el, value) => { el.textContent = value; }, saved);
    }
  }
  const live = async (p, value) => {
    await room(p).locator('.room-star[aria-pressed="' + value + '"]:enabled').waitFor();
    await mark(p).waitFor({ state: value ? 'attached' : 'detached' });
    if (value) await leftOfTime(room(p).locator('.room-star'));
  };
  let plan;
  await page.route(origin + '/api/command', async route => {
    const request = route.request().postDataJSON();
    if (request.kind !== 'message.star' || !plan) return route.continue();
    const held = plan;
    await held.release.promise;
    if (held.reject) return route.fulfill({ json: { ...request, recorded: true, status: 'rejected', result: null,
      affected: [], error: { code: 'REVISION_CONFLICT', message: 'The star changed elsewhere.', retryable: false } } });
    await route.continue();
  });
  async function press(value, reject, reader = false) {
    plan = { reject, release: Promise.withResolvers() };
    const seen = page.waitForRequest(r => r.url() === origin + '/api/command' && r.postDataJSON().kind === 'message.star');
    const star = room(page).locator('.room-star');
    const response = page.waitForResponse(r => r.url() === origin + '/api/command' &&
      r.request().postDataJSON().kind === 'message.star');
    try {
      if (reader === 'menu') {
        await tap(room(page).locator('.room-more'));
        await tap(room(page).locator('[data-command=star]'));
      } else if (reader) await tap(star);
      else await choose(page, 'star');
      const request = (await seen).postDataJSON();
      assert.equal(request.target.message_id, id);
      assert.equal(request.args.starred, value);
      assert.equal(await mark(page).count(), Number(value), 'The card must change before the receipt');
      if (reader) {
        assert.equal(await star.getAttribute('aria-pressed'), String(value));
        assert(await star.isDisabled());
      } else if (value) {
        await mark(page).scrollIntoViewIfNeeded();
        await photo(page, 'pending');
        await leftOfTime(mark(page));
      }
    } finally {
      plan.release.resolve();
      plan = null;
      await response.catch(() => {});
    }
    assert.equal((await (await response).json()).status, reject ? 'rejected' : 'committed');
    if (reject) {
      const notice = page.locator(reader ? '.room-star-notice' : '.fold-note').filter({ hasText: 'The star changed elsewhere.' });
      await notice.waitFor();
      const bounds = await notice.boundingBox();
      assert(bounds.y >= 0 && bounds.y + bounds.height <= page.viewportSize().height, JSON.stringify(bounds));
      assert.equal(await mark(page).count(), Number(!value));
      if (reader) await live(page, !value);
      await photo(page, reader ? 'reader-rejected' : 'rejected');
    }
  }
  try {
    const hidden = await row(page).locator('.message-meta').isHidden();
    assert.equal(await mark(page).count(), 0);
    await press(true, true);
    assert.equal(await row(page).locator('.message-meta').isHidden(), hidden);
    const other = await open();
    await choose(other, 'reader');
    await live(other, false);
    await page.bringToFront();
    await press(true, false);
    await other.bringToFront();
    await live(other, true);
    await photo(other, 'reader');
    await page.bringToFront();
    await page.reload();
    await mark(page).waitFor();
    await mark(page).scrollIntoViewIfNeeded();
    const position = await leftOfTime(mark(page));
    const wide = await wideStamp(page);
    await photo(page, 'saved');
    await choose(page, 'reader');
    await live(page, true);
    await press(false, true, true);
    await press(false, true, 'menu');
    await tap(room(page).locator('.room-back'));
    await room(page).waitFor({ state: 'detached' });
    await press(false, true);
    if (!phone) {
      const [child] = await Promise.all([page.waitForEvent('popup'), choose(page, 'window')]);
      await child.locator('#clew[data-thread-window]').waitFor();
      await mark(child).waitFor();
      await mark(child).scrollIntoViewIfNeeded();
      await leftOfTime(mark(child));
      await wideStamp(child);
      await photo(child, 'standalone');
      await child.close();
      await row(page).waitFor();
    }
    await press(false, false);
    await other.bringToFront();
    await live(other, false);
    await other.reload();
    await row(other).waitFor();
    assert.equal(await mark(other).count(), 0);
    await choose(other, 'reader');
    await live(other, false);
    assert.deepEqual(errors, []);
    return { width, touch: phone, repeatedMinute: hidden, position, wide, refusals: 4, liveAndReload: true };
  } finally {
    await context.close();
  }
}

const directory = await mkdtemp(join(scratch, 'stars-'));
const host = spawn('/usr/bin/python3', ['-IB', fixture, '--paired', '--checkout', checkout, '--scratch', directory],
  { stdio: ['pipe', 'pipe', 'inherit'] });
const exited = once(host, 'exit');
try {
  const lines = createInterface({ input: host.stdout })[Symbol.asyncIterator]();
  let fresh = false;
  for (const engine of [chromium, webkit]) {
    const browser = await engine.launch(engine === chromium ? { executablePath: AIM_CHROME } : {});
    try {
      for (const width of [390, 1440]) {
        if (fresh) host.stdin.write('fresh\n');
        fresh = true;
        const { origin, instance, builds } = JSON.parse((await lines.next()).value);
        assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
        assert.match(instance, /^synthetic-/);
        const result = await check(browser, origin, width);
        console.log(JSON.stringify({ engine: engine.name(), version: browser.version(), builds, ...result }));
      }
    } finally {
      await browser.close();
    }
  }
} finally {
  host.stdin.end('stop\n');
  assert.deepEqual(await exited, [0, null]);
  assert.deepEqual(await readdir(directory), []);
  await rmdir(directory);
}
