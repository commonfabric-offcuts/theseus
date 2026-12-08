import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [output] = process.argv.slice(2);
assert.ok(output);
await mkdir(output, { recursive: true });
const { chromium } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const report = { head: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(), cases: [] };
const headerSelector = '#messages > .reply-stack .stack-head-card > .stack-head';
const quiet = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));

let browser;
try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  browser = await chromium.launch({ executablePath: process.env.AIM_CHROME });
  for (const scenario of ['stationary', 'rail', 'after-move']) {
    const topic = 'wheel-215-' + scenario;
    const moves = scenario === 'after-move', initial = moves ? topic + '-initial' : topic;
    const topics = moves ? [initial, topic] : [topic];
    await control({ method: 'navigation_topics', topics: topics.map(id => ({ id, title: id })) });
    const roots = new Map();
    for (const id of topics) for (let index = 0; index < 3; index++) {
      const opening = await control({ method: 'agent_message', operation_id: id + '-root-' + index, sender: 'person',
        whole_topic: true, topic_id: id, body: 'Planting notes ' + (index + 1) });
      assert.equal(opening.status, 'committed');
      if (index === 0) roots.set(id, opening.result.message_id);
      const reply = await control({ method: 'agent_message', operation_id: id + '-reply-' + index, sender: agent,
        join: true, topic_id: id, reply_to: opening.result.message_id, reply_without_quote: 'Independent wheel fixture.',
        addressees: [actor], read: true, body: 'The garden plan for row ' + (index + 1) });
      assert.equal(reply.status, 'committed');
    }
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce' });
    const row = { scenario, archives: [], wheels: [] };
    report.cases.push(row);
    try {
      const page = await context.newPage(), faults = [];
      page.setDefaultTimeout(7000);
      page.on('pageerror', error => faults.push(error.message));
      page.on('request', request => {
        if (!request.url().endsWith('/api/command')) return;
        const data = request.postDataJSON();
        if (data?.kind === 'stack.aside') row.archives.push(data.target.message_id);
      });
      await page.addInitScript(() => {
        window.wheelSamples215 = [];
        document.addEventListener('wheel', event => {
          window.wheelSamples215.push({ event, rail: Boolean(event.target.closest('.rail')),
            stack: event.target.closest('.reply-stack')?.dataset.stack ?? null });
        }, { capture: true, passive: true });
      });
      await page.goto(origin + '/?topic=' + initial);
      await page.locator('body[data-ready=true]').waitFor();
      const heads = page.locator(headerSelector);
      await heads.nth(2).waitFor();
      const rootId = locator => locator.evaluate(node => node.closest('.reply-stack').dataset.stack);
      const point = async locator => {
        await locator.scrollIntoViewIfNeeded();
        const { x, y, width, height } = await locator.boundingBox();
        return { x: x + Math.min(100, width / 2), y: y + height / 2 };
      };
      const cdp = await context.newCDPSession(page);
      const base = await page.evaluate(() => performance.timeOrigin + performance.now());
      const wheel = async (where, at, deltaX, deltaY = 0) => {
        await cdp.send('Input.dispatchMouseEvent', {
          type: 'mouseWheel', ...where, deltaX, deltaY, timestamp: (base + at) / 1000,
        });
        await page.waitForFunction(count => window.wheelSamples215.length === count, row.wheels.length + 1);
        const sample = await page.evaluate(() => {
          const { event, rail, stack } = window.wheelSamples215.at(-1);
          return { rail, stack, at: event.timeStamp, deltaX: event.deltaX, deltaY: event.deltaY, prevented: event.defaultPrevented };
        });
        row.wheels.push(sample);
        return sample;
      };
      const archive = async (where, at, id) => {
        const reply = page.waitForResponse(r => r.url().endsWith('/api/command') &&
          r.request().postDataJSON()?.kind === 'stack.aside');
        const sample = await wheel(where, at, -95);
        assert.equal(sample.stack, id);
        const receipt = await (await reply).json();
        assert.equal(receipt.status, 'committed');
        assert.deepEqual(row.archives.at(-1), id);
      };
      if (moves) {
        row.initialArchive = await rootId(heads.first());
        await archive(await point(heads.first()), 0, row.initialArchive);
        const originBefore = await page.evaluate(() => performance.timeOrigin);
        const disclosure = page.locator('#outline .ol-disclosure').first();
        if (await disclosure.getAttribute('aria-expanded') === 'false') await disclosure.click();
        await page.locator(`#outline a[data-topic-id="${topic}"]`).click();
        await page.waitForURL(url => url.searchParams.get('topic') === topic);
        await page.locator(`#messages > .reply-stack[data-stack="${roots.get(topic)}"] .stack-head-card > .stack-head`).waitFor();
        await heads.nth(2).waitFor();
        assert.equal(await page.evaluate(() => performance.timeOrigin), originBefore, 'the Outline click moved in place');
        row.movedInPlace = true;
      }
      const first = await rootId(heads.first()), next = await rootId(heads.nth(1));
      const position = await point(heads.first()), rail = await point(page.locator('#outline'));
      const atStart = moves ? 1000 : 0, firstSample = row.wheels.length;
      const firstGesture = [...row.archives, first];
      await archive(position, atStart, first);
      await page.waitForFunction(({ x, y, next }) => document.elementFromPoint(x, y)?.closest('.stack-head')
        ?.closest('.reply-stack')?.dataset.stack === next, { ...position, next });
      const crossesRail = scenario !== 'stationary';
      const steps = crossesRail ? [60, 120, 180, 240] : [];
      for (const at of steps) {
        const sample = await wheel(rail, atStart + at, at === 120 ? 0 : -14, at === 120 ? 32 : 0);
        assert.equal(sample.rail, true);
        assert.equal(sample.prevented, false, 'rail scrolling is left to the browser');
      }
      const tail = atStart + (crossesRail ? 300 : 60);
      for (const [index, deltaX] of [-96, -24, -9, -3].entries()) {
        const sample = await wheel(position, tail + 16 * index, deltaX);
        assert.equal(sample.stack, next);
        assert.equal(sample.prevented, true);
        assert.deepEqual(row.archives, firstGesture, 'the same stream archives only one dossier');
      }
      await quiet(page);
      assert.deepEqual(row.archives, firstGesture, 'the same stream archives only one dossier');
      const vertical = await wheel(position, tail + 80, 0, 48);
      assert.equal(vertical.prevented, false, 'vertical feed scrolling is left to the browser');
      const stream = row.wheels.slice(firstSample);
      assert.ok(stream.slice(1).every((sample, index) => sample.at - stream[index].at < 250));
      if (crossesRail) assert.ok(stream[5].at - stream[0].at >= 250, 'the old feed-only guard sees a false gap');
      await archive(await point(heads.first()), tail + 380, next);
      assert.deepEqual(row.archives, [...firstGesture, next], 'a separate swipe archives the next dossier');
      assert.deepEqual(faults, []);
      await cdp.detach();
      console.log('PASS', scenario);
    } finally {
      await context.close();
    }
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  report.fixtureExit = await exit;
  report.fixtureErrors = errors();
  await writeFile(join(output, 'dossier-wheel-checks.json'), JSON.stringify(report, null, 2) + '\n');
}
assert.equal(report.cases.length, 3);
assert.deepEqual(report.fixtureExit, { code: 0, signal: null });
assert.equal(report.fixtureErrors, '');
