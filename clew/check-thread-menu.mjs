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

// Compare the two real menu projections on disposable boards. The control
// must be a checkout from before the grouping change.
const { CLEW_MENU_BASE } = process.env;
assert(CLEW_MENU_BASE, 'Set CLEW_MENU_BASE to the pre-change checkout.');

async function check(browser, origin, width, before) {
  const phone = width === 390;
  const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 900 },
    isMobile: phone, hasTouch: phone, colorScheme: 'dark' });
  page.setDefaultTimeout(7000);
  const title = page.locator('#thread-title'), menu = page.getByRole('menu');
  const item = name => menu.getByRole('menuitem', { name, exact: true });
  const pick = locator => phone ? locator.tap() : locator.click();
  const press = key => page.keyboard.press(key);
  const photo = async name => {
    if (CLEW_PICTURES) await page.screenshot({ path: join(CLEW_PICTURES,
      [browser.browserType().name(), width, 'thread', name].join('-') + '.png') });
  };
  const commands = () => menu.locator('button[data-command]').evaluateAll(buttons =>
    buttons.map(b => [b.dataset.command, b.firstChild.textContent, b.querySelector('.menu-hint')?.textContent ?? '']));
  const groups = () => menu.locator('.menu-section').evaluateAll(sections => sections.map(section =>
    [...section.querySelectorAll('button')].map(b => b.firstChild.textContent)));
  const fits = async () => {
    assert(await menu.evaluate(el => {
      const rect = el.getBoundingClientRect();
      return rect.top >= 0 && rect.bottom <= innerHeight && rect.left >= 0 && rect.right <= innerWidth &&
        el.scrollWidth <= el.clientWidth && [...el.querySelectorAll('button')].every(button =>
          button.getBoundingClientRect().height >= (innerWidth === 390 ? 44 : 32));
    }), 'The menu must fit and keep its touch targets.');
  };
  const errors = [];
  let filed = false;
  page.on('pageerror', error => errors.push(error.message));
  // Exercise both move destinations even when the fixture reader lacks
  // permission. No command is sent from this decorated projection.
  await page.route(origin + '/api/view', async route => {
    if (route.request().postDataJSON().name !== 'topic_opening') return route.continue();
    const response = await route.fetch(), json = await response.json();
    const decorate = position => {
      position.can_move = true;
      if (filed) Object.assign(position, { below: true, aside_keep: false, aside_done: true });
    };
    for (const position of Object.values(json.feed.positions ?? {})) decorate(position);
    for (const message of json.feed.items) if (message.stack_position) decorate(message.stack_position);
    await route.fulfill({ response, json });
  });
  try {
    await page.goto(origin + '/clew/?topic=orchard');
    await page.locator('#reply[data-journal=ready] textarea').waitFor();
    await page.evaluate(() => document.fonts.ready);
    await title.waitFor();
    // Both pre-grouping and pre-button checkouts put the dots in the title.
    const dots = await page.locator('#thread-more').count() ? page.locator('#thread-more') : title;
    // A second press where More was must never dispatch the command now
    // under the pointer. A filed thread has one fewer row. On desktop put
    // the menu against the lower edge, where the same overlap is possible.
    async function repeatPress() {
      await page.evaluate(() => {
        window.menuOpens = [];
        window.open = url => { window.menuOpens.push(url); };
      });
      if (phone) {
        const { width, height } = await dots.boundingBox();
        await dots.tap({ position: { x: width - 12, y: height / 2 } });
      } else await title.dispatchEvent('contextmenu', { clientX: 1080, clientY: 894 });
      await item(filed ? 'Reopen' : 'Mark done').waitFor();
      const frame = await menu.boundingBox();
      const box = await item('More').boundingBox();
      const x = box.x + box.width / 2, y = box.y + box.height / 2;
      if (phone) {
        await page.touchscreen.tap(x, y);
        await page.touchscreen.tap(x, y);
      } else await page.mouse.dblclick(x, y);
      assert.deepEqual(await page.evaluate(() => window.menuOpens), []);
      assert.deepEqual(await menu.boundingBox(), frame);
      await item('Back to the thread menu').waitFor();
      assert.equal(await menu.locator(':focus').getAttribute('data-command'), 'cover');
      await press('Escape');
      assert(await item('More').evaluate(b => b === document.activeElement));
      await press('Escape');
    }
    if (!before) await repeatPress();
    let previous;
    for (const way of ['dots', 'context']) {
      if (way === 'dots') {
        const { width, height } = await dots.boundingBox();
        const position = { x: width - 12, y: height / 2 };
        if (phone) await dots.tap({ position });
        else await dots.click({ position });
      } else await title.click({ button: 'right' });
      await menu.locator('[data-command=pin]:not([aria-disabled])').waitFor();
      await fits();
      const actions = await commands();
      if (way === 'dots') await photo(before ? 'before' : 'after');
      if (!before) {
        assert.deepEqual(await groups(), [['Mark done', 'Archive', 'Close'], ['Rename', 'Pin'], [phone ? 'Open in a tab' : 'Open in', 'Copy link'], ['More']]);
        for (const name of phone ? ['More'] : ['Open in', 'More']) {
          const frame = await menu.boundingBox();
          const parent = item(name);
          assert.equal(await parent.getAttribute('aria-haspopup'), 'menu');
          if (way === 'dots') await pick(parent);
          else {
            await parent.focus();
            await press('ArrowRight');
          }
          await item('Back to the thread menu').waitFor();
          await fits();
          actions.push(...await commands());
          assert.deepEqual(await menu.boundingBox(), frame);
          assert.deepEqual(await groups(), name === 'Open in' ? [['‹ Open in'], ['Window', 'Tab']] :
            [['‹ More'], ['Refresh the cover', 'File to wiki…'], ['New topic…', 'Another…', 'Above', 'Below', 'Up', 'Down'], ['Move to Trash']]);
          assert.equal(await menu.locator(':focus').getAttribute('data-command'), name === 'More' ? 'cover' : 'window');
          if (way === 'dots') {
            await photo(name === 'More' ? 'more' : 'open');
            await pick(item('Back to the thread menu'));
          } else await press(name === 'More' ? 'Escape' : 'ArrowLeft');
          assert(await parent.evaluate(b => b === document.activeElement));
        }
      }
      actions.sort();
      if (previous) assert.deepEqual(actions, previous);
      previous = actions;
      await press('Escape');
      assert.equal(await menu.count(), 0);
      assert(await (way === 'dots' ? dots : title).evaluate(el => el === document.activeElement));
    }
    if (!before) {
      // A held Enter opens one level and stops. A fresh Enter can still
      // select a row immediately, including during the pointer guard.
      await title.press('Shift+F10');
      for (const name of phone ? ['More'] : ['More', 'Open in']) {
        await item(name).focus();
        await page.keyboard.down('Enter');
        await page.keyboard.down('Enter');
        await page.keyboard.up('Enter');
        assert.equal(await menu.count(), 1, 'Held Enter on ' + name + ' selected a command');
        assert.equal(await menu.locator(':focus').getAttribute('data-command'), name === 'More' ? 'cover' : 'window');
        await press('Home');
        await press('Enter');
        assert(await item(name).evaluate(b => b === document.activeElement));
      }
      await press('Escape');
      // The summary can arrive while its Pin button is offscreen. It must
      // update the original row without dismissing or stealing focus.
      await page.evaluate(() => {
        const send = window.fetch;
        window.fetch = async function(url, init) {
          if (String(url).endsWith('/api/view') && JSON.parse(init.body).name === 'topic_pins') {
            window.fetch = send;
            await new Promise(resolve => { window.confirmPin = resolve; });
          }
          return send.call(this, url, init);
        };
      });
      await title.press('Shift+F10');
      const pin = await menu.locator('[data-command=pin][aria-disabled]').elementHandle();
      await page.waitForFunction(() => window.confirmPin != null);
      await press('End');
      await press('Enter');
      await item('Back to the thread menu').waitFor();
      await page.evaluate(() => window.confirmPin());
      await page.waitForFunction(button => !button.hasAttribute('aria-disabled'), pin);
      assert.equal(await menu.locator(':focus').getAttribute('data-command'), 'cover');
      await press('Escape');
      assert(await pin.evaluate(button => button.isConnected));
      assert(await item('More').evaluate(button => button === document.activeElement));
      await press('Escape');
      filed = true;
      await page.reload();
      await page.locator('#reply[data-journal=ready] textarea').waitFor();
      await title.waitFor();
      await repeatPress();
    }
    assert.deepEqual(errors, []);
    return previous;
  } finally { await page.close(); }
}

async function run(path, before) {
  const directory = await mkdtemp(join(scratch, 'thread-menu-'));
  const host = spawn('/usr/bin/python3', ['-IB', fixture, '--checkout', path, '--scratch', directory],
    { stdio: ['pipe', 'pipe', 'inherit'] });
  const exited = once(host, 'exit'), results = [];
  try {
    const lines = createInterface({ input: host.stdout })[Symbol.asyncIterator]();
    const { origin, instance, builds } = JSON.parse((await lines.next()).value);
    assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
    assert.match(instance, /^synthetic-/);
    for (const engine of [chromium, webkit]) {
      const browser = await engine.launch(engine === chromium ? { executablePath: AIM_CHROME } : {});
      try {
        for (const width of [1440, 390]) {
          const actions = await check(browser, origin, width, before);
          console.log(JSON.stringify({ before, engine: engine.name(), version: browser.version(), width, builds, actions }));
          // Compare the original IDs and shortcuts after allowing only
          // the direct Tab label requested for a single destination.
          if (before && width === 390) {
            const tab = actions.find(action => action[0] === 'tab');
            assert.equal(tab[1], 'Tab');
            tab[1] = 'Open in a tab';
          }
          results.push(actions);
        }
      } finally { await browser.close(); }
    }
    return results;
  } finally {
    host.stdin.end('stop\n');
    assert.deepEqual(await exited, [0, null]);
    assert.deepEqual(await readdir(directory), []);
    await rmdir(directory);
  }
}

const original = await run(CLEW_MENU_BASE, true);
assert.deepEqual(await run(checkout, false), original);
