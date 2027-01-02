// Native gestures against a private board. The optional checkout runs this
// same driver on the parent. Only the fault cases intercept a read or asset.
import { expandPositions } from '../web/dossier-positions.mjs';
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
const entry = '#outline a[data-topic-id=orchard][aria-current]';
const frame = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
const fail = [];
async function check(browser, board, width, mode, arrive) {
  const phone = width === 390, engine = browser.browserType().name();
  const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 960 },
    colorScheme: 'dark', hasTouch: phone, isMobile: phone });
  const timeout = 6500;
  page.setDefaultTimeout(timeout);
  // Poll from the driver so the page's CSP need not allow dynamic code.
  async function waitFor(predicate, arg) {
    const end = Date.now() + timeout;
    while (!await page.evaluate(predicate, arg)) {
      assert(Date.now() < end, 'Timed out waiting for ' + predicate);
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(resolve)));
    }
  }
  const topic = page.locator(entry), menu = page.locator('.clew-menu'), note = page.locator('.action-notice');
  const thread = page.locator(phone ? '#day-list a:not([aria-current])' : '#threads a').first();
  const errors = [], writes = [];
  const photo = async name => {
    if (!CLEW_PICTURES) return;
    await frame(page);
    await page.screenshot({ path: join(CLEW_PICTURES, [engine, width, name].join('-') + '.png') });
  };
  const escape = async row => {
    await page.keyboard.press('Escape');
    await menu.waitFor({ state: 'detached' });
    assert(await row.evaluate(el => document.activeElement === el));
  };
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', request => {
    if (request.url() !== board.origin + '/api/command') return;
    const { kind, args } = request.postDataJSON();
    if (kind === 'topic.read_through' && args.from_seq && args.seen_revisions) return;
    if (kind !== 'performance.record') writes.push(kind);
  });
  const tap = mode === 'tap' || mode === 'cancelTap';
  const faulty = tap || ['stall', 'throw', 'reject', 'reload', 'storage', 'resize', 'expired'].includes(mode);
  const recovery = page.locator('.menu-recovery');
  const imports = [];
  let release;
  try {
    if (faulty) {
      const gate = new Promise(resolve => { release = resolve; });
      await page.route('**/menus.mjs*', async route => {
        const attempt = imports.push(route.request().url());
        if (attempt === 1) await gate;
        if (mode === 'reject' && attempt <= 4) return route.abort('failed');
        if (attempt > 1) return route.continue();
        const response = await route.fetch(), source = await response.text();
        // Fail after listeners have been installed. Only the failed scope
        // should be torn down. A second mount must still work.
        const body = mode === 'stall' || mode === 'resize' || mode === 'cancelTap' ? source + '\nwindow.oldDownload = true;' :
          source.replace("signal.addEventListener('abort', dismiss, { once: true });", `$&
          window.mounts = (window.mounts || 0) + 1;
          signal.addEventListener('abort', () => { window.cleanup = (window.cleanup || 0) + 1; });
          if (window.mounts === 1) {
            if (${mode !== 'expired'}) throw Error('Synthetic mount failure');
            const now = performance.now.bind(performance);
            performance.now = () => now() + 6000;
          }`);
        assert.notEqual(body, source);
        await route.fulfill({ response, body });
      });
    }
    let trashed;
    if (mode === 'trash') {
      await page.route(board.origin + '/api/view', async route => {
        if (route.request().postDataJSON().name !== 'topic_opening') return route.continue();
        const response = await route.fetch(), json = await response.json();
        json.feed = expandPositions(json.feed);
        const item = json.feed.items.findLast(row => row.id !== board.message && row.stack_position?.root_id === board.message);
        if (!item) return route.fulfill({ response });
        trashed = item.id;
        item.stack_position.trashed = true;
        item.acts = { ...item.acts, starred: false, folded: true };
        item.body = 'One line\nTwo lines\nThree lines';
        return route.fulfill({ response, json });
      });
    }
    if (mode === 'elapsed') await page.clock.install();
    await page.addInitScript(({ instance, garden, nested }) => {
      sessionStorage.setItem('aim-next.folder-open.' + JSON.stringify([instance, 'reader']),
        JSON.stringify({ marks: { [garden]: true, [nested]: true } }));
    }, board);
    await page.goto(board.origin + '/clew/?topic=orchard&message=' + board.message);
    await page.locator('#reply[data-journal=ready]').waitFor({ state: 'attached' });
    if (phone && !tap && mode !== 'trash') await page.locator('#phone-nav [aria-controls=topic-panel]').tap();
    await topic.waitFor({ state: tap || mode === 'trash' ? 'attached' : 'visible' });
    assert.equal(await topic.evaluate(el => el.style.getPropertyValue('--depth')), '2');
    const url = page.url();
    const right = row => row.click({ button: 'right' });
    const key = async row => { await row.focus(); await page.keyboard.press('Shift+F10'); };
    const usable = () => menu.locator('[data-command=read]:not([aria-disabled])').waitFor();
    const retry = recovery.getByRole('button', { name: 'Try again' });
    const failed = recovery.getByText("The menu didn't open.");
    const dots = async () => {
      if (phone) await topic.locator('.rail-actions').tap();
      else await right(topic);
    };
    const box = page.locator('#inline-writing-body');
    const words = 'Keep these unsent words';
    if (mode === 'more' || mode === 'allMore') {
      const all = mode === 'allMore';
      if (all) {
        if (phone) {
          await page.locator('#topic-panel .panel-back').tap();
          await page.locator('#phone-nav [aria-controls=all-threads]').tap();
        } else await page.locator('#thread-heading [aria-controls=all-threads]').click();
      }
      const list = page.locator(all ? '#day-list' : '#threads');
      const rows = list.locator('a[data-thread-id]');
      await rows.first().waitFor();
      const initial = await rows.evaluateAll(nodes => nodes.map(node => node.dataset.threadId));
      await list.locator('[data-more=Open]').click();
      const added = list.locator('a[data-thread-id]' + initial.map(id => ':not([data-thread-id="' + id + '"])').join('')).first();
      await added.waitFor();
      const id = await added.getAttribute('data-thread-id');
      const active = await page.locator('#messages').getAttribute('data-thread-id');
      const gate = new Promise(resolve => { release = resolve; });
      let reads = 0;
      await page.route(board.origin + '/api/view', async route => {
        const { name, args } = route.request().postDataJSON();
        if (name !== 'topic_messages' || args.message_ids?.[0] !== id) return route.continue();
        assert.equal(args.topic_id, 'orchard');
        assert.deepEqual(args.message_ids, [id]);
        if (++reads === 1) await gate;
        return route.continue();
      });
      if (phone) await added.locator('.rail-actions').tap();
      else await right(added);
      await recovery.getByText('Opening the menu…').waitFor({ timeout: 2400 });
      await page.evaluate(() => document.dispatchEvent(new Event('clew-windows')));
      if (all) {
        if (phone) await page.keyboard.press('Escape');
        else await list.evaluate(el => {
          el.style.maxHeight = '160px';
          el.style.overflow = 'auto';
          el.scrollTop = 100;
        });
        await recovery.waitFor({ state: 'detached' });
        release();
        await frame(page);
        assert.equal(await menu.count(), 0);
        if (phone) await added.locator('.rail-actions').tap();
        else await right(added);
      } else release();
      await menu.locator('[data-command=pin]').waitFor();
      assert.equal(await menu.locator('.menu-caption span').textContent(), await added.locator('span').first().textContent());
      await escape(added);
      await key(added);
      await menu.locator('[data-command=link]').waitFor();
      assert.equal(reads, all ? 3 : 2);
      await page.evaluate(() => document.dispatchEvent(new Event('clew-windows')));
      const more = menu.getByRole('menuitem', { name: 'More', exact: true });
      if (phone) await more.tap();
      else await more.click();
      await menu.locator('[data-command=wiki]').click();
      const sheet = page.getByRole('dialog', { name: 'File to wiki' });
      await sheet.waitFor({ timeout: 2200 });
      const count = await arrive();
      await waitFor(count => Number(document.querySelector('#outline a[data-topic-id=orchard]')?.dataset.unread) === count, count);
      await frame(page);
      assert(await sheet.isVisible());
      await page.keyboard.press('Escape');
      assert.equal(await page.locator('#messages').getAttribute('data-thread-id'), active);
    } else if (mode === 'trash') {
      assert(trashed);
      const card = page.locator('.message-card[data-id="' + trashed + '"]');
      const text = card.locator('.message-words');
      // A first tap opens a folded message even when it has no actions.
      await card.locator('.message-fold').waitFor();
      assert(await card.getAttribute('data-fold-lines'));
      await text.tap();
      assert.equal(await card.locator('.message-bar').count(), 0);
      assert.equal(await card.getAttribute('data-fold-lines'), null);
      await card.locator('.message-fold').tap();
      assert(await card.getAttribute('data-fold-lines'));
    } else if (mode === 'resize') {
      await right(topic);
      await page.setViewportSize({ width: 390, height: 844 });
      await topic.waitFor({ state: 'hidden' });
      release();
      await waitFor(() => window.oldDownload);
      await frame(page);
      assert.equal(await menu.count(), 0);
      assert.equal(await recovery.count(), 0);
    } else if (tap) {
      const card = page.locator('.message-card[data-id="' + board.message + '"]');
      const words = card.locator('.message-words');
      await words.tap();
      if (mode === 'cancelTap') {
        await recovery.getByText('Opening the menu…').waitFor();
        await page.keyboard.press('Escape');
        release();
        await waitFor(() => window.oldDownload);
        await frame(page);
        assert.equal(await recovery.count(), 0);
        assert.equal(await card.locator('.message-bar').count(), 0);
        await words.tap();
      } else {
        release();
        await failed.waitFor();
        await retry.tap();
      }
      await card.locator('.message-actions').tap();
      await menu.waitFor();
    } else if (faulty) {
      if (mode === 'storage') {
        await page.evaluate(() => {
          const put = IDBObjectStore.prototype.put;
          window.restorePut = () => { IDBObjectStore.prototype.put = put; };
          IDBObjectStore.prototype.put = () => {
            window.putFailed = true;
            throw new DOMException('Full', 'QuotaExceededError');
          };
        });
      }
      if (mode === 'reload' || mode === 'storage') await box.fill(words);
      const started = Date.now();
      await dots();
      const before = await page.evaluateHandle(() => document.activeElement);
      assert.equal(await recovery.count(), 0);
      if (mode === 'stall') {
        await recovery.getByText('Opening the menu…').waitFor({ timeout: 2500 });
        assert(Date.now() - started >= 950);
      } else release();
      await failed.waitFor();
      if (mode === 'stall') assert(Date.now() - started >= 4950);
      assert(await before.evaluate(el => el === document.activeElement));
      assert.equal(await menu.count(), 0);
      assert.equal(imports.length, 1);
      assert(await recovery.evaluate((el, phone) => {
        const r = el.getBoundingClientRect();
        return r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight &&
          (!phone || r.bottom >= innerHeight - 64 && Array.from(el.querySelectorAll('button'))
            .every(b => b.getBoundingClientRect().height >= 44));
      }, phone));
      if (mode === 'stall' || mode === 'throw') await photo('failed-menu');
      if (mode === 'storage') {
        await recovery.getByRole('button', { name: 'Reload' }).click();
        await recovery.getByText('Couldn’t save', { exact: false }).waitFor();
        assert(await page.evaluate(() => window.putFailed));
        assert.equal(await box.inputValue(), words);
        await page.evaluate(() => window.restorePut());
      } else if (mode === 'reload') {
        await Promise.all([page.waitForEvent('load'), recovery.getByRole('button', { name: 'Reload' }).click()]);
        await page.locator('#reply[data-journal=ready]').waitFor({ state: 'attached' });
        assert.equal(await box.inputValue(), words);
      } else if (mode === 'reject') {
        await page.keyboard.press('Escape');
        assert.equal(await recovery.count(), 0);
        await dots();
        await failed.waitFor();
        await page.mouse.click(1, 1);
        assert.equal(await recovery.count(), 0);
        await key(topic);
        await failed.waitFor();
        assert(await retry.evaluate(el => document.activeElement === el));
        await page.keyboard.press('Escape');
        assert(await topic.evaluate(el => document.activeElement === el));
        await key(topic);
        await failed.waitFor();
        assert(await retry.evaluate(el => document.activeElement === el));
        await page.keyboard.press('Enter');
        await usable();
        assert.equal(new Set(imports).size, 5);
        await escape(topic);
      } else {
        // In the stalled case the old request remains blocked until a *new*
        // download has already opened the same topic and closed again.
        await retry.click();
        await usable();
        assert.equal(await topic.getAttribute('aria-expanded'), 'true');
        assert.equal(await menu.count(), 1);
        assert.equal(await recovery.count(), 0);
        await escape(topic);
        if (mode === 'stall') {
          assert.equal(imports.length, 2);
          assert.equal(new URL(imports[0]).pathname, new URL(imports[1]).pathname);
          assert.notEqual(imports[0], imports[1]);
          release();
          await waitFor(() => window.oldDownload);
          await frame(page);
          assert.equal(await menu.count(), 0, 'late import replayed an expired press');
        } else {
          assert.equal(imports.length, 1);
          assert.deepEqual(await page.evaluate(() => [window.mounts, window.cleanup]), [2, 1]);
        }
        await key(topic);
        await usable();
      }
    } else if (mode === 'refused') {
      await page.route(board.origin + '/api/command', route => {
        const { kind, instance_id, operation_id } = route.request().postDataJSON();
        if (kind !== 'submission.prepare') return route.continue();
        return route.fulfill({ json: { instance_id, operation_id, kind, recorded: true, status: 'rejected',
          error: { code: 'INVALID_ARGUMENT', message: 'Synthetic refusal' } } });
      });
      await box.fill(words);
      await page.locator('[data-send]').click();
      await page.getByText('Synthetic refusal').waitFor();
      for (const row of [topic, thread]) {
        await right(row);
        await menu.waitFor();
        await escape(row);
      }
      assert.equal(await box.inputValue(), words);
      assert.equal(writes.filter(kind => kind === 'submission.prepare').length, 1);
    } else if (mode === 'elapsed') {
      const origin = await page.evaluate(() => performance.timeOrigin);
      // Advance browser timers in place. A separate wall-clock run exercises
      // the real release between an hour of inactivity and the same gestures.
      await page.clock.fastForward(3600000);
      await frame(page);
      for (const row of [topic, thread]) {
        for (const press of [right, key, el => el.locator('.rail-actions').click()]) {
          await press(row);
          if (row === topic) await usable();
          else await menu.locator('[data-command=pin]').waitFor();
          await escape(row);
        }
      }
      assert.equal(await page.evaluate(() => performance.timeOrigin), origin);
    } else if (mode === 'arrival') {
      const pressDots = row => phone ? row.locator('.rail-actions').tap() : row.locator('.rail-actions').click();
      for (const press of [right, key, pressDots]) {
        await press(topic);
        await usable();
        const opened = await menu.elementHandle();
        const before = await topic.getAttribute('data-unread');
        const count = await arrive();
        assert.notEqual(String(count), before);
        await page.locator(entry + '[data-unread="' + count + '"]').waitFor();
        await frame(page);
        assert(await opened.evaluate(el => el.isConnected && el.contains(document.activeElement)),
          'badge update removed the menu or its focus');
        await escape(topic);
      }
    } else if (mode === 'obstacles') {
      await page.evaluate(() => {
        const dialog = document.createElement('dialog');
        dialog.id = 'left-open';
        dialog.hidden = dialog.open = true;
        document.body.append(dialog);
      });
      await right(topic);
      await note.filter({ hasText: 'dialog' }).waitFor();
      assert.equal(await menu.count(), 0);
      await page.locator('#left-open').evaluate(el => el.remove());
      await right(topic);
      await usable();
      await page.mouse.move(2, 2);
      await page.mouse.wheel(0, -20);
      await page.evaluate(() => document.dispatchEvent(new Event('scroll')));
      await frame(page);
      assert(await menu.isVisible());
      await escape(topic);
      await thread.evaluate(el => { el.dataset.threadId = 'missing'; });
      await right(thread);
      await note.filter({ hasText: 'Open the thread' }).waitFor();
    } else if (mode === 'validate') {
      // Capture the two safe actions without leaving the fixture or changing
      // the operator's clipboard. Invoke the real buttons.
      await page.evaluate(() => {
        Object.defineProperty(navigator, 'clipboard', { value: { writeText: text => { window.copied = text; } } });
        window.open = (...args) => { window.opened = args; };
      });
      let fault = 'busy';
      await page.route(board.origin + '/api/view', async route => {
        const { name, args } = route.request().postDataJSON();
        if (name !== 'topic' || args.topic_id !== 'orchard') return route.continue();
        if (fault === 'wrong') {
          const response = await route.fetch(), data = await response.json();
          return route.fulfill({ response, json: { ...data, topic: { ...data.topic, workspace_id: 'wrong' } } });
        }
        const busy = fault === 'busy' || fault === 'timeout';
        return route.fulfill({ status: busy ? 503 : 403, json: { error: {
          code: fault === 'timeout' ? 'SERVER_BUSY' : busy ? 'CAPABILITIES_UNAVAILABLE' : 'FORBIDDEN', message: 'Synthetic read failure' } } });
      });
      for (const choice of ['copy', 'settings']) {
        await key(topic);
        await menu.locator('.menu-notice').waitFor();
        assert.deepEqual(await menu.locator('button:not([aria-disabled])').evaluateAll(rows =>
          rows.map(row => row.dataset.command)), ['settings', 'copy']);
        await photo('unverified');
        await menu.locator('[data-command=' + choice + ']').click();
      }
      assert.equal(await page.evaluate(() => window.copied), board.origin + '/clew/?topic=orchard');
      assert.deepEqual(await page.evaluate(() => window.opened), ['/?topic=orchard#act=topic-settings', '_blank', 'noopener']);
      if (width === 1280) {
        fault = 'timeout';
        await right(topic);
        await menu.locator('.menu-notice').waitFor();
        await escape(topic);
      }
      for (fault of ['wrong', 'denied']) {
        await right(topic);
        await note.filter({ hasText: 'access' }).waitFor();
        assert.equal(await menu.count(), 0);
      }
    } else {
      const edges = async (row, name) => {
        await row.scrollIntoViewIfNeeded();
        if (!phone) await row.hover();
        const box = await row.locator('.rail-actions').boundingBox({ timeout: 1200 });
        const min = phone ? 44 : 24;
        assert(box && box.width >= min && box.height >= min, JSON.stringify(box));
        if (phone && name === 'topic') {
          const end = await row.evaluate(el => el.getBoundingClientRect().right);
          assert.equal(end, width - 12);
          assert.equal(box.x + box.width, end);
        }
        await photo(name + '-dots');
        for (const x of [box.x + 1, box.x + box.width - 1]) {
          const y = box.y + box.height / 2;
          if (phone) await page.touchscreen.tap(x, y);
          else await page.mouse.click(x, y);
          if (name === 'topic') await usable();
          else await menu.locator('[data-command=pin]').waitFor();
          assert.equal(page.url(), url);
          assert.equal(await menu.locator('.menu-caption span').textContent(), await row.locator('span').first().textContent());
          await photo(name + '-menu');
          await escape(row);
        }
      };
      await edges(topic, 'topic');
      if (phone) {
        await page.locator('#topic-panel .panel-back').tap();
        await page.locator('#phone-nav [aria-controls=all-threads]').tap();
      }
      await edges(thread, 'thread');
      for (const press of [right, key]) {
        await press(thread);
        await menu.locator('[data-command=pin]').waitFor();
        await escape(thread);
      }
    }
    assert.equal(page.url(), url);
    const allowed = ['refused', 'reload', 'storage'].includes(mode) ? ['draft.save', 'submission.prepare'] : [];
    assert.deepEqual(writes.filter(kind => !allowed.includes(kind)), []);
    assert.deepEqual(errors, []);
    console.log(JSON.stringify({ engine, width, mode, passed: true }));
  } catch (error) {
    console.error(engine, width, mode, error, errors);
    fail.push([engine, width, mode]);
  } finally {
    release?.();
    // A failing control can still have a gated asset in flight.
    await page.unrouteAll({ behavior: 'wait' });
    await page.close();
  }
}

for (const engine of [chromium, webkit]) {
  const directory = await mkdtemp(join(scratch, 'nested-menus-'));
  const host = spawn('/usr/bin/python3', ['-IB', fileURLToPath(new URL('./check-nested-menus.py', import.meta.url)),
    fixture, checkout, directory], { stdio: ['pipe', 'pipe', 'inherit'] });
  const exited = once(host, 'exit');
  let browser;
  try {
    const lines = createInterface({ input: host.stdout })[Symbol.asyncIterator]();
    const board = JSON.parse((await lines.next()).value);
    assert.match(board.origin, /^http:\/\/127\.0\.0\.1:\d+$/);
    assert.match(board.instance, /^synthetic-/);
    const arrive = async () => { host.stdin.write('arrive\n'); return JSON.parse((await lines.next()).value); };
    browser = await engine.launch(engine === chromium ? { executablePath: AIM_CHROME } : {});
    for (const width of [1728, 1440, 1280, 390]) {
      for (const mode of ['arrival', 'edges', 'validate']) await check(browser, board, width, mode, arrive);
    }
    for (const mode of ['elapsed', 'obstacles', 'refused', 'reject', 'storage', 'reload', 'resize', 'expired', 'throw', 'stall']) {
      await check(browser, board, mode === 'stall' ? 1280 : 1730, mode, arrive);
    }
    for (const mode of ['throw', 'tap', 'cancelTap', 'trash']) await check(browser, board, 390, mode, arrive);
    host.stdin.write('more\n');
    board.message = JSON.parse((await lines.next()).value);
    await check(browser, board, 1280, 'more', arrive);
    for (const width of [1280, 390]) await check(browser, board, width, 'allMore', arrive);
  } finally {
    await browser?.close();
    if (host.exitCode === null && !host.stdin.destroyed) host.stdin.end('stop\n');
    assert.deepEqual(await exited, [0, null]);
    assert.deepEqual(await readdir(directory), []);
    await rmdir(directory);
  }
}
assert.deepEqual(fail, []);
