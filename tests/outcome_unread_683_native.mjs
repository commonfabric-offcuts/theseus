import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fixtureControl } from './fixture_control.mjs';

const [chrome, evidence] = process.argv.slice(2);
const agent = 'fixture-notebook-agent';
const { chromium } = createRequire(import.meta.url)(process.env.AIM_PLAYWRIGHT_CORE);
await mkdir(evidence, { recursive: true });
const fixture = spawn('/usr/bin/python3', ['tests/fixtures/ui_http.py', '--live', '--freshness']);
const { control, exit, errors } = fixtureControl(fixture);

async function seed(workspace, actor, buildOnly = false) {
  const first = workspace + '-first', second = workspace + '-second', build = workspace + '-build';
  const topics = [first, second, build].map((id, index) => ({
    id, workspace_id: workspace, title: ['First in the outline', 'Newer topic', 'Build topic'][index],
    ...(id === build ? { sender: agent } : {}),
  }));
  await control({ method: 'navigation_topics', topics });
  const pipe = (kind, args) => control({ method: 'pipeline', kind: 'pipeline.' + kind,
    workspace_id: workspace, operation_id: workspace + '-' + kind, target: { workspace_id: workspace }, args });
  await pipe('configure', { enabled: true });
  await pipe('stages_set', { stages: [{ stage_id: 'build', name: 'Build' }] });
  const item = await pipe('item_add', { title: 'Build fixture', section: 'now', size: 'small', sources: [{ note: 'Unread count check' }] });
  await pipe('piece_start', { numbers: [item.result.number], topic_id: build, stage_id: 'build' });
  const write = async (topic, label, join = false) => {
    const answer = await control({ method: 'agent_message', operation_id: topic + '-' + label,
      topic_id: topic, whole_topic: true, join, body: label,
      post_args: { addressees: [actor], intent: 'tell', divergence_reason: 'A distinct message for the unread shortcut fixture' } });
    assert.equal(answer.status, 'committed');
    return answer.result.message_id;
  };
  const buildMessage = await write(build, 'Unread in Build');
  if (buildOnly) return { first: build, oldest: buildMessage };
  const oldest = await write(first, 'Earliest unread message', true);
  await write(first, 'Later unread message');
  await write(second, 'Another topic has unread', true);
  const order = await control({ method: 'order_as', workspace_id: workspace,
    operation_id: workspace + '-order', ids: [first, second] });
  assert.deepEqual(order.ids, [first, second]);
  return { first, oldest };
}

async function check(browser, facts, width, theme) {
  const phone = width < 760, label = width + '-' + theme, workspace = 'unread-' + label;
  const quiet = workspace + '-quiet', onlyBuild = workspace + '-only-build';
  await control({ method: 'navigation_workspaces', workspaces: [
    { id: workspace, title: 'Unread messages to catch up on', team: [agent], purpose: 'Check the unread shortcut' },
    { id: onlyBuild, title: 'Unread in Build', team: [agent], purpose: 'Check the Build fallback' },
    { id: quiet, title: 'Quiet outcome', purpose: 'Check ordinary outcome navigation' },
  ] });
  const { first, oldest } = await seed(workspace, facts.actor);
  const fallback = await seed(onlyBuild, facts.actor, true);
  const context = await browser.newContext({ viewport: { width, height: 830 },
    isMobile: phone, hasTouch: phone, colorScheme: theme });
  try {
    const page = await context.newPage(), reads = [], faults = [];
    page.on('request', request => {
      if (new URL(request.url()).pathname === '/api/view') reads.push(request.postDataJSON());
    });
    page.on('pageerror', error => faults.push(error.message));
    const row = id => page.locator(`#workspaces a[data-workspace-id="${id}"]`);
    const badge = row(workspace).locator('.unread-count');
    const tap = (locator, options) => phone ? locator.tap(options) : locator.click(options);
    const go = async () => {
      await page.goto(facts.origin + '/');
      await page.locator('body[data-ready="true"]').waitFor();
      await row(workspace).waitFor();
    };
    const at = (key, id) => page.waitForURL(url => url.searchParams.get(key) === id);
    const topicReads = () => reads.filter(call => call?.name === 'workspace_topics' && call.args?.workspace_id === workspace);
    await go();
    assert.equal(await badge.textContent(), '4');
    assert.equal(await row(quiet).locator('.unread-count').count(), 0);
    assert.equal(topicReads().length, 0);
    await tap(row(quiet));
    await at('workspace', quiet);
    await go();
    await tap(row(workspace).locator('span').first(), { position: { x: 5, y: 8 } });
    await at('workspace', workspace);
    await go();
    const before = topicReads().length;
    await page.screenshot({ path: path.join(evidence, label + '-outcomes.png') });
    assert.equal(topicReads().length, before);
    await tap(badge);
    await at('topic', first);
    await page.waitForFunction(id => document.activeElement?.closest('#messages [data-id]')?.dataset.id === id, oldest);
    assert.ok(topicReads().length > before);
    await page.screenshot({ path: path.join(evidence, label + '-oldest.png') });
    assert.equal(topicReads().some(call => call.args.build === true), false, 'Build cannot take precedence over a regular unread topic');
    await go();
    const buildBadge = row(onlyBuild).locator('.unread-count');
    assert.equal(await buildBadge.textContent(), '1');
    await tap(buildBadge);
    await at('topic', fallback.first);
    await page.waitForFunction(id => document.activeElement?.closest('#messages [data-id]')?.dataset.id === id, fallback.oldest);
    assert.deepEqual(faults, []);
    console.log(`PASS ${label} | zero and title open Home | count reads on press | outline before Build | Build-only fallback | ${first} focuses ${oldest}`);
  } finally {
    await context.close();
  }
}

let browser;
try {
  const facts = await control({ method: 'ready' });
  browser = await chromium.launch({ executablePath: chrome, headless: true });
  for (const [width, theme] of [[390, 'light'], [390, 'dark'], [1280, 'light'], [1280, 'dark']]) {
    await check(browser, facts, width, theme);
  }
} finally {
  try { await browser?.close(); }
  finally {
    fixture.stdin.end();
    const { code } = await exit;
    assert.equal(code, 0, errors());
  }
}
