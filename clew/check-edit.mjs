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
        await checkOwnEdit(page, origin, width);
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
