import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const [fixture, scratch, checkout] = process.argv.slice(2);
const { AIM_CHROME, AIM_PLAYWRIGHT_CORE, CLEW_PICTURES } = process.env;
assert(fixture && scratch && AIM_CHROME && AIM_PLAYWRIGHT_CORE);
const { chromium, webkit } = createRequire(import.meta.url)(AIM_PLAYWRIGHT_CORE);
const host = spawn('/usr/bin/python3', ['-IB', fileURLToPath(new URL('./check-for-you.py', import.meta.url)), fixture, scratch, '--grouped', ...(checkout ? ['--checkout', checkout] : [])],
  { stdio: ['pipe', 'pipe', 'inherit'] });
const exited = once(host, 'exit');
const lines = createInterface({ input: host.stdout })[Symbol.asyncIterator]();

// Keep the app's CSP intact. The browser driver can otherwise compile
// polling strings with eval, which is disabled on this page.
async function until(page, predicate, value, { timeout = 6500 } = {}) {
  const end = Date.now() + timeout;
  while (!await page.evaluate(predicate, value)) {
    if (Date.now() > end) throw Error('Condition not reached: ' + predicate);
    await page.waitForTimeout(30);
  }
}

// A later Ask can replace the active one in Core's single row per thread.
// Keep the original composer live until the reader decides what to do.
async function duringDraft(browser, width, { origin, instance, ask }, action) {
  assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
  assert.match(instance, /^synthetic-/);
  const phone = width === 390, engine = browser.browserType().name();
  const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 900 },
    isMobile: phone, hasTouch: phone, colorScheme: 'dark' });
  page.setDefaultTimeout(9000);
  const press = control => phone ? control.tap() : control.click();
  const errors = [], writes = [];
  const refresh = Promise.withResolvers();
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', request => {
    if (request.url() !== origin + '/api/command') return;
    const body = request.postDataJSON();
    if (body.kind === 'submission.prepare') writes.push(body.args.visible_reply ?? body.args.saved_reply);
  });
  const dialog = page.locator('#for-you-dialog'), wait = dialog.locator('.for-you-waiting');
  const thread = wait.locator('[data-root="' + ask + '"]');
  const initial = thread.locator('article[data-message="' + ask + '"]');
  const idle = () => dialog.locator('.for-you-content:not([aria-busy])').waitFor();
  const checkCount = async () => {
    assert.equal(await thread.locator('.for-you-line-button').count(), 1);
    assert.equal(await wait.locator('.for-you-line-button').count(), 12);
    assert.equal(await dialog.locator('#for-you-title').innerText(), 'For you 12');
    assert.equal(await wait.locator('[data-outcome-id="w"] .for-you-count').innerText(), '3');
    assert.equal((await page.locator('#for-you-waiting').innerText()).trim(), '12');
  };
  try {
    await page.goto(origin + '/clew/?topic=orchard&message=' + ask);
    await page.locator('#reply[data-journal=ready] textarea').waitFor();
    await press(page.locator('#for-you'));
    await idle();
    await press(initial.getByRole('button', { name: 'Answer in your own words' }));
    const field = initial.locator('textarea');
    const body = 'Start on the south wall today.';
    await field.fill(body);
    await field.evaluate(el => { window.kept = el; el.setSelectionRange(2, 6); });
    await checkCount();
    const replacement = page.waitForResponse(async response => {
      if (response.url() !== origin + '/api/view') return false;
      const { name, args } = response.request().postDataJSON();
      if (name !== 'for_you' || !args.window || args.workspace_id || args.cursor) return false;
      return (await response.json()).items.some(row => row.root_id === ask && row.wait.message_id !== ask);
    });
    host.stdin.write('ask-again\n');
    const { arrival } = JSON.parse((await lines.next()).value);
    const { items } = await (await replacement).json();
    assert.deepEqual(items.filter(row => row.root_id === ask).map(row => row.wait.message_id), [arrival]);
    await idle();
    await checkCount();
    assert(await field.evaluate(el => el === window.kept && el === document.activeElement &&
      el.selectionStart === 2 && el.selectionEnd === 6));
    assert.equal(await field.inputValue(), body);
    assert.equal(await initial.locator('.for-you-feedback').textContent(), '');
    if (CLEW_PICTURES && action === 'answer')
      await page.screenshot({ path: join(CLEW_PICTURES, engine + '-' + width + '-draft.png') });
    // The drawer already knows about B. Its next read must not be
    // needed to show it, even while the mouseup guard is still active.
    await page.route(origin + '/api/view', async route => {
      if (route.request().postDataJSON().name === 'for_you') await refresh.promise;
      return route.continue();
    });
    const control = initial.locator(action === 'answer' ? '[data-send]' : '[data-close]');
    if (action === 'keyboard') await control.press('Enter');
    else await press(control);
    const next = thread.locator('article[data-message="' + arrival + '"]');
    await next.waitFor({ state: 'attached' });
    if (action === 'keyboard')
      assert(await next.locator('.for-you-meta a').evaluate(el => el === document.activeElement));
    await checkCount();
    refresh.resolve();
    await idle();
    await checkCount();
    assert.equal(await initial.count(), 0);
    assert.equal(await thread.locator('.for-you-done').count(), action === 'answer' ? 1 : 0);
    assert.deepEqual(writes.map(item => [item.source_ref.id, item.body]), action === 'answer' ? [[ask, body]] : []);
    if (CLEW_PICTURES)
      await page.screenshot({ path: join(CLEW_PICTURES, engine + '-' + width + '-' + action + '-next.png') });
    if (action !== 'answer') {
      await press(dialog.locator('.for-you-close'));
      await dialog.waitFor({ state: 'detached' });
      await page.locator('#reply[data-journal=ready] textarea').waitFor();
      await until(page, expected => document.querySelector('#reply textarea')?.value === expected, body);
    }
    assert.deepEqual(errors, []);
    console.log(JSON.stringify({ engine, width, action, sameThread: 1, count: 12 }));
  } catch (error) {
    console.error({ engine, width, action, errors, writes, text: await thread.allInnerTexts() });
    throw error;
  } finally {
    refresh.resolve();
    await page.close();
  }
}

// Use the original screen coordinates for the entire gesture. The card's
// topic link can end up under the second press when its line disappears.
async function gestures(browser, width, { origin, ask, followup, gate, preview }) {
  assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
  const phone = width === 390, engine = browser.browserType().name();
  const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 900 },
    isMobile: phone, hasTouch: true, colorScheme: 'dark', timezoneId: 'UTC' });
  const dialog = page.locator('#for-you-dialog');
  const actions = [], errors = [], positions = [];
  page.setDefaultTimeout(6500);
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', request => {
    if (request.url() === origin + '/api/command') {
      const { kind } = request.postDataJSON();
      if (['message.choose', 'message.answer', 'message.send', 'ask.snooze', 'message.thumb'].includes(kind)) actions.push(kind);
    }
  });
  let file;
  const today = Date.parse('2027-01-01T19:04:00Z');
  try {
    await page.clock.setFixedTime(today);
    await page.route(origin + '/api/view', async route => {
      const { name, args } = route.request().postDataJSON();
      if (file && name === 'topic_messages' && args.message_ids?.includes(preview)) {
        const response = await route.fetch(), result = await response.json();
        result.items.find(item => item.id === preview).attachments = [
          { id: 'media-packet', name: 'Packet.pdf', content_type: 'application/pdf', size_bytes: 128 },
        ];
        await file.promise;
        return route.fulfill({ response, json: result });
      }
      if (name !== 'for_you' || !args.window) return route.continue();
      const response = await route.fetch(), result = await response.json();
      for (const { wait } of result.items) {
        const age = wait.message_id === gate ? 3 : wait.message_id === followup ? 14 : 0;
        wait.sent_ms = today - age * 86400000;
      }
      return route.fulfill({ response, json: result });
    });
    await page.goto(origin + '/clew/?topic=orchard&message=' + ask);
    await page.locator('#reply[data-journal=ready] textarea').waitFor();
    const url = page.url();
    for (const gesture of ['double click', 'double tap', 'held Return']) {
      await page.locator('#for-you').click();
      await dialog.locator('.for-you-content:not([aria-busy])').waitFor();
      const line = dialog.locator('[data-outcome-id="w-reef"] .for-you-line-button').first();
      await line.evaluate(el => {
        el.closest('dialog').scrollTop += el.getBoundingClientRect().top - 160;
        window.presses = [];
      });
      assert(await dialog.evaluate(el => el.scrollTop > 100));
      const { x, y } = await line.boundingBox();
      const id = await line.locator('..').locator('article').getAttribute('data-message');
      const opened = dialog.locator('article[data-message="' + id + '"]');
      if (gesture === 'held Return') {
        await line.focus();
        await page.keyboard.down('Enter');
        await page.keyboard.down('Enter');
        await page.keyboard.up('Enter');
      } else {
        await page.evaluate(() => {
          document.addEventListener('click', function record(event) {
            window.presses.push(event.target.closest('a, button')?.tagName);
            if (window.presses.length === 2) document.removeEventListener('click', record, true);
          }, true);
        });
        if (gesture === 'double click') await page.mouse.dblclick(x + 14, y + 10, { delay: 35 });
        else {
          await page.touchscreen.tap(x + 14, y + 10);
          await page.touchscreen.tap(x + 14, y + 10);
        }
        assert.deepEqual(await page.evaluate(() => window.presses), ['BUTTON', 'A']);
      }
      await opened.waitFor();
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      assert.equal(page.url(), url);
      assert.equal(page.context().pages().length, 1);
      assert.deepEqual(actions, []);
      assert.equal(await dialog.locator('.for-you-waiting article[data-message]:visible').count(), 1);
      const top = (await opened.boundingBox()).y;
      positions.push({ gesture, before: y, after: top });
      assert(Math.abs(top - y) <= 1, JSON.stringify(positions));
      if (gesture === 'held Return') break;
      await dialog.locator('.for-you-close').click();
      await dialog.waitFor({ state: 'detached' });
    }
    await dialog.evaluate(el => { el.scrollTop = 0; });
    const stamps = await dialog.locator('[data-outcome-id="w"] .for-you-line-button time:visible').allTextContents();
    assert.deepEqual(stamps, ['Dec 18', 'Tue', '7:04 PM']);
    if (CLEW_PICTURES) await page.screenshot({ path: join(CLEW_PICTURES, engine + '-' + width + '-dates.png') });
    // At the top limit, closing the first card can put the next card's
    // Yes button directly under the original line. Measure that location.
    const card = id => dialog.locator('article[data-message="' + id + '"]');
    const line = id => card(id).locator('..').locator('.for-you-line-button');
    await line(gate).press('Enter');
    await dialog.evaluate(el => { el.scrollTop = 0; });
    const yes = card(gate).getByRole('button', { name: 'Yes', exact: true });
    const box = await yes.boundingBox();
    const x = box.x + box.width / 2, y = box.y + box.height / 2;
    await line(followup).press('Enter');
    await line(gate).evaluate((el, y) => {
      const rect = el.getBoundingClientRect();
      el.closest('dialog').scrollTop += rect.top + rect.height / 2 - y;
    }, y);
    await page.touchscreen.tap(x, y);
    assert(await yes.evaluate((el, [x, y]) => el.contains(document.elementFromPoint(x, y)), [x, y]));
    await page.touchscreen.tap(x, y);
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert(await yes.isVisible());
    assert.equal(page.url(), url);
    assert.deepEqual(actions, []);

    // Near the bottom, move only enough to bring the actions into view.
    const last = dialog.locator('.for-you-line-button:visible').last();
    const id = await last.locator('..').locator('article').getAttribute('data-message');
    const bounds = () => dialog.evaluate(el => ({
      header: el.querySelector('header').getBoundingClientRect().bottom,
      bottom: el.getBoundingClientRect().top + el.clientTop + el.clientHeight,
    }));
    const cdp = phone && engine === 'chromium' ? await page.context().newCDPSession(page) : null;
    const inset = cdp ? 34 : 0;
    await cdp?.send('Emulation.setSafeAreaInsetsOverride', { insets: { bottom: inset } });
    const { header, bottom } = await bounds();
    await last.evaluate((el, bottom) => {
      el.closest('dialog').scrollTop += el.getBoundingClientRect().bottom - bottom + 3;
    }, bottom);
    const target = await last.boundingBox();
    assert(Math.abs(target.y + target.height - bottom + 3) <= 1);
    const tap = () => page.touchscreen.tap(target.x + target.width / 2, target.y + target.height / 2);
    await tap();
    await tap();
    await card(id).waitFor();
    const opened = await card(id).boundingBox();
    assert(opened.y >= header - 1 && Math.abs(opened.y + opened.height + 12 + inset - bottom) <= 1,
      JSON.stringify({ header, bottom, target, opened }));
    assert.equal(page.url(), url);
    assert.equal(page.context().pages().length, 1);
    assert.equal(await page.locator('dialog[open]').count(), 1);
    assert.deepEqual(actions, []);
    if (CLEW_PICTURES) {
      await page.waitForTimeout(300);
      await page.screenshot({ path: join(CLEW_PICTURES, engine + '-' + width + '-bottom.png') });
    }
    await cdp?.send('Emulation.setSafeAreaInsetsOverride', { insets: {} });
    // A card taller than the available space starts below the sticky title.
    await page.setViewportSize({ width, height: 265 });
    const other = dialog.locator('.for-you-line-button:visible').last();
    const otherId = await other.locator('..').locator('article').getAttribute('data-message');
    await other.press('Enter');
    const small = await bounds(), tall = await card(otherId).boundingBox();
    assert(tall.height > small.bottom - small.header && Math.abs(tall.y - small.header) <= 1);
    // A file can arrive after the Ready card opens. Make space once,
    // but do not pull a reader who has scrolled back to the card.
    await page.setViewportSize({ width, height: phone ? 380 : 465 });
    const files = [];
    for (const scroll of [false, true]) {
      // Each open gets its own budget of detail reads.
      await dialog.locator('.for-you-close').click();
      await dialog.waitFor({ state: 'detached' });
      await page.locator('#for-you').click();
      await dialog.locator('.for-you-content:not([aria-busy])').waitFor();
      await line(gate).press('Enter');
      const limits = await bounds();
      await line(preview).evaluate((el, bottom) => {
        el.closest('dialog').scrollTop += el.getBoundingClientRect().bottom - bottom + 3;
      }, limits.bottom);
      file = Promise.withResolvers();
      await line(preview).tap();
      const ready = card(preview);
      const before = await ready.boundingBox();
      assert(Math.abs(before.y + before.height + 12 - limits.bottom) <= 1, JSON.stringify({ before, limits }));
      if (scroll) await dialog.evaluate(el => { el.scrollTop -= 35; });
      const at = await dialog.evaluate(el => el.scrollTop);
      file.resolve();
      await ready.locator('.message-file').waitFor();
      const after = await ready.boundingBox();
      assert(after.height > before.height && after.height < limits.bottom - limits.header);
      const end = await dialog.evaluate(el => el.scrollTop);
      files.push({ scroll, at, end, cardBottom: after.y + after.height, bottom: limits.bottom });
      if (scroll) assert.equal(end, at);
      else assert(Math.abs(after.y + after.height + 12 - limits.bottom) <= 1, JSON.stringify(files));
    }
    assert.deepEqual(errors, []);
    console.log(JSON.stringify({ engine, width, positions, files, actions, stamps, bottom, inset, cardBottom: opened.y + opened.height, header: small.header, tallTop: tall.y }));
  } finally { file?.resolve(); await page.close(); }
}

async function check(browser, width, { origin, instance, ask, second: original, preview, followup, gate: second }) {
  assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
  assert.match(instance, /^synthetic-/);
  const phone = width === 390, engine = browser.browserType().name();
  const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 900 },
    isMobile: phone, hasTouch: phone, colorScheme: 'dark' });
  page.setDefaultTimeout(9000);
  const press = control => phone ? control.tap() : control.click();
  const errors = [], reads = [], all = [];
  page.on('pageerror', error => errors.push(error.message));
  const trigger = page.locator('#for-you'), dialog = page.locator('#for-you-dialog');
  const card = id => dialog.locator('.for-you-waiting article[data-message="' + id + '"]');
  const line = id => card(id).locator('..').locator('.for-you-line-button');
  const idle = () => dialog.locator('.for-you-content:not([aria-busy])').waitFor();
  const close = async () => {
    await press(dialog.locator('.for-you-close'));
    await dialog.waitFor({ state: 'detached' });
    if (phone && await page.locator('#reply [data-close]').isVisible())
      await press(page.locator('#reply [data-close]'));
  };
  const groups = dialog.locator('.for-you-group[data-outcome-id]');
  const counts = async expected => {
    const badge = await page.locator('#for-you-waiting').textContent();
    assert.equal(Number(badge), expected);
    assert.equal(await dialog.locator('h2#for-you-title').innerText(), 'For you' + (expected ? ' ' + expected : ''));
    const rail = await page.locator('#outcomes button[data-outcome]').evaluateAll(buttons =>
      buttons.map(b => [b.dataset.outcome, b.title, Number(b.lastChild.textContent)]).filter(row => row[2]));
    const shown = await groups.evaluateAll(nodes => nodes.map(n =>
      [n.dataset.outcomeId, n.querySelector('h3').textContent, Number(n.querySelector('.for-you-count').textContent)]));
    assert.equal(rail.reduce((n, row) => n + row[2], 0), expected);
    assert.deepEqual(shown.filter(row => row[2]), rail.sort((a, b) => Number(b[0] === 'w') - Number(a[0] === 'w')));
  };
  const picture = async state => {
    if (!CLEW_PICTURES) return;
    await page.evaluate(() => document.fonts.ready);
    if (phone) await page.waitForTimeout(300); // allow the native tap highlight to fade
    await page.screenshot({ path: join(CLEW_PICTURES, [engine, width, state].join('-') + '.png') });
  };
  const answer = Promise.withResolvers(), delivery = Promise.withResolvers(), adjacent = Promise.withResolvers();
  let mode = 'hold', gate = Promise.withResolvers(), older = 0, globals = 0;
  try {
    await page.route(origin + '/api/view', async route => {
      const { name, args } = route.request().postDataJSON();
      const send = body => route.fulfill({ json: { instance_id: instance, ...body } });
      if (name === 'workspaces') {
        if (mode === 'directory') await gate.promise;
        const response = await route.fetch(), result = await response.json();
        for (const row of result.items) if (row.id === 'w') row.title = 'Garden';
        return route.fulfill({ response, json: result });
      }
      const ready = mode === 'ready' || mode === 'writing';
      if (ready && name === 'coming_up' || mode === 'revoked' && name === 'deliveries')
        return send({ error: { code: 'FORBIDDEN' } });
      if (ready && name === 'deliveries') return send({ items: [{
        id: 'old-delivery', state: 'pending', reasons: ['addressed'], recipient_id: 'reader',
        topic: { id: 'old-topic', title: 'Old delivery' },
        message: { id: preview, topic_id: 'old-topic', body: 'Do not reveal this old delivery.' },
      }] });
      if (name === 'deliveries') {
        if (args.cursor) {
          older++;
          if (mode !== 'overlap') return send({ items: [] });
          await delivery.promise;
          return send({ items: [{
            id: 'prior-delivery', state: 'pending', reasons: ['addressed'], recipient_id: 'reader',
            topic: { id: 'orchard', title: 'Orchard' },
            message: { id: 'prior-message', topic_id: 'orchard', body: 'The ladder is in the shed.',
              seq: 1, author_id: 'worker', revision: 1, sent_ms: 1700000000000 },
          }] });
        }
        const response = await route.fetch(), result = await response.json();
        return send({ ...result, next_cursor: 'older' });
      }
      if (name !== 'for_you' || !args.window) return route.continue();
      reads.push(args.workspace_id ?? (args.cursor == null ? 'global' : 'next'));
      if (mode === 'empty' || mode === 'revoked') return send({ count: 0, items: [] });
      if (mode === 'directory') {
        const reef = all.find(row => row.workspace_id === 'w-reef');
        return send({ count: args.workspace_id ? 0 : 2, elsewhere: args.workspace_id ? 2 : 0,
          items: args.workspace_id ? [] : [all.find(row => row.wait.message_id === preview), reef] });
      }
      if (ready) {
        const card = all.find(r => r.wait.message_id === preview);
        const ask = all.find(r => r.workspace_id === card.workspace_id && r.wait.kind === 'ask');
        const row = mode === 'writing' ? { ...ask, root_id: card.root_id } : card;
        return send({ count: args.workspace_id ? 0 : 1, elsewhere: args.workspace_id ? 1 : 0,
          items: args.workspace_id ? [] : [row] });
      }
      if (args.workspace_id) return route.continue();
      if (args.cursor == null) globals++;
      const response = await route.fetch(), result = await response.json();
      // Snapshot the first walk only. A live echo can queue a second walk.
      if (mode === 'hold' && globals === 1) all.push(...result.items);
      if (args.cursor != null) {
        if (mode === 'hold' || mode === 'late') {
          const delay = gate;
          await delay.promise;
          // An answer cancels the stale request before the wire can reply.
          try { return await route.fulfill({ response, json: result }); } catch { return; }
        }
        if (mode === 'fail') return send({ error: { code: 'STALE_CURSOR' } });
        if (mode === 'drift' && globals === 1) result.count--;
      }
      return route.fulfill({ response, json: result });
    });
    await page.goto(origin + '/clew/?topic=orchard&message=' + ask);
    await page.locator('#reply[data-journal=ready] textarea').waitFor();
    await until(page, () => document.querySelector('#for-you-waiting').textContent.trim() === '12');
    await press(trigger);
    await card(ask).waitFor();
    assert.equal(await groups.count(), 1);
    await press(card(ask).getByRole('button', { name: 'Answer in your own words' }));
    const box = card(ask).getByRole('textbox', { name: 'Write a reply' });
    await box.fill('Keep my question');
    await box.evaluate(el => { window.kept = el; el.setSelectionRange(2, 6); });
    const before = (await box.boundingBox()).y;
    await until(page, () => Boolean(window.kept));
    gate.resolve();
    await idle();
    assert.deepEqual(reads.slice(0, 3), ['w', 'global', 'next']);
    mode = 'normal';
    assert.equal(all.length, 12);
    assert.equal(await groups.count(), 4);
    assert.equal(await dialog.locator('.for-you-line-button:visible').count(), 11);
    assert.equal(await dialog.locator('.for-you-line-button:visible time').count(), 11);
    assert.equal(await line(preview).locator('.for-you-label').innerText(), 'Ready');
    assert.equal(await line(second).locator('.for-you-label').innerText(), 'Ask');
    assert(await box.evaluate(el => window.kept === el && el === document.activeElement &&
      el.selectionStart === 2 && el.selectionEnd === 6 && el.value === 'Keep my question'));
    assert(Math.abs((await box.boundingBox()).y - before) <= 1);
    for (const area of await groups.all()) {
      const id = await area.getAttribute('data-outcome-id');
      assert.deepEqual(await area.locator('article[data-message]').evaluateAll(nodes => nodes.map(n => n.dataset.message)),
        all.filter(r => r.workspace_id === id).reverse().map(r => r.wait.message_id));
    }
    await counts(12);
    assert.equal(older, 0);
    await press(dialog.getByRole('button', { name: 'Show older messages' }));
    await idle();
    assert.equal(older, 1);
    await press(line(second));
    await line(ask).press('Enter');
    assert.equal(await box.inputValue(), 'Keep my question');
    await press(dialog.locator('.for-you-close'));
    await dialog.waitFor({ state: 'detached' });
    await until(page, () => document.querySelector('#reply textarea')?.value === 'Keep my question');
    if (phone) await press(page.locator('#reply [data-close]'));
    await press(trigger);
    await idle();
    await picture('twelve');
    await press(line(second));
    await card(second).waitFor();
    assert.equal(await dialog.locator('.for-you-waiting article[data-message]:visible').count(), 1);
    await picture('opened');
    await close();
    mode = 'fail';
    await press(trigger);
    await idle();
    await card(ask).waitFor();
    const retry = dialog.getByRole('button', { name: 'Retry', exact: true });
    await retry.waitFor();
    await press(dialog.getByRole('button', { name: 'Show older messages' }));
    await idle();
    assert(await retry.isVisible());
    mode = 'drift';
    globals = 0;
    await press(retry);
    await idle();
    assert.equal(globals, 2);
    await counts(12);
    await close();
    mode = 'ready';
    await press(trigger);
    await idle();
    await card(preview).waitFor();
    await counts(1);
    // A retained Ready card still covers its addressed Tell while a newer
    // question represents the thread in the waiting list.
    await press(card(preview).getByRole('button', { name: 'Reply', exact: true }));
    const previewDraft = card(preview).locator('textarea');
    await previewDraft.fill('Keep the labels.');
    mode = 'writing';
    await press(retry);
    await idle();
    assert.equal(await previewDraft.inputValue(), 'Keep the labels.');
    assert.equal(await dialog.locator('.for-you-new-row').count(), 0);
    assert.equal(await dialog.locator('.for-you-line-button').count(), 1);
    mode = 'ready';
    await press(retry);
    await idle();
    await press(card(preview).locator('[data-close]'));
    await previewDraft.waitFor({ state: 'detached' });
    await idle();
    // The hidden duplicate must not reappear if Ready goes away while
    // the permissions check on its old delivery fails.
    await retry.waitFor();
    mode = 'revoked';
    if (phone) await press(retry);
    else {
      // A refresh during pointerdown must not remove the target until
      // activation finishes, or leave a withdrawn card open afterwards.
      await card(preview).locator('h4').hover();
      await page.mouse.down();
      await retry.press('Enter');
      await idle();
      assert(await card(preview).isVisible());
      await page.mouse.up();
    }
    await idle();
    await retry.waitFor();
    await card(preview).waitFor({ state: 'detached' });
    await counts(0);
    assert.equal(await dialog.locator('.for-you-new-row').count(), 0);
    await close();
    mode = 'late';
    gate = Promise.withResolvers();
    const next = page.waitForRequest(req => req.url() === origin + '/api/view' &&
      req.postDataJSON().name === 'for_you' && req.postDataJSON().args.cursor != null);
    await press(trigger);
    await next;
    await card(ask).waitFor();
    mode = 'normal';
    await press(card(ask).getByRole('button', { name: 'South wall' }));
    await dialog.getByText('Answered', { exact: true }).waitFor();
    assert(await line(second).evaluate(el => el === document.activeElement));
    gate.resolve();
    await idle();
    await counts(11);
    assert.equal(await card(ask).count(), 0);
    await picture('answered');
    // Let an answer commit while the reader is fetching older messages.
    // The receipt must leave that request and the reader's focus alone.
    mode = 'overlap';
    await page.route(origin + '/api/command', async route => {
      if (route.request().postDataJSON().kind === 'message.choose')
        await (mode === 'adjacent' ? adjacent : answer).promise;
      return route.continue();
    });
    const choice = page.waitForRequest(req => req.url() === origin + '/api/command' &&
      req.postDataJSON().kind === 'message.choose');
    await press(line(followup));
    await press(card(followup).getByRole('button', { name: 'Yes', exact: true }));
    await choice;
    const paging = dialog.getByRole('button', { name: 'Show older messages', exact: true });
    const started = page.waitForRequest(req => req.url() === origin + '/api/view' &&
      req.postDataJSON().name === 'deliveries' && req.postDataJSON().args.cursor === 'older');
    await paging.focus();
    await paging.press('Enter');
    await started;
    answer.resolve();
    await card(followup).waitFor({ state: 'detached' });
    const during = await dialog.evaluate(el => ({
      paging: document.activeElement?.textContent, busy: el.querySelector('.for-you-content').getAttribute('aria-busy'),
    }));
    delivery.resolve();
    await line(original).waitFor();
    await idle();
    assert.deepEqual({ ...during, older: await dialog.locator('[data-message="prior-message"]').count() },
      { paging: 'Loading…', busy: 'true', older: 1 });
    await counts(11);
    assert.equal(await dialog.locator('.for-you-waiting article[data-message]').count(), 11);
    assert.equal(await dialog.locator('.for-you-done').count(), 2);
    // While an answer is pending, expand the next row and move back to
    // the pending line. On receipt the next row's button will be hidden.
    mode = 'adjacent';
    const saving = page.waitForRequest(req => req.url() === origin + '/api/command' &&
      req.postDataJSON().kind === 'message.choose');
    await line(second).press('Enter');
    await card(second).getByRole('button', { name: 'Yes', exact: true }).press('Enter');
    await saving;
    const neighbor = await line(second).evaluate(el => {
      const lines = [...document.querySelectorAll('.for-you-waiting .for-you-line-button')];
      return lines[lines.indexOf(el) + 1].parentNode.querySelector('article').dataset.message;
    });
    await line(neighbor).press('Enter');
    await line(second).focus();
    adjacent.resolve();
    await card(second).waitFor({ state: 'detached' });
    await idle();
    assert(await card(neighbor).locator('.for-you-meta a').evaluate(el => el === document.activeElement),
      'The visible link should receive focus when its neighbor finishes saving');
    await counts(10);
    await close();
    mode = 'empty';
    await press(trigger);
    await idle();
    assert.equal(await dialog.locator('.for-you-done').count(), 0);
    await dialog.getByText('Nothing waiting for you', { exact: true }).waitFor();
    await counts(0);
    await picture('empty');
    await close();
    if (!phone) {
      // The directory chooses the fallback even when it arrives after
      // the global rows. Reef is first on the wire after reversal.
      mode = 'directory';
      gate = Promise.withResolvers();
      await page.reload();
      await page.locator('#reply[data-journal=ready] textarea').waitFor();
      await press(trigger);
      await idle();
      assert.equal(await groups.count(), 2);
      assert.equal(await groups.first().getAttribute('data-outcome-id'), 'w-reef');
      gate.resolve();
      await card(preview).waitFor();
      assert.equal(await groups.first().getAttribute('data-outcome-id'), 'w-elsewhere');
      await counts(2);
      assert.equal(await dialog.locator('.for-you-waiting article[data-message]:visible').count(), 1);
    }
    assert.deepEqual(errors, []);
    console.log(JSON.stringify({ engine, width, phone, groups: 4, total: 12, reads, older }));
  } catch (error) {
    console.error({ engine, width, mode, reads, errors, text: await dialog.allInnerTexts() });
    throw error;
  } finally {
    gate.resolve();
    answer.resolve();
    delivery.resolve();
    adjacent.resolve();
    await page.close();
  }
}

try {
  let first = true;
  for (const engine of [chromium, webkit]) {
    const browser = await engine.launch(engine === chromium ? { executablePath: AIM_CHROME } : {});
    try {
      for (const width of [390, 1280]) {
        for (const action of ['answer', 'close', 'keyboard']) {
          if (!first) host.stdin.write('fresh\n');
          first = false;
          await duringDraft(browser, width, JSON.parse((await lines.next()).value), action);
        }
        host.stdin.write('fresh\n');
        const { done, value } = await lines.next();
        assert(!done, 'Disposable fixture did not start');
        await gestures(browser, width, JSON.parse(value));
        await check(browser, width, JSON.parse(value));
      }
    } finally { await browser.close(); }
  }
} finally {
  host.stdin.end();
  await exited;
}
