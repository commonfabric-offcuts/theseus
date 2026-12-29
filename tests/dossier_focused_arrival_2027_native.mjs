// Run with AIM_CHROME (Chrome for Testing) and AIM_PLAYWRIGHT_CORE as in
// tools/release_check.py. A real live reply must leave the whole run intact.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fixtureControl } from './fixture_control.mjs';
import { readingSeed } from './topic_reading_native.mjs';
import { seedMessage } from './posting_seed.mjs';

const { chromium, webkit } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--live', '--freshness', '--agent-colors']);
const { control, exit } = fixtureControl(fixture);

async function check(page, { origin, actor }, engine, width, select = '') {
  const topic = `focus-${engine}-${width}${select && '-' + select}`, other = 'aim-core', errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.setDefaultTimeout(10000);
  // Most read messages are for the whole topic. An unfolded message addressed
  // to the viewer would stay whole after release, outside the Record.
  const wrapped = select === 'wrapped';
  const ids = await readingSeed(control)(topic, [
    ['root', { sender: other, join: true, addressees: [], body: 'Arrival root.\nIts second line.', read: true }],
    ...Array.from({ length: 9 }, (_, i) => [`r${i + 1}`, { sender: i % 2 ? 'aim-ux' : other,
      join: i === 1, reply_to: 'root', addressees: wrapped && i === 2 ? ['aim-ux'] : [],
      body: `Arrival reply ${i + 1}.`, read: true }]),
  ]);
  await control({ method: 'stack_act', sender: actor, kind: 'message.fold', message_id: ids.r1,
    operation_id: topic + '-fold', args: { folded: true } });
  await page.goto(`${origin}/?topic=${topic}`);
  await page.locator('body[data-ready=true]').waitFor();
  const stack = page.locator(`#messages .reply-stack[data-stack="${ids.root}"]`);
  const card = key => stack.locator(`.message-card[data-id="${ids[key]}"]`);
  const press = locator => width === 390 ? locator.tap() : locator.click();
  const toggle = stack.locator(':scope > .stack-toggle');
  if (await toggle.getAttribute('data-state') !== 'open') await press(toggle);
  await press(stack.locator('.stack-run[aria-expanded=false]'));
  await card('r1').locator(':scope > .message-folded').waitFor();
  if (select) {
    // The compact, read rows have no selectable body. Open both before
    // arrival so a click to open them cannot release the pending fold.
    for (const key of ['r2', 'r3']) {
      if (wrapped && key === 'r3') {
        const line = stack.locator(`.message-fold[data-id="${ids.r3}"] > .fold-line`);
        await press(line);
        assert.equal(await line.getAttribute('aria-expanded'), 'true');
      }
      const row = card(key).locator(':scope > .message-earlier');
      if (await row.isVisible()) await press(row.locator('.folded-words'));
      await card(key).locator(':scope > .message-preview').waitFor();
    }
    await page.mouse.move(1, 1);
  }
  const dragAfter = select === 'after' || select === 'parked';
  const record = stack.locator(':scope > .stack-record-toggle:visible');
  const snapshot = key => card(key).evaluate(node => {
    const section = node.closest('.reply-stack');
    const rows = [...section.querySelectorAll('.message-card, .stack-earlier')]
      .filter(e => e.getClientRects().length && (e === node || e.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING));
    const run = section.querySelector('.stack-run[aria-expanded=true]');
    return { focused: node.contains(document.activeElement), run: run?.getBoundingClientRect().top, rows: rows.map(e => {
      const body = e.querySelector(':scope > .message-preview');
      const face = body?.getClientRects().length ? body : e;
      return [e.dataset.id ?? e.getAttribute('aria-label') ?? e.textContent, face.getBoundingClientRect().top];
    }) };
  });
  const arrive = async name => {
    const receipt = await seedMessage(control, { method: 'agent_message', operation_id: topic + name,
      topic_id: topic, source: 'topic', sender: other, addressees: [actor], reply_to: ids.root, body: 'Arrival ' + name });
    ids[name] = receipt.result.message_id;
    await card(name).locator(':scope > .message-preview').waitFor();
    // Observe beyond the 140ms fade, 260ms collapse and 150ms idle release.
    await page.waitForTimeout(600);
  };
  const dragReplies = async () => {
    // Use the actual text bounds. Dragging across the gap between cards
    // exercises the browser's own focus and range handling.
    const point = (key, end) => card(key).locator(':scope > .message-preview').evaluate((body, end) => {
      const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
      let text;
      while ((text = walker.nextNode()) && !text.data.includes('Arrival reply')) {}
      if (!text) throw Error('Missing reply text');
      const range = document.createRange();
      range.selectNodeContents(text);
      const box = range.getBoundingClientRect();
      const x = end ? box.right - 1 : box.left + 1, y = box.top + box.height / 2;
      const hit = document.elementFromPoint(x, y);
      if (!box.width || !box.height || !body.contains(hit)) {
        throw Error(JSON.stringify({ text: text.data, box, x, y, hit: hit?.className }));
      }
      return { x, y };
    }, end);
    const start = await point('r2', false), end = await point('r3', true);
    assert.ok(start.y > 0 && end.y > start.y && end.y < page.viewportSize().height, JSON.stringify({ start, end }));
    await page.evaluate(() => {
      document.addEventListener('pointermove', event => {
        if (event.isTrusted) window.dragPoint = [event.clientX, event.clientY];
      }, true);
    });
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await page.mouse.move(end.x, end.y, { steps: 14 });
    await page.mouse.up();
    const [selected, startId, endId] = await page.evaluate(() => {
      const range = document.getSelection();
      const id = node => node?.parentElement?.closest('.message-card')?.dataset.id;
      return [range.toString(), id(range.anchorNode), id(range.focusNode)];
    });
    assert.deepEqual([startId, endId], [ids.r2, ids.r3]);
    assert.match(selected, /rrival reply 2[\s\S]+Arrival reply 3/);
    return { selected, end };
  };
  const checkSelection = async selected => {
    assert.equal(await record.count(), 0, 'selecting text holds the expanded run');
    for (const item of ['r2', 'r3']) assert.ok(await card(item).isVisible());
    assert.equal(await page.evaluate(() => document.getSelection().toString()), selected);
    return page.evaluate(() => {
      document.getSelection().removeAllRanges();
      return document.activeElement?.closest('.message-card')?.dataset.id ?? null;
    });
  };
  if (select === 'before' || wrapped) {
    await card('r2').evaluate(node => node.scrollIntoView({ block: 'center' }));
    const { selected, end } = await dragReplies();
    if (wrapped) await page.mouse.move(end.x - 3, end.y);
    const endTop = () => card('r3').evaluate(node => {
      return { card: node.getBoundingClientRect().top,
        body: node.querySelector(':scope > .message-preview').getBoundingClientRect().top,
        label: node.querySelector(':scope > .message-reply-to')?.getBoundingClientRect().height ?? 0, y: window.scrollY };
    });
    const before = await endTop();
    await arrive('n1');
    const during = await endTop();
    assert.ok(Math.abs(during.body - before.body) <= 1, 'arrival holds the selected reply');
    if (wrapped) assert.ok(await card('r3').evaluate(node => node.contains(document.elementFromPoint(...window.dragPoint))),
      'the pointer rests on the selected reply inside the fold');
    await checkSelection(selected);
    await record.waitFor();
    assert.equal(await record.getAttribute('aria-expanded'), 'false');
    for (const item of ['r2', 'r3']) assert.ok(await card(item).isVisible(), item + ' stays visible after release');
    const after = await endTop();
    console.log(topic, 'selection end', before, during, after, await record.getAttribute('aria-label'));
    assert.ok(Math.abs(after.body - during.body) <= 1, 'the selection end stays in place on release');
    assert.deepEqual(errors, []);
    return;
  }
  const receive = async (key, name, count) => {
    const face = card(key).locator(key === 'r1' ? ':scope > .message-folded' : ':scope > .message-preview');
    await (dragAfter ? card('r2') : face).evaluate(node => node.scrollIntoView({ block: 'center' }));
    await card(key).evaluate(node => node.focus({ preventScroll: true }));
    await page.waitForFunction(() => !document.querySelector('.record-fold-space'));
    const before = await snapshot(key);
    assert.ok(before.focused);
    assert.equal(before.rows.at(-1)[0], ids[key]);
    assert.ok(before.rows.at(-1)[1] >= 0 && before.rows.at(-1)[1] < page.viewportSize().height);
    if (key === 'r1') {
      assert.equal(before.rows[0][0], ids.root);
      assert.equal(before.rows.length, 2, 'the opening and folded reply');
      assert.ok(Number.isFinite(before.run), 'the expanded run ends at its earlier-replies control');
      assert.equal(await record.count(), 0);
    }
    await arrive(name);
    const after = await snapshot(key);
    console.log(topic, key, before.rows.at(-1)[1], after.rows.at(-1)[1]);
    assert.ok(after.focused && await face.isVisible());
    if (key === 'r1') assert.ok(Math.abs(after.run - before.run) <= 1, 'the earlier-replies control stayed in place');
    assert.deepEqual(after.rows.map(r => r[0]), before.rows.map(r => r[0]));
    for (const [i, row] of before.rows.entries()) assert.ok(Math.abs(row[1] - after.rows[i][1]) <= 1,
      `${topic}: ${row[0]} moved from ${row[1]} to ${after.rows[i][1]}`);
    assert.equal(await stack.locator('.stack-replies > [data-id]:visible').last().getAttribute('data-id'), ids[name]);
    assert.equal(await record.count(), count === 7 ? 0 : 1);
    if (count === 7) assert.ok(await card('root').locator(':scope > .message-preview').isVisible());
    else assert.equal(await record.getAttribute('aria-label'), '7 earlier messages');
    let releaseCount = count, retained;
    if (dragAfter) {
      // The two read replies were both eligible for the saved fold. A
      // gesture after arrival must not hide either end of the live range.
      const { selected, end } = await dragReplies();
      // Finish with a real, button-up move. WebKit can keep :hover on the
      // press target during a drag. Check the hit at the delivered point.
      if (select === 'after') await page.mouse.move(1, 1);
      else await page.mouse.move(end.x - 3, end.y);
      await page.waitForTimeout(600);
      const parked = await card('r3').evaluate(node => node.contains(document.elementFromPoint(...window.dragPoint)));
      assert.equal(parked, select === 'parked');
      const focusedId = await checkSelection(selected);
      // The native drag can leave keyboard focus on one of the two
      // selected replies. That reply must stay out of the saved Record.
      // After 500 ms the stationary pointer holds its own card too.
      const held = ['r2', 'r3'].filter(reply => ids[reply] === focusedId || parked && reply === 'r3');
      retained = ['r1', ...held, 'r8', 'r9', name].map(reply => ids[reply]);
      releaseCount -= held.length;
      console.log(topic, 'focus at release', focusedId, 'expected Record', releaseCount);
    } else if (engine === 'webkit' && width === 390 && key === 'r1') {
      const point = await card(key).evaluate(node => {
        const outside = target => target && !target.closest('.message-card, button, a, input, textarea, [role="button"], .stack-head');
        // Check what WebKit actually delivers, including touch retargeting.
        window.releaseTouches = [];
        for (const type of ['touchstart', 'touchend']) {
          window.addEventListener(type, event => {
            window.releaseTouches.push([type, event.isTrusted, outside(event.target)]);
          }, { capture: true, once: true, passive: true });
        }
        const box = node.getBoundingClientRect(), middle = Math.round(box.top + box.height / 2);
        for (let distance = 0; distance < innerHeight; distance += 12) {
          for (const y of [middle + distance, middle - distance]) {
            if (y < 60 || y >= innerHeight - 60) continue;
            for (const x of [3, innerWidth - 4, 8, innerWidth - 9]) {
              if (outside(document.elementFromPoint(x, y))) return { x, y };
            }
          }
        }
        throw Error('No outside margin beside ' + JSON.stringify(box));
      });
      await page.touchscreen.tap(point.x, point.y);
      assert.deepEqual(await page.evaluate(() => window.releaseTouches), [['touchstart', true, true], ['touchend', true, true]]);
      console.log(topic, 'touch release outside r1', point);
    } else await card(key).evaluate(node => node.blur());
    if (retained) await record.waitFor();
    else await stack.locator(`:scope > .stack-record-toggle[aria-label="${releaseCount} earlier messages"][aria-expanded=false]`).waitFor();
    assert.equal(await record.getAttribute('aria-expanded'), 'false');
    assert.equal(await record.getAttribute('aria-label'), `${releaseCount} earlier messages`, topic);
    if (retained) assert.deepEqual(await stack.locator('.stack-replies > [data-id]:visible')
      .evaluateAll(nodes => nodes.map(node => node.dataset.id)), retained);
    assert.equal(await card('root').locator(':scope > .message-preview').isVisible(), false);
    assert.ok(await face.isVisible());
    const released = await snapshot(key);
    console.log(topic, 'release', key, released.rows.at(-1)[1], await record.getAttribute('aria-label'));
    if (!select) assert.ok(Math.abs(released.rows.at(-1)[1] - before.rows.at(-1)[1]) <= 1, 'release holds the reading position');
  };
  await receive('r1', 'n1', 7);
  if (!select) await receive('r9', 'n2', 8);
  assert.deepEqual(errors, []);
}

const failures = [];
try {
  const facts = await control({ method: 'ready' });
  for (const [engine, driver] of Object.entries({ webkit, chromium })) {
    const browser = await driver.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
    try {
      for (const [width, select] of [[1280, ''], [390, ''], [1280, 'before'], [1280, 'wrapped'], [1280, 'after'], [1280, 'parked']]) {
        const page = await browser.newPage({ viewport: { width, height: width === 390 ? 844 : 900 },
          hasTouch: width === 390, isMobile: width === 390 });
        try { await check(page, facts, engine, width, select); }
        catch (error) { failures.push(error); console.error(engine, width, error.message); }
        finally { await page.close(); }
      }
    } finally { await browser.close(); }
  }
} finally {
  fixture.stdin.end();
  assert.equal((await exit).code, 0);
}
if (failures.length) throw new AggregateError(failures, 'Focused reply positions or Record counts changed');
