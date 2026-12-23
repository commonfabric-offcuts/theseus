// From the served checkout, pass OUT chromium|webkit [src|control] [touch].
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine, mode = 'src', form] = process.argv.slice(2);
const touch = form === 'touch';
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
  const viewport = touch ? { width: 390, height: 844 } : { width: 1440, height: 960 };
  const page = await browser.newPage({ viewport, hasTouch: touch, isMobile: touch, timezoneId,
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
    // Center a different Ask so opening the feed does not mark our samples read.
    const landing = rows.find(item => item.waits && item.root_id !== roots.mixed);
    await page.goto(origin + '/?topic=t1&message=' + landing.root_id + '&land=dossier');
    await page.locator('body[data-ready=true]').waitFor();
    assert.equal(await page.locator('html').getAttribute('data-look'), look);
    report.served = await verifyPencilBuild(page, build);
    const dock = page.locator(touch ? '#open-dossiers-popup' : '#things .things-sec[data-key=dossiers]');
    if (touch) {
      await page.locator('.pinned-dock-button:visible, #open-dossiers-count:visible').first().tap();
      await dock.waitFor();
    } else {
      const toggle = dock.locator('.things-disclosure');
      if (await toggle.getAttribute('aria-expanded') === 'false') await toggle.click();
    }
    const row = key => dock.locator('[data-open-dossier="' + roots[key] + '"]');
    const inspect = async key => {
      await row(key).waitFor();
      return row(key).evaluate(node => {
        const mark = node.querySelector('.open-dossier-folder');
        const detail = node.querySelector('.open-dossier-detail');
        const badge = node.closest('li').querySelector('.open-dossier-unread');
        const caption = node.querySelector('.open-dossier-caption');
        const title = node.querySelector('.open-dossier-title');
        const pip = getComputedStyle(caption, '::before');
        return { detail: detail.innerText, label: node.getAttribute('aria-label'), state: mark.dataset.state,
          visibleFolder: mark.getBoundingClientRect().width > 0, titleWeight: getComputedStyle(title).fontWeight,
          pip: pip.content !== 'none' && parseFloat(pip.width) > 0, visibleDot: badge.getBoundingClientRect().width > 0,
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
    report.reading = (await control({ method: 'rows' })).rows;
    for (const key of ['covered', 'bare', 'closed']) {
      const sample = report.rows[key];
      const unread = report.reading.find(item => item.root_id === roots[key]).unread;
      assert.equal(unread, 1);
      assert.equal(sample.state, 'new');
      assert.equal(sample.signal, 'new');
      assert.match(sample.label, /1 new/);
      if (touch) {
        assert.equal(sample.visibleFolder, true);
        assert.equal(sample.visibleDot, true);
      } else {
        assert.equal(sample.pip, true);
        assert.equal(sample.titleWeight, '600');
      }
    }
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
        assert.equal(sample.badge, '');
        assert.equal(sample.clipped, false);
      }
    }
    if (touch) {
      assert.deepEqual(report.errors, []);
      return;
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
