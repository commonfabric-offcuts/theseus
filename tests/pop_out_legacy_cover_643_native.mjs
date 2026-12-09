import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [output] = process.argv.slice(2);
assert.ok(output);
await mkdir(output, { recursive: true });
const { chromium } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const quote = 'The schedule is ready.';
const writer = 'Bartholomew Alexander Montgomery Sinclair';
const commit = async args => {
  const receipt = await control(args);
  assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
  return receipt.result;
};

// Core requires a kind for new covers. Expose the original pre-birth
// projection in this fixture, while keeping the real cover ID and revision.
function legacyProjection(value) {
  if (!value || typeof value !== 'object') return;
  if (value.stands === quote && value.birth) {
    delete value.birth;
    delete value.sections;
    delete value.owner_name;
  }
  for (const child of Object.values(value)) legacyProjection(child);
}

async function drag(page, from, to) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 10 });
  await page.mouse.up();
}

async function selectSentence(page, words) {
  await words.scrollIntoViewIfNeeded();
  const [start, end] = await words.evaluate((node, sentence) => {
    const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
    for (let text = walker.nextNode(); text; text = walker.nextNode()) {
      const from = text.textContent.indexOf(sentence);
      if (from < 0) continue;
      const range = document.createRange();
      range.setStart(text, from);
      range.setEnd(text, from + sentence.length);
      const rect = range.getBoundingClientRect();
      const y = rect.y + rect.height / 2;
      return [{ x: rect.left + .2, y }, { x: rect.right - .2, y }];
    }
    throw Error('The standing sentence was not drawn.');
  }, quote);
  await drag(page, start, end);
  assert.equal(await page.evaluate(() => getSelection().toString()), quote);
}

let browser;
try {
  const { origin, agent } = await control({ method: 'ready' });
  await control({ method: 'actor_name', actor_id: agent, name: writer });
  browser = await chromium.launch({ executablePath: process.env.AIM_CHROME });
  for (const theme of ['light', 'dark']) {
    const topic = 'legacy-cover-' + theme;
    await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Workshop covers' }] });
    const root = async (suffix, body, stands) => {
      const { message_id: id } = await commit({
        method: 'agent_message', sender: agent, join: true, whole_topic: true,
        topic_id: topic, operation_id: topic + suffix, source: 'topic', body,
        post_args: { divergence_reason: 'Isolated cover-window fixture.' },
      });
      await commit({
        method: 'stack_act', sender: agent, kind: 'stack.cover', message_id: id,
        operation_id: topic + suffix + '-cover', args: { nature: 'Tracking', stands },
      });
      return id;
    };
    const legacy = await root('-legacy', 'Workshop schedule', quote);
    const structured = await root('-structured', 'Workshop reception', 'The reception table is ready.');

    const context = await browser.newContext({ viewport: { width: 1280, height: 880 }, colorScheme: theme, reducedMotion: 'reduce' });
    try {
      if (theme === 'light') await context.addInitScript(() => localStorage.setItem('theseus-look', 'paper'));
      const page = await context.newPage(), problems = [];
      page.setDefaultTimeout(8500);
      page.on('pageerror', error => problems.push(error.message));
      await page.route('**/api/view', async route => {
        const response = await route.fetch();
        const json = await response.json();
        legacyProjection(json);
        await route.fulfill({ response, json });
      });
      await page.goto(origin + '/?topic=' + topic);
      await page.locator('body[data-ready=true]').waitFor();
      const feed = page.locator(`#messages [data-cover-window-source="${legacy}"]`);
      const panel = id => page.locator(`[data-window-cover="${id}"]`);
      const legacyWindow = panel(legacy), structuredWindow = panel(structured);
      const feedWords = feed.locator('.cover-stands');
      await feedWords.waitFor();
      assert.equal(await feed.locator('.cover-header-content').count(), 0);
      await selectSentence(page, feedWords);
      assert.equal(await legacyWindow.count(), 0, 'dragging the sentence in the feed selects it');
      await page.evaluate(() => getSelection().removeAllRanges());
      await feed.getByRole('button', { name: 'Pop out cover' }).press('Enter');
      await legacyWindow.waitFor();

      const words = legacyWindow.locator('.cover-stands');
      const coverRow = legacyWindow.locator('.message-window-header');
      await coverRow.getByText('Cover', { exact: true }).waitFor();
      assert.equal(await coverRow.locator('.cover-keeper').textContent(), writer);
      const originalBox = await legacyWindow.boundingBox();
      await selectSentence(page, words);
      assert.deepEqual(await legacyWindow.boundingBox(), originalBox, 'the cover stays still while selecting its words');
      await page.keyboard.press('Enter');
      const draft = page.locator(`#reply-${legacy}-writing-body`);
      await draft.waitFor();
      assert.match(await draft.inputValue(), /> The schedule is ready\./);
      await draft.fill('');
      await draft.press('Escape');

      await words.click();
      assert.equal(await legacyWindow.getAttribute('data-folded'), 'false', 'the sentence is not the fold handle');
      const otherFeed = page.locator(`#messages [data-cover-window-source="${structured}"]`);
      await otherFeed.getByRole('button', { name: 'Pop out cover' }).press('Enter');
      await structuredWindow.waitFor();

      // Reposition and resize by the actual handles, then capture both cards.
      for (const [window, left] of [[legacyWindow, 40], [structuredWindow, 482]]) {
        const box = await window.boundingBox();
        const row = await window.locator('.message-window-header').boundingBox();
        const from = { x: row.x + 7, y: row.y + row.height / 2 };
        await drag(page, from, { x: from.x + left - box.x, y: from.y + 60 - box.y });
        assert.ok(Math.abs((await window.boundingBox()).x - left) <= 1);
      }
      const picture = async (width, state) => {
        await page.mouse.move(1000, 60);
        const left = await legacyWindow.boundingBox(), right = await structuredWindow.boundingBox();
        const x = Math.floor(left.x), y = Math.floor(Math.min(left.y, right.y));
        await page.screenshot({ path: join(output, `${theme}-${width}-${state}.png`),
          clip: { x, y, width: Math.ceil(right.x + right.width - x),
            height: Math.ceil(Math.max(left.y + left.height, right.y + right.height) - y) } });
      };
      for (const width of [400, 288]) {
        for (const window of [legacyWindow, structuredWindow]) {
          const box = await window.boundingBox();
          if (Math.round(box.width) !== width) {
            const grip = await window.locator('.message-window-resize').boundingBox();
            const from = { x: grip.x + 8, y: grip.y + 8 };
            await drag(page, from, { x: from.x + width - box.width, y: from.y });
          }
          assert.equal(Math.round((await window.boundingBox()).width), width);
          const controls = window.locator('.message-window-actions');
          assert.deepEqual(await controls.locator('button:visible').allTextContents(), ['↻', '⋯', '✕']);
        }
        if (width === 288) assert.ok(await coverRow.locator('.cover-keeper').evaluate(el => el.scrollWidth > el.clientWidth));
        await picture(width, 'open');
        await coverRow.getByText('Cover', { exact: true }).click();
        await structuredWindow.locator('.message-window-header .cover-nature').click();
        for (const window of [legacyWindow, structuredWindow]) {
          assert.equal(await window.getAttribute('data-folded'), 'true');
          assert.deepEqual(await window.locator('.message-window-actions button:visible').allTextContents(), ['⋯', '✕']);
        }
        await picture(width, 'folded');
        await legacyWindow.getByRole('button', { name: 'Expand cover window' }).click();
        await structuredWindow.getByRole('button', { name: 'Expand cover window' }).click();
      }
      await legacyWindow.getByRole('button', { name: 'Close (Esc)' }).click();
      await feedWords.waitFor();
      await selectSentence(page, feedWords);
      assert.deepEqual(problems, []);
      console.log(`${theme}: native selection and quote return passed at the legacy cover; both widths captured`);
    } finally { await context.close(); }
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null }, errors());
}
