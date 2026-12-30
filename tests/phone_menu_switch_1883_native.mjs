// Run from either checkout with OUTPUT ENGINE. Hold the real in-place move
// after restore and preview transfer, even when the next run is cached.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [output, engine = 'chromium'] = process.argv.slice(2);
const launcher = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE)[engine];
await mkdir(output, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const reports = [], faults = [];
let browser;

async function observeMoves() {
  const { shell } = await import('/in-place-navigation.mjs');
  const load = shell.load;
  shell.load = async function (...args) {
    const frames = [];
    const sample = () => {
      const button = document.getElementById('rail-open');
      const glyph = button.querySelector('.rail-open-glyph');
      const css = getComputedStyle(button);
      const icon = glyph?.getBoundingClientRect();
      const { x, y, width, height } = button.getBoundingClientRect();
      const hit = document.elementFromPoint(x + width / 2, y + height / 2);
      return width && height && css.visibility === 'visible' ? {
        x, y, width, height, hit: button.contains(hit), fill: css.backgroundColor, radius: css.borderRadius,
        color: css.color, glyph: glyph?.innerText, size: glyph && getComputedStyle(glyph).fontSize,
        icon: icon && [icon.x, icon.y, icon.width, icon.height], label: button.innerText.trim(),
        // OutlineRail can update the name before the button changes rows.
        named: /^Outcomes(?: and topics)?(?:,|$)/.test(button.getAttribute('aria-label')),
      } : null;
    };
    let tick;
    function watch() { frames.push(sample()); tick = requestAnimationFrame(watch); }
    requestAnimationFrame(watch);
    await new Promise(resume => {
      window.menuMove = {
        frames, resume,
        finish() {
          cancelAnimationFrame(tick);
          return { frames, settled: sample(), drawerName: document.getElementById('rail-open').getAttribute('aria-label') };
        },
      };
    });
    return load.apply(this, args);
  };
}

async function check({ origin, instance_id, actor }, topics, width, look, colorScheme) {
  const phone = width === 390;
  const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 900 }, hasTouch: phone, isMobile: phone, colorScheme });
  page.setDefaultTimeout(15000);
  page.on('pageerror', error => faults.push(error.message));
  await page.addInitScript(({ instance_id, actor, look }) => {
    sessionStorage.setItem('aim-next.outline-open.' + JSON.stringify([instance_id, actor]), JSON.stringify({ w1: true }));
    localStorage.setItem('theseus-look', look);
  }, { instance_id, actor, look });
  const ready = topic => page.locator('body[data-ready=true] #topic-title').filter({ hasText: topic.title }).waitFor();
  const ticks = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  await page.goto(origin + '/?topic=' + topics[0].id);
  await ready(topics[0]);
  assert.equal(await page.locator('html').getAttribute('data-look'), look);
  await page.evaluate(observeMoves);
  for (const topic of [topics[1], topics[0]]) {
    const name = [width, look, colorScheme, topic.title].join('-');
    if (phone) await page.locator('#rail-open').tap();
    const link = page.locator('#outline a[data-topic-id="' + topic.id + '"]').first();
    if (phone) await link.tap();
    else await link.click();
    await page.locator('html[data-topic-preview] body:not([data-ready]) .topic-preview[data-preview-topic="' + topic.id + '"]').waitFor();
    await ticks();
    assert.ok(await page.evaluate(() => window.menuMove.frames.length >= 2), name + ' painted before shell.load');
    await page.screenshot({ path: join(output, name + '-opening.png') });
    await page.evaluate(() => window.menuMove.resume());
    await ready(topic);
    await ticks();
    const { frames, settled, drawerName } = await page.evaluate(() => window.menuMove.finish());
    reports.push({ name, phone, frames, settled, drawerName });
    await page.screenshot({ path: join(output, name + '-settled.png') });
    console.log(name, frames.length, JSON.stringify(frames[0]), JSON.stringify(settled));
  }
  await page.close();
}

try {
  const { origin, actor, instance_id, agent } = await control({ method: 'ready' });
  const topics = ['Bay', 'Summit'].map((title, n) => ({ id: 't-' + String(n + 1).repeat(32), title, participants: [agent] }));
  const results = await control({ method: 'navigation_topics', topics });
  assert.ok(results.every(result => result.status === 'committed'));
  browser = await launcher.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const width of [390, 1280]) for (const look of ['paper', 'black']) for (const scheme of ['light', 'dark'])
    await check({ origin, actor, instance_id }, topics, width, look, scheme);
  assert.deepEqual(faults, []);
  for (const { name, phone, frames, settled, drawerName } of reports) {
    assert.ok(frames.length >= 3, name + ' includes the held opening frames');
    if (phone) {
      assert.ok(settled?.hit && settled.glyph === '☰' && settled.label === '☰', name);
      assert.deepEqual([settled.width, settled.height, settled.size, settled.radius], [44, 44, '22px', '50%'], name);
      assert.match(drawerName, /^Outcomes and topics/);
    } else assert.equal(settled, null, name);
    for (const frame of frames) assert.deepEqual(frame, settled, name + ' menu changed on screen');
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  const ended = await exit;
  await writeFile(join(output, 'frames.json'), JSON.stringify({ engine, reports, faults, ended }, null, 2));
  assert.deepEqual(ended, { code: 0, signal: null }, errors());
}
