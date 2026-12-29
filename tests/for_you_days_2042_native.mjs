// Invoke the same driver and seed from the base and candidate checkout roots.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [engine, out, side] = process.argv.slice(2);
assert(['chromium', 'webkit', 'fixture'].includes(engine) && ['base', 'head'].includes(side));
await mkdir(out, { recursive: true });
const fixture = fileURLToPath(new URL('./fixtures/for_you_days_2042.py', import.meta.url));
const build = pencilBuild(['for-you-window.mjs', 'for-you-sheet.mjs', 'dossier-calendar.mjs', 'open-dossiers.mjs', 'rails.css']);
const report = { engine, side, cases: [] };
let browser;

async function exercise(width, look) {
  const phone = width === 390, key = width + '-' + look;
  const record = { width, look, states: [], reads: [], errors: [], keyboard: [] };
  report.cases.push(record);
  const child = spawn('/usr/bin/python3', ['-IB', fixture]);
  const { control, exit, errors } = fixtureControl(child);
  let page, phase = 'open';
  const shot = label => page.screenshot({ path: join(out, key + '-' + label + '.png') });
  try {
    const { origin, ids, midnight, waits } = await control({ method: 'ready' });
    assert.equal(new URL(origin).hostname, '127.0.0.1');
    assert.deepEqual(waits, [1, 0, -1, -3600000].map((ms, i) => [ids[i], midnight + ms]));
    record.seed = waits;
    if (browser) {
      page = await browser.newPage({ viewport: { width, height: phone ? 844 : 900 }, hasTouch: phone, isMobile: phone,
        colorScheme: look === 'paper' ? 'light' : 'dark', timezoneId: 'UTC', reducedMotion: 'reduce' });
      page.setDefaultTimeout(12000);
      page.on('pageerror', e => record.errors.push(e.message));
      page.on('request', req => {
        if (req.url().endsWith('/api/view')) {
          const { name, args } = req.postDataJSON();
          record.reads.push({ phase, name, cursor: Boolean(args?.cursor), window: Boolean(args?.window) });
        }
      });
      await page.addInitScript(value => localStorage.setItem('theseus-look', value), look);
      await page.goto(origin + '/?topic=t1');
      await page.locator('body[data-ready=true]').waitFor();
      assert.equal(await page.locator('html').getAttribute('data-look'), look);
      record.served = await verifyPencilBuild(page, build);
    }
    const panel = page?.locator(phone ? '#for-you-sheet[open]' : '.for-you-window');
    const list = panel?.locator('.for-you-list');
    const row = i => list.locator('.for-you-list-row[data-dossier="' + ids[i] + '"]');
    async function observe(removed) {
      await row(1).waitFor({ state: removed ? 'hidden' : 'visible' });
      const state = await list.evaluate(el => [...el.children].filter(x => !x.hidden).map(x => {
        if (x.dataset.dossier) return x.dataset.dossier;
        const h = x.querySelector('h3'), badge = h?.querySelector('.dossier-calendar-count');
        return [h?.firstChild.textContent, Number(badge?.textContent), x.querySelectorAll('button,a,[tabindex]').length];
      }));
      const expected = removed ? [ids[0], ids[2], ids[3]] : [...ids];
      if (side === 'head') {
        expected.splice(removed ? 1 : 2, 0, ['Yesterday', 2, 0]);
        expected.unshift(['Today', removed ? 1 : 2, 0]);
      }
      record.states.push({ phase, state });
      assert.deepEqual(state, expected);
      assert.ok(await list.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    }
    if (page) {
      if (phone) await page.locator('#phone-for-you[aria-haspopup=dialog]').tap();
      else {
        const title = panel.locator('.floating-window-title');
        await title.click();
        for (const [target, y] of [[title, 110], [panel.locator('.floating-window-grip'), 840]]) {
          const box = await target.boundingBox();
          await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
          await page.mouse.down();
          await page.mouse.move(box.x + box.width / 2, y, { steps: 8 });
          await page.mouse.up();
        }
      }
      await row(3).waitFor();
      await observe(false);
      await shot('open');
    }
    for (let pass = 0; pass < 2; pass++) {
      if (page) {
        phase = 'keyboard-' + pass;
        const start = row(1).locator('.for-you-dossier');
        await start.focus();
        const sequence = [];
        for (let n = 0; n < 12; n++) {
          // macOS WebKit includes buttons in keyboard traversal with Option-Tab.
          await page.keyboard.press(engine === 'webkit' ? 'Alt+Tab' : 'Tab');
          const id = await page.evaluate(() => document.activeElement?.closest('.for-you-list-row')?.dataset.dossier);
          sequence.push(id);
          if (id !== ids[1]) break;
        }
        record.keyboard.push(sequence);
        assert.equal(sequence.at(-1), ids[2], 'Tab crosses the heading to the next row');
        await shot('boundary-' + pass);
        await row(0).locator('.for-you-dossier').focus();
      }
      for (const on of [true, false]) {
        phase = (on ? 'remove-' : 'restore-') + pass;
        const result = await control({ method: 'thumb', on, revision: 2 * pass + (on ? 0 : 1) });
        assert.deepEqual(result.waits, on ? waits.filter(([id]) => id !== ids[1]) : waits);
        if (page) {
          await observe(on);
          assert.ok(await row(0).evaluate(el => el.contains(document.activeElement)), 'live update kept row focus');
          if (pass === 1) await shot(phase);
        }
      }
    }
    assert.deepEqual(record.errors, []);
    assert.equal(record.reads.filter(r => r.name === 'for_you' && r.cursor).length, 0);
  } catch (error) {
    record.failure = error.stack;
    if (page) await shot('failure').catch(() => {});
    throw error;
  } finally {
    try { await page?.close(); }
    finally {
      child.stdin.end();
      record.exit = await exit;
      record.stderr = errors();
      assert.deepEqual(record.exit, { code: 0, signal: null }, record.stderr);
    }
  }
}

try {
  if (engine === 'fixture') await exercise(1280, 'paper');
  else {
    const launcher = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE)[engine];
    browser = await launcher.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
    report.version = browser.version();
    for (const width of [1280, 390]) for (const look of ['paper', 'black']) {
      try { await exercise(width, look); }
      catch (error) { console.error(width, look, error); process.exitCode = 1; }
    }
  }
} finally {
  await browser?.close();
  report.closed = !browser?.isConnected();
  await writeFile(join(out, 'report.json'), JSON.stringify(report, null, 2));
}
