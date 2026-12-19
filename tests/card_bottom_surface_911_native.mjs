import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const { chromium, webkit } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const [output, engine = 'chromium', only = ''] = process.argv.slice(2);
assert.ok(output && ['chromium', 'webkit'].includes(engine));
await mkdir(output, { recursive: true });
const browser = engine === 'chromium'
  ? await chromium.launch({ executablePath: process.env.AIM_CHROME })
  : await webkit.launch();
const child = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--agent-colors']);
const { control, exit, errors } = fixtureControl(child);
const results = [];
const transparent = 'rgba(0, 0, 0, 0)';

async function inspectRow(card) {
  return card.evaluate(element => {
    const row = element.querySelector(':scope > .message-reactions');
    const style = getComputedStyle(row);
    const controls = [...row.querySelectorAll(
      ':scope > :is(.reaction-first,.reaction-count,.reaction-choice,.reaction-pending,.message-card-tools,.message-card-reply), ' +
      ':scope > .message-emoji > :is(.emoji-add,.emoji-chip), ' +
      ':scope > .message-reaction-chips > :is(.reaction-first,.reaction-count,.reaction-choice,.reaction-pending), ' +
      ':scope > .message-reaction-chips > .message-emoji > :is(.emoji-add,.emoji-chip)',
    )].filter(control => control.getClientRects().length && getComputedStyle(control).visibility === 'visible');
    const cardPaint = getComputedStyle(element);
    const bottom = element.getBoundingClientRect().bottom - parseFloat(cardPaint.paddingBottom) - parseFloat(cardPaint.borderBottomWidth);
    const box = row.getBoundingClientRect();
    const gaps = [];
    for (let index = 1; index < controls.length; index++) {
      const left = controls[index - 1].getBoundingClientRect();
      const right = controls[index].getBoundingClientRect();
      if (left.right + 2 < right.left && right.bottom > left.top && right.top < left.bottom) {
        gaps.push({ left: left.right, right: right.left, top: Math.max(left.top, right.top), bottom: Math.min(left.bottom, right.bottom) });
      }
    }
    const preview = element.querySelector('.message-preview');
    const wordsBox = preview.getBoundingClientRect();
    const previewPaint = getComputedStyle(preview);
    const stops = Array.from(previewPaint.maskImage.matchAll(/(-?[\d.]+)px/g), match => Number(match[1]));
    const paintedBottom = stops.length === 2 ? wordsBox.top + stops[1] : wordsBox.bottom;
    const range = document.createRange();
    range.selectNodeContents(preview);
    const glyphs = [...range.getClientRects()];
    const overlaps = (words, area, cutoff = Infinity) => words.left < area.right && words.right > area.left &&
      words.top < Math.min(area.bottom, cutoff) && Math.min(words.bottom, cutoff) > area.top;
    return {
      surface: cardPaint.backgroundColor, rowFill: style.backgroundColor, rowImage: style.backgroundImage,
      position: style.position, gapToBottom: bottom - box.bottom, top: box.top, scrollTop: element.scrollTop,
      wordsUnderGap: glyphs.some(words => gaps.some(gap => overlaps(words, gap))),
      glyphsBehindButtons: glyphs.some(words => controls.some(control => overlaps(words, control.getBoundingClientRect(), paintedBottom))),
      mask: previewPaint.maskImage, clip: previewPaint.clipPath,
      fadeDepth: stops.length === 2 ? stops[1] - stops[0] : 0,
      gapAboveRow: box.top - paintedBottom,
      controls: controls.map(control => {
        const paint = getComputedStyle(control);
        return { name: control.className, fill: paint.backgroundColor, opacity: paint.opacity };
      }),
    };
  });
}


async function settledRow(card) {
  await card.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  return inspectRow(card);
}

async function checkFocusAboveFade(page, scroller) {
  const links = scroller.locator('.message-preview a');
  const from = links.nth(3), to = links.nth(4);
  await from.focus();
  const position = () => to.evaluate(link => {
    const card = link.closest('.message-card');
    const row = card.querySelector(':scope > .message-reactions');
    return { scroll: card.scrollTop, row: row.getBoundingClientRect().top,
      top: link.getBoundingClientRect().top, bottom: link.getBoundingClientRect().bottom,
      focused: link === document.activeElement };
  });
  const before = await position();
  await scroller.evaluate((node, offset) => { node.scrollTop += offset; }, before.top - before.row + 5);
  await settledRow(scroller);
  const hidden = await position();
  assert.ok(hidden.top > hidden.row - 8 && hidden.top < hidden.row, JSON.stringify(hidden));
  await page.keyboard.press('Tab');
  await settledRow(scroller);
  const visible = await position();
  assert.equal(visible.focused, true, JSON.stringify(visible));
  assert.ok(visible.bottom <= visible.row - 24 && visible.scroll > hidden.scroll,
    'Tab reveals the link above the fade: ' + JSON.stringify({ hidden, visible }));

  // A link that is partly painted remains clickable at that spot.
  await from.focus();
  const beforeClick = await position();
  await scroller.evaluate((node, offset) => { node.scrollTop += offset; }, beforeClick.top - beforeClick.row + 14);
  await settledRow(scroller);
  const point = await to.evaluate(link => {
    const box = link.getBoundingClientRect();
    const x = box.left + 5, y = box.top + 2;
    if (!link.contains(document.elementFromPoint(x, y))) throw Error('The link must be visible at the press.');
    link.addEventListener('click', event => {
      event.preventDefault();
      link.dataset.fixtureClicked = '';
    }, { once: true });
    return { x, y };
  });
  const press = await position();
  await page.mouse.move(point.x, point.y);
  await page.mouse.down();
  await settledRow(scroller);
  await page.mouse.up();
  const release = await position();
  assert.equal(release.scroll, press.scroll, 'Pointer focus leaves the link in place throughout the click.');
  assert.notEqual(await to.getAttribute('data-fixture-clicked'), null, 'The visible link receives the click.');
}

async function checkPendingThumb(page, scroller, row, variant) {
  const thumb = row.locator('[data-thumb-chip]');
  const status = row.locator('.reaction-pending');
  for (const pressed of [true, false]) {
    let release;
    const wait = new Promise(resolve => { release = resolve; });
    let saving;
    const hold = route => {
      const request = route.request();
      if (request.method() !== 'POST' || request.postDataJSON()?.kind !== 'message.thumb') return route.continue();
      saving = wait.then(() => route.continue());
      return saving;
    };
    await page.route('**/api/command', hold);
    try {
      await thumb.tap();
      await status.waitFor();
      const wording = pressed ? 'Saving' : 'Removing';
      assert.match(await status.textContent(), new RegExp(wording));
      assert.equal(await thumb.getAttribute('aria-busy'), 'true');
      const paint = await settledRow(scroller);
      const pending = paint.controls.find(control => control.name === 'reaction-pending');
      const pendingThumb = paint.controls.find(control => /^reaction-(first|count)(?: |$)/.test(control.name));
      await row.screenshot({ path: join(output, variant + '-' + wording.toLowerCase() + '.png') });
      assert.equal(paint.rowFill, transparent);
      assert.equal(paint.glyphsBehindButtons, false, variant + ' ' + wording + ' clips the words');
      assert.ok(Math.abs(paint.gapAboveRow - 8) <= 1, JSON.stringify(paint));
      assert.equal(pending.fill, transparent, variant + ' ' + wording + ' status');
      assert.equal(pendingThumb.fill, transparent, variant + ' ' + wording + ' thumb');
      assert.equal(pendingThumb.opacity, '1', variant + ' ' + wording + ' thumb opacity');
    } finally {
      release();
      await saving;
      await page.unroute('**/api/command', hold);
    }
    await status.waitFor({ state: 'hidden' });
    await thumb.and(page.locator(`[aria-pressed="${pressed}"]`)).waitFor();
  }
}

try {
  const { origin, agent } = await control({ method: 'ready' });
  const passage = 'The words within a long card remain readable between the controls as the text moves. ';
  const long = Array.from({ length: 18 }, (_, index) => `Paragraph ${index + 1}. ${passage.repeat(4)}`).join('\n\n');
  for (const width of [1280, 390]) for (const colorScheme of ['light', 'dark']) for (const look of ['', 'paper', 'black']) {
    const phone = width === 390;
    const variant = `${width}-${colorScheme}-${look || 'bookends'}`;
    if (only && !variant.includes(only)) continue;
    const topic = `card-bottom-surface-${variant}`;
    await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Long-card surface' }] });
    const send = async (name, body, options) => {
      const receipt = await control({ method: 'agent_message', topic_id: topic, operation_id: topic + '-' + name,
        sender: agent, body, ...options });
      assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
      return receipt.result.message_id;
    };
    const root = await send('root', 'A reading exercise.', { join: true, whole_topic: true,
      post_args: { divergence_reason: 'A separate dossier for the long-card surface fixture.' } });
    const reply = { reply_to: root, reply_without_quote: 'The whole fixture dossier is relevant.' };
    const keyboard = variant === '1280-light-paper';
    const words = keyboard ? long.replace(/Paragraph (\d+)\./g, (_, n) =>
      `Paragraph ${n}. [Workshop agenda ${n}](https://example.org/agenda-${n}).`) : long;
    const middle = await send('long', words, reply);
    await send('end', 'The exercise is complete.', reply);
    const page = await browser.newPage({ viewport: { width, height: 850 }, colorScheme, hasTouch: phone,
      isMobile: phone, reducedMotion: 'reduce' });
    page.setDefaultTimeout(7500);
    try {
      await page.addInitScript(value => {
        localStorage.setItem('theseus-look', value);
        localStorage.setItem('theseus-agent-colors', 'vivid');
        localStorage.setItem('theseus-pointer-light', 'off');
      }, look);
      await page.goto(`${origin}/?topic=${topic}&message=${root}&land=dossier`);
      await page.locator('body[data-ready=true]').waitFor();
      assert.equal(await page.locator('html').getAttribute('data-look'), look || null);
      const card = page.locator(`#messages .message-card[data-id="${middle}"]`);
      await card.scrollIntoViewIfNeeded();
      await card.focus();
      const scroller = card.and(page.locator('.scroll-in-place[data-whole=shown]'));
      await scroller.waitFor();
      await scroller.evaluate(node => { node.scrollTop = 120; });
      const first = await settledRow(scroller);
      await scroller.evaluate(node => { node.scrollTop += 260; });
      let next = await settledRow(scroller);
      assert.equal(next.rowFill, transparent, variant + ' row fill');
      assert.equal(next.rowImage, 'none', variant + ' row fade');
      assert.equal(next.position, 'sticky');
      assert.ok(next.scrollTop > first.scrollTop && first.scrollTop > 0, JSON.stringify({ first, next }));
      assert.ok(Math.abs(next.top - first.top) <= 1 && Math.abs(next.gapToBottom) <= 1, JSON.stringify({ first, next }));
      for (let offset = 0; !next.wordsUnderGap && offset < 5; offset++) {
        await scroller.evaluate(node => { node.scrollTop += 7; });
        next = await settledRow(scroller);
      }
      assert.ok(next.wordsUnderGap, variant + ' lays out words within the area where the row is stuck');
      assert.equal(next.glyphsBehindButtons, false, variant + ' clips the painted glyphs above the chip boxes');
      assert.equal(next.fadeDepth, 16, variant + ' fades the final 16 px');
      assert.ok(Math.abs(next.gapAboveRow - 8) <= 1, JSON.stringify(next));
      assert.notEqual(next.clip, 'none', variant + ' clips hit testing as well as paint');
      for (const selector of ['reaction-first', 'emoji-add', 'message-card-tools', 'message-card-reply'])
        assert.ok(next.controls.some(control => control.name.includes(selector)), JSON.stringify(next));
      for (const control of next.controls) {
        const fill = control.name.includes('message-card-reply') ? 'rgb(21, 27, 28)' : transparent;
        assert.equal(control.fill, fill, variant + ' ' + control.name);
        assert.equal(control.opacity, '1', variant + ' ' + control.name);
      }
      const row = scroller.locator(':scope > .message-reactions');
      await scroller.screenshot({ path: join(output, variant + '-sticky.png') });
      if (phone && look === 'paper' && colorScheme === 'light') await checkPendingThumb(page, scroller, row, variant);
      if (keyboard) await checkFocusAboveFade(page, scroller);

      let windowSurface = null;
      if (!phone) {
        await row.getByRole('button', { name: 'Pop out message', exact: true }).click();
        const window = page.locator(`.message-window[data-window-message="${middle}"]`);
        await window.waitFor();
        const windowCard = window.locator(`.message-card[data-id="${middle}"]`);
        await windowCard.and(page.locator('[data-whole=shown]')).waitFor();
        const body = window.locator('.message-window-body');
        await body.evaluate(node => { node.scrollTop = 260; });
        assert.ok(await body.evaluate(node => node.scrollTop > 0));
        windowSurface = await windowCard.evaluate(node => getComputedStyle(node).backgroundColor);
        const windowBar = window.locator('.message-window-footer-actions');
        assert.equal(await windowBar.isVisible(), true);
        await window.screenshot({ path: join(output, variant + '-window.png') });
        await window.getByRole('button', { name: 'Close (Esc)', exact: true }).click();
        await scroller.waitFor();
      }
      await scroller.evaluate(node => { node.scrollTop = node.scrollHeight; });
      const bottom = await settledRow(scroller);
      assert.equal(bottom.mask, 'none', variant + ' stops fading when the last line is in view');
      assert.equal(bottom.clip, 'none', variant + ' the last line returns to the ordinary row');
      assert.equal(bottom.glyphsBehindButtons, false, variant);
      assert.ok(bottom.gapAboveRow >= 8, JSON.stringify(bottom));
      await scroller.screenshot({ path: join(output, variant + '-bottom.png') });

      const showAll = row.getByRole('button', { name: 'Show all', exact: true });
      if (phone) await showAll.tap();
      else await showAll.click();
      await card.and(page.locator('.show-full')).waitFor();
      assert.equal(await card.locator(':scope > .message-reactions').evaluate(node => getComputedStyle(node).position), 'static');
      results.push({ variant, ...next, windowSurface });
    } finally {
      await page.close();
    }
  }
} finally {
  await browser.close();
  child.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null }, errors());
  await writeFile(join(output, 'results.json'), JSON.stringify(results, null, 2) + '\n');
}
