import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { pngPixels } from './png-bands.mjs';

const [output] = process.argv.slice(2);
await mkdir(output, { recursive: true });
const { chromium } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const browser = await chromium.launch({ executablePath: process.env.AIM_CHROME });
const child = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(child);
const topic = 'window-hover-light';
const opening = 'The workshop starts at the north gate.';
const wrapped = 'The brass compass stays beside the folded trail map so every group can take one on the walk.';
const replyWords = 'I left a second compass at the gate.';
const earlierReplies = ['The first group has the spare lantern.', 'The second group has the maps.'];
const filler = Array.from({ length: 18 }, (_, i) =>
  `Workshop stop ${i + 1} has a printed note and a spare lantern.`);

async function dragHeaderTo(page, panel, top, left) {
  const box = await panel.boundingBox();
  await page.mouse.move(box.x + 12, box.y + 12);
  await page.mouse.down();
  await page.mouse.move((left ?? box.x) + 12, top + 12, { steps: 8 });
  await page.mouse.up();
}

function near(actual, expected, label) {
  assert.ok(Math.abs(actual - expected) <= 1, `${label} is ${actual}, expected ${expected}`);
}

async function measure(panel, paragraph) {
  return panel.evaluate((window, words) => {
    const rect = node => {
      const { left, right, top, bottom, width, height } = node.getBoundingClientRect();
      return { left, right, top, bottom, width, height };
    };
    const head = window.querySelector('.message-window-header');
    const body = window.querySelector('.message-window-body');
    const range = document.createRange();
    range.selectNodeContents(words);
    const card = words.closest('.message-card');
    const style = getComputedStyle(card);
    return {
      panel: rect(window), header: rect(head), card: rect(card), body: rect(body),
      toolbar: rect(document.querySelector('.message-bar')),
      toolbarVisibility: getComputedStyle(document.querySelector('.message-bar')).visibility,
      headerImage: getComputedStyle(head).backgroundImage,
      headerColor: getComputedStyle(head).backgroundColor,
      lit: [...(CSS.highlights.get('lit-passage') ?? [])].map(part => part.toString().trim()),
      passageLines: [...new Map([...range.getClientRects()].filter(line => line.width > 0)
        .map(({ top, bottom }) => [top, { top, bottom }])).values()],
      fieldImage: style.backgroundImage, scroll: body.scrollTop,
    };
  }, await paragraph.elementHandle());
}

const middle = line => (line.top + line.bottom) / 2;
const pixel = (image, x, y) => image.pixel(Math.floor(x), Math.floor(y));
const fieldColor = [94, 97, 96];

try {
  const { origin, agent } = await control({ method: 'ready' });
  await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Workshop notes' }] });
  const result = await control({ method: 'agent_message', topic_id: topic, operation_id: topic + '-post',
    sender: agent, join: true, source: 'topic', read: true, divergence_reason: 'Isolated window fixture.',
    body: [opening, ...filler.slice(0, 4), wrapped, ...filler.slice(4)].join('\n\n') });
  assert.equal(result.status, 'committed', JSON.stringify(result));
  const id = result.result.message_id;
  let replyId;
  for (const [i, words] of [...earlierReplies, replyWords].entries()) {
    const reply = await control({ method: 'agent_message', topic_id: topic,
      operation_id: topic + '-reply-' + i, sender: agent, body: words, reply_to: id,
      reply_without_quote: 'Add to the fixture discussion.' });
    assert.equal(reply.status, 'committed', JSON.stringify(reply));
    replyId = reply.result.message_id;
  }
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, colorScheme: 'dark',
    reducedMotion: 'reduce' });
  try {
    const page = await context.newPage(), faults = [];
    page.setDefaultTimeout(8000);
    page.on('pageerror', error => faults.push(error.message));
    await page.goto(origin + '/?topic=' + topic);
    await page.locator('body[data-ready=true]').waitFor();
    await page.getByRole('button', { name: 'Light on', exact: true }).click();
    const feedCard = page.locator(`#messages .message-card[data-id="${id}"]`);
    await feedCard.locator(':scope > .message-author').hover();
    await feedCard.getByRole('button', { name: 'Pop out message', exact: true }).click();
    const panel = page.locator(`[data-window-message="${id}"]`);
    await panel.waitFor();
    const header = panel.locator('.message-window-header');
    const body = panel.locator('.message-window-body');
    const previews = panel.locator('.message-preview');
    const firstWords = previews.getByText(opening, { exact: true });
    const passage = previews.getByText(wrapped, { exact: true });
    await firstWords.waitFor();

    await dragHeaderTo(page, panel, 160);
    await firstWords.hover({ position: { x: 18, y: 8 } });
    const above = await measure(panel, firstWords);
    await page.screenshot({ path: join(output, 'dark-window-bar-above.png') });

    await dragHeaderTo(page, panel, 12);
    await header.hover({ position: { x: 12, y: 14 } });
    const before = await measure(panel, firstWords);
    const normalHeader = pngPixels(await page.screenshot());
    await firstWords.hover({ position: { x: 18, y: 8 } });
    const inside = await measure(panel, firstWords);
    const litHeader = pngPixels(await page.screenshot({ path: join(output, 'dark-window-near-top.png') }));

    const bodyBox = await body.boundingBox();
    await page.mouse.move(bodyBox.x + 16, bodyBox.y + Math.min(115, bodyBox.height / 2));
    await page.mouse.wheel(0, 148);
    await page.waitForFunction(body => body.scrollTop > 60, await body.elementHandle());
    await passage.hover({ position: { x: 18, y: 8 } });
    const scrolled = await measure(panel, passage);
    const bands = pngPixels(await page.screenshot({ path: join(output, 'dark-window-wrapped-after-scroll.png') }));
    await header.hover({ position: { x: 12, y: 14 } });
    const overHeader = await measure(panel, passage);
    const replyText = previews.getByText(replyWords, { exact: true });
    await replyText.hover({ position: { x: 16, y: 8 } });
    const liveReply = await measure(panel, replyText);
    await page.screenshot({ path: join(output, 'dark-window-third-reply.png') });
    await page.mouse.move(liveReply.toolbar.left + liveReply.toolbar.width / 2, middle(liveReply.toolbar), { steps: 8 });
    const litMessage = () => panel.locator('[data-floating-entry].lit').evaluateAll(entries => entries[0]?.dataset.id);
    const straightToToolbar = await litMessage();
    await replyText.hover({ position: { x: 16, y: 8 } });
    await header.hover({ position: { x: 12, y: 14 } });
    await page.locator('.message-bar').getByRole('button', { name: 'Reply', exact: true }).hover();
    const viaHeader = await litMessage();
    await body.evaluate(node => { node.scrollTop = 0; });
    await dragHeaderTo(page, panel, 160, 1220);
    const offscreen = await measure(panel, firstWords);
    await page.mouse.move(offscreen.panel.left + 25, middle(offscreen.passageLines[0]));
    const edge = await measure(panel, firstWords);
    const replyButton = await page.locator('.message-bar').getByRole('button', { name: 'Reply', exact: true }).boundingBox();
    await page.screenshot({ path: join(output, 'dark-window-partly-offscreen.png') });
    await writeFile(join(output, 'geometry.json'), JSON.stringify({
      above, before, inside, scrolled, overHeader, liveReply, straightToToolbar, viaHeader, edge, replyButton,
    }, null, 2));

    const failures = [];
    function check(label, test) {
      try { test(); }
      catch (error) { failures.push(new Error(label, { cause: error })); }
    }
    check('The bar sits above the window and aligns to its right edge', () => {
      assert.equal(above.toolbarVisibility, 'visible');
      assert.ok(above.panel.top > 100);
      near(above.toolbar.bottom, above.panel.top, 'bottom of the bar');
      near(above.toolbar.right, above.panel.right, 'right edge of the bar');
    });
    check('Near the top, the bar is inside the window and clears the full header', () => {
      assert.equal(inside.toolbarVisibility, 'visible');
      assert.ok(inside.panel.top < 50 && inside.panel.top < inside.toolbar.height);
      assert.ok(inside.toolbar.left >= inside.panel.left);
      assert.ok(inside.toolbar.bottom <= inside.panel.bottom);
      near(inside.toolbar.right, inside.panel.right - 12, 'right edge of the bar');
      near(inside.toolbar.top, inside.header.bottom + 4, 'top of the bar');
    });
    check('Only the passage owns Light, including with the pointer over the header', () => {
      assert.equal(before.headerImage, 'none');
      assert.ok(inside.lit.includes(opening));
      assert.notEqual(inside.fieldImage, 'none');
      assert.equal(inside.headerImage, 'none');
      assert.equal(inside.headerColor, before.headerColor);
      const pixels = [10, 18, 28].map(y => pixel(litHeader, inside.panel.left + 92, inside.header.top + y));
      assert.deepEqual(pixels, [10, 18, 28].map(y =>
        pixel(normalHeader, inside.panel.left + 92, inside.header.top + y)));
      assert.deepEqual(overHeader.lit, []);
      assert.equal(overHeader.headerImage, 'none');
    });
    check('The two wrapped bands stay behind the moved words after scrolling', () => {
      assert.ok(scrolled.scroll > 60);
      assert.deepEqual(scrolled.lit, [wrapped]);
      assert.equal(scrolled.passageLines.length, 2);
      assert.equal(scrolled.headerImage, 'none');
      const x = scrolled.panel.right - 17;
      for (const line of scrolled.passageLines) {
        assert.ok(line.top >= scrolled.header.bottom);
        assert.deepEqual(pixel(bands, x, middle(line)), fieldColor);
      }
    });
    check('The toolbar follows the third reply and moving straight to it keeps the reply selected', () => {
      assert.ok(middle(liveReply.toolbar) >= liveReply.card.top - 1 && middle(liveReply.toolbar) <= liveReply.card.bottom);
      assert.ok(liveReply.toolbar.top >= liveReply.header.bottom + 3);
      assert.ok(liveReply.toolbar.bottom <= liveReply.body.bottom + 1);
      assert.equal(straightToToolbar, replyId);
      assert.equal(viaHeader, replyId);
    });
    check('The Reply control stays onscreen when the window is dragged past the right edge', () => {
      assert.ok(edge.panel.right > 1280 && edge.panel.left < 1280);
      assert.ok(edge.toolbar.left >= 0 && edge.toolbar.right <= 1280);
      assert.ok(replyButton?.x >= 0 && replyButton.x + replyButton.width <= 1280);
    });
    assert.deepEqual(faults, []);
    if (failures.length) throw new AggregateError(failures, 'Floating message window hover bar and Pointer Light');
    console.log('PASS window-aligned bar, third reply target, offscreen drag, clean header, and wrapped light after scrolling');
  } finally {
    await context.close();
  }
} finally {
  try { await browser.close(); }
  finally {
    child.stdin.end();
    assert.equal((await exit).code, 0, errors());
  }
}
