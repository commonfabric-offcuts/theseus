import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [output, engine = 'chromium'] = process.argv.slice(2);
assert.ok(output && ['chromium', 'webkit'].includes(engine));
const { [engine]: launcher } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
await mkdir(output, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const topics = [
  { id: 'badge-unread', title: 'Unread only' },
  { id: 'badge-reader', title: 'A question for you' },
  { id: 'badge-mixed', title: 'A question and unread' },
  { id: 'badge-agent', title: 'Waiting on an agent' },
];
const groups = [
  { id: 'badge-done', title: 'An unread Done topic', label: 'Done', state: { state: 'done' } },
  { id: 'badge-archived', title: 'An unread Archived topic', label: 'Archived', state: { archived: true } },
];
const edgeTolerance = 0.5;
const results = [];
const committed = async request => {
  const receipt = await control(request);
  assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
  return receipt.result;
};
let browser;
try {
  const { actor, agent, origin, instance_id: instance } = await control({ method: 'ready' });
  for (const receipt of await control({ method: 'navigation_topics', topics: [...topics, ...groups] })) assert.equal(receipt.status, 'committed');
  const post = (id, body, options = {}) => committed({ method: 'agent_message', operation_id: '1325-' + id,
    topic_id: id, sender: agent, join: true, whole_topic: true, body, ...options });
  const ask = { divergence_reason: 'Separate question for this fixture.', addressees: [actor], intent: 'ask',
    ask_wait: { root_id: null, cover_revision: 0, questions: [{
      actor_id: actor, text: 'Which page?', options: ['First', 'Second'], default: 'First', reason: null,
    }] } };
  const unreadPost = await post('badge-unread', 'An unread update.', {
    post_args: { divergence_reason: 'Separate fixture update.' },
  });
  await committed({ method: 'stack_act', operation_id: '1325-star-unread', kind: 'message.star',
    sender: actor, message_id: unreadPost.message_id, args: { starred: true } });
  await post('badge-reader', 'Which page?', { post_args: ask, read: true });
  await post('badge-mixed', 'Which page?', { post_args: ask });
  await committed({ method: 'topic_state', operation_id: '1325-wait-on-agent',
    topic_id: 'badge-agent', participants: [agent], args: { state: 'waiting', waiting_on: [agent] } });
  for (const { id, state } of groups) {
    await post(id, 'An unread update before this topic was filed.', { post_args: { divergence_reason: 'Separate fixture update.' } });
    await committed({ method: 'topic_state', operation_id: '1325-file-' + id, topic_id: id, args: state });
  }

  const { conversation } = await control({ method: 'agent_view', actor, name: 'conversation', args: { workspace_id: 'w1' } });
  await post(conversation.topic_id, 'Which page?', { join: false, member: true, post_args: ask });

  browser = await launcher.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  for (const look of ['', 'paper', 'black']) for (const colorScheme of ['light', 'dark'])
    for (const [width, density] of [[1280, 'compact'], [1280, 'regular'], [1280, 'roomy'], [390, 'compact']]) {
      const label = [look || 'bookends', colorScheme, width, density].join('-');
      if (process.env.AIM_BADGE_CASE && !label.includes(process.env.AIM_BADGE_CASE)) continue;
      const phone = width === 390;
      const context = await browser.newContext({ viewport: { width, height: 900 }, isMobile: phone, hasTouch: phone,
        colorScheme, reducedMotion: 'reduce' });
      const result = { label };
      results.push(result);
      try {
        await context.addInitScript(({ instance, actor, look, density }) => {
          localStorage.setItem('theseus-look', look);
          localStorage.setItem('theseus-highlight', '1');
          localStorage.setItem('theseus-rail-spacing', density);
          localStorage.setItem('aim-next.outline-open.' + JSON.stringify([instance, actor]), JSON.stringify({ w1: true }));
        }, { instance, actor, look, density });
        const page = await context.newPage();
        page.setDefaultTimeout(7000);
        await page.goto(origin + '/?topic=t1');
        await page.locator('html:not([data-rails-reading]) body[data-ready=true]').waitFor();
        if (phone) await page.locator('#rail-open').tap();
        const outcome = page.locator('#outline .ol-outcome[data-workspace-id="w1"]');
        const row = id => outcome.locator(`a[data-topic-id="${id}"]`);
        if (!await row('badge-reader').isVisible()) await outcome.locator('.ol-disclosure').first().click();
        for (const { id } of topics) await row(id).waitFor();
        const starBadge = outcome.locator(`a[data-dossier-id="${unreadPost.message_id}"] .unread-count`);
        await starBadge.waitFor();
        result.starRight = await starBadge.evaluate(badge => badge.getBoundingClientRect().right);
        result.groups = [];
        for (const { id, label: group } of groups) {
          const button = outcome.locator(`.ol-footer-control[aria-label^="${group},"]`);
          if (phone) await button.tap();
          else await button.click();
          const badge = row(id).and(outcome.locator('details[open] a')).locator('.unread-count');
          await badge.waitFor();
          result.groups.push({ group, right: await badge.evaluate(node => node.getBoundingClientRect().right) });
        }
        const conversationBadge = outcome.locator('.ol-conversation-waiting');
        await conversationBadge.waitFor();
        result.rows = await Promise.all(topics.map(({ id }) => row(id).evaluate(link => {
          const box = link.getBoundingClientRect();
          const state = link.querySelector('.topic-state');
          const unread = link.querySelector('.unread-count');
          const question = state?.matches('.mine') ? getComputedStyle(state, '::before') : null;
          const stateBox = state?.getBoundingClientRect();
          const unreadBox = unread?.getBoundingClientRect();
          const count = document.createRange();
          if (question) count.selectNodeContents(state);
          return { id: link.dataset.topicId, x: Math.max(stateBox?.right ?? 0, unreadBox?.right ?? 0),
            edge: box.right, inset: box.right - parseFloat(getComputedStyle(link).borderRightWidth) -
              .35 * parseFloat(getComputedStyle(document.documentElement).fontSize),
            state: state?.textContent, stateIcon: state && getComputedStyle(state, '::before').content, unread: unread?.textContent, question: question?.content,
            countRight: question && count.getBoundingClientRect().right,
            questionLeft: question && stateBox.right - parseFloat(question.width), stateRight: stateBox?.right,
            unreadLeft: unreadBox?.left };
        })));
        result.colors = await conversationBadge.evaluate(badge => {
          const expected = getComputedStyle(badge.closest('.ol-outcome').querySelector('.topic-state.mine'), '::before');
          const actual = getComputedStyle(badge);
          return { expected: [expected.backgroundColor, expected.color], actual: [actual.backgroundColor, actual.color] };
        });
        if (look === 'paper' && density === 'compact') await outcome.screenshot({ path: join(output, label + '.png') });
        const [unread, reader, mixed, agentWait] = result.rows;
        assert.ok(unread.unread && unread.state === undefined);
        assert.equal(reader.state, '1');
        assert.equal(reader.unread, undefined);
        assert.equal(mixed.state, '1');
        assert.ok(mixed.unread);
        assert.equal(agentWait.unread, undefined);
        assert.equal(agentWait.stateIcon, '"…"');
        for (const badge of result.rows) {
          assert.ok(Math.abs(badge.x - badge.inset) <= edgeTolerance, JSON.stringify(badge));
          assert.ok(Math.abs(badge.x - unread.x) <= edgeTolerance, JSON.stringify(badge));
        }
        const trailingEdges = [{ group: 'Starred dossier', right: result.starRight }, ...result.groups];
        const misaligned = trailingEdges.filter(({ right }) => Math.abs(right - unread.x) > edgeTolerance);
        assert.deepEqual(misaligned, [], `trailing edges must align with topic badge at ${unread.x}`);
        for (const wait of [reader, mixed]) {
          assert.equal(wait.question, '"?"');
          assert.ok(wait.countRight < wait.questionLeft, JSON.stringify(wait));
        }
        assert.ok(mixed.stateRight < mixed.unreadLeft);
        assert.deepEqual(result.colors.actual, result.colors.expected);
      } catch (error) {
        result.error = error.stack;
      } finally {
        await context.close();
      }
    }
} finally {
  await browser?.close();
  fixture.stdin.end();
  const stopped = await exit;
  await writeFile(join(output, 'results.json'), JSON.stringify({ engine, results, stopped, errors: errors() }, null, 2));
  assert.equal(stopped.code, 0);
  assert.equal(errors(), '');
}
for (const result of results) console.log(result.label, result.error?.split('\n')[0] || 'passed');
assert.ok(results.length && results.every(result => !result.error), 'See results.json');
