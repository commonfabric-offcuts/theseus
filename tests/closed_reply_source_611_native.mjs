import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const { chromium } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const [output, select] = process.argv.slice(2);
await mkdir(output, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const commit = async request => {
  const receipt = await control(request);
  assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
  return receipt.result;
};
const cases = [
  { name: 'newest-tell', target: 2, width: 1280, theme: 'dark', intent: 'tell', words: 'Thanks for the clear update.' },
  { name: 'older-ask', target: 1, width: 390, theme: 'light', intent: 'ask', words: 'Can you send the timetable?' },
  { name: 'older-refused', target: 1, width: 1280, theme: 'light', intent: 'tell', refused: true, words: 'I saved the local update.' },
  { name: 'root-tell', target: 0, width: 390, theme: 'dark', intent: 'tell', words: 'Thanks for the original note.' },
  { name: 'previous-answer', target: 2, width: 1280, theme: 'dark', intent: 'ask', answered: true, words: 'Can you confirm the room?' },
];
let browser;
try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  browser = await chromium.launch({ executablePath: process.env.AIM_CHROME });
  for (const { name, target, width, theme, intent, refused, answered, words } of cases) {
    if (select && select !== name) continue;
    const topic = 'reply-source-' + name;
    await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Reply source' }] });
    const post = (label, body, post_args, sender = agent) => commit({ method: 'agent_message', operation_id: topic + label,
      topic_id: topic, sender, join: true, whole_topic: true, read: true, body, post_args });
    const { message_id: root } = await post('-root', answered ? 'When is the session?' : 'Original schedule.', {
      divergence_reason: 'Isolated closed reply source fixture.',
      ...(!answered && { intent: 'tell', addressees: [actor] }),
    }, answered ? actor : agent);
    const ids = [root];
    for (const [index, body] of ['The earlier schedule.', 'The latest schedule.'].entries()) {
      const result = await post('-reply-' + index, body, { reply_to: root,
        reply_without_quote: 'Isolated closed reply source fixture.', intent: 'tell', addressees: [actor] });
      ids.push(result.message_id);
    }
    await commit({ method: 'stack_act', sender: agent, kind: 'stack.cover', operation_id: topic + '-cover',
      message_id: root, args: { nature: 'Tracking', stands: 'Track the schedule.' } });
    await commit({ method: 'stack_act', sender: actor, kind: 'stack.level', operation_id: topic + '-fold',
      message_id: root, args: { level: 'folded' } });

    const page = await browser.newPage({ viewport: { width, height: 850 }, hasTouch: width === 390, colorScheme: theme,
      reducedMotion: 'reduce' });
    if (theme === 'light') await page.addInitScript(() => localStorage.setItem('theseus-look', 'paper'));
    page.setDefaultTimeout(10000);
    const pageErrors = [];
    page.on('pageerror', error => pageErrors.push(error.message));
    let release;
    try {
      await page.goto(origin + '/?' + new URLSearchParams({ topic }));
      await page.locator('body[data-ready=true]').waitFor();
      const section = page.locator(`#messages .reply-stack[data-stack="${root}"]`);
      const record = section.locator(':scope > .stack-record-toggle');
      const chevron = section.locator(':scope > .stack-toggle');
      const source = section.locator(`.message-card[data-id="${ids[target]}"]`);
      const sourceWords = source.locator(':scope > .message-preview');
      const sourceText = [answered ? 'When is the session?' : 'Original schedule.',
        'The earlier schedule.', 'The latest schedule.'][target];
      const field = page.locator(`#reply-${ids[target]}-writing-body`);
      const send = page.locator(`#reply-${ids[target]}-send`);
      const pending = section.locator('[data-pending-send]');
      if (answered) await section.locator('.stack-answer-reply').waitFor();
      const checkClosed = async (phase, next) => {
        assert.equal(await record.getAttribute('aria-expanded'), 'false', phase + ' leaves the Record closed');
        assert.equal(await chevron.getAttribute('data-state'), 'folded', phase + ' leaves the dossier folded');
        assert.equal(await sourceWords.isVisible(), true, phase + ' keeps the full source card visible');
        if (phase !== 'Active writing') {
          const previews = section.locator('.stack-record-preview:visible, .stack-answer-reply:visible');
          assert.equal(await previews.filter({ hasText: sourceText }).count(), 0, phase + ' shows one copy of the source');
        }
        if (next) assert.ok(await next.evaluate((reply, sourceId) => {
          const earlier = reply.closest('.reply-stack').querySelector(`.message-card[data-id="${sourceId}"]`);
          return earlier && Boolean(earlier.compareDocumentPosition(reply) & Node.DOCUMENT_POSITION_FOLLOWING);
        }, ids[target]), phase + ' puts the source above the reply');
      };
      await record.click();
      await source.waitFor();
      if (!await sourceWords.isVisible()) await source.locator(':scope > .message-folded').click();
      await sourceWords.click();
      await field.fill(words);
      await page.locator(`#reply-${ids[target]}-who-chip`).click();
      await page.locator(`#reply-${ids[target]}-intent-row [data-intent="${intent}"]`).click();
      await page.locator(`#reply-${ids[target]}-who-done`).click();
      await send.locator('.send-word').getByText(intent === 'ask' ? 'Ask' : 'Tell', { exact: true }).waitFor();
      await record.click();
      await checkClosed('Active writing');

      const held = new Promise(resolve => { release = resolve; });
      await page.route('**/api/command', async route => {
        const command = route.request().postDataJSON();
        if (command?.kind !== 'message.send') return route.continue();
        await held;
        if (!refused) return route.continue();
        return route.fulfill({ json: { instance_id: command.instance_id, operation_id: command.operation_id,
          kind: command.kind, recorded: true, status: 'rejected',
          error: { code: 'FIXTURE_REFUSAL', message: 'The test refused this send.' } } });
      });
      const response = page.waitForResponse(event => event.request().postDataJSON()?.kind === 'message.send');
      response.catch(() => {});
      await send.click();
      await pending.getByText('Sending…', { exact: true }).waitFor();
      await field.waitFor({ state: 'hidden' });
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      await checkClosed('Sending', pending);
      await page.screenshot({ path: join(output, name + '-pending.png') });
      release();
      let receipt = await (await response).json();
      assert.equal(receipt.status, refused ? 'rejected' : 'committed');
      if (refused) {
        await field.waitFor();
        assert.equal(await field.inputValue(), words);
        await checkClosed('Draft recovery');
        assert.equal(await section.locator('.message-card[data-id]:visible').getByText(words, { exact: true }).count(), 0);
        await page.screenshot({ path: join(output, name + '-restored.png') });
        await page.unroute('**/api/command');
        const retry = page.waitForResponse(event => event.request().postDataJSON()?.kind === 'message.send');
        retry.catch(() => {});
        await send.click();
        receipt = await (await retry).json();
        assert.equal(receipt.status, 'committed');
      }
      await section.locator(`[data-pending-send="${receipt.result.submission_id}"]`).waitFor({ state: 'detached' });
      const confirmed = intent === 'ask' ? section.locator(`[data-pending-question="${receipt.result.message_id}"]`)
        : section.locator(`.message-card[data-id="${receipt.result.message_id}"]`);
      await confirmed.waitFor();
      await checkClosed('Confirmation', confirmed);
      assert.equal(await section.getByText(words, { exact: true }).filter({ visible: true }).evaluateAll(nodes =>
        nodes.filter(node => !node.closest('[data-send-state="refused"]')).length), 1);
      assert.deepEqual(pageErrors, []);
      await page.screenshot({ path: join(output, name + '-settled.png') });
      console.log(JSON.stringify({ name, target: ids[target], intent, width, theme, refused: Boolean(refused) }));
    } catch (error) {
      await page.screenshot({ path: join(output, name + '-failure.png') }).catch(() => {});
      throw error;
    } finally { release?.(); await page.close(); }
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  assert.deepEqual(await exit, { code: 0, signal: null }, errors());
}
