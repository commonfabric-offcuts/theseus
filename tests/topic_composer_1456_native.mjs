// Run from each checkout with an evidence directory, chromium|webkit and control|src.
// A single topic and a real draft exercise both the empty and populated recipient chip.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [output, engine, side = 'src'] = process.argv.slice(2);
assert.ok(output && ['chromium', 'webkit'].includes(engine) && ['control', 'src'].includes(side));
const build = pencilBuild(['sheet-dense.css', 'write-touch.css', 'aim.css']);
const driver = await import(process.env.AIM_PLAYWRIGHT_CORE);
await mkdir(output, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const results = {};
let browser;

function measure(node) {
  const find = selector => node.querySelector(selector);
  const box = el => {
    const { left, top, right, bottom, width, height } = el.getBoundingClientRect();
    return { left, top, right, bottom, width, height };
  };
  const root = document.documentElement, send = find('#inline-send');
  const label = find('.who-chip-name:not(:empty)') || find('.who-chip-action');
  const sendBox = box(send);
  const to = find('#inline-writing-to'), words = to.querySelector('.to-note-words');
  const showTo = !!words && to.getClientRects().length > 0 && getComputedStyle(words).position !== 'absolute';
  const ruler = document.createElement('canvas').getContext('2d');
  ruler.font = getComputedStyle(to).font;
  const minTo = ruler.measureText(to.textContent.split(' ')[0] + '…').width;
  return {
    viewport: root.clientWidth, page: root.scrollWidth, overflow: node.scrollWidth - node.clientWidth,
    composer: box(node), modes: box(find('#inline-kind')), audience: box(find('#inline-who-chip')),
    text: find('#inline-who-chip').textContent, name: find('.who-chip-name').textContent,
    label: label.textContent, labelWidth: label.clientWidth, labelNeeded: label.scrollWidth,
    status: box(find('.save-status')), saved: find('#inline-save-state').dataset.save,
    design: box(find('#inline-design')), send: sendBox, field: box(find('#inline-writing-body')),
    touch: matchMedia('(pointer: coarse)').matches,
    showTo, minTo, toWidth: to.clientWidth, toText: to.textContent,
    columns: getComputedStyle(node).gridTemplateColumns,
    rightHit: send.contains(document.elementFromPoint(sendBox.right - 5, sendBox.top + sendBox.height / 2)),
  };
}

// Probe a warning without changing the draft or inducing a network failure.
function warningFits(node) {
  const original = node.querySelector('#inline-save-state');
  const warning = original.cloneNode(false);
  warning.dataset.save = 'attention';
  warning.textContent = 'Could not save this draft';
  original.replaceWith(warning);
  try {
    const rect = warning.getBoundingClientRect();
    const controls = ['#inline-who-chip', '#inline-send', '#inline-design', '#inline-writing-body'];
    return node.scrollWidth === node.clientWidth && warning.clientWidth > 0 &&
      warning.scrollWidth === warning.clientWidth && warning.scrollHeight === warning.clientHeight &&
      controls.every(id => {
        const other = node.querySelector(id).getBoundingClientRect();
        return rect.top >= other.bottom || rect.bottom <= other.top || rect.left >= other.right || rect.right <= other.left;
      });
  } finally { warning.replaceWith(original); }
}

try {
  const { origin, agent } = await control({ method: 'ready' });
  await control({ method: 'actor_name', actor_id: agent, name: 'Lin' });
  browser = await driver[engine].launch({ executablePath: engine === 'chromium' ? process.env.AIM_CHROME : process.env.AIM_WEBKIT });
  for (const touch of [true, false]) for (const look of ['black', 'paper']) {
    const variant = (touch ? 'touch' : 'mouse') + '-' + look;
    const widths = [touch ? 768 : 820, 760, 761, 800, touch ? 820 : 768, 860, 900, 930, 931, 940,
      960, 980, 1024, 1100, 1152, 1200, 1280];
    const topic = 'route-' + variant;
    const [made] = await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Trail conditions', participants: [agent] }] });
    assert.equal(made.status, 'committed');
    const context = await browser.newContext({ hasTouch: touch, isMobile: touch, reducedMotion: 'reduce',
      viewport: { width: widths[0], height: touch ? 1024 : 900 }, colorScheme: look === 'paper' ? 'light' : 'dark' });
    await context.addInitScript(value => localStorage.setItem('theseus-look', value), look);
    const page = await context.newPage();
    page.setDefaultTimeout(7000);
    const faults = [];
    // As in pencil_header_fit_962_native, WebKit may defer an observation during resize.
    // Report it and require the layout to settle before taking any measurements.
    let resizing = false;
    page.on('pageerror', error => {
      if (engine === 'webkit' && resizing && error.message === 'ResizeObserver loop completed with undelivered notifications.') {
        console.log(variant, resizing, error.message);
        return;
      }
      faults.push(error.message);
    });
    const composer = page.locator('#inline-composer'), field = composer.locator('#inline-writing-body');
    try {
      await page.goto(origin + '/?topic=' + topic);
      await page.locator('html:not([data-rails-reading]) body[data-ready=true]').waitFor();
      await field.waitFor();
      await page.evaluate(() => document.fonts.ready);
      await verifyPencilBuild(page, build);
      assert.equal(await page.locator('html').getAttribute('data-look'), look);
      for (const [state, message] of [['rest', ''], ['typing', 'The lower trail is clear.'], ['named', '@' + agent + ' Can we open the trail?']]) {
        if (message) {
          await field.fill(message);
          await composer.locator('#inline-save-state[data-save=saved]').waitFor({ state: 'attached' });
        }
        for (const width of widths) {
          resizing = width;
          await page.setViewportSize({ width, height: touch ? 1024 : 900 });
          await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
          resizing = false;
          const key = [variant, state, width].join('-');
          const m = results[key] = await composer.evaluate(measure);
          console.log(key, 'page', m.page, 'composer', m.composer.width, 'edge', m.composer.right,
            'send', m.send.right, 'audience', m.text, m.labelWidth, m.labelNeeded, m.saved);
          if (width === widths[0] || width === 1280) await page.screenshot({ path: join(output, key + '.png') });
          assert.equal(m.viewport, width);
          assert.equal(m.touch, touch);
          assert.equal(m.name.trim(), state === 'named' ? 'Lin' : '');
          assert.equal(m.label.trim(), state === 'named' ? 'Lin' : 'Everyone here', key);
          if (message) assert.equal(m.saved, 'saved', key);
          assert.ok(m.modes.width && m.send.width && m.field.width);
          if (state === 'typing' && width > 760) m.warningFits = await composer.evaluate(warningFits);
          if (side === 'control') continue;
          if (state === 'typing' && width > 760) assert.ok(m.warningFits, key + ' save warning');
          assert.equal(m.page, width, key);
          assert.equal(m.overflow, 0, key);
          for (const part of ['modes', 'audience', 'status', 'design', 'send', 'field']) {
            const rect = m[part];
            if (!rect.width && (part === 'status' || part === 'design')) continue;
            assert.ok(rect.left >= m.composer.left && rect.right <= m.composer.right &&
              rect.top >= m.composer.top && rect.bottom <= m.composer.bottom, key + ' ' + part);
          }
          assert.ok(m.rightHit, key);
          if (touch) assert.ok(m.send.height >= 44 && m.send.width >= 44, key);
          assert.ok(m.labelWidth >= m.labelNeeded && m.labelWidth > 0, key);
          if (m.showTo) assert.ok(m.toWidth >= m.minTo, key + ' ' + m.toText);
          if (width > 760 && width <= 900) assert.ok(m.modes.bottom <= m.send.top, key);
          if (width === 1280) assert.ok(m.modes.bottom > m.send.top && m.modes.top < m.send.bottom, key);
        }
      }
      assert.deepEqual(faults, []);
    } catch (error) {
      await page.screenshot({ path: join(output, variant + '-failure.png') });
      console.error(variant, faults, JSON.stringify(await composer.evaluate(measure)));
      throw error;
    } finally { await context.close(); }
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  const status = await exit;
  await writeFile(join(output, 'results.json'), JSON.stringify(results, null, 2));
  assert.deepEqual(status, { code: 0, signal: null }, errors());
}
