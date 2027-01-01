// Functional checks on a disposable loopback board. No timings or speed verdict.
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
const { AIM_CHROME, AIM_PLAYWRIGHT_CORE } = process.env;
assert(fixture && scratch && AIM_PLAYWRIGHT_CORE && AIM_CHROME?.endsWith(
  '/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing'));
const { chromium, webkit } = createRequire(import.meta.url)(AIM_PLAYWRIGHT_CORE);

async function exercise(engine, browser, width, origin, arrive) {
  const phone = width === 390;
  const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 900 },
    hasTouch: phone, isMobile: phone, colorScheme: 'dark' });
  await beforePreload(page);
  page.setDefaultTimeout(5000);
  const find = css => page.locator(css), sheet = find('#settings'), you = find('#you');
  const writer = find('#inline-writing-body'), button = name => sheet.getByRole('button', { name, exact: true });
  const press = el => phone ? el.tap() : el.click();
  const frames = () => page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
  const errors = [], resources = [], writes = [], views = [];
  let open = false;
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', request => {
    const { pathname } = new URL(request.url());
    if (/settings\.(css|mjs)$/.test(pathname)) resources.push(pathname);
    if (open && pathname === '/api/command') writes.push(request.postDataJSON().kind);
    if (pathname === '/api/view') views.push(request.postDataJSON().name);
  });
  const capture = async tag => {
    if (process.env.CLEW_CAPTURE_DIR) await page.screenshot({
      path: join(process.env.CLEW_CAPTURE_DIR, engine.name() + '-' + width + '-' + tag + '.png') });
  };
  const ready = async () => {
    await find('#clew[data-topic=orchard] #reply[data-journal=ready]').waitFor({ state: 'attached' });
    await page.evaluate(() => document.fonts.ready);
    await frames();
  };
  const show = async () => {
    if (phone) await press(await find('.held-back').isVisible() ? find('.held-back') :
      find('#phone-nav [aria-controls=topic-panel]'));
    if (phone && !resources.length) {
      await frames();
      const box = await you.boundingBox();
      assert(box.x < 16 && box.y > 770 && box.width >= 44 && box.height >= 44);
      await capture('topics');
    }
    await press(you);
    await sheet.waitFor();
    await frames();
    open = true;
    assert(await sheet.evaluate(el => el.scrollWidth === el.clientWidth));
    assert(await find('#messages').evaluate(el => el.inert));
  };
  const hide = async how => {
    open = false;
    if (how === 'back') await page.goBack();
    else if (how === 'escape') await page.keyboard.press('Escape');
    else await press(sheet.locator(':scope > button'));
    await sheet.waitFor({ state: 'hidden' });
    await frames();
    assert.equal(await find('#messages').evaluate(el => el.inert), false);
  };
  try {
    await page.goto(origin + '/clew/?topic=orchard');
    await ready();
    await find('#for-you').waitFor();
    await page.waitForLoadState('networkidle');
    assert.deepEqual(resources, []);
    const opening = await page.evaluate(() => performance.getEntriesByType('resource')
      .map(e => new URL(e.name).pathname.split('/').pop()).filter(name => /\.(m?js|css)$/.test(name)).sort());
    const cold = { assets: opening, reads: views.slice().sort() };
    if (process.env.CLEW_CONTROL) {
      assert.equal(await you.count(), 0);
      console.log(JSON.stringify({ engine: engine.name(), width, control: true, cold }));
      return;
    }
    const title = await find('#topic-title').textContent();
    await show();
    assert.equal(await sheet.locator(':scope > button').textContent(), '‹ ' + title);
    assert.equal(await sheet.locator('[role=status]').innerText(), 'Yours, in this browser');
    assert.equal(await sheet.locator('[aria-pressed=true]').count(), 3);
    assert.equal(resources.length, 2);
    assert.equal(await sheet.locator('a[href="/?health"]').count(), 1);
    assert.equal(await sheet.locator('a[href="/?topic=orchard"][rel=noopener][target=_blank]').count(), 8);
    await capture('settings');
    if (phone) {
      const box = await sheet.boundingBox();
      assert.equal(box.y + box.height, page.viewportSize().height);
      const keys = await sheet.getByText('Keys and gestures', { exact: true }).boundingBox();
      assert(keys.y + keys.height < box.y + box.height);
    }
    for (const link of await sheet.getByRole('link').all()) {
      await link.evaluate(el => el.scrollIntoView({ block: 'center' }));
      assert(await link.evaluate(el => {
        const box = el.getBoundingClientRect();
        return el.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
      }));
    }
    await sheet.evaluate(el => el.scrollTop = 0);
    await press(find('#for-you'));
    const overlay = page.getByRole('dialog', { name: 'For you' });
    await press(overlay.getByRole('button', { name: 'Close For you' }));
    await overlay.waitFor({ state: 'hidden' });
    assert(await sheet.isVisible());
    assert(await find('#messages').evaluate(el => el.inert));
    await hide('topic');
    const text = 'The map of the orchard is ready.';
    // Settle the draft's own autosave before checking for commands from Settings.
    const writeReply = async value => {
      const saved = page.waitForResponse(response => response.url() === origin + '/api/command' &&
        response.request().postDataJSON().kind === 'draft.save');
      await writer.fill(value);
      assert((await saved).ok());
      await writer.evaluate(el => { window.savedWriter = el; el.setSelectionRange(7, 10); });
      await frames();
    };
    await writeReply(text);
    const position = () => writer.evaluate(el => [el === window.savedWriter, el.value, el.selectionStart, el.selectionEnd,
      el.getBoundingClientRect().top, document.activeElement === el]);
    const before = await position();
    assert(before[5]);
    await show();
    await sheet.evaluate(el => el.scrollTop = el.scrollHeight);
    await frames();
    const action = find('#for-you');
    assert(await action.isVisible());
    if (phone) {
      const last = await sheet.getByRole('link').last().boundingBox();
      assert(last.y + last.height <= (await action.boundingBox()).y);
    }
    await capture('links');
    await press(action);
    await press(overlay.getByRole('button', { name: 'Close For you' }));
    await overlay.waitFor({ state: 'hidden' });
    await hide('back');
    assert.deepEqual(await position(), before);
    await page.goForward();
    await sheet.waitFor();
    await hide('escape');
    assert.deepEqual(await position(), before);
    await show();
    for (const label of ['Shrinks', 'Off', 'Stay open']) {
      await press(button(label));
      assert.equal(await button(label).getAttribute('aria-pressed'), 'true');
    }
    assert.deepEqual(await page.evaluate(() => ['shrink', 'unlit', 'expanded'].map(
      name => document.documentElement.hasAttribute('data-' + name))), [true, true, true]);
    assert.deepEqual(writes, []);
    await hide('topic');
    assert.equal(await writer.inputValue(), text);
    await page.reload();
    await ready();
    await show();
    for (const label of ['Shrinks', 'Off', 'Stay open']) {
      assert.equal(await button(label).getAttribute('aria-pressed'), 'true');
    }
    await page.evaluate(() => {
      const set = Storage.prototype.setItem;
      Storage.prototype.setItem = function(key, value) {
        if (key.startsWith('clew.reading.v1:')) throw new DOMException('No storage', 'QuotaExceededError');
        return set.call(this, key, value);
      };
    });
    await press(button('Stays'));
    assert.equal(await sheet.locator('[role=status]').innerText(), 'Until you close this page');
    assert.equal(await page.evaluate(() => document.documentElement.hasAttribute('data-shrink')), false);
    await hide('escape');
    await show();
    assert.equal(await button('Stays').getAttribute('aria-pressed'), 'true');
    await hide('back');
    // A new visit picks up saved options without fetching the Settings page.
    await page.goto(origin + '/clew/?topic=garden');
    await find('#clew[data-topic=garden] #reply[data-journal=ready]').waitFor({ state: 'attached' });
    const cards = find('#messages .message-card:visible');
    const group = find('#messages .stack-run');
    await group.waitFor({ state: 'attached' });
    await page.waitForLoadState('networkidle');
    assert.equal(await group.getAttribute('aria-expanded'), 'true');
    // Stay open applies to messages already loaded. Loading older pages
    // remains explicit, so changing the setting adds no opening requests.
    await press(find('.history-gap:visible').first());
    await find('#messages .message-card:visible').nth(18).waitFor();
    assert.equal(await cards.count(), 19);
    assert.equal(await find('#messages [data-fold-lines]').count(), 0);
    // Move up to read without blurring the reply. Restoring an offscreen
    // field can trigger the writer's own scroll even with preventScroll.
    await writeReply('A reply about the garden.\nKeep the second line.');
    const anchor = cards.nth(8).locator('.message-words');
    await anchor.evaluate(el => { window.line = el; el.scrollIntoView({ block: 'center' }); });
    await find('#held .held-line').waitFor();
    await page.waitForTimeout(350);
    const top = () => page.evaluate(() => window.line.getBoundingClientRect().top);
    const y = await top();
    const away = await position();
    const readingDrift = [];
    assert(away[4] >= page.viewportSize().height && away[5]);
    await show();
    for (const how of ['back', 'escape']) {
      if (how === 'escape') {
        await page.goForward();
        await sheet.waitFor();
      }
      await hide(how);
      const drift = await top() - y;
      readingDrift.push(drift);
      assert(Math.abs(drift) < 1, how + ' moved the reading line by ' + drift + 'px');
      assert.deepEqual((await position()).slice(0, 4), away.slice(0, 4));
      assert(await find(phone ? '.held-back' : '#you').evaluate(el => el === document.activeElement));
    }
    assert.equal(await find('#clew header.held-header').count(), 0);
    assert.equal(await find('.held-topic').isVisible(), !phone);
    assert.equal(await find('#held-more').isVisible(), !phone);
    const tint = async () => {
      const words = page.locator('.message-words > [data-start][data-end]').filter({ hasText: 'June 8' }).first();
      await words.hover();
      return words.evaluate(el => getComputedStyle(el).backgroundColor);
    };
    if (!phone) assert.equal(await tint(), 'rgba(0, 0, 0, 0)');
    await show();
    await press(button('On'));
    await press(button('Stays'));
    await hide('back');
    assert(Math.abs(await top() - y) < 1);
    if (!phone) assert.notEqual(await tint(), 'rgba(0, 0, 0, 0)');
    assert.equal(await find('#clew header.held-header').count(), phone ? 0 : 1);
    assert(await find('.held-topic').evaluate(el => getComputedStyle(el).display !== 'none') === phone);
    await show();
    const firstLine = await page.evaluate(() => {
      window.edge = [...document.querySelectorAll('#messages .message-words')].find(node => {
        const box = node.getBoundingClientRect();
        return box.bottom >= 24 && box.top < innerHeight;
      });
      return window.edge.getBoundingClientRect().top;
    });
    await press(button('Fold'));
    assert.equal(await group.getAttribute('aria-expanded'), 'false');
    assert(Math.abs(await page.evaluate(() => window.edge.getBoundingClientRect().top) - firstLine) < 1);
    await press(button('Stay open'));
    assert.equal(await group.getAttribute('aria-expanded'), 'true');
    const next = await arrive();
    await find('#messages [data-id="' + next + '"]').waitFor({ state: 'attached' });
    await frames();
    assert.deepEqual(writes, []);
    await hide('escape');
    assert(Math.abs(await page.evaluate(() => window.edge.getBoundingClientRect().top) - firstLine) < 1);
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    await page.waitForTimeout(400);
    assert.equal(await group.getAttribute('aria-expanded'), 'true');
    await show();
    await press(button('Fold'));
    await hide('topic');
    assert.equal(await group.getAttribute('aria-expanded'), 'false');
    assert(await cards.count() < 10);
    assert(await find('#messages [data-fold-lines=intro]').count() > 0);
    if (width === 390 || width === 1440) {
      await show();
      open = false;
      await page.keyboard.press('Alt+d');
      const draft = page.getByRole('textbox', { name: 'Write a new thread' });
      await draft.fill('The next garden opens in May.');
      await show();
      await hide('back');
      assert.equal(await draft.inputValue(), 'The next garden opens in May.');
      await draft.press('Escape');
      await writer.waitFor();
      await show();
      open = false;
      await press(find(phone ? '#phone-nav [aria-controls=all-threads]' : '#thread-heading [aria-controls=all-threads]'));
      await find('#all-threads').waitFor();
      if (!phone) {
        await press(you);
        await sheet.waitFor();
        assert(await find('#all-threads').evaluate(el => el.inert));
        assert.equal(await find('#for-you').evaluate(el => el.inert), false);
        await page.reload();
        await find('#clew[data-topic=garden] #reply[data-journal=ready]').waitFor({ state: 'attached' });
        await sheet.waitFor();
        assert.equal(await sheet.evaluate(el => el.inert), false);
        await page.keyboard.press('Escape');
        await find('#all-threads').waitFor();
        await sheet.waitFor({ state: 'hidden' });
        assert(await find('#messages').evaluate(el => el.inert));
        assert.equal(await find('#all-threads').evaluate(el => el.inert), false);
      }
      await page.goBack();
      await find('#all-threads').waitFor({ state: 'hidden' });
      assert.equal(await find('#messages').evaluate(el => el.inert), false);
    }
    if (width === 1440) {
      // Team and Settings use the same URL. On reload the covered Team
      // must not hide Settings, and Escape should reveal an operable Team.
      const team = find('#team-list'), feed = team.locator('.open-feed');
      await press(find('.open-team:visible'));
      await feed.waitFor();
      await press(you);
      await sheet.waitFor();
      assert(await team.evaluate(el => el.inert));
      await page.reload();
      await find('#clew[data-topic=garden] #reply[data-journal=ready]').waitFor({ state: 'attached' });
      await page.waitForLoadState('networkidle');
      await sheet.waitFor();
      assert.equal(await sheet.evaluate(el => el.inert), false);
      await page.keyboard.press('Escape');
      await feed.waitFor();
      assert(await find('#messages').evaluate(el => el.inert));
      await press(feed);
      await team.waitFor({ state: 'hidden' });
      assert.equal(await find('#messages').evaluate(el => el.inert), false);
      // A single click should close one history entry at a time. Two
      // concurrent Back calls leave WebKit stuck on Team.
      await press(find('.open-team:visible'));
      await feed.waitFor();
      await press(you);
      await sheet.waitFor();
      await press(find('#thread-heading [aria-controls=all-threads]'));
      await find('#day-list a').first().waitFor();
      await page.goBack();
      await find('#all-threads').waitFor({ state: 'hidden' });
      assert.equal(await find('#messages').evaluate(el => el.inert), false);
    }
    assert.deepEqual(errors, []);
    assert.deepEqual(writes, []);
    console.log(JSON.stringify({ engine: engine.name(), width, cold, lazy: true, readingDrift, preserved: before.slice(2), saved: true, fallback: true }));
  } catch (error) {
    console.error({ errors, resources, views, writes, status: await find('#reader-status').textContent() });
    await capture('failure');
    throw error;
  } finally { await page.close(); }
}

for (const engine of [chromium, webkit]) for (const width of [390, 1440, 1200, 1280]) {
  const dir = await mkdtemp(join(scratch, 'settings-'));
  const host = spawn('/usr/bin/python3', ['-IB', fileURLToPath(new URL('./check-settings.py', import.meta.url)),
    fixture, checkout, dir], { stdio: ['pipe', 'pipe', 'inherit'] });
  const exited = once(host, 'exit');
  const lines = createInterface({ input: host.stdout })[Symbol.asyncIterator]();
  let browser;
  try {
    const { origin, instance } = JSON.parse((await lines.next()).value);
    assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
    assert.match(instance, /^synthetic-/);
    browser = await engine.launch(engine === chromium ? { executablePath: AIM_CHROME } : {});
    const arrive = async () => {
      host.stdin.write('arrive\n');
      return JSON.parse((await lines.next()).value);
    };
    try { await exercise(engine, browser, width, origin, arrive); }
    catch (error) { console.error(engine.name(), width, error); process.exitCode = 1; }
  } finally {
    await browser?.close();
    if (host.exitCode === null && !host.stdin.destroyed) host.stdin.end('stop\n');
    const [code] = await exited;
    assert.equal(code, 0);
    assert.deepEqual(await readdir(dir), []);
    await rmdir(dir);
  }
}
