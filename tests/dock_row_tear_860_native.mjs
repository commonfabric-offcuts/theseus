import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [output, ...options] = process.argv.slice(2);
await mkdir(output, { recursive: true });
const { chromium } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit } = fixtureControl(fixture);
const cold = options.includes('--cold');
const cells = cold || options.includes('--quick') ? [[1280, 'paper', 'light']] :
  [1280, 390].flatMap(width => ['paper', 'bookends', 'black'].flatMap(look =>
    ['light', 'dark'].map(scheme => [width, look, scheme])));

let browser;
try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  browser = await chromium.launch({ executablePath: process.env.AIM_CHROME });
  for (const [width, look, colorScheme] of cells) {
    const phone = width === 390, label = [width, look, colorScheme].join('-'), topic_id = 'dock-tear-' + label;
    const [opening] = await control({ method: 'navigation_topics', topics: [{ id: topic_id, title: 'Workshop Dock' }] });
    let operation = 0;
    const commit = async data => {
      const receipt = await control({ ...data, operation_id: topic_id + '-' + ++operation });
      assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
      return receipt.result;
    };
    const post = body => commit({ method: 'agent_message', topic_id, sender: agent, source: 'topic',
      read: true, join: true, body, divergence_reason: 'Separate workshop dossier.' });
    const closed = cold ? opening.result : await post('Tool inventory');
    const cover = await post('Workshop schedule');
    if (!cold) await commit({ method: 'stack_act', sender: agent, message_id: closed.message_id, kind: 'stack.cover',
      args: { nature: 'Build', stands: 'The new tools are catalogued.' } });
    await commit({ method: 'stack_act', sender: actor, message_id: closed.message_id, kind: 'stack.aside',
      args: { through: closed.seq, keep: true } });
    await commit({ method: 'stack_act', sender: agent, message_id: cover.message_id, kind: 'stack.cover',
      args: { nature: 'Build', stands: 'The north room is booked.' } });
    if (cold) for (let i = 1; i <= 45; i++) await post('Workshop update ' + i);

    const context = await browser.newContext({ viewport: { width, height: 900 }, colorScheme,
      isMobile: phone, hasTouch: phone, reducedMotion: 'reduce' });
    try {
      await context.addInitScript(value => localStorage.setItem('theseus-look', value), look);
      const page = await context.newPage(), errors = [], writes = [];
      page.setDefaultTimeout(8500);
      page.on('pageerror', error => errors.push(error.message));
      page.on('request', request => {
        if (new URL(request.url()).pathname !== '/api/command') return;
        const command = request.postDataJSON();
        if (command.kind === 'stack.aside') writes.push(command);
      });
      await page.goto(origin + '/?topic=' + topic_id);
      await page.locator('body[data-ready=true]').waitFor();
      const popup = page.locator('#open-dossiers-popup');
      const titleCount = page.locator('#open-dossiers-count');
      const rail = page.locator('#things details[data-key=dossiers]');
      const row = (surface, dossier) => surface.locator(`button[data-open-dossier="${dossier.message_id}"]`);
      const assertRowState = async (target, state, glyph) => {
        assert.ok((await target.getAttribute('aria-label')).endsWith(state));
        assert.equal(await target.locator('.open-dossier-mark svg').getAttribute('data-glyph'), glyph);
        assert.equal((await target.locator('.open-dossier-detail').textContent()).includes('in a window'), state === 'in a window');
        const colors = await target.evaluate(row => ({
          row: getComputedStyle(row).color,
          title: getComputedStyle(row.querySelector('.open-dossier-title')).color,
          detail: getComputedStyle(row.querySelector('.open-dossier-detail')).color,
        }));
        assert.equal(colors.title, state === 'closed' ? colors.detail : colors.row);
        if (state === 'in a window') assert.notEqual(colors.title, colors.detail);
      };
      const panel = page.locator('[data-window-dossier], [data-window-cover]');
      const ghost = page.locator('.dock-drag-ghost');
      const start = async (target, xOffset = 35) => {
        await target.scrollIntoViewIfNeeded();
        const box = await target.boundingBox();
        return { x: Math.round(box.x + xOffset), y: Math.round(box.y + box.height / 2) };
      };
      const dragStart = async point => {
        await page.mouse.move(point.x, point.y);
        await page.mouse.down();
      };
      if (cold) {
        await rail.waitFor({ state: 'attached' });
        if (!await rail.evaluate(details => details.open)) await rail.locator(':scope > summary').click();
        const target = row(rail, closed);
        const more = rail.locator('button.open-dossiers-more:not([hidden])');
        await row(rail, cover).or(more).first().waitFor({ state: 'attached' });
        if (!await target.isVisible()) await more.click();
        const source = page.locator(`#messages [data-dossier="${closed.message_id}"]`);
        assert.equal(await source.count(), 0, 'the old closed dossier starts outside the feed');
        const at = { x: 610, y: 430 };
        const dragOutside = async () => {
          await dragStart(await start(target));
          await page.mouse.move(at.x, at.y, { steps: 10 });
          await ghost.waitFor();
          await page.mouse.up();
        };
        let unblock, reads = 0;
        const gate = new Promise(resolve => { unblock = resolve; });
        const dossierRead = request => {
          if (!request.url().endsWith('/api/view')) return false;
          const query = request.postDataJSON();
          return query?.name === 'topic_messages' && query.args?.dossier_id === closed.message_id;
        };
        await page.route('**/api/view', async route => {
          if (dossierRead(route.request()) && ++reads === 1) await gate;
          return route.continue();
        });
        try {
          const reached = page.waitForRequest(dossierRead);
          await dragOutside();
          await reached;
          const writer = page.locator('#inline-writing-body');
          await writer.click();
          const firstRead = page.waitForResponse(response => dossierRead(response.request()));
          unblock();
          await firstRead;
          await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
          assert.equal(await panel.count(), 0, 'the earlier drop does not open over a newer action');
          assert.equal(await writer.evaluate(field => field === document.activeElement), true);
          await page.locator('#topic-title').focus();
          await dragOutside();
          const opened = page.locator(`[data-window-dossier="${closed.message_id}"]`);
          await opened.waitFor();
          assert.equal(reads, 2, 'the next drop loads the old dossier');
          assert.equal(await target.isVisible(), true);
          assert.deepEqual(errors, []);
          await page.screenshot({ path: join(output, label + '-cold-window.png') });
          console.log(label + ': delayed Dock load and newer focus passed');
        } finally { unblock(); }
        continue;
      }
      if (phone) {
        await titleCount.tap();
        const target = row(popup, closed), from = await start(target, 140);
        await assertRowState(target, 'closed', 'dossier-closed');
        const cdp = await context.newCDPSession(page);
        const at = Date.now() / 1_000;
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [from], timestamp: at });
        for (let index = 1; index <= 4; index++) await cdp.send('Input.dispatchTouchEvent', {
          type: 'touchMove', touchPoints: [{ x: from.x - 33 * index, y: from.y }], timestamp: at + index * .06,
        });
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [], timestamp: at + .35 });
        await page.waitForFunction(id => document.querySelector(`#messages [data-stack="${id}"]`)?.getClientRects().length,
          closed.message_id);
        assert.deepEqual(writes.map(command => command.args.through), [null], 'native touch still returns a closed row');
        assert.equal(await panel.count(), 0);
        assert.equal(await ghost.count(), 0);
        await assertRowState(target, 'in the feed', 'dossier-open');
      } else {
        const target = row(rail, closed), from = await start(target);
        await assertRowState(target, 'closed', 'dossier-closed');
        const drop = { x: 610, y: from.y + 95 };
        await dragStart(from);
        await page.mouse.move(drop.x, drop.y, { steps: 10 });
        await ghost.waitFor();
        assert.equal(await panel.count(), 0, 'the outline precedes the window');
        if (look === 'paper' && colorScheme === 'light') await page.screenshot({ path: join(output, label + '-outline.png') });
        await page.mouse.up();
        const dossier = page.locator(`[data-window-dossier="${closed.message_id}"], [data-window-cover="${closed.message_id}"]`);
        try {
          await dossier.waitFor();
        } catch (error) {
          console.error(await page.evaluate(() => ({
            status: document.querySelector('#app-status')?.textContent,
            windows: [...document.querySelectorAll('.message-window')].map(window => window.dataset.windowKey),
            outline: Boolean(document.querySelector('.dock-drag-ghost')),
            focus: document.activeElement?.outerHTML.slice(0, 200),
          })), errors);
          throw error;
        }
        await dossier.getByText('The new tools are catalogued.', { exact: true }).waitFor();
        const placed = await dossier.boundingBox();
        assert.ok(Math.abs(placed.x + 35 - drop.x) <= 3, 'the dossier opens at the drop with its horizontal grab');
        assert.ok(Math.abs(placed.y + 16 - drop.y) <= 15, 'the dossier opens at the drop with its vertical grab');
        assert.equal(await target.isVisible(), true, 'the closed row stays in the Dock');
        await assertRowState(target, 'in a window', 'dossier-open');
        assert.deepEqual(writes, [], 'opening a window does not reopen the dossier in the feed');
        if (look === 'paper' && colorScheme === 'light') await page.screenshot({ path: join(output, label + '-window.png') });

        const secondFrom = await start(target);
        const secondDrop = { x: 515, y: drop.y + 48 };
        await dragStart(secondFrom);
        await page.mouse.move(secondDrop.x, secondDrop.y, { steps: 8 });
        await ghost.waitFor();
        await page.mouse.up();
        assert.equal(await panel.count(), 1, 'a second tear reuses the same window');
        await assertRowState(target, 'in a window', 'dossier-open');
        const secondPlace = await dossier.boundingBox();
        assert.ok(Math.abs(secondPlace.x + 35 - secondDrop.x) <= 3, 'the same window moves to the second drop');
        await dossier.locator('.message-window-close').click();
        await dossier.waitFor({ state: 'detached' });
        await assertRowState(target, 'closed', 'dossier-closed');

        await dragStart(from);
        await page.mouse.move(drop.x, drop.y, { steps: 8 });
        await ghost.waitFor();
        await page.keyboard.press('Escape');
        await ghost.waitFor({ state: 'detached' });
        await page.mouse.up();
        assert.equal(await panel.count(), 0, 'Escape cancels a tear already outside');
        assert.deepEqual(writes, []);

        const right = await start(target, 135);
        await dragStart(right);
        await page.mouse.move(drop.x, drop.y, { steps: 8 });
        await ghost.waitFor();
        await page.mouse.move(right.x - 100, right.y, { steps: 8 });
        await ghost.waitFor({ state: 'hidden' });
        await page.mouse.up();
        await page.waitForFunction(id => document.querySelector(`#messages [data-stack="${id}"]`)?.getClientRects().length,
          closed.message_id);
        assert.deepEqual(writes.map(command => command.args.through), [null], 'returning inside keeps the closed row swipe');
        assert.equal(await panel.count(), 0);

        await titleCount.click();
        const coverRow = row(popup, cover);
        await assertRowState(coverRow, 'in the feed', 'dossier-open');
        const coverFrom = await start(coverRow);
        const popupBounds = await popup.boundingBox();
        const coverDrop = popupBounds.x + popupBounds.width < width - 220
          ? popupBounds.x + popupBounds.width + 100 : popupBounds.x - 100;
        const hit = await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest('button')?.dataset.openDossier, coverFrom);
        assert.equal(hit, cover.message_id, JSON.stringify({ coverFrom, coverDrop, popupBounds }));
        await dragStart(coverFrom);
        await page.mouse.move(coverDrop, coverFrom.y, { steps: 10 });
        await ghost.waitFor();
        await page.mouse.up();
        const coverWindow = page.locator(`[data-window-cover="${cover.message_id}"]`);
        await coverWindow.getByText('The north room is booked.').waitFor();
        assert.equal(await coverRow.isVisible(), true, 'the desktop popup keeps its row');
        await assertRowState(coverRow, 'in a window', 'dossier-open');
        await coverWindow.locator('.message-window-close').click();
        await assertRowState(coverRow, 'in the feed', 'dossier-open');
        await ghost.waitFor({ state: 'detached' });
      }
      assert.deepEqual(errors, []);
      console.log(label + ': native Dock gestures passed');
    } finally {
      await context.close();
    }
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null });
}
