// Use the same driver from either working directory with --before on the control.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine = 'chromium', filter = '.'] = process.argv.slice(2).filter(arg => arg !== '--before');
const before = process.argv.includes('--before');
const build = pencilBuild(['topic-pins.mjs', 'attachment-open.mjs', 'image-rail-menu.mjs', 'message-menu.mjs',
  'toast-tray.mjs', 'dossier-tag-picker.mjs']);
const { [engine]: launcher } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const files = [{ name: 'West.pdf', pdf: '%PDF-1.4\n%%EOF\n' }, { name: 'Notes.txt', text: 'Meet by the pier.' }];
const browser = await launcher.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
await mkdir(out, { recursive: true });

async function check(width, look, label) {
  const phone = width === 390;
  const fixture = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
  const { control, exit, errors } = fixtureControl(fixture);
  const log = { label, before, version: browser.version(), errors: [], menus: [], pins: [] };
  const path = name => join(out, label + '-' + name);
  let page;
  try {
    const { origin } = await control({ method: 'ready' });
    const receipt = await control({ method: 'agent_message', sender: 'person', source: 'topic', topic_id: 't1',
      operation_id: 'harbor', body: 'Pier plans for the harbor walk.', attachments: files });
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
    const message = receipt.result.message_id;
    const context = await browser.newContext({ viewport: { width, height: phone ? 844 : 900 }, hasTouch: phone,
      isMobile: phone, colorScheme: look === 'black' ? 'dark' : 'light', reducedMotion: 'reduce' });
    context.setDefaultTimeout(9000);
    page = await context.newPage();
    await page.addInitScript(value => localStorage.setItem('theseus-look', value), look);
    page.on('pageerror', error => log.errors.push(error.message));
    const press = async target => {
      await target.scrollIntoViewIfNeeded();
      return phone ? target.tap() : target.click();
    };
    const capture = name => page.screenshot({ path: path(name + '.png'), animations: 'disabled' });
    const card = page.locator('.message-card[data-id="' + message + '"]');
    const grid = page.locator('.knowledge-grid');
    const menu = page.getByRole('menu');
    const showMenu = async target => {
      await target.evaluate(el => el.scrollIntoView({ block: 'center' }));
      if (!phone) await target.click({ button: 'right' });
      else {
        const box = await target.boundingBox();
        const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
        if (engine === 'chromium') {
          const session = await context.newCDPSession(page);
          await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
          await menu.waitFor();
          await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
          await session.detach();
        } else {
          const event = { pointerId: 3, isPrimary: true, pointerType: 'touch', button: 0, clientX: point.x, clientY: point.y };
          await target.dispatchEvent('pointerdown', { ...event, buttons: 1 });
          await menu.waitFor();
          await target.dispatchEvent('pointerup', event);
        }
      }
      await menu.waitFor();
    };
    const tile = card.locator('.sent-file-tile').filter({ hasText: 'West.pdf' });
    const file = grid.locator('[data-rail-file="harbor-media-1"]');
    const notice = page.locator('.kept-dossier-toast');
    const undo = notice.getByRole('button', { name: 'Undo', exact: true });
    const receiptFor = async (target, i, pinned) => {
      const [response] = await Promise.all([page.waitForResponse(res => res.url() === origin + '/api/command' &&
        res.request().postDataJSON().kind === 'topic_pin.set'), press(target)]);
      const request = response.request().postDataJSON();
      assert.deepEqual(request.args, { kind: 'file', pinned });
      assert.deepEqual(request.target, { topic_id: 't1', message_id: message, attachment_id: 'harbor-media-' + i });
      assert.equal((await response.json()).status, 'committed');
      log.pins.push({ target: request.target, args: request.args });
    };
    const choice = pinned => menu.getByRole('menuitem', { name: pinned ? 'Pin to top' : 'Unpin', exact: true });
    const change = async (i, pinned) => {
      await receiptFor(choice(pinned), i, pinned);
      await menu.waitFor({ state: 'hidden' });
      // The old button can still be mounted while the pin list refreshes.
      const words = pinned ? 'Pinned to the top of the Feed.' : 'Unpinned.';
      await notice.getByText(words, { exact: true }).waitFor();
      await undo.waitFor();
    };
    const inspect = async name => {
      await menu.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      const rows = await menu.getByRole('menuitem').evaluateAll(items => items.map(item => {
        const { left, right, top, bottom } = item.getBoundingClientRect();
        const hits = [];
        // Check each row across its full width and height, inset from rounded corners.
        for (const x of [left + 10, (left + right) / 2, right - 10]) {
          for (const y of [top + 3, (top + bottom) / 2, bottom - 3]) {
            const target = document.elementFromPoint(x, y);
            if (!item.contains(target)) hits.push([x, y, target?.className]);
          }
        }
        return { label: item.innerText, left, right, top, bottom, hits,
          inside: left >= 0 && right <= innerWidth && top >= 0 && bottom <= innerHeight };
      }));
      const offers = await undo.count();
      assert.equal(await menu.evaluate(el => el.classList.contains('menu-sheet')), phone);
      log.menus.push({ name, rows, offers, toast: offers ? await notice.boundingBox() : null });
      await capture(name);
      assert.ok(rows.length > 0 && rows.every(row => row.inside), JSON.stringify(rows));
      assert.equal(offers, before ? 1 : 0, name);
      if (!before) assert.ok(rows.every(row => !row.hits.length), JSON.stringify(rows));
    };
    await page.goto(origin + '/?topic=t1&message=' + message + '&land=dossier');
    await page.locator('body[data-ready=true]').waitFor();
    await page.evaluate(() => document.fonts.ready);
    assert.equal(await page.locator('html').getAttribute('data-look'), look);
    log.assets = await verifyPencilBuild(page, build);
    for (const [i, surface, target] of [[0, 'message', tile], [1, 'rail', file]]) {
      if (i === 1) await press(page.getByRole('tab', { name: /^Knowledge/ }));
      await showMenu(target);
      for (const pinned of [true, false]) {
        await change(i, pinned);
        await showMenu(target);
        await choice(!pinned).waitFor();
        await inspect(surface + (pinned ? '-pinned' : '-unpinned'));
      }
      await page.keyboard.press('Escape');
      await menu.waitFor({ state: 'hidden' });
      if (before) {
        // Let the old offer expire before acting on a different attachment.
        // Reloading here can cancel live reads in WebKit.
        if (!phone) await page.mouse.move(0, 0);
        await undo.waitFor({ state: 'detached', timeout: 12000 });
      } else assert.equal(await undo.count(), 0);
    }
    await press(page.getByRole('tab', { name: /^Feed/ }));
    await showMenu(tile);
    await change(0, true);
    // Pause the actual Undo write. Open another attachment menu before its receipt arrives.
    const pin = page.locator('#topic-pins .topic-pin[data-kind=file]');
    await pin.waitFor({ state: 'attached' });
    const pending = Promise.withResolvers(), release = Promise.withResolvers();
    await page.route('**/api/command', async route => {
      if (route.request().postDataJSON().kind === 'topic_pin.set') {
        pending.resolve();
        await release.promise;
      }
      await route.continue();
    });
    const sent = receiptFor(undo, 0, false);
    try {
      await Promise.race([pending.promise, sent]);
      await showMenu(card.locator('.sent-file-tile').filter({ hasText: 'Notes.txt' }));
    } finally {
      release.resolve();
      await sent;
    }
    await pin.waitFor({ state: 'detached' });
    if (before) await notice.filter({ hasText: 'Unpinned.' }).waitFor();
    await inspect('undo-completed');
    await page.keyboard.press('Escape');
    await showMenu(tile);
    await choice(true).waitFor();
    if (!before) assert.equal(await undo.count(), 0);
    assert.deepEqual(log.errors, []);
    log.passed = true;
  } catch (error) {
    await page?.screenshot({ path: path('failure.png') }).catch(() => {});
    log.failure = String(error);
    throw error;
  } finally {
    await writeFile(path('result.json'), JSON.stringify(log, null, 2));
    await page?.context().close();
    fixture.stdin.end();
    assert.deepEqual(await exit, { code: 0, signal: null }, errors());
  }
}

try {
  for (const width of [1440, 390]) for (const look of ['black', 'paper']) {
    const label = [engine, width, look].join('-');
    if (!new RegExp(filter).test(label)) continue;
    await check(width, look, label);
    console.log(label, before ? 'before' : 'after', 'passed');
  }
} finally { await browser.close(); }
