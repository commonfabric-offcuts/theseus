// Change a real, tall phone sheet to an empty outcome, then open it empty.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine, filter = ''] = process.argv.slice(2);
const { [engine]: launcher } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const build = pencilBuild(['for-you-window.mjs', 'stack-look.css', 'for-you-sheet.mjs']);
await mkdir(out, { recursive: true });
const browser = await launcher.launch({ executablePath: engine === 'chromium' ? process.env.AIM_CHROME : process.env.AIM_WEBKIT });
const reports = [];

async function check(height, look, key) {
  const child = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/team_page.py']);
  const { control, exit, errors } = fixtureControl(child);
  const page = await browser.newPage({ viewport: { width: 390, height }, isMobile: true, hasTouch: true,
    reducedMotion: look === 'paper' ? 'reduce' : 'no-preference' });
  const report = { key, errors: [] };
  reports.push(report);
  page.on('pageerror', error => report.errors.push(error.message));
  page.setDefaultTimeout(7000);
  const sheet = page.locator('#for-you-sheet[open]');
  const handle = sheet.locator('.for-you-sheet-handle');
  // Before the sheet loads, the chip jumps straight to the first wait.
  const chip = page.locator('#phone-for-you[aria-haspopup=dialog]');
  const shot = label => page.screenshot({ path: join(out, key + '-' + label + '.png') });
  const measure = () => sheet.evaluate(async el => {
    const motions = el.getAnimations();
    await Promise.all(motions.map(a => a.finished));
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const rect = name => el.querySelector(name).getBoundingClientRect();
    return { height: el.getBoundingClientRect().height, header: rect('header').height,
      footer: rect('footer').height, offset: rect('.for-you-sheet-close').top - rect('.for-you-sheet-handle').top,
      durations: motions.map(a => a.effect.getTiming().duration) };
  });
  try {
    const { origin } = await control({ method: 'ready' });
    await control({ method: 'ask-review-1217' });
    await page.addInitScript(value => localStorage.setItem('theseus-look', value), look);
    await page.goto(origin + '/?topic=t1');
    await page.locator('body[data-ready=true]').waitFor();
    assert.equal(await page.locator('html').getAttribute('data-look'), look);
    report.served = await verifyPencilBuild(page, build);
    await chip.tap();
    const last = sheet.locator('.for-you-still-needed');
    await last.waitFor();
    await measure();
    await handle.tap();
    report.tall = await measure();
    assert.ok(report.tall.height >= height - 10);
    await shot('last');
    // The action may finish before Playwright's next poll. Capture layout at
    // the paint that sets the attribute as well as after the sheet settles.
    await sheet.evaluate(el => {
      const observer = new MutationObserver(() => {
        if (!el.hasAttribute('data-empty-outcome')) return;
        observer.disconnect();
        window.emptyTransition = {
          durations: el.getAnimations().map(a => a.effect.getTiming().duration),
          header: el.querySelector('header').getBoundingClientRect().height,
          footer: el.querySelector('footer').getBoundingClientRect().height,
        };
      });
      observer.observe(el, { attributes: true, attributeFilter: ['data-empty-outcome'] });
    });
    await last.tap();
    const empty = page.locator('#for-you-sheet[data-empty-outcome][open]');
    await empty.waitFor();
    report.compact = await measure();
    await shot('became-empty');
    assert.ok(report.compact.height < 250 && report.compact.header < 60 && report.compact.footer < 155 &&
      Math.abs(report.compact.offset) < 2, JSON.stringify(report.compact));
    report.transition = await page.evaluate(() => window.emptyTransition);
    assert.ok(report.transition.header < 60 && report.transition.footer < 155);
    assert.equal(report.transition.durations.includes(300), look === 'black');
    assert.equal(await handle.getAttribute('aria-expanded'), 'false');
    assert.equal(await handle.getAttribute('aria-disabled'), 'true');
    assert.equal(await handle.getAttribute('aria-label'), 'Resize For you');
    await sheet.locator('.for-you-sheet-close').tap();
    await sheet.waitFor({ state: 'hidden' });
    await chip.tap();
    await empty.waitFor();
    report.reopened = await measure();
    assert.ok(report.reopened.height < 250 && report.reopened.header < 60);
    assert.equal(await handle.getAttribute('aria-disabled'), 'true');
    const box = await handle.boundingBox(), x = box.x + 22, y = box.y + 22;
    await page.touchscreen.tap(x, y);
    assert.equal((await measure()).height, report.reopened.height);
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x, y - height / 2, { steps: 6 });
    report.up = await measure();
    await shot('empty-drag');
    await page.mouse.up();
    assert.equal(report.up.height, report.reopened.height);
    assert.equal((await measure()).height, report.reopened.height);
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x, y + report.reopened.height * .35, { steps: 6 });
    await page.waitForTimeout(130);
    await page.mouse.up();
    await sheet.waitFor({ state: 'hidden' });
    assert.deepEqual(report.errors, []);
    report.passed = true;
    console.log(key, report.compact);
  } catch (error) {
    await shot('failed');
    throw error;
  } finally {
    await page.close();
    child.stdin.end();
    assert.equal((await exit).code, 0, errors());
  }
}
try {
  for (const height of [844, 667]) for (const look of ['black', 'paper']) {
    const key = [engine, height, look].join('-');
    if (key.includes(filter)) await check(height, look, key);
  }
} finally {
  await browser.close();
  await writeFile(join(out, engine + '.json'), JSON.stringify(reports, null, 2));
}
