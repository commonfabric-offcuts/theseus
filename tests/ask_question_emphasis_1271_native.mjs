import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [out, engine = 'chromium'] = process.argv.slice(2);
assert.ok(out);
await mkdir(out, { recursive: true });
const { [engine]: browserType } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit } = fixtureControl(fixture);
const raw = '**The forecast changed.** Which day should we meet?';
const question = 'The forecast changed. Which day should we meet?';
const options = ['Tuesday morning', 'Friday afternoon'];
const topic = 'ask-question-emphasis', other = 'other-topic-for-ask';
let browser;

try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Workshop schedule' },
    { id: other, title: 'Workshop equipment' }] });
  const ask = await control({ method: 'agent_message', operation_id: 'emphasis-ask', topic_id: topic,
    sender: agent, join: true, member: true, whole_topic: true, read: true,
    body: raw + '\n\nBoth rooms are available.',
    post_args: { intent: 'ask', go_ahead: false, addressees: [actor], divergence_reason: 'Choose a new workshop day.',
      ask_wait: { root_id: null, cover_revision: 0, questions: [
        { actor_id: actor, text: raw, options, default: options[0], reason: null },
      ] } } });
  assert.equal(ask.status, 'committed');
  const root = ask.result.message_id;
  browser = await browserType.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  const errors = [];
  const open = async (topic, message) => {
    const page = await browser.newPage({ viewport: { width: 1400, height: 900 }, reducedMotion: 'reduce' });
    page.setDefaultTimeout(10000);
    page.setDefaultNavigationTimeout(20000);
    page.on('pageerror', error => errors.push(error.message));
    const url = new URL(origin);
    url.searchParams.set('topic', topic);
    if (message) url.searchParams.set('message', message);
    else if (topic === 'ask-question-emphasis') {
      url.searchParams.set('message', root);
      url.searchParams.set('land', 'ask');
    }
    await page.goto(url.href);
    await page.locator('body[data-ready=true]').waitFor();
    return page;
  };
  const check = async (surface, words, name) => {
    await words.waitFor();
    assert.equal(await words.textContent(), question, name + ' question text');
    const group = surface.getByRole('group', { name: question, exact: true });
    await group.getByRole('button', { name: options[1], exact: true }).waitFor();
    assert.equal(await group.getAttribute('aria-label'), question);
    await surface.screenshot({ path: join(out, name + '.png'), animations: 'disabled' });
    console.log(name + ' passed');
  };
  const page = await open(topic);
  const cover = page.locator('#messages .dossier-cover').filter({ hasText: question }).first();
  const card = page.locator(`#messages .message-card[data-id="${root}"]`);
  const feed = card.locator('.message-ask-choices');
  await cover.getByRole('button', { name: options[1], exact: true }).waitFor();
  if (!await feed.isVisible()) await card.locator('.stack-head .stack-who').click();
  // The message already shows the complete question above the details.
  await check(card, card.locator(':scope > .message-preview .md-p').first(), 'feed');
  assert.equal(await feed.locator('.ask-choice-question').count(), 0);
  assert.ok((await card.locator(':scope > .message-preview').innerText()).includes('Both rooms are available.'));
  await check(cover, cover.locator('.cover-wait-question'), 'cover');
  const reading = await open(topic, root);
  const reader = reading.locator('#reader[open] #reader-ask-choices');
  await check(reader, reader.locator('.ask-choice-question'), 'reader');
  await reading.locator('#reader-close').click();
  await reading.locator('#reader').waitFor({ state: 'hidden' });
  await reading.getByRole('tab', { name: 'Agents', exact: true }).click();
  const agentAsk = reading.locator(`[data-agent-card-ask="${root}"]`);
  await check(agentAsk, agentAsk.locator('.agent-card-ask-words'), 'agent');

  const otherPage = await open(other);
  const forYou = otherPage.locator('.for-you-window');
  await forYou.locator('.floating-window-title').click();
  const forYouRow = forYou.locator(`.for-you-list-row[data-dossier="${root}"]`);
  await check(forYouRow, forYouRow.locator('.agent-card-wait-source'), 'for-you');
  assert.deepEqual(errors, []);
} finally {
  await browser?.close();
  fixture.stdin.end();
  await exit;
}
