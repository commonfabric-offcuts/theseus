import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const browsers = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
const [output, filter = ''] = process.argv.slice(2);
await mkdir(output, { recursive: true });
const results = [];

async function seed(control, actor, agent) {
  const topic_id = 'workshop';
  await control({ method: 'navigation_topics', topics: [{ id: topic_id, title: 'Workshop plans' }] });
  const post = async (key, body, args) => {
    const receipt = await control({ method: 'agent_message', operation_id: 'workshop-' + key, topic_id,
      sender: agent, join: true, member: true, read: true, whole_topic: true, body,
      post_args: { divergence_reason: 'Each workshop decision has its own dossier.', ...args } });
    assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
    return receipt.result.message_id;
  };
  const ask = (key, text, options = []) => post(key, text, {
    intent: 'ask', addressees: [actor], go_ahead: !options.length,
    ask_wait: { root_id: null, cover_revision: 0, questions: [{ actor_id: actor, text, options,
      default: options[0] ?? null, reason: options.length ? null : 'The organizer must approve sending.' }] },
  });
  const preview = await post('preview', 'Review the floor plan.');
  const cover = await control({ method: 'stack_act', operation_id: 'plan-cover', sender: actor,
    kind: 'stack.cover', message_id: preview,
    args: { payload: { kind: 'preview', message_id: preview, text: 'Review the floor plan.' } } });
  assert.equal(cover.status, 'committed', JSON.stringify(cover));
  const reply = await ask('reply', 'Which day works best?', ['Monday', 'Tuesday']);
  const check = await ask('check', 'Which room should we use?', ['Hall', 'Library']);
  const go = [await ask('send', 'Send the invitation?'), await ask('print', 'Print the agenda?')];
  const paper = await ask('paper', 'Which paper should we use?', ['Matte', 'Glossy']);
  const design = await ask('design', 'Which drawing should we use?', ['Matched to the page', 'Exactly as drawn']);
  const choices = [design, paper];
  return { choices, go, check, reply, preview };
}

async function exercise(browser, label, entry) {
  const fixture = spawn('/usr/bin/python3', ['-IB', 'tests/fixtures/ui_http.py', '--freshness', '--live',
    '--wiki-research-home-fixture']);
  const { control, exit, errors } = fixtureControl(fixture);
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce',
    colorScheme: entry === 'direct' ? 'light' : 'dark' });
  page.setDefaultTimeout(10000);
  const commands = [], faults = [];
  const result = { label, commands, faults };
  results.push(result);
  const panel = page.locator('.for-you-window');
  const row = id => panel.locator('.for-you-list-row[data-dossier="' + id + '"]');
  const screenshot = stage => page.screenshot({ path: join(output, label + '-' + stage + '.png') });
  page.on('pageerror', error => faults.push(error.message));
  page.on('request', request => {
    if (request.url().endsWith('/api/command')) {
      const { kind, target, args } = request.postDataJSON();
      if (['message.choose', 'message.answer', 'for_you.check'].includes(kind)) commands.push({ kind, target, args });
    }
  });
  try {
    const { origin, actor, agent } = await control({ method: 'ready' });
    if (entry === 'digest') {
      const { digest, wiki, contested } = await control({ method: 'wiki_research_home_setup', concept_details: true });
      await page.goto(origin + '/?workspace=w1');
      await page.locator('body[data-ready=true]').waitFor();
      await panel.locator('.floating-window-title').click();
      await row(digest).getByRole('button', { name: 'Review contested', exact: true }).click();
      await page.locator('.wiki-page-frame [data-question-id="' + contested + '"]').waitFor();
      await page.waitForURL(url => url.searchParams.get('wiki') === wiki);
      assert.deepEqual(commands, [{ kind: 'message.choose', target: { message_id: digest }, args: { ordinal: 1 } }]);
      assert.deepEqual(faults, []);
      result.opened = 'Review contested';
      await screenshot('contested');
      console.log(label, 'passed');
      return;
    }
    const { choices, go, check, reply, preview } = await seed(control, actor, agent);
    const team = entry === 'team', fromTopic = entry === 'from-topic';
    const route = team ? '/?team=w1' : '/?workspace=w1';
    await page.addInitScript(look => localStorage.setItem('theseus-look', look), fromTopic ? 'black' : 'paper');
    if (fromTopic) {
      const link = await control({ method: 'agent_message', operation_id: 'link-to-outcome',
        topic_id: 't1', sender: 'person', whole_topic: true, body: '[Workshop home](?workspace=w1)' });
      assert.equal(link.status, 'committed', JSON.stringify(link));
    }
    await page.goto(origin + (fromTopic ? '/?topic=t1' : route));
    const ready = page.locator('body[data-ready=true]');
    await ready.waitFor();
    if (fromTopic) {
      await page.evaluate(() => { window.beforeOutcome = true; });
      await page.locator('#messages').getByRole('link', { name: 'Workshop home' }).click();
      await page.waitForURL(origin + route);
      await ready.waitFor();
      assert.equal(await page.evaluate(() => window.beforeOutcome), true, 'the same document retired the topic');
    }
    if (team) await page.locator('.team-agent-card[data-team-actor="' + agent + '"]')
      .getByRole('button', { name: /more in For you/ }).click();
    else await panel.locator('.floating-window-title').click();
    await row(choices[0]).waitFor();
    await screenshot('open');

    async function commit(id, button, kind, target, args) {
      const refresh = name => page.waitForRequest(r => r.url().endsWith('/api/view') && r.postDataJSON().name === name);
      const [response] = await Promise.all([
        page.waitForResponse(r => r.url().endsWith('/api/command') && r.request().postDataJSON().kind === kind),
        refresh('for_you'),
        kind !== 'for_you.check' && refresh('attention'),
        button.click(),
      ]);
      const receipt = await response.json();
      assert.equal(receipt.status, 'committed', JSON.stringify(receipt));
      assert.equal(receipt.recorded, true);
      assert.deepEqual(commands.at(-1), { kind, target, args });
      await row(id).waitFor({ state: 'detached' });
      assert.equal(page.url(), origin + route);
    }
    for (const [ordinal, id] of choices.entries()) {
      await commit(id, row(id).locator('[data-option]').nth(ordinal),
        'message.choose', { message_id: id }, { ordinal });
    }
    await screenshot('choices-saved');
    for (const [index, id] of go.entries()) {
      const answer = index ? 'no' : 'yes';
      await commit(id, row(id).locator('[data-answer="' + answer + '"]'),
        'message.answer', { message_id: id }, { answer });
    }
    await screenshot('answered');
    const saved = await control({ method: 'agent_view', actor, name: 'for_you', args: { workspace_id: 'w1' } });
    const pending = saved.items.map(item => item.root_id);
    assert.ok([...choices, ...go].every(id => !pending.includes(id)) && pending.includes(check));
    result.savedAnswers = 4;
    await commit(check, row(check).getByRole('button', { name: 'Ask if still needed' }),
      'for_you.check', { ask_id: check }, {});
    await panel.locator('.for-you-checking summary').waitFor();
    assert.equal(commands.length, 5);
    const action = fromTopic ? 'Reply…' : 'Open to accept';
    const target = fromTopic ? reply : preview;
    await row(target).getByRole('button', { name: action, exact: true }).click();
    await page.waitForURL(url => url.searchParams.get('topic') === 'workshop' && url.searchParams.get('message') === target);
    await ready.waitFor();
    assert.deepEqual(faults, []);
    result.opened = action;
    console.log(label, 'passed');
  } catch (error) {
    result.failure = error.message;
    console.error(label, error.message, commands, faults);
    await screenshot('failed');
  } finally {
    await page.close();
    fixture.stdin.end();
    assert.deepEqual(await exit, { code: 0, signal: null }, errors());
  }
}

for (const name of ['chromium', 'webkit']) {
  const browser = await browsers[name].launch(name === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  try {
    for (const entry of ['direct', 'from-topic', 'team', 'digest']) {
      const label = name + '-' + entry;
      if (label.includes(filter)) await exercise(browser, label, entry);
    }
  } finally { await browser.close(); }
}
await writeFile(join(output, 'results.json'), JSON.stringify(results, null, 2) + '\n');
assert.ok(results.length && results.every(result => !result.failure));
