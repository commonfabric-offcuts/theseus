import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [out, engine = 'chromium', scope = 'all'] = process.argv.slice(2);
const closeMatrix = scope === 'close-controls';
const matrix = closeMatrix
  ? ['light', 'dark'].flatMap(scheme => ['bookends', 'paper', 'black'].map(look =>
    [engine === 'webkit' ? 390 : 1280, scheme, look]))
  : [[1280, 'light', 'bookends'], [390, 'dark', 'bookends']];
const titleClose = 'Close · stays in Dossiers';
const cardClose = 'Close · stays in Dossiers';
await mkdir(out, { recursive: true });
const { [engine]: browserType } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit } = fixtureControl(fixture);
let browser;
try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const [width, colorScheme, look] of matrix) {
    const phone = width === 390, label = `${width}-${colorScheme}-${look}`, topic_id = `menu-words-${label}`;
    const page = await browser.newPage({ viewport: { width, height: 860 }, colorScheme,
      hasTouch: phone, isMobile: phone, reducedMotion: 'reduce' });
    if (look !== 'bookends') await page.addInitScript(value => localStorage.setItem('theseus-look', value), look);
    const errors = [], writes = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('request', request => {
      if (new URL(request.url()).pathname === '/api/command') writes.push(request.postDataJSON());
    });
    const press = locator => phone ? locator.tap() : locator.click();
    const snap = name => page.screenshot({ path: join(out, `${label}-${name}.png`) });
    await control({ method: 'navigation_topics', topics: [{ id: topic_id, title: 'Field notes' }] });
    let counter = 0;
    const commit = async request => {
      const receipt = await control({ ...request, operation_id: `${topic_id}-${++counter}` });
      assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
      return receipt.result;
    };
    const post = (body, extra = {}) => commit({ method: 'agent_message', topic_id, sender: agent, source: 'topic',
      body, read: true, divergence_reason: 'A separate test dossier.', ...extra });
    const a = await post('Creek crossing', { join: true });
    const reply = await post('The crossing is clear.', { reply_to: a.message_id, reply_without_quote: 'Additional field detail.' });
    const b = await post('North trail');
    const trailReply = await post('The north trail is marked.', { reply_to: b.message_id, reply_without_quote: 'Additional field detail.' });
    const c = await post('Survey notes');
    const d = await post('Weather reports');
    const weatherReply = await post('The rain has stopped.', { reply_to: d.message_id, reply_without_quote: 'Additional field detail.' });
    await commit({ method: 'stack_act', sender: actor, message_id: reply.message_id,
      kind: 'message.star', args: { starred: true } });
    await page.goto(`${origin}/?topic=${topic_id}`);
    await page.locator('body[data-ready=true]').waitFor();
    assert.equal(await page.locator('html').getAttribute('data-look'), look === 'bookends' ? null : look);
    page.setDefaultTimeout(8500);
    const section = dossier => page.locator(`#messages .reply-stack[data-stack="${dossier.message_id}"]`);
    const menu = page.getByRole('menu', { name: 'This dossier', exact: true });
    const messageMenu = page.getByRole('menu', { name: 'This message', exact: true });
    const menuFor = async dossier => {
      const anchor = section(dossier);
      if (phone) {
        await anchor.locator('.stack-who').first().tap();
        await anchor.locator('.stack-tools [data-tool=menu]').tap();
      } else {
        await anchor.locator('.stack-head').first().click({ button: 'right' });
      }
      await menu.waitFor();
    };
    const keptTool = section(a).locator('[data-tool=keep]');
    assert.equal(await keptTool.getAttribute('aria-label'), titleClose);
    assert.equal(await keptTool.getAttribute('title'), null);
    const assertCloseGlyph = async control => {
      const glyph = control.locator('svg[data-glyph=close]');
      assert.equal(await glyph.getAttribute('viewBox'), '0 0 24 24');
      assert.equal(await glyph.getAttribute('aria-hidden'), 'true');
      const path = glyph.locator('path');
      assert.equal(await path.getAttribute('d'), 'M7 7l10 10M17 7L7 17');
      assert.equal(await path.getAttribute('stroke-width'), '1.8');
      assert.equal(await path.getAttribute('stroke-linecap'), 'round');
    };
    await assertCloseGlyph(keptTool);
    if (!phone) {
      const tools = section(a).locator(':scope > .stack-tools');
      const more = tools.locator('[data-tool=menu]');
      await section(a).locator('.stack-head').first().hover();
      await more.focus();
      assert.equal(await keptTool.evaluate(button => button.parentElement.lastElementChild === button), true);
      await page.keyboard.press('Tab');
      assert.equal(await keptTool.evaluate(button => document.activeElement === button), true);
      await page.keyboard.press('ArrowLeft');
      assert.equal(await more.evaluate(button => document.activeElement === button), true);
      await page.keyboard.press('ArrowRight');
      assert.equal(await keptTool.evaluate(button => document.activeElement === button), true);
      await snap('close-button');
    }
    await menuFor(a);
    const keep = menu.locator('[data-menu-key=keep-dossier]');
    await keep.waitFor();
    assert.equal(await keep.getAttribute('data-menu-label'), 'Close · stays in Dossiers');
    await assertCloseGlyph(keep);
    const archive = menu.locator('[data-menu-key=aside]');
    assert.equal(await archive.getAttribute('data-menu-label'), 'Archive dossier');
    assert.equal(await keep.getAttribute('data-menu-keys'), '⌘→');
    assert.equal(await archive.getAttribute('data-menu-keys'), '⌃⌘→');
    assert.equal(await section(a).locator('.stack-tools [aria-label="Archive"]').count(), 1);
    const trash = menu.getByRole('menuitem', { name: 'Move to Trash', exact: true });
    await trash.waitFor();
    assert.equal(await trash.getAttribute('data-menu-keys'), '⌘⌫');
    await snap('close-menu');
    await page.keyboard.press('Escape');

    if (closeMatrix) {
      await page.goto(`${origin}/?topic=${topic_id}&message=${reply.message_id}`);
      await press(page.locator('#reader-menu'));
      await messageMenu.locator('[data-menu-key="star"]').waitFor();
      assert.equal(await messageMenu.locator('[data-menu-key="keep-dossier"], [data-menu-key="aside"]').count(), 0);
      await snap('starred-message-menu');
      await page.keyboard.press('Escape');
      await press(page.locator('#reader-close'));
    }

    const changed = (dossier, predicate) => page.waitForResponse(response => {
      if (new URL(response.url()).pathname !== '/api/command') return false;
      const command = response.request().postDataJSON();
      return command.kind === 'stack.aside' && command.target.message_id === dossier.message_id &&
        predicate(command.args);
    });
    const keepOnPage = async trigger => {
      const response = changed(d, args => args.keep === true && Number.isSafeInteger(args.through));
      await trigger();
      assert.equal((await (await response).json()).status, 'committed');
      await section(d).waitFor({ state: 'hidden' });
      assert.equal(await page.locator('#stack-said').textContent(), 'Closed');
    };
    const backToFeed = async () => {
      const id = d.message_id, selector = `[data-open-dossier="${id}"][data-kept]`;
      const railRow = page.locator(`#things ${selector}`);
      const popupRow = page.locator(`#open-dossiers-popup ${selector}`);
      if (!await railRow.isVisible() && !await popupRow.isVisible())
        await press(page.locator('#open-dossiers-count'));
      const keptRow = await railRow.isVisible() ? railRow : popupRow;
      await keptRow.waitFor();
      assert.equal(await keptRow.locator('..').locator('[data-open-dossier-back]').count(), 0);
      if (phone) assert.ok((await keptRow.boundingBox()).height >= 44);
      await snap('kept-row');
      const response = changed(d, args => args.through === null);
      await press(keptRow);
      assert.equal((await (await response).json()).status, 'committed');
      await section(d).waitFor();
      await keptRow.waitFor({ state: 'hidden' });
    };
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.evaluate(() => {
      const animate = Element.prototype.animate;
      window.keepMotion = [];
      Element.prototype.animate = function (frames, options) {
        if (this.matches('.reply-stack') && Array.isArray(frames))
          window.keepMotion.push({ frames, duration: options?.duration, delay: options?.delay, ghost: this.inert });
        return animate.call(this, frames, options);
      };
    });
    await keepOnPage(async () => {
      if (phone) { await menuFor(d); await press(keep); }
      else {
        const tool = section(d).locator('[data-tool=keep]');
        await tool.focus();
        await tool.press('Space');
      }
    });
    const motion = await page.evaluate(() => window.keepMotion);
    const departures = motion.filter(entry => entry.ghost);
    if (!phone) assert.equal(departures.length, 1, 'the desktop Close flies to its rail row');
    assert.ok(departures.every(entry => entry.duration === 440 &&
      entry.frames[0].opacity === 1 && entry.frames.at(-1).opacity === .35), 'Close uses the archive flight when its destination is visible');
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await backToFeed();

    const member = section(d).locator(`.message-card[data-id="${weatherReply.message_id}"]`);
    const lightMember = async () => {
      if (phone) return member.locator('.message-author').tap();
      // Returning from the Dock focuses the dossier. Move focus into
      // the message before asking its toolbar to follow the pointer.
      await member.focus();
      await member.hover({ position: { x: 22, y: 14 } });
    };
    await lightMember();
    const barKeep = page.getByRole('toolbar', { name: 'This message' })
      .getByRole('button', { name: cardClose, exact: true });
    await barKeep.waitFor();
    assert.equal(await barKeep.getAttribute('title'), null);
    assert.equal(await barKeep.evaluate(button => button.parentElement.lastElementChild === button &&
      button.previousElementSibling.dataset.act === 'more'), true);
    await assertCloseGlyph(barKeep);
    await snap('close-hover-bar');
    await keepOnPage(() => press(barKeep));
    await backToFeed();
    await lightMember();
    await keepOnPage(() => press(barKeep));
    await page.keyboard.press('Meta+z');
    await section(d).waitFor();

    const closeReceipt = changed(b, args => args.keep === true && args.clear_new !== true && Number.isSafeInteger(args.through));
    await section(b).locator('.message-card:visible').first().press('Meta+ArrowRight');
    assert.equal((await (await closeReceipt).json()).status, 'committed');
    await section(b).waitFor({ state: 'hidden' });
    await page.keyboard.press('Meta+z');
    await section(b).waitFor();
    assert.deepEqual(errors, []);
    console.log(`${engine} ${label}: Close controls, return to feed, Undo, and the Close shortcut passed.`);
    if (scope === 'keep-controls' || closeMatrix) { await page.close(); continue; }

    // Keep the original projections in place until both loaded star transitions are checked.
    const savedPositions = await control({ method: 'agent_view', actor, name: 'stack_positions',
      args: { topic_id, message_ids: [a, reply, b, trailReply, c].map(each => each.message_id) } });
    const preservePositions = route => {
      const read = route.request().method() === 'POST' && route.request().postDataJSON();
      if (read?.name !== 'stack_positions') return route.continue();
      const items = savedPositions.items.filter(each => read.args.message_ids.includes(each.message_id));
      return route.fulfill({ json: { ...savedPositions, items } });
    };
    await page.route('**/api/view', preservePositions);
    for (const [dossier, message, starred] of [
      [a, reply, false],
      [b, trailReply, true],
      [a, reply, true],
      [b, trailReply, false],
    ]) {
      const stack = section(dossier);
      const card = stack.locator(`.message-card[data-id="${message.message_id}"]`);
      if (!await card.isVisible()) {
        const toggle = stack.locator(':scope > .stack-toggle');
        await press(toggle);
      }
      if (phone) await card.locator('.message-author').tap();
      else await card.hover();
      const star = card.locator('.card-star');
      await star.waitFor();
      const receipt = page.waitForResponse(response => {
        const request = response.request();
        if (new URL(request.url()).pathname !== '/api/command') return false;
        const command = request.postDataJSON();
        return command.kind === 'message.star' && command.target.message_id === message.message_id &&
          command.args.starred === starred;
      });
      await press(star);
      assert.equal((await (await receipt).json()).status, 'committed');
      const titleTool = stack.locator(`[data-tool=keep][aria-label="${titleClose}"]`);
      await titleTool.waitFor({ state: 'attached' });
      await assertCloseGlyph(titleTool);
      await menuFor(dossier);
      const choice = menu.locator('[data-menu-key=aside]');
      assert.equal(await choice.getAttribute('data-menu-label'), 'Archive dossier');
      assert.equal(await choice.locator('svg').getAttribute('data-glyph'), 'archive');
      await page.keyboard.press('Escape');
    }
    await page.unrouteAll({ behavior: 'wait' });

    if (phone) await press(page.locator('#things-open'));
    const rail = page.locator('#things');
    const row = dossier => rail.locator(`button[data-open-dossier="${dossier.message_id}"]`);
    await row(a).click({ modifiers: ['Meta', 'Shift'] });
    await row(b).press('Space');
    await row(c).press('Space');
    await row(c).press('Shift+F10');
    const setMenu = page.getByRole('menu', { name: '3 dossiers selected', exact: true });
    const choice = setMenu.getByRole('menuitem', { name: 'Archive 2, close 1', exact: true });
    await choice.waitFor();
    await setMenu.getByRole('menuitem', { name: 'Move 3 to Trash', exact: true }).waitFor();
    await snap('mixed-set-menu');
    await press(choice);
    await page.getByText('Changed 3 dossiers.', { exact: true }).waitFor();
    const batches = writes.filter(request => request.kind === 'stack.batch');
    assert.equal(batches.length, 1);
    assert.equal(batches[0].args.act, 'stack.aside');
    assert.equal(batches[0].args.clear_new, true);
    assert.equal(batches[0].args.targets.length, 3);
    await row(a).waitFor();
    await row(b).waitFor({ state: 'detached' });
    assert.equal(await row(a).getAttribute('data-kept'), '');

    const undo = page.getByRole('button', { name: 'Undo', exact: true }).last();
    await press(undo);
    await page.getByText('Put back the dossier set.', { exact: true }).waitFor();
    if (phone && await page.locator('#things-close').isVisible()) await press(page.locator('#things-close'));
    const returned = section(b);
    await returned.waitFor();
    const head = returned.locator('.message-card:visible').first();
    const receipt = page.waitForResponse(response => new URL(response.url()).pathname === '/api/command' &&
      response.request().postDataJSON().kind === 'stack.trash');
    await head.press('Meta+Backspace');
    assert.equal((await (await receipt).json()).status, 'committed');
    await returned.waitFor({ state: 'hidden' });
    assert.equal(writes.filter(request => request.kind === 'stack.trash').at(-1)?.target.message_id, b.message_id);
    assert.deepEqual(errors, []);
    await page.close();
    console.log(`${engine} ${label}: both live star transitions, mixed Archive and one batch, plus Trash shortcut passed.`);
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null });
}
