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
  const dir = await mkdtemp(join(scratch, 'pins-'));
  const host = spawn('/usr/bin/python3', ['-IB', fileURLToPath(new URL('./check-pins.py', import.meta.url)),
    fixture, checkout, dir], { stdio: ['pipe', 'pipe', 'inherit'] });
  const exited = once(host, 'exit');
  const lines = createInterface({ input: host.stdout })[Symbol.asyncIterator]();
  const phone = width === 390, control = process.env.CLEW_CONTROL === '1';
  const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 980 },
    hasTouch: phone, isMobile: phone, colorScheme: 'dark' });
  page.setDefaultTimeout(6500);
  const find = css => page.locator(css), entry = find('#open-pins'), gallery = find('#pins-gallery');
  const rows = find('#pins-list .pin-row'), cards = gallery.locator('.pins-card');
  const press = el => phone ? el.tap() : el.click();
  const focus = el => el.evaluate(node => document.activeElement === node);
  const wait = css => find(css).waitFor({ state: 'attached' });
  const frame = () => page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
  const capture = async name => {
    if (!process.env.CLEW_PICTURES) return;
    await frame();
    await page.screenshot({ path: join(process.env.CLEW_PICTURES, [engine.name(), width, name].join('-') + '.png') });
  };
  const errors = [], assets = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', req => { if (/\/pinned-pieces\.(mjs|css)(\?|$)/.test(req.url())) assets.push(req.url()); });
  try {
    const { origin, instance, edited, thread, private: whisper, pins } = JSON.parse((await lines.next()).value);
    assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
    assert.match(instance, /^synthetic-/);
    const address = origin + '/clew/?topic=orchard';
    await page.addInitScript(() => {
      const send = window.fetch;
      const test = window.testPins = { reads: [], previews: [] };
      window.fetch = async function(url, init) {
        if (String(url).endsWith('/api/view')) {
          const { name, args } = JSON.parse(init.body);
          if (name === 'topic_pins') {
            test.reads.push(document.querySelector('#clew')?.dataset.topic);
            if (window.failPins) return Response.json({ recorded: false, error: { code: 'FORBIDDEN' } }, { status: 403 });
          }
          if (name === 'topic_messages' && args.direction === 'before' && args.limit === 24 && window.holdAdd) {
            window.holdAdd = false;
            const response = await send.call(this, url, init);
            await new Promise(resolve => { window.releaseAdd = resolve; });
            return response;
          }
          if (name === 'topic_messages' && args.window_snapshot && args.message_ids)
            test.previews.push(...args.message_ids);
        }
        return send.call(this, url, init);
      };
    });
    const counts = count => entry.filter({ hasText: 'Pinned ' + count }).waitFor({ state: 'attached' });
    const hidden = () => gallery.waitFor({ state: 'hidden' });
    const open = async () => {
      await press(entry);
      await gallery.locator('.topic-tabs [aria-current=page]#open-pins').waitFor();
      await cards.first().waitFor();
    };
    const topic = async id => {
      if (phone) await press(find('.clew-phone-nav:visible [aria-controls=topic-panel]'));
      await press(find('#outline a[data-topic-id="' + id + '"]'));
      await wait('#clew[data-topic="' + id + '"]');
    };
    const readOnly = async () => {
      if (phone) await press(find('.clew-phone-nav:visible [aria-controls=all-threads]'));
      const next = find((phone ? '#day-list' : '#threads') + ' a[data-thread-id="' + whisper + '"]');
      await press(next);
      await page.waitForURL(url => url.searchParams.get('message') === whisper);
      await wait('#reply[data-journal=read-only]');
      await hidden();
    };
    const home = async () => {
      await press(find('#close-thread'));
      await find('#topic-list:visible').waitFor();
      assert.equal(await find('#messages .message-card, #reply textarea').count(), 0);
      assert.equal(await find('#reply').getAttribute('data-journal'), null);
    };
    const active = () => gallery.locator('.topic-tabs .open-feed');
    let release, sheet;
    if (!phone && !control) {
      const held = new Promise(resolve => { release = resolve; });
      await page.route('**/pinned-pieces.css*', async route => { await held; await route.continue(); });
      sheet = page.waitForRequest('**/pinned-pieces.css*');
    }
    await page.addInitScript(() => {
      const append = HTMLHeadElement.prototype.append;
      HTMLHeadElement.prototype.append = function(...nodes) {
        if (!window.pinWarmup && nodes[0]?.rel === 'modulepreload') {
          window.pinWarmup = { ready: !!document.querySelector('#reply[data-journal=ready]'),
            painted: !!document.querySelector('#messages .message-card')?.getClientRects().length,
            prior: performance.getEntriesByType('resource').some(row => row.name.includes('/pinned-pieces.')) };
        }
        return append.apply(this, nodes);
      };
    });
    await page.goto(address + '&message=' + thread);
    await wait('#reply[data-journal=ready]');
    await counts(5);
    await frame();
    if (control) {
      assert.deepEqual(await page.evaluate(() => window.testPins.reads), ['orchard']);
      await press(entry);
      await find('dialog.pins-gallery[open]').waitFor();
      assert(await find('dialog.pins-gallery').evaluate(el => el.matches(':modal')));
      await cards.first().waitFor();
      // Live reads the rail once and the modal once. Isolate the later visits.
      assert.deepEqual(await page.evaluate(() => window.testPins.reads.splice(0)), ['orchard', 'orchard']);
      await page.keyboard.press('Escape');
      await hidden();
      await readOnly();
      await frame();
      assert.equal(await entry.textContent(), 'Pinned');
      await home();
      await frame();
      assert.equal(await entry.textContent(), 'Pinned');
      assert.deepEqual(await page.evaluate(() => window.testPins.reads), []);
      assert.deepEqual(errors, []);
      console.log(JSON.stringify({ engine: engine.name(), width, modal: true, missingReadOnly: true, missingHome: true }));
      return;
    }
    await page.waitForFunction(() => window.pinWarmup);
    assert.deepEqual(await page.evaluate(() => window.pinWarmup), { ready: true, painted: true, prior: false });
    assert.deepEqual(await page.evaluate(() => window.testPins), { reads: ['orchard'], previews: [] });
    assert.equal(await rows.count(), 5);
    const times = pins.map(pin => pin.kind === 'message' ? new Date(pin.edited_ms ?? pin.sent_ms).toISOString() : null);
    assert.notEqual(pins[0].edited_ms, pins[0].pinned_ms);
    const stamps = list => list.evaluateAll(nodes => nodes.map(node => node.querySelector('time')?.dateTime ?? null));
    assert.deepEqual(await stamps(rows), times);
    assert.deepEqual(await rows.locator('span').allTextContents(), pins.map(pin => pin.title));
    assert.equal(await rows.locator(':not(span, time)').count(), 0);
    await page.evaluate(async () => { await document.fonts.ready; scrollTo(0, 0); });
    if (!phone) {
      assert(await rows.evaluateAll(nodes => nodes.every(row =>
        row.scrollWidth === row.clientWidth && row.firstChild.scrollHeight <= row.firstChild.clientHeight + 1)));
      const color = () => rows.first().locator('span').evaluate(node => getComputedStyle(node).color);
      assert.equal(await color(), 'rgb(163, 174, 172)');
      await capture('five');
      await rows.first().focus();
      assert.equal(await color(), 'rgb(243, 244, 241)');
      await rows.nth(1).focus();
      await rows.first().hover();
      assert.equal(await color(), 'rgb(243, 244, 241)');

      // A second choice during the first import wins, and a later selection
      // replaces the same history entry rather than creating a new one.
      await press(rows.first());
      await sheet;
      await press(rows.nth(1));
      release();
      await cards.nth(1).locator('.pins-piece-name:focus').waitFor();
      assert.equal(await page.evaluate(() => history.state.clewPins.key), await rows.nth(1).getAttribute('data-pin'));
      await press(rows.first());
      await cards.first().locator('.pins-piece-name:focus').waitFor();
      const name = cards.first().locator('.pins-piece-name');
      const table = cards.first().locator('table');
      await table.waitFor();
      for (let n = 0; n < 2; n++) {
        await press(name);
        assert.equal(await name.getAttribute('aria-expanded'), 'false');
        assert.equal(await table.count(), 0);
        await press(rows.first());
        assert.equal(await name.getAttribute('aria-expanded'), 'true', 'Selecting a collapsed pin reopens its body');
        await table.waitFor();
        const body = await table.elementHandle();
        await press(rows.first());
        assert(await focus(name));
        assert(await body.evaluate(node => node.isConnected), 'Selecting an open pin keeps its existing body');
      }
      await page.goBack();
      await hidden();
      await page.goForward();
      await cards.first().locator('.pins-piece-name:focus').waitFor();
      await cards.first().locator('table').waitFor();
      await press(cards.first().getByText('Keep beside the chat'));
      await find('.pins-beside table').waitFor();
      await press(find('.pins-beside button').first());
      await find('.pins-beside').waitFor({ state: 'hidden' });
    }
    await open();
    await cards.first().locator('table').waitFor();
    assert.deepEqual(await stamps(cards), times);
    assert.equal(await cards.first().getAttribute('data-pin'), JSON.stringify(['message', edited, null]));
    assert(await cards.evaluateAll(nodes => nodes.every(node => {
      const title = node.querySelector('.pins-piece-name');
      return title.scrollWidth <= title.clientWidth + 1;
    })));
    assert.equal(await find('dialog[open]').count(), 0);
    assert.equal(await gallery.getByText(/pinned pieces?$/i).count(), 0);
    assert(await focus(active()));
    assert.equal(await gallery.evaluate(el => el.scrollWidth), await gallery.evaluate(el => el.clientWidth));
    const caption = cards.first().locator('.pin-words .message-edited');
    assert.match(await caption.textContent(), /^Edited, first sent .*\d+:\d{2} [AP]M$/);
    assert.equal(await cards.first().locator('.pin-words > time').count(), 0);
    await capture('pinned');

    // A delayed first picker must never fill or take focus in a new one.
    const add = gallery.getByRole('button', { name: 'Add', exact: true });
    const choices = gallery.locator('.pins-picker button');
    await page.evaluate(() => { window.holdAdd = true; });
    await press(add);
    await page.waitForFunction(() => window.releaseAdd != null);
    await press(add);
    await press(add);
    await gallery.locator('.pins-picker button:focus').waitFor();
    const before = await choices.allTextContents();
    await add.focus();
    await page.evaluate(() => window.releaseAdd());
    await frame();
    assert.deepEqual(await choices.allTextContents(), before);
    assert(await focus(add));
    await press(add);
    const search = phone ? gallery.locator('[aria-haspopup=dialog]') : find('#clew-search');
    await press(search);
    await find('dialog[aria-label=Search][open]').waitFor();
    await page.keyboard.press('Escape');
    await find('dialog[aria-label=Search]').waitFor({ state: 'hidden' });
    await press(active());
    await hidden();
    await entry.focus();
    await page.evaluate(() => scrollTo(0, 80));
    await frame();
    const offset = await page.evaluate(() => scrollY);
    assert(offset > 0);
    await page.keyboard.press('Enter');
    await active().waitFor();
    await page.keyboard.press('Escape');
    await hidden();
    await frame();
    assert(await focus(entry));
    assert.equal(await page.evaluate(() => scrollY), offset);
    await page.goForward();
    await active().waitFor();
    await page.goBack();
    await hidden();
    assert(await focus(entry));
    for (const [tab, target] of [['.open-team', '#team-list'], ['[data-knowledge]', '#knowledge']]) {
      await open();
      await press(gallery.locator(tab));
      await find(target + ' .topic-tabs').waitFor();
      await hidden();
      await press(entry);
      await active().waitFor();
      await press(active());
      await hidden();
    }
    await open();
    await readOnly();
    await counts(5);
    await open();
    await press(active());
    await hidden();
    await home();
    await counts(5);
    // Another client unpins four pieces after the rail was drawn.
    host.stdin.write('reduce\n');
    assert.equal(JSON.parse((await lines.next()).value).length, 1);
    await open();
    await counts(1);
    assert.equal(await cards.count(), 1);
    await topic('trail');
    await counts(1);
    await hidden();
    assert.equal(await rows.count(), 1);
    if (!phone) await capture('one');

    // Keep this document and its layout cache across both return visits.
    await topic('orchard');
    await counts(1);
    assert.equal(await rows.count(), 1);
    assert.equal(await rows.first().locator('span').textContent(), pins[0].title);
    const height = () => find('#pins-list').evaluate(el => el.getBoundingClientRect().height);
    if (!phone) assert.equal(await height(), await rows.first().evaluate(el => el.getBoundingClientRect().height));
    await open();
    assert.equal(await cards.count(), 1);
    await topic('trail');
    await counts(1);
    await page.evaluate(() => { window.failPins = true; window.testPins.reads = []; });
    await topic('orchard');
    await page.waitForFunction(() => window.testPins.reads.includes('orchard'));
    await frame();
    assert.equal(await height(), 0);
    assert.equal(await entry.textContent(), 'Pinned');
    if (width === 1280 || phone) {
      // Check both sides of the 90 px padding and of the viewport edge.
      // At 980 px the fractional case puts the card at y=891.5.
      const edge = Array.from({ length: 11 }, (_, i) => i - 5);
      const offsets = [...edge.map(y => y - 90), 1.5 - 90, ...edge, 299 - 90, 301];
      host.stdin.write('edge ' + offsets.length + '\n');
      const ids = JSON.parse((await lines.next()).value);
      assert.equal(ids.length, offsets.length);
      await page.evaluate(() => { window.failPins = false; window.testPins.previews = []; });
      await topic('harbor');
      await counts(ids.length);
      // Position real cards before the first observation. Loading one body
      // must not push its neighbours out of the test range.
      await page.addStyleTag({ content: [
        '#pins-gallery > :not(.pins-grid) { position: absolute; }',
        '#pins-gallery .pins-grid { margin: 0; }',
        ...offsets.map((y, i) => '#pins-gallery .pins-card:nth-child(' + (i + 1) + ') ' +
          '{ grid-area: 1 / 1; margin-top: ' + (page.viewportSize().height + y) + 'px; }'),
      ].join('\n') });
      assert.deepEqual(await page.evaluate(() => window.testPins.previews), []);
      await open();
      await cards.first().locator('.pin-words').waitFor({ state: 'attached' });
      await frame();
      const bottom = await gallery.evaluate(el => el.getBoundingClientRect().bottom);
      const tops = await cards.evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().top));
      assert.deepEqual(tops, offsets.map(y => bottom + y));
      assert.equal(await gallery.evaluate(el => el.scrollTop), 0);
      const opened = await cards.evaluateAll(nodes => nodes.filter(node =>
        node.querySelector('.pins-piece-name').getAttribute('aria-expanded') === 'true'
      ).map(node => node.getBoundingClientRect().top));
      console.log(JSON.stringify({ engine: engine.name(), width, bottom, tops, opened }));
      assert.deepEqual(opened, tops.slice(0, -1));
      await gallery.locator('.pin-words').nth(ids.length - 2).waitFor({ state: 'attached' });
      assert.deepEqual(await page.evaluate(() => window.testPins.previews.sort()), ids.slice(0, -1).sort());
      assert.equal(await cards.last().locator('.pins-piece-name').getAttribute('aria-expanded'), 'false');
    }
    assert.deepEqual(errors, []);
    console.log(JSON.stringify({ engine: engine.name(), version: browser.version(), width, tap: phone,
      rail: !phone, edited: true, revisit: true, tabs: true, search: true, history: true, offset, home: true, readOnly: true, gap: 0 }));
  } catch (error) {
    console.error({ errors, assets, url: page.url(), test: await page.evaluate(() => window.testPins),
      status: await find('#reader-status').textContent(), focus: await page.evaluate(() => document.activeElement.outerHTML.slice(0, 160)) });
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
    for (const width of [1280,390,1728]) await exercise(engine, browser, width);
  } finally { await browser.close(); }
}
