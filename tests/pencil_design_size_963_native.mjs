import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const { chromium, webkit } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const [output, only] = process.argv.slice(2);
await mkdir(output, { recursive: true });
const child = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(child);
const closeEnough = (actual, expected, label) =>
  assert.ok(Math.abs(actual - expected) <= .5, `${label}: ${actual} ≠ ${expected}`);
const cases = [1280, 390].flatMap(width => ['black', 'paper'].map(look => ({ width, look })));
cases.push({ width: 320, look: 'paper' });
const failures = [];

try {
  const { origin } = await control({ method: 'ready' });
  for (const { width, look } of cases) {
    const key = `${width}-${look}`;
    if (only && key !== only) continue;
    const phone = width <= 760;
    const topic = 'design-size-' + key;
    await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Design sizing' }] });
    const browser = await (phone ? webkit : chromium).launch(phone ? {} : {
      executablePath: process.env.AIM_CHROME_FOR_TESTING,
    });
    const page = await browser.newPage({ viewport: { width, height: 920 },
      isMobile: phone, hasTouch: phone, colorScheme: look === 'black' ? 'dark' : 'light', reducedMotion: 'reduce' });
    const faults = [];
    page.on('pageerror', error => faults.push(error.message));
    page.setDefaultTimeout(7000);
    await page.addInitScript(value => localStorage.setItem('theseus-look', value), look);
    const sheet = page.locator('#new-message-sheet');
    const composer = sheet.locator('#inline-composer');
    const actions = composer.locator('.compose-actions');
    const design = composer.locator('#inline-design');
    const field = composer.locator('#inline-writing-body');
    const panel = composer.locator('#inline-design-options');
    const press = control => phone ? control.tap() : control.click();
    const geometry = () => composer.evaluate(root => {
      const rect = node => node.getBoundingClientRect().toJSON();
      const button = id => {
        const element = root.querySelector(id), style = getComputedStyle(element);
        return { ...rect(element), fontSize: parseFloat(style.fontSize), weight: Number(style.fontWeight),
          border: parseFloat(style.borderTopWidth), color: style.color, borderColor: style.borderTopColor };
      };
      return { design: button('#inline-design'), send: button('#inline-send'),
        actions: rect(root.querySelector('.compose-actions')), plus: rect(root.querySelector('#inline-plus-button')),
        composer: rect(root), scrollWidth: document.documentElement.scrollWidth };
    });
    const capture = (surface, value) => surface.screenshot({ path: join(output, key + '-' + value + '.png') });
    try {
      await page.goto(origin + '/?topic=' + topic);
      await page.locator('body[data-ready=true]').waitFor();
      assert.equal(await page.locator('html').getAttribute('data-look'), look);
      await press(page.locator('#new-message'));
      await page.locator('#new-message-sheet[open]').waitFor();
      await field.fill('A title and a short paragraph for the Design preview.');
      assert.equal(await design.getAttribute('aria-pressed'), 'false');
      const sheetOff = await geometry();
      await capture(sheet, 'sheet-off');
      await capture(actions, 'sheet-actions-off');
      await press(design);
      await panel.waitFor();
      const sheetOn = await geometry();
      await capture(sheet, 'sheet-on');
      await capture(actions, 'sheet-actions-on');
      await press(design);
      await panel.waitFor({ state: 'hidden' });
      const sheetRestored = await geometry();
      await press(sheet.locator('#new-message-close'));
      await page.locator('#new-message-sheet[open]').waitFor({ state: 'hidden' });
      await design.and(page.locator('[aria-label="Design this message"]')).waitFor();
      const inlineOff = await geometry();
      await capture(composer, 'inline-off');
      await press(design);
      await panel.waitFor();
      const inlineOn = await geometry();
      await capture(composer, 'inline-on');
      await writeFile(join(output, key + '.json'),
        JSON.stringify({ sheetOff, sheetOn, sheetRestored, inlineOff, inlineOn }, null, 2));

      for (const [state, { design, send, actions }] of [['off', sheetOff], ['on', sheetOn]]) {
        closeEnough(design.height, send.height, key + ' sheet ' + state + ' Design and Send heights');
        closeEnough(send.left - design.right, 8, key + ' sheet ' + state + ' gap before Send');
        closeEnough(design.fontSize, send.fontSize, key + ' sheet ' + state + ' font size');
        assert.equal(design.weight, 500, key + ' Design has a quiet weight');
        // The preview reflows the sheet. The controls keep their position within the action row.
        closeEnough(actions.right - send.right, 0, key + ' Send stays at the end of the sheet action row');
        closeEnough(design.top, send.top, key + ' Design and Send share a baseline');
      }
      closeEnough(sheetOff.design.border, 1, key + ' sheet hairline when off');
      closeEnough(sheetOn.design.border, 2, key + ' sheet accent border when on');
      assert.equal(sheetOn.design.color, sheetOn.design.borderColor);
      closeEnough(sheetOff.send.right, sheetRestored.send.right, key + ' restoring the same sheet layout keeps Send in place');
      closeEnough(sheetOff.send.bottom, sheetRestored.send.bottom, key + ' restoring the sheet keeps Send at the same height');
      for (const [state, { design, send, plus, composer }] of [['off', inlineOff], ['on', inlineOn]]) {
        closeEnough(design.width, design.height, key + ' inline ' + state + ' square icon');
        closeEnough(design.height, send.height, key + ' inline ' + state + ' icon uses Send height');
        closeEnough(send.left - design.right, 8, key + ' inline Design sits immediately before Send');
        closeEnough(design.top, send.top, key + ' inline Design and Send share a row');
        assert.ok(plus.top >= design.bottom - 1, key + ' the attachment control stays by the field');
        assert.ok(design.left >= composer.left && design.right <= composer.right, key + ' inline Design fits');
      }
      closeEnough(inlineOff.send.left, inlineOn.send.left, key + ' inline Send keeps its horizontal position');
      closeEnough(inlineOff.send.top, inlineOn.send.top, key + ' inline Send keeps its vertical position');
      assert.deepEqual(faults, []);
      console.log(key + ' passed');
    } catch (error) {
      failures.push(error);
      await page.screenshot({ path: join(output, key + '-failure.png') }).catch(() => {});
    } finally {
      await browser.close();
    }
  }
} finally {
  child.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null }, errors());
}
for (const error of failures) console.error(error);
if (failures.length) process.exitCode = 1;
