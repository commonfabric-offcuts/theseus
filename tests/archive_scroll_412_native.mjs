import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { setTimeout } from 'node:timers/promises';
import { fixtureControl } from './fixture_control.mjs';

const engines = process.env.AIM_ENGINE ? [process.env.AIM_ENGINE] : ['chromium', 'webkit'];
const widths = process.env.AIM_WIDTH ? [Number(process.env.AIM_WIDTH)] : [1280, 390];
const baseline = process.argv.includes('--baseline');
const playwright = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const positions = [['top', 0], ['middle', .5], ['bottom', 1]];
const railRows = '#things [data-open-dossier]';
const outer = '#things', inner = '#things .open-dossiers-list';

async function committed(request) {
  const receipt = await control(request);
  assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
  return receipt.result;
}
async function seed(facts, engine, width) {
  const topic = `archive-scroll-412-${engine}-${width}`;
  await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'The field notebook' }] });
  const posted = [];
  for (let index = 0; index < 37; index++) {
    posted.push(await committed({ method: 'agent_message', topic_id: topic, sender: facts.agent, source: 'topic',
      operation_id: `${topic}-message-${index}`, join: index === 0, read: true,
      body: `Field observation ${index}`, divergence_reason: 'Independent fixture dossier.' }));
  }
  for (const item of posted.slice(0, 8)) {
    await committed({ method: 'stack_act', topic_id: topic, sender: facts.actor, kind: 'stack.aside',
      message_id: item.message_id, operation_id: `${topic}-shelf-${item.seq}`, args: { through: item.seq } });
  }
  for (let index = 0; index < 14; index++) {
    await committed({ method: 'agent_page', topic_id: topic, operation_id: `${topic}-note-${index}`,
      item_id: `${topic}-note-${index}`, title: `Notebook entry ${index}`, body: 'Retained field notes.' });
  }
  return { topic, feed: posted.slice(-4).reverse().map(item => item.message_id) };
}
function archiveTarget(request) {
  if (!request.url().endsWith('/api/command')) return null;
  const call = request.postDataJSON();
  if (call?.kind === 'stack.aside' && call.args.through !== null) return call.target.message_id;
  if (call?.kind === 'stack.batch' && call.args.act === 'stack.aside' && call.args.targets[0].through !== null)
    return call.args.targets[0].message_id;
  return null;
}
async function swipe(page, target, width, engine, isRow) {
  const bounds = await target.boundingBox();
  const x = Math.round(bounds.x + 18), y = Math.round(bounds.y + bounds.height / 2);
  if (width === 1280 || engine === 'webkit') {
    // Playwright's WebKit input supports a trackpad-style wheel at both widths.
    await page.mouse.move(x, y);
    await page.mouse.wheel(-108, 0);
    if (isRow) await page.locator('#things .dossier-swipe-band[data-ready]').waitFor({ timeout: 3000 });
    await page.mouse.move(x + 12, y);
    return;
  }
  const cdp = await page.context().newCDPSession(page);
  try {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x + 65, y }] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x + 108, y }] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  } finally { await cdp.detach(); }
}

const scroll = (page, selector, ratio) => page.locator(selector).evaluate((port, fraction) => {
  port.scrollTop = (port.scrollHeight - port.clientHeight) * fraction;
}, ratio);
const recordRail = (page, before) => page.locator(outer).evaluate((port, observed) => {
  const frame = port.getBoundingClientRect();
  const max = port.scrollHeight - port.clientHeight;
  if (observed) {
    const anchors = [...port.querySelectorAll('[data-scroll412]')];
    for (const anchor of anchors) {
      const rect = anchor.getBoundingClientRect();
      if (!rect.height) continue;
      const before = observed.rows[Number(anchor.dataset.scroll412)];
      const after = rect.top - frame.top;
      const desired = Math.max(0, Math.min(max, port.scrollTop + after - before));
      return { scroll: port.scrollTop, max, before, after, desired };
    }
    return { scroll: port.scrollTop, max, desired: null };
  }
  const rows = [];
  const candidates = port.querySelectorAll('.things-sec > summary, .things-list > li, [data-open-dossier], .archive-shelf-head, .shelf-dossier');
  for (const anchor of candidates) {
    delete anchor.dataset.scroll412;
    const rect = anchor.getBoundingClientRect();
    if (!rect.height || rect.top < frame.top || rect.bottom > frame.bottom) continue;
    const list = anchor.closest('.open-dossiers-list');
    if (list && rect.bottom > list.getBoundingClientRect().bottom) continue;
    anchor.dataset.scroll412 = String(rows.length);
    rows.push(rect.top - frame.top);
  }
  return { scroll: port.scrollTop, max, rows };
}, before);
const row = (page, id) => page.locator(`#things [data-open-dossier="${id}"]`);
async function visibleRows(page) {
  return page.locator(inner).evaluate(port => {
    const frame = port.getBoundingClientRect(), rail = port.closest('#things').getBoundingClientRect();
    const top = Math.max(frame.top, rail.top, 0);
    const bottom = Math.min(frame.bottom, rail.bottom, innerHeight);
    return [...port.querySelectorAll('[data-open-dossier]')].filter(node => {
      const rect = node.getBoundingClientRect();
      return rect.height && rect.top >= top && rect.bottom <= bottom;
    }).map(node => node.dataset.openDossier);
  });
}
async function spot(page, id) {
  return row(page, id).evaluate(node => {
    const port = node.closest('.open-dossiers-list');
    const rail = node.closest('#things');
    return { y: node.getBoundingClientRect().top, scroll: port.scrollTop, rail: rail.scrollTop,
      top: port.getBoundingClientRect().top, max: port.scrollHeight - port.clientHeight };
  });
}
function stableAnchor(before, after, label) {
  const desired = Math.max(0, Math.min(after.max, after.scroll + after.y - after.top - (before.y - before.top)));
  assert.ok(Math.abs(after.scroll - desired) <= 1, JSON.stringify({ label, before, after, desired }));
  assert.ok(Math.abs(after.rail - before.rail) <= 1, JSON.stringify({ label, before, after }));
}

function observeFlights() {
  window.archive412Flights = [];
  new MutationObserver(records => {
    for (const record of records) for (const node of record.addedNodes) {
      if (!node.classList?.contains('shelf-ghost')) continue;
      const frame = node.getAnimations()[0]?.effect.getKeyframes().at(-1);
      if (!frame) continue;
      const target = new DOMMatrixReadOnly(frame.transform);
      window.archive412Flights.push({
        x: parseFloat(node.style.left) + target.m41,
        y: parseFloat(node.style.top) + target.m42,
        replica: Boolean(document.querySelector('.shelf-landing')),
      });
    }
  }).observe(document, { childList: true, subtree: true });
}
async function checkRetarget(page, swipeTitle, size) {
  await scroll(page, outer, 1);
  await swipeTitle();
  const ghost = page.locator('.shelf-ghost');
  await ghost.waitFor({ state: 'attached' });
  await ghost.evaluate(node => node.getAnimations()[0].pause());
  const target = page.locator('#things .shelf-dossier.shelf-landing');
  assert.equal(await target.count(), 1, 'the replica starts in view');
  const original = await target.boundingBox();
  await page.getByRole('button', { name: 'List', exact: true }).click();
  const moved = await target.boundingBox();
  assert.ok(Math.abs(original.width - moved.width) > 5, 'List changes the replica geometry');
  const destination = () => ghost.evaluate(node => {
    const frame = node.getAnimations()[0].effect.getKeyframes().at(-1);
    const transform = new DOMMatrixReadOnly(frame.transform);
    return { x: parseFloat(node.style.left) + transform.m41, y: parseFloat(node.style.top) + transform.m42,
      width: parseFloat(node.style.width) * transform.m11 };
  });
  // A List click can also scroll the rail. Compare both boxes in one frame
  // after the pending scroll event has had a chance to retarget the flight.
  await page.waitForFunction(() => {
    const flying = document.querySelector('.shelf-ghost');
    const replica = document.querySelector('#things .shelf-dossier.shelf-landing');
    const frame = flying?.getAnimations()[0]?.effect.getKeyframes().at(-1);
    if (!frame || !replica) return false;
    const transform = new DOMMatrixReadOnly(frame.transform);
    const at = replica.getBoundingClientRect();
    return Math.abs(parseFloat(flying.style.left) + transform.m41 - at.left) < 1 &&
      Math.abs(parseFloat(flying.style.top) + transform.m42 - at.top) < 1 &&
      Math.abs(parseFloat(flying.style.width) * transform.m11 - at.width) < 1;
  }, null, { timeout: 1000 });
  await scroll(page, outer, 0);
  const limit = Date.now() + 250;
  while (Date.now() < limit) {
    const corner = await destination();
    if (Math.abs(corner.x - (size.width - 72)) < 1 && Math.abs(corner.y - (size.height - 56)) < 1) {
      await ghost.evaluate(node => node.getAnimations()[0].play());
      return;
    }
    await setTimeout(16);
  }
  assert.fail('moving the rail during the flight did not redirect it to the corner');
}

async function cell(browser, facts, seed, engine, width) {
  const context = await browser.newContext({ viewport: { width, height: 850 }, hasTouch: width === 390,
    isMobile: width === 390 && engine === 'chromium', colorScheme: width === 390 ? 'dark' : 'light' });
  await context.addInitScript(observeFlights);
  const page = await context.newPage(), result = { engine, width, baseline, feed: {}, row: {} };
  page.setDefaultTimeout(10000);
  const calls = [], faults = [], selections = [];
  page.on('pageerror', error => faults.push(error.message));
  page.on('request', request => {
    const id = archiveTarget(request);
    if (id) calls.push(id);
    if (request.url().endsWith('/api/view') && request.postDataJSON()?.name === 'dossier_selection')
      selections.push(request.postDataJSON().args.message_ids);
  });
  const response = id => page.waitForResponse(entry => archiveTarget(entry.request()) === id).then(entry => entry.json());
  const openRail = async () => {
    const button = page.locator('#things-open[aria-expanded=false]');
    if (await button.isVisible()) await button.tap();
    await page.locator(railRows).first().waitFor({ state: 'visible' });
  };
  const band = page.locator('#things .dossier-swipe-band[data-ready]');
  const press = async (target, isRow) => {
    if (!isRow) await target.scrollIntoViewIfNeeded();
    await swipe(page, target, width, engine, isRow);
  };
  try {
    await page.goto(`${facts.origin}/?topic=${seed.topic}`);
    await page.locator('body[data-ready=true]').waitFor();
    await openRail();
    await page.locator('#things [data-key=notebook] [data-page-id]').first().waitFor({ state: 'attached' });
    for (const [index, [name, ratio]] of positions.entries()) {
      if (width === 390) await openRail();
      const id = seed.feed[index], title = page.locator(`#messages>.reply-stack[data-dossier="${id}"] .stack-head .stack-name`).first();
      if (width === 1280) await title.scrollIntoViewIfNeeded();
      await scroll(page, outer, ratio);
      const before = await recordRail(page), answered = response(id);
      answered.catch(() => {});
      const flightsBefore = await page.evaluate(() => window.archive412Flights.length);
      let closedScroll;
      if (width === 390) {
        await page.keyboard.press('Escape');
        await page.locator('#things-open[aria-expanded=false]').waitFor();
        closedScroll = await page.locator(outer).evaluate(port => port.scrollTop);
      }
      await press(title, false);
      assert.equal((await answered).status, 'committed');
      await page.locator('.shelf-ghost').waitFor({ state: 'hidden' });
      const after = await recordRail(page, before);
      const flights = await page.evaluate(since => window.archive412Flights.slice(since), flightsBefore);
      result.feed[name] = { startScroll: before.scroll, ...after, flights };
      if (!baseline) {
        if (width === 390) {
          assert.deepEqual(flights, [], 'the closed phone rail receives no desktop flight');
          assert.ok(Math.abs(after.scroll - Math.min(closedScroll, after.max)) <= 1,
            JSON.stringify({ name, closedScroll, after }));
        } else {
          assert.ok(after.desired !== null && Math.abs(after.scroll - after.desired) <= 1,
            JSON.stringify({ name, before, after }));
        }
        if (width === 1280 && name === 'top') {
          assert.equal(flights.length, 1);
          assert.equal(flights[0].replica, false);
          assert.ok(Math.abs(flights[0].x - (width - 72)) < 1 && Math.abs(flights[0].y - (850 - 56)) < 1);
        } else if (width === 1280 && name === 'bottom') assert.equal(flights[0]?.replica, true, 'an in-view replica receives the flight');
      }
    }
    if (width === 390) await openRail();
    if (width === 1280 && !baseline) {
      const id = seed.feed[3], title = page.locator(`#messages>.reply-stack[data-dossier="${id}"] .stack-head .stack-name`).first();
      await title.scrollIntoViewIfNeeded();
      const answered = response(id);
      answered.catch(() => {});
      await checkRetarget(page, () => press(title, false), { width, height: 850 });
      assert.equal((await answered).status, 'committed');
      await page.locator('.shelf-ghost').waitFor({ state: 'hidden' });
      result.retargeted = true;
    }
    for (const [name, ratio] of [...positions, ['both-ports', 1]]) {
      await setTimeout(300);
      if (name === 'bottom') await page.emulateMedia({ reducedMotion: 'reduce' });
      await scroll(page, outer, 0);
      await scroll(page, inner, ratio);
      if (name === 'both-ports') await page.locator(outer).evaluate(port => {
        const list = port.querySelector('.open-dossiers-list').getBoundingClientRect();
        port.scrollTop = list.top - port.getBoundingClientRect().top + 50;
      });
      const visible = await visibleRows(page);
      const [id, survivor] = name === 'both-ports' ? [visible.at(-1), visible[0]] : visible;
      assert.ok(survivor, `visible row pair at ${name}`);
      const before = await spot(page, survivor);
      const arrived = Promise.withResolvers(), release = Promise.withResolvers();
      const hold = async route => {
        if (archiveTarget(route.request()) === id) { arrived.resolve(); await release.promise; }
        return route.continue();
      };
      await page.route('**/api/command', hold);
      try {
        const target = row(page, id), accepted = response(id);
        accepted.catch(() => {});
        result.row[name] = { id, before };
        await press(target, true);
        await Promise.race([arrived.promise, accepted]);
        await target.waitFor({ state: 'hidden' });
        const folded = await spot(page, survivor);
        if (name === 'middle') {
          // The second gesture has another target, so it cannot be mistaken
          // for inertia on the same row. The first command remains held.
          const [second] = await visibleRows(page);
          assert.notEqual(second, id);
          await setTimeout(300);
          await press(row(page, second), true);
          await page.getByText('A dossier change is still running. Swipe again when it finishes.', { exact: true }).waitFor();
          assert.equal(calls.includes(second), false);
        }
        release.resolve();
        assert.equal((await accepted).status, 'committed');
        await target.waitFor({ state: 'detached' });
        const settled = await spot(page, survivor);
        result.row[name] = { before, folded, settled };
        if (!baseline) {
          stableAnchor(before, folded, name + ' fold');
          stableAnchor(before, settled, name + ' receipt');
        }
        assert.equal(calls.filter(targetId => targetId === id).length, 1);
        assert.equal(await band.count(), 0);
        if (name === 'bottom') {
          const [undoAnchor] = await visibleRows(page);
          const beforeUndo = await spot(page, undoAnchor);
          await page.getByRole('button', { name: 'Undo ⌘Z', exact: true }).click();
          await target.waitFor();
          const afterUndo = await spot(page, undoAnchor);
          result.undo = { before: beforeUndo, after: afterUndo, reducedMotion: true };
          if (!baseline) stableAnchor(beforeUndo, afterUndo, 'Undo with reduced motion');
        }
      } finally {
        release.resolve();
        await page.unroute('**/api/command', hold);
      }
    }
    await setTimeout(300);
    await scroll(page, outer, 0);
    await scroll(page, inner, .5);
    const [refusedId, survivor] = await visibleRows(page);
    const refusedRow = row(page, refusedId);
    await refusedRow.focus();
    const beforeRefusal = await spot(page, survivor);
    const reached = Promise.withResolvers(), release = Promise.withResolvers();
    const refuse = async route => {
      if (archiveTarget(route.request()) !== refusedId) return route.continue();
      const call = route.request().postDataJSON();
      reached.resolve();
      await release.promise;
      return route.fulfill({ json: { instance_id: call.instance_id, operation_id: call.operation_id,
        kind: call.kind, status: 'rejected', error: { code: 'BATCH_REFUSED',
          details: { refusals: [{ code: 'REVISION_CONFLICT', message: 'The dossier changed.' }] } } } });
    };
    await page.route('**/api/command', refuse);
    try {
      const answered = response(refusedId);
      answered.catch(() => {});
      await press(refusedRow, true);
      await Promise.race([reached.promise, answered]);
      await refusedRow.waitFor({ state: 'hidden' });
      const folded = await spot(page, survivor);
      release.resolve();
      assert.equal((await answered).status, 'rejected');
      await refusedRow.waitFor({ state: 'visible' });
      assert.equal(await refusedRow.evaluate(node => node.ownerDocument.activeElement === node), true);
      const restored = await spot(page, survivor);
      result.refused = { before: beforeRefusal, folded, restored };
      if (!baseline) {
        stableAnchor(beforeRefusal, folded, 'refused archive before receipt');
        stableAnchor(beforeRefusal, restored, 'refused archive after receipt');
      }
    } finally {
      release.resolve();
      await page.unroute('**/api/command', refuse);
    }
    if (!baseline) {
      await scroll(page, inner, .5);
      const [anchor, target] = await visibleRows(page);
      assert.ok(anchor && target && anchor !== target, 'two rows are in view before the live reply');
      const before = await spot(page, anchor);
      await committed({ method: 'agent_message', topic_id: seed.topic, sender: facts.agent, source: 'topic',
        operation_id: `${seed.topic}-raise-dossier`, reply_to: target,
        reply_without_quote: 'The update applies to the whole field observation.', body: 'Field note updated.' });
      await page.waitForFunction(({ selector, root }) => document.querySelector(selector)?.dataset.openDossier === root,
        { selector: railRows, root: target });
      const after = await spot(page, anchor);
      stableAnchor(before, after, 'visible reply raises another row');
      assert.equal(await row(page, target).count(), 1);
      result.replyOrder = { anchor, target, before, after };
    }
    assert.deepEqual(faults, []);
    if (!baseline) {
      result.refill = {};
      for (const scrollDuringFold of [false, true]) {
        // Each refill starts with exactly 40 rows displayed and more waiting.
        const variant = scrollDuringFold ? 'readerScroll' : 'stationaryReader';
        const topic = `${seed.topic}-${variant}`;
        await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'More field notes' }] });
        for (let index = 0; index < 42; index++) {
          await committed({ method: 'agent_message', topic_id: topic, sender: facts.agent,
            source: 'topic', operation_id: `${topic}-${index}`, read: true, join: index === 0,
            body: `Refill sample ${index}`, divergence_reason: 'Independent fixture dossier.' });
        }
        const refillPage = await context.newPage();
        const refillFaults = [];
        refillPage.on('pageerror', error => refillFaults.push(error.message));
        await refillPage.goto(`${facts.origin}/?topic=${topic}`);
        await refillPage.locator('body[data-ready=true]').waitFor();
        if (width === 390) await refillPage.locator('#things-open[aria-expanded=false]').tap();
        const rows = refillPage.locator(railRows);
        await refillPage.waitForFunction(selector => document.querySelectorAll(selector).length === 40, railRows);
        await scroll(refillPage, outer, 0);
        await scroll(refillPage, inner, 1);
        const last = rows.last(), id = await last.getAttribute('data-open-dossier');
        await last.scrollIntoViewIfNeeded();
        const survivor = (await visibleRows(refillPage)).find(root => root !== id);
        const before = await spot(refillPage, survivor);
        const arrived = Promise.withResolvers(), release = Promise.withResolvers();
        const hold = async route => {
          if (archiveTarget(route.request()) === id) { arrived.resolve(); await release.promise; }
          return route.continue();
        };
        await refillPage.route('**/api/command', hold);
        try {
          const answered = refillPage.waitForResponse(entry => archiveTarget(entry.request()) === id)
            .then(entry => entry.json());
          answered.catch(() => {});
          await swipe(refillPage, last, width, engine, true);
          await Promise.race([arrived.promise, answered]);
          await row(refillPage, id).waitFor({ state: 'hidden' });
          const clamped = await spot(refillPage, survivor);
          assert.ok(clamped.max < before.max && clamped.scroll < before.scroll,
            JSON.stringify({ before, clamped }));
          let anchor = survivor, expected = before;
          if (scrollDuringFold) {
            await refillPage.locator(inner).hover();
            await refillPage.mouse.wheel(0, -220);
            await refillPage.waitForFunction(({ selector, top }) =>
              document.querySelector(selector).scrollTop < top - 50, { selector: inner, top: clamped.scroll });
            [anchor] = await visibleRows(refillPage);
            expected = await spot(refillPage, anchor);
          }
          release.resolve();
          assert.equal((await answered).status, 'committed');
          await row(refillPage, id).waitFor({ state: 'detached' });
          assert.equal(await rows.count(), 40, 'the existing read fills the first page');
          const refilled = await spot(refillPage, anchor);
          assert.ok(refilled.max >= before.max - 1, 'the old bottom is reachable again');
          stableAnchor(expected, refilled, scrollDuringFold ? 'reader scroll wins' : 'refill restores pre-fold anchor');
          result.refill[variant] = { before, clamped, expected, refilled };
          assert.deepEqual(refillFaults, []);
        } finally {
          release.resolve();
          await refillPage.close();
        }
      }
    }
  } finally {
    console.log(JSON.stringify({ ...result, calls, selections, faults }));
    await context.close();
  }
}

try {
  const facts = await control({ method: 'ready' });
  for (const engine of engines) {
    const browser = await playwright[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
    try {
      // Each cell starts from the same isolated seeded state.
      for (const width of widths) {
        const data = await seed(facts, engine, width);
        await cell(browser, facts, data, engine, width);
      }
    } finally { await browser.close(); }
  }
} finally {
  fixture.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null }, errors());
}
