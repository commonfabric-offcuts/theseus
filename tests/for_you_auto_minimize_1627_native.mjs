// The phone companion is for_you_minimize_1461_native.mjs at 390px.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const engines = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const [output, filter = '.'] = process.argv.slice(2);
await mkdir(output, { recursive: true });

async function exercise(browser, key, look, fromHeader = false) {
  const child = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/team_page.py']);
  const { control, exit, errors } = fixtureControl(child);
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 },
    colorScheme: look === 'paper' ? 'light' : 'dark', reducedMotion: 'reduce' });
  page.setDefaultTimeout(8000);
  const faults = [];
  page.on('pageerror', error => faults.push(error.message));
  const shot = stage => page.screenshot({ path: join(output, key + '-' + stage + '.png') });
  const panel = page.locator('.for-you-window');
  const title = panel.locator('.floating-window-title');
  const scope = panel.locator('.for-you-scope-link');
  const byline = panel.locator('.floating-window-byline');
  const folded = async expected => {
    await page.locator('.for-you-window[data-folded="' + expected + '"]').waitFor();
    assert.equal(await title.getAttribute('aria-expanded'), String(!expected));
  };
  const report = [];
  try {
    const { origin } = await control({ method: 'ready' });
    const seed = await control({ method: 'for-you-outcome', release_only: true, pop_last_local: true });
    await page.addInitScript(value => localStorage.setItem('theseus-look', value), look);
    // Use real requests and the real release on the first drain. On later returns
    // vary only the three totals to exercise longer folded captions.
    let counts;
    await page.route('**/api/view', async route => {
      const request = route.request().postDataJSON();
      if (!counts || request.name !== 'for_you' || !request.args.workspace_id) return route.continue();
      const response = await route.fetch();
      const answer = await response.json();
      [answer.elsewhere, answer.elsewhere_releases, answer.elsewhere_deadlines] = counts;
      return route.fulfill({ response, json: answer });
    });
    await page.goto(origin + '/?topic=' + seed.other_topic + '&message=' + seed.note + '&land=dossier');
    await folded(true);
    assert.equal(await page.locator('html').getAttribute('data-look'), look);
    if (fromHeader) await page.locator('.topic-header-wait').click();
    else await title.click();
    const measure = () => byline.evaluate(el => {
      const bounds = el.closest('.for-you-window').getBoundingClientRect();
      const text = el.getBoundingClientRect();
      return {
        text: el.textContent, width: el.clientWidth, content: el.scrollWidth,
        height: el.clientHeight, lines: el.scrollHeight,
        inside: text.top >= bounds.top && text.bottom <= bounds.bottom &&
          text.left >= bounds.left && text.right <= bounds.right,
      };
    });
    const fits = metrics => assert.ok(metrics.inside && metrics.content <= metrics.width + 1 &&
      metrics.lines <= metrics.height + 1, JSON.stringify(metrics));
    const row = panel.locator('[data-dossier="' + seed.local + '"]');
    const ready = row.getByRole('button', { name: 'Ready', exact: true });
    await ready.waitFor();
    await shot('open');
    await ready.click();
    for (const [tag, totals, words] of [
      ['drain', null, '1 release'],
      ['return', [9, 0, 1], '9 elsewhere · 1 deadline'],
      ['mixed', [12, 3, 2], '12 elsewhere · 3 releases · 2 deadlines'],
    ]) {
      if (totals) {
        await scope.click();
        await panel.locator('[data-release-item="' + seed.item + '"]').waitFor();
        await scope.getByText('Only this outcome ›').waitFor();
        counts = totals;
        await scope.click();
      }
      await folded(true);
      const metrics = await measure();
      report.push({ tag, ...metrics });
      await shot(tag);
      assert.equal(metrics.text, ' — Nothing here · ' + words);
      fits(metrics);
      await title.click();
      await scope.waitFor();
      await page.waitForTimeout(800);
      await folded(false);
      assert.ok(await scope.isVisible());
      await shot(tag + '-reopened');
      if (fromHeader) {
        assert.equal(await scope.textContent(), 'Show this outcome ›');
        assert.deepEqual(faults, []);
        console.log(key, 'passed', JSON.stringify(report));
        return;
      }
    }
    // The narrowest manually resized bar must retain all three groups too.
    const grip = await panel.locator('.floating-window-grip').boundingBox();
    await page.mouse.move(grip.x + 8, grip.y + 8);
    await page.mouse.down();
    await page.mouse.move(grip.x - 80, grip.y + 8, { steps: 5 });
    await page.mouse.up();
    await title.click();
    await folded(true);
    assert.ok(Math.abs((await panel.boundingBox()).width - 280) <= 1);
    const narrow = await measure();
    assert.equal(narrow.text, report.at(-1).text);
    fits(narrow);
    await shot('narrow');
    assert.deepEqual(faults, []);
    console.log(key, 'passed', JSON.stringify(report));
  } catch (error) {
    console.error(key, faults, report, await panel.allTextContents());
    await shot('failed');
    throw error;
  } finally {
    await writeFile(join(output, key + '.json'), JSON.stringify({ report, faults }, null, 2));
    await page.close();
    child.stdin.end();
    assert.deepEqual(await exit, { code: 0, signal: null }, errors());
  }
}

for (const engine of ['chromium', 'webkit']) {
  const browser = await engines[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  try {
    for (const look of ['paper', 'black']) {
      const key = engine + '-1440-' + look;
      if (new RegExp(filter).test(key)) await exercise(browser, key, look);
      if (new RegExp(filter).test(key + '-header')) await exercise(browser, key + '-header', look, true);
    }
  } finally { await browser.close(); }
}
