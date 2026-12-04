import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { fixtureControl } from './fixture_control.mjs';

const [out, engine = 'chromium'] = process.argv.slice(2);
await mkdir(out, { recursive: true });
const { [engine]: browserType } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit } = fixtureControl(fixture);
let browser;

async function swipe(page, row, phone) {
  const box = await row.boundingBox();
  const x = Math.round(box.x + 26), y = Math.round(box.y + box.height / 2);
  if (!phone) {
    await page.mouse.move(x, y);
    await page.mouse.wheel(-105, 0);
    await page.mouse.move(x + 10, y);
  } else if (engine === 'chromium') {
    const cdp = await page.context().newCDPSession(page);
    try {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x + 58, y }] });
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x + 105, y }] });
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    } finally {
      await cdp.detach();
    }
  } else {
    for (const [type, dx] of [['touchstart', 0], ['touchmove', 58], ['touchmove', 105], ['touchend', 105]]) {
      await row.evaluate((node, { type, x, y }) => {
        const touch = { identifier: 1, clientX: x, clientY: y, target: node };
        const event = new Event(type, { bubbles: true, cancelable: true });
        Object.defineProperties(event, { touches: { value: type === 'touchend' ? [] : [touch] },
          changedTouches: { value: [touch] } });
        node.dispatchEvent(event);
      }, { type, x: x + dx, y });
    }
  }
}

async function checkBusySwipe(page, popup, phone, first, second, overlapReads, calls) {
  const firstRow = popup.locator(`[data-open-dossier="${first.message_id}"]`);
  const secondRow = popup.locator(`[data-open-dossier="${second.message_id}"]`);
  const sameRow = first.message_id === second.message_id;
  const releaseFirstWrite = Promise.withResolvers();
  const firstRead = Promise.withResolvers(), secondRead = Promise.withResolvers();
  let firstSelectionHeld = false, cleaningUp = false;
  const continueRoute = async route => {
    try { await route.continue(); }
    catch (error) { if (!cleaningUp) throw error; }
  };
  const archiveId = call => call?.kind === 'stack.batch' && call.args.act === 'stack.aside'
    ? call.args.targets[0].message_id : undefined;
  const waitFor = match => {
    const request = page.waitForRequest(entry => match(entry.postDataJSON()), { timeout: 6000 });
    // A preceding assertion can fail while a route is still held.
    request.catch(() => {});
    return request;
  };
  const waitForSelection = item => waitFor(call =>
    call?.name === 'dossier_selection' && call.args.message_ids[0] === item.message_id);
  const holdSelection = async route => {
    const call = route.request().postDataJSON();
    if (call?.name !== 'dossier_selection') return continueRoute(route);
    const id = call.args.message_ids[0];
    let gate;
    if (id === first.message_id && !firstSelectionHeld) {
      firstSelectionHeld = true;
      gate = firstRead;
    } else if (id === second.message_id) gate = secondRead;
    if (!gate) return continueRoute(route);
    const response = await route.fetch();
    await gate.promise;
    try { await route.fulfill({ response }); }
    catch (error) { if (!cleaningUp) throw error; }
  };
  const holdWrite = async route => {
    if (archiveId(route.request().postDataJSON()) === first.message_id) await releaseFirstWrite.promise;
    return continueRoute(route);
  };
  if (overlapReads) await page.route('**/api/view', holdSelection);
  await page.route('**/api/command', holdWrite);
  try {
    await setTimeout(310);
    if (sameRow) await firstRow.focus();
    const firstWrite = waitFor(call => archiveId(call) === first.message_id);
    const firstSelection = overlapReads ? waitForSelection(first) : firstWrite;
    await firstRow.scrollIntoViewIfNeeded();
    await swipe(page, firstRow, phone);
    await firstSelection;
    await setTimeout(310);
    const secondSelection = overlapReads ? waitForSelection(second) : null;
    await secondRow.scrollIntoViewIfNeeded();
    await swipe(page, secondRow, phone);
    let focusAfterFold;
    if (overlapReads) {
      firstRead.resolve();
      await firstWrite;
      await secondSelection;
      if (sameRow) {
        await firstRow.waitFor({ state: 'hidden', timeout: 6000 });
        assert.equal(await firstRow.evaluate(node => node.ownerDocument.activeElement === node), false);
        focusAfterFold = await page.evaluateHandle(() => document.activeElement);
      }
      secondRead.resolve();
    }
    await popup.getByText('A dossier change is still running. Swipe again when it finishes.', { exact: true })
      .waitFor({ timeout: 5000 });
    if (sameRow) {
      assert.equal(await firstRow.isVisible(), false, 'the repeated swipe leaves the pending fold in place');
      assert.equal(await page.evaluate(focused => document.activeElement === focused, focusAfterFold), true,
        'the repeated swipe leaves focus where the pending fold put it');
      const undo = popup.getByRole('button', { name: 'Undo ⌘Z', exact: true });
      assert.equal(await undo.count(), 0, 'the pending write has not offered Undo yet');
      releaseFirstWrite.resolve();
      await firstRow.waitFor({ state: 'detached', timeout: 6000 });
      assert.equal(calls.filter(call => archiveId(call) === first.message_id).length, 1);
      await undo.waitFor({ timeout: 6000 });
      await focusAfterFold.dispose();
      return;
    }
    assert.equal(await secondRow.isVisible(), true, 'the busy swipe leaves its row in place');
    assert.equal(calls.filter(call => archiveId(call) === second.message_id).length, 0);
    releaseFirstWrite.resolve();
    await firstRow.waitFor({ state: 'detached', timeout: 6000 });
    await setTimeout(310);
    const retried = page.waitForResponse(response => archiveId(response.request().postDataJSON()) === second.message_id,
      { timeout: 6000 });
    await secondRow.scrollIntoViewIfNeeded();
    await swipe(page, secondRow, phone);
    assert.equal((await (await retried).json()).status, 'committed');
    await secondRow.waitFor({ state: 'detached', timeout: 6000 });
    assert.equal(calls.filter(call => archiveId(call) === second.message_id).length, 1);
  } finally {
    cleaningUp = true;
    releaseFirstWrite.resolve();
    firstRead.resolve();
    secondRead.resolve();
    await page.unrouteAll({ behavior: 'wait' });
  }
}

try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const [width, colorScheme] of [[1280, 'light'], [390, 'dark']]) {
    const phone = width === 390, topic_id = `rail-archive-${width}`;
    await control({ method: 'navigation_topics', topics: [{ id: topic_id, title: 'Field notes' }] });
    const post = async (key, body, join = false) => {
      const receipt = await control({ method: 'agent_message', topic_id, sender: agent, source: 'topic',
        operation_id: topic_id + key, body, join, read: true, divergence_reason: 'An independent fixture dossier.' });
      assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
      return receipt.result;
    };
    const root = await post('-archive', 'Weather log', true);
    await post('-other', 'Creek crossing');
    const busyPairs = [];
    for (const [suffix, first, second] of [['pending', 'River gauge', 'Ridge trail'], ['reads', 'Trail marker', 'Pine ridge']]) {
      busyPairs.push([await post(`-${suffix}-first`, first), await post(`-${suffix}-second`, second), suffix === 'reads']);
    }
    const repeated = await post('-repeated', 'Redwood grove');
    busyPairs.push([repeated, repeated, true]);
    const page = await browser.newPage({ viewport: { width, height: 860 }, colorScheme, hasTouch: phone, isMobile: phone });
    const calls = [], errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('request', request => {
      if (new URL(request.url()).pathname === '/api/view' || new URL(request.url()).pathname === '/api/command')
        calls.push(request.postDataJSON());
    });
    const refused = Promise.withResolvers(), refuseNow = Promise.withResolvers();
    let attempt = 0, lateReply;
    await page.route('**/api/command', async route => {
      const request = route.request().postDataJSON();
      if (request?.kind !== 'stack.batch' || request.args?.act !== 'stack.aside') return route.continue();
      attempt++;
      if (attempt === 1) {
        refused.resolve();
        await refuseNow.promise;
        return route.fulfill({ json: { instance_id: request.instance_id, operation_id: request.operation_id,
          kind: request.kind, status: 'rejected', error: { code: 'BATCH_REFUSED',
            details: { refusals: [{ code: 'REVISION_CONFLICT', message: 'The dossier changed.' }] } } } });
      }
      if (attempt === 2) {
        const received = await route.fetch();
        assert.equal((await received.json()).status, 'committed');
        return route.abort('connectionreset');
      }
      if (attempt === 4) {
        const reply = await control({ method: 'agent_message', topic_id, sender: agent,
          operation_id: topic_id + '-late-reply', reply_to: root.message_id,
          reply_without_quote: 'A reply arriving after the Archive selection read.', body: 'A late field report.' });
        assert.equal(reply.status, 'committed', JSON.stringify(reply));
        lateReply = reply.result;
      }
      if (attempt === 5) {
        for (const [suffix, through] of [['archive', root.seq], ['restore', null]]) {
          const otherTab = await control({ method: 'stack_act', topic_id, sender: actor,
            operation_id: topic_id + '-remote-' + suffix, message_id: root.message_id,
            kind: 'stack.aside', args: { through } });
          assert.equal(otherTab.status, 'committed', JSON.stringify(otherTab));
        }
      }
      return route.continue();
    });
    await page.goto(origin + '/?topic=' + topic_id);
    await page.locator('body[data-ready=true]').waitFor();
    await page.locator('#open-dossiers-count').click();
    const popup = page.locator('#open-dossiers-popup');
    const row = popup.locator(`[data-open-dossier="${root.message_id}"]`);
    await row.waitFor();
    await row.focus();
    if (phone) {
      const drift = await row.evaluate(node => {
        const fire = (type, clientX, clientY) => {
          const touch = { identifier: 1, clientX, clientY, target: node };
          const event = new Event(type, { bubbles: true, cancelable: true });
          Object.defineProperties(event, { touches: { value: type === 'touchend' ? [] : [touch] },
            changedTouches: { value: [touch] } });
          node.dispatchEvent(event);
          return event.defaultPrevented;
        };
        fire('touchstart', 20, 50);
        fire('touchmove', 26, 50);
        const preview = node.style.translate;
        fire('touchmove', 26, 100);
        const returning = node.getAnimations().length > 0;
        fire('touchmove', 75, 50);
        return { preview, returning, consumed: fire('touchend', 20, 50) };
      });
      assert.deepEqual(drift, { preview: '6px', returning: true, consumed: true },
        'vertical drift withdraws the preview and the later horizontal excursion suppresses a click');
      await popup.locator('.dossier-swipe-band').waitFor({ state: 'detached' });
      assert.equal(attempt, 0, 'a sub-threshold release does not archive');
    }
    await swipe(page, row, phone);
    assert.equal(await Promise.race([refused.promise.then(() => true), setTimeout(6000, false, { ref: false })]), true,
      'the rail swipe reached Core');
    assert.equal(await row.isVisible(), false, 'the row folds before the archive receipt');
    assert.equal(await popup.locator('.dossier-swipe-band').count(), 0);
    refuseNow.resolve();
    await row.waitFor();
    assert.equal(await row.evaluate(node => node.ownerDocument.activeElement === node), true, 'refusal restores focus');
    await popup.getByText('The dossier changed.', { exact: true }).waitFor();
    assert.equal(await popup.getByRole('button', { name: 'Undo ⌘Z' }).count(), 0);

    await setTimeout(310);
    await swipe(page, row, phone);
    const retry = popup.getByRole('button', { name: 'Retry', exact: true });
    await retry.waitFor();
    await retry.click();
    const undo = popup.getByRole('button', { name: 'Undo ⌘Z', exact: true });
    await undo.waitFor();
    await row.waitFor({ state: 'detached' });
    const writes = calls.filter(call => call.kind === 'stack.batch');
    assert.equal(writes.length, 3);
    assert.equal(writes[1].operation_id, writes[2].operation_id, 'a lost attempt retries the exact operation');
    assert.notEqual(writes[0].operation_id, writes[1].operation_id);
    assert.deepEqual(writes[2].args, { act: 'stack.aside', clear_new: true, targets: [
      { message_id: root.message_id, revision: 0, through: root.seq },
    ] });
    const selection = calls.findIndex(call => call.name === 'dossier_selection' && call.args?.message_ids?.includes(root.message_id));
    assert.ok(selection >= 0 && selection < calls.indexOf(writes[0]), 'fresh positions precede the archive write');
    const position = async () => (await control({ method: 'agent_view', actor, name: 'stack_positions',
      args: { topic_id, message_ids: [root.message_id] } })).items[0].stack_position;
    assert.equal((await position()).below, true);
    await page.screenshot({ path: join(out, `323-${engine}-${width}-${colorScheme}.png`) });
    await undo.click();
    await row.waitFor();
    const undoes = calls.filter(call => call.kind === 'stack.batch_undo');
    assert.equal(undoes.length, 1);
    assert.equal(undoes[0].target.operation_id, writes[2].operation_id);
    assert.equal((await position()).below, false);
    await setTimeout(310);
    await swipe(page, row, phone);
    await undo.waitFor();
    assert.ok(lateReply.seq > root.seq);
    const afterLateReply = await position();
    assert.equal(afterLateReply.through, root.seq, 'Archive keeps the boundary the reader observed');
    assert.equal(afterLateReply.below, false, 'an unread later reply keeps the dossier above More');
    await row.waitFor();
    await undo.click();
    await undo.waitFor({ state: 'detached' });
    await setTimeout(310);
    const archiveReceipt = page.waitForResponse(response => {
      const request = response.request();
      return new URL(response.url()).pathname === '/api/command' && request.postDataJSON()?.kind === 'stack.batch';
    });
    await swipe(page, row, phone);
    const stale = await (await archiveReceipt).json();
    assert.equal(stale.status, 'rejected');
    assert.equal(stale.error.code, 'BATCH_REFUSED');
    assert.equal(stale.error.details.refusals[0].code, 'REVISION_CONFLICT');
    await popup.getByText(stale.error.details.refusals[0].message, { exact: true }).waitFor();
    await row.waitFor();
    assert.equal(await undo.count(), 0, 'a real stale placement adds no Undo');
    await page.unroute('**/api/command');
    for (const [first, second, overlapReads] of busyPairs)
      await checkBusySwipe(page, popup, phone, first, second, overlapReads, calls);
    assert.deepEqual(errors, []);
    await page.close();
  }
  console.log('Rail archive, fresh positions, fold/refusal, replay, one Undo, and busy swipe retries passed.');
} finally {
  await browser?.close();
  fixture.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null });
}
