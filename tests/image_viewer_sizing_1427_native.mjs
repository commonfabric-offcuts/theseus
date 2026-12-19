import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { fixtureControl } from './fixture_control.mjs';

const [out, engine] = process.argv.slice(2);
assert.ok(out && ['chromium', 'webkit'].includes(engine));
await mkdir(out, { recursive: true });
const { [engine]: browserType } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const results = [];
let browser;

const near = (actual, expected, label) => assert.ok(Math.abs(actual - expected) <= 1,
  `${label}: expected ${expected}px, got ${actual}px`);

try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  const topic = 'image-viewer-sizing';
  await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Image viewer sizing' }] });
  const post = await control({ method: 'agent_message', operation_id: '1427-pictures', sender: agent,
    topic_id: topic, join: true, member: true, source: 'topic', addressees: [actor], intent: 'tell',
    divergence_reason: 'Open pictures of different shapes.', body: 'Two views of the same garden.',
    attachments: [{ name: 'Portrait.png', png: [360, 1200] }, { name: 'Panorama.png', png: [2000, 600] }] });
  assert.equal(post.status, 'committed', JSON.stringify(post));
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  const context = await browser.newContext({
    viewport: { width: 1440, height: 950 }, reducedMotion: 'reduce', colorScheme: 'dark',
  });
  const page = await context.newPage();
  page.setDefaultTimeout(12_000);
  const faults = [];
  context.on('page', tab => tab.on('pageerror', error => faults.push(error.message)));
  page.on('pageerror', error => faults.push(error.message));
  const width = 1440, height = 950, margin = 8;
  const check = async (name, verify) => {
    try {
      results.push({ name, ...await verify(), passed: true });
    } catch (error) {
      results.push({ name, error: error.stack, passed: false });
    }
  };
  const drag = async (handle, dx, dy) => {
    const { x, y, width, height } = await handle.boundingBox();
    await page.mouse.move(x + width / 2, y + height / 2);
    await page.mouse.down();
    await page.mouse.move(x + width / 2 + dx, y + height / 2 + dy, { steps: 8 });
    await page.mouse.up();
  };
  const panel = page.locator('.image-window'), stage = panel.locator('.floating-window-body');
  const grip = panel.locator('.floating-window-grip');
  const button = name => panel.getByRole('button', { name, exact: true });
  const wide = panel.getByAltText('Panorama.png');
  const awaitImage = async image => { await image.waitFor(); await image.evaluate(el => el.decode()); };
  await page.goto(origin + '/?topic=' + topic);
  await page.locator('.message-card[data-id="' + post.result.message_id + '"] .card-image img').first().click();
  await awaitImage(panel.getByAltText('Portrait.png'));
  const portraitBounds = await panel.boundingBox();
  await stage.hover();
  await button('Next picture').click();
  await awaitImage(wide);
  assert.equal(await button('Next picture').isHidden(), true);
  assert.deepEqual(await panel.boundingBox(), portraitBounds);
  await page.screenshot({ path: out + '/stepped.png' });

  await check('expanded viewport and restored bounds', async () => {
    await button('Full height').click();
    const full = await panel.boundingBox();
    await page.screenshot({ path: out + '/expanded.png' });
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.waitForFunction(() => document.querySelector('.image-window').getBoundingClientRect().height === 784);
    const smaller = await panel.boundingBox();
    await page.setViewportSize({ width, height });
    await button('Back to its size').click();
    assert.deepEqual(await panel.boundingBox(), portraitBounds);
    near(full.x, margin, 'expanded left');
    near(full.y, margin, 'expanded top');
    near(full.width, width - 2 * margin, 'expanded width');
    near(full.height, height - 2 * margin, 'expanded height');
    near(smaller.width, 1280 - 2 * margin, 'expanded width after viewport resize');
    return { full, smaller };
  });
  await page.setViewportSize({ width, height });
  if (await button('Back to its size').count()) await button('Back to its size').click();

  await check('corner resize and fitted picture', async () => {
    const start = await panel.boundingBox();
    await drag(grip, 140, 0);
    const horizontal = await panel.boundingBox();
    await drag(grip, 0, -95);
    const vertical = await panel.boundingBox();
    near(horizontal.width, start.width + 140, 'horizontal drag width');
    near(horizontal.height, start.height, 'horizontal drag height');
    near(vertical.width, horizontal.width, 'vertical drag width');
    near(vertical.height, horizontal.height - 95, 'vertical drag height');
    near(vertical.x, start.x, 'stationary left edge');
    near(vertical.y, start.y, 'stationary top edge');
    const canvas = await stage.boundingBox(), picture = await wide.boundingBox();
    const scale = Math.min(canvas.width / 2000, canvas.height / 600);
    near(picture.width, 2000 * scale, 'fit width');
    near(picture.height, 600 * scale, 'fit height');
    await page.screenshot({ path: out + '/resized.png' });
    await drag(grip, width - vertical.x - vertical.width, height - vertical.y - vertical.height);
    const largest = await panel.boundingBox();
    near(largest.x + largest.width, width - margin, 'right viewport bound');
    near(largest.y + largest.height, height - margin, 'bottom viewport bound');
    return { start, horizontal, vertical, largest };
  });

  let imageHref;
  await check('new tab canvas and image span the viewport', async () => {
    await button('More image actions').click();
    const newTab = context.waitForEvent('page');
    await page.getByRole('menuitem', { name: /Open in new tab/ }).click();
    const tab = await newTab;
    try {
      const imagePage = tab.locator('#image-page');
      const image = imagePage.getByAltText('Panorama.png');
      await awaitImage(image);
      imageHref = tab.url();
      const canvas = await imagePage.locator('.image-page-view').boundingBox();
      const picture = await image.boundingBox();
      await tab.screenshot({ path: out + '/new-tab.png' });
      near(canvas.x, 0, 'canvas left');
      near(canvas.width, width, 'canvas width');
      near(picture.width, width, 'wide picture width');
      assert.ok(await imagePage.getByRole('link', { name: 'Open message ›' }).isVisible());
      assert.ok(await imagePage.getByRole('button', { name: 'Copy image' }).isVisible());
      assert.equal(await tab.evaluate(() => document.documentElement.scrollWidth), width);
      return { canvas, picture };
    } finally {
      await tab.close();
    }
  });
  for (const [previewWidth, previewHeight] of [[390, 844], [1280, 900]]) {
    for (const colorScheme of ['light', 'dark']) {
      const phone = previewWidth === 390;
      const name = `new-tab-${previewWidth}-${colorScheme}`;
      await check(name, async () => {
        assert.ok(imageHref, 'image opened in its own tab');
        const preview = await browser.newContext({ viewport: { width: previewWidth, height: previewHeight },
          hasTouch: phone, isMobile: phone, colorScheme, reducedMotion: 'reduce' });
        try {
          const tab = await preview.newPage();
          tab.on('pageerror', error => faults.push(error.message));
          await tab.goto(imageHref);
          const image = tab.locator('#image-page').getByAltText('Panorama.png');
          await awaitImage(image);
          const canvas = tab.locator('.image-page-view');
          await tab.screenshot({ path: out + '/' + name + '.png' });
          const bounds = await canvas.boundingBox();
          const fitted = await image.boundingBox();
          if (phone) {
            await tab.getByRole('button', { name: 'Screen size' }).tap();
            assert.ok(await canvas.evaluate(view => view.scrollWidth > view.clientWidth));
            await tab.getByRole('button', { name: 'Fit', exact: true }).tap();
            near((await image.boundingBox()).width, fitted.width, 'restored Fit');
          }
          near(bounds.x, 0, 'canvas starts at viewport edge');
          near(bounds.width, previewWidth, 'canvas takes the viewport width');
          assert.equal(await tab.evaluate(() => document.documentElement.scrollWidth), previewWidth);
          return { bounds, fitted };
        } finally {
          await preview.close();
        }
      });
    }
  }
  assert.deepEqual(faults, []);
  assert.ok(results.every(result => result.passed), results.filter(result => !result.passed)
    .map(result => result.name + '\n' + result.error).join('\n'));
} finally {
  await browser?.close();
  fixture.stdin.end();
  const fixtureExit = await exit;
  await writeFile(out + '/report.json', JSON.stringify({ engine, results, fixtureExit, errors: errors() }, null, 2) + '\n');
  assert.deepEqual(fixtureExit, { code: 0, signal: null });
}
