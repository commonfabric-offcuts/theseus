import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [output, only = '.'] = process.argv.slice(2);
assert.ok(output);
await mkdir(output, { recursive: true });
const { chromium } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const committed = receipt => (assert.equal(receipt.status, 'committed', JSON.stringify(receipt)), receipt.result);
const heading = 'Workshop arrival plan';
const question = 'Which entrance should volunteers use?';
const options = ['North entrance', 'East entrance'];
const chart = {
  version: 1, kind: 'dev_releases', gap_cap_minutes: 60, lead_cap_minutes: 120,
  releases: Array.from({ length: 5 }, (_, n) => ({
    release: n + 1, deployed_ms: Date.UTC(2026, 11, 4, 15, n * 15),
    gap_minutes: 15 + n, median_10_minutes: 16, lead_minutes: 25 + n, items: [],
  })),
};
const chartText = heading + '\n\n' + '```theseus-chart\n' + JSON.stringify(chart) + '\n```';
let browser;

try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  browser = await chromium.launch({ executablePath: process.env.AIM_CHROME });
  for (const mode of ['plain', 'chart']) for (const width of [390, 1280]) for (const colorScheme of ['light', 'dark']) {
    const name = mode + '-' + width + '-' + colorScheme;
    if (!new RegExp(only).test(name)) continue;
    const topic = 'dossier-pair-' + name;
    await control({ method: 'navigation_topics', topics: [{ id: topic, title: heading }] });
    const post = (key, body, fields = {}) => control({ method: 'agent_message', operation_id: name + '-' + key,
      topic_id: topic, whole_topic: true, body, ...fields }).then(committed);
    const root = await post('root', 'What time should the volunteers arrive?', { sender: 'person' });
    await control({ method: 'stack_act', operation_id: name + '-cover', sender: actor,
      kind: 'stack.cover', message_id: root.message_id, args: { nature: 'Tracking', stands: mode === 'chart' ? chartText : heading } }).then(committed);
    const answer = await post('answer', 'Ask the volunteers to arrive at 8:30 AM.', { sender: agent, join: true,
      post_args: { reply_to: root.message_id, addressees: [actor], intent: 'tell',
        reply_without_quote: 'The fixture answers the complete question.' } });
    const ask = await post('decision', question, { sender: agent,
      post_args: { reply_to: root.message_id, addressees: [actor], intent: 'ask',
        reply_without_quote: 'The fixture keeps this choice beside the original question.',
        ask_wait: { root_id: root.message_id, cover_revision: 1, questions: [{
          actor_id: actor, text: question, options, default: options[0], reason: null,
        }] } } });
    await control({ method: 'stack_act', operation_id: name + '-fold', sender: actor,
      kind: 'stack.level', message_id: root.message_id, args: { level: 'folded' } }).then(committed);
    const context = await browser.newContext({ viewport: { width, height: 1024 }, colorScheme, reducedMotion: 'reduce' });
    let releaseReading;
    const held = new Promise(resolve => { releaseReading = resolve; });
    const readRanges = [];
    try {
      if (colorScheme === 'light') await context.addInitScript(() => localStorage.setItem('theseus-look', 'paper'));
      await context.route('**/*', async route => {
        const request = route.request();
        if (new URL(request.url()).origin !== origin) return route.abort();
        let command;
        try { command = request.postDataJSON(); } catch {}
        if (command?.kind === 'topic.read_through' && command.target.topic_id === topic) {
          readRanges.push(command.args);
          await held;
        }
        await route.continue();
      });
      const page = await context.newPage(), pageErrors = [];
      page.on('pageerror', error => pageErrors.push(error.message));
      page.setDefaultTimeout(12_000);
      const visit = async () => {
        await page.goto(origin + '/?topic=' + topic);
        await page.locator('body[data-ready=true]').waitFor();
      };
      await visit();
      const dossier = page.locator(`#messages .reply-stack[data-stack="${root.message_id}"]`);
      const badge = dossier.locator('.stack-head .stack-new-action');
      const pair = dossier.locator('.stack-answer-pair');
      const decision = dossier.locator('.dossier-cover .cover-wait[data-wait-met=false]').filter({ hasText: question });
      await pair.waitFor();
      await decision.waitFor();
      assert.equal(await badge.count(), 1);
      assert.equal((await badge.textContent()).trim(), '· 2 for you');
      assert.equal(await pair.count(), 1);
      assert.match(await pair.textContent(), /You asked:.*What time should the volunteers arrive\?/);
      assert.match(await pair.textContent(), /Answers you.*arrive at 8:30 AM/);
      assert.equal(await decision.count(), 1);
      assert.equal(await decision.getAttribute('data-dossier-ask'), ask.message_id);
      assert.equal(await decision.getByRole('button', { name: options[0] }).count(), 1);
      assert.doesNotMatch(await dossier.locator('.stack-record-toggle').textContent(), /Which entrance|8:30 AM|What time should the volunteers arrive/);
      if (width === 390) {
        const label = await pair.locator('.stack-answer-label').boundingBox();
        const words = await pair.locator('.stack-answer-words').boundingBox();
        assert.ok(words.y >= label.y + label.height, 'the whole answer gets its own space on a phone');
      }
      assert.equal(await dossier.locator('.dev-release-charts').count(), Number(mode === 'chart'));
      const tab = dossier.locator('.stack-head').first();
      await tab.scrollIntoViewIfNeeded();
      const top = await tab.boundingBox(), box = await dossier.boundingBox();
      const left = Math.min(top.x, box.x), right = Math.max(top.x + top.width, box.x + box.width);
      await page.screenshot({ path: join(output, name + '-pair-and-decision.png'), clip: {
        x: Math.max(0, left), y: Math.max(0, top.y - 2), width: Math.min(width, right) - Math.max(0, left),
        height: Math.min(1024, box.y + box.height) - Math.max(0, top.y - 2),
      } });
      if (mode === 'chart') await dossier.screenshot({ path: join(output, name + '-detail.png') });
      await decision.scrollIntoViewIfNeeded();
      await page.waitForFunction(() => document.hasFocus() && document.visibilityState === 'visible');
      releaseReading();
      await page.waitForFunction(id => document.querySelector(`[data-stack="${id}"] .stack-new-action`)?.textContent.includes('1 for you'), root.message_id);
      assert.equal(await decision.getByRole('button', { name: options[0] }).count(), 1, 'reading leaves the decision open');
      assert.ok(readRanges.some(range => range.from_seq <= ask.seq && ask.seq <= range.seq));
      assert.ok(!readRanges.some(range => range.from_seq <= answer.seq && answer.seq <= range.seq), 'the answer preview does not acknowledge the full answer');
      const answerToggle = pair.getByRole('button');
      const answerCard = dossier.locator(`.stack-answer-pair + [data-id="${answer.message_id}"]`);
      const countBeforePeek = await dossier.locator('.stack-count').first().textContent();
      await answerToggle.focus();
      await answerToggle.press('Enter');
      assert.equal(await dossier.getAttribute('data-fold'), 'folded');
      assert.equal(await dossier.locator('.stack-toggle').getAttribute('aria-expanded'), 'false');
      assert.equal(await answerToggle.getAttribute('aria-expanded'), 'true');
      assert.equal(await answerToggle.evaluate(button => button === document.activeElement), true);
      assert.equal(await dossier.locator('.stack-count').first().textContent(), countBeforePeek);
      await answerCard.waitFor();
      assert.equal(await dossier.locator(`[data-id="${answer.message_id}"]`).count(), 1);
      await answerCard.scrollIntoViewIfNeeded();
      await badge.waitFor({ state: 'detached' });
      assert.match(await pair.textContent(), /Answered you/);
      await answerToggle.press('Enter');
      await answerCard.waitFor({ state: 'detached' });
      assert.equal(await answerToggle.getAttribute('aria-expanded'), 'false');
      assert.equal(await answerToggle.evaluate(button => button === document.activeElement), true);
      assert.equal(await dossier.getAttribute('data-fold'), 'folded');
      await visit();
      await pair.waitFor();
      assert.match(await pair.textContent(), /Answered you/);
      assert.equal(await pair.getAttribute('data-unread'), 'false');
      assert.equal(await decision.getByRole('button', { name: options[0] }).count(), 1);
      if (name === 'plain-1280-dark') {
        const { body } = await control({ method: 'agent_view', actor: agent, name: 'source',
          args: { source_ref: { kind: 'message', id: ask.message_id } } });
        assert.ok(body.includes(question));
        await control({ method: 'agent_edit', operation_id: name + '-edit', sender: agent,
          message_id: ask.message_id, body: body.replace(question, 'Which entrance should the volunteers avoid?'),
          revision: 1 }).then(committed);
        await visit();
        await decision.scrollIntoViewIfNeeded();
        assert.equal(await decision.getAttribute('data-dossier-ask'), null, 'old cover words do not report an edited decision');
        assert.equal((await badge.textContent()).trim(), '· 1 for you');
        await badge.click();
        await badge.waitFor({ state: 'detached' });
        assert.equal(await decision.getByRole('button', { name: options[0] }).count(), 1);
      }
      await decision.getByRole('button', { name: options[0] }).click();
      await decision.waitFor({ state: 'detached' });
      assert.deepEqual(pageErrors, []);
      console.log(name + ': one cover decision, two deliveries, quiet revisited answer, and a committed choice');
    } finally {
      releaseReading();
      await context.close();
    }
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  const result = await exit;
  if (result.code !== 0) process.stderr.write(errors());
}
