import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';
import { pngPixels } from './png-bands.mjs';

const { chromium, webkit } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const output = process.argv[2];
await mkdir(output, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--agent-colors']);
const { control, exit, errors } = fixtureControl(fixture);
const build = pencilBuild(['cover-quote-selection.mjs', 'dossier-cover.mjs', 'stack-look.css']);
const topic = 'synthetic-cover-hover';
const author = 'aim-core';

async function seed(actor, kind) {
  const post = async (name, body, args = {}) => {
    const result = await control({ method: 'agent_message', operation_id: kind + '-' + name, source: 'topic',
      sender: author, join: true, topic_id: topic, body, addressees: [actor], intent: 'tell',
      divergence_reason: 'A separate cover hover fixture.', ...args });
    assert.equal(result.status, 'committed', JSON.stringify(result));
    return result.result.message_id;
  };
  const root = await post('root', 'The original ' + kind.toLowerCase() + '.');
  const reply = await post('reply', 'The cover details follow.', { reply_to: root, reply_without_quote: 'The whole request is relevant.' });
  const done = 'Read the first measurement. Check the second at noon.';
  const why = 'Keep a written record of every station.';
  const what = 'Bring the original worksheet to the review.';
  const act = async (action, args) => {
    const result = await control({ method: 'stack_act', kind: 'stack.' + action, sender: author,
      message_id: root, operation_id: kind + '-' + action, args });
    assert.equal(result.status, 'committed', JSON.stringify(result));
  };
  await act('birth', { reply_id: reply, nature: kind, done_when: done });
  await act('cover', { sections: { why, what } });
  return { root, kind, why, what };
}

function changedPixels(a, b, box) {
  let changed = 0;
  for (let y = box.y + 1; y < box.y + box.height - 1; y++) {
    for (let x = box.x + 1; x < box.x + box.width - 1; x++) {
      const left = a.pixel(x, y), right = b.pixel(x, y);
      if (left.some((channel, index) => Math.abs(channel - right[index]) > 24)) changed++;
    }
  }
  return changed;
}

async function verify(page, sample, key) {
  const { root, kind, why, what } = sample;
  await page.waitForFunction(() => document.body.dataset.ready === 'true');
  await verifyPencilBuild(page, build);
  const stack = page.locator(`#messages .reply-stack[data-stack="${root}"]`);
  const cover = stack.locator('.dossier-cover');
  const criterion = cover.locator('.cover-criterion');
  const label = criterion.locator('.cover-label');
  assert.equal(await label.textContent(), kind === 'Feature' ? 'Done when' : 'Answered when');
  const whyRow = cover.locator('.cover-structured-section').filter({ has: page.getByText('Why', { exact: true }) });
  const whatRow = cover.locator('.cover-structured-section').filter({ has: page.getByText('What', { exact: true }) });
  await whyRow.locator('summary').click();
  await whatRow.locator('summary').click();
  await cover.scrollIntoViewIfNeeded();
  const whyWords = whyRow.locator('.cover-section-body').getByText(why, { exact: true });
  const whatWords = whatRow.locator('.cover-section-body').getByText(what, { exact: true });
  const first = 'Read the first measurement.';
  const authored = criterion.locator('[data-cover-quote-part=done_when]');
  await authored.click();
  await label.hover();
  assert.equal(await page.evaluate(() => CSS.highlights.has('cover-lit-passage')), false);
  const bounds = await authored.evaluate((element, text) => {
    const range = document.createRange();
    range.setStart(element.firstChild, 0);
    range.setEnd(element.firstChild, text.length);
    const { left, top, width, height } = range.getBoundingClientRect();
    return { x: Math.ceil(left), y: Math.ceil(top), width: Math.floor(width), height: Math.floor(height) };
  }, first);
  const shot = async () => pngPixels(await page.screenshot({ animations: 'disabled' }));
  const without = await shot();
  const lit = () => page.evaluate(() => [...(CSS.highlights.get('cover-lit-passage') ?? [])].map(range => range.toString().trim()));
  await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
  assert.deepEqual(await lit(), [first]);
  const withFirst = await shot();
  const litPixels = changedPixels(without, withFirst, bounds);
  assert.ok(litPixels > bounds.width * bounds.height / 4, 'the criterion is visibly lit');
  await label.hover();
  assert.deepEqual(await lit(), [first], 'the label retains the passage');
  await criterion.hover({ position: { x: 1, y: 1 } });
  assert.deepEqual(await lit(), [first], 'blank space retains the passage');
  async function hoverWords(locator) {
    const point = await locator.evaluate(element => {
      const range = document.createRange();
      range.selectNodeContents(element);
      const { left, top, width, height } = range.getClientRects()[0];
      return { x: left + width / 2, y: top + height / 2 };
    });
    await page.mouse.move(point.x, point.y);
  }
  await hoverWords(whyWords);
  assert.deepEqual(await lit(), [why]);
  const left = changedPixels(without, await shot(), bounds);
  assert.ok(left < litPixels / 20, `previous passage paint remains on ${left} of ${litPixels} pixels`);
  await hoverWords(whatWords);
  assert.deepEqual(await lit(), [what]);
  await whatRow.locator('summary .cover-section-label').hover();
  assert.deepEqual(await lit(), [what]);
  if (kind === 'Feature') {
    await hoverWords(whatWords);
    await page.mouse.down();
    await page.mouse.up();
    assert.deepEqual(await lit(), [what], 'clicking the lit passage keeps its highlight');
    assert.equal(await whatWords.evaluate(node => {
      const selection = document.getSelection();
      return selection?.isCollapsed && node.contains(selection.anchorNode);
    }), true, 'a plain click still places the native caret');
  }
  await page.screenshot({ path: output + '/' + key + '-hover.png', animations: 'disabled' });
  await page.keyboard.press('Enter');
  const composer = page.locator(`#reply-${root}-composer`);
  const field = composer.locator(`#reply-${root}-writing-body`);
  await field.waitFor();
  assert.equal(await field.inputValue(), '> ' + what + '\n\n');
  assert.equal(await composer.locator('.cover-quote-attribution').textContent(), 'From the cover · What');
  await page.screenshot({ path: output + '/' + key + '-quote.png', animations: 'disabled' });
}

try {
  const { origin, actor } = await control({ method: 'ready' });
  await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Cover hover sample' }] });
  const samples = [await seed(actor, 'Question'), await seed(actor, 'Feature')];
  for (const [name, engine, executablePath] of [
    ['webkit', webkit, process.env.AIM_WEBKIT], ['chromium', chromium, process.env.AIM_CHROME],
  ]) {
    const browser = await engine.launch({ executablePath });
    try {
      for (const sample of samples) {
        const context = await browser.newContext({ viewport: { width: 1280, height: 1000 },
          colorScheme: sample.kind === 'Question' ? 'light' : 'dark', reducedMotion: 'reduce' });
        const key = name + '-' + sample.kind.toLowerCase();
        try {
          const page = await context.newPage();
          page.setDefaultTimeout(8000);
          await page.goto(origin + '/?topic=' + topic);
          await verify(page, sample, key);
        } finally { await context.close(); }
        console.log(key + ' cover hover passed');
      }
    } finally { await browser.close(); }
  }
} finally {
  fixture.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null });
  assert.equal(errors(), '');
}
