import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';
import { pngPixels } from './png-bands.mjs';

const [output, filter = '.'] = process.argv.slice(2);
await mkdir(output, { recursive: true });
const { chromium, webkit } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const plain = 'A calibration note stays on the page.\n\n\nWe can edit this line without moving it.';
const marked = 'A **calibration** note stays on the page.\nWe can edit this [reference](https://example.com) in place.';
const word = 'calibration';
const caretIndex = value => value.indexOf(word) + 4;
const otherText = 'Another author can still select this sentence.';
const results = [];
let browser;

async function commit(request) {
  const receipt = await control(request);
  assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
  return receipt.result;
}

async function pointAt(words, needle, offset) {
  await words.scrollIntoViewIfNeeded();
  return words.evaluate((host, { needle, offset }) => {
    const walk = document.createTreeWalker(host, NodeFilter.SHOW_TEXT);
    for (let node = walk.nextNode(); node; node = walk.nextNode()) {
      const index = node.data.indexOf(needle);
      if (index < 0) continue;
      const range = document.createRange();
      range.setStart(node, index + offset);
      range.collapse(true);
      const rect = range.getBoundingClientRect();
      return { x: rect.left + .2, y: rect.top + rect.height / 2 };
    }
    throw Error('The test words are not present.');
  }, { needle, offset });
}

function inkBands(bytes, rgb) {
  const image = pngPixels(bytes), bands = [];
  let start = null;
  for (let y = 0; y <= image.height; y++) {
    let count = 0;
    if (y < image.height) for (let x = 0; x < image.width; x++) {
      const pixel = image.pixel(x, y);
      if (pixel.every((v, n) => Math.abs(v - rgb[n]) < 18)) count++;
      if (count >= 3) break;
    }
    if (count >= 3) start ??= y;
    else if (start !== null) { bands.push([start, y]); start = null; }
  }
  return bands.filter(([top, end]) => end - top >= 3).map(([top]) => top);
}

async function check(page, card, value, key, press, { mobile = false, reader = false, popout = false } = {}) {
  const words = reader ? card.locator('#source-body') : card.locator(':scope > .message-preview');
  const field = reader ? card.locator('#message-edit-field') : card.locator('.message-edit-in-card textarea');
  const point = await pointAt(words, word, 4);
  const before = await words.boundingBox(), author = card.locator(':scope > .message-author');
  const top = reader ? null : (await author.boundingBox()).y;
  const context = card.locator(':scope > .message-reply-to');
  const referenceTop = await context.isVisible() ? (await context.boundingBox()).y : null;
  const marker = card.locator('.reply-echo-marker:visible');
  const markerBefore = await marker.count() ? await marker.boundingBox() : null;
  const color = await words.evaluate(node => getComputedStyle(node).color.match(/\d+/g).slice(0, 3).map(Number));
  const frame = await card.boundingBox();
  const floatingState = () => card.evaluate(node => {
    const panel = node.closest('.message-window');
    return panel && { panelTop: panel.getBoundingClientRect().top, cardTop: node.getBoundingClientRect().top,
      scroll: panel.querySelector('.message-window-body').scrollTop };
  });
  const beforeWindow = await floatingState();
  const bottom = value === plain ? await words.evaluate(host => {
    const walk = document.createTreeWalker(host, NodeFilter.SHOW_TEXT);
    for (let node = walk.nextNode(); node; node = walk.nextNode()) {
      const last = node.data.indexOf('moving it.');
      if (last < 0) continue;
      const range = document.createRange();
      range.setStart(node, last); range.setEnd(node, last + 'moving it.'.length);
      return range.getBoundingClientRect().bottom;
    }
    throw Error('Last line missing');
  }) : before.y + before.height;
  const clip = { x: Math.ceil(before.x), y: Math.floor(before.y), width: Math.floor(before.width) - 2,
    height: Math.ceil(bottom) - Math.floor(before.y) };
  const capture = name => page.screenshot({ path: join(output, key + '-' + name + '.png'),
    clip: { x: Math.floor(frame.x), y: Math.floor(frame.y),
      width: Math.min(Math.ceil(frame.width) + 1, Math.floor(page.viewportSize().width - frame.x)),
      height: Math.min(popout ? 310 : 205, Math.floor(880 - frame.y)) },
    caret: 'initial' });
  await capture('before');
  const basePixels = value === plain ? await page.screenshot({ clip }) : null;
  await press(words, point);
  await field.waitFor();
  assert.equal(await field.inputValue(), value);
  assert.deepEqual(await field.evaluate(node => [node.selectionStart, node.selectionEnd, node === document.activeElement]),
    [mobile ? value.length : caretIndex(value), mobile ? value.length : caretIndex(value), true]);
  assert.equal(await page.evaluate(() => getSelection()?.toString()), '');
  assert.equal(await card.locator('.card-reply-composer:visible').count(), 0, 'opening Edit does not also open a reply');
  const after = await field.boundingBox();
  if (top !== null) {
    const authorTop = (await author.boundingBox()).y;
    assert.ok(Math.abs(authorTop - top) <= 1,
      JSON.stringify({ key, author: [top, authorTop], before, after, beforeWindow, afterWindow: await floatingState() }));
  }
  if (referenceTop !== null) assert.ok(Math.abs((await context.boundingBox()).y - referenceTop) <= 1, 'the reply context stays put');
  if (markerBefore) {
    const markerAfter = await marker.boundingBox();
    assert.ok(markerAfter && Math.abs(markerBefore.x - markerAfter.x) <= 1 &&
      Math.abs(markerBefore.y - markerAfter.y) <= 1, JSON.stringify({ key, markerBefore, markerAfter }));
    assert.ok(parseFloat(await field.evaluate(node => getComputedStyle(node).textIndent)) >= markerBefore.width);
  }
  if (basePixels) {
    const newPixels = await page.screenshot({ clip });
    const baseRows = inkBands(basePixels, color), editRows = inkBands(newPixels, color);
    assert.ok(baseRows.length >= 2, JSON.stringify({ key, before, after, color, baseRows }));
    assert.equal(editRows.length, baseRows.length, JSON.stringify({ key, before, after, color, baseRows, editRows }));
    assert.ok(baseRows.every((row, index) => Math.abs(row - editRows[index]) <= 1),
      JSON.stringify({ key, before, after, baseRows, editRows }));
    const inset = reader ? await words.evaluate(el => parseFloat(getComputedStyle(el).paddingLeft)) : 0;
    assert.ok(Math.abs(before.x + inset - after.x) <= 1);
    results.push({ key, baseRows, editRows, caret: await field.evaluate(node => node.selectionStart) });
  }
  const draftLabel = card.locator('.message-edit-status');
  const label = await draftLabel.evaluate(node => {
    const rect = node.getBoundingClientRect(), detail = node.querySelector('.message-edit-draft-detail').getBoundingClientRect();
    return { title: node.title, full: detail.y < rect.bottom, oneLine: rect.height <= parseFloat(getComputedStyle(node).lineHeight) + 1 };
  });
  assert.equal(label.title, 'Editing · kept as a draft');
  assert.equal(label.oneLine, true);
  if (popout || mobile && !reader) assert.equal(label.full, false, JSON.stringify({ key, label }));
  if (!mobile && !popout) assert.equal(label.full, true, JSON.stringify({ key, label }));
  if (popout) {
    const fullyVisible = await card.evaluate(node => {
      const body = node.closest('.message-window-body').getBoundingClientRect();
      const field = node.querySelector('.message-edit-field').getBoundingClientRect();
      const controls = node.querySelector('.message-edit-actions').getBoundingClientRect();
      return field.top >= body.top && controls.bottom <= body.bottom;
    });
    assert.equal(fullyVisible, true, 'the pop-out shows the words and both edit controls');
  }
  await capture('editing');
  if (mobile) {
    const metrics = await field.evaluate(node => ({ font: parseFloat(getComputedStyle(node).fontSize),
      coarse: matchMedia('(pointer:coarse)').matches, scale: visualViewport.scale }));
    assert.ok(metrics.font >= 16, JSON.stringify({ key, metrics }));
    for (const name of ['Save the edit', 'Cancel']) {
      const button = card.getByRole('button', { name, exact: true });
      assert.ok((await button.boundingBox()).height >= 44);
    }
  }
  await field.press('Escape');
  await field.waitFor({ state: 'hidden' });
}

try {
  const facts = await control({ method: 'ready' });
  const engine = process.env.AIM_EDIT_ENGINE === 'webkit' ? webkit : chromium;
  browser = await engine.launch(engine === chromium ? { executablePath: process.env.AIM_CHROME } : {});
  for (const width of [1280, 390]) for (const theme of ['light', 'dark']) {
    const key = width + '-' + theme;
    if (!new RegExp(filter).test(key)) continue;
    const topic = 'in-place-' + key;
    await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Planning notes' }] });
    const message = async (suffix, body, sender = 'person', parent = null) => {
      const { message_id: id } = await commit({ method: 'agent_message', sender, topic_id: topic, join: true, whole_topic: true,
        operation_id: topic + '-' + suffix, body, read: true,
        post_args: parent ? { reply_to: parent, ...(sender !== 'person' && { reply_without_quote: 'Isolated planning fixture.' }) }
          : { divergence_reason: 'Separate messages exercise the edit surfaces.' } });
      return id;
    };
    const standalone = await message('plain', plain);
    const formatted = await message('formatted', marked);
    const root = await message('root', otherText, facts.agent);
    await message('middle', 'I am bringing the workbook.', facts.agent, root);
    const other = await message('other', 'A separate workbook is ready for the meeting.', facts.agent);
    const reply = await message('reply', plain, 'person', root);
    const context = await browser.newContext({ viewport: { width, height: 880 }, colorScheme: theme,
      isMobile: width === 390, hasTouch: width === 390, reducedMotion: 'reduce' });
    try {
      if (theme === 'light') await context.addInitScript(() => localStorage.setItem('theseus-look', 'paper'));
      if (process.env.AIM_EDIT_EDITORIAL) await context.addInitScript(() => localStorage.setItem('theseus-type', 'editorial'));
      const page = await context.newPage(), problems = [];
      page.setDefaultTimeout(8000);
      page.on('pageerror', error => problems.push(error.message));
      const go = async (query = '') => {
        await page.goto(facts.origin + '/?topic=' + topic + query);
        await page.locator('body[data-ready=true]').waitFor();
      };
      await go();
      const card = id => page.locator(`#messages .message-card[data-id="${id}"]`);
      const dbl = (_, p) => page.mouse.dblclick(p.x, p.y);
      const throughMore = async words => {
        await words.click({ button: 'right' });
        await page.getByRole('menuitem', { name: 'Edit', exact: true }).tap();
      };
      const press = width === 390 ? throughMore : dbl;
      const ownWords = card(standalone).locator('.message-preview');
      const ownPoint = await pointAt(ownWords, word, 4);
      if (width === 1280) {
        await page.mouse.click(ownPoint.x, ownPoint.y);
        await page.waitForTimeout(550);
        assert.equal(await card(standalone).locator('.card-reply-composer:visible').count(), 0,
          'a single click on your own words doesn’t start a reply');
        assert.equal(await page.locator('#reader[open], .message-edit-in-card:visible').count(), 0);
      } else {
        const ownCard = card(standalone);
        const background = await ownCard.evaluate(node => getComputedStyle(node).backgroundColor);
        await page.touchscreen.tap(ownPoint.x, ownPoint.y);
        const field = ownCard.locator('textarea.message-edit-field');
        await field.waitFor();
        assert.deepEqual(await field.evaluate(node => [node.selectionStart, node.selectionEnd]), [plain.length, plain.length]);
        assert.equal(await ownCard.evaluate(node => node.classList.contains('lit')), false,
          'editing from a tap clears the card toolbar highlight');
        assert.equal(await ownCard.evaluate(node => getComputedStyle(node).backgroundColor), background,
          'the edit field is tinted and the card keeps its own background');
        assert.equal(await card(standalone).locator('.card-reply-composer:visible').count(), 0);
        assert.equal(await page.locator('#reader[open]').count(), 0);
        const frame = await ownCard.boundingBox();
        const capture = await page.screenshot({ path: join(output, key + '-tap-editing.png'), scale: 'css' });
        const backgroundPixel = pngPixels(capture).pixel(Math.round(frame.x + 9), Math.round(frame.y + 36));
        assert.deepEqual(backgroundPixel, background.match(/\d+/g).slice(0, 3).map(Number),
          'the browser’s tap overlay leaves the painted card background unchanged');
        await field.tap({ position: { x: 4, y: 10 } });
        assert.ok(await field.evaluate(node => node.selectionStart < node.value.length),
          'a second tap can move the editor’s caret');
        assert.equal(await ownCard.evaluate(node => node.classList.contains('lit')), false);
        await card(standalone).getByRole('button', { name: 'Cancel', exact: true }).tap();
        await field.waitFor({ state: 'hidden' });
        await go();
      }
      await check(page, card(standalone), plain, key + '-feed', press, { mobile: width === 390 });
      await check(page, card(formatted), marked, key + '-formatted', press, { mobile: width === 390 });
      if (width === 1280) {
        const words = card(standalone).locator('.message-preview');
        const point = await pointAt(words, word, 4);
        await page.mouse.move(point.x, point.y);
        for (const clickCount of [1, 2, 3]) {
          await page.mouse.down({ clickCount });
          await page.mouse.up({ clickCount });
          if (clickCount < 3) await page.waitForTimeout(120);
        }
        await page.waitForTimeout(550);
        assert.match(await page.evaluate(() => getSelection().toString()), /calibration note/);
        assert.equal(await card(standalone).locator('textarea.message-edit-field').count(), 0);
        assert.ok(await words.evaluate(node => node.contains(getSelection().anchorNode)),
          'the third click selects the original message words for quoting');
        await page.evaluate(() => getSelection().removeAllRanges());

        const firstLetter = await pointAt(words, word, 0), lastLetter = await pointAt(words, word, word.length);
        await page.mouse.move(firstLetter.x, firstLetter.y);
        await page.mouse.down();
        await page.mouse.move(lastLetter.x, lastLetter.y, { steps: 6 });
        await page.mouse.up();
        assert.equal(await page.evaluate(() => getSelection().toString()), word);
        assert.equal(await card(standalone).locator('textarea.message-edit-field').count(), 0);
        await page.evaluate(() => getSelection().removeAllRanges());

        await card(formatted).hover();
        const toolbar = page.getByRole('toolbar', { name: 'This message' });
        assert.equal(await toolbar.getByRole('button', { name: 'Reply', exact: true }).count(), 0);
        await toolbar.getByRole('button', { name: 'Edit', exact: true }).click();
        const pencilField = card(formatted).locator('textarea.message-edit-field');
        await pencilField.waitFor();
        assert.equal(await pencilField.evaluate(node => node.selectionStart), marked.length);
        await pencilField.press('Escape');
        await pencilField.waitFor({ state: 'hidden' });
        await card(formatted).locator('.message-preview').click({ button: 'right' });
        await page.getByRole('menuitem', { name: 'Open in Reader', exact: true }).click();
        await page.locator('#reader[open] #source-body').waitFor();
        await go();
        await card(formatted).locator('.message-preview').click({ button: 'right' });
        await page.getByRole('menuitem', { name: 'Reply', exact: true }).click();
        await card(formatted).locator('.card-reply-composer:visible').waitFor();
        await go();

        const otherWords = card(other).locator('.message-preview');
        const otherPoint = await pointAt(otherWords, 'workbook', 3);
        await page.mouse.dblclick(otherPoint.x, otherPoint.y);
        assert.equal(await page.evaluate(() => getSelection().toString()), 'workbook');
        assert.equal(await otherWords.locator('textarea').count(), 0);
        await page.evaluate(() => getSelection().removeAllRanges());
        await card(other).hover();
        await toolbar.getByRole('button', { name: 'Reply', exact: true }).waitFor();
        assert.equal(await toolbar.getByRole('button', { name: 'Edit', exact: true }).count(), 0);
        await page.mouse.click(otherPoint.x, otherPoint.y);
        await card(other).locator('.card-reply-composer:visible').waitFor();

        await go('&message=' + reply + '&land=dossier');
        await check(page, card(reply), plain, key + '-dossier', dbl);
        if (theme === 'light') {
          const anchored = async suffix => (await commit({ method: 'agent_message', sender: facts.agent, topic_id: topic,
            operation_id: topic + '-' + suffix, body: 'I have the workbook.', reply_to: root,
            reply_passage: { source: { kind: 'message', id: root, revision: 1 }, start: 0, end: otherText.length }
          })).message_id;
          await anchored('quoted-reply');
          await anchored('repeated-quote');
          const repeated = (await commit({ method: 'agent_message', sender: 'person', topic_id: topic, join: true,
            operation_id: topic + '-own-repeat', body: plain, reply_to: root })).message_id;
          await commit({ method: 'stack_act', sender: facts.actor, operation_id: topic + '-open-stack',
            kind: 'stack.level', message_id: root, args: { level: 'open' } });
          await go();
          await card(repeated).locator('.reply-echo-marker:visible').waitFor();
          await check(page, card(repeated), plain, key + '-repeat', dbl);
        }
        await go();
        const sourceCard = card(standalone);
        await sourceCard.hover();
        await sourceCard.getByRole('button', { name: 'Pop out message' }).or(
          toolbar.getByRole('button', { name: 'Pop out message' })).filter({ visible: true }).first().click();
        const floating = page.locator(`[data-window-message="${standalone}"]`);
        const grip = await floating.locator('.message-window-resize').boundingBox();
        const original = await floating.boundingBox();
        await page.mouse.move(grip.x + 8, grip.y + 8);
        await page.mouse.down();
        await page.mouse.move(grip.x + 8 + 288 - original.width, grip.y + 108, { steps: 8 });
        await page.mouse.up();
        assert.equal(Math.round((await floating.boundingBox()).width), 288);
        assert.equal(await floating.getByRole('button', { name: 'Reply', exact: true }).count(), 0);
        assert.equal(await floating.locator('.message-window-footer:visible').count(), 0);
        await check(page, floating.locator(`.message-card[data-id="${standalone}"]`), plain, key + '-window-288', dbl, { popout: true });
      }
      await go('&message=' + standalone);
      const reader = page.locator('#reader[open]');
      const readerWords = reader.locator('#source-body');
      await readerWords.waitFor();
      if (width === 1280) {
        const rect = await readerWords.boundingBox(), text = await pointAt(readerWords, word, 4);
        await page.mouse.dblclick(rect.x + rect.width - 15, text.y);
        await page.waitForTimeout(550);
        assert.equal(await reader.locator('textarea.message-edit-field:visible').count(), 0);
      }
      const readerMore = async () => {
        await reader.locator('#reader-menu').tap();
        await page.getByRole('menuitem', { name: 'Edit', exact: true }).tap();
      };
      await check(page, reader, plain, key + '-reader', width === 390 ? readerMore : dbl, { mobile: width === 390, reader: true });
      assert.deepEqual(problems, []);
    } finally { await context.close(); }
  }
} finally {
  await writeFile(join(output, 'geometry.json'), JSON.stringify(results, null, 2) + '\n');
  await browser?.close();
  fixture.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null }, errors());
}
