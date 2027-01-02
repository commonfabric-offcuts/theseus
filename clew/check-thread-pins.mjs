// Functional checks on a disposable loopback board. No timings or speed verdict.
import assert from 'node:assert/strict';
import { watchPage } from './check-page-errors.mjs';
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
  const visits = watchPage(page), viewErrors = [];
  page.on('response', res => {
    if (res.status() >= 400 && res.url().endsWith('/api/view'))
      viewErrors.push({ name: res.request().postDataJSON().name, status: res.status() });
  });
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
      const probe = window.pins = { reads: 0, returned: 0, failed: 0, fail: sessionStorage.failOpening === 'yes' ? 500 : 0 };
      window.addEventListener('clew:pins', event => {
        if (event.pinChange) probe.notified = true;
      });
      window.fetch = async function(url, init) {
        if (probe.holdPin && String(url).endsWith('/api/command') && JSON.parse(init.body).kind === 'topic_pin.set') {
          probe.holdPin = false;
          const receipt = await send.call(this, url, init);
          await new Promise(resolve => { probe.releasePin = resolve; });
          return receipt;
        }
        if (!String(url).endsWith('/api/view') || JSON.parse(init.body).name !== 'topic_pins')
          return send.call(this, url, init);
        probe.reads++;
        if (probe.hold) {
          // A tap can dispatch both events before a response stream drains.
          // Have the refusal body ready to deliver at pointerdown.
          const body = { recorded: false, error: { code: 'FORBIDDEN' } };
          const refusal = Response.json(body, { status: 403 });
          if (probe.hold === 'touch') refusal.json = async () => body;
          probe.hold = false;
          await new Promise(resolve => { probe.release = resolve; });
          return refusal;
        }
        if (probe.fail) {
          probe.failed++;
          const code = probe.fail === 403 ? 'FORBIDDEN' : 'UNAVAILABLE';
          return Response.json({ recorded: false, error: { code } }, { status: probe.fail });
        }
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
    let askHands;
    const states = async (scope, grouped = true) => {
      const hands = grouped ? askHands : null;
      const ask = hands === 'yours' ? 'Asks you' : 'Ask';
      for (const [key, status] of [['one', ''], ['two', ''], ['unread', '1 new'], ['ask', ask]]) {
        await label(scope, key, key === 'two' ? '2 pinned' : 'Pinned');
        const link = row(scope, key);
        const info = await link.evaluate(node => {
          const pin = node.querySelector('.thread-pin'), badge = node.querySelector('strong');
          const box = pin.getBoundingClientRect(), style = getComputedStyle(pin);
          const hands = node.hasAttribute('data-hands'), title = node.firstChild.getBoundingClientRect();
          const calendar = !hands && node.closest('#all-threads');
          const prior = badge.getBoundingClientRect(), preview = node.querySelector('p')?.getBoundingClientRect();
          return {
            grouped: hands, status: badge.textContent, glyph: !!pin.querySelector('[data-glyph=pin]'),
            neutral: style.color === getComputedStyle(node.querySelector('small')).color,
            size: style.fontSize, weight: style.fontWeight,
            below: box.top >= title.bottom - 1 && (!preview || preview.top >= box.bottom - 1),
            aligned: !calendar && !!badge.textContent || Math.abs(box.left + 4 - title.left) <= 1,
            after: !badge.textContent || (calendar ? prior.left >= title.right && prior.top < title.bottom :
              box.left > prior.right && Math.abs(box.top - prior.top) <= 4),
            fits: box.right <= node.getBoundingClientRect().right + 1,
          };
        });
        assert.deepEqual(info, { grouped, status, glyph: true, neutral: true, size: '13.5px', weight: '400',
          below: true, aligned: true, after: true, fits: true }, scope + ' ' + key + ' ' + JSON.stringify(info));
      }
      await label(scope, 'plain', '');
      await label(scope, 'plainAsk', '');
      for (const key of ['ask', 'plainAsk']) assert.equal(await row(scope, key).getAttribute('data-hands'), hands);
      assert.equal(await row(scope, 'plainAsk').locator('strong').textContent(), ask);
      if (scope === list) {
        // An unpinned grouped status can stretch across the grid column.
        // Compare the rendered words, independently of the enclosing box.
        const right = async key => row(scope, key).locator('strong').evaluate(node => {
          const range = document.createRange();
          range.selectNodeContents(node);
          return range.getBoundingClientRect().right;
        });
        const pinned = await right('ask'), plain = await right('plainAsk');
        console.log(engine.name(), width, hands ?? 'calendar', ask, 'text edges', pinned, plain);
        assert(Math.abs(pinned - plain) <= 1);
      }
    };
    const home = '#topic-active', rail = '#threads', list = '#day-list';
    // Older openings have no hand information. In their calendar view
    // the badge sits beside the title and the pin starts underneath it.
    await page.route('**/api/view', async route => {
      if (route.request().postDataJSON().name !== 'topic_opening') return route.continue();
      const response = await route.fetch();
      if (!response.ok()) return route.fulfill({ response });
      const json = await response.json();
      for (const dossier of json.feed.dossiers) delete dossier.hands;
      await route.fulfill({ response, json });
    });
    await visits.goto(data.origin + '/clew/?topic=orchard');
    await row(home, 'one').waitFor();
    await page.evaluate(() => document.fonts.ready);
    await states(home, false);
    if (!phone) await states(rail, false);
    await pick(find('[aria-controls=all-threads]:visible').first());
    await states(list, false);
    await capture('calendar');
    await page.unroute('**/api/view');
    // The overview pushes a history entry. Start the grouped visit at home.
    await visits.goBack();
    await find('#all-threads').waitFor({ state: 'hidden' });

    // Check both Asks against Core's grouping, independently of the DOM.
    const [opening] = await Promise.all([
      page.waitForResponse(r => r.url().endsWith('/api/view') && r.request().postDataJSON().name === 'topic_opening'),
      visits.goto(data.origin + '/clew/?topic=orchard'),
    ]);
    const { feed } = await opening.json();
    const question = key => feed.dossiers.find(d => d.root_id === data[key]);
    askHands = question('ask').hands;
    assert(['none', 'yours'].includes(askHands));
    for (const key of ['ask', 'plainAsk']) {
      assert.equal(question(key).hands, askHands);
      assert.equal(question(key).reason, askHands === 'yours' ? 'ask' : null);
    }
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

    // Suppress navigation on the actual click. A cancelled press may
    // produce no click, so never leave its listener for the next row.
    const checkClick = async (target, gesture, act) => {
      await target.evaluate(node => {
        const probe = window.pins;
        probe.click = null;
        probe.listener = new AbortController();
        document.addEventListener('click', event => {
          const link = event.target.closest('a');
          probe.click = { id: link?.dataset.threadId, title: link?.firstChild?.textContent,
            target: event.target.tagName, link: !!link, sameLink: link === node };
          event.preventDefault();
          event.stopImmediatePropagation();
        }, { capture: true, once: true, signal: probe.listener.signal });
      });
      let click;
      try {
        await act();
      } finally {
        click = await page.evaluate(() => {
          window.pins.listener.abort();
          return window.pins.click;
        });
        console.log(engine.name(), width, gesture, 'click', click);
      }
      // After synthetic cancellation the physical mouseup can hit a common
      // ancestor. It may never click a different link.
      if (gesture !== 'cancel' || click?.link) {
        assert(click?.sameLink, gesture + ' received the wrong click');
        assert.equal(click.id, data.plain, gesture + ' clicked the wrong thread ID');
      }
    };

    // Hold a lower row while the intervening pin disappears.
    const hold = async (key, action, expected) => {
      const source = row(list, 'plain');
      await source.scrollIntoViewIfNeeded();
      const preview = row(list, key).locator('p');
      assert.equal(await preview.count(), key === 'unread' ? 1 : 0);
      const words = await preview.allTextContents();
      const before = await source.boundingBox();
      const prior = await page.evaluate(() => window.pins.returned);
      await checkClick(source, action, async () => {
        await page.mouse.move(before.x + before.width / 2, before.y + before.height / 2);
        await page.mouse.down();
        await change(action);
        await page.waitForFunction(prior => window.pins.returned > prior, prior);
        await frames();
        assert.equal(await mark(list, key).count(), expected ? 0 : 1, 'response held through the press');
        assert.deepEqual(await source.boundingBox(), before);
        await page.mouse.up();
      });
      await label(list, key, expected);
      assert.deepEqual(await order(), original);
      assert.deepEqual(await preview.allTextContents(), words);
    };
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
    const railPins = find('#pins-list .pin-row');
    const pinned = await railPins.count();
    const failed = () => page.evaluate(() => window.pins.failed);
    const failureAfter = async count => {
      await page.waitForFunction(n => window.pins.failed > n, count);
      await frames();
    };
    const priorRow = await row(list, 'plain').boundingBox();
    const priorFailure = await failed();
    await refresh(500);
    await failureAfter(priorFailure);
    await states(list);
    assert.deepEqual(await row(list, 'plain').boundingBox(), priorRow);
    assert.equal(await railPins.count(), pinned);
    // Removing the marks above Gate repairs, or collapsing the Pinned
    // rail, must not change the link under a press, even on a refusal.
    const refusal = async (scope, gesture) => {
      const touch = gesture === 'touch';
      if (!touch) await page.mouse.move(1, 1);
      const link = row(scope, 'plain');
      await link.scrollIntoViewIfNeeded();
      const target = await link.elementHandle();
      const before = await target.boundingBox();
      // A phone may scroll-anchor the link. Measure preceding rows independently.
      const span = async () => (await target.boundingBox()).y - (await row(scope, 'ask').boundingBox()).y;
      const markedSpan = await span();
      const prior = await failed();
      await target.evaluate((node, scope) => {
        const probe = window.pins;
        const rows = document.querySelectorAll(
          '#pins-rail, #pins-list, #current-thread, a[data-thread-id], a[data-thread-id] > :first-child');
        const saved = Array.from(rows, row => [row, row.style.cssText]);
        probe.stylesRestored = () => saved.every(([row, style]) => row.style.cssText === style);
        probe.reserved = () => saved.filter(([row]) => row.matches('a[data-thread-id]') && row.style.height).length;
        probe.hovered = () => document.querySelectorAll(scope + ' a[data-held]').length;
        probe.sample = () => {
          const { x, y, width, height } = node.getBoundingClientRect();
          return { box: { x, y, width, height }, reserved: probe.reserved(), hover: probe.hovered(),
            fixed: !!node.style.minHeight && node.style.minHeight === node.style.maxHeight,
            marks: document.querySelectorAll('.thread-pin').length,
            rail: document.querySelectorAll('#pins-list .pin-row').length,
            button: document.querySelector('#open-pins').textContent };
        };
      }, scope);
      const checkHeld = sample => {
        console.log(engine.name(), width, scope, gesture, 'held', sample, 'span', markedSpan);
        assert(sample.reserved > 0, scope + ' did not reserve pin space');
        assert.equal(sample.fixed, !touch, scope + ' target height during the press');
        assert.equal(sample.hover > 0, !touch, scope + ' hover during the press');
        assert.deepEqual(sample.box, before, scope + ' moved on refusal');
        assert.equal(sample.marks, 0);
        assert.equal(sample.rail, 0);
        assert.equal(sample.button, 'Pinned');
      };
      await checkClick(target, gesture, async () => {
        if (touch) {
          // Queue a refusal, then let the real tap release it on contact.
          await page.evaluate(() => { window.pins.hold = 'touch'; delete window.pins.release; });
          await refresh(false);
          await page.waitForFunction(() => !!window.pins.release);
          await target.evaluate(node => {
            const probe = window.pins;
            const options = { once: true, signal: probe.listener.signal };
            node.addEventListener('pointerdown', event => {
              probe.contact = event.isTrusted && event.pointerType === 'touch';
              probe.release();
            }, options);
            node.addEventListener('pointerup', event => {
              if (probe.contact && event.isTrusted && event.pointerType === 'touch') probe.lift = probe.sample();
            }, options);
          });
          await target.tap();
          const lift = await page.evaluate(() => window.pins.lift);
          assert(lift, 'expected a trusted touch press and lift');
          checkHeld(lift);
        } else {
          await page.mouse.move(before.x + before.width / 2, before.y + before.height / 2);
          await page.mouse.down();
          // Repaint under the pointer so cancellation also exercises the
          // grouped list's hover hold, independently of pin reservations.
          await page.evaluate(() => document.dispatchEvent(new Event('clew-windows')));
          await refresh(403);
          await failureAfter(prior);
          await page.waitForFunction(() => !document.querySelector('.thread-pin'));
          checkHeld(await page.evaluate(() => window.pins.sample()));
          if (gesture === 'cancel') {
            await target.evaluate(node => node.dispatchEvent(new PointerEvent('pointercancel',
              { bubbles: true, isPrimary: true, pointerType: 'mouse' })));
            // Cancellation must release the pin reservation even before mouseup.
            await page.waitForFunction(() => !window.pins.reserved());
            assert(await page.evaluate(() => window.pins.hovered() > 0));
          }
          await page.mouse.up();
        }
      });
      assert.equal(await find('.thread-pin').count(), 0);
      assert.equal(await railPins.count(), 0);
      assert.equal(await find('#open-pins').textContent(), 'Pinned');
      // Hover independently holds the grouped list until the pointer leaves.
      if (!touch) await page.mouse.move(1, 1);
      await page.waitForFunction(() => window.pins.stylesRestored() && !window.pins.reserved() && !window.pins.hovered());
      const closedSpan = await span();
      console.log(engine.name(), width, scope, gesture, 'restored', markedSpan, closedSpan);
      assert(closedSpan < markedSpan, scope + ' kept the blank space after exit');
      assert.equal(await find('#pins-list').evaluate(node => node.style.height), '');
      assert.deepEqual(await order(), original);
      await refresh(false);
      await states(list);
    };
    await page.evaluate(() => { window.pins.fail = 0; });
    if (phone) await refusal(list, 'touch');
    await hold('one', 'clear', '');
    await hold('one', 'restore', 'Pinned');
    await hold('unread', 'hide-news', '');
    await hold('unread', 'show-news', 'Pinned');
    for (const scope of phone ? [list] : [list, rail]) {
      await refusal(scope, 'release');
      await refusal(scope, 'cancel');
    }
    await pick(row(list, 'one'));
    await find('#current-thread .thread-pin').waitFor({ state: 'attached' });
    const current = find('#current-thread .thread-pin');
    assert.equal(await current.textContent(), 'Pinned');
    const message = find('.message-card[data-id="' + data.one + '"]');
    const selected = text => page.waitForFunction(value =>
      document.querySelector('#current-thread .thread-pin')?.textContent === value, text);
    // Both controls must update the same summary, even while every
    // subsequent topic_pins read fails. Load the action bar first.
    await message.evaluate(node => { node.tabIndex = -1; node.focus(); });
    const pinButton = message.locator('button[data-action=pin][aria-disabled=false][aria-pressed=false]');
    await pinButton.waitFor();
    await page.evaluate(hold => { window.pins.fail = 500; window.pins.holdPin = hold; }, !phone);
    const beforePin = await failed();
    await pick(pinButton);
    if (!phone) {
      // A local write can also finish while another row is being pressed.
      await page.waitForFunction(() => !!window.pins.releasePin);
      const lower = row(rail, 'plain');
      await lower.scrollIntoViewIfNeeded();
      const box = await lower.boundingBox();
      await checkClick(lower, 'late receipt', async () => {
        await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
        await page.mouse.down();
        await page.evaluate(() => window.pins.releasePin());
        await failureAfter(beforePin);
        assert.deepEqual(await lower.boundingBox(), box);
        assert.equal(await railPins.count(), pinned);
        assert.equal(await current.textContent(), 'Pinned');
        await page.mouse.up();
      });
    }
    await selected('2 pinned');
    await failureAfter(beforePin);
    assert.equal(await railPins.count(), pinned + 1);
    assert.equal(await current.textContent(), '2 pinned');
    await pick(find('#open-pins'));
    const card = find('#pins-gallery .pins-card[data-pin*="' + data.one + '"]');
    await card.waitFor();
    const beforeUnpin = await failed();
    await pick(card.getByRole('button', { name: 'Unpin', exact: true }));
    await selected('Pinned');
    await failureAfter(beforeUnpin);
    assert.equal(await railPins.count(), pinned);
    assert.equal(await current.textContent(), 'Pinned');
    await card.waitFor({ state: 'detached' });

    // Remove the last pin, then restore it from a reply in the picker.
    // The receipt must mark the root even without a follow-up summary.
    const gallery = find('#pins-gallery');
    const reply = gallery.locator('.pins-card[data-pin*="' + data.reply + '"]');
    const beforeLast = await failed();
    await pick(reply.getByRole('button', { name: 'Unpin', exact: true }));
    await failureAfter(beforeLast);
    assert.equal(await current.count(), 0);
    assert.equal(await railPins.count(), pinned - 1);
    await pick(gallery.getByRole('button', { name: 'Add', exact: true }));
    const beforeReply = await failed();
    await pick(gallery.locator('.pins-picker').getByRole('button', { name: 'Use the east line.', exact: true }));
    await failureAfter(beforeReply);
    await selected('Pinned');
    assert.equal(await railPins.count(), pinned);
    await reply.waitFor();

    // A write can commit before its reply reaches the menu. Neither a
    // subsequent Unpin nor a refusal may be reversed by the late receipt.
    for (const refused of [false, true]) {
      await visits.goto(data.origin + '/clew/?topic=orchard');
      await label(home, 'one', 'Pinned');
      await pick(row(home, 'one'));
      await selected('Pinned');
      await message.evaluate(node => { node.tabIndex = -1; node.focus(); });
      await pinButton.waitFor();
      await page.evaluate(() => { window.pins.holdPin = true; });
      await pick(pinButton);
      await page.waitForFunction(() => !!window.pins.releasePin);
      if (refused) {
        await refresh(403);
        await page.waitForFunction(() => !document.querySelector('.thread-pin'));
        await page.evaluate(() => { window.pins.fail = 500; });
      } else {
        await refresh(false);
        await selected('2 pinned');
        await pick(find('#open-pins'));
        await card.waitFor();
        await page.evaluate(() => { window.pins.fail = 500; });
        const before = await failed();
        await pick(card.getByRole('button', { name: 'Unpin', exact: true }));
        await failureAfter(before);
        await selected('Pinned');
      }
      await page.evaluate(() => window.pins.releasePin());
      await page.waitForFunction(() => window.pins.notified);
      await frames();
      assert.equal(await railPins.count(), refused ? 0 : pinned, 'stale Pin after ' + (refused ? '403' : 'Unpin'));
      if (refused) assert.equal(await find('.thread-pin').count(), 0);
      else assert.equal(await current.textContent(), 'Pinned');
    }

    await page.evaluate(() => { sessionStorage.failOpening = 'yes'; });
    await visits.goto(data.origin + '/clew/?topic=orchard');
    await row(home, 'one').waitFor();
    await failureAfter(0);
    assert.equal(await railPins.count(), 0);
    assert.equal(await find('.thread-pin').count(), 0);
    await refresh(false);
    await label(home, 'two', '2 pinned');

    assert.deepEqual(viewErrors, [], 'unexpected /api/view responses');
    assert.deepEqual(visits.failures(), []);
    console.log(engine.name(), width, 'pin count, shelves, order, press, transient failure, refusal, confirmed changes, late receipts and recovery passed');
  } catch (error) {
    console.error(engine.name(), width, visits.failures(), await page.evaluate(() => ({
      reads: window.pins?.reads, returned: window.pins?.returned, click: window.pins?.click,
      marks: Array.from(document.querySelectorAll('#day-list .thread-pin'), pin => pin.textContent),
    })));
    await capture('failure');
    throw error;
  } finally {
    // Keep confirmed unload cancellations distinct from HTTP and page failures.
    const { ignored, requests } = visits.trace();
    const failed = requests.filter(r => r.endpoint === '/api/view' && r.failed);
    if (ignored.length || failed.length)
      console.log(engine.name(), width, 'navigation diagnostics', JSON.stringify({ ignored, failed }));
    if (viewErrors.length) console.error(engine.name(), width, '/api/view errors', viewErrors);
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
