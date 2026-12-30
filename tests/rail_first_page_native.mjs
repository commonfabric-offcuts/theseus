// Native outline expansion against a disposable Core with ordinary and Conversation rows.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [output, engine] = process.argv.slice(2);
assert.ok(output && ['chromium', 'webkit'].includes(engine));
await mkdir(output, { recursive: true });
const { [engine]: launcher } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const report = { engine, cases: [] };
let browser;

const opening = 'rail-page-opening', quiet = 'rail-page-quiet';
const other = 'rail-other-start', next = 'rail-other-next';
const outline = (page, workspace = 'w1') => page.locator(`#outline .ol-outcome[data-workspace-id="${workspace}"]`);
const disclosure = (page, workspace) => outline(page, workspace).locator('.ol-disclosure');
const link = (page, id, workspace) => outline(page, workspace).locator(`a[data-topic-id="${id}"]`);
const ready = page => page.locator('body[data-ready=true]').waitFor();
const listQuery = (request, workspace) => {
  const body = request.postDataJSON();
  return body?.name === 'workspace_topics' && body.args.workspace_id === workspace && body.args.build === false && !body.args.cursor;
};

// Hold one first-list request while a person moves or loses access. Other
// reads continue through the usual fixture and transport.
async function holdList(page, workspace) {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  let done;
  const finished = new Promise(resolve => { done = resolve; });
  let used = false;
  await page.route('**/api/view', async route => {
    if (used || !listQuery(route.request(), workspace)) return route.continue();
    used = true;
    try {
      await gate;
      await route.continue();
    } finally {
      done();
    }
  });
  return { request: page.waitForRequest(request => new URL(request.url()).pathname === '/api/view' && listQuery(request, workspace)),
    release, finished };
}

try {
  const { origin, actor, instance_id } = await control({ method: 'ready' });
  await control({ method: 'navigation_workspaces', workspaces: [{ id: 'w2', title: 'Other field notes' }] });
  const topics = await control({ method: 'navigation_topics', topics: [
    { id: quiet, title: 'Field equipment' }, { id: opening, title: 'Trail surveys' },
    { id: next, title: 'River survey', workspace_id: 'w2' }, { id: other, title: 'Start here', workspace_id: 'w2' },
  ] });
  assert.ok(topics.every(receipt => receipt.status === 'committed'));
  const { topic_id: conversation } = await control({ method: 'coordinator', coordinator: 'fixture-notebook-agent', operation_id: 'rail-first-page-coordinator' });
  for (const [topic, body] of [[opening, 'Read the latest trail report.'], [conversation, 'The team has an update.']]) {
    const receipt = await control({ method: 'agent_message', topic_id: topic, operation_id: 'rail-unread-' + topic,
      sender: 'fixture-notebook-agent', whole_topic: true, join: topic === opening, body,
      post_args: { intent: 'tell', addressees: [actor], divergence_reason: 'Separate field update.' } });
    assert.equal(receipt.status, 'committed');
  }
  const foreign = await control({ method: 'agent_topic', operation_id: 'rail-private-outcome', team: true,
    title: 'Notes from another team', body: 'An authorized fixture topic.' });
  browser = await launcher.launch({ executablePath: engine === 'chromium' ? process.env.AIM_CHROME : process.env.AIM_WEBKIT });
  report.version = browser.version();

  const start = async (width = 1440, colorScheme = 'light') => {
    const context = await browser.newContext({ viewport: { width, height: 900 }, colorScheme, reducedMotion: 'reduce' });
    await context.addInitScript(({ key, foreignId }) => sessionStorage.setItem(key,
      JSON.stringify({ w1: false, w2: true, [foreignId]: false })), {
      key: `aim-next.outline-open.${JSON.stringify([instance_id, actor])}`, foreignId: foreign.workspace_id,
    });
    const page = await context.newPage(), reads = [], faults = [];
    page.setDefaultTimeout(7500);
    page.on('pageerror', error => faults.push(error.message));
    page.on('request', request => {
      if (new URL(request.url()).pathname === '/api/view') reads.push(request.postDataJSON());
    });
    await page.goto(origin + '/?topic=' + other);
    await ready(page);
    if (width === 390) await page.locator('#rail-open').click();
    await disclosure(page).waitFor();
    assert.equal(await disclosure(page).getAttribute('aria-expanded'), 'false');
    return { context, page, reads, faults };
  };

  {
    const { context, page, reads, faults } = await start();
    report.served = await verifyPencilBuild(page, pencilBuild(['topic-navigation.mjs', 'outline-rail.mjs']));
    const from = reads.length;
    await disclosure(page).click();
    for (const id of [opening, conversation]) {
      const badge = link(page, id).locator('.unread-count.addressed');
      await badge.waitFor();
      assert.equal(await badge.textContent(), '1');
    }
    const firstDraw = reads.slice(from).filter(({ name, args }) =>
      (['workspace_topics', 'conversation'].includes(name) && args.workspace_id === 'w1') ||
      (name === 'topic' && args.topic_id === conversation));
    assert.ok(firstDraw.length && firstDraw.every(({ name }) => name === 'workspace_topics'));
    report.cases.push({ firstDraw, unreadBadges: 2 });

    const row = link(page, quiet);
    await row.click();
    await page.waitForURL(url => url.searchParams.get('topic') === quiet);
    await ready(page);
    await row.and(page.locator('[aria-current=page]')).waitFor();
    await row.focus();
    await page.keyboard.press('ArrowUp');
    const focused = await page.evaluate(() => document.activeElement?.dataset.topicId);
    assert.ok(focused && focused !== quiet, 'the arrow key keeps focus on a topic row');
    assert.deepEqual(faults, []);
    report.cases.push({ currentRow: quiet, arrowFocus: focused });
    await context.close();
  }

  {
    const { context, page, faults } = await start();
    const pending = await holdList(page, 'w1');
    try {
      await disclosure(page).click();
      await pending.request;
      await link(page, next, 'w2').click();
      await page.waitForURL(url => url.searchParams.get('topic') === next);
    } finally {
      pending.release();
    }
    await pending.finished;
    await ready(page);
    assert.equal(await link(page, next, 'w2').getAttribute('aria-current'), 'page');
    assert.equal(await outline(page).locator('a[aria-current=page]').count(), 0);
    assert.deepEqual(faults, []);
    report.cases.push({ rapidNavigation: true, currentRow: next });
    await context.close();
  }

  {
    const { context, page, faults } = await start();
    const pending = await holdList(page, foreign.workspace_id);
    let request;
    try {
      await disclosure(page, foreign.workspace_id).click();
      request = await pending.request;
      const receipt = await control({ method: 'outcome_change', workspace_id: foreign.workspace_id,
        sender: 'fixture-notebook-agent', member: actor, present: false, operation_id: 'revoke-rail-read' });
      assert.equal(receipt.status, 'committed');
    } finally {
      pending.release();
    }
    await pending.finished;
    const response = await request.response();
    assert.equal((await response.json()).error.code, 'FORBIDDEN');
    assert.equal(await link(page, foreign.topic_id, foreign.workspace_id).count(), 0);
    assert.deepEqual(faults, []);
    report.cases.push({ accessChange: true, deniedFirstPage: true });
    await context.close();
  }
  if (engine === 'chromium') {
    for (const width of [390, 1280]) for (const colorScheme of ['light', 'dark']) {
      const { context, page, faults } = await start(width, colorScheme);
      await disclosure(page).click();
      await link(page, opening).waitFor();
      await link(page, conversation).waitFor();
      await page.screenshot({ path: `${output}/rail-${width}-${colorScheme}.png` });
      assert.deepEqual(faults, []);
      await context.close();
    }
  }
} catch (error) {
  report.failure = error.stack;
  throw error;
} finally {
  await browser?.close();
  fixture.stdin.end();
  report.fixture = await exit;
  report.fixtureErrors = errors();
  await writeFile(output + '/rail-first-page.json', JSON.stringify(report, null, 2) + '\n');
  assert.equal(report.fixture.code, 0, report.fixtureErrors);
}
