import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { Api } from '../web/api.mjs';
import { fixtureControl } from './fixture_control.mjs';

const [output] = process.argv.slice(2);
const { chromium } = await import(process.env.AIM_PLAYWRIGHT_CORE);
await mkdir(output, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit } = fixtureControl(fixture);
const committed = async request => {
  const receipt = await control(request);
  assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
  return receipt.result;
};
let browser;
try {
  const { origin, actor, agent, instance_id, token } = await control({ method: 'ready' });
  const api = new Api(token, (url, options) => fetch(new URL(url, origin), {
    ...options, headers: { ...options?.headers, Origin: origin },
  }));
  const { authority: { authority_id, authority_epoch } } = await api.bootstrap();
  const coverTopic = 'badge-727-cover', askTopic = 'badge-727-asks', emptyTopic = 'badge-727-empty';
  await control({ method: 'navigation_topics', topics: [
    { id: coverTopic, title: 'Approve the tide chart' }, { id: askTopic, title: 'Questions for the ship' },
    { id: emptyTopic, title: 'Nothing waiting here' },
  ] });
  const view = (name, args) => control({ method: 'agent_view', actor, name, args });
  const post = (topic, body, args = {}) => committed({ method: 'agent_message', sender: agent, join: true,
    topic_id: topic, operation_id: topic + '-' + body, body, divergence_reason: 'New fixture subject.', ...args });
  const texts = { cover: 'Please accept the preview of the tide chart.', ask: 'Which quay is open in the morning?',
    hidden: 'Which quay is open overnight?' };
  const cover = await post(coverTopic, 'Tide chart preview');
  await post(coverTopic, 'The new chart arrives on Monday.', { reply_to: cover.message_id, reply_without_quote: 'Add fixture context.' });
  const setWait = (waiting, suffix) => committed({ method: 'stack_act', kind: 'stack.cover', sender: agent,
    message_id: cover.message_id, operation_id: coverTopic + '-' + suffix,
    args: { nature: 'Check', stands: 'Tide chart for Monday', waiting } });
  const pending = [{ text: texts.cover, default: 'Wait for the next chart' }];
  const { conversation } = await api.view('conversation', { workspace_id: 'w1' });
  const conversationWait = 'Please confirm the tide chart for the whole outcome.';
  const conversationCover = await post(conversation.topic_id, 'Outcome tide chart.', {
    join: false, member: true, whole_topic: true, post_args: { divergence_reason: 'A separate Conversation dossier.' },
  });
  await committed({ method: 'stack_act', kind: 'stack.cover', sender: agent, message_id: conversationCover.message_id,
    operation_id: 'conversation-cover-wait', args: { nature: 'Check', stands: 'Outcome tide chart',
      waiting: [{ text: conversationWait, default: 'Use the last chart.' }] } });
  assert.equal((await view('topic_dossier_counts', { topic_id: conversation.topic_id })).counts.wait_counts.questions, 1);
  assert.deepEqual((await view('topic', { topic_id: conversation.topic_id })).topic.asks ?? [], []);
  const ask = (topic, body) => post(topic, body, { whole_topic: true, post_args: { addressees: [actor], intent: 'ask',
    divergence_reason: 'Independent navigational check.', ask_wait: { root_id: null, cover_revision: 0,
      questions: [{ actor_id: actor, text: body, options: ['North quay', 'South quay'], default: 'North quay', reason: null }] } } });
  const ordinary = await ask(askTopic, texts.ask);
  const hidden = await ask(askTopic, texts.hidden);
  const saved = await api.command({ v: 1, instance_id, operation_id: askTopic + '-hide', kind: 'stack.trash',
    target: { message_id: hidden.message_id }, expected: { authority: { authority_id, authority_epoch }, trash_revision: 0 },
    args: { trashed: true } });
  assert.equal(saved.status, 'committed', JSON.stringify(saved));

  browser = await chromium.launch({ executablePath: process.env.AIM_CHROME });
  for (const width of [390, 1280]) {
    const waits = width === 390 ? pending.map(wait => ({ ...wait, message_id: cover.message_id })) : pending;
    await setWait(waits, 'add-' + width);
    assert.equal((await view('topic_dossier_counts', { topic_id: coverTopic })).counts.wait_counts.questions, 1);
    const record = await view('topic', { topic_id: coverTopic });
    assert.deepEqual(record.topic.asks ?? [], []);
    const phone = width === 390, faults = [];
    const context = await browser.newContext({ viewport: { width, height: 900 }, hasTouch: phone, isMobile: phone,
      colorScheme: phone ? 'light' : 'dark', reducedMotion: 'reduce' });
    try {
      const page = await context.newPage();
      page.on('pageerror', error => faults.push(error.message));
      page.setDefaultTimeout(7000);
      const press = node => phone ? node.tap() : node.click();
      const open = async path => {
        await page.goto(origin + '/' + path);
        await page.locator('body[data-ready=true]').waitFor();
      };
      const row = topic => page.locator(`#outline a[data-topic-id="${topic}"]`);
      const badge = topic => row(topic).locator('.topic-state.mine');
      const showRail = async topic => {
        if (phone) await press(page.locator('#rail-open'));
        if (!await row(topic).isVisible()) await press(page.locator('#outline .ol-disclosure').first());
        await row(topic).waitFor();
      };
      const litWait = page.locator(`#messages [data-dossier="${cover.message_id}"] .cover-wait.waiting-landing`);
      await open('?topic=' + (phone ? emptyTopic : coverTopic));
      await showRail(coverTopic);
      await press(badge(coverTopic));
      await litWait.waitFor();
      assert.match(await litWait.innerText(), /Please accept the preview/);
      assert.equal(await litWait.evaluate(node => document.activeElement === node), true);
      assert.equal(await page.locator('#reader[open]').count(), 0);
      await page.screenshot({ path: join(output, width + '-cover.png') });
      if (!phone) {
        await press(badge(coverTopic));
        await litWait.waitFor();
        assert.equal(await litWait.evaluate(node => document.activeElement === node), true);
      }

      await setWait([], 'clear-' + width);
      await showRail(coverTopic);
      await badge(coverTopic).waitFor({ state: 'hidden' });
      await open('?topic=' + coverTopic + '&at=waiting');
      await page.waitForFunction(() => {
        const notice = document.querySelector('#topic-navigation-status');
        return !notice.hidden && notice.textContent.includes('The question or cover wait is no longer available to open.');
      });

      const conversationLine = page.locator(`#messages [data-dossier="${conversationCover.message_id}"] .cover-wait.waiting-landing`);
      for (let visit = 0; visit < 2; visit += 1) {
        await open('?topic=' + emptyTopic);
        await showRail(conversation.topic_id);
        await press(badge(conversation.topic_id));
        await conversationLine.waitFor();
        assert.match(await conversationLine.innerText(), /Please confirm the tide chart for the whole outcome/);
        assert.equal(await conversationLine.evaluate(node => document.activeElement === node), true);
      }
      await page.screenshot({ path: join(output, width + '-conversation.png') });

      await open('?topic=' + emptyTopic);
      await showRail(askTopic);
      await press(badge(askTopic));
      await page.locator(`#messages .message-card[data-id="${ordinary.message_id}"].waiting-landing`).waitFor();
      assert.equal(await page.locator('#reader[open]').count(), 0);

      // The direct waiting route also covers a click already in flight when
      // the rail learns the dossier has left the feed.
      await open('?topic=' + askTopic + '&message=' + hidden.message_id + '&land=waiting');
      await page.locator('#reader[open] #source-body').getByText(texts.hidden, { exact: true }).waitFor().catch(async error => {
        console.error(JSON.stringify({ faults, url: page.url(), state: await page.evaluate(id => {
          const card = document.querySelector(`#messages [data-id="${id}"]`);
          return { notice: document.querySelector('#topic-navigation-status').textContent,
            readerOpen: document.querySelector('#reader').open, source: document.querySelector('#source-body').innerText,
            readerNotice: document.querySelector('#reader-notice').innerText,
            feedCard: card?.outerHTML.slice(0, 160), rects: card?.getClientRects().length,
            lit: [...document.querySelectorAll('.waiting-landing')].map(node => [node.className, node.dataset.id]),
          };
        }, hidden.message_id) }));
        throw error;
      });
      await page.screenshot({ path: join(output, width + '-reader.png') });
      assert.deepEqual(faults, []);
      console.log(JSON.stringify({ width, cover: 'lit and focused', cleared: true, stale: 'rail notice',
        conversationCover: 'lit and focused', ask: 'lit in feed', hiddenAsk: 'exact Reader' }));
    } finally { await context.close(); }
  }
} finally {
  await browser?.close();
  fixture.stdin.end();
  await exit;
}
