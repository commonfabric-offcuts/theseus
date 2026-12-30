// Run this same file from the control and candidate roots with OUT chromium|webkit.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine] = process.argv.slice(2);
const driver = (await import(process.env.AIM_PLAYWRIGHT_CORE))[engine];
const build = pencilBuild(['compose-bar.mjs', 'inline-composer.mjs']);
await mkdir(out, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit } = fixtureControl(fixture);
const rows = [], errors = [];
let browser;

async function check(origin, width) {
  const phone = width === 390;
  const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 800 },
    isMobile: phone, hasTouch: phone, reducedMotion: 'reduce' });
  page.setDefaultTimeout(10000);
  page.on('pageerror', error => errors.push(error.message));
  const press = selector => phone ? page.locator(selector).tap() : page.locator(selector).click();
  const field = page.locator('#inline-writing-body');
  const sheet = page.locator('#new-message-sheet[open]');
  async function sample(stage, selector) {
    // Let the close event return the composer to the feed and its resize observer run.
    await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
    const state = await page.evaluate(selector => {
      const node = selector && document.querySelector(selector);
      const box = node?.getBoundingClientRect();
      const twin = document.querySelector('#inline-mode-panel textarea[aria-hidden=true]');
      return { viewport: innerWidth, scroll: document.documentElement.scrollWidth,
        measuringRight: twin?.getBoundingClientRect().right,
        panel: box && [box.left, box.right, box.top, box.bottom, node.clientWidth, node.scrollWidth],
        fits: !selector || (box.width > 0 && box.left >= 0 && box.right <= innerWidth && box.top >= 0 &&
          box.bottom <= innerHeight && node.scrollWidth <= node.clientWidth) };
    }, selector);
    rows.push({ width, stage, ...state });
    await page.screenshot({ path: join(out, width + '-' + stage + '.png') });
  }
  try {
    const id = 'overflow-' + width;
    const [topic] = await control({ method: 'navigation_topics', topics: [{ id, title: 'Field notes' }] });
    assert.equal(topic.status, 'committed');
    await page.goto(origin + '/?topic=' + id);
    await page.locator('body[data-ready=true]').waitFor();
    await verifyPencilBuild(page, build);
    await page.evaluate(() => document.fonts.ready);
    await sample('before');
    let draft = '';
    for (const cycle of [1, 2]) {
      if (phone) await press('#things-open');
      await press('#new-message');
      await sheet.waitFor();
      await field.waitFor();
      assert.equal(await field.inputValue(), draft, 'reopening restores the interrupted draft');
      // The sheet keeps the tallest writing seen while open. Continue the
      // restored draft so each cycle needs a larger measurement.
      if (cycle === 1) await field.fill('First');
      const short = await field.evaluate(node => node.clientHeight);
      draft = cycle === 1 ? 'First\nSecond\nThird' : draft + '\nFourth\nFifth\nSixth\nSeventh\nEighth';
      await field.fill(draft);
      await page.waitForFunction(h => document.querySelector('#inline-writing-body').clientHeight > h, short);
      await sample('open-' + cycle, '#new-message-sheet');
      rows.at(-1).fieldHeights = [short, await field.evaluate(node => node.clientHeight)];
      await press('#new-message-close');
      await sheet.waitFor({ state: 'detached' });
      await sample('closed-' + cycle);
      assert.equal(await field.inputValue(), draft, 'closing preserves the exact writing');
    }
    if (phone) await press('#rail-open');
    await press('button.connection-dot');
    await page.locator('.connection-panel').waitFor();
    await sample('connection', '.connection-panel');
  } finally { await page.close(); }
}

try {
  const { origin } = await control({ method: 'ready' });
  browser = await driver.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const width of [1280, 390]) await check(origin, width);
  assert.deepEqual(errors, []);
  assert.deepEqual(rows.filter(r => r.viewport !== r.width || r.scroll > r.viewport || !r.fits), [],
    'New message and Connection keep the document and dialogs within the viewport');
} finally {
  try { await browser?.close(); } finally {
    fixture.stdin.end();
    const exited = await exit;
    await writeFile(join(out, 'geometry.json'), JSON.stringify({ engine, build, rows, errors, exited }, null, 2));
    assert.deepEqual(exited, { code: 0, signal: null });
  }
}
