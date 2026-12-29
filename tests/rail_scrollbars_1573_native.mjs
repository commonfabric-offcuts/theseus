// Run from either checkout with an output directory and chromium|webkit.
// --before records the original scrollbars with the same input checks.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine = 'chromium'] = process.argv.slice(2);
const before = process.argv.includes('--before');
const driver = await import(process.env.AIM_PLAYWRIGHT_CORE);
const build = pencilBuild(['aim.css', 'rails.css', 'soft-monograms.mjs', 'rail-drawer.mjs']);
await mkdir(out, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const report = { engine, before, cases: [], errors: [] };
let browser;

// Playwright re-evaluates waitForFunction predicates as strings on later
// frames, which the page's script policy refuses. Poll the element directly.
async function waitForElement(locator, predicate) {
  const deadline = Date.now() + 8000;
  while (!await locator.evaluate(predicate)) {
    assert.ok(Date.now() < deadline, String(predicate));
    await locator.evaluate(() => new Promise(resolve => requestAnimationFrame(() => resolve())));
  }
}

async function swipe(page, port) {
  const input = await page.context().newCDPSession(page);
  const box = await port.boundingBox();
  const touch = (type, fraction) => input.send('Input.dispatchTouchEvent', {
    type, touchPoints: fraction ? [{ x: box.x + box.width / 2, y: box.y + box.height * fraction }] : [],
  });
  try {
    await touch('touchStart', .75);
    for (const y of [.68, .61, .54, .47, .4]) await touch('touchMove', y);
    await touch('touchEnd');
  } finally { await input.detach(); }
}

async function check({ origin, instance_id, actor }, width, mode, look, mobile = width === 390) {
  const phone = width === 390, single = mode !== 'multi';
  const key = [width, mode, look].join('-');
  const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 760 }, hasTouch: phone,
    isMobile: mobile, colorScheme: look === 'paper' ? 'light' : 'dark', reducedMotion: 'reduce' });
  page.setDefaultTimeout(8000);
  page.on('pageerror', error => report.errors.push(error.message));
  const rail = page.locator('#rail');
  const port = phone || !single ? rail : rail.locator(mode === 'stacked' ?
    '#outline[data-single] > .ol-list[data-stacked]' : '.ol-list:not([data-stacked]) > .ol-outcome[data-open] > .ol-topics');
  const current = port.locator('a[data-topic-id="walk-0"][aria-current=page]');
  const selected = () => rail.locator('.ol-tile[aria-pressed=true]').evaluateAll(tiles =>
    tiles.map(tile => tile.dataset.workspaceId).sort());
  const result = { key, mobile };
  report.cases.push(result);
  try {
    await page.addInitScript(({ scope, mode, look }) => {
      localStorage.setItem('theseus-look', look);
      localStorage.setItem('theseus-one-outcome', mode === 'multi' ? '' : 'on');
      sessionStorage.setItem('aim-next.outline-open.' + scope, '{"trail-19":true}');
    }, { scope: JSON.stringify([instance_id, actor]), mode, look });
    await page.goto(origin + '/?topic=walk-0');
    await page.locator('html:not([data-rails-reading]) body[data-ready=true]').waitFor();
    if (phone) await page.locator('#rail-open').tap();
    if (mode === 'stacked') {
      // walk-0 opens trail-19. Add trail-0, then verify the same stack on reload.
      await rail.locator('.ol-tile[data-workspace-id="trail-0"]').click({ modifiers: ['Meta'] });
      assert.deepEqual(await selected(), ['trail-0', 'trail-19']);
      // The tile changes before its topic read finishes. Let that read
      // settle so reloading does not interrupt an in-flight request.
      await page.locator('html:not([data-rails-reading]) #outline > .ol-list[data-stacked]').waitFor();
      await page.reload();
      await page.locator('html:not([data-rails-reading]) body[data-ready=true]').waitFor();
      if (phone && !await page.locator('#rail.open').count()) await page.locator('#rail-open').tap();
    }
    await current.waitFor();
    if (mode === 'stacked') assert.deepEqual(await selected(), ['trail-0', 'trail-19']);
    assert.equal(await rail.locator('#outline[data-single]').count(), Number(single));
    assert.equal(await rail.locator('#outline > .ol-list[data-stacked]').count(), Number(mode === 'stacked'));
    if (!report.served) report.served = await verifyPencilBuild(page, build);
    // The drawer and monogram layouts reveal the active row on open.
    // The desktop multi-outcome rail keeps its position until focus moves.
    if (!phone && !single) await current.focus();
    await waitForElement(current, row => {
      const box = row.getBoundingClientRect();
      return row.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
    });
    result.port = await port.evaluate(el => {
      const style = getComputedStyle(el);
      return { width: style.scrollbarWidth, pseudo: getComputedStyle(el, '::-webkit-scrollbar').display,
        overflow: style.overflowY, top: el.scrollTop,
        capacity: el.scrollHeight - el.clientHeight, touch: style.touchAction,
        gutter: el.offsetWidth - el.clientWidth - parseFloat(style.borderLeftWidth) - parseFloat(style.borderRightWidth) };
    });
    assert.equal(result.port.overflow, 'auto');
    assert.ok(result.port.capacity > 0 && result.port.top > 0, JSON.stringify(result));
    assert.equal(result.port.width, before ? (phone || !single ? 'auto' : 'thin') : 'none');
    if (!before) {
      assert.equal(result.port.gutter, 0);
      assert.equal(result.port.pseudo, 'none');
      const widths = await rail.locator('#workspaces, #topics, .topic-list, .ol-strip').evaluateAll(nodes =>
        nodes.map(node => getComputedStyle(node).scrollbarWidth));
      assert.ok(widths.length && widths.every(w => w === 'none'), JSON.stringify(widths));
    }
    await page.screenshot({ path: join(out, key + '.png'), animations: 'disabled' });
    const move = async (input, act) => {
      // Let the scrolled list's edge mask clear before targeting a new input.
      await port.evaluate(el => {
        el.scrollTop = 0;
        return new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done())));
      });
      assert.equal(await port.evaluate(el => el.scrollTop), 0);
      await act();
      await waitForElement(port, el => el.scrollTop > 0);
      await page.waitForTimeout(450); // Finish native momentum before resetting for the next input.
      result[input] = await port.evaluate(el => el.scrollTop);
      assert.ok(result[input] > 0);
    };
    // Playwright's mobile WebKit supports taps but no wheel or touch drag.
    // A second touch-enabled WebKit context drives the wheel at drawer width.
    if (!mobile || engine === 'chromium') {
      await move('wheel', async () => {
        const box = await port.boundingBox();
        await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
        await page.mouse.wheel(0, 150);
      });
    }
    await current.focus();
    await move('keyboard', () => page.keyboard.press('PageDown'));
    if (phone && engine === 'chromium') await move('swipe', () => swipe(page, port));
    console.log(key, JSON.stringify(result));
  } catch (error) {
    await page.screenshot({ path: join(out, key + '-failure.png') });
    throw error;
  } finally { await page.close(); }
}

try {
  const ready = await control({ method: 'ready' });
  const names = ['Coastal trail', 'Local walks', 'School visits', 'Trail guides', 'Habitats', 'Public talks',
    'Campgrounds', 'Community gardens', 'Bridge repairs', 'Climbing days', 'Outreach', 'Lost and found',
    'Community day', 'Wildlife surveys', 'Historic maps', 'Seasonal closures', 'Trail markers', 'Coast watch',
    'Local cycling', 'Trip planning', 'Field notes', 'Signs and maps', 'Volunteer roster', 'Spring events'];
  await control({ method: 'navigation_workspaces', workspaces: names.map((title, i) =>
    ({ id: 'trail-' + i, title, team: [ready.agent] })) });
  await control({ method: 'navigation_topics', topics: Array.from({ length: 42 }, (_, i) =>
    ({ id: 'walk-' + i, title: i ? 'Lake walk ' + i : 'West pier', workspace_id: 'trail-19' })) });
  browser = await driver[engine].launch(engine === 'chromium' ? {
    executablePath: process.env.AIM_CHROME, ignoreDefaultArgs: ['--hide-scrollbars'],
  } : {});
  report.version = browser.version();
  for (const width of [1440, 390]) {
    await check(ready, width, 'multi', 'paper');
    await check(ready, width, 'single', 'black');
    await check(ready, width, 'stacked', 'paper');
  }
  if (engine === 'webkit') await check(ready, 390, 'multi', 'black', false);
  assert.deepEqual(report.errors, []);
} finally {
  await browser?.close();
  fixture.stdin.end();
  await writeFile(join(out, 'report.json'), JSON.stringify(report, null, 2));
  assert.equal((await exit).code, 0, errors());
}
