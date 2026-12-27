// From either checkout, run node /path/to/this/test OUTPUT with AIM_CHROME and AIM_PLAYWRIGHT_CORE.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

function luminance(rgb) {
  assert.match(rgb, /^rgb\(\d+, \d+, \d+\)$/, 'expected an opaque chip color');
  const [r, g, b] = rgb.match(/\d+/g).map(n => n / 255)
    .map(v => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4);
  return .2126 * r + .7152 * g + .0722 * b;
}

const out = process.argv[2];
await mkdir(out, { recursive: true });
const { chromium } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const build = pencilBuild(['aim.css', 'look.css', 'reader-dense.css', 'write-black.css', 'reader.mjs']);
const rows = [], faults = [];
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live',
  '--teardown-observations', join(out, 'cleanup.jsonl')]);
const { control, exit, errors } = fixtureControl(fixture);
let browser, session;

async function visit(url, width, look, colorScheme) {
  const phone = width === 390, key = [width, look, colorScheme].join('-');
  const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 900 }, colorScheme,
    isMobile: phone, hasTouch: phone, reducedMotion: 'reduce', serviceWorkers: 'block' });
  page.setDefaultTimeout(8000);
  page.on('pageerror', e => faults.push([key, e.message]));
  const press = button => phone ? button.tap() : button.click();
  const reader = page.locator('#reader[open]');
  const chip = reader.getByRole('button', { name: 'Private note · only you', exact: true });

  try {
    await page.addInitScript(value => localStorage.setItem('theseus-look', value), look === 'bookends' ? '' : look);
    await page.goto(url);
    await reader.locator('#writing-body:not([disabled], [readonly])').waitFor();
    await verifyPencilBuild(page, build);
    assert.deepEqual(await page.evaluate(() => [innerWidth, document.documentElement.dataset.look || 'bookends',
      matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light']), [width, look, colorScheme]);
    for (const pass of [1, 2]) {
      await press(reader.locator('#plus-button'));
      await press(reader.locator('#toggle-note'));
      await reader.locator('#writing-body.noting').waitFor();
      await chip.waitFor();
      await page.mouse.move(2, 2);
      for (const state of phone ? ['rest'] : ['rest', 'hover']) {
        if (state === 'hover') await chip.hover();
        const { ink, fill, hover, opacity } = await chip.evaluate(node => {
          const style = getComputedStyle(node);
          return { ink: style.color, fill: style.backgroundColor, hover: node.matches(':hover'), opacity: style.opacity };
        });
        assert.equal(hover, state === 'hover', key);
        assert.equal(opacity, '1', key);
        const [dark, light] = [ink, fill].map(luminance).sort((a, b) => a - b);
        rows.push({ key, pass, state, ink, fill, ratio: (light + .05) / (dark + .05) });
        await page.screenshot({ path: join(out, [key, pass, state].join('-') + '.png') });
      }
      await press(chip);
      await reader.locator('#writing-body:not(.noting)').waitFor();
      await chip.waitFor({ state: 'hidden' });
    }
  } catch (error) {
    await page.screenshot({ path: join(out, key + '-error.png') }).catch(() => {});
    throw error;
  } finally {
    await page.close();
  }
}

try {
  const { origin, topic_id, sources } = await control({ method: 'ready' });
  const url = origin + '/?topic=' + topic_id + '&message=' + sources[0].id;
  browser = await chromium.launch({ executablePath: process.env.AIM_CHROME,
    args: ['--disable-background-networking', '--use-mock-keychain', '--password-store=basic'] });
  session = await browser.newBrowserCDPSession();
  for (const width of [390, 1280]) for (const look of ['paper', 'black', 'bookends']) {
    for (const scheme of ['light', 'dark']) await visit(url, width, look, scheme);
  }
} finally {
  if (session) {
    await session.send('Browser.close').catch(() => {});
    if (browser.isConnected()) await new Promise(done => browser.once('disconnected', done));
  } else await browser?.close();
  fixture.stdin.end();
  const ended = await exit;
  await writeFile(join(out, 'contrast.json'), JSON.stringify({ build, faults, rows }, null, 2));
  assert.equal(ended.code, 0, errors());
}
// Finish all visits on the unchanged control before reporting any contrast failures.
assert.deepEqual(faults, []);
assert.equal(rows.length, 36);
assert.deepEqual(rows.filter(row => row.ratio < 4.5), [], 'note text must contrast with its own fill');
console.log('Passed 24 Reader note round trips and 36 unrounded contrast checks.');
