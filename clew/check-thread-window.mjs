// Native menu and keyboard checks against a disposable board. The optional checkout
// lets the same driver demonstrate the missing behavior on its parent.
import { expandPositions } from '../web/dossier-positions.mjs';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readdir, rmdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const [fixture, scratch, checkout = fileURLToPath(new URL('../', import.meta.url))] = process.argv.slice(2);
const { AIM_CHROME, AIM_PLAYWRIGHT_CORE, CLEW_PICTURES, CLEW_PREVIOUS_APP } = process.env;
assert(fixture && scratch && AIM_PLAYWRIGHT_CORE && AIM_CHROME?.endsWith(
  '/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing'));
const { chromium, webkit } = createRequire(import.meta.url)(AIM_PLAYWRIGHT_CORE);

// After writing scrolls the inline title out, the joined desktop header
// puts the same menu on its visible action button.
const threadActions = '#thread-more:visible, #held-more:visible';

async function openThreadMenu(page) {
  // Filling the draft can reveal the sticky heading at the next paint.
  await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
  await page.locator(threadActions).press('Enter');
  if (page.viewportSize().width > 760) await page.getByRole('menuitem', { name: 'Open in', exact: true }).click();
}

// Decorate only the synthetic projection. Retain the real IDs, draft keys,
// commands, journal, file data and locks of both browser contexts.
async function decorate(context, origin) {
  await context.route(origin + '/api/view', async route => {
    const { name, args } = route.request().postDataJSON();
    if (name !== 'topic_opening' || args.topic_id !== 'orchard') return route.continue();
    const response = await route.fetch(), json = await response.json();
    json.feed = expandPositions(json.feed);
    const items = json.feed.items;
    const root = items.at(-1).stack_position.root_id;
    const cover = { root_id: root, by: 'owner', at_ms: new Date().setHours(9, 21, 0, 0),
      birth: { nature: 'Check', done_when: 'Both boats have returned to the pier.' },
      stands: 'The blue boat passed the marker. The red boat is still beyond the west buoy.',
      sections: [{ key: 'how', text: '| Slot | Work |\n|---|---|\n| Now | Look for the second boat. |\n| Next | Tell the crew when it reaches the pier. |' }] };
    for (const item of items) {
      if (item.stack_position.root_id !== root) continue;
      const facts = { name: { text: 'Boats at the west pier' }, cover, cover_revision: 1 };
      Object.assign(item.stack_position, facts);
      if (item.id === root) {
        Object.assign(item.acts, facts);
        item.body = 'Can you see both boats from the pier?';
        item.question = { state: 'waiting', waiting_on: ['reader'], can_answer_by_reply: true,
          choice_rows: [{ actor_id: 'reader', ask_id: item.id, revision: item.revision, can_choose: true,
            options: ['Both boats', 'Only the blue one'] }] };
      }
    }
    await route.fulfill({ response, json });
  });
}

// A second thread on the page can finish opening before a slow popup.
// In particular it must not take the writer reserved for the delayed child.
async function delayedChild(browser, origin) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage(), gate = Promise.withResolvers();
  context.setDefaultTimeout(7000);
  const ready = p => p.locator('#reply[data-journal=ready] textarea');
  try {
    await page.goto(origin + '/clew/?topic=orchard');
    await ready(page).fill('In transit.');
    await openThreadMenu(page);
    await context.route(origin + '/api/bootstrap', async route => {
      if (route.request().frame().page() !== page) await gate.promise;
      await route.continue();
    });
    const [child] = await Promise.all([page.waitForEvent('popup'), page.locator('[data-command=window]').click()]);
    await page.locator('#show-window').waitFor();
    await page.locator('#threads a:not([data-away])').first().click();
    await ready(page).fill('Elsewhere.');
    gate.resolve();
    await ready(child).waitFor();
    assert.equal(await ready(child).inputValue(), 'In transit.');
    assert.equal(await ready(page).inputValue(), 'Elsewhere.');
    await child.locator('#bring-back').click();
    await page.locator('#threads a[data-away]').waitFor({ state: 'hidden' });
    await page.waitForFunction(() => document.querySelector('#reply textarea')?.value === 'In transit.');
  } finally { gate.resolve(); await context.close(); }
}

// Open an unvisited row directly in a window. The opener cannot leave
// while its own file is only in memory. A later visit must still find the
// popup's file even though no draft.save ever reached the server.
async function refusedReturn(browser, origin, native, quota = false) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  context.setDefaultTimeout(7000);
  const page = await context.newPage();
  const ready = p => p.locator('#reply[data-journal=ready] textarea');
  const writer = (p, id) => p.evaluate(root => {
    const key = Object.keys(sessionStorage).find(k => k.startsWith('aim-next-return-writing:') &&
      JSON.parse(k.slice(k.indexOf(':') + 1))[2]?.[1] === root);
    return key && sessionStorage.getItem(key);
  }, id);
  const upload = (p, name) => p.locator('#reply input[type=file]').setInputFiles({
    name, mimeType: 'text/plain', buffer: Buffer.from(name) });
  const body = 'Keep this unvisited reply and file.';
  const sent = [];
  try {
    await context.route(origin + '/api/command', async route => {
      const command = route.request().postDataJSON();
      if (['submission.prepare', 'message.post', 'message.send'].includes(command.kind)) sent.push(command.kind);
      if (command.kind === 'draft.save' || sent.length) return route.abort('failed');
      return route.continue();
    });
    await page.goto(origin + '/clew/?topic=orchard');
    await ready(page).waitFor();
    const root = await page.locator('#messages').getAttribute('data-thread-id');
    await ready(page).focus();
    const initialTarget = await page.locator('#reply').getAttribute('data-reply-target');
    assert(initialTarget);
    await page.goto(origin + '/clew/?topic=orchard&message=' + initialTarget);
    await ready(page).waitFor();
    const first = await writer(page, root);
    const id = await page.locator('#threads a:not([data-thread-id="' + root + '"])').first().getAttribute('data-thread-id');
    const row = page.locator('#threads a[data-thread-id="' + id + '"]');
    assert(first && !await writer(page, id));
    await row.press('Shift+F10');
    await page.getByRole('menuitem', { name: 'Open in', exact: true }).click();
    const [child] = await Promise.all([page.waitForEvent('popup'), page.locator('[data-command=window]').click()]);
    if (quota) await child.setViewportSize({ width: 480, height: 640 });
    const saved = child.waitForEvent('requestfailed', req => {
      if (req.url() !== origin + '/api/command') return false;
      const command = req.postDataJSON();
      return command.kind === 'draft.save' && command.args.body === body && command.args.attachments?.length;
    });
    await ready(child).fill(body);
    const target = await child.locator('#reply').getAttribute('data-reply-target');
    const second = await writer(child, id);
    assert(target && second && first !== second);
    await upload(child, 'window.txt');
    await child.getByText('window.txt · Ready', { exact: true }).waitFor();
    await saved;
    await page.evaluate(() => {
      const put = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function (value, ...args) {
        if (value?.kind === 'upload-bytes-v1') {
          IDBObjectStore.prototype.put = put;
          throw new DOMException('Full', 'QuotaExceededError');
        }
        return put.call(this, value, ...args);
      };
    });
    await ready(page).fill('Keep the opener.');
    const openerTarget = await page.locator('#reply').getAttribute('data-reply-target');
    await upload(page, 'parent.txt');
    await page.getByText(/Bytes not saved on this device/).first().waitFor();
    if (quota) {
      await page.evaluate(() => {
        const set = Storage.prototype.setItem;
        Storage.prototype.setItem = function (key, value) {
          if (key.startsWith('clew-window-return:')) {
            Storage.prototype.setItem = set;
            throw new DOMException('Full', 'QuotaExceededError');
          }
          return set.call(this, key, value);
        };
      });
      const messages = child.locator('#messages');
      const back = child.locator('#bring-back');
      await child.bringToFront();
      await child.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      const before = await messages.boundingBox();
      await back.click();
      const note = child.locator('.window-note[role=alert]');
      await note.waitFor();
      assert.match(await note.textContent(), /Couldn’t return the draft/);
      assert(await back.isEnabled());
      assert.equal(await ready(child).inputValue(), body);
      assert.deepEqual(await messages.boundingBox(), before);
      const box = await note.boundingBox();
      const action = await back.boundingBox();
      assert(box.y >= action.y + action.height && box.y + box.height <= (await ready(child).boundingBox()).y);
      assert(box.x >= 0 && box.x + box.width <= 480 && box.y + box.height <= 640);
      if (CLEW_PICTURES) await child.screenshot({
        path: join(CLEW_PICTURES, browser.browserType().name() + '-storage.png') });
      await note.getByRole('button', { name: 'Dismiss' }).click();
      await note.waitFor({ state: 'detached' });
    }
    assert(await row.evaluate(link => link.hasAttribute('data-away')));
    if (native) await child.close();
    else await child.locator('#bring-back').click();
    // A failed autosave can replace the transient navigation warning.
    // Wait for the opener to process the close, then check the actual draft.
    await page.locator('#threads a[data-thread-id="' + id + '"]:not([data-away])').waitFor();
    assert(child.isClosed());
    assert.equal(await page.locator('#messages').getAttribute('data-thread-id'), root);
    await page.getByText(/Bytes not saved on this device/).first().waitFor();
    assert.equal(await ready(page).inputValue(), 'Keep the opener.');
    assert.equal(await writer(page, root), first);
    assert.equal(await page.locator('#reply').getAttribute('data-reply-target'), openerTarget);
    await page.getByRole('button', { name: 'Retry device save parent.txt' }).click();
    await page.getByText('parent.txt · Ready', { exact: true }).waitFor();
    const drafts = [];
    for (const [link, thread, owner, recipient, text, name] of [
      [row, id, second, target, body, 'window.txt'],
      [null, root, first, openerTarget, 'Keep the opener.', 'parent.txt'],
      [row, id, second, target, body, 'window.txt'],
    ]) {
      if (link) await link.click();
      else await page.goBack();
      await page.locator('#messages[data-thread-id="' + thread + '"]').waitFor();
      await ready(page).waitFor();
      const draft = { writer: await writer(page, thread), body: await ready(page).inputValue(),
        target: await page.locator('#reply').getAttribute('data-reply-target') };
      assert.deepEqual(draft, { writer: owner, body: text, target: recipient });
      await page.getByText(name + ' · Ready', { exact: true }).waitFor();
      assert.equal(await page.locator('#reply .reply-files button').count(), 1);
      drafts.push({ ...draft, thread, name });
    }
    assert.deepEqual(sent, []);
    console.log(JSON.stringify({ engine: browser.browserType().name(), native, quota, drafts, sends: sent.length }));
  } finally { await context.close(); }
}

// A sibling's local text and file must survive whether it was first drafted
// before the pop-out or while the other thread was in its window.
async function siblingFile(browser, origin, before) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage(), release = Promise.withResolvers();
  context.setDefaultTimeout(7000);
  const ready = p => p.locator('#reply[data-journal=ready] textarea');
  const filename = 'second-thread.txt';
  const savedFile = page.getByRole('button', { name: 'Remove ' + filename });
  if (before) {
    // A previous people sign-in may have left a single, account-wide
    // return writer. It must not tie the two threads together again.
    await page.addInitScript(() => {
      const get = Storage.prototype.getItem, writer = crypto.randomUUID();
      Storage.prototype.getItem = function (key) {
        if (key.startsWith('aim-next-recovery-person-return:')) return writer;
        return get.call(this, key);
      };
    });
    await context.route(origin + '/api/bootstrap', async route => {
      const response = await route.fetch();
      await route.fulfill({ response, json: { ...await response.json(), person: true } });
    });
  }
  async function pop() {
    // Opening the row addresses the root. An unpinned visit can address
    // its newest reply instead, so write on the very target being moved.
    await ready(page).fill('First thread.');
    await openThreadMenu(page);
    const [child] = await Promise.all([page.waitForEvent('popup'), page.locator('[data-command=window]').click()]);
    await ready(child).waitFor();
    await page.locator('#show-window').waitFor();
    assert.equal(await ready(child).inputValue(), 'First thread.');
    return child;
  }
  async function visit(id) {
    await page.locator('#threads a[data-thread-id="' + id + '"]').click();
    await page.locator('#messages[data-thread-id="' + id + '"]').waitFor();
    await ready(page).waitFor();
  }
  try {
    await page.goto(origin + '/clew/?topic=orchard');
    await ready(page).waitFor();
    const root = await page.locator('#messages').getAttribute('data-thread-id');
    const id = await page.locator('#threads a:not([data-thread-id="' + root + '"])').first().getAttribute('data-thread-id');
    let child;
    if (!before) child = await pop();
    await visit(id);
    const body = 'This second draft has a local file.';
    const blocked = page.waitForRequest(req => req.url() === origin + '/api/command' &&
      req.postDataJSON().kind === 'draft.save' && req.postDataJSON().args.body === body);
    await page.route(origin + '/api/command', async route => {
      if (route.request().postDataJSON().kind !== 'draft.save') return route.continue();
      await release.promise;
      await route.abort().catch(() => {});
    });
    await ready(page).fill(body);
    await page.locator('#reply input[type=file]').setInputFiles({
      name: filename, mimeType: 'text/plain', buffer: Buffer.from('Local to B') });
    // The intermediate “Ready to continue upload” is not a confirmed file.
    const confirmed = page.getByText(filename + ' · Ready', { exact: true });
    await confirmed.waitFor();
    await blocked;
    if (before) {
      await visit(root);
      child = await pop();
      await visit(id);
      assert.deepEqual([await ready(page).inputValue(), await savedFile.count()], [body, 1]);
    }
    await child.locator('#bring-back').click();
    await page.locator('#messages[data-thread-id="' + root + '"]').waitFor();
    await ready(page).waitFor();
    assert.equal(await ready(page).inputValue(), 'First thread.');
    assert.equal(await savedFile.count(), 0);
    await visit(id);
    assert.deepEqual([await ready(page).inputValue(), await savedFile.count()], [body, 1]);
    await confirmed.waitFor();
  } finally { release.resolve(); await context.close(); }
}

// Serve the preceding app in the same tab and on the same synthetic origin.
// Two old drafts share one writer. No save with their files reaches Core.
async function upgrade(browser, origin, previousApp) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  context.setDefaultTimeout(8000);
  const page = await context.newPage(), release = Promise.withResolvers();
  let old = true;
  const field = p => p.locator('#reply[data-journal=ready] textarea');
  const text = name => 'Keep my local file ' + name;
  const file = (p, name) => p.getByText(name + ' · Ready', { exact: true });
  async function visit(root) {
    await page.locator('#threads a[data-thread-id="' + root + '"]').click();
    await page.locator('#messages[data-thread-id="' + root + '"]').waitFor();
    await field(page).waitFor();
  }
  async function write(name) {
    const saving = page.waitForRequest(request => {
      const command = request.url() === origin + '/api/command' && request.postDataJSON();
      return command?.kind === 'draft.save' && command.args.body === text(name) && command.args.attachments?.length;
    });
    await field(page).fill(text(name));
    await page.locator('#reply input[type=file]').setInputFiles({
      name, mimeType: 'text/plain', buffer: Buffer.from(name) });
    await file(page, name).waitFor();
    await saving;
  }
  async function check(p, name) {
    assert.equal(await field(p).inputValue(), text(name), name);
    await file(p, name).waitFor();
    assert.equal(await p.locator('#reply .reply-files button').count(), 1);
  }
  try {
    await context.route(url => url.origin === origin && url.pathname.endsWith('/app.mjs'),
      route => old ? route.fulfill({ path: previousApp, contentType: 'text/javascript' }) : route.continue());
    await context.route(origin + '/api/command', async route => {
      const command = route.request().postDataJSON();
      if (command.kind !== 'draft.save') return route.continue();
      if (command.args.attachments?.length) await release.promise;
      await route.abort().catch(() => {});
    });
    await page.goto(origin + '/clew/?topic=orchard');
    await field(page).waitFor();
    const a = await page.locator('#messages').getAttribute('data-thread-id');
    const b = await page.locator('#threads a:not([data-thread-id="' + a + '"])').first().getAttribute('data-thread-id');
    await visit(b);
    await write('before-b.txt');
    await visit(a);
    await write('before-a.txt');
    const url = page.url();
    for (old of [true, false, true, false]) {
      await page.reload();
      await check(page, 'before-a.txt');
      assert.equal(page.url(), url);
    }
    await openThreadMenu(page);
    const [child] = await Promise.all([page.waitForEvent('popup'), page.locator('[data-command=window]').click()]);
    await page.locator('#show-window').waitFor();
    await check(child, 'before-a.txt');
    await visit(b);
    await check(page, 'before-b.txt');
    await child.locator('#bring-back').click();
    await page.locator('#messages[data-thread-id="' + a + '"]').waitFor();
    await check(page, 'before-a.txt');
    old = true;
    await page.reload();
    await check(page, 'before-a.txt');
    old = false;
    await page.reload();
    await check(page, 'before-a.txt');
    await visit(b);
    await check(page, 'before-b.txt');
    return true;
  } finally { release.resolve(); await context.close(); }
}

async function lateOpen(browser, origin, retry, reload = false) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  context.setDefaultTimeout(7000);
  if (reload) {
    // Establish the schema and an actual writer before delaying the next open.
    await page.goto(origin + '/clew/?topic=orchard');
    await page.locator('#reply[data-journal=ready] textarea').waitFor();
  }
  await page.addInitScript(retry => {
    const open = IDBFactory.prototype.open;
    let fail = retry;
    IDBFactory.prototype.open = function (name, ...args) {
      if (name !== 'aim-next-pending') return open.call(this, name, ...args);
      if (fail) {
        fail = false;
        const failed = { error: new DOMException('Unavailable', 'UnknownError') };
        queueMicrotask(() => failed.onerror());
        return failed;
      }
      const pending = {};
      window.resumeOpen = () => {
        IDBFactory.prototype.open = open;
        const real = open.call(this, name, ...args);
        real.onsuccess = () => {
          pending.result = real.result;
          pending.onsuccess();
          window.didOpen = true;
        };
      };
      return pending;
    };
  }, retry);
  try {
    if (reload) await page.reload();
    else await page.goto(origin + '/clew/?topic=orchard');
    if (retry) await page.locator('#reply [data-retry]').click();
    await page.waitForFunction(() => Boolean(window.resumeOpen));
    if (reload) {
      await openThreadMenu(page);
      await page.locator('[data-command=window]').click();
      await page.getByText('Finish switching or saving your reply and try again.').waitFor();
      await page.evaluate(() => window.resumeOpen());
      await page.locator('#reply[data-journal=ready] textarea').waitFor();
      assert.equal(context.pages().length, 1);
      return;
    }
    const locks = () => page.evaluate(async () => (await navigator.locks.query()).held
      .filter(lock => lock.name.startsWith('aim-next-recovery-writer:')).map(lock => lock.name));
    const old = await locks();
    assert.equal(old.length, 1);
    await openThreadMenu(page);
    const [child] = await Promise.all([page.waitForEvent('popup'), page.locator('[data-command=window]').click()]);
    await page.locator('#show-window').waitFor();
    await child.locator('#reply[data-journal=ready] textarea').fill('Only the destination can write.');
    await page.evaluate(() => window.resumeOpen());
    await page.waitForFunction(async () => window.didOpen && (await navigator.locks.query()).held
      .filter(lock => lock.name.startsWith('aim-next-recovery-writer:')).length === 1);
    const after = await locks();
    assert(!after.includes(old[0]));
    assert.equal(await page.locator('#reply textarea').count(), 0);
    assert.equal(await child.locator('#reply textarea').inputValue(), 'Only the destination can write.');
    await child.locator('#bring-back').click();
    await page.locator('#reply textarea').waitFor();
    assert.equal(await page.locator('#reply textarea').inputValue(), 'Only the destination can write.');
    return retry ? 'retry released' : 'initial released';
  } finally { await context.close(); }
}

async function signIn(browser, origin, marker) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  context.setDefaultTimeout(7500);
  const page = await context.newPage();
  const writes = [];
  let gate, changed = false;
  if (!marker) await context.addInitScript(() => {
    const read = Storage.prototype.getItem;
    Storage.prototype.getItem = function (key) {
      if (key === 'theseus-people-session-change') throw Error('Marker unavailable');
      return read.call(this, key);
    };
  });
  await context.route(origin + '/api/bootstrap', async route => {
    const response = await route.fetch(), data = await response.json();
    if (route.request().frame().page() !== page) await gate?.promise;
    await route.fulfill({ response, json: { ...data, person: true, actor: changed ? 'other-reader' : data.actor } });
  });
  context.on('request', request => {
    if (request.url() !== origin + '/api/command') return;
    const { kind } = request.postDataJSON();
    if (['submission.prepare', 'message.send'].includes(kind)) writes.push(kind);
  });
  try {
    await page.goto(origin + '/clew/?topic=trail');
    await page.locator('#reply[data-journal=ready] textarea').waitFor();
    await openThreadMenu(page);
    const [child] = await Promise.all([page.waitForEvent('popup'), page.locator('[data-command=window]').click()]);
    const field = child.locator('#reply[data-journal=ready] textarea');
    await field.fill('A private draft kept here.');
    await field.evaluate(el => el.setSelectionRange(2, 2));
    gate = Promise.withResolvers();
    const held = child.waitForRequest(origin + '/api/bootstrap');
    await child.evaluate(() => {
      Object.defineProperty(document, 'hidden', { configurable: true, value: true });
      document.dispatchEvent(new Event('visibilitychange'));
      delete document.hidden;
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await held;
    assert.equal(await child.locator('#clew').isVisible(), marker);
    assert.equal(await child.locator('#bring-back').isVisible(), marker);
    assert.equal(await field.isVisible(), marker);
    if (marker) {
      await child.keyboard.type('second ');
      assert.equal(await field.inputValue(), 'A second private draft kept here.');
      await child.locator('#reply [data-send]').click();
      await child.locator('#reply [data-check]').waitFor();
      assert.deepEqual(writes, []);
      const sent = child.waitForResponse(r => r.url() === origin + '/api/command' &&
        r.request().postDataJSON().kind === 'message.send');
      gate.resolve();
      assert((await sent).ok());
      assert.deepEqual(writes, ['submission.prepare', 'message.send']);
    } else {
      gate.resolve();
      await field.waitFor();
      assert.equal(await field.inputValue(), 'A private draft kept here.');
      assert.equal(await field.evaluate(el => el.selectionStart), 2);
      changed = true;
      await child.evaluate(() => window.dispatchEvent(new Event('online')));
      await child.locator('#load-error').waitFor();
      assert.equal(await child.locator('#reply textarea, #messages .message-card').count(), 0);
      assert.equal(await child.locator('#bring-back').isVisible(), false);
      assert.deepEqual(writes, []);
    }
  } finally { gate?.resolve(); await context.close(); }
}

async function phone(browser, origin) {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true });
  page.setDefaultTimeout(6000);
  try {
    await page.goto(origin + '/clew/?topic=orchard');
    await page.locator('#reply[data-journal=ready] textarea').waitFor();
    const onlyTab = async () => {
      await page.locator('[role=menu] [data-command=tab]').waitFor();
      assert.equal(await page.locator('[data-command=window]').count(), 0);
    };
    await openThreadMenu(page);
    await onlyTab();
    await page.keyboard.press('Escape');
    await page.locator('.message-card').first().evaluate(el => { el.tabIndex = -1; el.focus(); });
    await page.keyboard.press('Shift+F10');
    await onlyTab();
    await page.locator('[data-command=reader]').tap();
    await page.locator('dialog.room[open] .room-more').tap();
    await onlyTab();
  } finally { await page.close(); }
}

async function check(browser, origin, width) {
  const context = await browser.newContext({ colorScheme: 'dark', viewport: { width, height: 900 } });
  context.setDefaultTimeout(7000);
  const errors = [];
  context.on('page', p => p.on('pageerror', e => { errors.push(e.message); console.error(e.stack); }));
  const page = await context.newPage();
  const photo = async (p, name) => {
    if (CLEW_PICTURES) await p.screenshot({
      path: join(CLEW_PICTURES, browser.browserType().name() + '-' + name + '.png') });
  };
  const ready = p => p.locator('#reply[data-journal=ready]').waitFor({ state: 'attached' });
  const box = p => p.locator('#reply textarea');
  const state = p => box(p).evaluate(el => [el.value, el.selectionStart, el.selectionEnd, el.selectionDirection]);
  const menu = async selector => {
    await page.locator(selector).first().evaluate(el => { el.tabIndex = -1; el.focus(); });
    await page.keyboard.press('Shift+F10');
    if (selector !== '#messages .message-card') await page.getByRole('menuitem', { name: 'Open in', exact: true }).click();
    else await page.locator('[role=menu]').waitFor();
  };
  const popup = async () => {
    const [child] = await Promise.all([page.waitForEvent('popup'), page.locator('[data-command=window]').click()]);
    await child.setViewportSize({ width: 680, height: 840 });
    await child.locator('#bring-back').waitFor();
    await ready(child);
    return child;
  };
  try {
    await decorate(context, origin);
    await page.goto(origin + '/clew/?topic=orchard');
    await ready(page);
    await page.locator('#outline [aria-current=page]').waitFor({ state: 'attached' });
    const root = await page.locator('#messages').getAttribute('data-thread-id');
    const files = p => p.getByText('field.txt · Ready', { exact: true }).waitFor();
    await box(page).fill('The blue boat');
    await page.locator('#reply input[type=file]').setInputFiles({
      name: 'field.txt', mimeType: 'text/plain', buffer: Buffer.from('Synthetic attachment') });
    await files(page);
    const draft = 'The blue boat is at the pier. Can you see it from here?';
    await box(page).fill(draft);
    await box(page).evaluate(el => el.setSelectionRange(4, 13, 'backward'));
    const original = await state(page);
    await menu(threadActions);
    const child = await popup();
    await files(child);
    assert.deepEqual(await state(child), original);
    assert(await child.evaluate(value => !JSON.stringify(sessionStorage).includes(value) &&
      !location.href.includes(value) && !JSON.stringify(history.state).includes(value), draft));
    assert.equal(await child.evaluate(() => window.opener), null);
    assert.equal(await child.locator('#messages').getAttribute('data-thread-id'), root);
    await page.locator('#show-window').waitFor();
    assert.equal(await box(page).count(), 0);
    await child.evaluate(() => { scrollTo(0, 0); return document.fonts.ready; });
    await child.locator('#thread-cover').waitFor();
    await child.locator('#thread-asks > div').first().waitFor();
    await child.getByRole('button', { name: 'Remind me later', exact: true }).waitFor();
    const first = child.locator('#messages .message-card').first();
    for (const selector of ['.message-face', '.message-name', '.message-link']) {
      assert(await first.locator(selector).isVisible(), selector);
    }
    const time = await first.locator('.message-link').boundingBox();
    assert(time.x >= 0 && time.x + time.width < (await first.locator('.message-words').boundingBox()).x);
    const askTime = await child.locator('#thread-asks .clew-ask-time').boundingBox();
    assert(Math.abs(askTime.x - time.x) <= 1, JSON.stringify({ askTime, time }));
    const stamp = await child.locator('.cover-credit').boundingBox();
    const refresh = await child.locator('.cover-refresh').boundingBox();
    assert(stamp.x < refresh.x && Math.abs(stamp.y + stamp.height / 2 - refresh.y - refresh.height / 2) < 2);
    await photo(child, 'top');
    await child.evaluate(() => scrollTo(0, 350));
    await child.locator('#held .held-line').waitFor();
    const center = async selector => child.locator(selector).evaluate(node => {
      const rect = node.getBoundingClientRect();
      return rect.top + rect.height / 2;
    });
    assert(Math.abs(await center('#held .held-title') - await center('#bring-back')) <= 1.5);
    await photo(child, 'scrolled');
    await child.locator('#window-actions').click();
    await child.locator('[role=menu] [data-command=tab]').waitFor();
    await child.keyboard.press('Escape');
    await child.locator('[role=menu]').waitFor({ state: 'hidden' });
    await box(child).fill(draft + ' Yes.');
    await box(child).evaluate(el => el.setSelectionRange(8, 8));
    const edited = await state(child);
    assert(await child.locator('#reply [data-send] span').isVisible());
    await photo(child, 'writing');
    const away = page.locator('#threads a[data-away]');
    assert.equal(await away.getAttribute('data-thread-id'), root);
    assert.equal(await away.locator('small').textContent(), 'in its own window');
    await away.click();
    await menu('#threads a[data-away]');
    await page.locator('[data-command=window]').click();
    assert.equal(context.pages().length, 2);
    const other = page.locator('#threads a:not([data-away])').first();
    const elsewhere = await other.getAttribute('data-thread-id');
    await other.click();
    await page.locator('#messages[data-thread-id="' + elsewhere + '"]').waitFor();
    await ready(page);
    assert.equal(await box(page).inputValue(), '');
    await box(page).fill('A different thread.');
    await away.click();
    assert.equal(await page.locator('#messages').getAttribute('data-thread-id'), elsewhere);
    await photo(page, 'parent');
    await child.bringToFront();
    await child.locator('#messages .message-words').last().evaluate(el =>
      scrollBy(0, el.getBoundingClientRect().top - 60));
    await child.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const mark = await child.locator('#messages .message-words').last().boundingBox();
    assert((await child.locator('#bring-back').boundingBox()).y < 30);
    await child.locator('#bring-back').click();
    await page.locator('#messages[data-thread-id="' + root + '"]').waitFor();
    await ready(page);
    await files(page);
    assert.deepEqual(await state(page), edited);
    const restored = await page.locator('#messages .message-words').last().boundingBox();
    assert(Math.abs(mark.y - restored.y) < 1, [mark.y, restored.y]);
    await menu('#messages .message-card');
    const native = await popup();
    await files(native);
    const amended = draft + ' The red one too.';
    await box(native).fill(amended);
    await box(native).evaluate(el => el.setSelectionRange(2, 7, 'backward'));
    const final = await state(native);
    await native.close();
    await ready(page);
    await files(page);
    assert.deepEqual(await state(page), final);
    await page.evaluate(() => { window.realOpen = open; window.open = () => null; });
    await menu(threadActions);
    await page.locator('[data-command=window]').click();
    await page.getByText('Your browser blocked the window', { exact: false }).last().waitFor();
    const fallback = page.getByRole('link', { name: 'Open in a tab' });
    assert.equal(await fallback.getAttribute('target'), '_blank');
    assert.deepEqual(await state(page), final);
    await photo(page, 'blocked');
    await page.evaluate(() => { window.open = window.realOpen; });
    const [tab] = await Promise.all([context.waitForEvent('page'), fallback.click()]);
    await ready(tab);
    assert.equal(await tab.locator('#bring-back').isVisible(), false);
    assert.equal(await tab.locator('#messages').getAttribute('data-thread-id'), root);
    await tab.close();
    await menu('#messages .message-card');
    await page.locator('[data-command=reader]').click();
    const room = page.locator('dialog.room[open]');
    await room.locator('textarea').fill('A reply from Reader.');
    await room.locator('.room-more').click();
    const orphan = await popup();
    assert.equal(await box(orphan).inputValue(), 'A reply from Reader.');
    await page.close();
    await box(orphan).fill('The page closed first.');
    await orphan.locator('#bring-back').click();
    await orphan.locator('#bring-back').waitFor({ state: 'hidden' });
    await ready(orphan);
    assert.equal(await box(orphan).inputValue(), 'The page closed first.');
    await orphan.locator('#clew-search').waitFor({ state: 'attached' });
    assert.equal(await orphan.locator('#clew-search').getAttribute('hidden'), null);
    assert.deepEqual(errors, []);
    return { width, handoff: true, row: true, readingDelta: restored.y - mark.y, nativeClose: true, files: true,
      reader: true, orphan: true, blocked: true };
  } catch (error) {
    for (const p of context.pages()) console.error(p.url(), await p.evaluate(() => [
      document.querySelector('#clew')?.outerHTML.slice(0, 200),
      document.querySelector('#reply')?.innerText?.slice(0, 250),
      document.querySelector('#reader-status')?.innerText, document.body.innerText.slice(0, 180)
    ]).catch(() => 'gone'));
    throw error;
  } finally { await context.close(); }
}
const directory = await mkdtemp(join(scratch, 'thread-window-'));
const host = spawn('/usr/bin/python3', ['-IB', fixture, '--paired', '--checkout', checkout, '--scratch', directory],
  { stdio: ['pipe', 'pipe', 'inherit'] });
const exited = once(host, 'exit');
try {
  const lines = createInterface({ input: host.stdout })[Symbol.asyncIterator]();
  let fresh = false;
  for (const engine of [chromium, webkit]) {
    const browser = await engine.launch(engine === chromium ? { executablePath: AIM_CHROME } : {});
    try {
      for (const width of [1440]) {
        if (fresh) host.stdin.write('fresh\n');
        fresh = true;
        const { origin, instance, builds } = JSON.parse((await lines.next()).value);
        assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
        assert.match(instance, /^synthetic-/);
        // Run before check() stores its own attachment on this same server.
        await refusedReturn(browser, origin, false);
        await refusedReturn(browser, origin, true);
        await refusedReturn(browser, origin, false, true);
        const result = await check(browser, origin, width);
        await delayedChild(browser, origin);
        await siblingFile(browser, origin, false);
        await siblingFile(browser, origin, true);
        const updated = CLEW_PREVIOUS_APP && await upgrade(browser, origin, CLEW_PREVIOUS_APP);
        const storage = await lateOpen(browser, origin, process.argv.includes('--retry'));
        await lateOpen(browser, origin, false, true);
        await phone(browser, origin);
        await signIn(browser, origin, false);
        await signIn(browser, origin, true);
        console.log(JSON.stringify({ engine: engine.name(), version: browser.version(), builds, ...result, storage,
          slowPopup: true, siblingFile: true, priorFile: true, updated, phone: true, heldSend: true, changedAccount: true }));
      }
    } finally {
      await browser.close();
    }
  }
} finally {
  host.stdin.end('stop\n');
  assert.deepEqual(await exited, [0, null]);
  assert.deepEqual(await readdir(directory), []);
  await rmdir(directory);
}
