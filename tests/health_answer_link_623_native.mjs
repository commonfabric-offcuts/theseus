import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fixtureControl } from './fixture_control.mjs';

const { chromium } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
let browser;
try {
  const { origin, agent, actor } = await control({ method: 'ready' });
  const noticeTopic = 't-67500000000000000000000000000000';
  await control({ method: 'actor_name', actor_id: agent, name: 'kalyan' });
  await control({ method: 'navigation_topics', topics: [
    { id: 'health-post', title: 'Release handoff', participants: [agent] },
    { id: 'health-answer', title: 'Release receipts' },
    { id: noticeTopic, title: 'Unanswered release post', participants: [agent] },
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
  const dossierName = 'Receipts for November';
  const named = await control({ method: 'stack_act', kind: 'stack.name', sender: actor,
    message_id: answer.result.message_id, operation_id: 'name-health-answer', args: { name: dossierName } });
  assert.equal(named.status, 'committed', JSON.stringify(named));

  browser = await chromium.launch({ executablePath: process.env.AIM_CHROME });
  const width = Number(process.env.AIM_PREVIEW_WIDTH ?? 390);
  const colorScheme = process.env.AIM_PREVIEW_SCHEME ?? 'light';
  const page = await browser.newPage({ viewport: { width, height: 840 }, colorScheme, hasTouch: width === 390 });
  await page.goto(`${origin}/?topic=health-post&message=${post.result.message_id}&land=dossier`);
  await page.locator('body[data-ready=true]').waitFor();
  const card = page.locator(`.message-card[data-id="${post.result.message_id}"]`);
  await card.waitFor();
  const link = card.getByRole('link', { name: /Answered by kalyan in/ });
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
  assert.equal(await link.locator('.answer-link-dossier').textContent(), `“${dossierName}”`);
  assert.match(await link.locator('time').textContent(), /\d{1,2}:\d{2} [AP]M/);

  // Core caps typed dossier names at 200 characters. Exercise the same projection at 300
  // without changing the production limit.
  const longName = (dossierName + ' and December ').repeat(12).slice(0, 300);
  let withhold = false;
  await page.route('**/api/view', async route => {
    if (route.request().postDataJSON()?.args?.topic_id !== 'health-post') return route.continue();
    const response = await route.fetch();
    const json = await response.json();
    const items = json.feed?.items ?? json.items ?? [];
    const linkedPost = items.find(item => item.id === post.result.message_id && item.answered_in);
    if (linkedPost) linkedPost.answered_in = withhold
      ? [{ withheld: true }]
      : [{ ...linkedPost.answered_in[0], dossier: longName }];
    await route.fulfill({ response, json });
  });
  await page.reload();
  const title = link.locator('.answer-link-dossier > span');
  await title.waitFor();
  assert.equal(await title.getAttribute('title'), null);
  assert.equal(await title.textContent(), longName);
  const geometry = await title.evaluate(node => {
    const link = node.closest('a');
    const author = link.querySelector('.answer-link-author'), time = link.querySelector('time');
    const nameFits = author.scrollWidth === author.clientWidth;
    const timeFits = time.getBoundingClientRect().right <= link.getBoundingClientRect().right;
    return { nameFits, timeFits, clipped: node.scrollWidth > node.clientWidth, ellipsis: getComputedStyle(node).textOverflow,
      inside: link.getBoundingClientRect().right <= link.closest('.message-card').getBoundingClientRect().right,
      singleLine: link.getClientRects().length === 1 && getComputedStyle(link).whiteSpace === 'nowrap' };
  });
  assert.deepEqual(geometry, { nameFits: true, timeFits: true, clipped: true, ellipsis: 'ellipsis', inside: true, singleLine: true });
  assert.equal(await link.locator('time').count(), 1);
  if (process.env.AIM_PREVIEW_FILE) await card.screenshot({ path: process.env.AIM_PREVIEW_FILE });
  await link.click();
  await page.locator(`.message-card[data-id="${answer.result.message_id}"]`).waitFor();
  withhold = true;
  await page.goto(`${origin}/?topic=health-post&message=${post.result.message_id}&land=dossier`);
  await card.getByText('Answered in another dossier', { exact: true }).waitFor();
  assert.equal(await card.locator('.message-answered-in a').count(), 0);
  process.stdout.write('The link showed author, dossier and time, ellipsized at 300 characters, opened the answer, and hid details when inaccessible.\n');

  const originalWords = 'Please check the deployment notes.';
  const notice = await control({ method: 'health_post_notice', topic_id: noticeTopic, body: originalWords });
  await page.goto(`${origin}/?topic=${noticeTopic}`);
  const noticeCard = page.locator(`.message-card[data-id="${notice.notice_id}"]`);
  const openPost = noticeCard.getByRole('link', { name: 'Open the post', exact: true });
  await openPost.waitFor();
  const destination = new URL(await openPost.getAttribute('href'), origin);
  assert.equal(destination.searchParams.get('topic'), noticeTopic);
  assert.equal(destination.searchParams.get('message'), notice.post_id);
  const reader = page.locator('#reader[open]');
  for (let opening = 0; opening < 2; opening++) {
    await openPost.click();
    await reader.locator('#source-body').getByText(originalWords, { exact: true }).waitFor();
    await reader.getByRole('button', { name: 'Close reader' }).click();
    await reader.waitFor({ state: 'hidden' });
  }
  process.stdout.write('The Health notice opened the original post in the Reader.\n');
} finally {
  await browser?.close();
  fixture.stdin.end();
  const stopped = await exit;
  assert.equal(stopped.code, 0, errors());
}
