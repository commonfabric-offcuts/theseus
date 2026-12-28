// Run from the checkout under test with an evidence directory and chromium or webkit.
// Check the text's own box as well as the viewport. A clipped root can hide a short button.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [output, engine] = process.argv.slice(2);
const { [engine]: browserType } = await import(process.env.AIM_PLAYWRIGHT_CORE);
await mkdir(output, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit } = fixtureControl(fixture);
const measurements = [], errors = [];
let browser;
try {
  const { origin } = await control({ method: 'ready' });
  await control({ method: 'navigation_topics', topics: [{ id: 'empty', title: 'No pages yet' }] });
  const image = await control({ method: 'outcome_reference', operation_id: 'garden', item_id: 'garden',
    title: 'Garden map', body: '## Map\n![map.png](attachment:garden-media-0)\n',
    attachments: [{ name: 'map.png', png: [240, 480] }] });
  assert.equal(image.status, 'committed');
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  // Give each route a fresh page so navigating away cannot cancel live reads in WebKit.
  async function checkPage(width, scope) {
    const phone = width < 761;
    const page = await browser.newPage({ viewport: { width, height: 844 }, hasTouch: phone, isMobile: phone,
      colorScheme: width === 390 ? 'dark' : 'light', reducedMotion: 'reduce' });
    page.setDefaultTimeout(8000);
    page.on('pageerror', error => errors.push(error.message));
    const press = locator => phone ? locator.tap() : locator.click();
    const sheet = async label => {
      measurements.push({ label, ...await page.evaluate(() =>
        ({ documentWidth: document.documentElement.scrollWidth, viewport: innerWidth })) });
      await page.screenshot({ path: join(output, label + '.png') });
    };
    const measure = async (label, target) => {
      await target.scrollIntoViewIfNeeded();
      const bounds = await target.evaluate(button => {
        const box = button.getBoundingClientRect();
        return { width: box.width, height: box.height, labelFits: button.scrollWidth <= button.clientWidth,
          documentWidth: document.documentElement.scrollWidth, viewport: innerWidth };
      });
      measurements.push({ label, ...bounds });
      await page.screenshot({ path: join(output, label + '.png') });
    };
    try {
      await page.goto(origin + '/?' + scope);
      await page.locator('body[data-ready=true]').waitFor();
      if (scope === 'topic=t1&page=garden') {
        await press(page.locator('#notebook-sheet-dialog[open] .notebook-menu'));
        await press(page.locator('.notebook-palette [data-notebook-action=cards]'));
        await page.locator('.notebook-sheet-page .image-thumb:visible').first().waitFor();
        await sheet(width + '-image');
        return;
      }
      const workspace = scope === 'workspace=w1';
      if (!workspace) await press(page.locator('[role=tab][aria-controls=topic-knowledge]'));
      else if (phone) await press(page.locator('#outcome-tab-notes'));
      const opener = page.locator(workspace ? '#outcome-references .notebook-window-create' :
        '#topic-knowledge .knowledge-materials-head .knowledge-add');
      await measure(width + '-' + scope, opener);
      if (workspace) {
        await press(opener);
        const title = page.locator('.notebook-window input[aria-label="Page title"]');
        await title.waitFor();
        // The open draft changes the desktop grid behind it. The label must still fit there.
        if (!phone) await measure(width + '-draft', opener);
        await title.fill('Garden plans ' + width);
        await title.press('Enter');
        await page.locator('#notebook-sheet-dialog[open] .notebook-text:visible').first().waitFor();
        await sheet(width + '-created');
      }
    } finally { await page.close(); }
  }
  await checkPage(1280, 'topic=t1&page=garden');
  for (const width of [1280, 390, 320]) {
    for (const scope of ['workspace=w1', 'topic=t1', 'topic=empty']) await checkPage(width, scope);
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  const result = await exit;
  await writeFile(join(output, 'results.json'), JSON.stringify({ engine, measurements, errors, result }, null, 2));
  assert.deepEqual(result, { code: 0, signal: null });
}
assert.deepEqual(errors, []);
assert.deepEqual(measurements.filter(m => m.documentWidth > m.viewport ||
  m.width < 44 || m.height < 44 || m.labelFits === false), []);
