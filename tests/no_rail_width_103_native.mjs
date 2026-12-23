import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const { chromium } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const evidence = process.argv[2], baseline = process.argv.includes('--baseline');
const width = 1440, height = 900, draggedWidth = 360;
const modes = [['compact', 264], ['roomy', 288], ['dragged', draggedWidth]];
const note = 'no-rail-width-103';
const imageOperation = 'no-rail-image-103';
await mkdir(evidence, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness']);
const { control, exit, errors } = fixtureControl(fixture);
const observations = [];
let browser;

function geometry() {
  const layout = document.querySelector('.workspace-layout');
  const main = document.querySelector('#main');
  const rail = document.querySelector('#rail');
  const things = document.querySelector('#things');
  const handle = document.querySelector('.rail-resize');
  const box = node => {
    const bounds = node.getBoundingClientRect();
    return { x: bounds.x, width: bounds.width };
  };
  const root = document.documentElement;
  return {
    viewport: innerWidth, scrollWidth: root.scrollWidth, finePointer: matchMedia('(pointer:fine)').matches,
    roomy: root.hasAttribute('data-rail-roomy'), dragged: parseFloat(root.style.getPropertyValue('--rail-w')) || null,
    columns: getComputedStyle(layout).gridTemplateColumns.split(' ').map(value => parseFloat(value)),
    layout: box(layout), main: box(main), maxMain: parseFloat(getComputedStyle(main).maxWidth),
    rail: { ...box(rail), hidden: rail.hidden }, things: box(things), handle: box(handle),
  };
}

const near = (actual, wanted, label) => assert.ok(Math.abs(actual - wanted) <= 1, label + ': ' + actual + ' vs. ' + wanted);

async function open(page, origin, route, selector) {
  await page.goto(origin + route);
  await page.locator('body[data-ready=true]').waitFor();
  await page.locator(selector).first().waitFor();
}

async function drag(page) {
  const handle = await page.getByRole('separator', { name: 'Rail width' }).boundingBox();
  assert.ok(handle);
  await page.mouse.move(handle.x + handle.width / 2, 100);
  await page.mouse.down();
  await page.mouse.move(draggedWidth, 100, { steps: 8 });
  await page.mouse.up();
  await page.waitForFunction(value => document.documentElement.style.getPropertyValue('--rail-w') === value + 'px', draggedWidth);
  await page.mouse.move(width - 1, height - 1);
}

try {
  const { origin, agent, actor } = await control({ method: 'ready' });
  const image = await control({ method: 'agent_message', operation_id: imageOperation, sender: agent, source: 'topic',
    body: 'A desktop image width fixture.', addressees: [actor], divergence_reason: 'Independent image width fixture',
    attachments: [{ name: 'Coastal survey image.png', png: [880, 520] }] });
  assert.equal(image.status, 'committed');
  const page = await control({ method: 'agent_page', operation_id: 'create-' + note, item_id: note, topic_id: 't1',
    title: 'Coastal survey notes', body: 'A field notebook for the survey.\n\n## North trail\n\nRecord the high-water marks.\n\n## Estuary\n\nPhotograph the rock pools.\n\n## South ridge\n\nCompare the trail markers.\n' });
  if (page.status) assert.equal(page.status, 'committed');
  browser = await chromium.launch({ executablePath: process.env.AIM_CHROME, headless: true });
  const surfaces = [
    ['health', '/?health', '#health-page .health-top'],
    ['image', '/?image=' + imageOperation + '-media-0&message=' + image.result.message_id, '#image-page img'],
    ['deck', '/?cards=' + note, '#deck-page .deck-card'],
  ];
  for (const colorScheme of ['light', 'dark']) {
    const context = await browser.newContext({ viewport: { width, height }, colorScheme });
    try {
      const page = await context.newPage();
      const faults = [];
      page.setDefaultTimeout(10000);
      page.on('pageerror', error => faults.push(error.message));
      for (const [mode, railWidth] of modes) {
        await open(page, origin, '/?topic=t1', '#messages .message-card');
        if (mode === 'dragged') await drag(page);
        else await page.getByRole('button', { name: mode === 'compact' ? 'Compact' : 'Roomy', exact: true }).click();
        const topic = await page.evaluate(geometry);
        assert.equal(topic.finePointer, true);
        assert.equal(topic.viewport, width);
        assert.equal(topic.rail.hidden, false);
        assert.equal(topic.roomy, mode !== 'compact');
        assert.equal(topic.dragged, mode === 'dragged' ? draggedWidth : null);
        assert.equal(topic.columns.length, 3);
        near(topic.rail.width, railWidth, 'topic rail');
        near(topic.main.x, topic.layout.x + railWidth, 'topic main starts after rail');
        near(topic.columns[2], 20.2 * 16, 'topic right rail track');
        near(topic.things.x, topic.main.x + topic.main.width, 'topic rail meets the Feed');
        near(topic.main.width, topic.layout.width - railWidth - topic.columns[2], 'topic main width');
        near(topic.scrollWidth, topic.viewport, 'topic has no horizontal overflow');
        observations.push({ surface: 'topic', mode, colorScheme, ...topic });
        await page.screenshot({ path: join(evidence, colorScheme + '-' + mode + '-topic.png'), animations: 'disabled' });

        for (const [surface, route, selector] of surfaces) {
          await open(page, origin, route, selector);
          if (surface === 'image') await page.locator(selector).evaluate(img => img.decode());
          const layout = await page.evaluate(geometry);
          observations.push({ surface, mode, colorScheme, ...layout });
          assert.equal(layout.rail.hidden, true);
          assert.equal(layout.roomy, topic.roomy);
          assert.equal(layout.dragged, topic.dragged);
          near(layout.rail.width, 0, surface + ' hidden rail');
          near(layout.handle.width, 0, surface + ' hidden rail resize handle');
          const left = layout.main.x - layout.layout.x;
          if (baseline) near(left, 0, surface + ' reproduces the left-aligned main');
          else {
            const right = layout.layout.width - left - layout.main.width;
            near(left, 120, surface + ' left margin');
            near(right, 120, surface + ' right margin');
          }
          if (!baseline || mode === 'roomy') {
            assert.equal(layout.columns.length, 1, JSON.stringify({ surface, mode, layout }));
            near(layout.columns[0], layout.layout.width, surface + ' uses the full grid column');
            near(layout.main.width, Math.min(layout.layout.width, layout.maxMain), surface + ' keeps its normal main width');
            near(layout.scrollWidth, layout.viewport, surface + ' has no horizontal overflow');
          } else {
            assert.equal(layout.columns.length, 2, JSON.stringify({ surface, mode, layout }));
            near(layout.main.width, railWidth, surface + ' reproduces the rail-sized main');
          }
          await page.screenshot({ path: join(evidence, colorScheme + '-' + mode + '-' + surface + '.png'), animations: 'disabled' });
        }
      }
      assert.deepEqual(faults, []);
    } finally { await context.close(); }
  }
} finally {
  if (browser) await browser.close();
  fixture.stdin.end();
  const fixtureExit = await exit;
  await writeFile(join(evidence, 'observations.json'), JSON.stringify({ observations, fixtureExit, errors: errors(), browserClosed: !browser?.isConnected() }, null, 2));
  assert.deepEqual(fixtureExit, { code: 0, signal: null });
}
