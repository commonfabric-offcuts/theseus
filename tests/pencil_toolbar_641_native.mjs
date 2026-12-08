import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const { webkit } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const [evidence] = process.argv.slice(2);
await mkdir(evidence, { recursive: true });
const child = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/ui_http.py', '--freshness']);
const fixture = fixtureControl(child);
let browser;
try {
  const { origin } = await fixture.control({ method: 'ready' });
  const created = await fixture.control({
    method: 'team_outcome', operation_id: 'pencil-toolbar-641', workspace_id: 'pencil-toolbar-641',
    title: 'Empty Pencil fixture',
  });
  assert.equal(created.status, 'committed');
  browser = await webkit.launch();
  const context = await browser.newContext({ viewport: { width: 402, height: 874 }, isMobile: true, hasTouch: true });
  await context.addInitScript(() => {
    const native = window.visualViewport;
    const viewport = new EventTarget();
    let height;
    Object.defineProperties(viewport, {
      height: { get: () => height ?? native.height },
      width: { get: () => native.width },
      offsetTop: { get: () => native.offsetTop },
      offsetLeft: { get: () => native.offsetLeft },
      scale: { get: () => native.scale },
    });
    Object.defineProperty(window, 'visualViewport', { value: viewport });
    window.resizeToolbarFixture = next => {
      height = next;
      viewport.dispatchEvent(new Event('resize'));
    };
    const scroll = window.scrollBy.bind(window);
    window.pencilToolbarMoves = [];
    window.scrollBy = options => {
      if (options?.top) window.pencilToolbarMoves.push(options.top);
      scroll(options);
    };
  });
  const page = await context.newPage();
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.goto(origin + '/?topic=' + encodeURIComponent(created.result.conversation_id));
  await page.locator('body[data-ready=true]').waitFor();
  const dialog = page.locator('#new-message-sheet');
  const field = dialog.locator('#inline-writing-body');
  const send = dialog.locator('#inline-send');
  assert.equal(await dialog.evaluate(element => element.open), false);
  await page.evaluate(() => window.resizeToolbarFixture(874));
  await field.tap();
  await page.evaluate(() => {
    // Simulate the room iOS keeps scrollable below a page when the keyboard is up.
    document.body.style.paddingBottom = '394px';
    window.resizeToolbarFixture(430);
  });
  const settle = () => page.evaluate(() => new Promise(resolve => {
    requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  }));
  await settle();
  const initial = await page.evaluate(() => {
    window.pencilToolbarMoves.length = 0;
    const field = document.querySelector('#inline-writing-body');
    return { y: scrollY, fieldHeight: field.getBoundingClientRect().height };
  });
  const samples = [];
  const input = 'typing steady ';
  for (const [index, key] of Array.from(input).entries()) {
    const visible = index % 2 ? 430 : 480;
    await page.evaluate(height => window.resizeToolbarFixture(height), visible);
    await page.keyboard.insertText(key);
    await page.waitForTimeout(150);
    await settle();
    samples.push(await send.evaluate(element => ({
      y: scrollY, sendBottom: element.getBoundingClientRect().bottom,
      visible: visualViewport.height + visualViewport.offsetTop,
    })));
  }
  const finished = await field.evaluate(element => ({
    value: element.value, fieldHeight: element.getBoundingClientRect().height,
    focused: document.activeElement === element, moves: window.pencilToolbarMoves,
  }));
  const movements = samples.map((row, i) => row.y - (samples[i - 1]?.y ?? initial.y)).filter(Boolean);
  const reversals = movements.slice(1).filter((move, i) => Math.sign(move) !== Math.sign(movements[i])).length;
  const range = Math.max(...samples.map(row => row.y), initial.y) - Math.min(...samples.map(row => row.y), initial.y);
  await writeFile(join(evidence, 'result.json'), JSON.stringify({ initial, samples, finished, reversals, range, pageErrors }, null, 2));
  assert.equal(finished.value, input);
  assert.equal(finished.focused, true);
  assert.deepEqual(pageErrors, []);
  assert.equal(reversals, 0, 'toolbar changes should not reverse the page scroll');
  assert.ok(range <= Math.max(0, finished.fieldHeight - initial.fieldHeight) + 4, 'page moves only as the field grows');
  assert.ok(samples.every(row => row.sendBottom <= row.visible + 1), 'Send stays above the simulated keyboard');
} finally {
  await browser?.close();
  child.stdin.end();
  assert.deepEqual(await fixture.exit, { code: 0, signal: null }, fixture.errors());
}
