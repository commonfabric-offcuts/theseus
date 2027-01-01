// Functional checks on a disposable loopback board. No timings or speed verdict.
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

async function exercise(engine, browser, width) {
  const dir = await mkdtemp(join(scratch, 'thread-pins-'));
  const host = spawn('/usr/bin/python3', ['-IB', fileURLToPath(new URL('./check-thread-pins.py', import.meta.url)),
    fixture, checkout, dir], { stdio: ['pipe', 'pipe', 'inherit'] });
  const exited = once(host, 'exit');
  const lines = createInterface({ input: host.stdout })[Symbol.asyncIterator]();
  const phone = width === 390;
  const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 980 },
    hasTouch: phone, isMobile: phone, reducedMotion: 'reduce', colorScheme: 'dark' });
  page.setDefaultTimeout(8000);
  const find = css => page.locator(css);
  const pick = el => phone ? el.tap() : el.click();
  const frames = () => page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  const change = async action => {
    host.stdin.write(action + '\n');
    assert.equal(JSON.parse((await lines.next()).value), action);
    // A bare topic_pin.set receipt has no change cursor entry. Deliver
    // the same notification as the menu after the real command commits.
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('clew:pins', { detail: 'orchard' })));
  };
  const reads = () => page.evaluate(() => window.pins.reads);
  const capture = async name => {
    if (!process.env.CLEW_PICTURES) return;
    await frames();
    await page.screenshot({ path: join(process.env.CLEW_PICTURES, [engine.name(), width, name].join('-') + '.png') });
  };
  try {
    const data = JSON.parse((await lines.next()).value);
    assert.match(data.origin, /^http:\/\/127\.0\.0\.1:\d+$/);
    assert.match(data.instance, /^synthetic-/);
    await page.addInitScript(() => {
      history.replaceState({ ...history.state, clewTopic: 'orchard' }, '');
      const send = window.fetch;
      const probe = window.pins = { reads: 0, returned: 0, fail: sessionStorage.failOpening === 'yes' };
      window.fetch = async function(url, init) {
        if (!String(url).endsWith('/api/view') || JSON.parse(init.body).name !== 'topic_pins')
          return send.call(this, url, init);
        probe.reads++;
        if (probe.hold) {
          probe.hold = false;
          await new Promise(resolve => { probe.release = resolve; });
          return Response.json({ recorded: false, error: { code: 'FORBIDDEN' } }, { status: 403 });
        }
        if (probe.fail) return Response.json({ recorded: false, error: { code: 'FORBIDDEN' } }, { status: 403 });
        const answer = await send.call(this, url, init);
        probe.returned++;
        return answer;
      };
    });
    const row = (scope, key) => find(scope + ' a[data-thread-id="' + data[key] + '"]');
    const mark = (scope, key) => row(scope, key).locator('.thread-pin');
    const label = async (scope, key, value) => {
      await page.waitForFunction(([scope, id, label]) => {
        const link = document.querySelector(scope + ' a[data-thread-id="' + id + '"]');
        return link && (link.querySelector('.thread-pin')?.textContent ?? '') === label;
      }, [scope, data[key], value]);
    };
    const states = async scope => {
      for (const [key, status] of [['one', ''], ['two', ''], ['unread', '1 new'], ['ask', 'Ask']]) {
        await label(scope, key, key === 'two' ? '2 pinned' : 'Pinned');
        const link = row(scope, key);
        const info = await link.evaluate(node => {
          const pin = node.querySelector('.thread-pin'), badge = node.querySelector('strong');
          const box = pin.getBoundingClientRect(), style = getComputedStyle(pin);
          const prior = badge.getBoundingClientRect();
          return {
            status: badge.textContent, glyph: !!pin.querySelector('[data-glyph=pin]'),
            neutral: style.color === getComputedStyle(node.querySelector('small')).color,
            size: style.fontSize, weight: style.fontWeight,
            below: box.top >= node.firstChild.getBoundingClientRect().bottom - 1,
            after: !badge.textContent || box.left > prior.right && Math.abs(box.top - prior.top) <= 4,
            fits: box.right <= node.getBoundingClientRect().right + 1,
          };
        });
        assert.deepEqual(info, { status, glyph: true, neutral: true, size: '13.5px', weight: '400',
          below: true, after: true, fits: true }, scope + ' ' + key + ' ' + JSON.stringify(info));
      }
      await label(scope, 'plain', '');
    };
    await page.goto(data.origin + '/clew/?topic=orchard');
    const home = '#topic-active', rail = '#threads', list = '#day-list';
    await row(home, 'one').waitFor();
    await page.evaluate(() => document.fonts.ready);
    await states(home);
    if (!phone) await states(rail);
    assert.equal(await reads(), 1, 'opening reads the summary once');
    await capture('home');
    await pick(find('[aria-controls=all-threads]:visible').first());
    await row(list, 'one').waitFor();
    await states(list);
    await capture('threads');
    const shelves = phone ? '#past-list' : rail;
    for (const group of ['Done', 'Archived']) {
      const toggle = find(shelves + ' button[data-group="' + group + '"]');
      assert.equal(await toggle.locator('.thread-pin').count(), 0);
      await pick(toggle);
      await mark(shelves, group.toLowerCase()).waitFor();
      await label(shelves, group.toLowerCase(), 'Pinned');
      await pick(toggle);
      assert.equal(await row(shelves, group.toLowerCase()).count(), 0);
    }
    assert.equal(await reads(), 1, 'no summary reads per row, fold or view');

    // Apply a pin receipt to all three lists. Neither the existing link nor
    // its position in the list should change as its badge count changes.
    const order = () => find(list + ' a').evaluateAll(nodes => nodes.map(node => node.dataset.threadId));
    const original = await order();
    const held = await row(list, 'one').elementHandle();
    for (const [action, text] of [['pin', '2 pinned'], ['unpin', 'Pinned']]) {
      const prior = await reads();
      await change(action);
      await label(list, 'one', text);
      await label(home, 'one', text);
      await label(rail, 'one', text);
      assert.equal(await reads(), prior + 1, 'one summary per receipt across all lists');
      assert(await held.evaluate(node => node.isConnected));
      assert.deepEqual(await order(), original);
    }

    // Hold a lower row while the intervening pin disappears. Let the actual
    // pointer events choose the link, suppressing only its navigation.
    const hold = async (key, action, expected) => {
      const source = row(list, 'plain');
      await source.scrollIntoViewIfNeeded();
      const preview = row(list, key).locator('p');
      assert.equal(await preview.count(), key === 'unread' ? 1 : 0);
      const words = await preview.allTextContents();
      const before = await source.boundingBox();
      const prior = await page.evaluate(() => {
        window.pressed = null;
        document.addEventListener('click', event => {
          window.pressed = event.target.closest('a')?.dataset.threadId;
          event.preventDefault();
          event.stopImmediatePropagation();
        }, { capture: true, once: true });
        return window.pins.returned;
      });
      await page.mouse.move(before.x + before.width / 2, before.y + before.height / 2);
      await page.mouse.down();
      await change(action);
      await page.waitForFunction(prior => window.pins.returned > prior, prior);
      await frames();
      assert.equal(await mark(list, key).count(), expected ? 0 : 1, 'response held through the press');
      assert.deepEqual(await source.boundingBox(), before);
      await page.mouse.up();
      await label(list, key, expected);
      assert.equal(await page.evaluate(() => window.pressed), data.plain);
      assert.deepEqual(await order(), original);
      assert.deepEqual(await preview.allTextContents(), words);
    };
    await hold('one', 'clear', '');
    await hold('one', 'restore', 'Pinned');
    await hold('unread', 'hide-news', '');
    await hold('unread', 'show-news', 'Pinned');

    const refresh = fail => page.evaluate(fail => {
      window.pins.fail = fail;
      window.dispatchEvent(new CustomEvent('clew:pins', { detail: 'orchard' }));
    }, fail);
    // An older failed request must never remove marks from a later success.
    await page.evaluate(() => { window.pins.hold = true; });
    await refresh(false);
    await page.waitForFunction(() => !!window.pins.release);
    const completed = await page.evaluate(() => window.pins.returned);
    await refresh(false);
    await page.waitForFunction(n => window.pins.returned > n, completed);
    await page.evaluate(() => window.pins.release());
    await frames();
    assert.equal(await mark(list, 'two').textContent(), '2 pinned');
    await refresh(true);
    await page.waitForFunction(() => !document.querySelector('.thread-pin'));
    assert.deepEqual(await order(), original);
    await refresh(false);
    await states(list);
    await pick(row(list, 'one'));
    await find('#current-thread .thread-pin').waitFor({ state: 'attached' });
    const current = find('#current-thread .thread-pin');
    assert.equal(await current.textContent(), 'Pinned');
    const message = find('.message-card[data-id="' + data.one + '"]');
    const selected = text => page.waitForFunction(value =>
      document.querySelector('#current-thread .thread-pin')?.textContent === value, text);
    // Exercise both routes into readSummary. The message bar announces a
    // receipt to the window and the gallery reloads the summary directly.
    await message.evaluate(node => { node.tabIndex = -1; node.focus(); });
    await pick(message.locator('button[data-action=pin][aria-disabled=false][aria-pressed=false]'));
    await selected('2 pinned');
    await pick(find('#open-pins'));
    const card = find('#pins-gallery .pins-card[data-pin*="' + data.one + '"]');
    await pick(card.getByRole('button', { name: 'Unpin', exact: true }));
    await selected('Pinned');
    await card.waitFor({ state: 'detached' });

    await page.evaluate(() => { sessionStorage.failOpening = 'yes'; });
    await page.goto(data.origin + '/clew/?topic=orchard');
    await row(home, 'one').waitFor();
    await page.waitForFunction(() => window.pins.reads > 0);
    await frames();
    assert.equal(await find('.thread-pin').count(), 0);
    await refresh(false);
    await label(home, 'two', '2 pinned');
    assert.deepEqual(errors, []);
    console.log(engine.name(), width, 'pin count, shelves, order, press, failure and recovery passed');
  } catch (error) {
    console.error(engine.name(), width, errors, await page.evaluate(() => ({
      reads: window.pins?.reads, returned: window.pins?.returned, pressed: window.pressed,
      marks: Array.from(document.querySelectorAll('#day-list .thread-pin'), pin => pin.textContent),
    })));
    await capture('failure');
    throw error;
  } finally {
    await page.close();
    if (host.exitCode === null && !host.stdin.destroyed) host.stdin.end('stop\n');
    const [code] = await exited;
    assert.equal(code, 0);
    assert.deepEqual(await readdir(dir), []);
    await rmdir(dir);
  }
}

for (const engine of [chromium, webkit]) {
  const browser = await engine.launch(engine === chromium ? { executablePath: AIM_CHROME } : {});
  try {
    for (const width of [1280, 390]) await exercise(engine, browser, width);
  } finally { await browser.close(); }
}
