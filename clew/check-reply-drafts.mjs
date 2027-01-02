// Real scoped drafts in disposable boards. Two independent writer leases
// share a browser. All checks of saved words come from a fresh third tab.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { watchPage } from './check-page-errors.mjs';
import { paste } from './check-paste.mjs';

const [fixture, scratch] = process.argv.slice(2);
const { AIM_CHROME, AIM_PLAYWRIGHT_CORE, CLEW_PICTURES } = process.env;
const { chromium, webkit } = createRequire(import.meta.url)(AIM_PLAYWRIGHT_CORE);
const path = fileURLToPath(new URL('check-for-you.py', import.meta.url));
const host = spawn('/usr/bin/python3', ['-IB', path, fixture, scratch], { stdio: ['pipe', 'pipe', 'inherit'] });
const lines = createInterface({ input: host.stdout })[Symbol.asyncIterator]();
const exit = once(host, 'exit');
const first = 'I can water the trees on Friday.';
const second = 'The new crates arrived this morning.';
const third = 'I’ll check the south wall on Saturday.';
let fresh = false;

async function run(browser, width, surface, scenario) {
  if (fresh) host.stdin.write('fresh\n');
  fresh = true;
  const { origin, instance, ask } = JSON.parse((await lines.next()).value);
  assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
  assert.match(instance, /^synthetic-/);
  const phone = width === 390, engine = browser.browserType().name();
  const settings = { viewport: { width, height: phone ? 844 : 900 }, hasTouch: phone };
  const context = await browser.newContext(settings);
  // An isolated profile lets a real send rotate the slot while the first
  // profile holds its lock. The resulting recorded refusal comes from Core.
  const peer = ['conflict', 'omitted'].includes(scenario) ? await browser.newContext(settings) : context;
  const press = loc => phone ? loc.tap() : loc.click();
  const visits = [], writes = [], receipts = [];
  const topic = surface === 'new-thread';
  const closed = scenario === 'closed' || scenario === 'closed-after-rejection';
  const url = origin + '/clew/?topic=orchard' + (topic ? '' : '&message=' + ask);
  const command = origin + '/api/command', view = origin + '/api/view';
  let blocked, refused = 0, omit = scenario === 'omitted', omitted = 0;
  // Leave real reads alone, especially through WebKit navigations.
  if (['reads', 'conflict', 'omitted'].includes(scenario)) await context.route(view, async route => {
    const request = route.request(), { name } = request.postDataJSON();
    if (omit && name === 'topic_opening') {
      // A large private draft can be omitted from an otherwise valid opening.
      const response = await route.fetch(), data = await response.json();
      omitted++;
      return route.fulfill({ response, json: { ...data, editor: null } });
    }
    // Reload still has to admit the message editor before New thread opens.
    if (request.frame().page() === blocked && name === 'editor_state' &&
        (scenario !== 'omitted' || request.postDataJSON().args.source_ref.kind === 'topic')) {
      refused++;
      return route.fulfill({ status: 503, json: { recorded: false, error: { code: 'SERVER_BUSY' } } });
    }
    return route.continue();
  });
  async function open(profile = context) {
    const page = await profile.newPage(), visit = watchPage(page);
    visits.push(visit);
    page.setDefaultTimeout(8500);
    let activity = 0;
    const pending = new Set();
    page.on('request', r => {
      if (r.url() === command) writes.push({ page, ...r.postDataJSON() });
      if (r.url() !== view) return;
      const { name, args } = r.postDataJSON();
      if (name === 'editor_state') assert.equal(args.topic_id, 'orchard');
      pending.add(r);
      activity++;
    });
    for (const event of ['requestfinished', 'requestfailed']) page.on(event, r => pending.delete(r));
    page.on('response', response => {
      if (response.url() === command && response.request().postDataJSON().kind === 'message.send') {
        receipts.push(response.json().then(receipt => ({ page, receipt })));
      }
    });
    if (closed && visits.length === 1) {
      // Stop at dispatch so closing a WebKit page cannot implicitly
      // continue an intercepted network route and publish the message.
      await page.addInitScript(() => {
        const original = window.fetch.bind(window);
        window.fetch = (url, options) => {
          if (url === '/api/command' && JSON.parse(options.body).kind === 'message.send') {
            window.sendHeld = true;
            return new Promise(() => {});
          }
          return original(url, options);
        };
      });
    }
    await visit.goto(url);
    async function enter() {
      await page.locator('#clew[data-topic=orchard] #reply[data-journal=ready]').waitFor({ state: 'attached' });
      if (topic && !await page.locator('#clew[data-new-thread]').count()) {
        if (phone) await press(page.locator('#phone-nav [aria-controls=all-threads]'));
        await press(page.getByRole('button', { name: 'New thread', exact: true }));
        await page.getByRole('textbox', { name: 'Write a new thread' }).waitFor();
      } else if (surface === 'reader') {
        await page.locator('.message-card[data-id="' + ask + '"]').evaluate(el => { el.tabIndex = -1; el.focus(); });
        await page.keyboard.press('Shift+F10');
        await press(page.locator('[role=menu] [data-command=reader]'));
      } else if (surface === 'for-you') {
        if (phone && await page.locator('#reply[data-writing]').count()) await press(page.locator('#reply [data-close]'));
        await press(page.locator('#for-you'));
        await press(page.locator('article[data-message="' + ask + '"]').getByRole('button', { name: 'Answer in your own words' }));
      }
      await field.waitFor();
    }
    const root = page.locator(surface === 'reader' ? 'dialog.room[open]' : surface === 'for-you' ? '.for-you-write' : '#reply');
    const field = root.locator('textarea'), line = root.locator('[data-other-label]'), show = root.locator('[data-show-other]');
    await enter();
    const wait = kind => page.waitForResponse(r => r.url() === command && r.request().postDataJSON().kind === kind)
      .then(async r => { const receipt = await r.json(); assert.equal(receipt.status, 'committed', JSON.stringify(receipt.error)); return receipt; });
    const fill = async text => { await page.bringToFront(); await field.fill(text); };
    const save = async text => { await fill(text); await wait('draft.save'); };
    const send = async () => {
      await page.bringToFront();
      const sent = wait('message.send');
      await press(root.locator('[data-send]'));
      return sent;
    };
    async function reload(interrupt = false) {
      // Wait for the commit's refresh to settle, even if the document
      // reached networkidle before this test action began.
      if (!interrupt && engine === 'webkit') {
        const end = performance.now() + 8000;
        let seen;
        do {
          assert(performance.now() < end, 'reads did not settle before reload');
          seen = activity;
          await page.waitForTimeout(200);
        } while (pending.size || seen !== activity);
      }
      pending.clear();
      await visit.reload();
      await enter();
    }
    const photo = async label => {
      if (!CLEW_PICTURES || !['occupied', 'reads'].includes(scenario)) return;
      await root.scrollIntoViewIfNeeded();
      await page.screenshot({ path: CLEW_PICTURES + '/' + [engine, width, label].join('-') + '.png' });
    };
    return { page, root, field, line, show, wait, fill, save, send, reload, photo };
  }
  try {
    const a = await open(peer);
    if (scenario === 'conflict') await a.save(first);
    if (closed) {
      const interrupt = async text => {
        await a.fill(text);
        const prepared = a.wait('submission.prepare');
        await press(a.root.locator('[data-send]'));
        await prepared;
        await a.page.waitForFunction(() => window.sendHeld);
      };
      if (scenario === 'closed-after-rejection') {
        // Resolve an earlier interrupted attempt as SEND_NOT_RECEIVED.
        // It stays first in the oldest-first list of unsent submissions.
        await interrupt(third);
        await a.reload(true);
        const resolved = a.wait('submission.resolve');
        await press(a.root.locator('[data-check]'));
        await resolved;
        await a.root.getByText(/Didn't send/).waitFor();
      }
      await interrupt(first);
      await a.page.close();
      assert(!writes.some(r => r.kind === 'message.send'));
    }
    const b = await open();
    const submitted = tab => writes.filter(r => r.page === tab.page && r.kind === 'submission.prepare');
    const checkText = async (tab, text) => {
      assert.equal(await tab.field.inputValue(), text);
      assert(await tab.field.isEditable());
    };
    if (closed) {
      await b.fill(first);
      await press(b.root.locator('[data-send]'));
      await b.line.filter({ hasText: /^Not sent yet/ }).waitFor();
      await checkText(b, first);
      assert.equal(submitted(b).length, 0);
      await b.fill(second);
      if (topic) {
        await press(b.root.locator('[data-send]'));
        await b.root.locator('[data-send]:enabled').waitFor();
        await checkText(b, second);
        assert.equal(submitted(b).length, 0);
      } else {
        await b.send();
        assert.deepEqual(submitted(b).map(r => r.args.visible_reply.body), [second]);
      }
      assert.equal(writes.filter(r => r.kind === 'submission.resolve').length, scenario === 'closed-after-rejection' ? 1 : 0);
    } else if (scenario === 'session') {
      // Restore this synthetic writer's journal from a previous runtime.
      // Leave the page, the live session and Core's receipts untouched.
      await b.save(first);
      await b.save('');
      await b.page.waitForFunction(() => new Promise((resolve, reject) => {
        const request = indexedDB.open('aim-next-pending');
        request.onsuccess = () => {
          const db = request.result, tx = db.transaction('editors', 'readwrite');
          const store = tx.objectStore('editors'), rows = store.getAll();
          let changed = false;
          rows.onsuccess = () => {
            for (const row of rows.result) {
              const s = row.snapshot;
              if (s?.sourceRef.kind !== 'topic' || s.draft.body || s.draft.revision !== 2) continue;
              s.activeAuthority.authority_epoch = 'previous';
              store.put(row);
              changed = true;
            }
          };
          tx.oncomplete = () => { db.close(); resolve(changed); };
          tx.onabort = () => reject(tx.error);
        };
      }));
      await b.reload();
      const rejected = b.page.waitForResponse(r => r.url() === command && r.request().postDataJSON().kind === 'draft.save');
      await b.fill(second);
      assert.equal((await (await rejected).json()).error.code, 'AUTHORITY_CHANGED');
      const resume = b.root.getByRole('button', { name: 'Resume writing' });
      await resume.waitFor();
      assert.equal(await b.field.isEditable(), false);
      assert.equal(await b.field.inputValue(), second);
      assert.match(await b.root.getByRole('status').textContent(), /session changed/);
      assert((await paste(b.field, 'text')).native);
      assert.doesNotMatch(await b.root.textContent(), /picture wasn’t added/);
      assert.equal((await paste(b.field)).native, false);
      assert.match(await b.root.getByRole('status').textContent(), /The picture wasn’t added\..*session changed/);
      assert.equal(await b.root.locator('.reply-files img').count(), 0);
      const saved = b.wait('draft.save');
      await press(resume);
      await saved;
      await checkText(b, second);
      await b.send();
    } else if (scenario === 'conflict') {
      const held = Promise.withResolvers(), proceed = Promise.withResolvers();
      await b.page.route(command, async route => {
        if (route.request().postDataJSON().kind === 'draft.save') {
          held.resolve();
          await proceed.promise;
        }
        await route.continue();
      });
      await b.fill(second);
      await Promise.race([held.promise, b.page.waitForTimeout(8000).then(() => assert.fail('B did not save'))]);
      await a.send();
      const rejected = b.page.waitForResponse(r => r.url() === command && r.request().postDataJSON().kind === 'draft.save');
      blocked = b.page;
      proceed.resolve();
      const response = await (await rejected).json();
      assert.equal(response.recorded, true);
      assert.equal(response.error.code, 'REVISION_CONFLICT');
      await b.page.bringToFront();
      await checkText(b, second);
      await b.field.press('End');
      await b.page.keyboard.type(' More');
      await b.root.getByText(/Couldn’t check the saved draft/).waitFor();
      assert.equal((await paste(b.field)).pictures, 1);
      await b.root.getByText('orchard.png · Ready').waitFor();
      assert.equal(await b.root.locator('.reply-files img').count(), 1);
      blocked = null;
      const saved = b.wait('draft.save');
      await b.reload();
      await checkText(b, second + ' More');
      await b.root.getByText('orchard.png · Ready').waitFor();
      await saved;
      const receipt = await b.send();
      const frozen = submitted(b).map(r => r.args.visible_reply.attachments.map(ref => ref.id));
      const images = b.page.locator('.message-card[data-id="' + receipt.result.message_id + '"] [data-picture]');
      await images.first().waitFor({ state: 'attached' });
      assert.equal(await images.count(), 1);
      assert.deepEqual(frozen, [[await images.first().getAttribute('data-picture')]]);
    } else if (scenario === 'keep') {
      await a.save(first);
      await b.fill(second);
      await b.show.waitFor();
      await b.send();
      await b.root.getByText('Sent.', { exact: true }).waitFor();
      await press(b.show);
      assert.equal(await b.root.locator('[data-other-text]').textContent(), first);
      if (surface === 'for-you') {
        await press(b.root.getByRole('button', { name: 'Done', exact: true }));
        await b.root.waitFor({ state: 'hidden' });
      }
    } else if (scenario === 'cycles') {
      await a.save(first);
      const c = await open();
      await checkText(c, first);
      await a.send();
      await b.save(second);
      await b.send();
      await c.page.bringToFront();
      await press(c.root.locator('[data-send]'));
      await c.root.locator('[data-send]:enabled').waitFor();
      await checkText(c, first);
      await c.root.getByText(/These words were already sent/).waitFor();
      assert.equal(submitted(c).length, 0);
      const bodies = () => writes.filter(r => r.kind === 'submission.prepare').map(r => r.args.visible_reply.body);
      const committed = async () => (await Promise.all(receipts)).filter(r => r.receipt.status === 'committed').length;
      assert.deepEqual(bodies(), [first, second]);
      assert.equal(await committed(), 2);
      await c.save(third);
      await c.send();
      assert.deepEqual(bodies(), [first, second, third]);
      assert.equal(await committed(), 3);
      console.log(JSON.stringify({ engine, surface, stale: 0, beforeEdit: 2, afterEdit: 3 }));
    } else if (scenario === 'omitted') {
      // B starts without a submission cursor and saves only on this device.
      // A sends those same words. Reload B with the new server slot present.
      assert(omitted > 0);
      blocked = b.page;
      await b.fill(first);
      await b.root.getByText(/Couldn’t check the saved draft/).waitFor();
      assert(refused > 0);
      await a.fill(first);
      await a.send();
      await b.page.bringToFront();
      omit = false;
      await b.reload();
      await checkText(b, first);
      blocked = null;
      await press(b.root.locator('[data-send]'));
      await b.root.getByText(/These words were already sent/).waitFor();
      await checkText(b, first);
      assert.equal(submitted(b).length, 0);
      await b.save(second);
      await b.send();
      assert.deepEqual(submitted(b).map(r => r.args.visible_reply.body), [second]);
    } else if (scenario === 'duplicate') {
      await a.save(first);
      await a.send();
      await b.fill(first);
      await b.root.getByText(/These words were already sent/).waitFor();
      await press(b.root.locator('[data-send]'));
      await b.root.locator('[data-send]:enabled').waitFor();
      assert.equal(submitted(b).length, 0);
      await checkText(b, first);
      await b.save(second);
      await b.send();
      await b.root.getByText('Sent.', { exact: true }).waitFor();
      await b.fill(third);
      await b.send();
      assert.deepEqual(submitted(b).map(r => r.args.visible_reply.body), [second, third]);
    } else if (scenario === 'stale') {
      if (surface === 'for-you') {
        // Answering removes an Ask from For you. Have the other tab
        // empty its saved text so the Ask remains open through reload.
        await a.save(first);
        await b.fill(second);
        await b.show.waitFor();
        const saved = b.wait('draft.save');
        await a.save('');
        await b.page.bringToFront();
        await saved;
      } else {
        await a.fill(first);
        await a.send();
        await b.save(second);
      }
      await b.reload();
      await checkText(b, second);
      await b.send();
      assert.deepEqual(submitted(b).map(r => r.args.visible_reply.body), [second]);
    } else if (scenario === 'lock') {
      const started = Promise.withResolvers(), release = Promise.withResolvers();
      await a.page.route(command, async route => {
        if (route.request().postDataJSON().kind === 'message.send') {
          started.resolve();
          await release.promise;
        }
        await route.continue();
      });
      await a.fill(first);
      await press(a.root.locator('[data-send]'));
      await Promise.race([started.promise, a.page.waitForTimeout(8000).then(() => assert.fail('A did not send'))]);
      await b.fill(second);
      await press(b.root.locator('[data-send]'));
      await b.root.getByText('Waiting for another tab to finish sending.').waitFor();
      await b.line.filter({ hasText: /^Not sent yet/ }).waitFor({ timeout: 12500 });
      assert.equal(submitted(b).length, 0);
      await checkText(b, second);
      const sent = a.wait('message.send');
      release.resolve();
      await sent;
      await b.send();
    } else if (scenario === 'reads') {
      blocked = b.page;
      await b.fill(second);
      await b.root.getByText(/Couldn’t check the saved draft/).waitFor();
      await b.field.press('End');
      await b.page.keyboard.type(' More');
      await press(b.root.locator('[data-check-draft]'));
      await b.page.waitForFunction(() => !document.querySelector('[data-check-draft]').disabled);
      assert(refused >= 2);
      const before = refused, start = performance.now();
      await press(b.root.locator('[data-send]'));
      await b.root.getByText('Sending…', { exact: true }).waitFor();
      await b.line.filter({ hasText: /^Not sent yet. Couldn’t check the saved draft/ }).waitFor({ timeout: 19000 });
      assert(performance.now() - start >= 14500 && refused - before > 4);
      await checkText(b, second + ' More');
      assert.equal(submitted(b).length, 0);
      assert(!writes.some(r => r.kind === 'draft.save'));
      await b.photo('not-sent');
      blocked = null;
      await b.reload();
      await checkText(b, second + ' More');
      await b.send();
    } else {
      // Hold A after the read. Try to put B's save in that gap.
      const gate = Promise.withResolvers(), started = Promise.withResolvers();
      await a.page.route(command, async route => {
        if (route.request().postDataJSON().kind === 'draft.save') { started.resolve(); await gate.promise; }
        await route.continue();
      });
      await a.fill(first);
      await Promise.race([started.promise, a.page.waitForTimeout(8000).then(() => assert.fail('A did not save'))]);
      await b.fill(second);
      await b.page.waitForTimeout(800);
      assert.equal(writes.filter(r => r.kind === 'draft.save').length, 1);
      gate.resolve();
      await b.show.waitFor();
      await checkText(b, second);
      const c = await open();
      await checkText(c, first);
      await b.page.bringToFront();
      await b.photo('notice');
      await press(b.show);
      assert.equal(await b.root.locator('[data-other-text]').textContent(), first);
      await b.photo('card');
      await press(b.root.locator('[data-close-other]'));
      await b.reload();
      await checkText(b, second);
      await b.show.waitFor();
      if (scenario === 'resume') {
        const saved = b.wait('draft.save');
        await a.send();
        await b.page.bringToFront();
        await saved;
        await b.line.waitFor({ state: 'hidden' });
        await checkText(await open(), second);
      } else {
        const held = Promise.withResolvers(), proceed = Promise.withResolvers();
        await b.page.route(command, async route => {
          if (route.request().postDataJSON().kind === 'message.send') {
            held.resolve();
            await proceed.promise;
          }
          await route.continue();
        });
        await press(b.root.locator('[data-send]'));
        await Promise.race([held.promise, b.page.waitForTimeout(8000).then(() => assert.fail('B did not send'))]);
        if (topic) {
          // Publication, not preparation, clears a topic draft.
          await c.fill(third);
          await c.page.waitForTimeout(800);
          assert.equal(writes.filter(r => r.kind === 'draft.save').length, 1);
          const saved = c.wait('draft.save'), sent = b.wait('message.send');
          proceed.resolve();
          await sent;
          await saved;
          await checkText(await open(), third);
        } else {
          // A message draft has already been cleared. Lose the page before
          // publication. Check the copy before resolving the original act.
          await b.reload(true);
          proceed.resolve();
          await b.show.waitFor();
          await press(b.show);
          assert.equal(await b.root.locator('[data-other-text]').textContent(), first);
          await press(b.root.locator('[data-close-other]'));
          const resolved = b.wait('submission.resolve');
          await press(b.root.locator('[data-check]'));
          await resolved;
          await b.root.getByText(/Didn't send/).waitFor();
          await checkText(b, second);
          await b.send();
        }
        assert.deepEqual(submitted(b).map(r => r.args.visible_reply.body), topic ? [second] : [second, second]);
        await b.page.bringToFront();
        await b.show.waitFor();
        await b.photo('sent');
        await b.reload();
        await press(b.show);
        assert.equal(await b.root.locator('[data-other-text]').textContent(), first);
      }
    }
    const published = (await Promise.all(receipts)).filter(row => row.page === b.page && row.receipt.status === 'committed');
    assert.equal(published.length, scenario === 'resume' || closed && topic ? 0 : scenario === 'duplicate' ? 2 : 1);
    assert.deepEqual(visits.flatMap(v => v.failures()), []);
    console.log(JSON.stringify({ engine, width, surface, scenario, refused, publications: published.length }));
  } catch (error) {
    console.error({ engine, width, surface, scenario, writes: writes.map(r => r.kind) });
    for (const page of context.pages()) console.error(await page.locator('.reply-feedback:visible,.reply-alternate:visible').allTextContents());
    throw error;
  } finally { await context.close(); if (peer !== context) await peer.close(); }
}

try {
  for (const engine of [webkit, chromium]) {
    const browser = await engine.launch(engine === chromium ? { executablePath: AIM_CHROME } : {});
    try {
      await run(browser, 390, 'new-thread', 'omitted');
      await run(browser, 1440, 'reply', 'closed');
      await run(browser, 1440, 'reply', 'closed-after-rejection');
      await run(browser, 1440, 'new-thread', 'closed');
      await run(browser, 1440, 'reply', 'cycles');
      await run(browser, 1440, 'new-thread', 'cycles');
      await run(browser, 390, 'new-thread', 'reads');
      await run(browser, 390, 'new-thread', 'lock');
      await run(browser, 390, 'for-you', 'keep');
      await run(browser, 1440, 'reader', 'keep');
      await run(browser, 1440, 'reply', 'duplicate');
      for (const width of [390, 1440]) {
        await run(browser, width, 'new-thread', 'session');
        await run(browser, width, 'new-thread', 'conflict');
      }
      await run(browser, 1440, 'reply', 'interrupted');
      for (const width of [1440, 390]) {
        await run(browser, width, 'new-thread', 'occupied');
        for (const surface of ['new-thread', 'reply', 'reader', 'for-you']) await run(browser, width, surface, 'stale');
      }
      if (CLEW_PICTURES) await run(browser, 1280, 'new-thread', 'occupied');
      await run(browser, 390, 'new-thread', 'resume');
    } finally { await browser.close(); }
  }
} finally { host.stdin.end(); assert.equal((await exit)[0], 0); }
