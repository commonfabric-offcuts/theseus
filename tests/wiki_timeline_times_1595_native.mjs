// Run from the checkout under test with OUT chromium|webkit [--before].
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine] = process.argv.slice(2);
const before = process.argv.includes('--before');
const { [engine]: launcher } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const build = pencilBuild(['wiki-timeline-view.mjs', 'wiki-page-frame.css']);
await mkdir(out, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--wiki-timeline-fixture']);
const { control, exit, errors } = fixtureControl(fixture);
const report = { engine, before, cases: [], errors: [] };
let browser;
try {
  const { origin } = await control({ method: 'ready' });
  const day = Date.parse('2027-06-11T00:00Z');
  const { wiki, page: id } = await control({ method: 'wiki_timeline_setup', day });
  for (const [key, words, minutes] of [
    ['afternoon', 'Depart the pier', 930], ['morning', 'Board the ferry', 490],
    ['midday', 'Inspect the quay', 690], ['evening', 'Evening survey', -1],
    ['later', 'Open the gates', 2 * 1440 + 480],
  ]) {
    await control({ method: 'wiki_timeline_add', page: id, key, words, day: day + minutes * 60000 });
  }
  browser = await launcher.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  report.version = browser.version();
  for (const width of [1440, 390]) for (const look of ['black', 'paper']) {
    const phone = width === 390;
    const timezoneId = phone ? 'Asia/Tokyo' : 'America/Los_Angeles';
    const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 960 }, hasTouch: phone,
      locale: 'en-US', timezoneId, colorScheme: look === 'black' ? 'dark' : 'light' });
    const sample = { width, look, timezoneId };
    report.cases.push(sample);
    page.setDefaultTimeout(12000);
    page.on('pageerror', error => report.errors.push(error.message));
    try {
      // Local 14:00 in both zones. The 08:10 event remains Next all day.
      await page.clock.setFixedTime(new Date(day + (phone ? 5 : 21) * 3600000));
      await page.addInitScript(value => localStorage.setItem('theseus-look', value), look);
      await page.goto(origin + '/?topic=t1&wiki=' + wiki + '&page=' + id);
      const timeline = page.locator('.wiki-page-frame .wiki-timeline:visible');
      await timeline.getByRole('button', { name: 'Board the ferry', exact: true }).waitFor();
      assert.equal(await page.locator('html').getAttribute('data-look'), look);
      sample.served = await verifyPencilBuild(page, build);
      await page.evaluate(() => document.fonts.ready);
      sample.rows = await timeline.locator('li').evaluateAll(rows => rows.slice(0, 8).map(row => {
        const time = row.querySelector('time');
        const column = time.parentElement.getBoundingClientRect();
        const range = document.createRange();
        range.selectNodeContents(time.firstChild);
        const date = range.getBoundingClientRect();
        const clock = time.querySelector('.wiki-timeline-clock')?.getBoundingClientRect();
        const fits = box => box.left >= column.left - 1 && box.right <= column.right + 1 &&
          box.top >= column.top - 1 && box.bottom <= column.bottom + 1;
        return { event: row.querySelector('.wiki-timeline-fact').textContent, status: row.dataset.timelineStatus,
          when: time.dateTime, text: time.innerText.replace(/\s+/g, ' ').trim(), width: column.width,
          dateLines: range.getClientRects().length, fits: fits(date) && (!clock || fits(clock)),
          clockBelow: clock && clock.top >= date.bottom - 1 };
      }));
      const rows = sample.rows;
      assert.deepEqual(rows.map(row => row.event), ['Site survey', 'Evening survey', 'Board the ferry',
        'Inspect the quay', 'Depart the pier', 'Collect keys', 'Prepare the pier', 'Open the gates']);
      assert.deepEqual(rows.map(row => row.status), ['done', 'done', 'next', 'later', 'later', 'task', 'later', 'later']);
      assert.equal(rows[0].when, '2027-06-10');
      assert.equal(rows[6].when, '2027-06-13');
      assert.equal(rows[6].text, 'Jun 13, 2027');
      for (const row of rows) {
        assert.equal(row.dateLines, 1);
        assert.ok(row.fits, JSON.stringify(row));
        if (!phone) assert.equal(row.width, 112);
      }
      for (const [index, clock, label] of [[2, '08:10', '8:10 AM'], [3, '11:30', '11:30 AM'], [4, '15:30', '3:30 PM']]) {
        const row = rows[index];
        assert.equal(row.when, '2027-06-11' + (before ? '' : 'T' + clock));
        assert.equal(row.text, 'Jun 11, 2027' + (before ? '' : (phone ? ' · ' : ' ') + label));
        if (!before) assert.equal(row.clockBelow, !phone);
      }
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      if (phone) await timeline.locator('li').nth(3).evaluate(row => row.scrollIntoView({ block: 'center' }));
      await page.screenshot({ path: join(out, width + '-' + look + '.png') });
    } catch (error) {
      await page.screenshot({ path: join(out, 'failure.png') });
      throw error;
    } finally { await page.close(); }
  }
  assert.deepEqual(report.errors, []);
  report.passed = true;
} finally {
  await writeFile(join(out, 'report.json'), JSON.stringify(report, null, 2));
  await browser?.close();
  fixture.stdin.end();
  const status = await exit;
  assert.equal(status.code, 0, errors());
}
