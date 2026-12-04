import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [out, engine = 'chromium'] = process.argv.slice(2);
await mkdir(out, { recursive: true });
const { [engine]: browserType } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit } = fixtureControl(fixture);
let browser;
try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const [width, colorScheme] of [[1280, 'light'], [390, 'dark']]) {
    const phone = width === 390, topic_id = `menu-words-${width}`, label = `${width}-${colorScheme}`;
    const page = await browser.newPage({ viewport: { width, height: 860 }, colorScheme,
      hasTouch: phone, isMobile: phone, reducedMotion: 'reduce' });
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
    await commit({ method: 'stack_act', sender: actor, message_id: reply.message_id,
      kind: 'message.star', args: { starred: true } });
    await page.goto(`${origin}/?topic=${topic_id}`);
    await page.locator('body[data-ready=true]').waitFor();
    page.setDefaultTimeout(8500);
    const section = dossier => page.locator(`#messages .reply-stack[data-stack="${dossier.message_id}"]`);
    const menu = page.getByRole('menu', { name: 'This message', exact: true });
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
    const keptTool = section(a).locator('[data-tool=aside]');
    assert.equal(await keptTool.getAttribute('aria-label'), 'Keep in Open dossiers');
    assert.equal(await keptTool.getAttribute('title'), 'Keep in Open dossiers');
    assert.equal(await keptTool.locator('svg').getAttribute('data-glyph'), 'dossier');
    if (!phone) {
      await keptTool.focus();
      await snap('keep-button');
    }
    await menuFor(a);
    const keep = phone
      ? menu.locator('.palette-rows').getByRole('menuitem', { name: 'Keep in Open dossiers', exact: true })
      : menu.getByRole('menuitemcheckbox', { name: 'Keep in Open dossiers ⌘→', exact: true });
    await keep.waitFor();
    assert.equal(await keep.getAttribute('data-menu-keys'), '⌘→');
    if (phone) await keep.locator('.menu-keys').getByText('⌘→', { exact: true }).waitFor();
    assert.equal(await menu.getByRole('menuitemcheckbox', { name: 'Archive ⌘→', exact: true }).count(), 0);
    const trash = menu.getByRole('menuitem', { name: 'Move to Trash', exact: true });
    await trash.waitFor();
    assert.equal(await trash.getAttribute('data-menu-keys'), '⌘⌫');
    await snap('keep-menu');
    await page.keyboard.press('Escape');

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
    for (const [dossier, message, starred, words, glyph] of [
      [a, reply, false, 'Archive', 'archive'],
      [b, trailReply, true, 'Keep in Open dossiers', 'dossier'],
      [a, reply, true, 'Keep in Open dossiers', 'dossier'],
      [b, trailReply, false, 'Archive', 'archive'],
    ]) {
      const stack = section(dossier);
      const star = stack.locator(`[data-id="${message.message_id}"] .card-star`);
      await star.evaluate(button => button.closest('.message-card').focus());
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
      const titleTool = stack.locator(`[data-tool=aside][aria-label="${words}"]`);
      await titleTool.waitFor({ state: 'attached' });
      assert.equal(await titleTool.locator('svg').getAttribute('data-glyph'), glyph);
      await menuFor(dossier);
      const choice = menu.locator('[data-menu-key=aside]');
      assert.equal(await choice.getAttribute('data-menu-label'), words);
      assert.equal(await choice.locator('svg').getAttribute('data-glyph'), glyph);
      await page.keyboard.press('Escape');
    }
    await page.unrouteAll({ behavior: 'wait' });

    if (phone) await press(page.locator('#things-open'));
    const rail = page.locator('#things');
    const row = dossier => rail.locator(`button[data-open-dossier="${dossier.message_id}"]`);
    await row(a).click({ modifiers: ['Shift'] });
    await row(b).click({ modifiers: ['Meta'] });
    await row(c).click({ modifiers: ['Meta'] });
    await row(c).press('Shift+F10');
    const setMenu = page.getByRole('menu', { name: '3 dossiers selected', exact: true });
    const choice = setMenu.getByRole('menuitem', { name: 'Archive 2, keep 1', exact: true });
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
