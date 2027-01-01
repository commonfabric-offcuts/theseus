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
    }

    await card.locator('.message-words').scrollIntoViewIfNeeded();
    const words = card.getByText('Saturday train', { exact: true });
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
