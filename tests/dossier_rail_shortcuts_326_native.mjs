import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [out, engine = 'chromium'] = process.argv.slice(2);
assert.ok(out && ['chromium', 'webkit'].includes(engine));
await mkdir(out, { recursive: true });
const { [engine]: browserType } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit } = fixtureControl(fixture);
let browser;
try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const width of [1280, 390]) for (const colorScheme of ['light', 'dark']) for (const look of ['', 'paper', 'black']) {
    const phone = width === 390, label = `${width}-${colorScheme}-${look || 'bookends'}`;
    const topic_id = `rail-shortcuts-${label}`;
    const page = await browser.newPage({ viewport: { width, height: 860 }, colorScheme,
      hasTouch: phone, isMobile: phone, reducedMotion: phone ? 'reduce' : 'no-preference' });
    page.setDefaultTimeout(12000);
    await page.addInitScript(value => localStorage.setItem('theseus-look', value), look);
    await control({ method: 'navigation_topics', topics: [{ id: topic_id, title: 'Survey desk' }] });
    let serial = 0;
    const commit = async request => {
      const receipt = await control({ topic_id, ...request, operation_id: `${topic_id}-${++serial}` });
      assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
      return receipt.result;
    };
    const post = (body, extra = {}) => commit({ method: 'agent_message', topic_id, sender: agent, source: 'topic',
      body, read: true, divergence_reason: 'An independent test dossier.', ...extra });
    const creek = await post('Creek crossing', { join: true });
    const trashName = 'Survey notes for the creek crossing and the western ridge with its shelter';
    await commit({ method: 'stack_act', sender: actor, kind: 'stack.name',
      message_id: creek.message_id, args: { name: trashName } });
    const trail = await post('North trail');
    const marker = await post('Survey marker');
    const kept = await post('Kept map');
    const filed = await post('Filed map');
    const tagged = await post('Tagged route');
    await commit({ method: 'stack_act', sender: actor, message_id: kept.message_id,
      kind: 'message.star', args: { starred: true } });
    await commit({ method: 'stack_act', sender: actor, message_id: kept.message_id,
      kind: 'stack.aside', args: { through: kept.seq, clear_new: true } });
    await commit({ method: 'stack_act', sender: actor, message_id: filed.message_id,
      kind: 'stack.aside', args: { through: filed.seq, clear_new: true } });
    await commit({ method: 'stack_act', sender: actor, message_id: tagged.message_id,
      kind: 'stack.tag', args: { name: 'Trail', applied: true } });
    const writes = [];
    page.on('request', request => {
      if (new URL(request.url()).pathname === '/api/command') writes.push(request.postDataJSON());
    });
    const after = async (act, kind = 'stack.batch') => {
      const receipt = page.waitForResponse(response => new URL(response.url()).pathname === '/api/command' &&
        response.request().postDataJSON()?.kind === kind);
      await act();
      const response = await receipt;
      return { envelope: response.request().postDataJSON(), receipt: await response.json() };
    };
    await page.goto(`${origin}/?topic=${topic_id}`);
    await page.locator('body[data-ready=true]').waitFor();
    assert.equal(await page.locator('html').getAttribute('data-look'), look || null);
    const markerCard = page.locator(`#messages .message-card[data-id="${marker.message_id}"]`);
    const feedClose = await after(() => markerCard.press('Meta+ArrowRight'), 'stack.aside');
    assert.equal(feedClose.receipt.status, 'committed');
    assert.equal(feedClose.envelope.target.message_id, marker.message_id);
    assert.equal(feedClose.envelope.args.keep, true);
    await markerCard.waitFor({ state: 'hidden' });
    if (phone) await page.locator('#things-open').tap();
    const rail = page.locator('#things');
    const section = rail.locator('.things-sec[data-key=dossiers]');
    const row = dossier => rail.locator(`button[data-open-dossier="${dossier.message_id}"]`);
    const notice = page.locator('.toast-tray > .dossier-set-notice');
    const toast = page.locator('.kept-dossier-toast');
    const press = locator => phone ? locator.tap() : locator.click();
    const capture = name => page.screenshot({ path: join(out, `${label}-${name}.png`), animations: 'disabled' });
    const undo = async (act, words = 'Put back the dossier set.') => {
      const { receipt } = await after(act, 'stack.batch_undo');
      assert.equal(receipt.status, 'committed');
      if (words) await notice.getByRole('status', { name: words, exact: true }).waitFor();
    };
    const undoToast = () => press(toast.getByRole('button', { name: 'Undo ⌘Z', exact: true }));
    const beforeHeader = writes.filter(request => request.kind === 'stack.batch').length;
    await row(creek).waitFor();
    const header = section.locator('summary');
    await header.press('Meta+ArrowLeft');
    assert.equal(await section.evaluate(node => node.open), false);
    await header.press('Meta+ArrowRight');
    assert.equal(await section.evaluate(node => node.open), true);
    await row(marker).and(section.locator('button[data-kept]')).waitFor();
    await row(creek).press('Meta+ArrowLeft');
    assert.equal(await section.evaluate(node => node.open), true);
    assert.equal(writes.filter(request => request.kind === 'stack.batch').length, beforeHeader);

    const closed = await after(() => row(trail).press('Meta+ArrowRight'), 'stack.aside');
    assert.equal(closed.receipt.status, 'committed');
    assert.equal(closed.envelope.args.keep, true);
    await row(trail).and(section.locator('button[data-kept]')).waitFor();
    assert.match(await row(trail).getAttribute('aria-label'), /closed$/);
    await toast.getByRole('status', { name: 'Closed “North trail”', exact: true }).waitFor();
    await row(trail).evaluate(async button => {
      const list = button.closest('.open-dossiers-rows');
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const animations = list.getAnimations({ subtree: true })
        .filter(animation => animation.effect?.getTiming().iterations !== Infinity);
      await Promise.allSettled(animations.map(animation => animation.finished));
    });
    assert.equal(await row(trail).evaluate(button => button === document.activeElement), true);
    await capture('closed');
    const rowList = section.locator('.open-dossiers-rows');
    const hasFollowingRow = await row(trail).evaluate(button => {
      const next = button.closest('li').nextElementSibling;
      return Boolean(next?.getClientRects().length && next.getBoundingClientRect().top < innerHeight);
    });
    await rowList.evaluate(list => {
      const motion = window.shortcutRailMotion = { seen: false, sampling: true };
      const sample = () => {
        if (!motion.sampling) return;
        motion.seen ||= list.getAnimations({ subtree: true }).length > 0;
        requestAnimationFrame(sample);
      };
      requestAnimationFrame(sample);
    });
    const archived = await after(() => row(trail).press('Meta+ArrowRight'));
    assert.equal(archived.receipt.status, 'committed');
    assert.equal(archived.envelope.args.act, 'stack.aside');
    assert.equal(archived.envelope.args.clear_new, true);
    assert.deepEqual(archived.envelope.args.targets.map(target => target.message_id), [trail.message_id]);
    await row(trail).waitFor({ state: 'detached' });
    const animated = await rowList.evaluate(async list => {
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const motion = window.shortcutRailMotion;
      motion.sampling = false;
      return motion.seen || list.getAnimations({ subtree: true }).length > 0;
    });
    assert.equal(animated, !phone && hasFollowingRow, 'archiving animates visible rows that move into the Dock gap');
    await undo(() => press(notice.getByRole('button', { name: 'Undo', exact: true })), null);
    await row(trail).and(section.locator('button[data-kept]')).waitFor();

    const trashed = await after(() => row(creek).press('Meta+Backspace'));
    assert.equal(trashed.receipt.status, 'committed');
    assert.equal(trashed.envelope.args.act, 'stack.trash');
    assert.deepEqual(trashed.envelope.args.targets.map(target => target.message_id), [creek.message_id]);
    const trashWords = toast.getByRole('status', { name: `Moved “${trashName}” to Trash` });
    await trashWords.waitFor();
    assert.equal(await trashWords.textContent(), `Moved “${trashName.slice(0, 39).trimEnd()}…” to Trash`);
    assert.equal(await trashWords.evaluate(node => getComputedStyle(node).whiteSpace), 'pre');
    assert.equal(await trashWords.locator('.dossier-notice-title').evaluate(node => getComputedStyle(node).textOverflow), 'ellipsis');
    assert.equal(await toast.getByRole('button', { name: 'Undo ⌘Z' }).isVisible(), true);
    await capture('trash');
    await undo(() => page.keyboard.press('Meta+z'), `Took “${trashName}” out of Trash`);
    await row(creek).waitFor();

    // The first click sets the range anchor. The next selects only that row.
    await row(creek).click({ modifiers: ['Meta', 'Shift'] });
    await row(creek).click({ modifiers: ['Meta', 'Shift'] });
    await row(trail).press('Space');
    const openBefore = await section.locator('button[data-open-dossier]').evaluateAll(rows =>
      rows.map(button => button.dataset.openDossier));
    const trailAt = openBefore.indexOf(trail.message_id);
    const neighbor = [...openBefore.slice(trailAt + 1), ...openBefore.slice(0, trailAt).reverse()]
      .find(id => id !== creek.message_id);
    assert.ok(neighbor);
    const batch = await after(() => row(trail).press('Meta+Backspace'));
    assert.equal(batch.receipt.status, 'committed');
    assert.equal(batch.envelope.args.act, 'stack.trash');
    assert.deepEqual(new Set(batch.envelope.args.targets.map(target => target.message_id)),
      new Set([creek.message_id, trail.message_id]));
    await toast.getByText('Moved 2 dossiers to Trash', { exact: true }).waitFor();
    const next = row({ message_id: neighbor });
    await next.and(section.locator('button:focus[aria-current=true]')).waitFor();
    const inFeed = page.locator(`#messages .reply-stack[data-dossier="${neighbor}"]:visible`);
    if (await inFeed.count())
      await inFeed.and(page.locator('[data-open-dossier-focus]')).waitFor();
    await capture('set-trash');
    await undo(() => page.keyboard.press('Meta+z'), 'Took 2 dossiers out of Trash');
    await row(trail).waitFor();
    await next.and(section.locator('button:focus[aria-current=true]')).waitFor();

    const beforeKept = writes.filter(request => request.kind === 'stack.batch').length;
    await row(kept).press('Meta+ArrowRight');
    assert.equal(writes.filter(request => request.kind === 'stack.batch').length, beforeKept);
    const keptTrash = await after(() => row(kept).press('Meta+Backspace'));
    assert.equal(keptTrash.receipt.status, 'committed');
    await toast.getByText('Moved “Kept map” to Trash', { exact: true }).waitFor();
    await undo(undoToast, null);
    await row(kept).waitFor();
    assert.equal(await row(kept).getAttribute('data-kept'), '');

    const trailTag = rail.locator('.tag-switch[data-tag-key="trail"]');
    const focusedRows = [
      [filed, rail.locator(`button.shelf-dossier[data-id="${filed.message_id}"]`)],
      [tagged, row(tagged)],
    ];
    for (const [dossier, focus] of focusedRows) {
      await focus.waitFor();
      if (!phone) {
        await row(kept).hover();
        assert.equal(await row(kept).evaluate(button => button.matches(':hover')), true);
      }
      if (dossier === tagged) await press(trailTag);
      await focus.focus();
      if (dossier !== tagged && !phone) assert.equal(await row(kept).evaluate(button => button.matches(':hover')), true);
      const focusedTrash = await after(() => page.keyboard.press('Meta+Backspace'));
      assert.equal(focusedTrash.receipt.status, 'committed');
      assert.deepEqual(focusedTrash.envelope.args.targets.map(target => target.message_id), [dossier.message_id]);
      await undo(undoToast, null);
      await focus.waitFor();
      if (dossier === tagged) await press(trailTag);
    }

    const heldCommand = Promise.withResolvers();
    const releaseCommand = Promise.withResolvers();
    const delayArchive = async route => {
      const request = route.request().postDataJSON();
      if (request.kind === 'stack.batch' && request.args.act === 'stack.aside' &&
          request.args.targets[0].message_id === trail.message_id) {
        heldCommand.resolve();
        await releaseCommand.promise;
      }
      await route.continue();
    };
    await page.route('**/api/command', delayArchive);
    const first = after(() => row(trail).press('Meta+ArrowRight'));
    try {
      await Promise.race([heldCommand.promise, first]);
      const beforeSecond = writes.filter(request => request.kind === 'stack.batch').length;
      await row(creek).press('Meta+Backspace');
      await notice.getByText('A dossier change is still running. Press the shortcut again when it finishes.').waitFor();
      assert.equal(writes.filter(request => request.kind === 'stack.batch').length, beforeSecond);
    } finally {
      releaseCommand.resolve();
      const { receipt } = await first;
      assert.equal(receipt.status, 'committed');
      await page.unroute('**/api/command', delayArchive);
    }
    const triedAgain = await after(() => row(creek).press('Meta+Backspace'));
    assert.equal(triedAgain.receipt.status, 'committed');
    assert.deepEqual(triedAgain.envelope.args.targets.map(target => target.message_id), [creek.message_id]);
    await undo(undoToast, null);
    await row(creek).waitFor();

    const beforeTyping = writes.filter(request => request.kind === 'stack.batch').length;
    await rail.evaluate(node => {
      const editor = document.createElement('input');
      editor.id = 'shortcut-writing-probe';
      editor.value = 'typing';
      node.querySelector('.things-head').append(editor);
      editor.focus();
    });
    const editor = page.locator('#shortcut-writing-probe');
    await editor.press('Meta+ArrowRight');
    await editor.press('Meta+Backspace');
    assert.equal(writes.filter(request => request.kind === 'stack.batch').length, beforeTyping);
    await editor.evaluate(node => node.remove());

    await page.route('**/api/command', async route => {
      const request = route.request().postDataJSON();
      const target = request.args?.targets?.[0];
      if (request.kind !== 'stack.batch' || target?.message_id !== marker.message_id) return route.continue();
      target.revision++;
      await route.continue({ postData: JSON.stringify(request) });
    });
    const refused = await after(() => row(marker).press('Meta+Backspace'));
    assert.equal(refused.receipt.status, 'rejected');
    await notice.getByText(/Nothing changed/).waitFor();
    assert.equal(await row(marker).evaluate(button => document.activeElement === button), true);
    assert.equal(await notice.getByRole('button').count(), 0);
    await page.close();
    console.log(`${engine} ${label}: rail header, focused and selected shortcuts, hover priority, busy retry, editor, refusal and Undo passed.`);
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null });
}
