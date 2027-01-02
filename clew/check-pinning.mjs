// Pin menus, layout and Undo against real Core receipts on a disposable board.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const [fixture, scratch, checkout = fileURLToPath(new URL('../', import.meta.url))] = process.argv.slice(2);
const { AIM_CHROME, AIM_PLAYWRIGHT_CORE, CLEW_PICTURES } = process.env;
const { chromium, webkit } = createRequire(import.meta.url)(AIM_PLAYWRIGHT_CORE);
const fixtureScript = fileURLToPath(new URL('./check-pinning.py', import.meta.url));
const topic_id = 'orchard';

async function exercise(browser, width, { origin, instance, message }) {
  assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
  assert.match(instance, /^synthetic-/);
  const phone = width === 390;
  const context = await browser.newContext({ hasTouch: phone, viewport: { width, height: phone ? 844 : 900 } });
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const press = target => phone ? target.tap() : target.click();
  const shot = name => CLEW_PICTURES && page.screenshot({
    path: join(CLEW_PICTURES, browser.browserType().name() + '-' + width + '-' + name + '.png'),
  });
  const rail = page.locator('#pins-rail'), tab = page.locator('#open-pins');
  const card = page.locator('#messages > [data-id="' + message + '"]');
  const gallery = page.locator('#pins-gallery');
  const title = page.locator('#thread-title');
  const menu = page.locator('.clew-menu [data-command=pin]:not([aria-disabled])');
  const pinReceipt = (kind, pinned) => page.waitForResponse(response => {
    if (response.url() !== origin + '/api/command') return false;
    const command = response.request().postDataJSON();
    return command.kind === 'topic_pin.set' && command.args.kind === kind && command.args.pinned === pinned;
  }).then(async response => {
    const command = response.request().postDataJSON(), receipt = await response.json();
    assert.equal(receipt.instance_id, instance);
    assert.equal(receipt.operation_id, command.operation_id);
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt.error));
    assert.equal(receipt.recorded, true);
    assert.equal(receipt.result.changed, true);
    return command.target;
  });
  const count = async expected => {
    await tab.filter({ hasText: new RegExp('^Pinned ' + expected + '$') }).waitFor();
    if (phone) {
      assert(await rail.isHidden());
    } else {
      await rail.waitFor();
      await page.waitForFunction(total => document.querySelectorAll('#pins-list .pin-row').length === total, expected);
    }
  };
  async function choosePin(kind, pinned, target, anchor) {
    await menu.waitFor();
    assert.equal(await menu.textContent(), pinned ? 'Pin' : 'Unpin');
    const receipt = pinReceipt(kind, pinned);
    await press(menu);
    assert.deepEqual(await receipt, { topic_id, ...target });
    await page.locator('.clew-menu').waitFor({ state: 'detached' });
    if (anchor) assert(await anchor.evaluate(el => el === document.activeElement), 'Menu returned focus to its opener');
  }
  async function checkRailDuringSwitch(expected) {
    const next = page.locator('#threads a[data-thread-id]').filter({ hasText: 'Field report 19' }).first();
    const id = await next.getAttribute('data-thread-id');
    assert(id && id !== message);
    const request = Promise.withResolvers(), held = Promise.withResolvers();
    const endpoint = origin + '/api/view';
    const isPinRead = request => request.postDataJSON()?.name === 'topic_pins';
    const delay = async route => {
      if (isPinRead(route.request()) && new URL(page.url()).searchParams.get('message') === id) {
        request.resolve();
        await held.promise;
      }
      await route.continue();
    };
    await page.route(endpoint, delay);
    await next.scrollIntoViewIfNeeded();
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    const before = await page.evaluate(threadId => {
      const frame = () => {
        const heading = document.getElementById('thread-heading');
        const selected = document.getElementById('messages').dataset.threadId === threadId;
        const row = selected ? document.getElementById('current-thread') :
          document.querySelector('#threads a[data-thread-id="' + CSS.escape(threadId) + '"]');
        const nav = document.getElementById('threads');
        const preceding = [];
        if (row?.parentNode === nav) {
          for (let node = nav.firstElementChild; node && node !== row; node = node.nextElementSibling) {
            preceding.push([node.firstChild?.textContent, node.getBoundingClientRect().height]);
          }
        }
        return { heading: heading.getBoundingClientRect().top,
          row: row?.getClientRects().length ? row.getBoundingClientRect().top : null,
          scroll: nav.scrollTop, preceding };
      };
      const positions = [];
      const start = frame();
      let handle;
      function sample() {
        positions.push(frame());
        handle = requestAnimationFrame(sample);
      }
      handle = requestAnimationFrame(sample);
      window.finishPinPositions = () => {
        cancelAnimationFrame(handle);
        return positions;
      };
      return start;
    }, id);
    try {
      await press(next);
      await page.waitForFunction(threadId => document.getElementById('messages').dataset.threadId === threadId, id);
      await Promise.race([request.promise, page.waitForTimeout(8000).then(() => { throw Error('Missing pin refresh on thread switch'); })]);
      const during = await page.locator('#thread-heading').evaluate(node => node.getBoundingClientRect().top);
      assert(Math.abs(before.heading - during) <= 1, 'Threads heading moved from ' + before.heading + ' to ' + during + ' while pins were refreshing');
      await count(expected);
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      const finished = page.waitForResponse(response => response.url() === endpoint && isPinRead(response.request()));
      held.resolve();
      await finished;
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(resolve)));
      const positions = await page.evaluate(() => window.finishPinPositions());
      assert(positions.length >= 2 && positions.filter(position => position.row !== null).length >= 2);
      assert(Number.isFinite(before.row));
      for (const position of positions) {
        assert(Math.abs(before.heading - position.heading) <= 1,
          `Threads heading moved from ${before.heading} to ${position.heading} while pins were refreshing`);
        if (position.row !== null) assert(Math.abs(before.row - position.row) <= 1,
          `Thread row moved while pins were refreshing: ${JSON.stringify({ before, position })}`);
      }
      console.log(browser.browserType().name(), width, expected,
        `cached pins kept the Threads heading at ${before.heading}px and the row at ${before.row}px (${positions.length} frames)`);
    } finally {
      held.resolve();
      await page.unroute(endpoint, delay);
      await page.evaluate(() => window.finishPinPositions?.());
    }
    await page.goBack();
    await page.waitForFunction(root => document.getElementById('messages').dataset.threadId === root, message);
    await count(expected);
  }
  async function checkInterruptedOpening() {
    const endpoint = origin + '/api/view';
    const go = (topic, id) => page.evaluate(({ topic, id }) => {
      const query = new URLSearchParams({ topic });
      if (id) query.set('message', id);
      history.pushState(null, '', '/clew/?' + query);
      window.dispatchEvent(new PopStateEvent('popstate'));
    }, { topic, id });
    const shown = topic => page.locator('#clew[data-topic="' + topic + '"] #reply[data-journal=ready] textarea').waitFor();
    const requested = (name, topic) => page.waitForRequest(req => {
      if (req.url() !== endpoint) return false;
      const view = req.postDataJSON();
      return view.name === name && view.args.topic_id === topic;
    });
    const noPins = async () => {
      assert(await rail.evaluate(node => node.hidden) && await tab.evaluate(node => node.hidden),
        'An unfinished opening left another topic’s Pins visible');
      assert.equal(await rail.locator('.pin-row').count(), 0);
      assert.equal(await tab.textContent(), 'Pinned');
    };

    await go('trail');
    await shown('trail');
    const orchard = Promise.withResolvers(), harbor = Promise.withResolvers(), refusal = Promise.withResolvers();
    let delayOrchard = true;
    const hold = async route => {
      const { name, args } = route.request().postDataJSON();
      if (name === 'topic_opening' && args.topic_id === topic_id && delayOrchard) {
        delayOrchard = false;
        await orchard.promise;
      }
      if (name === 'topic_opening' && args.topic_id === 'harbor') await harbor.promise;
      if (name === 'topic_pins' && args.topic_id === 'harbor') {
        await refusal.promise;
        return route.fulfill({ json: { instance_id: instance, error: { code: 'FORBIDDEN' } } });
      }
      return route.continue();
    };
    await page.route(endpoint, hold);
    try {
      const oldOpening = requested('topic_opening', topic_id);
      await go(topic_id, message);
      await oldOpening;
      await tab.filter({ hasText: /^Pinned 1$/ }).waitFor({ state: 'attached' });
      assert(await tab.evaluate(node => !node.hidden));
      if (!phone) assert.equal(await rail.locator('.pin-row').count(), 1);
      const nextOpening = requested('topic_opening', 'harbor');
      await go('harbor');
      await nextOpening;
      await noPins();
      const nextPins = requested('topic_pins', 'harbor');
      harbor.resolve();
      await shown('harbor');
      await nextPins;
      await noPins();
      const rejected = page.waitForResponse(response => response.url() === endpoint &&
        response.request().postDataJSON().name === 'topic_pins');
      refusal.resolve();
      await rejected;
      orchard.resolve();
      await noPins();
    } finally {
      orchard.resolve();
      harbor.resolve();
      refusal.resolve();
      await page.unroute(endpoint, hold);
    }
    await go(topic_id, message);
    await shown(topic_id);
    await count(1);
    console.log(browser.browserType().name(), width, 'discarded interrupted pins and restored the correct topic cache');
  }
  let release = () => {};
  try {
    const first = Promise.withResolvers();
    const delayed = Promise.withResolvers();
    release = delayed.resolve;
    let answered = false;
    await page.route(origin + '/api/view', async route => {
      if (!answered && route.request().postDataJSON().name === 'topic_pins') {
        answered = true;
        first.resolve();
        await delayed.promise;
      }
      await route.continue();
    });
    await page.goto(origin + '/clew/?' + new URLSearchParams({ topic: topic_id, message }));
    await Promise.race([first.promise, page.waitForTimeout(8000).then(() => { throw Error('Initial pin read missing'); })]);
    assert(await rail.isHidden(), 'No space for the rail before the first confirmed pin count');
    assert(await tab.isHidden(), 'No Pinned tab before the first confirmed pin count');
    const loaded = page.waitForResponse(response => response.url() === origin + '/api/view' &&
      response.request().postDataJSON().name === 'topic_pins');
    release();
    await loaded;
    await shot('no-pins');

    await page.evaluate(() => scrollTo(0, 0));
    await title.waitFor();
    await title.focus();
    await title.press('Shift+F10');
    await menu.waitFor();
    const start = await card.evaluate(el => el.getBoundingClientRect().top);
    await choosePin('dossier', true, { message_id: message }, title);
    await count(1);
    assert(Math.abs(start - await card.evaluate(el => el.getBoundingClientRect().top)) <= 1);
    await shot('one-pin');

    const writer = page.locator('#reply .reply-box');
    await writer.scrollIntoViewIfNeeded();
    await page.waitForFunction(() => {
      const notice = document.querySelector('.fold-note[data-above-reply]');
      const box = document.querySelector('#reply .reply-box');
      return notice?.textContent === 'Pinned' && notice.getBoundingClientRect().bottom <= box.getBoundingClientRect().top;
    });
    await shot('notice');
    await checkInterruptedOpening();

    if (!phone) {
      await press(tab);
      await gallery.waitFor();
      assert.equal(await tab.getAttribute('aria-current'), 'page');
      const first = gallery.locator('.pins-card');
      await first.waitFor();
      await shot('one-pin-tab-open');
      const removal = pinReceipt('dossier', false);
      await press(first.getByRole('button', { name: 'Unpin', exact: true }));
      assert.deepEqual(await removal, { topic_id, message_id: message });
      await gallery.getByText('Nothing pinned here yet.', { exact: true }).waitFor();
      assert(await tab.isVisible());
      assert.equal(await tab.getAttribute('aria-current'), 'page');
      await press(gallery.getByRole('button', { name: 'Feed', exact: true }));
      await gallery.waitFor({ state: 'hidden' });
      await tab.waitFor({ state: 'hidden' });
      await title.focus();
      await title.press('Shift+F10');
      await choosePin('dossier', true, { message_id: message }, title);
      await count(1);
      await checkRailDuringSwitch(1);
    }

    await card.locator('.message-words').scrollIntoViewIfNeeded();
    const words = card.getByText('Rail map', { exact: true });
    if (phone) {
      await words.tap();
      await press(card.locator('.message-actions'));
    } else await words.click({ button: 'right' });
    await choosePin('message', true, { message_id: message });
    await count(2);
    const file = card.getByRole('button', { name: 'File menu for North County Railway Platforms and Connections for Saturday Visitors.pdf' });
    await press(file);
    await menu.waitFor();
    await shot('menu-pin');
    await choosePin('file', true, { message_id: message, attachment_id: 'pin-file' }, file);
    await count(3);
    await press(file);
    await menu.filter({ hasText: /^Unpin$/ }).waitFor();
    await shot('menu-unpin');
    await menu.press('Escape');
    const picture = card.getByRole('button', { name: 'Picture menu for Station approach.png' });
    const image = card.locator('.message-picture img');
    await image.waitFor();
    if (phone) {
      assert.equal(Math.round((await picture.boundingBox()).width), 44);
    } else {
      await page.mouse.move(5, 5);
      assert.equal(await picture.evaluate(el => getComputedStyle(el).opacity), '0');
      await image.hover();
      assert.equal(await picture.evaluate(el => getComputedStyle(el).opacity), '1');
    }
    await shot('attachments');
    await press(picture);
    await choosePin('picture', true, { message_id: message, attachment_id: 'pin-picture' }, picture);
    await count(4);

    await press(page.getByRole('button', { name: 'Knowledge', exact: true }));
    const pageMenu = page.locator('#knowledge').getByRole('button', { name: 'Page menu for Saturday timetable', exact: true });
    const pictureTile = page.locator('#knowledge .knowledge-pin-piece[data-pin-kind=picture]');
    await pictureTile.waitFor();
    if (!phone) await pictureTile.hover();
    await shot('knowledge');
    await press(pageMenu);
    await choosePin('page', true, { item_id: 'n-timetable' }, pageMenu);
    await press(page.locator('#knowledge .open-feed'));
    await count(5);
    await shot('five-pins');
    if (!phone) await checkRailDuringSwitch(5);

    await press(page.locator('#close-thread'));
    await page.locator('#topic-list').waitFor();
    assert.equal(await page.locator('#reply').getAttribute('data-journal'), null);
    await count(5);

    await press(phone ? tab : rail.getByRole('button', { name: 'Open', exact: true }));
    await gallery.waitFor();
    assert.equal(await tab.getAttribute('aria-current'), 'page');

    for (const [kind, value] of [['dossier', 4], ['message', 3], ['file', 2], ['picture', 1], ['page', 0]]) {
      const first = gallery.locator('.pins-card').first();
      const receipt = pinReceipt(kind, false);
      await press(first.getByRole('button', { name: 'Unpin', exact: true }));
      await receipt;
      await page.waitForFunction(total => document.querySelectorAll('.pins-gallery .pins-card').length === total, value);
    }
    assert(await gallery.isVisible());
    await gallery.getByText('Nothing pinned here yet.', { exact: true }).waitFor();
    const undo = page.getByRole('button', { name: 'Undo', exact: true });
    await undo.waitFor();
    await shot('undo');
    const restored = pinReceipt('page', true);
    await press(undo);
    assert.deepEqual(await restored, { topic_id, item_id: 'n-timetable' });
    await gallery.locator('.pins-card').waitFor();
    const last = pinReceipt('page', false);
    await press(gallery.getByRole('button', { name: 'Unpin', exact: true }));
    await last;
    await gallery.getByText('Nothing pinned here yet.', { exact: true }).waitFor();
    await undo.waitFor();
    if (!phone) await page.mouse.move(10, 10);
    await undo.waitFor({ state: 'hidden', timeout: 10000 });
    assert(await gallery.isVisible());
    assert(await rail.evaluate(el => el.hidden));
    assert(await tab.isVisible(), 'The empty Pinned view keeps its active tab while open');
    assert.equal(await tab.textContent(), 'Pinned');
    assert.equal(await tab.getAttribute('aria-current'), 'page');
    await shot('empty-pinned');
    await press(gallery.getByRole('button', { name: 'Feed', exact: true }));
    await gallery.waitFor({ state: 'hidden' });
    await tab.waitFor({ state: 'hidden' });
    await page.waitForFunction(() => {
      const focused = document.activeElement;
      return focused !== document.body && !focused.closest('[hidden], dialog:not([open])') &&
        Boolean(focused.getClientRects().length);
    }, undefined, { timeout: 1500 });
    assert.deepEqual(errors, []);
    console.log(browser.browserType().name(), width, 'five targets, one pin entry, empty gallery and Undo passed');
  } finally {
    release();
    await page.unrouteAll({ behavior: 'wait' });
    await context.close();
  }
}

const host = spawn('/usr/bin/python3', ['-IB', fixtureScript, fixture, checkout, scratch],
  { stdio: ['pipe', 'pipe', 'inherit'] });
const exited = once(host, 'exit');
const lines = createInterface({ input: host.stdout })[Symbol.asyncIterator]();
let fresh = false;
try {
  for (const type of [chromium, webkit]) {
    const browser = await type.launch(type === chromium ? { executablePath: AIM_CHROME } : {});
    try {
      for (const width of [1440, 1200, 390]) {
        if (fresh) host.stdin.write('fresh\n');
        fresh = true;
        const { value, done } = await lines.next();
        assert(!done, 'Fixture exited before providing a disposable board');
        await exercise(browser, width, JSON.parse(value));
      }
    } finally {
      await browser.close();
    }
  }
} finally {
  host.stdin.end();
  assert.equal((await exited)[0], 0);
}
