// From the served checkout, pass OUT chromium|webkit [control].
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine, mode = 'src'] = process.argv.slice(2);
const before = mode === 'control';
const build = pencilBuild(['dossier-list-row.mjs', 'open-dossiers.mjs', 'rails.css']);
const script = fileURLToPath(new URL('./fixtures/snoozed_dossiers_1615.py', import.meta.url));
const { [engine]: launcher } = await import(process.env.AIM_PLAYWRIGHT_CORE);
await mkdir(out, { recursive: true });
const browser = await launcher.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
try {
  for (const look of ['black', 'paper']) await exercise(look);
} finally { await browser.close(); }

async function exercise(look) {
  // Keep 4:40 PM ahead of the real clock, including on a late-night run.
  const timezoneId = new Date().getUTCHours() < 14 ? 'UTC' : 'America/Los_Angeles';
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 }, timezoneId,
    reducedMotion: 'reduce', colorScheme: look === 'black' ? 'dark' : 'light' });
  const report = { engine, version: browser.version(), mode, look, timezoneId, errors: [], rows: {} };
  page.setDefaultTimeout(10000);
  page.on('pageerror', error => report.errors.push(error.message));
  const child = spawn('/usr/bin/python3', ['-IB', script]);
  const { control, exit, errors } = fixtureControl(child);
  try {
    const { times, weekday, fullDay, later } = await page.evaluate(() => {
      const now = new Date();
      const at = days => new Date(now.getFullYear(), now.getMonth(), now.getDate() + days, 16, 40);
      return {
        times: { covered: +at(1), bare: +at(0), closed: +at(9), mixed: +at(2) },
        weekday: at(1).toLocaleDateString('en-US', { weekday: 'short' }),
        fullDay: at(1).toLocaleDateString('en-US', { weekday: 'long' }),
        later: at(9).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }),
      };
    });
    const { roots, origin, rows } = await control({ times });
    report.before = rows;
    await page.addInitScript(value => localStorage.setItem('theseus-look', value), look);
    await page.goto(origin + '/?topic=t1');
    await page.locator('body[data-ready=true]').waitFor();
    assert.equal(await page.locator('html').getAttribute('data-look'), look);
    report.served = await verifyPencilBuild(page, build);
    const dock = page.locator('#things .things-sec[data-key=dossiers]');
    const toggle = dock.locator('.things-disclosure');
    if (await toggle.getAttribute('aria-expanded') === 'false') await toggle.click();
    const row = key => dock.locator('[data-open-dossier="' + roots[key] + '"]');
    const inspect = async key => {
      await row(key).waitFor();
      return row(key).evaluate(node => {
        const mark = node.querySelector('.open-dossier-folder');
        const detail = node.querySelector('.open-dossier-detail');
        const badge = node.closest('li').querySelector('.open-dossier-unread');
        return { detail: detail.innerText, label: node.getAttribute('aria-label'), state: mark.dataset.state,
          folder: getComputedStyle(mark).color, text: getComputedStyle(detail).color, glyphs: detail.childElementCount,
          badge: badge.textContent, signal: badge.dataset.signal, clipped: detail.scrollWidth > detail.clientWidth };
      });
    };
    for (const key of Object.keys(roots)) report.rows[key] = await inspect(key);
    await page.screenshot({ path: join(out, look + '-rail.png') });
    const { mixed, covered, bare, closed } = report.rows;
    assert.equal(mixed.detail, 'Question · Waiting on you');
    assert.equal(mixed.state, 'waiting');
    assert.doesNotMatch(mixed.label, /Snoozed/);
    if (before) {
      assert.equal(covered.detail, 'Question · Waiting');
      assert.equal(bare.detail, '');
      assert.equal(closed.detail, 'closed · Question · Waiting');
    } else {
      assert.equal(covered.detail, 'Question · Snoozed · ' + weekday + ' 4:40 PM');
      assert.ok(covered.label.includes('Snoozed until ' + fullDay + ' 4:40 PM'));
      assert.equal(bare.detail, 'Snoozed · 4:40 PM');
      assert.ok(bare.label.includes('Snoozed until 4:40 PM'));
      assert.equal(closed.detail, 'closed · Question · Snoozed · ' + later);
      assert.ok(closed.label.includes('Snoozed until ') && closed.label.endsWith(', closed'));
      for (const sample of [covered, bare, closed]) {
        assert.equal(sample.glyphs, 0);
        assert.equal(sample.folder, sample.text);
        assert.equal(sample.state, 'read');
        assert.notEqual(sample.signal, 'waiting');
        assert.equal(sample.badge, '');
        assert.equal(sample.clipped, false);
      }
    }
    await page.locator('.topic-header-wait').click();
    await page.locator('.for-you-window button[data-wake="' + roots.covered + '"]').click();
    await row('covered').locator('.open-dossier-detail').filter({ hasText: 'Waiting on you' }).waitFor();
    report.after = (await control({ method: 'rows' })).rows;
    const awake = report.after.find(item => item.root_id === roots.covered);
    assert.equal(awake.waits, true);
    assert.ok(!('snoozed_until_ms' in awake));
    report.woken = await inspect('covered');
    assert.equal(report.woken.state, 'waiting');
    assert.doesNotMatch(report.woken.label, /Snoozed/);
    await page.keyboard.press('Escape');
    await page.screenshot({ path: join(out, look + '-wake.png') });
    assert.deepEqual(report.errors, []);
  } catch (error) {
    await page.screenshot({ path: join(out, look + '-failure.png') });
    throw error;
  } finally {
    await page.close();
    child.stdin.end();
    const result = await exit;
    await writeFile(join(out, look + '.json'), JSON.stringify(report, null, 2));
    assert.equal(result.code, 0, errors());
  }
}
