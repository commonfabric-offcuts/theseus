// Disposable replies only. Count the same synthetic selection through a
// reload, a refused preparation, the frozen retry and the published card.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { watchPage } from './check-page-errors.mjs';
import { paste } from './check-paste.mjs';

const [fixture, scratch, checkout = fileURLToPath(new URL('../', import.meta.url)), only] = process.argv.slice(2);
const { AIM_CHROME, AIM_PLAYWRIGHT_CORE, CLEW_PICTURES } = process.env;
assert(AIM_CHROME.endsWith('/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing'));
const { chromium, webkit } = createRequire(import.meta.url)(AIM_PLAYWRIGHT_CORE);
const path = fileURLToPath(new URL('check-for-you.py', import.meta.url));
const host = spawn('/usr/bin/python3', ['-IB', path, fixture, scratch, '--checkout', checkout],
  { stdio: ['pipe', 'pipe', 'inherit'] });
const lines = createInterface({ input: host.stdout })[Symbol.asyncIterator]();
const exit = once(host, 'exit');
let fresh = false;
const words = 'Here are the trees along the south wall.';

// In a disposable editor, lose either the bytes of a pending picture
// or the draft reference of a ready one. Keep the selection intact.
function selection(scenario) {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('aim-next-pending');
    request.onsuccess = () => {
      const change = ['missing', 'confirmed', 'mismatch'].includes(scenario);
      const db = request.result, tx = db.transaction('editors', change ? 'readwrite' : 'readonly');
      const store = tx.objectStore('editors'), rows = store.getAll();
      let result;
      rows.onsuccess = () => {
        const row = rows.result.find(r => r.active && r.snapshot?.uploadState?.entries.some(e => e.selected));
        const entries = row?.snapshot.uploadState.entries.filter(e => e.selected);
        const file = entries?.[0];
        if (!file?.bytes_ref || !rows.result.some(r => r.id === file.bytes_ref)) return;
        if (scenario === 'missing' || scenario === 'confirmed') store.delete(file.bytes_ref);
        if (scenario === 'mismatch') {
          if (row.snapshot.draft.attachments[0]?.id !== file.ready_descriptor?.media_id) return;
          row.snapshot.draft.attachments = [];
          store.put(row);
        }
        result = { count: entries.length, id: file.attempts[file.choice].media_id,
          lock: 'aim-next-recovery-writer:' + JSON.stringify([...JSON.parse(row.scope), row.writerId]) };
      };
      tx.oncomplete = () => { db.close(); resolve(result); };
      tx.onabort = () => reject(tx.error);
    };
    request.onerror = () => reject(request.error);
  });
}

// Queue a real lock behind the old page before it departs. Let the new
// page miss that lock at least once, without changing Web Lock results.
async function contend(page, visit, lock, stayLocked, switchThread) {
  const holder = await page.context().newPage();
  await holder.route('**/holder', route => route.fulfill({ contentType: 'text/html', body: 'Holder' }));
  await holder.goto(new URL('/holder', page.url()).href);
  await holder.evaluate(name => {
    window.finished = navigator.locks.request(name, () => new Promise(resolve => { window.release = resolve; }));
  }, lock);
  await page.bringToFront();
  if (switchThread) await switchThread();
  else await visit.reload({ waitUntil: 'domcontentloaded' });
  // The new document records its fallback ID after losing the writer
  // lock. Observe that grant instead of replacing the browser's lock API.
  if (!switchThread) await page.waitForFunction(name => {
    const [instance, actor, previous] = JSON.parse(name.slice(name.indexOf('[')));
    const writer = sessionStorage.getItem('aim-next-recovery-hint:' + JSON.stringify([instance, actor]));
    return writer && writer !== previous;
  }, lock);
  await holder.waitForFunction(() => Boolean(window.release));
  const release = async () => {
    await holder.evaluate(() => { window.release(); return window.finished; });
    await holder.close();
  };
  if (!stayLocked) await release();
  return release;
}

async function exercise(browser, width, scenario) {
  if (fresh) host.stdin.write('fresh\n');
  fresh = true;
  const { origin, instance, ask } = JSON.parse((await lines.next()).value);
  assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
  assert.match(instance, /^synthetic-/);
  const engine = browser.browserType().name(), phone = width === 390;
  const context = await browser.newContext({ viewport: { width, height: phone ? 844 : 900 }, hasTouch: phone, isMobile: phone });
  const page = await context.newPage(), visit = watchPage(page);
  page.setDefaultTimeout(8500);
  const press = button => phone ? button.tap() : button.click();
  const root = page.locator('#reply[data-journal=ready]'), field = root.locator('textarea');
  const images = root.locator('.reply-files img'), send = root.locator('[data-send]');
  const status = root.getByRole('status');
  async function revealWindow() {
    // The shorter thread menu groups Window and Tab under Open in.
    await page.getByRole('menu').waitFor();
    const openIn = page.getByRole('menuitem', { name: 'Open in', exact: true });
    if (await openIn.count()) await openIn.click();
  }
  const shot = async label => {
    if (!CLEW_PICTURES) return;
    await root.evaluate(el => el.scrollIntoView({ block: 'center' }));
    await page.screenshot({ path: CLEW_PICTURES + '/' + [engine, width, label].join('-') + '.png' });
  };
  const command = origin + '/api/command', prepared = [];
  let sends = 0;
  page.on('request', request => {
    if (request.url() !== command) return;
    const { kind, args } = request.postDataJSON();
    if (kind === 'submission.prepare') prepared.push(args.visible_reply);
    if (kind === 'message.send') sends++;
  });
  try {
    await visit.goto(origin + '/clew/?topic=orchard&message=' + ask);
    const saved = page.waitForResponse(r => r.url() === command && r.request().postDataJSON().kind === 'draft.save');
    await field.fill(words);
    assert.equal((await (await saved).json()).status, 'committed');
    if (scenario === 'clipboard') {
      assert((await paste(field, 'text')).native);
      assert.doesNotMatch(await root.textContent(), /picture wasn’t added/);
      assert(await send.isEnabled());
      for (const type of ['empty', 'unreadable']) {
        await paste(field, type);
        assert.match(await root.textContent(), /The picture wasn’t added\./);
        assert(await send.isDisabled());
        assert.equal(await field.inputValue(), words);
        await shot(type);
        await press(root.getByRole('button', { name: 'Remove failed paste' }));
        assert(await send.isEnabled());
      }
    }
    const rail = scenario === 'rail';
    const held = ['held', 'locked', 'missing', 'confirmed'].includes(scenario);
    if (held) await page.evaluate(confirm => {
      const fetch = window.fetch.bind(window);
      window.fetch = async (url, options) => {
        // Hold the receipt after Core saved the picture, or stop the
        // upload before it starts. Only the former can be confirmed.
        if (confirm && url === '/api/media/upload') {
          const response = await fetch(url, options);
          window.uploadHeld = (await response.json()).status === 'committed';
          return new Promise(() => {});
        }
        if (!confirm && url === '/api/command' && JSON.parse(options.body).kind === 'media.begin') {
          window.uploadHeld = true;
          return new Promise(() => {});
        }
        return fetch(url, options);
      };
    }, scenario === 'confirmed');
    const pasted = await paste(field);
    assert.deepEqual(pasted, { native: false, pictures: 1 });
    assert.equal(await field.inputValue(), words);
    if (held) {
      await page.waitForFunction(() => window.uploadHeld);
      assert(await send.isEnabled());
      await field.press('Meta+Enter');
      assert.equal(await send.textContent(), 'Sending…');
      assert.equal(prepared.length, 0);
    } else await root.getByText('orchard.png · Ready').waitFor();
    const picked = await page.evaluate(selection, scenario);
    assert.equal(picked.count, pasted.pictures);
    assert.equal(await images.count(), picked.count);
    if (scenario !== 'clipboard') {
      const switchThread = async () => {
        const other = page.locator('#threads a:not([data-thread-id="' + ask + '"])').first();
        const otherId = await other.getAttribute('data-thread-id');
        await other.click();
        await page.locator('#messages[data-thread-id="' + otherId + '"]').waitFor();
      };
      const release = await contend(page, visit, picked.lock, rail || scenario === 'locked', rail && switchThread);
      if (scenario === 'locked' || rail) {
        if (rail) {
          // Opening a thread from another thread's list bypasses the
          // active field's handoff, with no reload in the parent.
          const link = page.locator('#threads a[data-thread-id="' + ask + '"]');
          await link.press('Shift+F10');
          await revealWindow();
          const [child] = await Promise.all([page.waitForEvent('popup'), page.locator('[data-command=window]').click()]);
          child.setDefaultTimeout(8500);
          const heldBox = child.locator('#reply[data-journal=ready]');
          await heldBox.getByRole('status').filter({ hasText: "The picture wasn’t restored." }).waitFor();
          assert(await heldBox.locator('[data-send]').isDisabled());
          assert(!await heldBox.locator('textarea').isEditable());
          await child.close();
          // Closing the window takes the parent back to the opened thread.
          await page.locator('#messages[data-thread-id="' + ask + '"]').waitFor();
          await status.filter({ hasText: "The picture wasn’t restored." }).waitFor();
        }
        await field.waitFor();
        assert.equal(await field.inputValue(), words);
        assert.match(await status.textContent(), /The picture wasn’t restored\./);
        assert(await send.isDisabled());
        assert(!await field.isEditable());
        if (!rail) await shot('locked');
        if (!phone) {
          await page.locator('#thread-more:visible, #held-more:visible').press('Enter');
          await revealWindow();
          await page.locator('[data-command=window]').click();
          await page.getByText('Finish switching or saving your reply and try again.').waitFor();
          assert(await send.isDisabled());
          assert(!await field.isEditable());
        }
        await release();
        await visit.reload();
      }
      await field.waitFor();
      assert.equal(await field.inputValue(), words);
      if (scenario === 'missing') {
        await status.filter({ hasText: "The picture wasn’t restored." }).waitFor();
        assert(await send.isDisabled());
        await shot('missing');
        await field.press('Meta+Enter');
        assert.deepEqual(prepared, []);
        assert.equal(sends, 0);
        await press(root.getByRole('button', { name: 'Remove orchard.png' }));
        await root.locator('[data-send]:enabled').waitFor();
        assert.doesNotMatch(await status.textContent(), /picture wasn’t restored/);
        console.log(JSON.stringify({ engine, width, scenario, blocked: true, sends }));
        return;
      }
      if (scenario === 'confirmed') {
        // The server already has the publication. A lost local preview
        // must not require a manual check or a second upload.
        await root.getByText('orchard.png · Ready').waitFor();
        assert.equal(prepared.length, 0);
        assert.doesNotMatch(await status.textContent(), /picture wasn’t restored/);
        await root.locator('.reply-files img[alt="Preview unavailable"]').waitFor({ state: 'attached' });
      } else {
        assert.equal(await images.count(), picked.count);
        await root.locator('.reply-files img[src]').waitFor();
        assert.equal(await images.first().evaluate(async img => { await img.decode(); return img.naturalWidth; }), 120);
      }
      if (scenario === 'mismatch') {
        assert(await send.isDisabled());
        await field.press('Meta+Enter');
        assert.deepEqual(prepared, []);
        assert.equal(sends, 0);
        console.log(JSON.stringify({ engine, width, scenario, blocked: true, sends }));
        return;
      }
      if (held && scenario !== 'confirmed') {
        assert(await send.isDisabled());
        const again = root.getByRole('button', { name: /Try again/ });
        await again.waitFor();
        await shot('recovered');
        await press(again);
      }
    }
    await root.getByText('orchard.png · Ready').waitFor();
    const gate = Promise.withResolvers();
    await page.route(command, async route => {
      const { kind, instance_id, operation_id } = route.request().postDataJSON();
      if (kind !== 'submission.prepare' || prepared.length > 1) return route.continue();
      await gate.promise;
      return route.fulfill({ json: { kind, instance_id, operation_id, status: 'rejected', recorded: true,
        error: { code: 'INVALID_ARGUMENT', message: 'Synthetic refusal' } } });
    });
    const frozen = page.waitForRequest(r => r.url() === command && r.postDataJSON().kind === 'submission.prepare');
    await press(send);
    await frozen;
    // The next thought is editable. Neither the picker nor another paste
    // can change the picture in the submission awaiting its receipt.
    const outgoing = root.locator('.send-preview');
    assert(await field.isEditable());
    assert.equal(await field.inputValue(), '');
    assert(await send.isDisabled());
    assert(await root.locator('[data-add]').isDisabled());
    assert.equal(await outgoing.locator('.send-words').textContent(), words);
    assert.equal(await outgoing.locator('img').count(), picked.count);
    assert.equal(await outgoing.locator('[aria-live]').textContent(), 'Sending…');
    await paste(field);
    const warning = await status.textContent();
    assert.equal(await outgoing.locator('img').count(), picked.count);
    gate.resolve();
    assert.match(warning, /The picture wasn’t added\./);
    await status.filter({ hasText: 'Synthetic refusal' }).waitFor();
    assert.equal(await outgoing.count(), 0);
    assert.equal(await field.inputValue(), words);
    assert.equal(await images.count(), picked.count);
    assert.equal(sends, 0);
    if (scenario === 'clipboard') await shot('refusal');
    const sent = page.waitForResponse(r => r.url() === command && r.request().postDataJSON().kind === 'message.send');
    await press(root.getByRole('button', { name: 'Try again', exact: true }));
    const receipt = await (await sent).json();
    assert.equal(receipt.status, 'committed');
    const row = page.locator('.message-card[data-id="' + receipt.result.message_id + '"]');
    await row.filter({ hasText: words }).waitFor({ state: 'attached' });
    const published = await row.locator('[data-picture]').evaluateAll(nodes => nodes.map(n => n.dataset.picture));
    assert.deepEqual(published, [picked.id]);
    assert.equal(sends, 1);
    assert.equal(prepared.length, 2);
    for (const reply of prepared) {
      assert.equal(reply.body, words);
      assert.deepEqual(reply.attachments.map(file => file.id), published);
    }
    console.log(JSON.stringify({ engine, width, scenario, pasted: pasted.pictures, selected: picked.count,
      frozen: prepared.map(reply => reply.attachments.length), published: published.length, sends }));
  } catch (error) {
    console.error({ engine, width, scenario, files: await root.locator('.reply-files').allTextContents(),
      status: await status.allTextContents(), attempts: prepared.length, sends });
    throw error;
  } finally {
    await context.close();
    assert.deepEqual(visit.failures(), []);
  }
}

try {
  for (const engine of [chromium, webkit]) {
    const browser = await engine.launch(engine === chromium ? { executablePath: AIM_CHROME } : {});
    try {
      for (const width of [1440, 390]) {
        for (const scenario of only ? [only] : ['held', 'ready', 'locked', 'missing', 'confirmed', 'mismatch', 'clipboard', 'rail']) {
          if (scenario === 'rail' && width === 390) continue;
          await exercise(browser, width, scenario);
        }
      }
    } finally { await browser.close(); }
  }
} finally {
  host.stdin.end();
  assert.equal((await exit)[0], 0);
}
