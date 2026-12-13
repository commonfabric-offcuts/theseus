import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const output = process.argv[2];
await mkdir(output, { recursive: true });
const { chromium } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--agent-colors']);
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

  const duplicateTopic = 'duplicate-display-names-664';
  const firstAgent = 'aim-ux', secondAgent = 'fable';
  await control({ method: 'actor_name', actor_id: firstAgent, name: 'Coder 2' });
  await control({ method: 'actor_name', actor_id: secondAgent, name: 'coder 2' });
  await control({ method: 'navigation_topics', topics: [{ id: duplicateTopic, title: 'Workshop handover' }] });
  for (const sender of [secondAgent, firstAgent]) {
    await control({ method: 'agent_message', sender, operation_id: '664-dup-' + sender, topic_id: duplicateTopic,
      join: true, whole_topic: true, body: 'My workshop notes.',
      post_args: { divergence_reason: 'Separate handover notes.' } }).then(committed);
  }
  const duplicates = await browser.newPage({ viewport: { width: 1280, height: 850 } });
  try {
    await duplicates.goto(origin + '/?topic=' + duplicateTopic);
    await duplicates.locator('body[data-ready=true]').waitFor();
    const participants = duplicates.locator('#participants');
    const chips = participants.locator('.pill-name').filter({ hasText: /coder 2/i });
    const labels = await chips.allTextContents();
    console.log('Duplicate participant labels: ' + JSON.stringify(labels));
    await participants.scrollIntoViewIfNeeded();
    await duplicates.screenshot({ path: join(output, 'duplicate-participants-1280.png') });
    assert.deepEqual(labels, ['Coder 2 · violet', 'coder 2 · green']);
    const suggested = await duplicates.locator('#addressable-names option').evaluateAll(options =>
      options.map(option => option.value).filter(name => /^coder 2/i.test(name)).sort());
    assert.deepEqual(suggested, labels);
    const writing = duplicates.locator('#inline-writing-body');
    await writing.fill('@Coder');
    const mentions = duplicates.getByRole('listbox', { name: 'People to mention' });
    const mentor = mentions.getByRole('option', { name: '@Coder 2 · violet', exact: true });
    assert.equal(await mentor.getAttribute('data-token'), firstAgent);
    assert.equal(await mentions.getByRole('option', { name: '@coder 2 · green', exact: true }).getAttribute('data-token'), secondAgent);
    await writing.fill('The handover is ready.');
    await duplicates.locator('#inline-who-chip').click();
    const to = duplicates.locator('#inline-recipient-chips');
    assert.equal(await to.locator('button[data-name="' + firstAgent + '"]').textContent(), labels[0]);
    assert.equal(await to.locator('button[data-name="' + secondAgent + '"]').textContent(), labels[1]);
    await duplicates.screenshot({ path: join(output, 'duplicate-to-1280.png') });
    await duplicates.locator('#inline-who-done').click();
    await participants.getByRole('button', { name: 'Add to this topic', exact: true }).click();
    const removed = duplicates.waitForRequest(request => request.postDataJSON()?.kind === 'participation.set');
    await participants.getByRole('button', { name: 'Remove Coder 2 · violet', exact: true }).click();
    const changed = (await removed).postDataJSON();
    assert.deepEqual(changed.args, { actor_id: firstAgent, present: false });
    await participants.locator('.pill-name').filter({ hasText: 'coder 2 · green' }).waitFor();
    console.log('Participant removal used the selected agent’s original ID.');
  } finally {
    await duplicates.close();
  }

  const collisionTopic = 'reserved-display-names-664';
  const namesByAgent = [
    ['fixture-planning-agent', 'Analyst'], ['fixture-writing-agent', 'analyst'],
    ['smarter-agent', 'Analyst · olive 1'],
  ];
  await control({ method: 'navigation_topics', topics: [{ id: collisionTopic, title: 'Analysis handover' }] });
  for (const [sender, name] of namesByAgent) {
    await control({ method: 'actor_name', actor_id: sender, name });
    await control({ method: 'agent_message', sender, operation_id: '664-reserved-' + sender, topic_id: collisionTopic,
      join: true, whole_topic: true, body: 'Notes from the analysis.',
      post_args: { divergence_reason: 'An independent analysis note.' } }).then(committed);
  }
  const collision = await browser.newPage({ viewport: { width: 1280, height: 850 } });
  try {
    await collision.goto(origin + '/?topic=' + collisionTopic);
    await collision.locator('body[data-ready=true]').waitFor();
    await collision.locator('#addressable-names [data-actor-id="smarter-agent"]').waitFor({ state: 'attached' });
    const values = await collision.locator('#addressable-names option').evaluateAll(options =>
      options.filter(option => /^analyst/i.test(option.value)).map(option => [option.dataset.actorId, option.value]));
    const actual = Object.fromEntries(values);
    assert.deepEqual(actual, {
      'fixture-planning-agent': 'Analyst · olive 1 (2)', 'fixture-writing-agent': 'analyst · olive 2',
      'smarter-agent': 'Analyst · olive 1',
    });
    await collision.locator('#inline-writing-body').fill('Please review this handover.');
    await collision.locator('#inline-who-chip').click();
    const input = collision.locator('#inline-recipient-input');
    for (const [id, label] of values) {
      await input.fill(label);
      await input.press('Enter');
      const chip = collision.locator('#inline-recipient-chips button[data-name="' + id + '"]');
      assert.equal(await chip.getAttribute('aria-pressed'), 'true');
    }
    await collision.screenshot({ path: join(output, 'reserved-name-to-1280.png') });
    console.log('Registered-label collision resolves all three choices to their original IDs.');
  } finally {
    await collision.close();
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
