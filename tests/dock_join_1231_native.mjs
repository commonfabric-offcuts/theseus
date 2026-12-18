import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [out, ...flags] = process.argv.slice(2);
const engine = process.env.AIM_ENGINE || 'chromium';
const playwright = process.env.AIM_PLAYWRIGHT_CORE;
const { [engine]: browserType } = await import(playwright.endsWith('.mjs') ? playwright : join(playwright, 'index.mjs'));
const feed = flags.includes('--feed');
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit } = fixtureControl(fixture);
const results = [];
await mkdir(out, { recursive: true });
let browser;
try {
  const { origin, actor } = await control({ method: 'ready' });
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  const cells = flags.includes('--quick') ? [[1440, 'black', 'dark'], [390, 'paper', 'light'], [1024, 'black', 'light']] :
    [390, 1024, 1440].flatMap(width => ['black', 'paper'].flatMap(look =>
      ['light', 'dark'].map(theme => [width, look, theme])));
  for (const [width, look, colorScheme] of cells) {
    const phone = width === 390, key = [width, look, colorScheme].join('-'), topic_id = 'dock-join-' + key;
    await control({ method: 'navigation_topics', topics: [{ id: topic_id, title: 'Autumn workshop' }] });
    let serial = 0;
    const commit = async data => {
      const receipt = await control({ ...data, operation_id: topic_id + '-' + ++serial });
      assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
      return receipt.result;
    };
    for (const body of ['Paint samples', 'Open house', 'Workshop tables', 'Studio key', 'Kiln repairs', 'Glaze orders']) {
      const { message_id } = await commit({ method: 'agent_message', topic_id, sender: actor, source: 'topic',
        read: true, join: true, body, divergence_reason: 'Separate workshop dossier.' });
      await commit({ method: 'stack_act', sender: actor, message_id, kind: 'stack.cover',
        args: { nature: 'Build', stands: body + ' ready for review.' } });
    }
    const context = await browser.newContext({ viewport: { width, height: phone ? 844 : 900 }, colorScheme,
      isMobile: phone, hasTouch: phone, reducedMotion: 'reduce' });
    await context.addInitScript(value => localStorage.setItem('theseus-look', value), look);
    const page = await context.newPage(), errors = [], writes = [];
    page.setDefaultTimeout(5500);
    page.on('pageerror', error => errors.push(error.message));
    page.on('request', request => {
      if (new URL(request.url()).pathname !== '/api/command') return;
      const command = request.postDataJSON();
      if (command.kind === 'stack.join') writes.push(command);
    });
    const snap = name => page.screenshot({ path: join(out, key + '-' + name + '.png') });
    const press = locator => phone ? locator.tap() : locator.click();
    try {
      await page.goto(origin + '/?topic=' + topic_id);
      await page.locator('body[data-ready=true]').waitFor();
      const mode = page.getByRole('button', { name: feed ? 'Every dossier in the feed' : 'One dossier at a time' });
      if (!await mode.isVisible() && await page.locator('#things-open').isVisible()) await press(page.locator('#things-open'));
      await mode.waitFor();
      if (await mode.getAttribute('aria-pressed') !== 'true') await press(mode);
      await page.locator('button[data-view=' + (feed ? 'feed' : 'one') + '][aria-pressed=true]').first()
        .waitFor({ state: 'attached' });
      const rail = page.locator('#things details[data-key=dossiers]');
      if (!await rail.evaluate(node => node.open)) await press(rail.locator(':scope > summary'));
      const popup = page.locator('#open-dossiers-popup');
      const surface = (feed ? width === 1440 : phone) ? popup : rail;
      if (surface === popup) {
        if (await page.locator('#things-close').isVisible()) await press(page.locator('#things-close'));
        await press(page.locator('.pinned-dock-button:visible, #open-dossiers-count:visible'));
      }
      const rows = surface.locator('button[data-open-dossier]');
      const confirm = page.locator('[data-menu-key=confirm-join]');
      const pair = async (a, b) => {
        const read = locator => locator.evaluate(row => ({ id: row.dataset.openDossier,
          title: row.querySelector('.open-dossier-title').textContent }));
        return Promise.all([read(rows.nth(a)), read(rows.nth(b))]);
      };
      const question = async ([from, into]) => {
        await page.locator('[data-menu-key=confirm-join]:not([aria-disabled=true])').waitFor();
        assert.ok((await confirm.textContent()).includes('Join “' + from.title + '” into “' + into.title + '”'));
        assert.match(await confirm.textContent(), /For everyone here/);
        assert.equal(await page.evaluate(() => document.activeElement.dataset.menuKey), 'cancel');
      };
      const accept = async ([from, into]) => {
        const before = writes.length;
        const result = page.waitForResponse(response => new URL(response.url()).pathname === '/api/command' &&
          response.request().postDataJSON()?.kind === 'stack.join').then(r => r.json());
        result.catch(() => {});
        await press(confirm);
        const receipt = await result;
        assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
        assert.equal(writes.length, before + 1);
        assert.equal(writes.at(-1).target.message_id, from.id);
        assert.equal(writes.at(-1).args.into, into.id);
        await surface.locator('button[data-open-dossier="' + from.id + '"]').waitFor({ state: 'detached' });
        await surface.locator('button[data-open-dossier="' + into.id + '"]').waitFor();
      };
      await rows.nth(5).waitFor();
      const drag = async (a, b, touch = false) => {
        const point = async index => {
          const row = rows.nth(index);
          const box = await (touch ? row.locator('.open-dossier-folder') : row).boundingBox();
          return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
        };
        const from = await point(a), into = await point(b);
        const send = touch && await context.newCDPSession(page);
        const gesture = (type, point) => send.send('Input.dispatchTouchEvent', { type, touchPoints: point ? [point] : [] });
        if (touch) {
          await gesture('touchStart', from);
          for (let i = 1; i <= 6; i++) await gesture('touchMove', { x: from.x, y: from.y + (into.y - from.y) * i / 6 });
        } else {
          await page.mouse.move(from.x, from.y);
          await page.mouse.down();
          await page.mouse.move(into.x, into.y, { steps: 6 });
        }
        await rows.nth(b).and(page.locator('[data-join-target]')).waitFor();
        await snap('drag');
        if (touch) { await gesture('touchEnd'); await send.detach(); }
        else await page.mouse.up();
        assert.equal(await page.locator('[data-join-target]').count(), 0);
      };
      const drop = await pair(1, 3);
      const center = id => page.locator('#messages [data-center-dossier][data-dossier="' + id + '"]');
      if (!feed && width === 1440) {
        await rows.nth(1).click();
        await center(drop[0].id).waitFor();
      }
      if (feed && width === 1440) {
        // Escape while dragging leaves no pending drop when the button comes up.
        const start = await rows.nth(1).boundingBox(), end = await rows.nth(3).boundingBox();
        await page.mouse.move(start.x + 36, start.y + 15);
        await page.mouse.down();
        await page.mouse.move(end.x + 36, end.y + 15, { steps: 6 });
        await page.locator('[data-join-target]').waitFor();
        await page.keyboard.press('Escape');
        await page.mouse.up();
        assert.equal(await page.locator('[data-join-target]').count(), 0);
        assert.equal(await confirm.count(), 0);
        assert.equal(writes.length, 0);
      }
      await drag(1, 3);
      await question(drop);
      await snap('question');
      await press(page.locator('[data-menu-key=cancel]'));
      assert.equal(writes.length, 0);
      await drag(1, 3, phone && engine === 'chromium');
      await question(drop);
      await accept(drop);
      if (!feed && width === 1440) await center(drop[1].id).waitFor();
      await rows.first().press('Shift+Meta+ArrowUp');
      assert.equal(await confirm.count(), 0);
      for (const [keyName, to] of [['ArrowDown', 2], ['ArrowUp', 0]]) {
        const adjacent = await pair(1, to);
        await rows.nth(1).press('Shift+Meta+' + keyName);
        await question(adjacent);
        await accept(adjacent);
      }
      assert.equal(writes.length, 3);
      await snap('joined');
      const last = writes.at(-1);
      await rows.first().press('Meta+z');
      await surface.locator('button[data-open-dossier="' + last.target.message_id + '"]').waitFor();
      assert.equal(writes.length, 4);
      assert.equal(writes.at(-1).args.into, null);
      assert.equal(writes.at(-1).expected.join_revision, last.expected.join_revision + 1);
      const restored = surface.locator('button[data-open-dossier="' + last.target.message_id + '"]');
      await restored.press('Shift+Meta+ArrowUp');
      if (await confirm.count() === 0) await restored.press('Shift+Meta+ArrowDown');
      await confirm.waitFor();
      await press(confirm);
      await restored.waitFor({ state: 'detached' });
      assert.equal(writes.length, 5);
      assert.equal(writes.at(-1).expected.join_revision, last.expected.join_revision + 2);
      if (feed && width === 1440) {
        // Leave the held order from the previous sequence before testing a plain move.
        await page.mouse.move(100, 300);
        await page.keyboard.press('Escape');
        await popup.waitFor({ state: 'hidden' });
        await page.locator('#open-dossiers-count').click();
        await rows.nth(3).waitFor();
        const beforeMove = await pair(0, 1);
        await rows.nth(1).press('Meta+ArrowUp');
        await page.waitForFunction(id => document.querySelector('#open-dossiers-popup button[data-open-dossier]')?.dataset.openDossier === id,
          beforeMove[1].id);
        assert.equal(await confirm.count(), 0);
        const start = await rows.first().boundingBox();
        await page.mouse.move(start.x + 35, start.y + 15);
        await page.mouse.down();
        await page.mouse.move(280, 400, { steps: 10 });
        await page.locator('.dock-drag-ghost').waitFor();
        await page.mouse.up();
        const id = beforeMove[1].id;
        await page.locator('[data-window-dossier="' + id + '"],[data-window-cover="' + id + '"]').first().waitFor();
        assert.equal(writes.length, 5);
      }
      assert.deepEqual(errors, []);
      results.push({ key, joined: writes.map(command => [command.target.message_id, command.args.into]) });
      console.log(key, 'passed');
    } catch (error) {
      await snap('failed');
      console.log(key, errors, writes, await page.evaluate(() => [document.activeElement.outerHTML.slice(0, 200),
        document.querySelector('#app-status')?.textContent]));
      throw error;
    } finally { await context.close(); }
  }
} finally {
  const version = browser?.version();
  await browser?.close();
  fixture.stdin.end();
  await exit;
  await writeFile(join(out, 'report.json'), JSON.stringify({ engine, browser: version, feed, results }, null, 2));
}
