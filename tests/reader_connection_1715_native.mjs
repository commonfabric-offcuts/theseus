// Run this driver in each checkout. Each fixture serves its own compiled assets.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine, side] = process.argv.slice(2);
const before = side === 'control';
const { [engine]: launcher } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const build = pencilBuild(['api.mjs', 'lines.mjs', 'reader-dense.css', 'aim.css', 'connection-panel.mjs']);
const report = { engine, side, cases: [], errors: [] };
await mkdir(out, { recursive: true });
const child = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(child);
let browser, page;
try {
  const { origin, actor } = await control({ method: 'ready' });
  browser = await launcher.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  report.version = browser.version();
  for (const width of [390, 320, 1280]) {
    const first = await control({ method: 'agent_message', sender: actor, topic_id: 't1', whole_topic: true,
      operation_id: 'reader-connections-' + width, body: 'Can we meet on Thursday to go over the notes?' });
    assert.equal(first.status, 'committed');
    const phone = width < 760;
    const record = { width, commands: [] };
    report.cases.push(record);
    page = await browser.newPage({ viewport: { width, height: phone ? 844 : 900 }, isMobile: phone, hasTouch: phone });
    await page.addInitScript(dark => localStorage.setItem('theseus-look', dark ? 'black' : 'paper'), width === 320);
    page.setDefaultTimeout(8000);
    const active = new Set();
    page.on('request', req => { if (['/api/view', '/api/command'].includes(new URL(req.url()).pathname)) active.add(req); });
    page.on('requestfinished', req => active.delete(req));
    page.on('requestfailed', req => active.delete(req));
    page.on('response', res => {
      if (!res.ok() && new URL(res.url()).pathname === '/api/view')
        (record.refusals ??= []).push([res.request().postDataJSON().name, res.status()]);
    });
    let navigating = false;
    page.on('pageerror', error => {
      // WebKit reports cancelled fetches while leaving the old document.
      if (engine === 'webkit' && navigating && /\/api\/(?:command|view) due to access control checks\.$/.test(error.message))
        (record.navigationCancellations ??= []).push(error.message);
      else report.errors.push({ width, message: error.message, url: page.url() });
    });
    const press = locator => phone ? locator.tap() : locator.click();
    const shot = name => page.screenshot({ path: join(out, width + '-' + name + '.png') });
    const release = Promise.withResolvers();
    const neighbors = Promise.withResolvers();
    const dot = page.locator('#reader:modal .connection-dot');
    const panel = page.locator('.connection-panel');
    if (width === 390) await page.route(url => url.pathname === '/api/view', async route => {
      const { name, args } = route.request().postDataJSON();
      if (name !== 'topic_messages' || args.limit !== 1 || args.audience !== 'reader') return route.continue();
      (record.neighbors ??= []).push(args.direction);
      await neighbors.promise;
      await route.fulfill({ status: 500, json: { error: { code: 'REQUEST_UNCONFIRMED' } } });
    });
    await page.route(url => url.pathname === '/api/command', async route => {
      const { kind } = route.request().postDataJSON();
      record.commands.push(kind);
      if (kind === 'draft.save') await release.promise;
      if (kind === 'message.send' && record.commands.filter(k => k === kind).length === 1) return route.abort('connectionreset');
      await route.continue().catch(() => {});
    });
    await page.goto(origin + '/?topic=t1&message=' + first.result.message_id);
    await page.locator('body[data-ready=true]').waitFor();
    report.assets = await verifyPencilBuild(page, build);
    const field = page.locator('#reader[open] #writing-body');
    const draft = 'Thursday works. I’ll bring the notes.';
    await press(field);
    await field.fill(draft);
    const saving = page.locator('#save-state[data-save=saving]');
    await saving.waitFor();
    // Allow the existing quiet save dot to expand to a full sentence.
    await page.waitForTimeout(1800);
    record.save = await saving.evaluate(el => {
      const rect = node => node.getBoundingClientRect().toJSON();
      const text = document.createRange();
      text.selectNodeContents(el);
      const box = rect(el);
      const chip = rect(document.getElementById('who-chip'));
      const send = rect(document.getElementById('send-reply'));
      const lines = [...text.getClientRects()].map(r => r.toJSON());
      const fits = lines.every(r => r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight &&
        [chip, send].every(b => !b.width || r.right <= b.left || r.left >= b.right || r.bottom <= b.top || r.top >= b.bottom));
      return { label: el.textContent, box, chip, send, lines, fits, clipped: el.scrollWidth > el.clientWidth + 1 };
    });
    await shot('draft');
    if (phone && !before) {
      assert.match(record.save.label, /Saved on this device/);
      assert.ok(record.save.chip.width && record.save.send.width);
      assert.ok(record.save.fits && !record.save.clipped, JSON.stringify(record.save));
    }
    if (width === 390) {
      await page.waitForTimeout(1500);
      assert.ok(record.neighbors?.length);
      record.slow = await dot.getAttribute('data-state');
      await shot('slow');
      if (!before) assert.equal(record.slow, 'warn');
      neighbors.resolve();
      await page.waitForFunction(() => {
        const notice = document.getElementById('reader-notice');
        return !notice.hidden || document.querySelector('.connection-dot').title.includes('refresh failed');
      });
      record.unconfirmed = await page.locator('#reader-notice').isVisible();
      await shot('unconfirmed');
      if (!before) {
        assert.equal(record.unconfirmed, false);
        await press(dot);
        assert.match(await panel.innerText(), / · Not confirmed/);
        await press(panel.locator('.connection-close'));
      }
    }
    const inject = mode => page.evaluate(async mode => {
      const entry = document.querySelector('script[type=module][src$="/app.mjs"]').src;
      const load = file => import(new URL(file, entry).href);
      const { Api, Deadline, answered } = await load('api.mjs');
      const { showLine } = await load('lines.mjs');
      const line = document.querySelector('#reader-notice');
      if (mode === 'recover') { answered(); return; }
      if (mode === 'timeout') {
        showLine(line, new Deadline(0, 'Reader request timed out. Your writing is kept.').failure());
      } else {
        const abort = new AbortController();
        const client = new Api('fixture', () => {
          if (mode === 'cancel') { abort.abort(); throw abort.signal.reason; }
          return new Response(JSON.stringify({ error: { code: 'SERVER_BUSY' } }), { status: 503 });
        }, async () => {});
        try { await client.view('topic_messages', {}, { signal: abort.signal }); }
        catch (error) { showLine(line, error); }
      }
      // Sample before a concurrent successful refresh can clear the warning.
      if (mode === 'sheet') return document.querySelector('.connection-panel').innerText;
      return { hidden: line.hidden, text: line.innerText, tone: document.querySelector('.connection-dot').dataset.state };
    }, mode);
    record.failure = await inject('busy');
    await shot('busy');
    await press(dot);
    await panel.waitFor();
    // Exercise a second failure while the sheet is already open.
    record.sheet = await inject('sheet');
    await shot('sheet');
    if (!before) {
      assert.ok(record.failure.hidden);
      assert.equal(record.failure.tone, 'warn');
      assert.match(record.sheet, /Last problem · .+ · Theseus was busy/);
      assert.match(record.sheet, /Since /);
      assert.match(record.sheet, /Try now/);
      assert.ok((await inject('timeout')).hidden);
      assert.ok((await inject('cancel')).hidden);
      await inject('recover');
      assert.equal(await dot.getAttribute('data-state'), 'good');
      assert.match(await panel.locator('.connection-problem').innerText(), / · Took too long$/);
      await shot('recovered');
    }
    await press(panel.locator('.connection-close'));
    assert.equal(await field.inputValue(), draft);
    release.resolve();
    await page.locator('#save-state[data-save=saved]').waitFor({ state: 'attached' });
    await press(page.locator('#send-reply'));
    // The send closes Reader. A lost attempt restores the writing and
    // retry instruction to the visible reply on that same message.
    const retry = page.locator('.composer:visible').filter({ has: page.locator('[data-retry-send=yes]:visible') });
    await retry.waitFor();
    record.retry = await retry.locator('[data-retry-send=yes]').innerText();
    assert.match(record.retry, /Didn't send|Not sent/);
    assert.equal(await retry.locator('textarea[id$="writing-body"]').inputValue(), draft);
    record.retryLayout = await retry.evaluate(editor => {
      const line = editor.querySelector('[data-retry-send=yes]');
      const chip = editor.querySelector('.who-chip').getBoundingClientRect();
      const send = editor.querySelector('.compose-send').getBoundingClientRect();
      const rect = line.getBoundingClientRect();
      return { below: rect.top >= Math.max(chip.bottom, send.bottom),
        rows: Math.round(rect.height / parseFloat(getComputedStyle(line).lineHeight)),
        fits: line.scrollWidth <= line.clientWidth + 1 && rect.right <= innerWidth,
        aligned: Math.abs(chip.y + chip.height / 2 - send.y - send.height / 2) < 2 };
    });
    await shot('send');
    if (!before && phone) assert.deepEqual(record.retryLayout, { below: true, rows: 1, fits: true, aligned: true });
    const receipt = page.waitForResponse(r => new URL(r.url()).pathname === '/api/command' && r.request().postDataJSON().kind === 'message.send');
    await press(retry.locator('.compose-send'));
    assert.equal((await (await receipt).json()).status, 'committed');
    await retry.waitFor({ state: 'hidden' });
    if (!before && width === 390) {
      // Wait until the successful send's follow-up reads finish, so
      // an interrupted refresh cannot consume the fixture's next slot.
      for (let turn = 0; turn < 40; turn++) {
        await page.waitForTimeout(150);
        if (!active.size && turn >= 3) break;
      }
      assert.equal(active.size, 0);
      await page.unrouteAll({ behavior: 'wait' });
      navigating = true;
      await page.reload();
      navigating = false;
      await page.locator('body[data-ready=true]').waitFor();
      const currentDot = page.locator('.connection-dot');
      if (!await currentDot.isVisible()) await press(page.locator('#rail-open'));
      await press(currentDot);
      assert.equal(await panel.locator('.connection-problem').isVisible(), false, 'reload clears history');
    }
    await page.close();
    console.log(side, engine, width, record.save.fits, record.failure, record.retry);
  }
  assert.deepEqual(report.errors, []);
} catch (error) {
  report.error = String(error.stack ?? error);
  await page?.screenshot({ path: join(out, 'error.png') }).catch(() => {});
  throw error;
} finally {
  await browser?.close();
  child.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null }, errors());
  await writeFile(join(out, 'result.json'), JSON.stringify(report, null, 2));
}
