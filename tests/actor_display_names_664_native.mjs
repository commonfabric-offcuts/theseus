import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const output = process.argv[2];
await mkdir(output, { recursive: true });
const { chromium } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const committed = receipt => {
  assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
  return receipt.result;
};
let browser;
try {
  const { origin, actor, agent } = await control({ method: 'ready' });
  const topic = 'display-names-664';
  await control({ method: 'actor_name', actor_id: actor, name: 'Alex' });
  await control({ method: 'actor_name', actor_id: agent, name: 'Bartholomew Alexander Catherine Montclair' });
  await control({ method: 'actor_name', actor_id: 'fixture-reviewing-agent', name: 'Reviewer' });
  const outsider = 'fixture-outside-agent', outsiderName = 'Workshop coordinator';
  await control({ method: 'actor_name', actor_id: outsider, name: outsiderName });
  await control({ method: 'agent_message', sender: outsider, operation_id: '664-outside-member', topic_id: 't1',
    member: true, whole_topic: true, body: 'I’m on the workshop team.',
    post_args: { divergence_reason: 'A separate team note.' } }).then(committed);
  await control({ method: 'navigation_topics', topics: [{ id: topic, title: 'Workshop schedule' }] });
  const sent = (sender, operation_id, body, post_args = {}, join = false) =>
    control({ method: 'agent_message', sender, operation_id, topic_id: topic, whole_topic: true, body, post_args, join }).then(committed);
  const parent = (await sent(agent, '664-note', 'The workshop opens at nine.', { divergence_reason: 'A separate schedule note.' }, true)).message_id;
  const reply = (await sent('person', '664-reply', 'I’ll be there to set up.', { reply_to: parent })).message_id;
  await sent('fixture-reviewing-agent', '664-review', 'I’m checking the schedule.', { divergence_reason: 'Separate workshop check.' }, true);
  await control({ method: 'agent_state', sender: actor, topic_id: topic, operation_id: '664-waits',
    args: { state: 'waiting', waiting_on: [actor, 'fixture-reviewing-agent'] } }).then(committed);

  browser = await chromium.launch({ executablePath: process.env.AIM_CHROME });
  for (const width of [1280, 390]) {
    const context = await browser.newContext({ viewport: { width, height: 850 }, colorScheme: 'light', reducedMotion: 'reduce' });
    try {
      await context.addInitScript(() => localStorage.setItem('theseus-look', 'paper'));
      const page = await context.newPage();
      page.setDefaultTimeout(10_000);
      const faults = [];
      page.on('pageerror', error => faults.push(error.message));
      await page.goto(origin + '/?topic=' + topic);
      await page.locator('body[data-ready=true]').waitFor();
      const wait = page.locator('#topic-description .topic-state');
      const replyCard = page.locator('#messages .message-card[data-id="' + reply + '"]');
      const line = replyCard.locator('.message-reply-to');
      await line.waitFor({ state: 'attached' });
      const shown = {
        waiting: await wait.textContent(),
        reply: await line.textContent(),
      };
      console.log(JSON.stringify({ width, ...shown }));
      await page.screenshot({ path: join(output, 'topic-' + width + '.png') });
      assert.deepEqual(shown, {
        waiting: 'Waiting on you, Reviewer',
        reply: 'Replying to Bartholomew Alexander Catherine Montclair: The workshop opens at nine.',
      });
      const outline = page.locator('.nav-item[data-topic-id="' + topic + '"] .topic-state').first();
      await outline.waitFor({ state: 'attached' });
      assert.equal(await outline.textContent(), shown.waiting);
      if (width === 1280) {
        await page.locator('.reply-stack[data-stack="' + parent + '"] > .stack-tools')
          .getByRole('button', { name: 'Pop out message' }).click();
        const window = page.locator('[data-window-message="' + parent + '"]');
        const windowLine = window.locator('.message-card[data-id="' + reply + '"] .message-reply-to');
        assert.equal(await windowLine.textContent(), shown.reply);
        await page.screenshot({ path: join(output, 'pop-out-' + width + '.png') });
      }
      if (width === 390) {
        await line.scrollIntoViewIfNeeded();
        await page.screenshot({ path: join(output, 'reply-390.png') });
      }
      assert.deepEqual(faults, []);
    } finally {
      await context.close();
    }
  }
  // This agent is on the team, so holding just the directory would still
  // admit its name from the team read. Hold both reads
  // until the reaction line has already been painted.
  await control({ method: 'agent_thumb', sender: outsider, message_id: reply, operation_id: '664-outside-thumb' }).then(committed);
  const late = await browser.newPage();
  late.setDefaultTimeout(10_000);
  let releaseReactor, releaseTeam;
  const reactorHeld = new Promise(resolve => { releaseReactor = resolve; });
  const teamHeld = new Promise(resolve => { releaseTeam = resolve; });
  try {
    await late.route('**/api/view', async route => {
      const name = route.request().postDataJSON()?.name;
      if (name === 'actors') await reactorHeld;
      if (name === 'workspace_members') await teamHeld;
      await route.continue();
    });
    await late.goto(origin + '/?topic=' + topic);
    const names = late.locator('#messages .message-card[data-id="' + reply + '"] .reaction-who');
    await names.waitFor({ state: 'attached' });
    assert.equal(await names.textContent(), 'Someone');
    releaseReactor();
    await names.filter({ hasText: outsiderName }).waitFor({ state: 'attached' });
  } finally {
    releaseReactor();
    releaseTeam();
    await late.close();
  }

  await control({ method: 'disable_actor_664', actor_id: outsider });
  const historical = await browser.newPage();
  historical.setDefaultTimeout(10_000);
  let releaseHistoricalTeam;
  const historicalTeamHeld = new Promise(resolve => { releaseHistoricalTeam = resolve; });
  try {
    await historical.route('**/api/view', async route => {
      if (route.request().postDataJSON()?.name === 'workspace_members') await historicalTeamHeld;
      await route.continue();
    });
    await historical.goto(origin + '/?topic=' + topic);
    const names = historical.locator('#messages .message-card[data-id="' + reply + '"] .reaction-who');
    await names.filter({ hasText: outsiderName }).waitFor({ state: 'attached' });
    console.log('A late directory read and a disabled actor both leave the registered name on the reaction.');
  } finally {
    releaseHistoricalTeam();
    await historical.close();
  }

  const outcome = await browser.newPage({ viewport: { width: 1280, height: 850 } });
  let releaseNames;
  const namesHeld = new Promise(resolve => { releaseNames = resolve; });
  try {
    await outcome.route('**/api/view', async route => {
      if (route.request().postDataJSON()?.name === 'actors') await namesHeld;
      await route.continue();
    });
    await outcome.goto(origin + '/?workspace=w1');
    const tile = outcome.locator('.outcome-topic-card[data-topic-id="' + topic + '"] .outcome-topic-state');
    await tile.waitFor({ state: 'attached' });
    assert.doesNotMatch(await tile.textContent(), /fixture-reviewing-agent/);
    releaseNames();
    await tile.filter({ hasText: 'Waiting on you, Reviewer' }).waitFor();
    await outcome.screenshot({ path: join(output, 'outcome-1280.png') });
    console.log('Outcome waiting label updates when the directory arrives.');
  } finally {
    releaseNames();
    await outcome.close();
  }
} catch (error) {
  if (errors()) console.error(errors());
  throw error;
} finally {
  await browser?.close();
  fixture.kill();
  await exit;
}
