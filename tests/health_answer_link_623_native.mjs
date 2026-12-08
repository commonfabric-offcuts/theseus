import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fixtureControl } from './fixture_control.mjs';

const { chromium } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
let browser;
try {
  const { origin, agent } = await control({ method: 'ready' });
  await control({ method: 'navigation_topics', topics: [
    { id: 'health-post', title: 'Release handoff', participants: [agent] },
    { id: 'health-answer', title: 'Release receipts' },
  ] });
  const post = await control({
    method: 'agent_message', operation_id: 'health-link-post', sender: 'person',
    topic_id: 'health-post', whole_topic: true, body: 'Please check the receipts in the other dossier.',
    post_args: { addressees: [agent], intent: 'tell' },
  });
  assert.equal(post.status, 'committed', JSON.stringify(post));
  const answer = await control({
    method: 'agent_message', operation_id: 'health-link-answer', sender: agent,
    topic_id: 'health-answer', join: true, whole_topic: true, body: 'The receipts match the release.',
    post_args: { divergence_reason: 'Answer in the release receipts dossier.' },
  });
  assert.equal(answer.status, 'committed', JSON.stringify(answer));

  browser = await chromium.launch({ executablePath: process.env.AIM_CHROME });
  const width = Number(process.env.AIM_PREVIEW_WIDTH ?? 390);
  const colorScheme = process.env.AIM_PREVIEW_SCHEME ?? 'light';
  const page = await browser.newPage({ viewport: { width, height: 840 }, colorScheme, hasTouch: width === 390 });
  await page.goto(`${origin}/?topic=health-post&message=${post.result.message_id}&land=dossier`);
  await page.locator('body[data-ready=true]').waitFor();
  const card = page.locator(`.message-card[data-id="${post.result.message_id}"]`);
  await card.waitFor();
  const link = card.getByRole('link', { name: 'Answered in another dossier' });
  assert.equal(await link.count(), 0);

  const linked = await control({
    method: 'health_answer_link', operation_id: 'health-link-record',
    post_id: post.result.message_id, answer_id: answer.result.message_id,
  });
  assert.equal(linked.status, 'committed', JSON.stringify(linked));
  await link.waitFor();
  const href = new URL(await link.getAttribute('href'), origin + '/');
  assert.equal(href.searchParams.get('topic'), 'health-answer');
  assert.equal(href.searchParams.get('message'), answer.result.message_id);
  if (process.env.AIM_PREVIEW_FILE) await card.screenshot({ path: process.env.AIM_PREVIEW_FILE });
  await link.click();
  await page.locator(`.message-card[data-id="${answer.result.message_id}"]`).waitFor();
  process.stdout.write('The live link appeared on the open card and opened the answer dossier.\n');
} finally {
  await browser?.close();
  fixture.stdin.end();
  const stopped = await exit;
  assert.equal(stopped.code, 0, errors());
}
