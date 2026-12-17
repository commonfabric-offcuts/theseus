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
  for (const [width, colorScheme] of [[1280, 'light'], [390, 'dark']]) {
    const phone = width === 390, topic_id = 'rail-move-' + width;
    const page = await browser.newPage({ viewport: { width, height: 860 }, colorScheme,
      hasTouch: phone, isMobile: phone, reducedMotion: 'reduce' });
    page.setDefaultTimeout(10000);
    await control({ method: 'navigation_topics', topics: [{ id: topic_id, title: 'Trail survey' }] });
    let serial = 0;
    const commit = async args => {
      const receipt = await control({ topic_id, operation_id: topic_id + '-' + ++serial, ...args });
      assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
      return receipt.result;
    };
    const post = (body, join = false, topic = topic_id) => commit({
      topic_id: topic, method: 'agent_message', sender: agent, source: 'topic', read: true,
      body, join, divergence_reason: 'An independent survey dossier.',
    });
    const act = (message_id, kind, args, topic = topic_id) => commit({
      topic_id: topic, method: 'stack_act', sender: actor, message_id, kind, args,
    });
    // A closed row uses the saved Dock rank. The feed never draws it until
    // it is reopened by the one fenced Bring back command.
    const closedTopic = topic_id + '-closed';
    const [closedOpening] = await control({ method: 'navigation_topics', topics: [{ id: closedTopic, title: 'Closed neighbor' }] });
    const bottom = (await post('Bottom dossier', true, closedTopic)).message_id;
    const quiet = await post('Closed dossier', false, closedTopic);
    const top = (await post('Top dossier', false, closedTopic)).message_id;
    await act(quiet.message_id, 'stack.aside', { through: quiet.seq, keep: true }, closedTopic);
    await page.goto(origin + '/?topic=' + closedTopic);
    await page.locator('body[data-ready=true]').waitFor();
    if (phone) await page.locator('#things-open').tap();
    const dock = page.locator('#things .open-dossiers-list');
    const dockRow = id => dock.locator('button[data-open-dossier="' + id + '"]');
    const dockAt = (id, at) => dockRow(id).and(dock.locator('[aria-posinset="' + at + '"]')).waitFor();
    await dockAt(top, 1);
    await dockRow(quiet.message_id).and(dock.locator('[data-kept]')).waitFor();
    const feedRow = id => page.locator('#messages > .reply-stack[data-stack="' + id + '"]');
    assert.equal(await feedRow(quiet.message_id).count(), 0);
    const command = (request, kind, id) => new URL(request.url()).pathname === '/api/command' &&
      request.postDataJSON()?.kind === kind && request.postDataJSON().target.message_id === id;
    const receipt = (kind, id) => {
      const answer = page.waitForResponse(res => command(res.request(), kind, id)).then(async res =>
        ({ sent: res.request().postDataJSON(), result: await res.json() }));
      answer.catch(() => {});
      return answer;
    };
    // The Dock can redraw from the live event before the move's position read
    // finishes. Wait for its completion announcement before the next gesture.
    await page.evaluate(() => {
      const said = document.getElementById('stack-said');
      window.dockAnswers = [];
      new MutationObserver(() => window.dockAnswers.push(said.textContent)).observe(said, { childList: true });
    });
    const moveSettled = (way, count = 1) => page.waitForFunction(([words, count]) =>
      window.dockAnswers.filter(answer => answer === words).length >= count, ['Moved ' + way + ', placed here by you', count]);
    const refusalWrites = [];
    const countRefusal = request => { if (command(request, 'stack.place', top)) refusalWrites.push(request); };
    page.on('request', countRefusal);
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.evaluate(() => {
      const animate = Element.prototype.animate;
      window.dockRefusals = 0;
      Element.prototype.animate = function (frames, options) {
        if (options?.id === 'dock-move-refused') window.dockRefusals++;
        return animate.call(this, frames, options);
      };
    });
    await dockRow(top).press('Meta+ArrowUp');
    await page.getByRole('status').filter({ hasText: /^Already at top$/ }).waitFor();
    assert.equal(await page.evaluate(() => window.dockRefusals), 1);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await dockRow(top).press('Meta+ArrowUp');
    assert.equal(await page.evaluate(() => window.dockRefusals), 1, 'Reduced Motion skips the refusal nudge');
    assert.equal(refusalWrites.length, 0);
    await page.screenshot({ path: join(out, engine + '-' + width + '-dock-move-refused.png') });
    page.off('request', countRefusal);
    await dockRow(top).click({ button: 'right' });
    const moveUp = page.getByRole('menuitem', { name: /Move up/ });
    await moveUp.waitFor();
    assert.equal(await moveUp.isDisabled(), true);
    assert.match(await moveUp.textContent(), /Already at top/);
    assert.equal(await moveUp.getAttribute('aria-description'), 'Already at top');
    if (phone) {
      const colors = button => {
        const { color, backgroundColor } = getComputedStyle(button);
        return { color, backgroundColor };
      };
      await page.mouse.move(5, 5);
      const quietColors = await moveUp.evaluate(colors);
      await moveUp.hover();
      assert.equal(await moveUp.evaluate(button => button.matches(':hover')), true);
      assert.deepEqual(await moveUp.evaluate(colors), quietColors, 'hover leaves the disabled phone move visually quiet');
    }
    await page.screenshot({ path: join(out, engine + '-' + width + '-dock-move-menu.png') });
    await page.keyboard.press('Escape');

    const downward = receipt('stack.place', top);
    await dockRow(top).press('Meta+ArrowDown');
    assert.equal((await downward).result.status, 'committed');
    await moveSettled('down');
    await dockAt(quiet.message_id, 1);
    await dockAt(top, 2);
    assert.equal(await dockRow(top).evaluate(el => el === document.activeElement), true);

    const closedDown = receipt('stack.place', quiet.message_id);
    await dockRow(quiet.message_id).click({ button: 'right' });
    await page.getByRole('menuitem', { name: /Move down/ }).click();
    assert.equal((await closedDown).result.status, 'committed');
    await moveSettled('down', 2);
    await dockAt(top, 1);
    await dockAt(quiet.message_id, 2);

    if (!phone) {
      await page.locator('#open-dossiers-count').click();
      const popup = page.locator('#open-dossiers-popup');
      const row = popup.locator('button[data-open-dossier="' + quiet.message_id + '"]');
      await row.waitFor();
      const popupMove = receipt('stack.place', quiet.message_id);
      await row.press('Meta+ArrowUp');
      assert.equal((await popupMove).result.status, 'committed');
      await moveSettled('up');
      await row.and(popup.locator('.open-dossiers-rows > li:nth-child(1) > button[data-open-dossier]')).waitFor();
      assert.equal(await row.evaluate(el => el === document.activeElement), true);
      const popupUndo = receipt('stack.place', quiet.message_id);
      await row.press('Meta+z');
      assert.equal((await popupUndo).result.status, 'committed');
      await page.locator('#stack-said').getByText('Put back', { exact: true }).waitFor();
      await row.and(popup.locator('.open-dossiers-rows > li:nth-child(2) > button[data-open-dossier]')).waitFor();
      await page.keyboard.press('Escape');
      await dockAt(quiet.message_id, 2);
    }

    const moveRefusal = page.locator('.dock-move-notice [role="status"]');
    const closedUp = Promise.race([
      receipt('stack.place', quiet.message_id),
      moveRefusal.waitFor().then(async () => { throw Error(await moveRefusal.textContent()); }),
    ]);
    closedUp.catch(() => {});
    await dockRow(quiet.message_id).press('Meta+ArrowUp');
    const movedClosed = (await closedUp).result;
    assert.equal(movedClosed.status, 'committed');
    await moveSettled('up', phone ? 1 : 2);
    await dockAt(quiet.message_id, 1);
    assert.equal(await dockRow(quiet.message_id).evaluate(el => el === document.activeElement), true);
    assert.equal(await feedRow(quiet.message_id).count(), 0);

    const returnReceipt = receipt('stack.aside', quiet.message_id);
    await dockRow(quiet.message_id).click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Back to the feed', exact: true }).click();
    const restored = await returnReceipt;
    assert.equal(restored.result.status, 'committed', JSON.stringify(restored.result));
    assert.equal(restored.sent.expected.place_revision, movedClosed.result.place_revision);
    assert.equal(restored.sent.args.key, movedClosed.result.key);
    await feedRow(quiet.message_id).waitFor();
    assert.deepEqual(await page.locator('#messages > .reply-stack').evaluateAll(rows => rows.map(row => row.dataset.stack)),
      [quiet.message_id, top, bottom, closedOpening.result.message_id]);
    console.log(engine + ' ' + width + ' ' + colorScheme + ': closed Dock moves, refused boundary, and fenced Bring back passed');

    const kept = await post('Survey index', true);
    await act(kept.message_id, 'message.star', { starred: true });
    await act(kept.message_id, 'stack.aside', { through: kept.seq, clear_new: true });
    const dossiers = [];
    for (const title of ['Permissions', 'Route history', 'Equipment', 'Weather', 'Mileage', 'West ford',
      'Trail notes', 'Creek crossing', 'North ridge', 'Field journal', 'Survey map'])
      dossiers.push((await post(title)).message_id);

    const rail = page.locator('#things');
    const row = id => rail.locator('button[data-open-dossier="' + id + '"]');
    const section = id => page.locator('#messages > .reply-stack[data-stack="' + id + '"]');
    const rows = '#things button[data-open-dossier]';
    const order = () => page.locator(rows).evaluateAll(buttons => buttons.map(button => button.dataset.openDossier));
    const railAt = (id, index) => page.waitForFunction(([selector, root, at]) =>
      document.querySelectorAll(selector)[at]?.dataset.openDossier === root, [rows, id, index]);
    const place = request => new URL(request.url()).pathname === '/api/command' && request.postDataJSON()?.kind === 'stack.place';
    const writes = [], neighborReads = [];
    page.on('request', request => {
      if (place(request)) writes.push(request.postDataJSON());
      if (new URL(request.url()).pathname === '/api/view' && ['topic_dossiers', 'topic_messages'].includes(request.postDataJSON()?.name))
        neighborReads.push(request.postDataJSON());
    });
    const replyToPlace = id => {
      const receipt = page.waitForResponse(answer => place(answer.request()) &&
        (!id || answer.request().postDataJSON().target.message_id === id)).then(answer => answer.json());
      receipt.catch(() => {});
      return receipt;
    };
    const [near, target, after, earlier] = dossiers.slice().reverse();
    const moveUnloadedAndUndo = async (id, topic, way, menu = false) => {
      const before = await order(), from = before.indexOf(id);
      const to = from + (way === 'up' ? -1 : 1);
      assert.ok(from >= 0 && to >= 0 && to < before.length);
      const expected = before.slice();
      [expected[from], expected[to]] = [expected[to], expected[from]];
      const positions = async () => {
        const view = await control({ method: 'agent_view', actor, name: 'topic_open_dossiers',
          args: { topic_id: topic, limit: 40 } });
        return view.items.map(item => item.root_id);
      };
      const says = text => page.locator('#stack-said').getByText(text, { exact: true }).waitFor();
      const focused = () => row(id).evaluate(element => element === document.activeElement);
      const settled = replyToPlace(id);
      const unloadedRefusal = page.getByRole('status').filter({ hasText: /^Open it in the feed to move it\.$/ })
        .waitFor().then(() => { throw Error('The Dock refused to move an unloaded dossier.'); });
      unloadedRefusal.catch(() => {});
      if (menu) {
        await row(id).click({ button: 'right' });
        await page.getByRole('menuitem', { name: new RegExp('^Move ' + way) }).click();
      } else await row(id).press(way === 'up' ? 'Meta+ArrowUp' : 'Meta+ArrowDown');
      assert.equal((await Promise.race([settled, unloadedRefusal])).status, 'committed');
      await says('Moved ' + way + ', placed here by you');
      await railAt(id, to);
      assert.deepEqual(await order(), expected);
      assert.deepEqual(await positions(), expected);
      assert.equal(await focused(), true);
      const reversed = replyToPlace(id);
      await row(id).press('Meta+z');
      assert.equal((await reversed).status, 'committed');
      await says('Put back');
      await railAt(id, from);
      assert.deepEqual(await order(), before);
      assert.deepEqual(await positions(), before);
      assert.equal(await focused(), true);
    };
    await page.goto(origin + '/?topic=' + topic_id);
    await page.locator('body[data-ready=true]').waitFor();
    if (phone) await page.locator('#things-open').tap();
    await row(target).waitFor();
    await section(earlier).waitFor();
    assert.deepEqual((await order()).slice(0, 4), [near, target, after, earlier]);

    const unblock = Promise.withResolvers();
    const hold = async route => {
      if (!place(route.request())) return route.fallback();
      await unblock.promise;
      await route.continue();
    };
    await page.route('**/api/command', hold);
    try {
      await row(target).focus();
      const sent = page.waitForRequest(place), answered = replyToPlace();
      sent.catch(() => {});
      await page.keyboard.down('Meta');
      await page.keyboard.down('ArrowDown');
      assert.equal((await sent).postDataJSON().target.message_id, target);
      await page.keyboard.down('ArrowDown');
      await page.keyboard.up('ArrowDown');
      await page.keyboard.up('Meta');
      const heading = rail.locator('.things-sec[data-key=dossiers] > summary > .things-disclosure');
      await heading.focus();
      unblock.resolve();
      assert.equal((await answered).status, 'committed');
      await rail.locator('button[data-open-dossier][aria-posinset="3"]').and(row(target)).waitFor();
      assert.equal(await heading.evaluate(el => el === document.activeElement), true, 'late reply keeps new focus');
      assert.equal(writes.length, 1, 'holding the key only sends the first move');
      assert.deepEqual((await order()).slice(0, 4), [near, after, target, earlier]);
      assert.equal(await section(target).evaluate((el, id) => el.previousElementSibling?.dataset.stack === id, after), true);
      await row(target).focus();
      await page.mouse.move(5, 5);
      await page.screenshot({ path: join(out, engine + '-' + width + '-' + colorScheme + '.png') });
    } finally {
      unblock.resolve();
      await page.unroute('**/api/command', hold);
    }

    const movedUp = replyToPlace();
    await row(target).press('Meta+ArrowUp');
    const upReceipt = await movedUp;
    assert.equal(upReceipt.status, 'committed');
    await rail.locator('button[data-open-dossier][aria-posinset="2"]').and(row(target)).waitFor();
    assert.equal(await row(target).evaluate(el => el === document.activeElement), true, 'moving up keeps focus on the moved rail row');
    assert.deepEqual((await order()).slice(0, 4), [near, target, after, earlier]);

    await row(after).press('Shift+ArrowDown');
    assert.equal(await row(after).getAttribute('aria-selected'), 'true');
    await row(after).press('Meta+ArrowUp');
    assert.equal(writes.length, 2, 'Command-Up on a selected row leaves the set in place');
    await page.keyboard.press('Escape');

    await row(kept.message_id).waitFor();
    const oldest = dossiers[0];
    await row(oldest).waitFor();
    assert.equal(await section(oldest).count(), 0);
    const shown = await page.locator('#messages > .reply-stack').evaluateAll(sections => sections.map(el => el.dataset.stack));
    const edge = shown.at(-1);
    assert.ok(edge && (await order()).indexOf(edge) < (await order()).indexOf(oldest));
    const reads = neighborReads.length;
    await moveUnloadedAndUndo(oldest, topic_id, 'up');
    await moveUnloadedAndUndo(edge, topic_id, 'down', true);
    assert.equal(await section(oldest).count(), 0, 'the Dock does not have to open the dossier');
    assert.equal(neighborReads.slice(reads).some(read => read.args.message_ids?.includes(oldest)), false);

    const forward = Promise.withResolvers();
    const holdStale = async route => {
      if (!place(route.request())) return route.fallback();
      await forward.promise;
      await route.continue();
    };
    await page.route('**/api/command', holdStale);
    try {
      const sent = page.waitForRequest(place), answered = replyToPlace();
      sent.catch(() => {});
      await row(target).press('Meta+ArrowDown');
      const stale = (await sent).postDataJSON();
      assert.equal(stale.target.message_id, target);
      const remote = await act(target, 'stack.place', { key: 10000 });
      forward.resolve();
      const refusal = await answered;
      assert.equal(refusal.status, 'rejected');
      assert.equal(refusal.error.code, 'REVISION_CONFLICT');
      const view = await control({ method: 'agent_view', actor, name: 'stack_positions',
        args: { topic_id, message_ids: [target] } });
      assert.equal(view.items[0].stack_position.order_key, remote.key);
      await rail.locator('button[data-open-dossier][aria-posinset="1"]').and(row(target)).waitFor();
    } finally {
      forward.resolve();
    }
    await page.unroute('**/api/command', holdStale);
    const olderUndo = replyToPlace();
    await row(target).press('Meta+z');
    assert.equal((await olderUndo).error.code, 'REVISION_CONFLICT');
    assert.equal(writes.at(-1).expected.place_revision, upReceipt.result.place_revision,
      'the refused move left no Undo and the older move uses its own receipt');
    const final = await control({ method: 'agent_view', actor, name: 'stack_positions',
      args: { topic_id, message_ids: [target] } });
    assert.equal(final.items[0].stack_position.order_key, 10000, 'Undo preserves the later placement');
    if (phone) await page.locator('#things-close').tap();
    await section(target).locator('.message-card').focus();
    await page.keyboard.press('Meta+Enter');
    const editor = page.locator('#writing-body:visible, #inline-writing-body:visible');
    await editor.waitFor();
    const beforeEditing = writes.length;
    await editor.press('Meta+ArrowDown');
    assert.equal(await editor.evaluate(el => el === document.activeElement), true);
    assert.equal(writes.length, beforeEditing, 'the editor keeps Command-Down');
    for (const stale of [false, true]) {
      // Equal neighboring keys force the selected dossier and its neighbor to swap.
      const swapTopic = topic_id + (stale ? '-stale-swap' : '-swap');
      await control({ method: 'navigation_topics', topics: [{ id: swapTopic, title: 'Survey priorities' }] });
      const tail = (await post('Earlier survey', true, swapTopic)).message_id;
      const neighbor = (await post('Nearby survey', false, swapTopic)).message_id;
      const picked = (await post('Current survey', false, swapTopic)).message_id;
      const swapIds = [picked, neighbor, tail];
      for (const [index, key] of [9, 7, 7].entries()) {
        await act(swapIds[index], 'stack.place', { key }, swapTopic);
      }
      const swapKeys = async () => {
        const view = await control({ method: 'agent_view', actor, name: 'stack_positions',
          args: { topic_id: swapTopic, message_ids: swapIds } });
        const keys = new Map(view.items.map(({ stack_position: pos }) => [pos.root_id, pos.order_key]));
        return swapIds.map(id => keys.get(id));
      };
      const paired = async key => {
        const receipts = swapIds.slice(0, 2).map(replyToPlace);
        const start = writes.length;
        await row(picked).press(key);
        const results = await Promise.all(receipts);
        assert.deepEqual(results.map(result => result.status), ['committed', 'committed']);
        const pair = writes.slice(start);
        assert.deepEqual(pair.map(write => write.target.message_id), [picked, neighbor]);
        return { pair, results };
      };
      const said = page.locator('#stack-said');
      await page.goto(origin + '/?topic=' + swapTopic);
      await page.locator('body[data-ready=true]').waitFor();
      if (phone) await page.locator('#things-open').tap();
      await row(picked).waitFor();
      assert.deepEqual((await order()).filter(id => swapIds.includes(id)), swapIds);
      assert.deepEqual(await swapKeys(), [9, 7, 7]);

      const firstMove = await paired('Meta+ArrowDown');
      await said.getByText('Moved down, placed here by you', { exact: true }).waitFor();
      assert.deepEqual(await swapKeys(), [7, 9, 7]);
      if (!stale) {
        const undoPair = await paired('Meta+z');
        await said.getByText('Put back', { exact: true }).waitFor();
        assert.deepEqual(undoPair.pair.map(write => write.expected.place_revision),
          firstMove.results.map(({ result }) => result.place_revision));
        assert.deepEqual(await swapKeys(), [9, 7, 7]);
        continue;
      }

      await act(picked, 'stack.place', { key: 8 }, swapTopic);
      const staleStart = writes.length;
      const refusedUndo = replyToPlace(picked);
      await row(picked).press('Meta+z');
      assert.equal((await refusedUndo).error.code, 'REVISION_CONFLICT');
      // Drain the feed’s command queue before inspecting which reversals were sent.
      // A queued neighbor reversal would reach Core before this unrelated fold.
      if (phone) await page.locator('#things-close').tap();
      const folded = page.waitForResponse(answer => {
        const request = answer.request();
        if (new URL(request.url()).pathname !== '/api/command') return false;
        const op = request.postDataJSON();
        return op?.kind === 'message.fold' && op.target.message_id === tail;
      });
      await section(tail).locator('.message-card').press('x');
      assert.equal((await (await folded).json()).status, 'committed');
      assert.deepEqual(writes.slice(staleStart).map(write => write.target.message_id), [picked],
        'refusing the first inverse never sends the neighbor’s inverse');
      assert.equal(writes.at(-1).expected.place_revision, firstMove.results[0].result.place_revision);
      assert.deepEqual(await swapKeys(), [8, 9, 7]);
    }
    const longTopic = topic_id + '-long';
    await control({ method: 'navigation_topics', topics: [{ id: longTopic, title: 'Long Dock' }] });
    const longDossiers = [];
    for (let i = 0; i < 20; i++) longDossiers.push((await post('Survey dossier ' + i, i === 0, longTopic)).message_id);
    const appendReply = (root, index) => commit({ topic_id: longTopic, method: 'agent_message', sender: agent,
      body: 'Field report ' + index + '. ' + 'Notes from the survey. '.repeat(12), reply_to: root,
      reply_without_quote: 'The report concerns the entire dossier.' });
    for (const root of longDossiers.slice(-5)) {
      for (let i = 0; i < 26; i++) await appendReply(root, i);
    }
    await page.goto(origin + '/?topic=' + longTopic);
    await page.locator('body[data-ready=true]').waitFor();
    if (phone) await page.locator('#things-open').tap();
    const distant = longDossiers[4];
    await row(distant).waitFor();
    assert.ok((await order()).length >= 20);
    assert.equal(await section(distant).count(), 0);
    await moveUnloadedAndUndo(distant, longTopic, 'up');
    await moveUnloadedAndUndo(distant, longTopic, 'down');
    if (phone) {
      // Touch changes keyboard-focus styling. Use a real pointer in the
      // phone layout and the keyboard in the desktop layout.
      await row(distant).hover();
      assert.equal(await row(distant).evaluate(button => button.matches(':hover')), true);
    } else {
      await row(distant).evaluate(button => button.focus({ preventScroll: true, focusVisible: true }));
      await page.keyboard.press('Shift');
      assert.equal(await rail.locator('button[data-open-dossier]:focus-visible').count(), 1);
    }
    const heldOrder = await order();
    const refreshed = page.waitForResponse(async response =>
      new URL(response.url()).pathname === '/api/view' &&
      response.request().postDataJSON()?.name === 'topic_open_dossiers' &&
      (await response.json()).items?.[0]?.root_id === distant);
    await appendReply(longDossiers.at(-1), 26);
    await appendReply(distant, 27);
    await refreshed;
    await row(distant).evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.deepEqual(await order(), heldOrder, 'a live reply leaves Dock order under keyboard focus or the pointer in place');
    await page.mouse.move(3, 3);
    await page.evaluate(() => document.activeElement?.blur());
    await railAt(distant, 0);
    const stillUnloaded = longDossiers[1];
    assert.equal(await section(stillUnloaded).count(), 0);
    await moveUnloadedAndUndo(stillUnloaded, longTopic, 'down', true);
    await page.close();
    console.log(engine + ' ' + width + ' ' + colorScheme + ': rail move, focus, unloaded rows and both one- and two-write Undo passed');
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null });
}
