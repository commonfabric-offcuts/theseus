import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [output] = process.argv.slice(2);
await mkdir(output, { recursive: true });
const { chromium } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--other-person']);
const { control, exit, errors } = fixtureControl(fixture);
const report = { cases: [] };
let browser;

const passage = 'The session starts at ten.';
const body = 'I will bring the notes.';

try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  browser = await chromium.launch({ executablePath: process.env.AIM_CHROME });
  for (const [width, input] of [[390, 'upper tap'], [390, 'lower tap'], [1280, 'Enter'], [1280, 'Space']]) {
    const phone = width === 390;
    const key = width + '-' + input.replace(' ', '-').toLowerCase();
    const topic = 'inline-reply-line-' + key;
    await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Planning session' }] });
    const post = async (key, words, args = {}) => {
      const receipt = await control({ method: 'agent_message', operation_id: topic + '-' + key,
        topic_id: topic, sender: agent, body: words, ...args });
      assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
      return receipt.result.message_id;
    };
    const root = await post('root', passage, { whole_topic: true, join: true, read: true,
      post_args: { divergence_reason: 'This fixture needs a distinct dossier with repeated replies.' } });
    await post('earlier', 'The room is ready.', { reply_to: root, read: true,
      reply_without_quote: 'This is a note about the whole planning session.' });
    const reply = key => post(key, body, { reply_to: root, addressees: [actor],
      reply_passage: { source: { kind: 'message', id: root, revision: 1 }, start: 0, end: passage.length } });
    const first = await reply('quote');
    const next = await reply('repeated-quote');
    const plain = await post('one-line', 'I have the notes.', { sender: 'fixture-other-person', join: true,
      reply_to: root, addressees: [actor] });
    const level = await control({ method: 'stack_act', operation_id: topic + '-open', sender: actor,
      kind: 'stack.level', message_id: root, args: { level: 'open' } });
    assert.equal(level.status, 'committed', JSON.stringify(level));

    const context = await browser.newContext({ viewport: { width, height: 880 }, isMobile: phone,
      hasTouch: phone, reducedMotion: 'reduce' });
    const page = await context.newPage();
    const result = { width, input, errors: [] };
    report.cases.push(result);
    page.on('pageerror', error => result.errors.push(error.message));
    page.setDefaultTimeout(9000);
    try {
      await page.goto(origin + '/?' + new URLSearchParams({ topic }));
      await page.locator('body[data-ready=true]').waitFor();
      const card = id => page.locator(`#messages .message-card[data-id="${id}"]`);
      const controlCard = card(first), markedCard = card(next);
      const marker = markedCard.locator('.md-quote .reply-echo-marker');
      await marker.waitFor();
      assert.equal(await controlCard.locator('.reply-echo-marker').count(), 0);
      assert.match(await marker.getAttribute('data-words'), /^↩ /);
      const geometry = element => element.evaluate(node => {
        const firstLine = node.querySelector('.md-quote > .md-p');
        const body = node.querySelector('.message-preview > .md-p');
        const line = firstLine.getBoundingClientRect();
        const button = firstLine.querySelector('.reply-echo-marker');
        return {
          lineHeight: line.height,
          bodyOffset: body.getBoundingClientRect().top - line.top,
          buttonWidth: button?.getBoundingClientRect().width ?? null,
          buttonHeight: button?.getBoundingClientRect().height ?? null,
        };
      });
      result.without = await geometry(controlCard);
      result.with = await geometry(markedCard);
      if (phone) assert.ok(result.with.buttonHeight >= 44, 'the button keeps its touch height');
      await controlCard.scrollIntoViewIfNeeded();
      await page.screenshot({ path: join(output, key + '-quote.png') });
      if (phone) {
        const { buttonWidth, buttonHeight } = result.with;
        const y = input === 'upper tap' ? 7 : buttonHeight - 7;
        await marker.tap({ position: { x: buttonWidth / 2, y } });
      } else {
        await marker.focus();
        assert.equal(await marker.evaluate(button => button.matches(':focus-visible')), true);
        result.focusRingHeight = await marker.evaluate(button => {
          const style = getComputedStyle(button);
          return button.getBoundingClientRect().height + 2 * (parseFloat(style.outlineWidth) + parseFloat(style.outlineOffset));
        });
        await page.screenshot({ path: join(output, key + '-focus.png') });
        await page.keyboard.press(input);
      }
      await page.waitForFunction(id => document.activeElement?.dataset.id === id, root);
      result.focusedSource = true;
      const shortCard = card(plain);
      const preview = shortCard.locator(':scope > .message-preview');
      await preview.locator('.reply-echo-marker').waitFor();
      assert.equal(await preview.locator('.md-quote').count(), 0);
      await preview.locator(':scope > .md-p').click();
      await page.locator(`#reply-${plain}-writing-body`).waitFor();
      assert.equal(await shortCard.getAttribute('data-card-reply'), '');
      result.composer = await preview.evaluate(node => {
        const marker = node.querySelector('.reply-echo-marker').getBoundingClientRect();
        const pane = node.getBoundingClientRect();
        return { clientHeight: node.clientHeight, scrollHeight: node.scrollHeight,
          overflowY: getComputedStyle(node).overflowY, markerHeight: marker.height,
          topRoom: marker.top - pane.top, bottomRoom: pane.bottom - marker.bottom };
      });
      await page.screenshot({ path: join(output, key + '-composer.png') });
      assert.deepEqual(result.errors, []);
    } catch (error) {
      result.failure = error.stack;
      throw error;
    } finally {
      await context.close();
    }
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  report.browserClosed = !browser?.isConnected();
  report.fixture = await exit;
  report.fixtureErrors = errors();
  await writeFile(join(output, 'report.json'), JSON.stringify(report, null, 2) + '\n');
}
assert.equal(report.fixture.code, 0);
assert.equal(report.fixtureErrors, '');
for (const result of report.cases) {
  assert.equal(result.composer.overflowY, 'auto');
  assert.equal(result.composer.scrollHeight, result.composer.clientHeight, `${result.width}px one-line composer has no extra scroll`);
  assert.ok(result.composer.topRoom >= 0 && result.composer.bottomRoom >= 0, `${result.width}px composer shows the full button`);
  assert.equal(result.with.lineHeight, result.without.lineHeight, `${result.width}px quote line height`);
  assert.equal(result.with.bodyOffset, result.without.bodyOffset, `${result.width}px quote-to-body spacing`);
  if (result.focusRingHeight !== undefined) assert.ok(result.focusRingHeight <= result.without.lineHeight, 'desktop focus fits the line');
}
