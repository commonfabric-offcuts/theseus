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
  const { origin, token, actor, agent } = await control({ method: 'ready' });
  const headers = { Authorization: `Bearer ${token}`, Origin: origin, 'Content-Type': 'application/json' };
  const bootstrap = await (await fetch(`${origin}/api/bootstrap`, { headers })).json();
  const { authority_id, authority_epoch } = bootstrap.authority;
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const [width, colorScheme] of [[1280, 'light'], [390, 'dark']]) {
    const phone = width === 390, topic_id = `kept-row-${width}`, label = `${width}-${colorScheme}`;
    const context = await browser.newContext({ viewport: { width, height: 860 }, colorScheme,
      hasTouch: phone, isMobile: phone, reducedMotion: phone ? 'reduce' : 'no-preference' });
    const page = await context.newPage();
    const errors = [], writes = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('request', request => {
      if (new URL(request.url()).pathname === '/api/command') writes.push(request.postDataJSON());
    });
    page.setDefaultTimeout(8500);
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
    const act = (message_id, kind, args) => commit({ method: 'stack_act', sender: actor, message_id, kind, args });
    const kept = await post('Creek crossing', { join: true });
    const dossierTitle = 'Survey notes for the creek crossing and the western ridge with its shelter';
    await act(kept.message_id, 'stack.name', { name: dossierTitle });
    const reply = await post('Check the crossing this morning.', { reply_to: kept.message_id,
      reply_without_quote: 'Additional field detail.' });
    const ordinary = await post('Weather log');
    await act(ordinary.message_id, 'stack.name', { name: 'Weather log' });
    await act(ordinary.message_id, 'message.star', { starred: true });
    await post('A clear morning.', { reply_to: ordinary.message_id, reply_without_quote: 'A fixture update.' });
    const revealed = await post('Check the western trail');
    await act(revealed.message_id, 'stack.name', { name: 'Western trail' });
    await act(revealed.message_id, 'message.star', { starred: true });
    const trailReply = await post('The path is open.', { reply_to: revealed.message_id,
      reply_without_quote: 'A fixture update.' });
    await act(revealed.message_id, 'stack.aside', { through: trailReply.seq, clear_new: true });
    const retracted = await post('Previous crossing report', { sender: actor });
    const retractedReply = await post('The report remains available in this reply.', { reply_to: retracted.message_id,
      reply_without_quote: 'The report was replaced.' });
    const retract = await fetch(`${origin}/api/command`, { method: 'POST', headers, body: JSON.stringify({
      v: 1, instance_id: bootstrap.instance_id, operation_id: `${topic_id}-retract`, kind: 'message.retract',
      target: { message_id: retracted.message_id }, args: {}, expected: { authority: { authority_id, authority_epoch } },
    }) });
    const receipt = await retract.json();
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
    await act(retractedReply.message_id, 'message.star', { starred: true });
    await act(retracted.message_id, 'stack.aside', { through: retractedReply.seq, clear_new: true });
    await act(kept.message_id, 'message.star', { starred: true });
    await act(reply.message_id, 'message.star', { starred: true });
    await act(kept.message_id, 'stack.aside', { through: reply.seq, clear_new: true });
    await page.goto(`${origin}/?topic=${topic_id}`);
    await page.locator('body[data-ready=true]').waitFor();
    const popup = page.locator('#open-dossiers-popup');
    await press(page.locator('#open-dossiers-count'));
    const keptRow = popup.locator(`button[data-open-dossier="${kept.message_id}"]`);
    const plain = popup.locator(`button[data-open-dossier="${ordinary.message_id}"]`);
    const toast = page.locator('.kept-dossier-toast');
    const menu = page.getByRole('menu', { name: 'Kept dossier', exact: true });
    const openMenu = async () => {
      if (phone) await keptRow.press('Shift+F10');
      else await keptRow.click({ button: 'right' });
      await menu.waitFor();
    };
    const flash = () => keptRow.evaluate(button => button.getAnimations().some(animation => animation.id === 'kept-row'));
    await keptRow.waitFor();
    assert.match(await keptRow.getAttribute('aria-label'), /starred, .*closed$/);
    assert.match(await keptRow.locator('.open-dossier-detail').textContent(), /^closed(?: · |$)/);
    assert.match(await plain.getAttribute('aria-label'), /, in the feed$/);
    assert.equal(await keptRow.locator('.open-dossier-mark path').getAttribute('fill'), 'currentColor');
    assert.equal(await plain.locator('.open-dossier-mark path').getAttribute('fill'), 'none');
    await snap('kept-row');

    await keptRow.press('Meta+ArrowRight');
    assert.equal(await flash(), false, 'Archive is already recorded for this starred row');
    if (!phone) {
      await keptRow.hover();
      await page.mouse.wheel(-110, 0);
      await page.waitForFunction(id => {
        const row = document.querySelector(`#open-dossiers-popup [data-open-dossier="${id}"]`);
        return row?.getAnimations().some(animation => animation.id === 'kept-row' && animation.currentTime < 180);
      }, kept.message_id);
      const box = await keptRow.boundingBox();
      await page.mouse.move(box.x + 15, box.y + box.height / 2);
      await page.mouse.down();
      await page.mouse.move(box.x + 50, box.y + box.height / 2, { steps: 4 });
      await page.mouse.up();
      assert.equal(await popup.isVisible(), true, 'a short recognized drag does not activate the row');
      await page.mouse.move(box.x + 15, box.y + box.height / 2);
      await page.mouse.down();
      await page.mouse.move(box.x + 120, box.y + box.height / 2, { steps: 8 });
      await page.mouse.up();
      assert.equal(await flash(), true);
    }
    assert.equal(writes.filter(request => request.kind === 'stack.aside').length, 0);
    assert.equal(await popup.isVisible(), true);

    await openMenu();
    assert.deepEqual(await menu.getByRole('menuitem').allTextContents(),
      ['Back to the feed', 'Unstar', 'Tags…', 'Copy link', 'Move to Trash⌘⌫']);
    await snap('kept-menu');
    await page.keyboard.press('Escape');
    assert.equal(await keptRow.evaluate(button => document.activeElement === button), true);
    await openMenu();
    await press(menu.getByRole('menuitem', { name: 'Unstar' }));
    const status = toast.getByRole('status', { name: `Unstarred and archived “${dossierTitle}”` });
    await status.waitFor();
    assert.equal(await status.textContent(), `Unstarred and archived “${dossierTitle.slice(0, 39).trimEnd()}…”`);
    assert.ok(await status.evaluate(node => {
      const title = node.querySelector('.dossier-notice-title');
      const tail = document.createRange();
      tail.selectNode(node.lastChild);
      return title.getBoundingClientRect().width > 0 &&
        tail.getBoundingClientRect().right <= node.getBoundingClientRect().right + 1;
    }), 'the title and Archive destination fit inside the notice');
    assert.equal(await toast.getByRole('button', { name: 'Undo ⌘Z' }).isVisible(), true);
    await snap('unstar');
    await keptRow.waitFor({ state: 'detached' });
    assert.equal(writes.filter(request => request.kind === 'message.star' && request.args.starred === false).length, 2);
    await press(toast.getByRole('button', { name: 'Undo ⌘Z' }));
    await keptRow.waitFor();
    assert.equal(writes.filter(request => request.kind === 'message.star' && request.args.starred === true).length, 2);
    assert.equal(writes.filter(request => request.kind === 'stack.aside').length, 0);
    const retractedRow = popup.locator(`button[data-open-dossier="${retracted.message_id}"][data-kept]`);
    await retractedRow.press('Shift+F10');
    await menu.getByRole('menuitem', { name: 'Back to the feed' }).waitFor();
    const broughtBack = page.waitForResponse(response => new URL(response.url()).pathname === '/api/command' &&
      response.request().postDataJSON().kind === 'stack.aside');
    await press(menu.getByRole('menuitem', { name: 'Back to the feed' }));
    const received = await (await broughtBack).json();
    assert.equal(received.status, 'committed', JSON.stringify(received));
    assert.equal(writes.filter(request => request.kind === 'stack.aside').at(-1).target.message_id, retracted.message_id);

    const sectionFor = (dossier, tab = page) => tab.locator(`#messages .reply-stack[data-stack="${dossier.message_id}"]`);
    const position = async dossier => (await control({ method: 'agent_view', actor, name: 'topic_messages',
      args: { topic_id, message_ids: [dossier.message_id] } })).items[0].stack_position;
    const unstarCard = async dossier => {
      const section = sectionFor(dossier);
      await section.waitFor();
      const saved = await position(dossier);
      const index = () => section.evaluate(el => [...el.parentElement.children].indexOf(el));
      const before = await index();
      const star = section.locator('.stack-star');
      await press(star);
      const cardStar = section.locator(`.message-card[data-id="${dossier.message_id}"] > .message-author .card-star`);
      const [response] = await Promise.all([page.waitForResponse(response => {
        if (new URL(response.url()).pathname !== '/api/command') return false;
        const command = response.request().postDataJSON();
        return command.kind === 'message.star' && command.target.message_id === dossier.message_id;
      }), press(cardStar)]);
      const result = await response.json();
      assert.equal(result.status, 'committed', JSON.stringify(result));
      assert.equal(result.result.starred, false);
      await star.and(section.getByRole('button', { name: 'Star this dossier', exact: true })).waitFor();
      await page.locator('#stack-said').filter({ hasText: 'Star taken off' }).waitFor({ state: 'attached' });
      assert.equal(await index(), before, 'the dossier stays at the same feed position');
      assert.equal(await toast.count(), 0, 'a dossier still in the feed does not announce Archive');
      const after = await position(dossier);
      assert.equal(after.aside_revision, saved.aside_revision);
      assert.equal(after.below, saved.below);
    };
    await page.keyboard.press('Escape');
    await unstarCard(ordinary);
    await sectionFor(revealed).waitFor({ state: 'hidden' });
    if (phone) await press(page.locator('#rail-open'));
    const disclosure = page.getByRole('button', { name: 'Open topics in Isolated wiring', exact: true });
    if (await disclosure.isVisible()) await press(disclosure);
    await press(page.locator(`#outline .ol-dossier[data-dossier-id="${revealed.message_id}"]`));
    await unstarCard(revealed);
    await press(sectionFor(revealed).locator('.stack-star'));
    await page.locator('#stack-said').filter({ hasText: 'Starred, for you only' }).waitFor({ state: 'attached' });
    await press(page.locator('#open-dossiers-count'));
    const revealedRow = popup.locator(`button[data-open-dossier="${revealed.message_id}"][data-kept]`);
    await revealedRow.press('Shift+F10');
    await press(menu.getByRole('menuitem', { name: 'Unstar' }));
    await toast.getByRole('status', { name: 'Unstarred “Western trail”' }).waitFor();
    await sectionFor(revealed).waitFor();
    await snap('revealed-unstarred');
    const fresh = await context.newPage();
    fresh.on('pageerror', error => errors.push(error.message));
    await fresh.goto(`${origin}/?topic=${topic_id}`);
    await fresh.locator('body[data-ready=true]').waitFor();
    await sectionFor(ordinary, fresh).waitFor();
    await sectionFor(revealed, fresh).waitFor({ state: 'hidden' });
    await fresh.close();
    assert.deepEqual(errors, []);
    await context.close();
    console.log(`${engine} ${label}: kept row, multi-star Undo, and Unstar in the feed and after an archive reveal passed.`);
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null });
}
