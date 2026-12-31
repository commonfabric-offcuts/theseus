// On the same isolated fixture as check-entry. No application hooks.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

const ink = 'rgb(243, 244, 241)', room = 'rgb(20, 25, 27)';

export async function checkControls(page, buttons, alert) {
  for (const selector of buttons) {
    const colors = await page.locator(selector).evaluate(node => {
      const style = getComputedStyle(node);
      return [style.backgroundColor, style.color, style.borderRadius];
    });
    assert.deepEqual(colors, [ink, room, '6px']);
  }
  assert.deepEqual(await page.locator(alert).evaluate(node => {
    const style = getComputedStyle(node);
    return [style.color, style.fontWeight];
  }), [ink, '650']);
}

export async function checkStyle(browser, origin, stamp) {
  const css = await readFile(new URL('./public/clew.css', import.meta.url), 'utf8');
  assert.doesNotMatch(css, /:has\(|prefers-color-scheme|data-(?:mode|ui-type)|@import/i);
  assert.match(css, /--type: "Instrument Sans", -apple-system, BlinkMacSystemFont, "Helvetica Neue", Arial, sans-serif;/);
  const context = await browser.newContext({ colorScheme: 'dark' });
  try {
    const page = await context.newPage();
    const fonts = [], errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('response', response => {
      if (response.request().resourceType() === 'font') fonts.push(response);
    });
    const sizes = [];
    for (const width of [1440, 1280, 390, 1920, 760, 761]) {
      // Keep a fresh document for each size without cancelling the prior
      // page's visible-message receipts and count refresh in WebKit.
      if (sizes.length) await page.waitForLoadState('networkidle');
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      // Keep the document alive across size checks. Reloading at each
      // breakpoint can cancel WebKit's pending view during navigation.
      if (!sizes.length) await page.goto(origin + '/clew/?topic=orchard');
      await page.locator('#outline a[aria-current=page]').waitFor({ state: 'attached' });
      await page.locator('#messages .message-card').first().waitFor();
      if (width === 1440) await checkControls(page, ['#retry', '#retry-topics'], '#load-error');
      const result = await page.evaluate(async () => {
        const column = document.getElementById('clew');
        const title = document.getElementById('topic-title');
        const item = document.querySelector('#messages .message-card');
        const load = style => document.fonts.load(style + ' 16px "Instrument Sans"', 'Text ž');
        await Promise.all([load('400'), load('italic 600')]);
        await document.fonts.ready;
        await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done())));
        const fixture = document.createElement('div');
        fixture.hidden = true;
        column.append(fixture);
        const spaces = ['code', 'pre', 'table', '.md-code', '.md-pre', '.md-table'].map(selector => {
          const node = document.createElement(selector.startsWith('.') ? 'span' : selector);
          if (selector.startsWith('.')) node.className = selector.slice(1);
          fixture.append(node);
          return getComputedStyle(node).wordSpacing;
        });
        const code = getComputedStyle(fixture.querySelector('code')).fontSize;
        fixture.remove();
        // Resolve the shared bubble limit without depending on the sample text.
        const bubble = document.createElement('div');
        bubble.style.width = 'var(--bubble-width)';
        column.append(bubble);
        const bubbleLimit = bubble.getBoundingClientRect().width;
        bubble.remove();
        const main = getComputedStyle(column), heading = getComputedStyle(title);
        return {
          viewport: innerWidth, column: column.getBoundingClientRect().width,
          inset: title.getBoundingClientRect().left - column.getBoundingClientRect().left,
          overflow: document.documentElement.scrollWidth - innerWidth,
          background: main.backgroundColor, ink: heading.color, mode: main.colorScheme,
          bubbleLimit, code, tracking: parseFloat(heading.letterSpacing),
          smoothing: main.webkitFontSmoothing, numbers: main.fontVariantNumeric,
          title: heading.fontSize, line: parseFloat(heading.lineHeight), weight: heading.fontWeight,
          font: main.fontFamily, wordSpacing: parseFloat(getComputedStyle(item).wordSpacing),
          exceptions: spaces,
        };
      });
      const phone = width <= 760;
      assert.equal(result.viewport, width);
      assert.equal(result.column, phone ? width : Math.min(900, Math.max(656, width - 624)));
      assert.equal(result.inset, phone ? 14 : 78);
      assert.equal(result.overflow, 0);
      assert.equal(result.background, room);
      assert.equal(result.ink, ink);
      assert.equal(result.code, '13.5px');
      assert.equal(result.numbers, 'tabular-nums');
      assert.equal(result.smoothing, 'antialiased');
      assert(Math.abs(result.tracking - (phone ? -.945 : -1.52)) < .02);
      assert.equal(result.bubbleLimit, phone ? width - 28 : Math.min(600, result.column - 78 - 36 - 108));
      assert.equal(result.mode, 'dark');
      assert.equal(result.title, phone ? '27px' : '38px');
      assert.equal(result.weight, '600');
      assert(Math.abs(result.line - (phone ? 30.24 : 42.56)) < .1);
      assert.match(result.font, /^["']?Instrument Sans["']?,/);
      assert(Math.abs(result.wordSpacing - .96) < .06);
      assert(result.exceptions.every(s => s === '0px' || s === 'normal'));
      sizes.push(result);
      if (width === 1440) {
        // Some WebKit preferences skip links on Tab. Focus the same link
        // after keyboard input, then check the browser's visible outline.
        await page.keyboard.press('Tab');
        const link = page.locator('#outline a').first();
        await link.focus();
        assert.deepEqual(await link.evaluate(node => {
          const style = getComputedStyle(node);
          const outline = [style.outlineColor, style.outlineStyle];
          node.blur();
          return outline;
        }), [ink, 'solid']);
      }
      if (process.env.CLEW_PICTURES && ![760, 761].includes(width)) await page.screenshot({
        path: join(process.env.CLEW_PICTURES, browser.browserType().name() + '-' + width + '.png'),
      });
    }
    assert.deepEqual(errors, []);
    assert.equal(new Set(fonts.map(r => r.url())).size, 4);
    for (const response of fonts) {
      assert.equal(response.status(), 200);
      assert(response.url().startsWith(origin + '/b/' + stamp + '/fonts/instrument-sans/'));
      assert.match(response.headers()['cache-control'], /immutable/);
    }
    return { sizes, fonts: fonts.map(r => new URL(r.url()).pathname) };
  } finally {
    await context.close();
  }
}
