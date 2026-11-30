import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { once } from 'node:events';

const [output, engine = 'chromium', scale = 'small'] = process.argv.slice(2);
assert.ok(output && ['chromium', 'webkit'].includes(engine) && ['small', 'large'].includes(scale));
await mkdir(output, { recursive: true });
const browserType = (await import(process.env.AIM_PLAYWRIGHT_CORE))[engine];
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/release_chart_board.py', join(output, 'board'), scale]);
const exit = once(fixture, 'exit');
const lines = createInterface({ input: fixture.stdout })[Symbol.asyncIterator]();
let errors = '';
fixture.stderr.on('data', chunk => { errors += chunk; });
const report = { engine, scale, cases: [] };
let browser;
try {
  const line = await lines.next();
  assert.equal(line.done, false, errors);
  const facts = JSON.parse(line.value);
  report.unrelated = { dossiers: facts.unrelated_dossiers, pages: facts.unrelated_pages };
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  report.version = browser.version();
  const variants = scale === 'large' ? Array.from({ length: 4 }, () => [1280, 'light'])
    : [1280, 390].flatMap(width => ['light', 'dark'].map(theme => [width, theme]));
  for (const [width, colorScheme] of variants) {
    const phone = width === 390;
    const context = await browser.newContext({ viewport: { width, height: 900 }, colorScheme,
      reducedMotion: 'reduce', isMobile: phone, hasTouch: phone, locale: 'en-US', timezoneId: 'UTC' });
    try {
      const page = await context.newPage(), requests = [], pageErrors = [];
      page.setDefaultTimeout(10000);
      page.on('pageerror', error => pageErrors.push(error.message));
      page.on('request', request => {
        const path = new URL(request.url()).pathname;
        if (path === '/api/view') requests.push(request.postDataJSON().name);
        if (path === '/interactive-html') requests.push(path);
      });
      await page.addInitScript(root => {
        const observer = new MutationObserver(() => {
          const card = document.querySelector(`#messages .message-card[data-id="${root}"]`);
          const plotted = document.querySelectorAll('#messages .dev-release-charts [data-release]').length;
          if (!card?.getClientRects().length || plotted !== 80) return;
          observer.disconnect();
          requestAnimationFrame(() => requestAnimationFrame(() => { window.firstChartCard = performance.now(); }));
        });
        observer.observe(document, { childList: true, subtree: true, attributes: true });
      }, facts.root);
      await page.goto(facts.origin + '/?topic=target');
      const cover = page.locator('#messages .dev-release-charts');
      await cover.waitFor();
      await page.waitForFunction(() => Number.isFinite(window.firstChartCard));
      const firstCardMs = await page.evaluate(() => window.firstChartCard);
      const cards = cover.locator('figure');
      assert.equal(await cards.count(), 2);
      const gap = cards.first(), lead = cards.nth(1);
      for (const card of [gap, lead]) assert.equal(await card.locator('[data-release]').count(), 40);
      assert.equal(await gap.locator('[data-release="116"] .chart-value').textContent(), '88');
      assert.equal(await lead.locator('[data-release="116"] .chart-value').textContent(), '144');
      assert.equal(await lead.locator('[data-release="117"] .chart-mark').count(), 0);
      assert.equal(await cover.locator('iframe,script').count(), 0);
      const stop = gap.locator('[data-release="116"]');
      const label = await stop.getAttribute('aria-label');
      const readout = gap.locator('.chart-readout');
      assert.match(label, /Since previous release 88 min.*#416 Stage the field notes · #516 Read the archive/);
      if (phone) {
        await stop.tap();
        await readout.filter({ hasText: label }).waitFor();
      } else {
        await stop.hover();
        await readout.filter({ hasText: label }).waitFor();
        await page.mouse.move(0, 0);
        const next = gap.locator('[data-release="117"]');
        await stop.focus();
        await page.keyboard.press('Tab');
        assert.equal(await next.evaluate(node => node === document.activeElement), true);
        await readout.filter({ hasText: await next.getAttribute('aria-label') }).waitFor();
      }
      const leadStop = lead.locator('[data-release="116"]');
      if (phone) await leadStop.tap();
      else await leadStop.hover();
      const leadReadout = lead.locator('.chart-readout').filter({ hasText: label });
      await leadReadout.waitFor();
      assert.equal(await leadReadout.textContent(), label);
      if (!phone) await stop.hover();
      assert.ok(!requests.includes('releases') && !requests.includes('/interactive-html'), JSON.stringify(requests));
      assert.deepEqual(pageErrors, []);
      if (scale === 'small') await page.screenshot({ path: join(output, width + '-' + colorScheme + '-chart.png') });
      report.cases.push({ width, colorScheme, firstCardMs, requests, label });
    } finally {
      await context.close();
    }
  }
} catch (error) {
  report.failure = error.stack;
  throw error;
} finally {
  await browser?.close();
  fixture.stdin.end();
  report.cleanup = { browserClosed: !browser?.isConnected(), fixture: await exit, errors };
  await writeFile(join(output, 'report.json'), JSON.stringify(report, null, 2) + '\n');
}
