// Run from either checkout with the same fixture, checking the bytes served by that checkout.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine, mode = 'candidate', filter = ''] = process.argv.slice(2);
const engines = await import(process.env.AIM_PLAYWRIGHT_CORE);
const build = pencilBuild(['for-you-window.mjs', 'stack-look.css']);
const fixturePath = fileURLToPath(new URL('./fixtures/for_you_done_1508.py', import.meta.url));
const button = (host, name) => host.getByRole('button', { name, exact: true });
await mkdir(out, { recursive: true });

async function exercise(browser, width, look, key) {
  const phone = width === 390, control = mode === 'control';
  const child = spawn('/usr/bin/python3', ['-IB', fixturePath]);
  const fixture = fixtureControl(child);
  const act = (method, args = {}) => fixture.control({ method, ...args });
  const errors = [], commands = [], pages = [];
  const shot = label => pages[0].screenshot({ path: join(out, key + '-' + label + '.png') });
  const route = width === 1280 && look === 'paper' ? 'workspace=w1' : 'topic=t1';
  const report = { engine, width, look, mode, route, commands, errors };
  try {
    const { origin, ids } = await act('ready');
    async function open(w) {
      const touch = w === 390;
      const page = await browser.newPage({ viewport: { width: w, height: touch ? 844 : 900 },
        hasTouch: touch, isMobile: touch, colorScheme: look === 'paper' ? 'light' : 'dark',
        reducedMotion: look === 'paper' ? 'reduce' : 'no-preference' });
      pages.push(page);
      page.setDefaultTimeout(8500);
      page.on('pageerror', e => errors.push(e.message));
      page.on('request', request => {
        if (!request.url().endsWith('/api/command')) return;
        const act = request.postDataJSON();
        if (act?.kind === 'message.thumb') commands.push([act.target.message_id, act.args.thumbed,
          act.expected.thumb_revision, act.expected.message_revision ?? null]);
      });
      await page.addInitScript(value => localStorage.setItem('theseus-look', value), look);
      await page.goto(origin + '/?' + (pages.length === 1 ? route : 'topic=t1'));
      await page.locator('body[data-ready=true]').waitFor();
      assert.equal(await page.locator('html').getAttribute('data-look'), look);
      const panel = page.locator(touch ? '#for-you-sheet[open]' : '.for-you-window');
      if (touch) await page.locator('#phone-for-you[aria-haspopup=dialog]').tap();
      else {
        const header = panel.locator('.floating-window-title');
        await header.click();
        const drag = async (target, y) => {
          const box = await target.boundingBox();
          await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
          await page.mouse.down();
          await page.mouse.move(box.x + box.width / 2, y, { steps: 8 });
          await page.mouse.up();
        };
        await drag(header, 130);
        await drag(panel.locator('.floating-window-grip'), 805);
      }
      const row = name => panel.locator('.for-you-list-row[data-dossier="' + ids[name] + '"]');
      await row('long').waitFor();
      return { page, row, panel };
    }
    const { page, row, panel } = await open(width);
    report.served = await verifyPencilBuild(page, build);
    const long = row('long'), done = button(long, '✓ Done'), undo = button(long, 'Undo');
    const press = target => phone ? target.tap() : target.click();
    const state = async (waiting, revision) => {
      const observed = await act('state');
      assert.deepEqual(observed, { waiting, listed: waiting, revision });
      (report.states ??= []).push(observed);
    };
    await state(true, 0);
    await act('elsewhere');
    await state(true, 0);
    await button(long, 'Reply…').waitFor();
    await button(long, 'Ask if still needed').waitFor();
    for (const [kind, action] of [['plain', 'Still needed?'], ['options', 'Elm'], ['go', 'Reply…']]) {
      await button(row(kind), action).waitFor();
      await row(kind).scrollIntoViewIfNeeded();
      assert.equal(await row(kind).locator('.for-you-done').count(), 0);
    }
    assert.equal(await row('go').locator('.cover-answer').count(), 2);
    await row('plain').scrollIntoViewIfNeeded();
    await shot('existing-actions');
    await long.scrollIntoViewIfNeeded();
    await page.evaluate(() => window.scrollTo(0, 0));
    if (control) {
      assert.equal(await done.count(), 0);
      await shot('baseline');
      assert.deepEqual(errors, []);
      return;
    }
    await done.waitFor();
    await button(row('short'), '✓ Done').waitFor();
    assert.equal(await panel.locator('.for-you-done').count(), 2);
    report.geometry = await done.evaluate(button => {
      const reply = button.previousElementSibling;
      const card = button.closest('.for-you-list-row');
      const { width, height, x, y } = button.getBoundingClientRect();
      return { width, height, x, y, reply: reply.textContent, replyHeight: reply.getBoundingClientRect().height,
        sameStyle: reply.classList.contains('ask-choice-chip') && button.classList.contains('ask-choice-chip'),
        overflow: card.scrollWidth - card.clientWidth };
    });
    assert.equal(report.geometry.reply, 'Reply…');
    assert.ok(report.geometry.sameStyle && report.geometry.overflow <= 1);
    if (phone) assert.ok(report.geometry.width >= 44 && report.geometry.height >= 44 && report.geometry.replyHeight >= 44);
    const second = await open(phone ? 1280 : 390);
    const other = second.row('long');
    await button(other, '✓ Done').waitFor();
    await page.bringToFront();
    await shot('ready');
    for (const n of [0, 2]) {
      await press(done);
      await undo.waitFor();
      assert.equal(await long.locator('.for-you-result').textContent(), "Done · 👍 on Cynthia's message · Undo");
      if (phone) assert.ok((await undo.boundingBox()).height >= 44 && (await undo.boundingBox()).width >= 44);
      await state(false, n + 1);
      await other.waitFor({ state: 'hidden' });
      if (!n) await shot('settled');
      await press(undo);
      await done.waitFor();
      assert.ok(await done.evaluate(button => {
        const card = button.closest('.for-you-list-row');
        const body = card.parentElement.parentElement.getBoundingClientRect();
        const box = button.getBoundingClientRect();
        return box.top >= body.top && box.bottom <= body.bottom;
      }), 'Undo restores the action in view without scrolling');
      // A different device keeps its own reading position when a wait returns.
      await other.scrollIntoViewIfNeeded();
      await button(other, '✓ Done').waitFor();
      await state(true, n + 2);
      if (!n) await shot('restored');
    }
    await press(done);
    await undo.waitFor();
    await act('reply');
    await press(undo);
    await long.waitFor({ state: 'detached' });
    await state(false, 6);
    await other.waitFor({ state: 'hidden' });
    assert.deepEqual(commands, Array.from({ length: 6 }, (_, i) => [ids.long, i % 2 === 0, i, i % 2 === 0 ? 1 : null]));
    await act('thumb', { card: 'short', on: true, revision: 0 });
    await row('short').waitFor({ state: 'hidden' });
    await act('thumb', { card: 'short', on: false, revision: 1 });
    await row('short').scrollIntoViewIfNeeded();
    await button(row('short'), '✓ Done').waitFor();
    await shot('exclusions');
    if (look === 'black') {
      assert.equal(await act('finish-agents'), 1);
      await row('go').waitFor({ state: 'hidden' });
      const short = row('short');
      await press(button(short, '✓ Done'));
      await button(short, 'Undo').waitFor();
      // The normal empty-panel countdown is shorter than the Undo window.
      const started = Date.now();
      await button(short, 'Undo').waitFor({ state: 'hidden', timeout: 11000 });
      report.undoMs = Date.now() - started;
      assert.ok(report.undoMs >= 5000);
      await short.waitFor({ state: 'detached' });
      if (phone) await panel.waitFor({ state: 'hidden' });
      else await panel.locator('.floating-window-title[aria-expanded=false]').waitFor();
      assert.deepEqual(await act('state', { card: 'short' }), { waiting: false, listed: false, revision: 3 });
    }
    assert.deepEqual(errors, []);
  } catch (error) {
    report.error = error.stack;
    if (pages.length) {
      await shot('failure').catch(() => {});
      console.error(await pages[0].locator('.for-you-list').innerText({ timeout: 500 }).catch(() => ''), errors);
    }
    throw error;
  } finally {
    await writeFile(join(out, key + '.json'), JSON.stringify(report, null, 2));
    for (const page of pages) await page.close();
    child.stdin.end();
    assert.equal((await fixture.exit).code, 0, fixture.errors());
  }
}

const browser = await engines[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
try {
  for (const width of [1280, 390]) for (const look of ['black', 'paper']) {
    const key = [engine, width, look].join('-');
    if (!key.includes(filter)) continue;
    await exercise(browser, width, look, key);
    console.log(key, mode, 'passed');
  }
} finally {
  await browser.close();
}
