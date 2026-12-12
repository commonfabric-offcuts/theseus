import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const { chromium, webkit } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const [output, engine = 'chromium'] = process.argv.slice(2);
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
      ':scope > .message-emoji > :is(.emoji-add,.emoji-chip)',
    )].filter(control => control.getClientRects().length);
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
    const range = document.createRange();
    range.selectNodeContents(element.querySelector('.message-preview'));
    const wordsUnderGap = [...range.getClientRects()].some(words => gaps.some(gap =>
      words.left < gap.right && words.right > gap.left && words.top < gap.bottom && words.bottom > gap.top));
    return {
      surface: cardPaint.backgroundColor, rowFill: style.backgroundColor, rowImage: style.backgroundImage,
      position: style.position, gapToBottom: bottom - box.bottom, top: box.top, scrollTop: element.scrollTop, wordsUnderGap,
      controls: controls.map(control => {
        const paint = getComputedStyle(control);
        return { name: control.className, fill: paint.backgroundColor, opacity: paint.opacity };
      }),
    };
  });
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
      const paint = await inspectRow(scroller);
      const pending = paint.controls.find(control => control.name === 'reaction-pending');
      const pendingThumb = paint.controls.find(control => /^reaction-(first|count)(?: |$)/.test(control.name));
      await row.screenshot({ path: join(output, variant + '-' + wording.toLowerCase() + '.png') });
      assert.equal(paint.rowFill, transparent);
      assert.equal(pending.fill, paint.surface, variant + ' ' + wording + ' status');
      assert.equal(pendingThumb.fill, paint.surface, variant + ' ' + wording + ' thumb');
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
    const middle = await send('long', long, reply);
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
      const first = await inspectRow(scroller);
      await scroller.evaluate(node => { node.scrollTop += 260; });
      let next = await inspectRow(scroller);
      assert.equal(next.rowFill, transparent, variant + ' row fill');
      assert.equal(next.rowImage, 'none', variant + ' row fade');
      assert.equal(next.position, 'sticky');
      assert.ok(next.scrollTop > first.scrollTop && first.scrollTop > 0, JSON.stringify({ first, next }));
      assert.ok(Math.abs(next.top - first.top) <= 1 && Math.abs(next.gapToBottom) <= 1, JSON.stringify({ first, next }));
      for (let offset = 0; !next.wordsUnderGap && offset < 5; offset++) {
        await scroller.evaluate(node => { node.scrollTop += 7; });
        next = await inspectRow(scroller);
      }
      assert.ok(next.wordsUnderGap, variant + ' has words underneath the row between chips');
      for (const selector of ['reaction-first', 'emoji-add', 'message-card-tools', 'message-card-reply'])
        assert.ok(next.controls.some(control => control.name.includes(selector)), JSON.stringify(next));
      for (const control of next.controls) {
        assert.equal(control.fill, next.surface, variant + ' ' + control.name);
        assert.equal(control.opacity, '1', variant + ' ' + control.name);
      }
      const row = scroller.locator(':scope > .message-reactions');
      await row.screenshot({ path: join(output, variant + '-sticky.png') });
      if (phone && look === 'paper' && colorScheme === 'light') await checkPendingThumb(page, scroller, row, variant);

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
