// Run against each checkout's web build and isolated Core. Supply OUT [control|candidate] [filter].
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, mode = 'candidate', filter = ''] = process.argv.slice(2);
const engines = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = fileURLToPath(new URL('./fixtures/ask_snooze_1588.py', import.meta.url));
const build = pencilBuild(['for-you-snoozed.mjs', 'for-you-window.mjs']);
await mkdir(out, { recursive: true });

async function exercise(browser, key, width, look) {
  const phone = width === 390;
  const child = spawn('/usr/bin/python3', ['-IB', fixture]);
  const { control, exit, errors } = fixtureControl(child);
  const run = (method, args) => control({ method, ...args });
  const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 980 },
    hasTouch: phone, isMobile: phone, reducedMotion: 'reduce', colorScheme: look === 'paper' ? 'light' : 'dark' });
  page.setDefaultTimeout(15000);
  const panel = page.locator(phone ? '#for-you-sheet[open]' : '.for-you-window');
  const fold = panel.locator('.for-you-snoozed');
  const wake = id => fold.locator('button[data-wake="' + id + '"]');
  const shot = tag => page.screenshot({ path: join(out, key + '-' + tag + '.png') });
  const report = { mode, key, errors: [], commands: [], receipts: [] };
  page.on('pageerror', error => report.errors.push(error.message));
  const isWake = req => req.url().endsWith('/api/command') && req.postDataJSON().kind === 'ask.unsnooze';
  let release;
  const hold = new Promise(resolve => { release = resolve; });
  try {
    const { owner, ids } = await run('ready');
    // A second Wake is already in flight when an earlier timer arrives.
    const pending = ids.options, target = ids.plain;
    const until = await run('snooze', { card: 'plain', hours: 2 });
    const otherUntil = await run('snooze', { card: 'options', hours: 3 });
    const repeatUntil = await run('snooze', { card: 'go', hours: 4 });
    await run('snooze', { card: 'short', hours: 5 });
    await page.addInitScript(value => localStorage.setItem('theseus-look', value), look);
    await page.route('**/api/command', async route => {
      if (isWake(route.request())) {
        const command = route.request().postDataJSON();
        report.commands.push(command);
        if (command.target.message_id === pending) await hold;
      }
      await route.continue();
    });
    await page.goto(owner + '/?topic=t1');
    await page.locator('body[data-ready=true]').waitFor();
    report.build = await verifyPencilBuild(page, build);
    assert.equal(await page.locator('html').getAttribute('data-look'), look);
    const opener = page.locator(phone ? '#phone-for-you[aria-haspopup=dialog]' : '.topic-header-wait');
    if (phone) await opener.tap();
    else await opener.click();
    await wake(pending).waitFor();
    const waitReceipt = id => page.waitForResponse(r => isWake(r.request()) &&
      r.request().postDataJSON().target.message_id === id).then(r => r.json());
    const blocked = page.waitForRequest(req => isWake(req) && req.postDataJSON().target.message_id === pending);
    if (phone) await wake(pending).tap();
    else await wake(pending).click();
    await blocked;
    await page.evaluate(() => {
      for (const type of ['pointerdown', 'pointerup', 'click']) document.addEventListener(type, event => {
        window.events.push({ type, id: event.target.dataset.wake, trusted: event.isTrusted, same: event.target === window.pressed });
      }, true);
    });
    const gesture = async (id, card, hours, total, prefix, trace, cancel = false) => {
      await wake(id).scrollIntoViewIfNeeded();
      await page.evaluate(([id, other]) => {
        const button = key => document.querySelector('button[data-wake="' + key + '"]');
        window.pressed = button(id);
        window.pending = button(other);
        window.events = [];
      }, [id, pending]);
      const box = trace.box = await wake(id).boundingBox();
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down();
      await shot(prefix + 'pressed');
      await run('snooze', { card, hours });
      await fold.locator('h3').filter({ hasText: 'Coming up · ' + total }).waitFor();
      await shot(prefix + 'refresh');
      trace.during = await page.evaluate(() => ({
        pressed: window.pressed.isConnected, pending: Boolean(window.pending?.isConnected && window.pending.disabled),
        order: [...document.querySelectorAll('.snoozed-row button')].map(el => el.dataset.wake),
      }));
      trace.refreshed = await wake(id).boundingBox();
      if (cancel) await page.mouse.move(box.x - 35, box.y + box.height / 2);
      const receipt = mode === 'control' || cancel ? null : waitReceipt(id);
      await page.mouse.up();
      trace.events = await page.evaluate(() => window.events);
      if (receipt) report.receipts.push(await receipt);
      else await page.waitForTimeout(400);
      trace.after = (await run('view')).snoozed.items.map(item => item.message_id);
      if (cancel) {
        assert.ok(trace.during.pressed && trace.after.includes(id));
        assert.ok(!trace.events.some(e => e.type === 'click' && e.same));
      } else if (mode !== 'control') {
        assert.ok(trace.during.pressed && !trace.after.includes(id));
        assert.deepEqual(trace.events.map(e => [e.type, e.trusted, e.same]), [
          ['pointerdown', true, true], ['pointerup', true, true], ['click', true, true]]);
      }
    };
    await gesture(target, 'long', 1, 5, '', report);
    if (mode !== 'control') {
      assert.ok(report.during.pending && report.after.includes(pending));
      assert.equal(report.during.order[0], target);
      assert.equal(await wake(pending).isDisabled(), true);
    }
    const first = waitReceipt(pending);
    release();
    report.receipts.push(await first);
    const final = (await run('view')).snoozed.items.map(item => item.message_id);
    const settled = expected => page.waitForFunction(order => JSON.stringify([...document.querySelectorAll('.snoozed-row button')]
      .map(el => el.dataset.wake)) === JSON.stringify(order), expected);
    await settled(final);
    report.final = final;
    await shot('settled');
    if (mode !== 'control') {
      assert.deepEqual(final, [ids.long, ids.go, ids.short]);
      // Repeat on the same page without another pending command masking a move.
      report.repeat = {};
      await gesture(ids.go, 'plain', 2, 4, 'repeat-', report.repeat);
      assert.deepEqual(report.repeat.after, [ids.long, ids.plain, ids.short]);
      await settled(report.repeat.after);
      await shot('repeat-settled');
      // Releasing outside must leave the timer intact and clear the temporary hold.
      report.cancel = {};
      await gesture(ids.plain, 'go', 1, 4, 'cancel-', report.cancel, true);
      await settled(report.cancel.after);
      if (phone) assert.equal(await panel.evaluate(sheet => sheet.style.blockSize), '');
      await shot('cancel-settled');
      // Another reader session wakes this timer and sets a different one on
      // the same Ask. Neither refresh may retarget the original press.
      const currentTimer = async () => (await run('view')).snoozed.items.find(item => item.message_id === target)?.until_ms;
      const original = await currentTimer();
      await wake(target).scrollIntoViewIfNeeded();
      const box = await wake(target).boundingBox();
      await page.evaluate(() => { window.events = []; });
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down();
      assert.equal((await run('wake', { card: 'plain', until: original })).changed, true);
      await fold.locator('h3').filter({ hasText: 'Coming up · 3' }).waitFor();
      const replacement = await run('snooze', { card: 'plain', hours: 6 });
      await fold.locator('h3').filter({ hasText: 'Coming up · 4' }).waitFor();
      await shot('replacement');
      await page.mouse.up();
      const events = await page.evaluate(() => window.events);
      assert.deepEqual(events.map(e => [e.type, e.id, e.trusted]), [
        ['pointerdown', target, true], ['pointerup', target, true], ['click', target, true]]);
      await settled([ids.long, ids.go, ids.short, target]);
      assert.equal(await currentTimer(), replacement);
      assert.equal(report.commands.length, 3);
      report.replacement = { original, replacement, events };
      await shot('replacement-held');
      const fresh = waitReceipt(target);
      await wake(target).click();
      report.receipts.push(await fresh);
      await settled([ids.long, ids.go, ids.short]);
      assert.equal(await currentTimer(), undefined);
      await shot('replacement-woken');
      // The 51st timer pushes the pressed row out of Core's preview. Delay
      // forwarding the browser click to model a later touch compatibility click.
      const last = (await run('fill_preview')).items.at(-1);
      assert.equal(last.message_id, ids.short);
      await fold.locator('h3').filter({ hasText: 'Coming up · 50' }).waitFor();
      const edge = wake(ids.short);
      await edge.scrollIntoViewIfNeeded();
      const bounds = await edge.boundingBox();
      await edge.evaluate(button => {
        window.events = [];
        window.pressed = button;
        button.addEventListener('click', event => {
          event.stopImmediatePropagation();
          setTimeout(() => button.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 })), 350);
        }, { capture: true, once: true });
      });
      await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
      await page.mouse.down();
      await run('snooze', { card: 'plain', hours: 2 });
      await fold.locator('h3').filter({ hasText: 'Coming up · 51' }).waitFor();
      const trimmed = (await run('view')).snoozed;
      assert.equal(trimmed.items.length, 50);
      assert.ok(!trimmed.items.some(item => item.message_id === ids.short));
      await shot('trimmed');
      const delayed = waitReceipt(ids.short);
      await page.mouse.up();
      report.receipts.push(await delayed);
      report.trimmed = { count: trimmed.count, visible: trimmed.items.length, events: await page.evaluate(() => window.events) };
      assert.deepEqual(report.trimmed.events.map(e => [e.type, e.trusted, e.same]), [
        ['pointerdown', true, true], ['pointerup', true, true], ['click', true, true], ['click', false, true]]);
      await settled(trimmed.items.map(item => item.message_id));
      await shot('trimmed-settled');
      assert.deepEqual(report.commands.map(c => [c.target.message_id, c.args]),
        [[pending, { if_until_ms: otherUntil }], [target, { if_until_ms: until }],
          [ids.go, { if_until_ms: repeatUntil }], [target, { if_until_ms: replacement }],
          [ids.short, { if_until_ms: last.until_ms }]]);
      for (const cmd of report.commands) {
        const receipt = report.receipts.find(r => r.operation_id === cmd.operation_id);
        assert.equal(receipt.status, 'committed');
        assert.equal(receipt.recorded, true);
        assert.equal(receipt.result.changed, true);
        assert.equal(receipt.result.message_id, cmd.target.message_id);
      }
    }
    assert.deepEqual(report.errors, []);
    console.log(key, JSON.stringify({ events: report.events, during: report.during, final, sent: report.commands.length }));
  } catch (error) {
    await shot('failed');
    throw error;
  } finally {
    release();
    await writeFile(join(out, key + '.json'), JSON.stringify(report, null, 2));
    await page.close();
    child.stdin.end();
    assert.deepEqual(await exit, { code: 0, signal: null }, errors());
  }
}

for (const engine of ['chromium', 'webkit']) {
  const browser = await engines[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  try {
    for (const width of [1440, 390]) for (const look of ['paper', 'black']) {
      const key = [engine, width, look].join('-');
      if (new RegExp(filter).test(key)) await exercise(browser, key, width, look);
    }
  } finally { await browser.close(); }
}
