// From either checkout: node PATH/things_overlay_2157_native.mjs chromium|webkit OUT
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';
import { pngPixels } from './png-bands.mjs';

const [engine, out] = process.argv.slice(2);
assert.ok(out && ['chromium', 'webkit'].includes(engine));
const driver = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE || 'playwright-core')[engine];
const build = pencilBuild(['rails.css', 'look.css', 'look-touch.css', 'things-rail.mjs']);
await mkdir(out, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live',
  '--teardown-observations', join(out, 'teardown.jsonl')]);
const { control, exit, errors } = fixtureControl(fixture);
const report = { engine, build, runs: [], faults: [] };
let browser;

// Sample a real line of the fixture message below the panel's own entries.
// Require contrast in the uncovered image so empty space cannot pass the check.
function feedLine() {
  const nodes = document.createTreeWalker(document.querySelector('#messages'), NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  while (nodes.nextNode()) {
    if (!nodes.currentNode.data.includes('exact passage')) continue;
    range.selectNodeContents(nodes.currentNode);
    for (const rect of range.getClientRects()) {
      const x = Math.ceil(Math.max(rect.left, innerWidth - 230)), y = Math.ceil(rect.top);
      if (x + 48 < rect.right && y > innerHeight * .65 && rect.bottom < innerHeight - 20)
        return { x, y, height: Math.floor(rect.bottom) - y };
    }
  }
}

function strip(image, { x, y, height }) {
  return Array.from({ length: 48 * height }, (_, i) => image.pixel(x + i % 48, y + Math.floor(i / 48)));
}

try {
  const { origin } = await control({ method: 'ready' });
  browser = await driver.launch({ executablePath: engine === 'chromium' ? process.env.AIM_CHROME : process.env.AIM_WEBKIT });
  for (const look of ['paper', 'black']) for (const colorScheme of ['light', 'dark']) {
    for (const width of [900, 1180, 761, 760, 1181, 1280]) {
      const name = [look, colorScheme, width].join('-'), floating = width <= 1180;
      const page = await browser.newPage({ viewport: { width, height: 800 }, colorScheme, reducedMotion: 'reduce' });
      page.setDefaultTimeout(10000);
      page.on('pageerror', error => report.faults.push([name, error.message]));
      const capture = async phase => pngPixels(await page.screenshot({ path: join(out, name + '-' + phase + '.png') }));
      try {
        await page.addInitScript(value => localStorage.setItem('theseus-look', value), look);
        await page.goto(origin + '/?topic=t1');
        await page.locator('body[data-ready=true] #messages [data-id]').first().waitFor();
        await verifyPencilBuild(page, build);
        await page.evaluate(() => document.fonts.ready);
        assert.deepEqual(await page.evaluate(() => [innerWidth, document.documentElement.dataset.look,
          matchMedia('(prefers-color-scheme: light)').matches]), [width, look, colorScheme === 'light']);
        const run = { name };
        report.runs.push(run);
        if (floating) {
          // The summary above the feed can arrive after the first message.
          // Only remeasure if the text moved during the uncovered capture.
          await page.locator('.wh-clear').first().waitFor();
          let feed;
          for (let attempt = 1; attempt <= 3; attempt++) {
            run.line = await page.evaluate(feedLine);
            assert.ok(run.line, name + ' has a visible feed line');
            feed = await capture('feed');
            run.captures = attempt;
            const after = await page.evaluate(feedLine);
            if (isDeepStrictEqual(after, run.line)) break;
            assert.ok(attempt < 3, name + ' feed line did not settle');
          }
          const red = strip(feed, run.line).map(rgb => rgb[0]);
          run.contrast = Math.max(...red) - Math.min(...red);
          assert.ok(run.contrast > 60, name + ' has ink under Things');
          await page.locator('#things-open').click();
          await page.locator('html[data-things-open] #things .things-sec').first().waitFor();
          assert.deepEqual(await page.evaluate(feedLine), run.line, 'opening Things keeps the line in place');
        }
        const panel = page.locator('#things');
        await panel.waitFor();
        const token = !floating ? '--dock-bench' : look === 'paper' ? '--look-deep' : '--look-black';
        const { position, fill, expected } = await panel.evaluate((el, token) => {
          const css = getComputedStyle(el), paint = document.createElement('canvas').getContext('2d');
          paint.fillStyle = css.getPropertyValue(token).trim();
          return { position: css.position, fill: css.backgroundColor, expected: paint.fillStyle };
        }, token);
        assert.equal(position, floating ? 'fixed' : 'sticky');
        assert.match(expected, /^#[0-9a-f]{6}$/);
        const rgb = [...Buffer.from(expected.slice(1), 'hex')];
        const image = await capture('things');
        Object.assign(run, { token, fill, expected });
        if (floating) {
          assert.ok(await panel.evaluate((el, { x, y }) => document.elementFromPoint(x, y) === el, run.line), name);
          run.mismatches = strip(image, run.line).filter(pixel => pixel.some((v, i) => v !== rgb[i])).length;
        }
        run.passed = fill === 'rgb(' + rgb.join(', ') + ')' && !run.mismatches;
      } finally { await page.close(); }
    }
  }
  assert.deepEqual(report.faults, []);
  assert.deepEqual(report.runs.filter(run => !run.passed), [], 'Things paints the expected surface');
} finally {
  await browser?.close();
  fixture.stdin.end();
  report.fixture = await exit;
  await writeFile(join(out, 'report.json'), JSON.stringify(report, null, 2));
  assert.deepEqual(report.fixture, { code: 0, signal: null }, errors());
}
