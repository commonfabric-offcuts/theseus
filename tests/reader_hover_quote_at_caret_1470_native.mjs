import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [output, engine, filter = '.'] = process.argv.slice(2);
assert.ok(output && ['chromium', 'webkit'].includes(engine));
const { [engine]: browserType } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--images', '--media']);
const { control, exit, errors } = fixtureControl(fixture);
const words = 'The ferry leaves at noon.';
const quote = '> ' + words;
const cases = [];
const faults = [];
let browser;
await mkdir(output, { recursive: true });

try {
  const facts = await control({ method: 'ready' });
  const topic = 'reader-hover-at-caret';
  await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Ferry notes' }] });
  const sent = await control({ method: 'agent_message', sender: 'person', source: 'topic', topic_id: topic, join: true,
    operation_id: 'reader-hover-source', body: words,
    divergence_reason: 'Independent native Reader hover fixture.' });
  assert.equal(sent.status, 'committed', JSON.stringify(sent));
  const id = sent.result.message_id;
  const picture = await control({ method: 'agent_message', sender: facts.agent, source: 'topic', topic_id: topic, join: true,
    operation_id: 'reader-hover-picture', body: 'A picture from the harbor.',
    attachments: [{ name: 'ferry.png', image: 'screen.png' }],
    divergence_reason: 'Independent native Reader image picker fixture.' });
  assert.equal(picture.status, 'committed', JSON.stringify(picture));
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce' });
  await context.addInitScript(instance => {
    localStorage.setItem(JSON.stringify(['aim-next', instance, 'reader-layout', 'mode']), 'wide');
  }, facts.instance_id);
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  page.on('pageerror', error => faults.push(error.message));
  await page.goto(`${facts.origin}/?topic=${topic}&message=${id}`);
  const reader = page.locator('#reader[open]');
  const source = reader.locator('#source-body');
  const passage = source.getByText(words, { exact: true });
  const field = reader.locator('#writing-body');
  await passage.waitFor();

  const lit = () => source.locator('.hover-quote').count();
  const away = () => reader.locator('#reader-title').hover();
  const hover = async (target = passage) => {
    await target.scrollIntoViewIfNeeded();
    const at = await target.evaluate(element => {
      const text = document.createTreeWalker(element, NodeFilter.SHOW_TEXT).nextNode();
      const range = document.createRange();
      range.setStart(text, 1); range.setEnd(text, 2);
      const box = range.getBoundingClientRect();
      return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    });
    await target.page().mouse.move(at.x - 4, at.y);
    await target.page().mouse.move(at.x, at.y);
  };
  const draft = async (value, start = value.length, end = start) => {
    await away();
    await field.fill(value);
    await field.evaluate((box, [from, to]) => box.setSelectionRange(from, to), [start, end]);
  };
  const placed = async (body, start) => {
    assert.deepEqual(await field.evaluate(box => ({
      body: box.value, start: box.selectionStart, end: box.selectionEnd, focused: box === document.activeElement,
    })), { body, start, end: start, focused: true });
    assert.equal(await lit(), 0);
  };
  const check = async (name, run) => {
    if (!new RegExp(filter).test(name)) return;
    const step = { name };
    cases.push(step);
    try {
      await run();
      step.passed = true;
    } catch (error) {
      step.error = error.message;
      await context.pages().at(-1).screenshot({ path: join(output, 'failure.png') });
      throw error;
    }
  };

  await check('typing preserves a fresh hover and Return quotes in the middle', async () => {
    await draft('Before\n\nAfter', 6);
    await hover();
    assert.equal(await lit(), 1, 'a new hover lights while the draft field owns focus');
    await page.keyboard.type('!');
    assert.equal(await lit(), 1, 'typing leaves the active source passage lit');
    await page.screenshot({ path: join(output, 'hover-while-writing.png') });
    await page.keyboard.press('Enter');
    const before = 'Before!\n\n' + quote + '\n\n';
    await placed(before + 'After', before.length);
    await page.screenshot({ path: join(output, 'quote-at-caret.png') });
    await page.keyboard.press('Enter');
    await placed(before + '\nAfter', before.length + 1);
  });

  await check('start, append, and replacement keep exactly one blank separator', async () => {
    for (const [value, start, end, before, after] of [
      ['After', 0, 0, '', 'After'],
      ['Before\n', 7, 7, 'Before\n\n', ''],
      ['Before\nremove\nAfter', 7, 13, 'Before\n\n', 'After'],
      ['Before\n\nAfter', 7, 7, 'Before\n\n', 'After'],
      ['Before\n\nAfter', 6, 6, 'Before\n\n', 'After'],
    ]) {
      await draft(value, start, end);
      await hover();
      await page.keyboard.press('Enter');
      const prefix = before + quote + '\n\n';
      await placed(prefix + after, prefix.length);
    }
  });

  await check('focus, pointer leave, Shift Return and Escape keep their own actions', async () => {
    await draft('Writing');
    await source.focus();
    await hover();
    assert.equal(await lit(), 1);
    await field.focus();
    assert.equal(await lit(), 0, 'focusing the draft clears the old source light');
    await hover();
    assert.equal(await lit(), 1);
    await page.keyboard.press('Shift+Enter');
    assert.equal(await field.inputValue(), 'Writing\n');
    assert.equal(await lit(), 1, 'Shift Return is a writing edit');
    await page.keyboard.press('Escape');
    await reader.waitFor();
    await placed('Writing\n', 8);
    await hover();
    assert.equal(await lit(), 1);
    await away();
    assert.equal(await lit(), 0, 'leaving the source clears its hover');
    await page.keyboard.press('Enter');
    await placed('Writing\n\n', 9);
  });

  await check('copy keeps the selected composer words while the source is lit', async () => {
    await draft('Copy these words', 5, 10);
    await field.evaluate(box => {
      box.addEventListener('copy', event => {
        const selected = box.value.slice(box.selectionStart, box.selectionEnd);
        queueMicrotask(() => { window.copyReceipt = { selected, prevented: event.defaultPrevented }; });
      }, { once: true });
    });
    await hover();
    assert.equal(await lit(), 1);
    const copy = await page.evaluate(() => /mac/i.test(navigator.platform) ? 'Meta+c' : 'Control+c');
    await page.keyboard.press(copy);
    await page.waitForFunction(() => window.copyReceipt);
    assert.deepEqual(await page.evaluate(() => window.copyReceipt), { selected: 'these', prevented: false });
    assert.equal(await lit(), 1);
  });

  await check('mid-draft quoting reveals the caret without scrolling to the bottom', async () => {
    const before = Array.from({ length: 60 }, (_, i) => `Earlier draft line ${i + 1}.`).join('\n') + '\n\n';
    const after = Array.from({ length: 60 }, (_, i) => `Later draft line ${i + 1}.`).join('\n');
    await draft(before + after, before.length);
    await hover();
    await page.keyboard.press('Enter');
    const prefix = before + quote + '\n\n';
    await placed(prefix + after, prefix.length);
    await field.evaluate(box => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const scroll = await field.evaluate(box => ({ top: box.scrollTop, maximum: box.scrollHeight - box.clientHeight }));
    assert.ok(scroll.top > 0 && scroll.top < scroll.maximum - 20, JSON.stringify(scroll));
  });

  await check('Note and source edit own their input and pointer lighting can be disabled', async () => {
    await draft('Reply text');
    await hover();
    await reader.locator('#plus-button').click();
    await reader.locator('#toggle-note').click();
    await field.fill('Private note');
    await hover();
    assert.equal(await lit(), 0);
    await page.keyboard.press('Enter');
    await placed('Private note\n', 13);
    await reader.locator('#note-chip').click();
    assert.equal(await field.inputValue(), 'Reply text');
    await field.focus();
    await hover();
    await passage.click();
    const editing = reader.locator('#message-edit-field');
    await editing.waitFor();
    assert.equal(await lit(), 0);
    await page.keyboard.press('Escape');
    await editing.waitFor({ state: 'hidden' });
    await draft('Reply text');
    await hover();
    assert.equal(await lit(), 1);
    await page.evaluate(() => { document.documentElement.dataset.pointerLight = 'off'; });
    await source.locator('.hover-quote').waitFor({ state: 'detached' });
    await away();
    await hover();
    assert.equal(await lit(), 0);
    await page.keyboard.press('Enter');
    await placed('Reply text\n', 11);
    await page.evaluate(() => { delete document.documentElement.dataset.pointerLight; });
  });

  await check('open mention and image pickers take Return first', async () => {
    await draft('For @');
    const mention = reader.locator('#writing-body-mentions [role=option]').first();
    await mention.waitFor();
    await page.keyboard.press('ArrowDown');
    await hover();
    assert.equal(await lit(), 1);
    await page.keyboard.press('Enter');
    assert.match(await field.inputValue(), /^For @\S+\s*$/);
    await draft('#img');
    const image = reader.locator('#writing-body-images [role=option]').first();
    await image.waitFor();
    await hover();
    assert.equal(await lit(), 1);
    await page.keyboard.press('Enter');
    await reader.locator('#writing-attachments').getByText('ferry.png', { exact: false }).first().waitFor();
    assert.equal(await field.inputValue(), '');
  });

  await check('scrolling the source disarms a passage that leaves the pointer', async () => {
    const passages = Array.from({ length: 60 }, (_, i) => `Passage ${i + 1} about the harbor.`);
    const long = await control({ method: 'agent_message', sender: 'person', source: 'topic', topic_id: topic,
      operation_id: 'reader-hover-long-source', body: passages.join('\n\n') });
    assert.equal(long.status, 'committed', JSON.stringify(long));
    const scrolledPage = await context.newPage();
    scrolledPage.setDefaultTimeout(8000);
    scrolledPage.on('pageerror', error => faults.push(error.message));
    await scrolledPage.goto(`${facts.origin}/?topic=${topic}&message=${long.result.message_id}`);
    const scrolledReader = scrolledPage.locator('#reader[open]');
    const scrolledSource = scrolledReader.locator('#source-body');
    const scrolledField = scrolledReader.locator('#writing-body');
    const scrollLight = scrolledSource.locator('.hover-quote');
    const first = scrolledSource.getByText(passages[0], { exact: true });
    await first.waitFor();
    await scrolledField.fill('Writing');
    await hover(first);
    assert.equal(await scrollLight.count(), 1);
    await first.evaluate(element => {
      const source = element.closest('#source-body');
      const observe = () => {
        if (element.getBoundingClientRect().bottom > source.getBoundingClientRect().top) return;
        source.dataset.scrollTestSeen = 'true';
        source.removeEventListener('scroll', observe);
      };
      source.addEventListener('scroll', observe);
    });
    await scrolledPage.mouse.wheel(0, 660);
    await scrolledReader.locator('#source-body[data-scroll-test-seen=true]').waitFor();
    assert.equal(await scrollLight.count(), 0, 'a passage above the source viewport is no longer armed');
    await scrolledPage.keyboard.press('Enter');
    assert.equal(await scrolledField.inputValue(), 'Writing\n');
    assert.equal(await scrolledField.evaluate(box => box.selectionStart), 8);
    const next = scrolledSource.getByText(passages[35], { exact: true });
    await hover(next);
    assert.equal(await scrollLight.count(), 1);
    await scrolledPage.keyboard.press('Enter');
    const replayed = 'Writing\n\n> ' + passages[35];
    assert.ok((await scrolledField.inputValue()).startsWith(replayed), 'a fresh pointer move can arm a visible passage');
  });
  assert.ok(cases.length);
  assert.deepEqual(faults, []);
  await context.close();
} finally {
  await browser?.close();
  fixture.stdin.end();
  const fixtureExit = await exit;
  await writeFile(join(output, 'report.json'), JSON.stringify({ engine, cases, faults, fixtureExit, errors: errors() }, null, 2) + '\n');
  assert.deepEqual(fixtureExit, { code: 0, signal: null });
}
