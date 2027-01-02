// Delay the real public receipt and the topic read independently on a
// disposable board. No clocks are mocked and no system clipboard is used.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { crc32 } from 'node:zlib';
import { watchPage } from './check-page-errors.mjs';
import { paste } from './check-paste.mjs';

const [fixture, scratch, checkout = fileURLToPath(new URL('../', import.meta.url))] = process.argv.slice(2);
const { AIM_CHROME, AIM_PLAYWRIGHT_CORE, CLEW_PICTURES, CLEW_CASES } = process.env;
assert(AIM_CHROME.endsWith('/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing'));
const { chromium, webkit } = createRequire(import.meta.url)(AIM_PLAYWRIGHT_CORE);
const host = spawn('/usr/bin/python3', ['-IB', fileURLToPath(new URL('check-for-you.py', import.meta.url)),
  fixture, scratch, '--checkout', checkout], { stdio: ['pipe', 'pipe', 'inherit'] });
const lines = createInterface({ input: host.stdout })[Symbol.asyncIterator]();
const exit = once(host, 'exit');
let fresh = false;

async function until(event, message) {
  const timeout = AbortSignal.timeout(12000);
  await Promise.race([event.promise, new Promise((_, reject) => {
    timeout.onabort = () => reject(Error(message));
  })]);
}

// The same logical size as the pasted picture, at 144 dpi.
async function highDensity(root) {
  const png = await root.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 240;
    canvas.height = 160;
    const pen = canvas.getContext('2d');
    pen.fillStyle = '#f1d588';
    pen.fillRect(0, 0, 240, 160);
    pen.fillStyle = '#284c34';
    pen.fillRect(0, 100, 240, 60);
    return canvas.toDataURL().split(',')[1];
  });
  const bytes = Buffer.from(png, 'base64'), density = Buffer.alloc(21);
  density.writeUInt32BE(9);
  density.write('pHYs', 4);
  for (const at of [8, 12]) density.writeUInt32BE(5669, at);
  density[16] = 1;
  density.writeUInt32BE(crc32(density.subarray(4, 17)), 17);
  await root.locator('input[type=file]').setInputFiles({ name: 'orchard.png', mimeType: 'image/png',
    buffer: Buffer.concat([bytes.subarray(0, 33), density, bytes.subarray(33)]) });
}

async function exercise(browser, width, scenario) {
  if (fresh) host.stdin.write('fresh\n');
  fresh = true;
  const { origin, instance, ask } = JSON.parse((await lines.next()).value);
  assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
  assert.match(instance, /^synthetic-/);
  const phone = width === 390, engine = browser.browserType().name();
  const context = await browser.newContext({ viewport: { width, height: phone ? 844 : 900 },
    hasTouch: phone, isMobile: phone });
  const page = await context.newPage(), visit = watchPage(page);
  page.setDefaultTimeout(12000);
  const press = control => phone ? control.tap() : control.click();
  const root = page.locator('#reply'), box = root.locator('textarea'), send = root.locator('[data-send]');
  const retry = root.getByRole('button', { name: 'Try again', exact: true });
  const preview = root.locator('.send-preview'), waiting = root.getByText('Sending…', { exact: true });
  const ready = () => page.locator('#reply[data-journal=ready] textarea').waitFor();
  const words = 'These pears are ready for picking.', next = 'We can bring the ladder tomorrow.';
  const cards = page.locator('#messages .message-card').filter({ hasText: words });
  const shot = async name => {
    if (CLEW_PICTURES) await page.screenshot({ path: CLEW_PICTURES + '/' + [engine, width, name].join('-') + '.png' });
  };
  const prepared = [], sent = [], checked = [], held = [], refused = [];
  const opening = Promise.withResolvers(), released = Promise.withResolvers(), checkedSource = Promise.withResolvers();
  let checkSource = false, peer = false;
  const checks = [];
  const committed = Promise.withResolvers(), rereading = Promise.withResolvers();
  const receipt = Promise.withResolvers(), refresh = Promise.withResolvers(), refusal = Promise.withResolvers();
  let block = false, saved, start, elapsed;
  const result = { engine, width, scenario };
  async function checkPosition() {
    const positions = await page.evaluate(async () => {
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const values = window.positions;
      window.positions = null;
      return values;
    });
    assert(positions.length > 2);
    result.top = positions[0];
    result.shift = Math.max(...positions) - Math.min(...positions);
    result.frames = positions.length - 1;
    assert(result.shift <= 1, JSON.stringify([...new Set(positions)]));
  }
  const textOnly = scenario === 'held-text' || scenario === 'live-text';
  const late = scenario === 'late';
  const bytes = Promise.withResolvers(), waitingForBytes = Promise.withResolvers();
  const receiptFirst = late || scenario === 'held' || scenario === 'held-text';
  try {
    await page.route(origin + '/api/view', async route => {
      const { name, args } = route.request().postDataJSON();
      if (name === 'operation') checked.push(args.operation_id);
      if (peer && name === 'editor_state' && args.source_ref?.id === ask) {
        const response = await route.fetch(), data = await response.json();
        checkedSource.resolve();
        await refresh.promise;
        data.draft = { ...data.draft, body: 'Private picture', revision: data.draft.revision + 1,
          attachments: [{ id: 'peer-picture' }] };
        return route.fulfill({ response, json: data });
      }
      if (name === 'source' && args.source_ref?.id === ask) checks.push(name);
      if (checkSource && name === 'source' && args.source_ref?.id === ask) {
        checkedSource.resolve();
        await refresh.promise;
      }
      if (scenario === 'blocked' && name === 'topic_opening') {
        // Force the fallback read without disabling the normal opening path.
        const response = await route.fetch(), data = await response.json();
        delete data.reply_editor;
        return route.fulfill({ response, json: data });
      }
      if (scenario === 'blocked' && name === 'editor_state' && args.source_ref.kind === 'message') {
        opening.resolve();
        await refresh.promise;
        await route.fulfill({ status: 503, json: { error: { code: 'DATABASE_BUSY', retryable: true } } });
        released.resolve();
        return;
      }
      if (scenario === 'new' && block) {
        refused.push(name === 'editor_state' && args.source_ref.kind === 'topic' ? 'topic editor' : name);
        return route.fulfill({ status: 503, json: { error: { code: 'DATABASE_BUSY', retryable: true } } });
      }
      if (block && ['topic_opening', 'topic_messages'].includes(name)) {
        held.push(name);
        if (name === 'topic_opening') rereading.resolve();
        await refresh.promise;
      }
      return route.continue();
    });
    await page.route(origin + '/api/command', async route => {
      const { kind, args, operation_id, instance_id } = route.request().postDataJSON();
      if (kind === 'submission.prepare') {
        prepared.push(args.visible_reply);
        if (scenario === 'retry' && prepared.length === 1) {
          await refusal.promise;
          return route.fulfill({ json: { instance_id, operation_id, kind, recorded: true, status: 'rejected',
            error: { code: 'INVALID_ARGUMENT', message: 'Synthetic refusal' } } });
        }
      }
      if (kind !== 'message.send') return route.continue();
      sent.push(operation_id);
      if (sent.length !== 1) return route.continue();
      block = receiptFirst || scenario === 'reader-receipt';
      const response = await route.fetch(), data = await response.json();
      assert.equal(data.status, 'committed', JSON.stringify(data.error));
      saved = data.result.message_id;
      if (scenario === 'retry') return route.abort('failed');
      start = performance.now();
      committed.resolve();
      await receipt.promise;
      elapsed = performance.now() - start;
      return route.fulfill({ response });
    });
    const url = origin + '/clew/?topic=orchard&message=' + ask;
    if (late) {
      // Reopen a saved picture draft on a device without local bytes.
      const other = await browser.newPage(), source = watchPage(other);
      try {
        await source.goto(url);
        const original = other.locator('#reply[data-journal=ready] textarea');
        const save = other.waitForResponse(r => r.url() === origin + '/api/command' &&
          r.request().postDataJSON().kind === 'draft.save' && r.request().postDataJSON().args.attachments?.length);
        await original.fill(words);
        await paste(original);
        assert.equal((await (await save).json()).status, 'committed');
      } finally {
        await other.close();
        assert.deepEqual(source.failures(), []);
      }
      await page.route(origin + '/api/media/read', async route => {
        waitingForBytes.resolve();
        await bytes.promise;
        return route.continue();
      });
    }
    await visit.goto(url);
    if (scenario === 'blocked') await until(opening, 'The reply read did not start');
    else await ready();
    if (scenario === 'new' || scenario === 'blocked') {
      block = true;
      if (scenario === 'new') {
        // Trigger real reads of both classes before the tap. The fixture
        // delivery wakes the live reader, typing starts a scoped draft save.
        const failed = kind => page.waitForResponse(r => r.url() === origin + '/api/view' && r.status() === 503 &&
          (r.request().headers()['x-aim-read-class'] || 'foreground') === kind);
        const background = failed('background'), foreground = failed('foreground');
        host.stdin.write('tell\n');
        assert(JSON.parse((await lines.next()).value).arrival);
        await box.fill('A separate reply that must stay here.');
        await Promise.all([foreground, background]);
        refused.length = 0;
      }
      if (phone) await press(page.locator('#phone-nav [aria-controls=all-threads]'));
      const start = page.getByRole('button', { name: 'New thread', exact: true });
      await start.evaluate(button => button.addEventListener('click', () => {
        window.pressedAt = performance.now();
      }, { capture: true, once: true }));
      await press(start);
      const field = page.getByRole('textbox', { name: 'Write a new thread' });
      await field.waitFor({ timeout: 1500 });
      result.openMs = await field.evaluate(() => performance.now() - window.pressedAt);
      assert(result.openMs < 1500);
      assert(!refused.includes('topic editor'));
      assert(await field.isEditable());
      const savedDraft = scenario === 'blocked' && page.waitForResponse(r =>
        r.url() === origin + '/api/command' && r.request().postDataJSON().kind === 'draft.save');
      await field.fill(next);
      await shot(scenario + '-reads');
      if (scenario === 'blocked') {
        refresh.resolve();
        await until(released, 'The stalled reply route did not finish');
        const response = await savedDraft;
        const { args, operation_id } = response.request().postDataJSON();
        assert.deepEqual(args.source_ref, { kind: 'topic', id: 'orchard' });
        assert.equal(args.topic_id, 'orchard');
        assert.equal(args.body, next);
        const receipt = await response.json();
        assert.equal(receipt.operation_id, operation_id);
        assert.equal(receipt.status, 'committed');
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        assert.equal(await field.inputValue(), next);
        return;
      }
      // The instant opening must not relax the authoritative write check.
      const refusedRead = page.waitForResponse(r => r.url() === origin + '/api/view' &&
        r.status() === 503 && r.request().postDataJSON().name === 'editor_state' &&
        r.request().postDataJSON().args.source_ref.kind === 'topic');
      await press(send);
      await refusedRead;
      await retry.waitFor({ timeout: 19000 });
      assert.equal(await field.inputValue(), next);
      assert.equal(prepared.length, 0);
      assert.equal(sent.length, 0);
      result.refused = [...new Set(refused)];
      return;
    }
    if (scenario === 'local-copy') {
      const saved = page.waitForResponse(r => r.url() === origin + '/api/command' &&
        r.request().postDataJSON().kind === 'draft.save');
      await box.fill(words);
      assert.equal((await (await saved).json()).status, 'committed');
      peer = true;
      await press(send);
      await until(checkedSource, 'Missing draft preflight');
      await box.fill(next);
      refresh.resolve();
      await retry.waitFor();
      assert.equal(await box.inputValue(), words);
      assert.equal(prepared.length, 0);
      assert(await root.locator('[data-show-other]').isVisible());
      await press(root.locator('[data-show-other]'));
      assert.equal(await root.locator('[data-other-text]').innerText(), next);
      assert(!(await root.innerText()).includes('Private picture'));
      return;
    }
    if (scenario.startsWith('for-you') || scenario.startsWith('reader-')) {
      const panel = scenario.startsWith('for-you');
      const dialog = page.locator(panel ? '#for-you-dialog' : 'dialog.room[open]');
      if (panel) {
        await press(page.locator('#for-you'));
        await press(dialog.locator('article[data-message="' + ask + '"]')
          .getByRole('button', { name: 'Answer in your own words' }));
      } else {
        await page.locator('#messages .message-card[data-id="' + ask + '"]')
          .evaluate(el => { el.tabIndex = -1; el.focus(); });
        await page.keyboard.press('Shift+F10');
        await press(page.locator('[role=menu] [data-command=reader]'));
      }
      const field = dialog.locator('textarea:visible'), submit = dialog.locator('[data-send]:visible');
      await field.fill(words);
      checkSource = panel;
      if (!panel && !phone) {
        // Exercise the sticky reply panel halfway down a long article.
        await dialog.evaluate(room => {
          room.querySelector('.room-words').append(('\nThe new trees need water.').repeat(100));
          room.scrollTop = room.clientHeight;
        });
      }
      await submit.evaluate(button => button.addEventListener('click', () => {
        const dialog = button.closest('dialog'), start = dialog.scrollTop;
        requestAnimationFrame(() => {
          window.article = [start, dialog.scrollTop];
          window.first = { pending: dialog.querySelector('.send-preview [aria-live]')?.innerText,
            body: dialog.querySelector('.send-words')?.innerText, value: dialog.querySelector('textarea').value };
        });
      }, { once: true, capture: true }));
      await press(submit);
      if (panel) await until(checkedSource, 'For you did not check its source');
      await page.waitForFunction(() => window.first);
      assert.deepEqual(await page.evaluate(() => window.first), { pending: 'Sending…', body: words, value: '' });
      if (!panel && !phone) {
        result.article = await page.evaluate(() => window.article);
        assert(result.article[0] > 0);
        assert.equal(result.article[1], result.article[0], 'Send scrolled the article');
      }
      if (scenario === 'reader-receipt' || scenario === 'for-you') {
        await shot(scenario + '-sending');
        const rect = await dialog.locator('.reply-box:visible').boundingBox();
        result.boxBottom = rect.y + rect.height;
        assert(rect.y >= 0 && result.boxBottom <= page.viewportSize().height + 1);
      }
      await field.fill(next);
      if (panel) {
        assert.equal(prepared.length, 0);
        checkSource = false;
        refresh.resolve();
      }
      await until(committed, 'Missing public commitment');
      if (scenario === 'reader-live') await cards.waitFor({ state: 'attached' });
      if (!panel) assert(await dialog.locator('.room-quote').isDisabled());
      assert.equal(await field.inputValue(), next);
      receipt.resolve();
      await dialog.locator('.send-preview [aria-live]').filter({ hasText: 'Sending…' }).waitFor({ state: 'hidden' });
      if (scenario === 'for-you-next') {
        const previous = checks.length;
        const second = page.waitForResponse(r => r.url() === origin + '/api/command' &&
          r.request().postDataJSON().kind === 'message.send');
        await press(submit);
        const response = await second, result = await response.json();
        assert.equal(result.status, 'committed');
        assert(!result.result.answered_ask);
        assert(checks.length > previous);
        assert.equal(prepared[1].body, next);
        assert.equal(new Set(sent).size, 2);
        await dialog.locator('article[data-message="' + ask + '"]').waitFor({ state: 'detached' });
        return;
      }
      if (panel) {
        const edited = next + ' Bring gloves.';
        await field.fill(edited);
        await press(dialog.locator('[data-view-sent]'));
        await dialog.locator('.for-you-write').waitFor({ state: 'detached' });
        await press(dialog.getByRole('button', { name: 'Close For you' }));
        await ready();
        assert.equal(await box.inputValue(), edited);
      } else {
        block = false;
        refresh.resolve();
        await cards.waitFor({ state: 'attached' });
        assert(await dialog.isVisible());
        await dialog.locator('.room-quote:enabled').waitFor({ state: 'attached' });
        assert.equal(await field.inputValue(), next);
        // Escape in this textarea dismisses the keyboard. Use Reader's
        // own Back control on both touch and desktop.
        await press(dialog.locator('.room-back'));
        await dialog.waitFor({ state: 'detached' });
        assert.equal(await box.inputValue(), next);
      }
      assert.equal(sent.length, 1);
      return;
    }
    await box.fill(words);
    if (late) {
      await until(waitingForBytes, 'Restored picture was not read');
      assert.equal(await box.inputValue(), words);
    } else if (!textOnly) {
      if (scenario === 'live-first') await highDensity(root);
      else await paste(box);
      await root.locator('.reply-picture').filter({ hasText: 'orchard.png · Ready' }).waitFor();
      await root.locator('.reply-picture img[src]').evaluate(img => img.decode());
    }
    // Inspect the very first frame from the real click, before Playwright
    // can retry a locator assertion or observe a later render.
    await send.evaluate(button => button.addEventListener('click', () => {
      const start = performance.now();
      const box = document.querySelector('#reply .reply-box');
      const top = () => box.getBoundingClientRect().top;
      window.positions = [top()];
      requestAnimationFrame(function follow() {
        if (!window.positions) return;
        window.positions.push(top());
        requestAnimationFrame(follow);
      });
      requestAnimationFrame(() => {
        const root = document.querySelector('#reply'), field = root.querySelector('textarea');
        const row = root.querySelector('.send-preview'), rect = row?.getBoundingClientRect();
        const image = row?.querySelector('img')?.getBoundingClientRect();
        window.previewFrame = { picture: image && { width: image.width, height: image.height }, filename: row?.innerText };
        window.first = { ms: performance.now() - start, body: row?.querySelector('.send-words')?.innerText,
          status: row?.querySelector('[aria-live]')?.innerText, value: field.value,
          editable: !field.disabled && !field.readOnly, pictures: row?.querySelectorAll('img[src]').length,
          visible: rect?.height > 0 && rect.top < innerHeight && rect.bottom > 0 };
      });
    }, { once: true, capture: true }));
    await press(send);
    await page.waitForFunction(() => window.first);
    const { ms, ...first } = await page.evaluate(() => window.first);
    result.firstFrameMs = ms;
    assert.deepEqual(first, { body: words, status: 'Sending…', value: '', editable: true, pictures: textOnly || late ? 0 : 1, visible: true });
    let { picture, filename } = await page.evaluate(() => window.previewFrame);
    if (late) assert(filename.includes('Picture'), 'Missing picture while the retained file loads');
    if (!textOnly && !late) assert(picture?.width && picture.height);
    await shot(scenario + '-sending');
    await box.fill(next);
    await box.press('Meta+Enter');
    assert(await send.isDisabled());
    if (scenario === 'retry') {
      refusal.resolve();
      await retry.waitFor();
      assert.equal(await box.inputValue(), words);
      assert.deepEqual(sent, []);
      await checkPosition();
      await retry.scrollIntoViewIfNeeded();
      await shot('refusal');
      await root.locator('.reply-picture img[src]').evaluate(img => img.decode());
      await press(root.locator('[data-show-other]'));
      assert.equal(await root.locator('[data-other-text]').innerText(), next);
      await shot('other-draft');
      await press(root.locator('[data-close-other]'));
      const lost = page.waitForEvent('requestfailed', r => r.url() === origin + '/api/command' &&
        r.postDataJSON().kind === 'message.send');
      await press(retry);
      await lost;
      await retry.waitFor();
      assert.equal(await box.inputValue(), words);
      assert.equal(prepared.length, 2);
      assert.equal(prepared[0].attachments.length, 1);
      assert.deepEqual(prepared[1].attachments, prepared[0].attachments);
      // The send response has already been lost. Let the independent
      // refresh finish before navigating. A prior networkidle event may
      // predate this send. Keep every page error under the same check.
      if (engine === 'webkit') {
        const end = performance.now() + 8000;
        const views = () => visit.trace().requests.filter(r => r.endpoint === '/api/view');
        let count, latest;
        do {
          assert(performance.now() < end, 'reads did not settle before reload');
          count = views().length;
          await delay(200);
          latest = views();
        } while (latest.length !== count || latest.some(r => r.end === null));
      }
      await visit.reload();
      await ready();
      await retry.waitFor();
      assert.equal(await box.inputValue(), words);
      await root.locator('.reply-picture img[src]').evaluate(img => img.decode());
      // Optimistic retry clears the field and hides Try again before the
      // receipt lookup. Check the original operation and its settled UI.
      const lookup = page.waitForResponse(response => {
        if (response.url() !== origin + '/api/view') return false;
        const { name, args } = response.request().postDataJSON();
        return name === 'operation' && args.operation_id === sent[0];
      });
      await press(retry);
      assert((await lookup).ok());
      await waiting.waitFor({ state: 'hidden' });
      assert(checked.includes(sent[0]));
      assert.equal(await box.inputValue(), '');
      assert(await retry.isHidden());
      await press(root.locator('[data-show-other]'));
      assert.equal(await root.locator('[data-other-text]').innerText(), next);
      await press(root.locator('[data-close-other]'));
    } else {
      // Start the seven seconds only once the server has committed.
      await until(committed, 'Missing public commitment');
      assert(saved);
      if (late) {
        bytes.resolve();
        const img = preview.locator('img[src]');
        await img.evaluate(node => node.decode());
        picture = await img.boundingBox();
        assert(!(await preview.innerText()).includes('Picture'));
        // Dismissing the keyboard leaves the visible input on screen.
        await box.blur();
        assert(await page.evaluate(() => document.activeElement === document.body));
      }
      while (performance.now() - start < 7000) await delay(Math.ceil(7000 - (performance.now() - start)));
      assert(await waiting.isVisible());
      assert.equal(await box.inputValue(), next);
      if (!receiptFirst) {
        await cards.waitFor();
        assert(await preview.locator('.send-words').isHidden());
      }
      receipt.resolve();
      await waiting.waitFor({ state: 'hidden' });
      result.heldMs = elapsed;
      assert(elapsed >= 7000);
      if (receiptFirst) {
        assert.equal(await preview.getAttribute('data-sent-id'), saved);
        assert.equal(await preview.locator('[aria-live]').count(), 0);
        await root.getByText('Sent.', { exact: true }).waitFor();
        assert.equal(await cards.count(), 0);
        assert.equal(await box.inputValue(), next);
        await shot(scenario + '-confirmed');
        await until(rereading, 'Missing topic reread');
        assert(held.includes('topic_opening'));
        block = false;
        refresh.resolve();
      }
    }
    await page.locator('#messages .message-card[data-id="' + saved + '"]').waitFor();
    await preview.waitFor({ state: 'detached' });
    assert.equal(await cards.count(), 1);
    assert.equal(sent.length, 1);
    assert.equal(prepared.at(-1).body, words);
    await shot(scenario + '-published');
    if (scenario !== 'retry') {
      const image = cards.locator('.message-picture img');
      if (picture) await image.evaluate(img => img.decode());
      await checkPosition();
      if (picture) {
        const published = await image.boundingBox();
        result.picture = [picture.width, picture.height, published.width, published.height];
        assert.equal(picture.width, 120);
        assert.equal(picture.height, 80);
        assert(Math.abs(published.width - picture.width) <= 1 && Math.abs(published.height - picture.height) <= 1);
        assert(!filename.includes('orchard.png'));
      }
      assert.equal(await box.inputValue(), next);
      await press(send);
      await page.locator('#messages .message-card').filter({ hasText: next }).waitFor();
      assert.equal(new Set(sent).size, 2);
      assert.equal(prepared[1].body, next);
      assert.deepEqual(prepared[1].attachments, []);
    }
  } finally {
    receipt.resolve();
    refresh.resolve();
    refusal.resolve();
    bytes.resolve();
    console.log(JSON.stringify({ ...result, sends: sent.length, preparations: prepared.length }));
    const closing = performance.now();
    await context.close();
    if (visit.failures().length) console.error(JSON.stringify({ closing, ...visit.trace() }));
    assert.deepEqual(visit.failures(), []);
  }
}

const scenarios = ['held', 'live-first', 'held-text', 'live-text', 'late', 'retry', 'new', 'blocked', 'for-you', 'for-you-next', 'local-copy', 'reader-live', 'reader-receipt'];
const cases = CLEW_CASES?.split(',') ?? scenarios;
try {
  assert(cases.every(name => scenarios.includes(name)));
  for (const type of [chromium, webkit]) {
    const browser = await type.launch(type === chromium ? { executablePath: AIM_CHROME } : {});
    try {
      for (const width of [390, 1440]) {
        for (const scenario of cases) {
          // Every case gets a new board and browser context. Keep results
          // from the other engine and width even when one case fails.
          try {
            await exercise(browser, width, scenario);
          } catch (error) {
            console.error(type.name(), width, scenario, error);
            process.exitCode = 1;
          }
        }
      }
    } finally { await browser.close(); }
  }
} finally {
  host.stdin.end();
  assert.equal((await exit)[0], 0);
}
