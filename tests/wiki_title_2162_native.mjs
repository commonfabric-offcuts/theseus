// Run from either checkout with OUT chromium|webkit. Use fresh contexts so a
// previous Research Home cannot have installed the lazy stylesheet already.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine] = process.argv.slice(2);
assert.ok(out && ['chromium', 'webkit'].includes(engine));
const engines = await import(process.env.AIM_PLAYWRIGHT_CORE);
const build = pencilBuild(['wiki-page-frame.css', 'wiki-research-home.css']);
await mkdir(out, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/ui_http.py', '--live', '--freshness', '--wiki-frame-fixture']);
const { control, exit, errors } = fixtureControl(fixture);
const reports = [];
let browser;

function recordTitle() {
  const frames = window.titleFrames = [];
  function sample() {
    const title = document.querySelector('#topic-knowledge .wiki-overview-header > .wiki-page-title');
    if (title?.checkVisibility({ visibilityProperty: true, opacityProperty: true })) {
      const body = title.closest('.wiki-page-body');
      const rect = title.getBoundingClientRect(), column = body.getBoundingClientRect();
      const style = getComputedStyle(title);
      frames.push({
        text: title.textContent, size: style.fontSize, weight: style.fontWeight, family: style.fontFamily,
        color: style.color, label: getComputedStyle(body.querySelector('.knowledge-small-caps')).color,
        x: rect.x, y: rect.y, height: rect.height, left: column.x, width: column.width,
        opening: body.querySelector('.research-home > [role=status]')?.textContent === 'Opening Research Home…',
      });
    } else if (frames.length) {
      frames.push({ hidden: true });
    }
    requestAnimationFrame(sample);
  }
  requestAnimationFrame(sample);
}

async function openWiki(origin, width, mode) {
  const phone = width === 390, research = mode !== 'ordinary';
  const key = [engine, width, mode].join('-');
  const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 900 },
    isMobile: phone, hasTouch: phone, colorScheme: 'light' });
  const report = { key, errors: [] };
  reports.push(report);
  page.setDefaultTimeout(10000);
  page.on('pageerror', error => report.errors.push(error.message));
  const shot = name => page.screenshot({ path: join(out, key + '-' + name + '.png') });
  const press = target => phone ? target.tap() : target.click();
  let release;
  try {
    await page.addInitScript(() => localStorage.setItem('theseus-look', 'paper'));
    await page.goto(origin + '/?topic=t1');
    await page.locator('body[data-ready=true]').waitFor();
    await press(page.getByRole('tab', { name: /^Knowledge/ }));
    // Hold only the lazy CSS in this case. The same open without a route
    // covers the normal network path, where the intermediate frame can be brief.
    if (mode === 'held') {
      const gate = new Promise(resolve => { release = resolve; });
      await page.route('**/wiki-research-home.css', async route => {
        report.held = true;
        await gate;
        await route.continue();
      });
    }
    await page.evaluate(recordTitle);
    const name = research ? 'Harbor Field Guide Learns' : 'Harbor Archive';
    await press(page.getByRole('button', { name, exact: true }));
    await page.waitForFunction(() => window.titleFrames.length > 0);
    if (release) {
      await page.waitForFunction(() => window.titleFrames.some(f => f.opening));
      await shot('opening');
      release();
    }
    if (research) {
      // Sections have their own load status nested inside the overview.
      await page.locator('.research-home > .research-home-load:empty').waitFor({ state: 'attached' });
    }
    await page.evaluate(async () => {
      await document.fonts.ready;
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    });
    await shot('settled');
    report.frames = await page.evaluate(() => window.titleFrames);
    report.served = await verifyPencilBuild(page, build);
    assert.equal(report.frames.findIndex(frame => frame.hidden), -1, 'title disappeared after first paint');
    const last = report.frames.at(-1);
    assert.equal(last.text, research ? 'Harbor Field Guide' : name);
    assert.ok(!last.opening);
    if (release) assert.ok(report.held && report.frames[0].opening, 'first frame before the lazy stylesheet');
    if (!research) {
      const rem = await page.evaluate(() => parseFloat(getComputedStyle(document.documentElement).fontSize));
      const usual = Math.max(1.65 * rem, Math.min(width * .03, 2.25 * rem));
      assert.ok(Math.abs(parseFloat(last.size) - usual) < .01, 'ordinary wiki keeps its responsive title');
      assert.equal(await page.locator('[data-research-overview]').count(), 0);
    }
    for (const frame of report.frames) {
      assert.equal(frame.size, research ? '17px' : last.size);
      for (const style of ['text', 'family', 'weight', 'color', 'label']) assert.equal(frame[style], last[style], style);
      for (const edge of ['x', 'y', 'height', 'left', 'width']) {
        assert.ok(Math.abs(frame[edge] - last[edge]) < 1, edge + ' changed from ' + frame[edge] + ' to ' + last[edge]);
      }
    }
  } catch (error) {
    report.errors.push(error.stack);
    await shot('failure');
  } finally {
    release?.();
    console.log(key, report.errors.length ? report.errors.join('\n') : 'pass');
    await page.close();
  }
}

try {
  const { origin } = await control({ method: 'ready' });
  await control({ method: 'wiki_frame_setup', second_wiki: true });
  browser = await engines[engine].launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const width of [390, 1280]) {
    for (const mode of ['held', 'cold', 'ordinary']) await openWiki(origin, width, mode);
  }
  if (reports.some(report => report.errors.length)) process.exitCode = 1;
} finally {
  try {
    await browser?.close();
    await writeFile(join(out, engine + '.json'), JSON.stringify({ version: browser?.version(), reports }, null, 2));
  } finally {
    fixture.stdin.end();
    assert.deepEqual(await exit, { code: 0, signal: null }, errors());
  }
}
