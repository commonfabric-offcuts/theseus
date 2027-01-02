// Run from the clean carry. The landing kit supplies this probe, the carry supplies the server and UI.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const { fixtureControl } = await import(pathToFileURL(resolve('tests/fixture_control.mjs')));
const { webkit, chromium } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const output = process.argv[2];
await mkdir(output, { recursive: true });
const results = [];

// Keep raw measurements so the merge step can check them again against the bound receipt.
async function measure(page, width, screen, elements) {
  const boxes = {};
  for (const element of Object.values(elements)) await element.waitFor({ state: 'visible' });
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
  });
  for (const [name, element] of Object.entries(elements)) {
    boxes[name] = await element.evaluate(node => {
      const { left, right, top, bottom } = node.getBoundingClientRect();
      return { left, right, top, bottom, overflow: node.scrollWidth - node.clientWidth };
    });
  }
  const layout = await page.evaluate(() => ({
    documentWidth: document.scrollingElement.scrollWidth, innerWidth, innerHeight,
    visualWidth: visualViewport.width, scale: visualViewport.scale,
  }));
  const engine = page.context().browser().browserType().name();
  results.push({ engine, width, screen, boxes, ...layout });
  await page.screenshot({ path: join(output, width + '-' + screen + '.png') });
}

async function exercise(browser, url, width) {
  const phone = width === 390;
  const page = await browser.newPage({
    viewport: { width, height: phone ? 844 : 800 },
    isMobile: phone, hasTouch: phone, deviceScaleFactor: phone ? 3 : 1,
  });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const press = node => phone ? node.tap() : node.click();
  await page.goto(url);
  // A topic link can restore the reader's open thread. Return to its list first.
  await page.locator('#topic-list:visible, #reply[data-journal=ready] textarea:visible').waitFor();
  if (await page.locator('#close-thread').isVisible()) await press(page.locator('#close-thread'));
  const row = page.locator('#topic-active a[data-thread-id]').first();
  await measure(page, width, 'topic', { row });
  const id = await row.getAttribute('data-thread-id');
  assert.ok(id);
  await press(row);
  await page.locator('#messages[data-thread-id="' + id + '"] ~ #reply[data-journal=ready] textarea').waitFor();
  await measure(page, width, 'thread', {
    card: page.locator('#messages .message-card').last(),
    reply: page.locator('#reply'),
    field: page.locator('#reply textarea'),
  });
  assert.deepEqual(errors, []);
}

const child = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/phone_pan_639.py']);
const fixture = fixtureControl(child);
try {
  const { origin } = await fixture.control({ method: 'ready' });
  const { topic } = await fixture.control({ method: 'prepare_composer' });
  for (const [engine, width] of [[webkit, 390], [chromium, 1280]]) {
    const browser = await engine.launch(engine === chromium ? { executablePath: process.env.AIM_CHROME } : {});
    try {
      await exercise(browser, origin + '/clew/?topic=' + encodeURIComponent(topic), width);
    } finally {
      await browser.close();
    }
  }
} finally {
  child.stdin.end();
  const fixtureExit = await fixture.exit;
  await writeFile(join(output, 'result.json'), JSON.stringify({ results, fixtureExit }, null, 2) + '\n');
  assert.equal(fixtureExit.code, 0, fixture.errors());
}
