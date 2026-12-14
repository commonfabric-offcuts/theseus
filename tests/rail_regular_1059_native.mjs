import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { fixtureControl } from './fixture_control.mjs';

const output = process.argv[2], controlOnly = process.argv.includes('--control');
const pendingOnly = process.argv.includes('--pending-only');
const engine = process.env.AIM_ENGINE ?? 'chromium';
const { chromium, webkit } = await import(pathToFileURL(process.env.AIM_PLAYWRIGHT_CORE + '/index.mjs'));
await mkdir(output, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const report = {
  head: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
  engine, desktop: [], touch: {}, pageErrors: [],
};
const spacingKey = 'theseus-rail-spacing', legacyKey = 'theseus-rail-roomy';
const choices = ['Compact', 'Regular', 'Roomy'];
const outcome = '#outline .ol-outcome[data-workspace-id=w1]';
const rowSelector = outcome + ' a.nav-item[data-topic-id]';
const button = (page, label) => page.getByRole('group', { name: 'Rail spacing' }).getByRole('button', { name: label, exact: true });
const ready = page => page.locator('body[data-ready=true]').waitFor();
const rowMetrics = page => page.locator(rowSelector).evaluateAll(rows => {
  const [first, next] = rows.filter(row => row.getClientRects().length);
  return {
    pitch: next.getBoundingClientRect().y - first.getBoundingClientRect().y,
    type: parseFloat(getComputedStyle(first).fontSize),
    rail: document.querySelector('#rail').getBoundingClientRect().width,
    dock: document.querySelector('#things').getBoundingClientRect().width,
  };
});
const current = async (page, name) => {
  const group = page.getByRole('group', { name: 'Rail spacing' });
  assert.deepEqual(await group.getByRole('button').allTextContents(), choices);
  assert.deepEqual(await group.locator('button[aria-pressed="true"]').allTextContents(), [name]);
  const attributes = await page.locator('html').evaluate(root =>
    [root.hasAttribute('data-rail-regular'), root.hasAttribute('data-rail-roomy')]);
  assert.deepEqual(attributes, [name === 'Regular', name === 'Roomy']);
};
let browser;
try {
  const { origin } = await control({ method: 'ready' });
  await control({ method: 'navigation_topics', topics: [
    { id: 'rail-weekly', title: 'Weekly notes' },
    { id: 'rail-spring', title: 'Spring plans' },
    { id: 'rail-summer', title: 'Summer plans' },
  ] });
  browser = engine === 'webkit' ? await webkit.launch() : await chromium.launch({ executablePath: process.env.AIM_CHROME });
  async function run(seed, options, check) {
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, colorScheme: 'dark', ...options });
    try {
      await context.addInitScript(words => {
        if (sessionStorage.getItem('rail-1059-seeded')) return;
        for (const [key, value] of Object.entries(words)) localStorage.setItem(key, value);
        sessionStorage.setItem('rail-1059-seeded', '1');
      }, { 'theseus-look': 'black', ...seed });
      const page = await context.newPage();
      page.setDefaultTimeout(8000);
      page.on('pageerror', error => report.pageErrors.push(error.message));
      await page.goto(origin + '/?topic=rail-weekly');
      await ready(page);
      await check(page);
    } finally {
      await context.close();
    }
  }
  if (pendingOnly) {
    await run({}, {}, async page => {
      await current(page, 'Regular');
      const rail = page.locator(outcome);
      const disclosure = rail.locator('.ol-disclosure');
      if (await disclosure.getAttribute('aria-expanded') === 'false') await disclosure.click();
      const target = rail.locator('a[data-topic-id="rail-spring"]');
      await target.waitFor();
      await page.route('**/api/command', async route => {
        if (route.request().postDataJSON().kind === 'opening.publish') await pause(2000);
        await route.fallback();
      });
      await rail.locator('#ol-pencil-w1').click();
      const title = 'A new row before Spring plans';
      await rail.locator('#ol-new-topic-w1').fill(title);
      await target.scrollIntoViewIfNeeded();
      await target.evaluate(row => {
        const top = row.getBoundingClientRect().top;
        const trace = { displacement: 0 };
        const measure = () => {
          trace.displacement = Math.max(trace.displacement, Math.abs(row.getBoundingClientRect().top - top));
          trace.frame = requestAnimationFrame(measure);
        };
        window.regularPendingTrace = trace;
        trace.frame = requestAnimationFrame(measure);
      });
      const saved = page.waitForResponse(response => response.url().endsWith('/api/command')
        && response.request().postDataJSON().kind === 'opening.publish');
      await target.click();
      await page.waitForURL('**/?topic=rail-spring');
      const pending = rail.locator('.rail-topic-pending');
      assert.equal(await pending.textContent(), title);
      await page.screenshot({ path: join(output, 'regular-pending.png'), animations: 'disabled' });
      const receipt = await (await saved).json();
      assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
      await rail.locator('a[data-topic-id="' + receipt.result.topic.id + '"]').waitFor();
      await pending.waitFor({ state: 'detached' });
      report.pending = await page.evaluate(async () => {
        await new Promise(requestAnimationFrame);
        const trace = window.regularPendingTrace;
        cancelAnimationFrame(trace.frame);
        return { displacement: trace.displacement };
      });
      assert.ok(report.pending.displacement <= 8, JSON.stringify(report.pending));
    });
  } else if (!controlOnly) {
    for (const [seed, expected] of [
      [{}, 'Regular'], [{ [legacyKey]: '0' }, 'Regular'], [{ [legacyKey]: '1' }, 'Roomy'],
      [{ [legacyKey]: '1', [spacingKey]: 'compact' }, 'Compact'],
    ]) await run(seed, {}, async page => { await current(page, expected); });

    await run({ [legacyKey]: '1' }, {}, async page => {
      const disclosure = page.locator(outcome + ' .ol-disclosure');
      if (await disclosure.getAttribute('aria-expanded') === 'false') await disclosure.click();
      await page.locator(outcome + ' a[data-topic-id="rail-spring"]').waitFor();
      const dimAfterSpacing = () => page.locator('.rail-foot').evaluate(foot =>
        Array.from(foot.children).indexOf(foot.querySelector('.rail-density')) <
        Array.from(foot.children).indexOf(foot.querySelector('.rail-dim')));
      const measure = async (name, pitch, type, width) => {
        await button(page, name).click();
        await current(page, name);
        assert.equal(await page.evaluate(key => localStorage.getItem(key), spacingKey), name.toLowerCase());
        const reading = await rowMetrics(page);
        assert.deepEqual({ ...reading, pitch: Math.round(reading.pitch) }, { pitch, type, rail: width, dock: 288 });
        report.desktop.push({ name, ...reading });
        await page.screenshot({ path: join(output, name.toLowerCase() + '.png'), animations: 'disabled' });
      };
      assert.equal(await dimAfterSpacing(), true);
      await measure('Compact', 24, 12.32, 264);
      await measure('Roomy', 46, 14.4, 288);
      await measure('Regular', 32, 14.4, 280);
      await page.reload();
      await ready(page);
      await current(page, 'Regular');
      const start = await page.evaluate(() => performance.timeOrigin);
      await page.locator('#outline a[data-topic-id="rail-spring"]').click();
      await page.waitForURL('**/?topic=rail-spring');
      await ready(page);
      assert.equal(await page.evaluate(() => performance.timeOrigin), start);
      assert.equal(await dimAfterSpacing(), true);
      for (const name of choices) { await button(page, name).click(); await current(page, name); }
      await button(page, 'Regular').click();
      const handle = await page.getByRole('separator', { name: 'Rail width' }).boundingBox();
      await page.mouse.move(handle.x + handle.width / 2, 100);
      await page.mouse.down();
      await page.mouse.move(320, 100, { steps: 8 });
      await page.mouse.up();
      assert.deepEqual(await rowMetrics(page), { pitch: 32, type: 14.4, rail: 320, dock: 288 });
      assert.equal(await page.evaluate(() => localStorage.getItem('theseus-rail-width')), '320');
      report.draggedWidth = 320;
    });
  }

  for (const width of (pendingOnly ? [] : [390, 1280])) {
    await run({}, { viewport: { width, height: 900 }, hasTouch: true, isMobile: true }, async page => {
      assert.equal(await page.evaluate(() => matchMedia('(pointer:coarse)').matches), true);
      if (width === 390) await page.locator('#rail-open').tap();
      const rail = page.locator('#rail');
      await rail.waitFor();
      assert.equal(await page.getByRole('group', { name: 'Rail spacing' }).isVisible(), false);
      assert.equal(await page.getByRole('separator', { name: 'Rail width' }).isVisible(), false);
      await page.evaluate(async () => {
        await document.fonts.ready;
        await new Promise(requestAnimationFrame);
        await new Promise(requestAnimationFrame);
      });
      const railFrame = await rail.screenshot({ path: join(output, `touch-rail-${width}.png`), animations: 'disabled' });
      const pageFrame = await page.screenshot({ path: join(output, `touch-page-${width}.png`), animations: 'disabled' });
      report.touch[width] = {
        rail: createHash('sha256').update(railFrame).digest('hex'),
        page: createHash('sha256').update(pageFrame).digest('hex'),
      };
    });
  }
  assert.deepEqual(report.pageErrors, []);
} catch (error) {
  report.failure = error.stack;
  throw error;
} finally {
  await browser?.close();
  fixture.stdin.end();
  report.fixtureExit = await exit;
  report.fixtureErrors = errors();
  await writeFile(join(output, 'report.json'), JSON.stringify(report, null, 2));
}
