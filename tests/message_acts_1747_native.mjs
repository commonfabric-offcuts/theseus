// Run from the checkout under test with OUT chromium|webkit [before|rolling OLD_CHECKOUT].
// The page opens normally. Then exercise the served TopicViews on a sparse
// working set against real Core, without competing reads from the open page.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fixtureControl } from './fixture_control.mjs';
import { pencilBuild, verifyPencilBuild } from './pencil_browser_build.mjs';

const [out, engine, mode = 'after', older] = process.argv.slice(2);
await mkdir(out, { recursive: true });
const build = pencilBuild(['api.mjs', 'topic-views.mjs', 'topic-working-set.mjs']);
const { [engine]: driver } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live', '--other-person'],
  { cwd: mode === 'rolling' ? older : process.cwd() });
const { control, exit, errors } = fixtureControl(fixture);
const report = { engine, mode, requests: [], rounds: [], faults: [] };
const topic_id = 'harbor';
let browser, phase = 'open';
try {
  const facts = await control({ method: 'ready' });
  if (mode === 'rolling') {
    await control({ method: 'server_stop' });
    Object.assign(facts, await control({ method: 'server_start', web: resolve('web') }));
  }
  const { origin, token, actor, agent, instance_id } = facts;
  const [started] = await control({ method: 'navigation_topics', topics: [{ id: topic_id, title: 'Harbor', participants: [agent] }] });
  const root = started.result.message_id;
  const act = async (kind, message_id, args, operation_id) => {
    const result = await control({ method: 'stack_act', kind, message_id, args, operation_id, topic_id, sender: actor });
    assert.equal(result.status, 'committed', JSON.stringify(result));
    return result.result;
  };
  browser = await driver.launch(engine === 'chromium' ? { executablePath: process.env.AIM_CHROME } : {});
  report.browser = browser.version();
  const page = await browser.newPage();
  page.on('pageerror', error => report.faults.push(error.message));
  page.on('request', request => {
    if (new URL(request.url()).pathname !== '/api/view') return;
    const { name, args } = request.postDataJSON();
    if (['topic_opening', 'message_acts'].includes(name)) report.requests.push({ phase, name,
      lane: request.headers()['x-aim-read-class'], ids: args.message_ids?.length, cursor: args.cursor });
  });
  const reads = label => report.requests.filter(r => r.phase === label && r.name === 'message_acts');
  await page.goto(origin + '/?topic=' + topic_id);
  await page.locator('body[data-ready=true]').waitFor();
  report.assets = await verifyPencilBuild(page, build);
  await delay(1200);
  assert.ok(report.requests.some(r => r.name === 'topic_opening'));
  assert.equal(reads('open').length, 0);
  phase = 'live';
  const refresh = page.waitForResponse(response => new URL(response.url()).pathname === '/api/view' &&
    response.request().postDataJSON().name === 'message_acts' && Boolean(response.request().postDataJSON().args.message_ids) === (mode !== 'before'));
  await act('message.star', root, { starred: true }, 'live-star');
  await refresh;
  await delay(500);
  assert.ok(reads('live').some(r => r.lane === 'background'));
  if (mode !== 'before') assert.ok(reads('live').some(r => r.ids === 1));
  // Seed every other message as a retained original. Include a real private
  // message between two other readers in the separate omission check.
  await page.route(origin + '/probe', route => route.fulfill({ contentType: 'text/html', body: '<title>Acts probe</title>' }));
  await page.goto(origin + '/probe');
  phase = 'seed';
  const ids = [root];
  for (let n = 1; n < 79; n++) {
    const post = await control({ method: 'agent_message', sender: actor, topic_id, whole_topic: true,
      operation_id: 'log-' + n, body: 'Observation ' + n, post_args: { reply_to: root } });
    if (n % 2 === 0) ids.push(post.result.message_id);
  }
  const privatePost = await control({ method: 'agent_message', sender: 'fixture-other-person', member: true,
    topic_id, whole_topic: true, operation_id: 'private', body: 'Private observation',
    post_args: { addressees: [agent], whisper: true, divergence_reason: 'A private fixture note.' } });
  const hidden = privatePost.result.message_id;
  await page.evaluate(async ({ token, instance_id, topic_id, ids, assets }) => {
    const { Api } = await import(assets['api.mjs'].url);
    const { TopicViews } = await import(assets['topic-views.mjs'].url);
    const api = new Api(token);
    const rows = [];
    let cursor;
    do {
      const answer = await api.view('topic_messages', { topic_id, direction: 'before', limit: 100, cursor });
      rows.push(...answer.items);
      cursor = answer.next_cursor;
    } while (cursor != null);
    const retained = rows.filter(item => ids.includes(item.id));
    if (retained.length !== 40) throw Error('Missing fixture messages');
    window.refresh = async (version, legacy, hidden) => {
      const views = new TopicViews({ instanceId: instance_id, topicId: topic_id, window: () => ({}) });
      for (const { id, seq, acts } of retained) views.messages.set(id, { id, seq, acts: structuredClone(acts) });
      if (hidden) views.messages.set(hidden, { id: hidden, seq: Math.max(...rows.map(row => row.seq)) + 10, acts: {} });
      const read = (name, args) => legacy && args.message_ids ? { error: { code: 'INVALID_ARGUMENT' } }
        : api.view(name, args, { readClass: 'background' });
      if (!await views.readActs(version, read, () => true)) throw Error('Refresh did not land');
      return { version: views.neighborsAt, acts: Object.fromEntries([...views.messages].map(([id, item]) => [id, item.acts])) };
    };
  }, { token, instance_id, topic_id, ids, assets: report.assets });
  for (const value of [true, false]) {
    await act('stack.tag', root, { name: 'Shore', applied: value }, 'tag-' + value);
    const star = await act('message.star', ids.at(-1), { starred: value }, 'star-' + value);
    const refresh = (legacy, hidden) => page.evaluate(args => window.refresh(...args), [star.acts_version, legacy, hidden]);
    phase = 'refresh-' + value;
    const startedAt = Date.now();
    const actual = await refresh(false);
    const calls = reads(phase);
    report.rounds.push({ value, reads: calls.length, elapsedMs: Date.now() - startedAt, version: actual.version });
    assert.equal(calls.length, { before: 40, after: 1, rolling: 41 }[mode]);
    if (mode !== 'before') assert.equal(calls[0].ids, 40);
    assert.ok(calls.every(r => r.lane === 'background'));
    assert.equal(actual.acts[ids.at(-1)].starred, value);
    assert.equal(actual.acts[ids.at(-1)].star_revision, value ? 1 : 2);
    assert.deepEqual(actual.acts[root].tags.map(t => t.name), value ? ['Shore'] : []);
    phase = 'paged-' + value;
    assert.deepEqual(actual, await refresh(true));
    phase = 'privacy-' + value;
    const withHidden = await refresh(false, hidden);
    assert.deepEqual(withHidden.acts[hidden], {});
    delete withHidden.acts[hidden];
    assert.deepEqual(withHidden, actual);
  }
  assert.deepEqual(report.faults, []);
  console.log(JSON.stringify({ engine, mode, quiet: reads('open').length, rounds: report.rounds }));
} finally {
  await browser?.close();
  fixture.stdin.end();
  const stopped = await exit;
  await writeFile(join(out, 'browser.json'), JSON.stringify(report, null, 2) + '\n');
  assert.equal(stopped.code, 0, errors());
}
