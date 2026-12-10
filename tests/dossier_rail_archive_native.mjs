import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { fixtureControl } from './fixture_control.mjs';

const [out, engine = 'chromium', mode = 'archive'] = process.argv.slice(2);
await mkdir(out, { recursive: true });
const { [engine]: browserType } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit } = fixtureControl(fixture);
let browser;

async function swipe(page, row, phone, preview = async () => {}) {
  const box = await row.boundingBox();
  const x = Math.round(box.x + 26), y = Math.round(box.y + box.height / 2);
  if (!phone) {
    await page.mouse.move(x, y);
    await page.mouse.wheel(-105, 0);
    await preview();
    await page.mouse.move(x + 10, y);
  } else if (engine === 'chromium') {
    const cdp = await page.context().newCDPSession(page);
    try {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x + 58, y }] });
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x + 105, y }] });
      await preview();
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    } finally {
      await cdp.detach();
    }
  } else {
    for (const [type, dx] of [['touchstart', 0], ['touchmove', 58], ['touchmove', 105], ['touchend', 105]]) {
      if (type === 'touchend') await preview();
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
  let cleaningUp = false;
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
  const holdWrite = async route => {
    if (archiveId(route.request().postDataJSON()) === first.message_id) await releaseFirstWrite.promise;
    try { await route.continue(); }
    catch (error) { if (!cleaningUp) throw error; }
  };
  if (overlapReads) await page.evaluate(([firstId, secondId]) => {
    window.holdArchiveSelections(firstId, secondId);
  }, [first.message_id, second.message_id]);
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
      await page.evaluate(() => window.releaseArchiveSelection(0));
      await firstWrite;
      await secondSelection;
      if (sameRow) {
        await firstRow.waitFor({ state: 'hidden', timeout: 6000 });
        assert.equal(await firstRow.evaluate(node => node.ownerDocument.activeElement === node), false);
        focusAfterFold = await page.evaluateHandle(() => document.activeElement);
      }
      await page.evaluate(() => window.releaseArchiveSelection(1));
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
    if (overlapReads) await page.evaluate(() => {
      window.releaseArchiveSelection(0);
      window.releaseArchiveSelection(1);
    });
    await page.unrouteAll({ behavior: 'wait' });
  }
}

// Delay only the two selection answers under test. Background view requests
// still use the browser's normal transport and cancellation behavior.
function delayArchiveSelections() {
  const fetch = window.fetch.bind(window);
  let pending;
  window.holdArchiveSelections = (first, second) => {
    pending = [first, second].map(id => ({ id, gate: Promise.withResolvers(), used: false }));
  };
  window.releaseArchiveSelection = index => { pending[index].gate.resolve(); };
  window.fetch = (input, options) => {
    const response = fetch(input, options);
    if (!pending || new URL(input, location.href).pathname !== '/api/view' || typeof options?.body !== 'string')
      return response;
    const call = JSON.parse(options.body);
    if (call.name !== 'dossier_selection') return response;
    const held = pending.find(read => !read.used && read.id === call.args.message_ids[0]);
    if (!held) return response;
    held.used = true;
    return Promise.all([response, held.gate.promise]).then(([answer]) => answer);
  };
}

try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  const cells = mode === 'race' ? [
    [1280, 'light', 'star-before-write'], [390, 'dark', 'unstar-after-write'],
    [1280, 'light', 'star-with-failed-read'], [1280, 'light', 'star-with-newer-swipe'],
    [1280, 'light', 'star-with-reopened-popup'], [390, 'dark', 'keep-with-failed-read'],
  ] : [[1280, 'light'], [390, 'dark']];
  for (const [width, colorScheme, race] of cells) {
    const phone = width === 390, topic_id = `rail-${race ?? mode}-${width}`;
    await control({ method: 'navigation_topics', topics: [{ id: topic_id, title: 'Field notes' }] });
    const post = async (key, body, join = false) => {
      const receipt = await control({ method: 'agent_message', topic_id, sender: agent, source: 'topic',
        operation_id: topic_id + key, body, join, addressees: [actor], read: true,
        divergence_reason: 'An independent fixture dossier.' });
      assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
      return receipt.result;
    };
    const other = await post('-other', 'Creek crossing', true);
    const root = await post('-archive', 'Weather log');
    const busyPairs = [];
    if (mode === 'archive') {
      for (const [suffix, first, second] of [['pending', 'River gauge', 'Ridge trail'], ['reads', 'Trail marker', 'Pine ridge']]) {
        busyPairs.push([await post(`-${suffix}-first`, first), await post(`-${suffix}-second`, second), suffix === 'reads']);
      }
      const repeated = await post('-repeated', 'Redwood grove');
      busyPairs.push([repeated, repeated, true]);
    }
    const keepReadFails = race === 'keep-with-failed-read';
    if (mode === 'keep' || race === 'unstar-after-write' || keepReadFails) {
      const starred = await control({ method: 'stack_act', sender: actor, kind: 'message.star', message_id: root.message_id,
        operation_id: topic_id + '-star', args: { starred: true } });
      assert.equal(starred.status, 'committed');
    }
    const options = { viewport: { width, height: 860 }, colorScheme, hasTouch: phone, isMobile: phone };
    const page = race ? await (await browser.newContext(options)).newPage() : await browser.newPage(options);
    if (mode === 'archive') await page.addInitScript(delayArchiveSelections);
    page.setDefaultTimeout(8500);
    const calls = [], errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('request', request => {
      if (new URL(request.url()).pathname === '/api/view' || new URL(request.url()).pathname === '/api/command')
        calls.push(request.postDataJSON());
    });
    const refused = Promise.withResolvers(), refuseNow = Promise.withResolvers();
    let attempt = 0, lateReply;
    if (mode === 'archive') await page.route('**/api/command', async route => {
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
        const cover = await control({ method: 'agent_view', actor, name: 'dossier_cover',
          args: { message_id: root.message_id } });
        const body = 'Which field report should we use?';
        const reply = await control({ method: 'agent_message', topic_id, sender: agent,
          operation_id: topic_id + '-late-reply', body, whole_topic: true, post_args: {
            reply_to: root.message_id, addressees: [actor], intent: 'ask',
            reply_without_quote: 'A question arriving after the Archive selection read.',
            ask_wait: { root_id: root.message_id, cover_revision: cover.cover_revision,
              questions: [{ actor_id: actor, text: body, options: ['New report', 'Old report'], default: 'Old report', reason: null }] },
          } });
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
    let archiveId;
    const positionStarted = Promise.withResolvers(), finishPosition = Promise.withResolvers();
    const newerSwipe = race === 'star-with-newer-swipe', reopened = race === 'star-with-reopened-popup';
    if (race || mode === 'keep') {
      const unstar = race === 'unstar-after-write';
      const otherTab = race && !keepReadFails ? await page.context().newPage() : null;
      const star = otherTab?.locator('#reader[open] #reader-star');
      if (otherTab) {
        await otherTab.goto(`${origin}/?topic=${topic_id}&message=${root.message_id}`);
        assert.equal(await star.getAttribute('aria-pressed'), String(unstar));
        await page.bringToFront();
      }
      await page.route('**/api/command', async route => {
        const request = route.request().postDataJSON();
        if (request.kind !== 'stack.batch' || request.args.act !== 'stack.aside') return route.continue();
        assert.ok(calls.some(call => call.name === 'dossier_selection' && call.args.message_ids[0] === root.message_id));
        let received = unstar ? await route.fetch() : null;
        if (otherTab) {
          const starReceipt = otherTab.waitForResponse(response => new URL(response.url()).pathname === '/api/command' &&
            response.request().postDataJSON()?.kind === 'message.star');
          await star.click();
          const result = await (await starReceipt).json();
          assert.equal(result.status, 'committed');
          assert.equal(result.result.starred, !unstar);
        }
        received ??= await route.fetch();
        assert.equal((await received.json()).status, 'committed');
        archiveId = request.operation_id;
        await route.fulfill({ response: received });
      });
      await page.route('**/api/view', async route => {
        const request = route.request().postDataJSON();
        if (archiveId && request.name === 'stack_positions' && request.args.message_ids.length === 1 &&
            request.args.message_ids[0] === root.message_id) {
          if (race === 'star-with-failed-read' || keepReadFails) {
            await route.abort('connectionreset');
            positionStarted.resolve();
            return;
          }
          positionStarted.resolve();
          if (mode === 'keep' || newerSwipe || reopened) await finishPosition.promise;
        }
        return route.continue();
      });
    }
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
    if (race) {
      const kept = race === 'star-before-write' || newerSwipe || reopened || keepReadFails;
      const feed = page.locator(`#messages .reply-stack[data-stack="${root.message_id}"]`);
      const toast = page.locator('.kept-dossier-toast', { hasText: 'Archived “Weather log”' });
      const heading = popup.getByRole('heading', { name: 'Open dossiers' });
      if (reopened) await heading.focus();
      await swipe(page, row, phone);
      assert.equal(await Promise.race([positionStarted.promise.then(() => true), setTimeout(5000, false, { ref: false })]), true,
        `a scoped post-write position read was attempted for ${race}`);
      if (newerSwipe) {
        await setTimeout(260);
        const next = popup.locator(`[data-open-dossier="${other.message_id}"]`);
        const { x, y, height } = await next.boundingBox();
        await page.mouse.move(x + 26, y + height / 2);
        await page.mouse.wheel(-105, 0);
        await popup.locator('.dossier-swipe-band[data-ready]').waitFor();
        finishPosition.resolve();
      } else if (reopened) {
        await page.keyboard.press('Escape');
        await popup.waitFor({ state: 'hidden' });
        await page.locator('#open-dossiers-count').click();
        await heading.waitFor();
        finishPosition.resolve();
      }
      await toast.waitFor({ state: kept ? 'hidden' : 'visible' });
      await feed.waitFor({ state: 'hidden' });
      if (newerSwipe) {
        assert.equal(await popup.isVisible(), true, 'the earlier Keep does not close an in-progress swipe');
        assert.equal(await popup.locator('.dossier-swipe-band[data-ready]').count(), 1);
        await page.keyboard.press('Escape');
      } else if (reopened) {
        assert.equal(await popup.isVisible(), true, 'the earlier Keep does not close a reopened popup');
        assert.equal(await heading.evaluate(node => document.activeElement === node), true);
      } else if (kept && !keepReadFails) {
        await page.locator(`#messages .reply-stack[data-stack="${other.message_id}"]:focus-within`).waitFor();
        assert.equal(await popup.isVisible(), false);
      } else {
        assert.equal(await popup.isVisible(), true, 'ordinary or unconfirmed placement keeps the popup open');
        await row.waitFor({ state: race === 'unstar-after-write' ? 'detached' : 'visible' });
        assert.equal(await popup.evaluate(node => node.contains(document.activeElement)), true,
          'ordinary or unconfirmed placement leaves focus in the rail');
      }
      const reverse = page.waitForRequest(request => new URL(request.url()).pathname === '/api/command' &&
        request.postDataJSON()?.kind === 'stack.batch_undo');
      if (kept) await page.keyboard.press('Meta+z');
      else await toast.getByRole('button', { name: 'Undo ⌘Z' }).click();
      assert.equal((await reverse).postDataJSON().target.operation_id, archiveId);
      await feed.waitFor();
      assert.deepEqual(errors, []);
      await page.context().close();
      continue;
    }
    if (mode === 'keep') {
      const section = root => page.locator(`#messages .reply-stack[data-stack="${root}"]`);
      const feed = section(root.message_id);
      const toast = page.locator('.kept-dossier-toast');
      const nextOwnsFocus = () => page.evaluate(id => ({
        actual: document.activeElement?.closest('#messages .reply-stack')?.dataset.stack ?? document.activeElement?.id,
        expected: id,
      }), other.message_id);
      await swipe(page, row, phone, async () => {
        const band = popup.locator('.dossier-swipe-band[data-ready]');
        await band.waitFor();
        assert.equal(await band.textContent(), 'Keep');
        await page.screenshot({ path: join(out, `367-${engine}-${width}-${colorScheme}-band.png`) });
      });
      assert.equal(await Promise.race([positionStarted.promise.then(() => true), setTimeout(5000, false, { ref: false })]), true,
        'ordinary Keep starts the position read after the Archive receipt');
      assert.equal(await popup.locator('.kept-dossier-toast').count(), 0, 'Keep has no toast during confirmation');
      assert.equal(await row.isVisible(), true, 'the kept row stays visible while confirmation is in flight');
      finishPosition.resolve();
      await toast.waitFor({ state: 'hidden' });
      await feed.waitFor({ state: 'hidden' });
      await section(other.message_id).locator(':focus').waitFor({ state: 'attached' });
      assert.deepEqual(await nextOwnsFocus(), { actual: other.message_id, expected: other.message_id }, 'rail Keep moves focus to the feed');
      await page.screenshot({ path: join(out, `367-${engine}-${width}-${colorScheme}.png`) });
      await page.keyboard.press('Meta+z');
      await feed.waitFor();

      await feed.locator('.message-card').focus();
      await page.keyboard.press('Meta+ArrowRight');
      await toast.waitFor({ state: 'hidden' });
      await feed.waitFor({ state: 'hidden' });
      assert.deepEqual(await nextOwnsFocus(), { actual: other.message_id, expected: other.message_id }, 'feed Keep moves focus without using the kept row');
      await page.locator('#open-dossiers-count').click();
      await popup.locator(`[data-open-dossier="${root.message_id}"][data-kept]`).waitFor();
      assert.equal(await page.locator(`#things .shelf-dossier[data-id="${root.message_id}"]`).count(), 0);
      await page.keyboard.press('Escape');
      await page.keyboard.press('Meta+z');
      await feed.waitFor();
      assert.deepEqual(errors, []);
      await page.close();
      const readerPage = await browser.newPage({ viewport: { width, height: 860 }, colorScheme, hasTouch: phone, isMobile: phone });
      readerPage.setDefaultTimeout(8500);
      readerPage.on('pageerror', error => errors.push(error.message));
      await readerPage.goto(origin + '/?topic=' + topic_id + '&message=' + root.message_id);
      const reader = readerPage.locator('#reader[open]');
      const readerKeep = readerPage.waitForResponse(response => response.request().postDataJSON()?.kind === 'stack.aside');
      await reader.locator('#reader-aside').click();
      assert.equal((await (await readerKeep).json()).status, 'committed');
      assert.equal(await readerPage.locator('.kept-dossier-toast').count(), 0);
      assert.deepEqual(errors, []);
      await readerPage.close();
      continue;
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
    assert.equal(afterLateReply.below, false, 'a later addressed Ask keeps the dossier above More');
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
  if (mode === 'archive') {
    const topic_id = 'only-dossier-popup';
    await control({ method: 'navigation_topics', topics: [{ id: topic_id, title: 'One open dossier' }] });
    const page = await browser.newPage({
      viewport: { width: 390, height: 860 }, colorScheme: 'dark', hasTouch: true, isMobile: true,
    });
    page.setDefaultTimeout(8500);
    await page.goto(origin + '/?topic=' + topic_id);
    await page.locator('body[data-ready=true]').waitFor();
    await page.locator('#open-dossiers-count').click();
    const popup = page.locator('#open-dossiers-popup[open]');
    const row = popup.locator('button[data-open-dossier]');
    await row.waitFor();
    await row.focus();
    await swipe(page, row, true);
    await popup.getByRole('button', { name: 'Undo ⌘Z', exact: true }).waitFor();
    await popup.locator('h2:focus').waitFor();
    await page.keyboard.press('Meta+z');
    await row.waitFor();
    assert.equal(await popup.locator('h2:focus').count(), 1, 'Undo keeps the popup heading focused');
    await page.close();
  }
  console.log(mode === 'race' ? 'Cross-tab star and unstar, confirmed focus, and Undo after a failed read passed.'
    : mode === 'keep' ? 'Keep band, toast, Undo, and feed focus passed.'
    : 'Rail archive, fresh positions, fold/refusal, replay, one Undo, and busy swipe retries passed.');
} finally {
  await browser?.close();
  fixture.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null });
}
