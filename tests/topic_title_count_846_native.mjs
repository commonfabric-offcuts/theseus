import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [output, name] = process.argv.slice(2);
assert.ok(output && ['chromium', 'webkit'].includes(name), 'provide an evidence directory and browser engine');
const engine = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE)[name];
const browser = await engine.launch(name === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
const child = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/team_page.py']);
const { control, exit, errors } = fixtureControl(child);
const results = [];
await mkdir(output, { recursive: true });

function measureTitleRow() {
  const title = document.querySelector('#topic-title');
  const count = document.querySelector('#open-dossiers-count');
  const titleBox = title.getBoundingClientRect(), chip = count.getBoundingClientRect();
  function visibleTextBaselines(node) {
    const box = node.getBoundingClientRect();
    const computed = getComputedStyle(node);
    const reference = document.createElement('span');
    reference.style.cssText = 'position:fixed;top:0;left:-10000px;white-space:nowrap';
    for (const property of ['fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'lineHeight'])
      reference.style[property] = computed[property];
    const mark = document.createElement('span');
    mark.style.cssText = 'display:inline-block;width:0;height:0;vertical-align:baseline';
    const sample = document.createTextNode('Hg');
    reference.append(sample, mark);
    document.body.append(reference);
    const range = document.createRange();
    range.selectNode(sample);
    // The text range has the font box's top. A zero-height inline box identifies its baseline.
    const ascent = mark.getBoundingClientRect().top - range.getBoundingClientRect().top;
    reference.remove();
    const lines = new Set();
    const text = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
    while (text.nextNode()) {
      range.selectNodeContents(text.currentNode);
      for (const rect of range.getClientRects()) {
        const middle = rect.top + rect.height / 2;
        if (rect.width > 0 && middle > box.top && middle < box.bottom) lines.add(rect.top + ascent);
      }
    }
    return [...lines].sort((a, b) => a - b);
  }
  const titleLines = visibleTextBaselines(title);
  const countLines = visibleTextBaselines(count);
  const target = getComputedStyle(count, '::after');
  const targetWidth = parseFloat(target.width), targetHeight = parseFloat(target.height);
  const centerX = chip.x + chip.width / 2, centerY = chip.y + chip.height / 2;
  const x = Math.round(chip.x + chip.width / 2);
  const y = Math.round(chip.y + chip.height / 2 + 20);
  const overlaps = selector => [...document.querySelectorAll(selector)].some(node => {
    const box = node.getBoundingClientRect();
    return box.width > 0 && box.height > 0 && getComputedStyle(node).visibility === 'visible' &&
      box.left < centerX + targetWidth / 2 && box.right > centerX - targetWidth / 2 &&
      box.top < centerY + targetHeight / 2 && box.bottom > centerY - targetHeight / 2;
  });
  return {
    titleLines, countLines, renderedTitleLength: title.textContent.length,
    titleBox: { width: titleBox.width, right: titleBox.right },
    chip: { width: chip.width, height: chip.height, left: chip.left, top: chip.top },
    hit: { x, y, height: targetHeight, width: targetWidth,
      owner: document.elementFromPoint(x, y)?.closest('button')?.id,
      atPoint: document.elementsFromPoint(x, y).slice(0, 4).map(node => node.id || node.className || node.tagName),
      overlapsPencil: overlaps('#topic-title-rename'),
      overlapsRoster: overlaps('.topic-header-roster button'),
    },
    clamp: getComputedStyle(title).webkitLineClamp, pageWidth: document.documentElement.scrollWidth,
  };
}

try {
  const { origin } = await control({ method: 'ready' });
  await control({ method: 'desktop-topic-header' });
  for (const width of [390, 1280]) {
    const phone = width === 390;
    const page = await browser.newPage({ viewport: { width, height: 870 }, hasTouch: phone, isMobile: phone,
      reducedMotion: 'reduce', deviceScaleFactor: 1 });
    page.setDefaultTimeout(10000);
    try {
      await page.addInitScript(() => {
        localStorage.setItem('theseus-look', 'paper');
        localStorage.setItem('theseus-type', 'editorial');
      });
      await page.goto(origin + '/?topic=t1');
      await page.locator('body[data-ready=true]').waitFor();
      const chip = page.locator('#open-dossiers-count');
      await chip.waitFor();
      await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
      await page.waitForFunction(() => window.scrollY === 0 &&
        document.querySelector('.topic-header-bar:not([data-pinned])'));
      await page.evaluate(() => document.fonts.ready);
      const layout = await page.evaluate(measureTitleRow);
      const distance = Math.abs(layout.titleLines.at(-1) - layout.countLines.at(-1));
      assert.ok(layout.renderedTitleLength >= 300);
      assert.equal(layout.pageWidth, width, 'the title and chip fit in the viewport');
      assert.equal(layout.clamp, '2');
      assert.equal(layout.titleLines.length, 2, 'the long title occupies two lines');
      assert.equal(layout.countLines.length, 1);
      assert.ok(distance <= 1, `${name} ${width} px baseline offset ${distance}: ${JSON.stringify(layout)}`);
      assert.ok(layout.chip.height < 32, 'the visible count is a compact chip');
      assert.ok(layout.hit.height >= 44 && layout.hit.width >= 44, 'the invisible target is at least 44 px');
      assert.equal(layout.hit.owner, 'open-dossiers-count', `the hit area works outside the visible chip: ${JSON.stringify(layout)}`);
      assert.equal(layout.hit.overlapsPencil, false, 'the touch target leaves the title pencil clear');
      assert.equal(layout.hit.overlapsRoster, false, 'the touch target leaves the roster controls clear');
      const outline = () => chip.evaluate(node => {
        const style = getComputedStyle(node);
        return style.outlineStyle === 'none' ? '0px' : style.outlineWidth;
      });
      assert.equal(await outline(), '0px');
      if (phone) await page.touchscreen.tap(layout.hit.x, layout.hit.y);
      else await page.mouse.click(layout.hit.x, layout.hit.y);
      const popup = page.locator('#open-dossiers-popup[open]');
      await popup.waitFor();
      assert.equal(await outline(), '2px', 'a ring hugs the visible chip while its list is open');
      if (phone) await page.touchscreen.tap(12, 12);
      else await page.keyboard.press('Escape');
      await popup.waitFor({ state: 'hidden' });
      if (phone) assert.equal(await outline(), '0px', 'closing by touch leaves no ring');
      else {
        await page.locator('#main').focus();
        const focused = () => chip.evaluate(node => node === document.activeElement);
        // WebKit on macOS uses Option-Tab to include buttons in keyboard traversal.
        const tab = name === 'webkit' ? 'Alt+Tab' : 'Tab';
        for (let step = 0; step < 16 && !await focused(); step++) await page.keyboard.press(tab);
        assert.ok(await focused(), 'the chip is reachable with Tab');
        assert.equal(await chip.evaluate(node => node.matches(':focus-visible')), true);
        assert.equal(await outline(), '2px', 'keyboard focus keeps the chip visible');
      }
      await page.screenshot({ path: join(output, `${name}-${width}.png`) });
      results.push({ name, width, baselineOffset: distance, ...layout });
    } finally {
      await page.close();
    }
  }
} finally {
  await browser.close();
  child.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null }, errors());
}
await writeFile(join(output, `${name}.json`), JSON.stringify(results, null, 2) + '\n');
