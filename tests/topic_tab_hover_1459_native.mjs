// From the checkout under test, run node tests/topic_tab_hover_1459_native.mjs OUTPUT chromium|webkit
// with AIM_PLAYWRIGHT_CORE and, for Chromium, AIM_CHROME.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [output, engine] = process.argv.slice(2);
const { [engine]: browserType } = await import(process.env.AIM_PLAYWRIGHT_CORE);
await mkdir(output, { recursive: true });
const child = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/team_page.py', '--topic-agents-730']);
const fixture = fixtureControl(child);
const clear = 'rgba(0, 0, 0, 0)';
const report = { engine, frames: [], failures: [] };
let browser;

async function exercise(page, origin, look, colorScheme, width) {
  const phone = width === 390;
  const tabs = page.locator('.topic-header-tabs [role=tab]');
  const tab = name => page.getByRole('tab', { name: new RegExp('^' + name) });
  page.on('pageerror', e => report.failures.push(e.message));
  await page.addInitScript(value => localStorage.setItem('theseus-look', value), look);
  await page.goto(origin + '/?topic=t1');
  await tab('Knowledge').waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.dataset.look), look);
  assert.equal(await page.evaluate(() => innerWidth), width);

  async function check(action, selected, hovered = '') {
    const key = [look, colorScheme, width, action, hovered || selected].join('-');
    await tab(selected).and(page.locator('[aria-selected=true]')).waitFor();
    // Knowledge loads the count separately. Capture its final width in both builds.
    if (selected === 'Knowledge') await page.locator('.topic-knowledge-count').waitFor();
    if (hovered) {
      // Changing views can move the tab strip out from under the pointer.
      await tab(hovered).hover();
      await tab(hovered).and(page.locator(':hover')).waitFor();
    }
    const states = await tabs.evaluateAll(async elements => {
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      return elements.map(el => {
        const s = getComputedStyle(el), line = getComputedStyle(el, '::after');
        const box = el.getBoundingClientRect();
        const swatch = document.createElement('span').style;
        const token = name => {
          swatch.color = s.getPropertyValue(name);
          return swatch.color;
        };
        return { name: el.innerText.trim().split(/\s/)[0], selected: el.matches('[aria-selected=true]'),
          hover: el.matches(':hover'), focus: el.matches(':focus-visible'), color: s.color,
          ink: token('--ink'), muted: token('--muted'), accent: token('--accent'),
          background: s.backgroundColor, tap: s.webkitTapHighlightColor, outline: s.outlineStyle,
          outlineWidth: s.outlineWidth, outlineColor: s.outlineColor, size: [box.width, box.height],
          underline: line.content === 'none' ? null : [line.height, line.backgroundColor] };
      });
    });
    report.frames.push({ key, states });
    assert.deepEqual(states.map(s => s.name), ['Feed', 'Agents', 'Knowledge']);
    assert.deepEqual(states.filter(s => s.selected).map(s => s.name), [selected]);
    if (!phone) assert.deepEqual(states.filter(s => s.hover).map(s => s.name), hovered ? [hovered] : []);
    for (const s of states) {
      const expect = (ok, reason) => { if (!ok) report.failures.push(key + ' ' + s.name + ' ' + reason); };
      expect(s.background === clear, 'background');
      expect(s.selected ? s.underline?.[0] === '2px' && s.underline[1] === s.accent : !s.underline, 'underline');
      expect(s.color === (s.selected || s.hover ? s.ink : s.muted), 'text color');
      if (phone) {
        expect(s.tap === clear, 'tap highlight');
        expect(s.size.every(n => n >= 44), 'touch target');
      } else if (action === 'focus' && s.selected) {
        expect(s.focus && s.outline === 'solid' && s.outlineWidth === '2px' && s.outlineColor !== clear, 'focus ring');
      }
    }
    if (['hover', 'tap', 'focus'].includes(action)) await page.screenshot({ path: join(output, key + '.png') });
  }

  let selected = 'Feed';
  await check('base', selected);
  // Each tab must brighten while inactive, then keep its underline when selected.
  for (const name of ['Agents', 'Knowledge', 'Feed']) {
    if (phone) {
      await tab(name).tap();
      await check('tap', name);
    } else {
      await check('hover', selected, name);
      await tab(name).click();
      await check('selected', name, name);
      await page.mouse.move(1, 1);
      await check('leave', name);
    }
    selected = name;
  }
  if (!phone) {
    for (const name of ['Agents', 'Knowledge', 'Feed']) {
      await tab(selected).press('ArrowRight');
      await check('focus', name);
      selected = name;
    }
  }
}

try {
  const { origin } = await fixture.control({ method: 'ready' });
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const look of ['black', 'paper']) for (const colorScheme of ['light', 'dark']) for (const width of [1280, 390]) {
    const page = await browser.newPage({ viewport: { width, height: 844 }, hasTouch: width === 390,
      isMobile: width === 390, colorScheme, reducedMotion: 'reduce' });
    page.setDefaultTimeout(8000);
    try { await exercise(page, origin, look, colorScheme, width); }
    finally { await page.close(); }
  }
  assert.deepEqual(report.failures, []);
} finally {
  await browser?.close();
  child.stdin.end();
  report.fixture = await fixture.exit;
  await writeFile(join(output, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  assert.deepEqual(report.fixture, { code: 0, signal: null }, fixture.errors());
}
