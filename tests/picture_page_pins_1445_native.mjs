// Run from either checkout for matching before/after frames. Each case owns its fixture.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { Api } from '../web/api.mjs';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine, filter = '.', mode = 'after'] = process.argv.slice(2);
const before = mode === 'before';
const build = pencilBuild(['topic-pins.mjs', 'stack-look.css', 'image-page.mjs', 'notebook-page.mjs']);
const launcher = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE)[engine];
const browser = await launcher.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
const button = (container, name) => container.getByRole('button', { name, exact: true });
const committed = receipt => {
  assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
  return receipt.result;
};

async function check(width, look, label) {
  const phone = width === 390;
  const fixture = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
  const { control, exit, errors } = fixtureControl(fixture);
  const row = { label, mode, version: browser.version(), errors: [], steps: [], writes: [] };
  const path = name => join(out, label + '-' + name);
  let page;
  try {
    const { origin, token, instance_id } = await control({ method: 'ready' });
    const api = new Api(token, (path, init) => fetch(new URL(path, origin),
      { ...init, headers: { ...init.headers, Origin: origin } }));
    const { authority: { authority_id, authority_epoch } } = await api.bootstrap();
    const topic_id = 't1', item_id = 'field-notes';
    const command = async (kind, target, args, expected = {}) => committed(await api.command({
      v: 1, instance_id, operation_id: crypto.randomUUID(), kind, target, args,
      expected: { ...expected, authority: { authority_id, authority_epoch } },
    }));
    const post = async (body, options) => committed(await control({ method: 'agent_message',
      operation_id: crypto.randomUUID(), topic_id, sender: 'person', body, ...options })).message_id;
    const root = await post('A walk along the coast', { whole_topic: true });
    const reply = await post('Meet by the south gate at nine.', { reply_to: root });
    const map = await post('Here is the new route.', { source: 'topic',
      attachments: [{ name: 'Coast trail.png', png: [150, 105] }, { name: 'Overlook.png', png: [96, 84] }] });
    const source = await api.view('source', { source_ref: { kind: 'message', id: map } });
    const attachment_id = source.attachments[0].id;
    const note = { title: 'Field notes', body: '## Birdwatching\n\nBring binoculars for the heron colony.', attachments: [], references: [] };
    await command('memory.create', { item_id, owner_scope: { kind: 'topic', id: topic_id } }, note, { item_revision: 0 });
    const seed = (kind, target) => command('topic_pin.set', { topic_id, ...target }, { kind, pinned: true });
    await seed('dossier', { message_id: root });
    await seed('message', { message_id: reply });
    page = await browser.newPage({ viewport: { width, height: phone ? 844 : 900 }, isMobile: phone, hasTouch: phone,
      colorScheme: look === 'black' ? 'dark' : 'light', reducedMotion: 'reduce' });
    page.setDefaultTimeout(9000);
    // WebKit reports same-origin reads cancelled by a full document change.
    // Keep them in the evidence, and fail all errors outside navigation.
    let navigating = false;
    row.cancelledViews = [];
    page.on('pageerror', e => {
      const line = (e.stack ?? e.message).split('\n')[0];
      if (engine === 'webkit' && navigating && line === 'Fetch API cannot load ' + origin + '/api/view due to access control checks.')
        row.cancelledViews.push(line);
      else row.errors.push(line);
    });
    const commands = [];
    // Do not unload the fixture while a write from the previous step is in flight.
    const finishCommands = async () => {
      while (commands.length) {
        const request = commands.shift();
        const response = await request.response();
        const kind = request.postDataJSON().kind;
        assert.ok(response?.ok(), kind);
        assert.equal(await response.finished(), null, kind);
      }
    };
    page.on('request', r => {
      if (r.method() !== 'POST') return;
      if (r.url() === origin + '/api/command') commands.push(r);
      const request = r.postDataJSON();
      if (request?.kind === 'topic_pin.set') row.writes.push([request.target, request.args]);
    });
    await page.addInitScript(value => localStorage.setItem('theseus-look', value), look);
    const topicURL = origin + '/?topic=t1&message=' + map + '&land=dossier';
    const visit = async url => {
      await finishCommands();
      navigating = true;
      await page.goto(url);
      navigating = false;
      await page.locator('body[data-ready=true]').waitFor();
      assert.equal(await page.locator('html').getAttribute('data-look'), look);
    };
    const press = async target => {
      await target.scrollIntoViewIfNeeded();
      if (phone) await target.tap();
      else await target.click();
    };
    const capture = async name => {
      await page.screenshot({ path: path(name + '.png'), animations: 'disabled' });
      row.steps.push(name);
    };
    const strip = page.locator('#topic-pins'), boxes = strip.locator('.topic-pin-open');
    const picture = button(strip, 'Coast trail.png, Picture'), book = button(strip, 'Field notes, Page');
    const tile = page.locator('.message-card[data-id="' + map + '"] .card-image img').first();
    const sheet = page.locator('.notebook-sheet'), viewer = page.locator('.image-window');
    const menu = page.getByRole('menu');
    const choose = async (label, frame) => {
      await menu.waitFor();
      const first = menu.getByRole('menuitem').first();
      if (frame) await capture(frame);
      if (before) { await page.keyboard.press('Escape'); return; }
      assert.equal(await first.textContent(), label, JSON.stringify(await menu.allTextContents()));
      await press(first);
      await menu.waitFor({ state: 'hidden' });
    };
    const showPicture = async () => {
      await tile.scrollIntoViewIfNeeded();
      if (!phone) return tile.click({ button: 'right' });
      const point = await tile.evaluate(node => {
        const box = node.getBoundingClientRect();
        return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
      });
      if (engine === 'chromium') {
        const cdp = await page.context().newCDPSession(page);
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
        await menu.waitFor();
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        await cdp.detach();
        row.longPress = 'Chromium touch input';
      } else {
        const event = { pointerId: 3, isPrimary: true, pointerType: 'touch', button: 0, clientX: point.x, clientY: point.y };
        await tile.dispatchEvent('pointerdown', { ...event, buttons: 1 });
        await menu.waitFor();
        await tile.dispatchEvent('pointerup', event);
        row.longPress = 'WebKit touch pointer events';
      }
    };
    await visit(topicURL);
    row.build = await verifyPencilBuild(page, build);
    await boxes.nth(1).waitFor();
    await showPicture();
    await choose('Pin to top', 'picture-menu');
    if (before) await seed('picture', { message_id: map, attachment_id });
    else await picture.waitFor();
    await visit(origin + '/?topic=t1&page=' + item_id);
    await sheet.locator('.notebook-menu').waitFor();
    await sheet.locator('.deck-card').first().waitFor();
    await press(sheet.locator('.notebook-menu'));
    await choose('Pin to top', 'page-menu');
    if (before) { await seed('page', { item_id }); await visit(topicURL); }
    else {
      await boxes.nth(3).waitFor({ state: 'attached' });
      await press(sheet.locator('.notebook-sheet-close'));
      await sheet.waitFor({ state: 'hidden' });
    }
    if (!before) await visit(topicURL);
    await boxes.nth(3).waitFor();
    await strip.evaluate(node => node.scrollIntoView({ block: 'center' }));
    // The thumbnail loader inserts its hidden image before the queued read supplies a URL.
    if (!before) await picture.locator('img[src]:not([hidden])').evaluate(img => img.decode());
    row.names = await boxes.evaluateAll(nodes => nodes.map(n => n.getAttribute('aria-label')));
    await capture('list');
    if (before) {
      assert.notEqual(row.names[2], 'Coast trail.png, Picture');
      return;
    }
    assert.deepEqual(row.names.slice(2), ['Coast trail.png, Picture', 'Field notes, Page']);
    assert.match(row.names[0], /Dossier$/);
    assert.match(row.names[1], /Message/);
    for (const target of [book, picture]) {
      assert.equal(await target.getAttribute('aria-expanded'), 'false');
      assert.equal(await target.evaluate(node => node.closest('.topic-pin').getAttribute('data-dimmed')), null);
      assert.equal(await target.locator('.topic-pin-kind').count(), 0);
      assert.equal(await target.locator('[title]').count(), 0);
    }
    assert.equal(await book.locator('.topic-pin-sheet').count(), 1);
    assert.ok(await picture.locator('img').evaluate(img => img.naturalWidth > 0 && img.width <= 64 && img.height <= 64));
    assert.ok(await strip.evaluate(n => n.scrollWidth <= n.clientWidth + 1));
    await book.focus();
    await page.keyboard.press('Enter');
    await press(strip.locator('.topic-pin-page-foot button'));
    await sheet.locator('.notebook-menu').waitFor();
    await sheet.locator('.deck-card').first().waitFor();
    await press(sheet.locator('.notebook-menu'));
    await choose('Unpin');
    await book.waitFor({ state: 'detached' });
    await press(sheet.locator('.notebook-menu'));
    await choose('Pin to top');
    await boxes.nth(3).waitFor({ state: 'attached' });
    await press(sheet.locator('.notebook-sheet-close'));
    await sheet.waitFor({ state: 'hidden' });
    await book.focus();
    await command('memory.revise', { item_id }, { ...note, title: 'Sunday notes' }, { item_revision: 1 });
    let renamed = button(strip, 'Sunday notes, Page');
    await renamed.waitFor();
    assert.ok(await renamed.evaluate(n => document.activeElement === n));
    row.steps.push('opened, toggled and renamed the same page with focus');
    if (!phone) {
      const seen = page.waitForResponse(async response => {
        if (!response.url().endsWith('/api/view') || response.request().postDataJSON().name !== 'topic_pins') return false;
        const summary = await response.json();
        return summary.pins?.some(pin => pin.id === item_id && pin.scope_kind === 'workspace');
      }, { timeout: 9000 });
      await command('memory.move', { item_id }, { owner_scope: { kind: 'workspace', id: 'w1' } }, { item_revision: 2 });
      await seen;
      await command('memory.revise', { item_id }, { ...note, title: 'Outcome notes' }, { item_revision: 3 });
      renamed = button(strip, 'Outcome notes, Page');
      await renamed.waitFor();
      row.steps.push('followed page into outcome and observed subsequent rename');
      await command('memory.delete', { item_id }, { deleted: true }, { item_revision: 4 });
      await renamed.waitFor({ state: 'detached' });
      await command('memory.delete', { item_id }, { deleted: false }, { item_revision: 5 });
      await renamed.waitFor();
      row.steps.push('restored a deleted outcome page pin without reloading');
    }
    await finishCommands();
    navigating = phone;
    await press(picture);
    await press(strip.locator('.topic-pin-picture'));
    if (phone) {
      await page.locator('#image-page img[alt="Coast trail.png"]').waitFor();
      navigating = false;
      const more = button(page, 'Picture actions');
      const notice = page.locator('.image-page-notice');
      const geometry = () => page.locator('#image-page').evaluate(host => {
        const box = selector => {
          const { x, y, width, height } = host.querySelector(selector).getBoundingClientRect();
          return { x, y, width, height };
        };
        return { actions: box('.image-page-actions'), frame: box('.image-page-frame'),
          image: box('.image-page-view img'), count: box('.picture-run-position') };
      });
      const initial = await geometry();
      row.feedback = { initial };
      await capture('viewer');
      for (const [label, message, step] of [['Unpin', 'Unpinned.', 'unpin'], ['Pin to top', 'Pinned to top.', 'pin']]) {
        await press(more);
        await choose(label, 'page-picture-' + step);
        await notice.filter({ hasText: message }).waitFor();
        const bounds = await notice.boundingBox();
        const layout = await geometry();
        row.feedback[step] = { bounds, layout };
        await capture('confirmed-' + step);
        assert.deepEqual(layout, initial);
        assert.equal(bounds.x, initial.frame.x + 12);
        assert.ok(bounds.y >= initial.frame.y && bounds.y < initial.frame.y + 16);
        assert.equal(await notice.evaluate(n => getComputedStyle(n).pointerEvents), 'none');
      }
      await notice.waitFor({ state: 'hidden' });
      assert.deepEqual(await geometry(), initial);
      await visit(topicURL);
      // Returning from the standalone viewer restores the open picture.
      await press(strip.locator('.topic-pin[data-kind=picture] .topic-pin-fold'));
    } else {
      await viewer.locator('.floating-window-body img').waitFor();
      const more = button(viewer, 'More image actions');
      await press(more);
      await choose('Unpin', 'window-unpin');
      await strip.locator('.topic-pin[data-kind=picture]').waitFor({ state: 'detached' });
      await press(more);
      await choose('Pin to top', 'window-pin');
      await picture.waitFor();
      await press(button(viewer, 'Close window'));
      await viewer.waitFor({ state: 'hidden' });
    }
    await renamed.focus();
    await page.keyboard.press('Delete');
    await renamed.waitFor({ state: 'detached' });
    assert.ok(await picture.evaluate(n => n === document.activeElement));
    const destinations = await control({ method: 'navigation_topics', topics: [
      { id: 'inlet', title: 'Inlet' }, { id: 'cove', title: 'Cove' }] });
    destinations.forEach(committed);
    const moved = await command('stack.move', { message_id: map }, { topic_id: 'inlet' },
      { source_topic_id: topic_id, move_revision: source.dossier.move_revision });
    const first = boxes.filter({ hasText: 'Moved to Inlet' });
    await first.waitFor();
    assert.equal(await first.locator('img').count(), 0);
    await command('stack.move', { message_id: map }, { topic_id: 'cove' },
      { source_topic_id: 'inlet', move_revision: moved.move_revision });
    const away = boxes.filter({ hasText: 'Moved to Cove' });
    await away.waitFor();
    assert.equal(await first.count(), 0);
    assert.equal(await away.locator('img').count(), 0);
    row.steps.push('followed a second move from Inlet to Cove');
    await finishCommands();
    navigating = phone;
    await press(away);
    if (phone) {
      await page.locator('#image-page img[alt="Coast trail.png"]').waitFor();
      navigating = false;
      await visit(origin + '/?topic=t1');
    } else {
      await viewer.locator('.floating-window-body img').waitFor();
      await press(button(viewer, 'Close window'));
    }
    const remove = away.locator('..').locator('.topic-pin-remove');
    if (!phone) await away.hover();
    await press(remove);
    await away.waitFor({ state: 'detached' });
    row.steps.push('Delete, move, reopen and remove');
    assert.equal(await boxes.count(), 2);
    if (!phone && engine === 'chromium') {
      // The automation defaults keep every tab focused. Let Chromium report
      // actual tab focus so returning to the topic exercises a browser event.
      await visit(origin + '/?topic=cove&message=' + map + '&land=dossier');
      await tile.waitFor();
      const session = await page.context().newCDPSession(page);
      await session.send('Emulation.setFocusEmulationEnabled', { enabled: false });
      assert.equal(await boxes.count(), 0);
      const opened = page.context().waitForEvent('page', { timeout: 9000 });
      await tile.click({ button: 'middle' });
      const tab = await opened;
      try {
        tab.on('pageerror', error => row.errors.push(error.message));
        await tab.locator('#image-page img[alt="Coast trail.png"]').waitFor();
        for (const [label, message, pinned] of [['Pin to top', 'Pinned to top.', true], ['Unpin', 'Unpinned.', false]]) {
          await tab.bringToFront();
          await page.waitForFunction(() => !document.hasFocus());
          await button(tab, 'Picture actions').click();
          await tab.getByRole('menuitem', { name: label, exact: true }).click();
          await tab.locator('.image-page-notice').filter({ hasText: message }).waitFor();
          await page.bringToFront();
          await page.waitForFunction(() => document.hasFocus());
          await picture.waitFor({ state: pinned ? 'visible' : 'detached' });
          await showPicture();
          await menu.waitFor();
          assert.equal(await menu.getByRole('menuitem').first().textContent(), pinned ? 'Unpin' : 'Pin to top');
          await page.keyboard.press('Escape');
          await menu.waitFor({ state: 'hidden' });
        }
        row.steps.push('separate tab toggled the only pin and updated the card menu');
      } finally { await tab.close(); await session.detach(); }
    }
    await finishCommands();
    assert.deepEqual(row.errors, []);
    assert.deepEqual(row.writes.slice(0, 2), [
      [{ topic_id, message_id: map, attachment_id }, { kind: 'picture', pinned: true }],
      [{ topic_id, item_id }, { kind: 'page', pinned: true }],
    ]);
  } catch (error) {
    await page?.screenshot({ path: path('failure.png') }).catch(() => {});
    row.error = String(error);
    throw error;
  } finally {
    await writeFile(path('result.json'), JSON.stringify(row, null, 2));
    await page?.close();
    fixture.stdin.end();
    assert.deepEqual(await exit, { code: 0, signal: null }, errors());
  }
}

try {
  await mkdir(out, { recursive: true });
  for (const width of [1280, 390]) for (const look of ['black', 'paper']) {
    const label = [engine, width, look].join('-');
    if (!new RegExp(filter).test(label)) continue;
    await check(width, look, label);
    console.log(label, mode, 'passed');
  }
} finally { await browser.close(); }
