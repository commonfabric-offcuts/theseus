// Functional checks on a disposable loopback board. No timings or speed verdict.
import { beforePreload } from './check-cold.mjs';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readdir, rmdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const [fixture, scratch, checkout = fileURLToPath(new URL('../', import.meta.url))] = process.argv.slice(2);
const { AIM_CHROME, AIM_PLAYWRIGHT_CORE } = process.env;
assert(fixture && scratch && AIM_PLAYWRIGHT_CORE && AIM_CHROME?.endsWith(
  '/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing'));
const { chromium, webkit } = createRequire(import.meta.url)(AIM_PLAYWRIGHT_CORE);

const frames = page => page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));

// Hold the device's completion callbacks while typing. A waiting write
// can absorb another keystroke, including undo to the sent text.
async function checkEditWarning(entry) {
  const result = await entry.evaluate(async field => {
    const original = field.value;
    const warns = () => !window.dispatchEvent(new Event('beforeunload', { cancelable: true }));
    const input = value => {
      field.value = value;
      field.dispatchEvent(new InputEvent('input', { bubbles: true }));
      return warns();
    };
    const put = IDBObjectStore.prototype.put;
    const writes = [];
    let ready;
    const next = () => new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(Error('Missing edit write')), 8000);
      ready = release => { clearTimeout(timeout); resolve(release); };
    });
    IDBObjectStore.prototype.put = function (row, ...args) {
      if (this.transaction.db.name === 'theseus-message-edit-v1' && this.name === 'writing') {
        writes.push(row.value);
        const tx = this.transaction;
        tx.addEventListener('complete', event => {
          event.stopImmediatePropagation();
          ready(() => tx.oncomplete(event));
        }, { once: true });
      }
      return put.call(this, row, ...args);
    };
    try {
      const before = warns();
      const changed = next();
      input(original + '?');
      const commit = await changed;
      commit();
      await new Promise(resolve => setTimeout(resolve, 0));
      const savedEdit = warns();
      const first = next();
      const typing = input(original + '.');
      const release = await first;
      const second = next();
      const queued = input(original + '.!');
      const undo = input(original);
      release();
      const finish = await second;
      const olderDone = warns();
      finish();
      await new Promise(resolve => setTimeout(resolve, 0));
      return { before, savedEdit, typing, queued, undo, olderDone, savedUndo: warns(), writes, original };
    } finally { IDBObjectStore.prototype.put = put; }
  });
  const { original, writes, ...warnings } = result;
  assert.deepEqual(writes, [original + '?', original + '.', original]);
  assert.deepEqual(warnings, {
    before: false, savedEdit: false, typing: true, queued: true, undo: true, olderDone: true, savedUndo: false,
  });
}

// The device still has the original after two refused writes. Undo
// should clear the warning, even before Core's draft timer has run.
async function checkFailedEdit(page, entry, original) {
  const result = await entry.evaluate(async field => {
    const put = IDBObjectStore.prototype.put, writes = [];
    IDBObjectStore.prototype.put = function (row, ...args) {
      if (this.transaction.db.name === 'theseus-message-edit-v1' && this.name === 'writing') {
        if (window.keepEditImages && args[0].startsWith('edit-images:')) {
          this.transaction.addEventListener('complete', () => { window.editImageStored = true; });
          return put.call(this, row, ...args);
        }
        writes.push(row.value);
        throw Error('Device write refused');
      }
      return put.call(this, row, ...args);
    };
    window.restoreEditPut = () => { IDBObjectStore.prototype.put = put; };
    const input = async value => {
      field.value = value;
      field.dispatchEvent(new InputEvent('input', { bubbles: true }));
      // Let the synchronous rejection settle before queuing another put.
      await new Promise(resolve => setTimeout(resolve, 0));
      return !dispatchEvent(new Event('beforeunload', { cancelable: true }));
    };
    const start = field.value;
    const typed = await input(start + '!');
    const undo = await input(start);
    return { typed, undo, writes };
  });
  try {
    assert.deepEqual(result, { typed: true, undo: false, writes: [original + '!', original] });
    await checkDraftUndo(page, entry, original, true);
  } finally { await page.evaluate(() => { window.restoreEditPut(); delete window.restoreEditPut; }); }
  await checkDraftUndo(page, entry, original, false);
  await entry.focus();
}

const blocked = "Your last change isn't saved yet. Try again in a moment.";
async function checkBlockedBack(page, entry, expected) {
  const here = await page.evaluate(() => {
    const href = location.href, state = history.state;
    delete window.editBack;
    history.replaceState({ editBack: true }, '', '/clew/?topic=orchard');
    history.pushState(state, '', href);
    // A synchronous refusal can restore the URL before this listener runs.
    addEventListener('popstate', event => { window.editBack = event.state?.editBack; }, { once: true, capture: true });
    history.back();
    return href;
  });
  await page.waitForFunction(href => window.editBack === true && location.href === href, here);
  assert.equal(await entry.inputValue(), expected);
  assert.equal(await page.locator('.room-notice').textContent(), blocked);
}

// A withdrawn Reply target can leave the thread visible without a
// writer. Another message in it still has an independent Edit action.
async function checkReadOnlyVisit(browser, origin, id) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(8000);
  const menu = async (card, command) => {
    await card.evaluate(el => { el.tabIndex = -1; el.focus(); });
    await page.keyboard.press('Shift+F10');
    await page.locator('[role=menu] [data-command=' + command + ']').click();
  };
  try {
    await page.route(origin + '/api/bootstrap', async route => {
      const response = await route.fetch();
      await route.fulfill({ response, json: { ...await response.json(), person: true } });
    });
    await page.goto(origin + '/clew/?topic=trail');
    await page.locator('#reply[data-journal=ready]').waitFor({ state: 'attached' });
    const own = page.locator('.message-card[data-id="' + id + '"]');
    await own.waitFor();
    const target = page.locator('.message-card:visible:not([data-id="' + id + '"])').first();
    const replyTo = await target.getAttribute('data-id');
    await page.route(origin + '/api/view', async route => {
      if (route.request().postDataJSON().name !== 'topic_opening') return route.continue();
      const response = await route.fetch(), json = await response.json();
      const item = json.feed.items.find(item => item.id === replyTo);
      if (item) item.withdrawal = { kind: 'withdrawn' };
      await route.fulfill({ response, json });
    });
    await menu(target, 'reply');
    await page.locator('#reply[data-journal=read-only]').waitFor({ state: 'attached' });
    await menu(own, 'reader');
    await page.locator('dialog.room[open] .room-edit-button').click();
    const entry = page.locator('.room-edit .message-edit-field');
    await entry.waitFor();
    // A new device can store its holder, then lose the opening
    // receipt and fail every later write. Core must still win on retry.
    const draft = 'Draft from Core';
    const kept = page.waitForResponse(r => r.url() === origin + '/api/command' &&
      r.request().postDataJSON().kind === 'message.edit_draft');
    await entry.fill(draft);
    assert.equal((await (await kept).json()).status, 'committed');
    await entry.press('Escape');
    await page.locator('dialog.room[open] .room-edit-button').waitFor();
    await page.evaluate(async () => {
      const name = 'theseus-message-edit-v1';
      await new Promise((resolve, reject) => {
        const drop = indexedDB.deleteDatabase(name);
        drop.onsuccess = resolve;
        drop.onerror = () => reject(drop.error);
      });
      const put = IDBObjectStore.prototype.put;
      let holder = true;
      IDBObjectStore.prototype.put = function (...args) {
        if (this.transaction.db.name === name) {
          if (!holder) throw Error('Device write refused');
          holder = false;
        }
        return put.apply(this, args);
      };
    });
    const writes = [], edit = page.locator('dialog.room[open] .room-edit-button');
    let drop = true;
    await page.route(origin + '/api/command', async route => {
      const request = route.request().postDataJSON();
      if (drop && request.kind === 'message.edit_open') {
        drop = false;
        await route.fetch();
        return route.fulfill({ json: { error: { code: 'REQUEST_UNCONFIRMED' } } });
      }
      if (request.kind !== 'message.edit_draft') return route.continue();
      writes.push(request.args.body);
      return route.abort();
    });
    await edit.click();
    await page.getByText(/Edit could not start/).waitFor();
    for (let i = 0; i < 2; i++) {
      if (i) await entry.press('Escape');
      await edit.click();
      await entry.waitFor();
      assert.equal(await entry.inputValue(), draft);
      assert(await page.evaluate(() => dispatchEvent(new Event('beforeunload', { cancelable: true }))));
      assert.deepEqual(writes, []);
    }
    await entry.fill('Keep the last letter.');
    await checkBlockedBack(page, entry, 'Keep the last letter.');
  } finally {
    // A background topic refresh may still be inside route.fetch().
    try { await page.unrouteAll({ behavior: 'wait' }); }
    finally { await page.close(); }
  }
}

// With a clean device row, reopening selects Core's draft. Exercise
// both a confirmed draft with failing local writes and a held receipt
// with healthy writes. In each case the person then undoes to the base.
async function checkDraftUndo(page, entry, original, failed) {
  const changed = original + ' draft';
  const draft = (request, body) => {
    if (!request.url().endsWith('/api/command')) return false;
    const command = request.postDataJSON();
    return command.kind === 'message.edit_draft' && command.args.body === body;
  };
  const release = Promise.withResolvers(), back = Promise.withResolvers();
  let sentChange = false;
  const hold = async route => {
    if (draft(route.request(), changed)) {
      sentChange = true;
      if (failed) await back.promise;
    }
    if (!sentChange || !draft(route.request(), failed ? original : changed)) return route.continue();
    const response = await route.fetch();
    await release.promise;
    await route.fulfill({ response });
  };
  const quiet = () => page.waitForFunction(() => dispatchEvent(new Event('beforeunload', { cancelable: true })));
  const reopen = async expected => {
    await entry.press('Escape');
    await page.locator('dialog.room[open] .room-edit-button').click();
    await entry.waitFor();
    assert.equal(await entry.inputValue(), expected);
  };
  const url = '**/api/command';
  await page.route(url, hold);
  let restored;
  try {
    const sent = page.waitForRequest(request => draft(request, changed)).catch(() => null);
    await entry.fill(changed);
    if (failed) {
      // Same-document Back must restore the address and keep the field
      // while the local put has failed and the draft has not reached Core.
      await checkBlockedBack(page, entry, changed);
      back.resolve();
    }
    const request = await sent;
    assert(request, 'missing first draft');
    if (failed) {
      const receipt = await request.response();
      assert.equal((await receipt.json()).status, 'committed');
      await quiet();
      if (page.viewportSize().width === 1440) {
        // A pasted image can remain visible after both selection and
        // capture fail. It cannot override the text on Core at reload.
        await entry.evaluate(el => {
          const paste = new Event('paste', { bubbles: true, cancelable: true });
          const file = new File(['test'], 'trial.png', { type: 'image/png' });
          Object.defineProperty(paste, 'clipboardData', { value: { files: [file] } });
          el.dispatchEvent(paste);
        });
        await page.locator('.message-edit-attachments').getByText('Retry device save').waitFor({ state: 'attached' });
        assert(await page.evaluate(() => dispatchEvent(new Event('beforeunload', { cancelable: true }))));
      } else {
        await reopen(changed);
        if (page.viewportSize().width === 1280) {
          // A durable selection gives the stale text row precedence.
          // No keys have been pressed in this opening.
          await quiet();
          await entry.evaluate(async el => {
            window.keepEditImages = true;
            const canvas = document.createElement('canvas');
            canvas.width = canvas.height = 1;
            const png = await new Promise(resolve => canvas.toBlob(resolve));
            const paste = new Event('paste', { bubbles: true, cancelable: true });
            const file = new File([png], 'trial.png', { type: 'image/png' });
            Object.defineProperty(paste, 'clipboardData', { value: { files: [file] } });
            el.dispatchEvent(paste);
          });
          await page.waitForFunction(() => window.editImageStored);
          assert(await page.evaluate(() => !dispatchEvent(new Event('beforeunload', { cancelable: true }))));
          await entry.press('Escape');
          await frames(page);
          assert.equal(await entry.inputValue(), changed);
          const remove = page.locator('.message-edit-attachments [data-method=remove]:enabled');
          await remove.evaluate(button => button.click());
          await quiet();
          await reopen(changed);
        }
      }
    }
    restored = page.waitForResponse(response => draft(response.request(), original)).catch(() => null);
    await entry.fill(original);
    // Repeated Escape must not force the dialog closed during a failed undo.
    await entry.press('Escape');
    await entry.press('Escape');
    await frames(page);
    assert(await entry.isVisible());
    const notice = page.locator('dialog.room[open] .room-notice');
    assert.equal(await notice.textContent(), blocked);
    await entry.press('ArrowLeft');
    assert.equal(await notice.textContent(), '');
    await page.locator('dialog.room[open] .room-back').click();
    await frames(page);
    assert(await entry.isVisible());
    assert.equal(await notice.textContent(), blocked);
    assert.equal(await entry.inputValue(), original);
    assert(await page.evaluate(() => !dispatchEvent(new Event('beforeunload', { cancelable: true }))));
  } finally {
    back.resolve();
    release.resolve();
    await page.unroute(url, hold);
  }
  const receipt = await restored;
  assert(receipt, 'missing undo draft');
  assert.equal((await receipt.json()).status, 'committed');
  await quiet();
  await reopen(original);
}

// Core saved the first draft. Losing its receipt and then getting busy
// refusals for the replay must not make an undo look safe to leave.
async function checkBusyReplay(page, entry, original) {
  const changed = original + ' uncertain', url = '**/api/command';
  const drafts = [];
  const draft = response => response.url().endsWith('/api/command') &&
    response.request().postDataJSON().kind === 'message.edit_draft';
  let first;
  const refuse = async route => {
    const command = route.request().postDataJSON();
    if (command.kind !== 'message.edit_draft') return route.continue();
    drafts.push(command);
    if (drafts.length === 1) {
      first = await (await route.fetch()).json();
      return route.fulfill({ json: { error: { code: 'REQUEST_UNCONFIRMED' } } });
    }
    await route.fulfill({ status: 503, json: { recorded: false, error: { code: 'SERVER_BUSY' } } });
  };
  await page.route(url, refuse);
  try {
    const lost = page.waitForResponse(draft);
    await entry.fill(changed);
    await (await lost).finished();
    assert.equal(first.status, 'committed');
    // One replay and the transport's three busy retries.
    const refused = page.waitForResponse(response => draft(response) && drafts.length === 5);
    await entry.fill(original);
    await (await refused).finished();
    await frames(page);
    assert.equal(drafts[0].args.body, changed);
    for (const command of drafts.slice(1)) assert.deepEqual(command, drafts[0]);
    assert(await page.evaluate(() => !dispatchEvent(new Event('beforeunload', { cancelable: true }))));
    await entry.press('Escape');
    await frames(page);
    assert(await entry.isVisible());
  } finally { await page.unroute(url, refuse); }
  // Another edit retries the same operation first. The undo then
  // gets its own receipt and the field can be left quietly.
  const restored = page.waitForResponse(response => draft(response) && response.request().postDataJSON().args.body === original);
  await entry.fill(original + '.');
  await entry.fill(original);
  assert.equal((await (await restored).json()).status, 'committed');
  await page.waitForFunction(() => dispatchEvent(new Event('beforeunload', { cancelable: true })));
}

// The first attempt never reached Core. A different holder takes
// the session before the replay, then Edit here commits the undo.
async function checkRetake(page, entry, original) {
  const url = '**/api/command', drafts = [];
  const draft = response => response.url().endsWith('/api/command') &&
    response.request().postDataJSON().kind === 'message.edit_draft';
  let taken;
  const interrupt = async route => {
    const command = route.request().postDataJSON();
    if (command.kind !== 'message.edit_draft') return route.continue();
    drafts.push(command);
    if (drafts.length === 1) return route.fulfill({ json: { error: { code: 'REQUEST_UNCONFIRMED' } } });
    if (drafts.length === 2) {
      const other = { ...command, kind: 'message.edit_open', operation_id: crypto.randomUUID(),
        expected: { authority: command.expected.authority }, args: { holder: crypto.randomUUID() } };
      taken = await (await route.fetch({ postData: other })).json();
    }
    await route.continue();
  };
  await page.route(url, interrupt);
  try {
    const lost = page.waitForResponse(draft);
    await entry.fill(original + ' interrupted');
    await (await lost).finished();
    const replay = page.waitForResponse(draft);
    await entry.fill(original);
    const refusal = await (await replay).json();
    assert.equal(taken.result.taken, true);
    assert.deepEqual(drafts[0], drafts[1]);
    assert.equal(refusal.error.code, 'EDIT_TAKEN');
    assert.equal(refusal.recorded, false);
    const saved = page.waitForResponse(draft);
    await page.locator('.room-edit [data-act=here]').click();
    assert.equal((await (await saved).json()).status, 'committed');
    assert.equal(drafts[2].args.body, original);
    assert(drafts[2].expected.session_revision > drafts[0].expected.session_revision);
    await page.waitForFunction(() => dispatchEvent(new Event('beforeunload', { cancelable: true })));
    await entry.press('Escape');
    await page.locator('dialog.room[open] .room-edit-button').click();
    await entry.waitFor();
    assert.equal(await entry.inputValue(), original);
  } finally { await page.unroute(url, interrupt); }
}

// Another device can take Edit before the first keystroke. The next
// renewal reports EDIT_TAKEN. No writing is at risk on this device.
async function checkCleanTakeover(page, open, expected) {
  const dialog = page.locator('dialog.room[open]');
  const entry = dialog.locator('.message-edit-field');
  const url = '**/api/command';
  let taken;
  const take = async route => {
    const command = route.request().postDataJSON();
    if (command.kind === 'message.edit_draft') {
      const other = { ...command, kind: 'message.edit_open', operation_id: crypto.randomUUID(),
        expected: { authority: command.expected.authority }, args: { holder: crypto.randomUUID() } };
      taken = await (await route.fetch({ postData: other })).json();
    }
    await route.continue();
  };
  const pending = new Set();
  let reads = 0;
  const track = request => {
    if (!/\/api\/(view|bootstrap)$/.test(request.url())) return;
    reads++;
    pending.add(request);
  };
  const finish = request => pending.delete(request);
  await page.route(url, take);
  page.on('request', track);
  page.on('requestfinished', finish);
  page.on('requestfailed', finish);
  try {
    for (const exit of ['escape', 'back', 'reload']) {
      await dialog.locator('.room-edit-button').click();
      await entry.waitFor();
      assert.equal(await entry.inputValue(), expected);
      const renewal = page.waitForResponse(r => r.url().endsWith('/api/command') &&
        r.request().postDataJSON().kind === 'message.edit_draft');
      await entry.evaluate(el => {
        const now = Date.now;
        Date.now = () => now() + 60000;
        try { el.dispatchEvent(new Event('focus')); } finally { Date.now = now; }
      });
      assert.equal((await (await renewal).json()).error.code, 'EDIT_TAKEN');
      assert.equal(taken.result.taken, true);
      await dialog.locator('[data-act=here]').waitFor();
      assert(await page.evaluate(() => dispatchEvent(new Event('beforeunload', { cancelable: true }))),
        'Untouched edit warned after takeover');
      if (exit === 'escape') {
        await entry.press('Escape');
        await dialog.locator('.room-edit-button').waitFor();
        assert.equal(await dialog.locator('.room-notice').textContent(), '');
      } else {
        if (exit === 'back') await dialog.locator('.room-back').click();
        else {
          // Let the takeover refresh finish before deliberately unloading
          // the page. The original document may already be networkidle.
          const end = performance.now() + 8000;
          let seen;
          do {
            assert(performance.now() < end, 'Takeover reads did not settle before reload');
            seen = reads;
            await frames(page);
          } while (pending.size || seen !== reads);
          await page.reload();
          await page.locator('#reply[data-journal=ready]').waitFor({ state: 'attached' });
        }
        await dialog.waitFor({ state: 'detached' });
        await open();
      }
      assert.equal((await dialog.locator('.room-words').innerText()).trim(), expected);
    }
  } finally {
    page.off('request', track);
    page.off('requestfinished', finish);
    page.off('requestfailed', finish);
    await page.unroute(url, take);
  }
}

async function checkOwnEdit(page, origin, width) {
  const own = 'A green boat from ' + width;
  const loads = [], saves = [], opened = [];
  let release = Promise.withResolvers();
  let checking = false, changed = false;
  // With the account marker unreadable, even a restart-aware page must
  // conceal both drafts when the tab leaves and returns.
  await page.addInitScript(() => {
    const get = Storage.prototype.getItem;
    Storage.prototype.getItem = function (key) {
      if (key === 'theseus-people-session-change') throw Error('Storage unavailable');
      return get.call(this, key);
    };
  });
  const wake = () => page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, value: true });
    document.dispatchEvent(new Event('visibilitychange'));
    delete document.hidden;
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await page.route(origin + '/api/bootstrap', async route => {
    const response = await route.fetch(), data = await response.json();
    if (checking) await release.promise;
    await route.fulfill({ response, json: { ...data, person: true, actor: changed ? 'other-reader' : data.actor } });
  });
  page.on('request', request => {
    if (request.url().endsWith('/room-edit.mjs')) loads.push(request.url());
    if (request.url().endsWith('/api/command')) {
      const command = request.postDataJSON();
      if (command.kind === 'message.edit') saves.push(command);
      if (command.kind === 'message.edit_open') opened.push(command);
    }
  });
  await page.goto(origin + '/clew/?topic=trail');
  const cards = page.locator('.message-card:visible');
  const dialog = page.locator('dialog.room[open]');
  const write = dialog.locator('.room-side textarea');
  const edit = dialog.getByRole('button', { name: 'Edit', exact: true });
  const entry = dialog.getByRole('textbox', { name: 'Your message' });
  const open = async card => {
    await card.evaluate(el => { el.tabIndex = -1; el.focus(); });
    await page.keyboard.press('Shift+F10');
    await page.locator('[role=menu] [data-command=reader]').click();
    await write.waitFor();
  };
  await page.locator('#reply[data-journal=ready]').waitFor({ state: 'attached' });
  await open(cards.first());
  assert.equal(await edit.count(), 0);
  await dialog.locator('.room-back').click();
  await dialog.waitFor({ state: 'detached' });
  const box = page.locator('#reply textarea');
  await box.fill(own);
  await box.press('Meta+Enter');
  const card = cards.filter({ hasText: own }).last();
  await card.waitFor();
  const id = await card.getAttribute('data-id');
  await open(card);
  assert.deepEqual(loads, []);
  const held = 'A separate reply to my own note';
  await write.fill(held);
  const moduleGate = Promise.withResolvers();
  await page.route('**/room-edit.mjs', async route => { await moduleGate.promise; await route.continue(); });
  const request = page.waitForRequest('**/room-edit.mjs');
  await edit.click();
  await request;
  await page.keyboard.press('Escape');
  await edit.waitFor();
  const arrived = page.waitForResponse('**/room-edit.mjs');
  moduleGate.resolve();
  await arrived;
  await frames(page);
  assert.equal(opened.length, 0);
  assert.equal(await entry.count(), 0);
  // Focusing the reply while Core opens a session cancels the pending
  // editor. A late answer cannot steal the caret or send a message.
  const gate = Promise.withResolvers();
  const hold = async route => {
    if (route.request().postDataJSON().kind !== 'message.edit_open') return route.continue();
    await gate.promise;
    await route.continue();
  };
  await page.route(origin + '/api/command', hold);
  const opening = r => r.url().endsWith('/api/command') && r.postDataJSON().kind === 'message.edit_open';
  const started = page.waitForRequest(opening);
  let answer;
  try {
    await edit.click();
    await started;
    await write.focus();
    await edit.waitFor();
    assert.equal(opened.length, 1);
    answer = page.waitForResponse(r => opening(r.request()));
  } finally { gate.resolve(); }
  await answer;
  await frames(page);
  assert.equal(await write.evaluate(el => el === document.activeElement), true);
  assert.equal(await entry.count(), 0);
  await page.unroute(origin + '/api/command', hold);
  await edit.click();
  await entry.waitFor();
  assert.equal(await dialog.getByRole('button', { name: 'Previous message', exact: true }).isDisabled(), true);
  assert.equal(await dialog.getByRole('button', { name: 'Next message', exact: true }).isDisabled(), true);
  assert.equal(await dialog.locator('.room-quote').isDisabled(), true);
  assert.equal(opened.length, 2);
  assert.equal(loads.length, 1);
  assert.equal(await entry.inputValue(), own);
  await checkEditWarning(entry);
  await checkFailedEdit(page, entry, own);
  if (width === 1440) await checkBusyReplay(page, entry, own);
  if (width === 1280) await checkRetake(page, entry, own);
  assert.equal(await write.inputValue(), held);
  assert(await entry.evaluate(el => document.activeElement === el));
  const save = dialog.locator('[data-act=save]');
  const send = dialog.locator('.room-side [data-send]');
  const bright = button => button.evaluate(el => getComputedStyle(el).backgroundColor === getComputedStyle(el.closest('dialog')).color);
  assert.deepEqual(await entry.evaluate(el => {
    const style = getComputedStyle(el);
    return [style.outlineStyle, style.resize, style.borderTopWidth];
  }), ['none', 'none', '0px']);
  assert.equal(await save.locator('span').isVisible(), width > 760);
  assert.equal(await bright(save), false);
  assert.equal(await bright(send), false);
  const height = () => entry.evaluate(el => el.clientHeight);
  const initial = await height();
  await entry.fill([own, own, own, own].join('\n'));
  await frames(page);
  const grown = await height();
  assert(grown > initial);
  const draft = own + ' @worker';
  await entry.fill(draft);
  await frames(page);
  assert(await height() < grown);
  assert(await bright(save));
  assert.equal(await bright(send), false);
  await write.focus();
  assert(await bright(send));
  assert.equal(await bright(save), false);
  await entry.focus();
  assert(await bright(save));
  assert.equal(await bright(send), false);
  if (process.env.CLEW_PICTURES) {
    const engine = page.context().browser().browserType().name();
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: join(process.env.CLEW_PICTURES, engine + '-' + width + '-edit.png') });
  }
  await dialog.getByRole('button', { name: "Don't ask" }).click();
  checking = true;
  try {
    const renewal = page.waitForRequest(origin + '/api/bootstrap');
    await wake();
    await renewal;
    await page.locator('#clew').waitFor({ state: 'hidden' });
    await frames(page);
    assert.equal(await entry.isVisible(), false);
    assert.equal(await write.isVisible(), false);
  } finally { release.resolve(); }
  await entry.waitFor();
  assert.equal(await entry.inputValue(), draft);
  await entry.press('Escape');
  await edit.waitFor();
  assert.equal(await write.inputValue(), held);
  await edit.click();
  await entry.waitFor();
  assert.equal(await entry.inputValue(), draft);

  // The first Escape belongs to the picker. Only the second may leave Edit.
  const query = own + ' @';
  const people = dialog.getByRole('listbox', { name: 'People to mention' });
  await entry.fill(query);
  await people.getByRole('option').first().waitFor();
  const selection = () => entry.evaluate(el => [el.selectionStart, el.selectionEnd]);
  const caret = await selection();
  await page.keyboard.press('Escape');
  await frames(page);
  assert.equal(await people.count(), 0);
  assert(await entry.evaluate(el => document.activeElement === el));
  assert.equal(await entry.inputValue(), query);
  assert.deepEqual(await selection(), caret);
  await page.keyboard.press('Escape');
  await edit.waitFor();
  assert.equal(await write.inputValue(), held);
  await edit.click();
  await entry.waitFor();
  assert.equal(await entry.inputValue(), query);
  assert.equal(saves.length, 0);
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  await edit.waitFor();
  assert.equal(saves.length, 0);
  assert.equal(await write.inputValue(), held);
  for (let i = 1; i <= 2; i++) {
    await edit.click();
    await entry.waitFor();
    assert.equal(await entry.inputValue(), i === 1 ? own : own + ' revision 2');
    const next = own + ' revision ' + (i + 1);
    await entry.fill(next);
    if (i === 1) {
      // Start the identity check in the same key event as Save. Even
      // if the page hides, the saved operation must wait for its owner.
      release = Promise.withResolvers();
      const renewal = page.waitForRequest(origin + '/api/bootstrap');
      await entry.evaluate(el => {
        function onSave(event) {
          if (event.key !== 'Enter') return;
          el.removeEventListener('keydown', onSave);
          window.dispatchEvent(new Event('online'));
        }
        el.addEventListener('keydown', onSave);
      });
      try {
        await entry.press('Meta+Enter');
        await renewal;
        await dialog.locator('.message-edit-status[data-state=saving]').waitFor({ state: 'attached' });
        await frames(page);
        assert.equal(saves.length, 0);
      } finally { release.resolve(); }
    } else {
      // Commit in the disposable fixture, then lose the wire answer.
      // Retry must use its receipt. No second edit may be sent.
      let lost = false;
      await page.route(origin + '/api/command', async route => {
        if (lost || route.request().postDataJSON().kind !== 'message.edit') return route.continue();
        lost = true;
        await route.fetch();
        await route.abort();
      });
      await dialog.getByRole('button', { name: 'Save the edit' }).click();
      const lookup = page.waitForRequest(r => r.url().endsWith('/api/view') && r.postDataJSON().name === 'operation');
      await dialog.locator('.room-edit [data-act=retry]').click();
      assert.equal((await lookup).postDataJSON().args.operation_id, saves.at(-1).operation_id);
      assert(lost);
    }
    await dialog.locator('.room-words').filter({ hasText: next }).waitFor();
    await cards.filter({ hasText: next }).waitFor();
    assert.equal(await write.inputValue(), held);
    assert.equal(saves.length, i);
    assert.equal(saves.at(-1).target.message_id, id);
    assert.equal(saves.at(-1).expected.message_revision, i);
    assert.equal(saves.at(-1).args.body, next);
  }
  assert.equal(await dialog.evaluate(el => el.scrollWidth - el.clientWidth), 0);
  assert.equal(loads.length, 1);
  if (width === 1280) await checkCleanTakeover(page, () => open(card), own + ' revision 3');
  const star = dialog.locator('.room-star');
  await star.click();
  await dialog.locator('.room-star[aria-pressed=true]').waitFor();
  await dialog.locator('.room-quote').click();
  assert.equal(await write.inputValue(), held + '\n\n> ' + own + ' revision 3\n\n');
  await edit.click();
  await entry.fill('A private change on this account.');
  changed = true;
  await wake();
  await page.locator('#load-error').waitFor();
  await dialog.waitFor({ state: 'detached' });
  assert.equal(await page.locator('#clew').isVisible(), false);
  assert.equal(saves.length, 2);
  return id;
}
for (const engine of [chromium, webkit]) {
  const directory = await mkdtemp(join(scratch, 'unread-'));
  const host = spawn('/usr/bin/python3', ['-IB', fixture, '--checkout', checkout, '--scratch', directory],
    { stdio: ['pipe', 'pipe', 'inherit'] });
  const exited = once(host, 'exit');
  const lines = createInterface({ input: host.stdout })[Symbol.asyncIterator]();
  let browser;
  try {
    const { origin, instance } = JSON.parse((await lines.next()).value);
    assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
    assert.match(instance, /^synthetic-/);
    browser = await engine.launch(engine === chromium ? { executablePath: AIM_CHROME } : {});
    for (const [width,height] of [[1440,900],[1280,800],[390,844]]) {
      const page = await browser.newPage({viewport:{width,height}});
      try {
        const errors = [];
        await beforePreload(page);
        page.setDefaultTimeout(8000);
        page.on('pageerror', e => errors.push(e.message));
        const id = await checkOwnEdit(page, origin, width);
        if (width === 1440) await checkReadOnlyVisit(browser, origin, id);
        assert.deepEqual(errors, []);
        console.log(engine.name(), width, 'own edit, late open, keep, cancel, save twice, recover, quote, sign out');
      } finally { await page.close(); }
    }
  } finally {
    await browser?.close();
    if (host.exitCode === null && !host.stdin.destroyed) host.stdin.end('stop\n');
    const [code] = await exited;
    assert.equal(code, 0);
    assert.deepEqual(await readdir(directory), []);
    await rmdir(directory);
  }
}
