// Run with the same disposable fixture, scratch and optional checkout as
// check-for-you.mjs. Delay only the panel views, never sign-in or startup.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as wait } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const [fixture, scratch, checkout] = process.argv.slice(2);
const { AIM_CHROME, AIM_PLAYWRIGHT_CORE, CLEW_PICTURES } = process.env;
assert(fixture && scratch && AIM_CHROME && AIM_PLAYWRIGHT_CORE);
const { chromium, webkit } = createRequire(import.meta.url)(AIM_PLAYWRIGHT_CORE);
const host = spawn('/usr/bin/python3', ['-IB', fileURLToPath(new URL('./check-for-you.py', import.meta.url)),
  fixture, scratch, ...(checkout ? ['--checkout', checkout] : [])], { stdio: ['pipe', 'pipe', 'inherit'] });
const exited = once(host, 'exit');
const lines = createInterface({ input: host.stdout })[Symbol.asyncIterator]();

async function check(browser, width, { origin, instance, ask }) {
  assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
  assert.match(instance, /^synthetic-/);
  const phone = width === 390;
  const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 900 },
    hasTouch: phone, isMobile: phone, colorScheme: 'dark' });
  page.setDefaultTimeout(17000);
  const errors = [], requests = [], askReads = [];
  page.on('pageerror', e => errors.push(e.message));
  const engine = browser.browserType().name();
  const press = button => phone ? button.tap() : button.click();
  const overlay = page.locator('#for-you-dialog');
  const rows = overlay.locator('.for-you-new-row');
  const more = overlay.locator('.for-you-content > button').last();
  const idle = () => overlay.locator('.for-you-content:not([aria-busy])').waitFor();
  const focus = node => node.evaluate(el => el === document.activeElement);
  const picture = async state => {
    if (CLEW_PICTURES) await page.screenshot({ path: join(CLEW_PICTURES, [engine, width, state].join('-') + '.png') });
  };
  let questions, mixedStart, heldPage, heldRefresh;
  let slow = false, failure = false, empty = false, panel = false;
  const deliveries = Array.from({ length: 60 }, (_, n) => ({
    id: 'delivery-' + n, state: 'pending', recipient_id: 'reader', reasons: ['addressed'],
    topic: { id: 'orchard', title: 'Community orchard' },
    message: { id: 'note-' + n, topic_id: 'orchard', author_id: 'maple', seq: 60 - n,
      sent_ms: new Date().setHours(14, 0, 0, 0) - n * 60000, revision: 1,
      body: ['Water the seedlings before lunch.', 'The west gate is open.', 'I put the labels in the shed.'][n % 3] },
  }));
  try {
    // Replay only attention changes on the real live listener, keeping the
    // browser version stamps steady. The panel uses the normal fetch client.
    await page.addInitScript(() => {
      // A real frame between two simulated arrivals can have an older
      // sequence or count. Never reuse it for the next simulated arrival.
      let sequence = 0, addressed = 0;
      window.WebSocket = class extends WebSocket {
        constructor(...args) {
          super(...args);
          this.addEventListener('message', event => {
            const frame = JSON.parse(event.data);
            if (frame.seq == null || !event.isTrusted) return;
            sequence = Math.max(sequence, frame.seq);
            addressed = Math.max(addressed, frame.attention?.addressed ?? 0);
            window.changeCount = () => this.dispatchEvent(new MessageEvent('message', {
              data: JSON.stringify({ ...frame, seq: ++sequence,
                attention: { ...frame.attention, addressed: ++addressed } }),
            }));
          });
        }
      };
    });
    await page.route(origin + '/api/view', async route => {
      const { name, args } = route.request().postDataJSON();
      if (!panel || !['deliveries', 'coming_up', 'for_you', 'topic'].includes(name) ||
          name === 'for_you' && !args.window) return route.continue();
      let value = { items: [], count: 0 };
      if (name === 'topic') value = { topic: { id: args.topic_id, workspace_id: args.topic_id === 'orchard' ? 'w' : 'other' } };
      if (questions && name === 'for_you') {
        const start = Number(args.cursor ?? 0);
        askReads.push(start);
        const end = start + 6;
        value = { items: questions.slice(start, end), count: questions.length,
          next_cursor: end < questions.length ? end : null };
        const gate = start ? heldPage : heldRefresh;
        if (gate) {
          gate.started.resolve();
          await gate.release.promise;
        }
      }
      if (mixedStart != null && name === 'deliveries') value = { items: deliveries.slice(mixedStart, 20) };
      if (!questions && name === 'deliveries') {
        const offset = Number(args.cursor ?? 0);
        requests.push(offset);
        if (failure && offset === 40) value = { error: { code: 'STALE_CURSOR' } };
        else if (empty && offset >= 20 && offset < 80) {
          const other = { ...deliveries[20], topic: { id: 'elsewhere', title: 'Another outcome' },
            message: { ...deliveries[20].message, topic_id: 'elsewhere', withheld: true } };
          value = { items: [deliveries[0], other], next_cursor: String(offset + 20) };
        } else {
          const from = empty && offset === 80 ? 20 : offset;
          value = { items: deliveries.slice(from, from + 20), next_cursor: !empty && from >= 40 || offset === 80 ? null : String(offset + 20) };
        }
      }
      // The coalesced refresh grows a row above the viewport. A replay
      // of identical content would not exercise scroll preservation.
      if (slow && name === 'deliveries' && !args.cursor) {
        const first = value.items[0];
        value.items[0] = { ...first, message: { ...first.message, revision: 2,
          body: 'The garden plan changed. Please check the labels in the potting shed before collecting the seedlings for the south wall.' } };
      }
      if (slow) await wait(2000);
      if (!page.isClosed()) await route.fulfill({ json: { instance_id: instance, ...value } });
    });
    await page.goto(origin + '/clew/?topic=orchard&message=' + ask);
    await page.locator('#reply[data-journal=ready]').waitFor({ state: 'attached' });
    for (let i = 0; i < 100 && !await page.evaluate(() => !!window.changeCount); i++) await wait(50);
    assert(await page.evaluate(() => !!window.changeCount));
    const trigger = page.locator('#for-you');
    await trigger.waitFor();
    panel = true;
    const question = n => ({ topic_id: 'orchard', topic_title: 'Community orchard', workspace_id: 'w',
      wait: { kind: 'ask', message_id: 'ask-' + n, ask_id: 'ask-' + n, author_id: 'maple',
        sent_ms: 1700000000000 - n * 60000, text: 'Water plot ' + n + '?', revision: 1,
        can_choose: true, options: ['Yes', 'No'] } });
    const asks = overlay.locator('article.for-you-ask');
    // At the title, leave the scroll position alone as a new Ask arrives.
    questions = Array.from({ length: 6 }, (_, n) => question(n + 1));
    await press(trigger);
    await asks.nth(5).waitFor({ state: 'attached' });
    await idle();
    const title = overlay.locator('#for-you-title');
    assert(await focus(title));
    questions.unshift(question(0));
    await page.evaluate(() => window.changeCount());
    await overlay.locator('[data-message="ask-0"]').waitFor({ state: 'attached' });
    await idle();
    assert(await focus(title));
    assert.equal(await overlay.evaluate(el => el.scrollTop), 0);
    assert.equal(await asks.last().getAttribute('data-message'), 'ask-0');
    await press(overlay.locator('.for-you-close'));

    // Keep the focused delivery still even when an unchanged Ask is
    // visible above the new arrival.
    questions = [question(1)];
    mixedStart = 1;
    await press(trigger);
    await rows.nth(18).waitFor();
    await idle();
    const firstNew = overlay.locator('[data-message="note-1"] a').first();
    await firstNew.focus();
    assert.equal(await overlay.evaluate(el => el.scrollTop), 0);
    assert.equal(await asks.count(), 1);
    const firstTop = (await firstNew.boundingBox()).y;
    mixedStart = 0;
    await page.evaluate(() => window.changeCount());
    await overlay.locator('[data-message="note-0"]').waitFor();
    await idle();
    assert(await focus(firstNew));
    const mixedShift = (await firstNew.boundingBox()).y - firstTop;
    assert(Math.abs(mixedShift) <= 1, 'Mixed sections moved the focused link by ' + mixedShift + ' px');
    console.log(JSON.stringify({ engine, width, titleAtTop: true, mixedShift }));
    await press(overlay.locator('.for-you-close'));
    mixedStart = undefined;

    // Preserve the oldest Ask across a page boundary, both as an
    // expanded card and as a focused compact line.
    const editedFocus = [];
    for (const compact of [false, true]) for (const depth of [1, 2]) {
      const last = 6 * depth;
      questions = Array.from({ length: last }, (_, n) => question(n + 1));
      await press(trigger);
      await asks.nth(5).waitFor({ state: 'attached' });
      await idle();
      if (compact) await press(asks.nth(1).locator('..').locator('.for-you-line-button'));
      const link = compact ? asks.first().locator('..').locator('.for-you-line-button') :
        overlay.locator('[data-message="ask-' + last + '"] a').first();
      await link.waitFor();
      await idle();
      await link.focus();
      const top = (await link.boundingBox()).y;
      askReads.length = 0;
      questions.unshift(question(0));
      await page.evaluate(() => window.changeCount());
      await overlay.locator('[data-message="ask-0"]').waitFor({ state: 'attached' });
      await idle();
      assert.equal(await link.count(), 1, 'Live refresh dropped the focused last Ask');
      assert(await focus(link), 'Live refresh moved focus off the last Ask');
      const shift = (await link.boundingBox()).y - top;
      assert(Math.abs(shift) <= 1, 'Live refresh moved the last link by ' + shift + ' px');
      assert.deepEqual(askReads, depth === 1 ? [0, 6] : [0, 6, 12]);
      assert.equal(await asks.count(), last + 1);
      assert(await more.isHidden());
      if (compact) {
        // A collapsed card still contains its old link and controls. Its
        // replacement has only the compact line until it opens again.
        const edited = questions.at(-1).wait;
        edited.text = 'Water the herbs?';
        edited.revision++;
        await page.evaluate(() => window.changeCount());
        await link.getByText(edited.text, { exact: true }).waitFor();
        await idle();
        editedFocus.push(await focus(link));
      }
      console.log(JSON.stringify({ engine, width, compact, depth, focused: 'ask-' + last, shift, askReads }));
      await press(overlay.locator('.for-you-close'));
    }
    questions = undefined;
    // A new Tell is a passive replacement. Only a deliberate page press
    // may move focus to the first newly displayed message.
    await press(trigger);
    await rows.nth(19).waitFor();
    await idle();
    await more.focus();
    deliveries.unshift({ ...deliveries[0], id: 'new-tell',
      message: { ...deliveries[0].message, id: 'new-note', seq: 61 } });
    await page.evaluate(() => window.changeCount());
    await overlay.locator('[data-message="new-note"]').waitFor();
    await idle();
    assert(await more.isVisible());
    assert.deepEqual({ editedFocus, pagingFocus: await focus(more) },
      { editedFocus: [true, true], pagingFocus: true });
    deliveries.shift();
    await press(overlay.locator('.for-you-close'));
    for (const moved of [false, true]) {
      await press(trigger);
      await rows.nth(19).waitFor();
      await idle();
      requests.length = 0;
      slow = true;
      await more.scrollIntoViewIfNeeded();
      if (!phone) await more.focus();
      await (phone ? more.tap() : page.keyboard.press('Enter'));
      await page.evaluate(() => {
        let count = 0;
        const timer = setInterval(() => {
          window.changeCount();
          if (++count === 3) clearInterval(timer);
        }, 500);
      });
      const loading = await more.innerText();
      if (!moved) await picture('loading');
      if (moved) await title.focus();
      await wait(1650);
      assert.deepEqual(requests, [20], 'A live update interrupted Show older messages');
      assert.equal(loading, 'Loading…');
      assert(await more.isDisabled());
      assert.equal(await overlay.locator('.for-you-content > [role=status]').innerText(), '');
      await more.evaluate(button => button.click());
      await rows.nth(39).waitFor();
      const first = rows.nth(20).locator('a').first();
      if (moved) assert(await focus(title));
      else if (!phone) assert(await focus(first));
      assert.equal(await more.innerText(), 'Show older messages');
      const before = await rows.nth(20).boundingBox();
      const originalHeight = (await rows.first().boundingBox()).height;
      await idle();
      assert.deepEqual(requests, [20, 0, 20], 'Expected one page and one replay of the two visible pages');
      assert.deepEqual(await rows.evaluateAll(nodes => nodes.map(n => n.dataset.message)),
        deliveries.slice(0, 40).map(d => d.message.id));
      assert((await rows.first().boundingBox()).height > originalHeight);
      assert(Math.abs((await rows.nth(20).boundingBox()).y - before.y) <= 1, 'Refresh moved the reading position');
      slow = false;
      failure = true;
      await press(more);
      await idle();
      assert.equal(await more.innerText(), 'Couldn’t load older messages. Retry');
      assert.equal(await rows.count(), 40);
      if (!moved) await picture('failed');
      failure = false;
      await press(more);
      await rows.nth(59).waitFor();
      await idle();
      assert.equal(await rows.count(), 60);
      assert(await more.isHidden());
      console.log(JSON.stringify({ engine, width, moved, phone, requests, count: 60 }));
      await press(overlay.locator('.for-you-close'));
    }
    empty = true;
    await press(trigger);
    await rows.nth(19).waitFor();
    await idle();
    requests.length = 0;
    await press(more);
    await idle();
    assert.deepEqual(requests, [20, 40, 60]);
    assert.equal(await rows.count(), 20);
    await press(more);
    await rows.nth(39).waitFor();
    assert.deepEqual(requests, [20, 40, 60, 80]);
    assert(await more.isHidden());
    // Hold page two as returned before six newer Asks arrive. The live
    // refresh must confirm the displaced page and leave its first link focused.
    await press(overlay.locator('.for-you-close'));
    questions = Array.from({ length: 12 }, (_, n) => question(n + 1));
    const seventh = overlay.locator('[data-message="ask-7"]').locator('..').locator('.for-you-line-button');
    await press(trigger);
    await asks.nth(5).waitFor({ state: 'attached' });
    await idle();
    const gate = () => ({ started: Promise.withResolvers(), release: Promise.withResolvers() });
    await seventh.focus();
    heldPage = gate();
    const started = gate => Promise.race([gate.started.promise,
      wait(5000, null, { ref: false }).then(() => { throw Error('Expected a panel read'); })]);
    try {
      await page.evaluate(() => window.changeCount());
      await started(heldPage);
      heldRefresh = gate();
      questions.unshift(...Array.from({ length: 6 }, (_, n) => question(n - 5)));
      await page.evaluate(() => window.changeCount());
      heldPage.release.resolve();
      await started(heldRefresh);
      assert(await focus(seventh));
      const top = (await seventh.boundingBox()).y;
      heldRefresh.release.resolve();
      await idle();
      assert.equal(await asks.count(), 18, 'A refresh dropped the just-opened page');
      assert.deepEqual(await asks.evaluateAll(nodes => nodes.map(node => node.dataset.message)),
        questions.map(item => item.wait.message_id).reverse());
      assert(await focus(seventh));
      assert(Math.abs((await seventh.boundingBox()).y - top) <= 1, 'Newer Asks moved the focused link');
      assert(await more.isHidden());
      questions = questions.filter(item => item.wait.message_id !== 'ask-8');
      await page.evaluate(() => window.changeCount());
      await overlay.locator('[data-message="ask-8"]').waitFor({ state: 'detached' });
      await idle();
      assert.equal(await asks.count(), 17);
      assert(await focus(seventh));
      // Known growth can span more than three full pages before the
      // first overlap. A withdrawal must stay gone during that replay.
      questions.unshift(...Array.from({ length: 36 }, (_, n) => question(n - 41)));
      await page.evaluate(() => window.changeCount());
      await asks.nth(52).waitFor({ state: 'attached' });
      await idle();
      assert.deepEqual(await asks.evaluateAll(nodes => nodes.map(node => node.dataset.message)),
        questions.map(item => item.wait.message_id).reverse());
      assert(await focus(seventh));
      console.log(JSON.stringify({ engine, width, inserted: [6, 36], removed: 1, focused: 'ask-7' }));
    } finally {
      heldPage.release.resolve();
      heldRefresh?.release.resolve();
    }
    // Thirty withdrawals mask a burst of 31. A new walk now covers
    // the entire set without requiring any further reader presses.
    await press(overlay.locator('.for-you-close'));
    questions = Array.from({ length: 42 }, (_, n) => question(n + 1));
    await press(trigger);
    await asks.nth(41).waitFor({ state: 'attached' });
    await idle();
    askReads.length = 0;
    heldPage = gate();
    try {
      await page.evaluate(() => window.changeCount());
      await started(heldPage);
      questions.splice(12);
      questions.unshift(...Array.from({ length: 31 }, (_, n) => question(n - 30)));
      await page.evaluate(() => window.changeCount());
    } finally { heldPage.release.resolve(); }
    await asks.nth(42).waitFor({ state: 'attached' });
    await idle();
    assert.deepEqual(askReads.slice(-8), [0, 6, 12, 18, 24, 30, 36, 42]);
    assert.deepEqual(await asks.evaluateAll(nodes => nodes.map(node => node.dataset.message)),
      questions.map(item => item.wait.message_id).reverse());
    assert(await more.isHidden());
    console.log(JSON.stringify({ engine, width, withdrawn: 30, inserted: 31, recovered: 43, askReads }));
    assert.deepEqual(errors, []);
  } catch (error) {
    console.error({ engine, width, errors, requests, count: await rows.count(), button: await more.allTextContents() });
    throw error;
  } finally { await page.close(); }
}
try {
  const board = JSON.parse((await lines.next()).value);
  for (const engine of [chromium, webkit]) {
    const browser = await engine.launch(engine === chromium ? { executablePath: AIM_CHROME } : {});
    try { for (const width of [1440, 390]) await check(browser, width, board); }
    finally { await browser.close(); }
  }
} finally {
  host.stdin.end();
  const [code] = await exited;
  assert.equal(code, 0);
}
