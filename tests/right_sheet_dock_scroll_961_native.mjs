import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fixtureControl } from './fixture_control.mjs';

const [output, only] = process.argv.slice(2);
assert.ok(output && process.env.AIM_PLAYWRIGHT_CORE && process.env.AIM_CHROME);
await mkdir(output, { recursive: true });
const { chromium } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const child = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(child);
const topic = 'right-sheet-dock-scroll';
const listSelector = '#things .open-dossiers-list';
const railTop = page => page.locator('#things').evaluate(rail => rail.scrollTop);

// Poll from Node so the browser's CSP remains in force.
async function waitFor(check, message, timeout = 6000) {
  const deadline = performance.now() + timeout;
  while (performance.now() < deadline) {
    if (await check()) return;
    await delay(40);
  }
  assert.fail(message);
}

async function insideList(page) {
  const point = await page.locator(listSelector).evaluate(list => {
    const box = list.getBoundingClientRect();
    const rail = list.closest('#things').getBoundingClientRect();
    const top = Math.max(box.top, rail.top), bottom = Math.min(box.bottom, rail.bottom);
    return { x: Math.round(box.left + box.width / 2), y: Math.round((top + bottom) / 2) };
  });
  assert.ok(await page.evaluate(({ x, y }) =>
    Boolean(document.elementFromPoint(x, y)?.closest('.open-dossiers-list')), point));
  return point;
}

async function swipe(touch, x, from, to) {
  await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y: from }] });
  for (let step = 1; step <= 12; step++) {
    await touch.send('Input.dispatchTouchEvent', {
      type: 'touchMove', touchPoints: [{ x, y: Math.round(from + (to - from) * step / 12) }],
    });
  }
  await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
}

async function phone(page, context) {
  const rail = page.locator('#things');
  const top = await railTop(page);
  const point = await insideList(page);
  const touch = await context.newCDPSession(page);
  await swipe(touch, point.x, point.y, 80);
  await waitFor(async () => await railTop(page) > top, 'the swipe scrolls the whole sheet', 2000);
  const list = page.locator(listSelector);
  assert.equal(await list.evaluate(node => node.scrollTop), 0);
  assert.equal(await list.evaluate(node => node.hasAttribute('data-rows-below')), false);

  // Continue the same reading direction from a visible Dock row.
  const middle = await insideList(page);
  await swipe(touch, middle.x, middle.y, 70);
  await waitFor(() => rail.evaluate(sheet => {
    const bounds = sheet.getBoundingClientRect();
    return ['notebook', 'images', 'previews'].every(key => {
      const heading = sheet.querySelector(`[data-key=${key}] .things-section-name`);
      const rect = heading.getBoundingClientRect();
      return rect.height && rect.top >= bounds.top && rect.bottom <= bounds.bottom;
    });
  }), 'Notebook, Files and Links are visible in the sheet', 2000);
  await page.screenshot({ path: join(output, 'phone-files-and-links.png') });
  for (let move = 0; move < 4 && await railTop(page) > 0; move++)
    await swipe(touch, point.x, 280, 800);
  await waitFor(async () => await railTop(page) === 0, 'reverse swipes return to the top of the sheet');
  const disclosure = rail.locator('[data-key=dossiers] .things-disclosure');
  await disclosure.tap();
  await list.waitFor({ state: 'hidden' });
  await disclosure.tap();
  await list.waitFor({ state: 'visible' });
  await page.screenshot({ path: join(output, 'phone-dock.png') });
  console.log('PASS phone touch through 30 Dock rows to Notebook, Files and Links, back to the top, then fold and reopen');
}

async function desktop(page) {
  const list = page.locator(listSelector);
  const dimensions = () => list.evaluate(box => ({ top: box.scrollTop, max: box.scrollHeight - box.clientHeight }));
  const point = await insideList(page);
  const initial = await dimensions();
  assert.ok(initial.max > 0, 'desktop Dock retains a capped scroller');
  const start = await railTop(page);
  await page.mouse.move(point.x, point.y);
  await page.mouse.wheel(0, 10000);
  await waitFor(async () => {
    const { top, max } = await dimensions();
    return max - top <= 1;
  }, 'the first wheel reaches the bottom of the Dock');
  assert.equal(await railTop(page), start, 'the first wheel reads the Dock');
  await page.mouse.wheel(0, 120);
  await waitFor(async () => await railTop(page) > start, 'the next wheel moves the rail', 2000);
  assert.equal((await dimensions()).top, initial.max);
  await page.screenshot({ path: join(output, 'desktop-wheel-handoff.png') });
  assert.equal(await page.locator('html').evaluate(element => getComputedStyle(element).overscrollBehaviorX), 'none');
  console.log('PASS desktop wheel crosses the Dock edge into the rail with the horizontal guard still active');
}

let browser;
try {
  const { origin, agent } = await control({ method: 'ready' });
  await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Harbor survey' }] });
  for (let index = 1; index < 30; index++) {
    const result = await control({ method: 'agent_message', operation_id: 'right-sheet-961-' + index,
      source: 'topic', sender: agent, topic_id: topic, join: index === 1, read: true,
      body: index === 29 ? 'Survey notes and the [route preview](' + origin + '/preview/route).' : 'Survey note ' + index,
      divergence_reason: 'Independent survey record for the scroll fixture.',
      ...(index === 29 && { attachments: [{ name: 'Survey.txt', text: 'Survey notes' }] }),
    });
    assert.equal(result.status, 'committed', JSON.stringify(result));
  }
  browser = await chromium.launch({ executablePath: process.env.AIM_CHROME });
  for (const [name, run] of [['phone', phone], ['desktop', desktop]]) {
    if (only && only !== name) continue;
    const mobile = name === 'phone';
    const context = await browser.newContext({ viewport: { width: mobile ? 390 : 1280, height: mobile ? 844 : 480 },
      isMobile: mobile, hasTouch: mobile, deviceScaleFactor: 1, reducedMotion: 'reduce' });
    try {
      const page = await context.newPage();
      page.setDefaultTimeout(6000);
      await page.goto(origin + '/?topic=' + topic);
      await page.locator('body[data-ready=true]').waitFor();
      if (mobile) await page.locator('#things-open').tap();
      const disclosure = page.locator('#things [data-key=dossiers] .things-disclosure');
      if (!(await page.locator('#things [data-key=dossiers]').evaluate(details => details.open))) await disclosure.click();
      const rows = page.locator(listSelector + ' [data-open-dossier]');
      await waitFor(async () => await rows.count() === 30, 'the fixture shows 30 Dock rows');
      try {
        await run(page, context);
      } catch (error) {
        console.error(await page.locator(listSelector).evaluate(list => ({
          sheet: list.closest('#things').scrollTop, list: list.scrollTop,
          overflow: getComputedStyle(list).overflowY, listHeight: list.clientHeight,
        })));
        await page.screenshot({ path: join(output, name + '-failure.png') });
        throw error;
      }
    } finally { await context.close(); }
  }
} finally {
  await browser?.close();
  child.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null }, errors());
}
