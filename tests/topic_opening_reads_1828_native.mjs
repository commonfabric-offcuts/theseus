// Run against the disposable HTTP fixture. Optional client-web path supports
// both staged-upgrade directions with the server from the current checkout.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { fixtureControl } from './fixture_control.mjs';

const [output, mode = 'bundled', clientWeb] = process.argv.slice(2);
assert.ok(output && ['bundled', 'separate', 'stale'].includes(mode));
const { chromium } = await import(process.env.AIM_PLAYWRIGHT_CORE);
const fixture = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--live']);
const { control, exit, errors } = fixtureControl(fixture);
const report = { mode, draws: [], errors: [] };
let browser;
try {
  const facts = await control({ method: 'ready' });
  if (clientWeb) {
    await control({ method: 'server_stop' });
    Object.assign(facts, await control({ method: 'server_start', web: clientWeb }));
  }
  const { origin, token, instance_id, agent } = facts;
  const request = async (path, body) => {
    const response = await fetch(origin + '/api/' + path, {
      method: body ? 'POST' : 'GET', headers: { Authorization: 'Bearer ' + token, Origin: origin, 'Content-Type': 'application/json' },
      body: body && JSON.stringify(body),
    });
    assert.equal(response.status, 200);
    return response.json();
  };
  const { authority: { authority_id, authority_epoch } } = await request('bootstrap');
  const command = async (kind, target, args, expected) => {
    const answer = await request('command', { v: 1, instance_id, operation_id: randomUUID(), kind, target, args,
      expected: { ...expected, authority: { authority_id, authority_epoch } } });
    assert.equal(answer.status, 'committed', JSON.stringify(answer.error));
    return answer.result;
  };
  const a = { id: 't-' + '1'.repeat(32), title: 'First topic' };
  const b = { id: 't-' + '2'.repeat(32), title: 'Marked topic' };
  const made = await control({ method: 'navigation_topics', topics: [a, b] });
  assert.ok(made.every(r => r.status === 'committed'));
  const posted = await control({ method: 'agent_message', operation_id: 'fixture-mark', topic_id: b.id,
    sender: agent, member: true, whole_topic: true, read: true, post_args: { divergence_reason: 'New marked subject.' },
    body: 'Return to this message.' });
  assert.equal(posted.status, 'committed', JSON.stringify(posted.error));
  const message = { message_id: posted.result.message_id }, workspace = { workspace_id: 'w1' };
  await command('message.mark', message, { marked: true }, { mark_revision: 0 });
  const configure = async title => {
    const { relevant_versions } = await request('view', { name: 'pipeline_row', args: workspace });
    await command('pipeline.configure', workspace, { enabled: true, title }, { pipeline_revision: relevant_versions.pipeline });
  };
  await configure('Opening pipeline');
  browser = await chromium.launch({ executablePath: process.env.AIM_CHROME });
  const page = await browser.newPage({ viewport: { width: 1360, height: 900 }, reducedMotion: 'reduce' });
  page.setDefaultTimeout(12000);
  const reads = [];
  page.on('pageerror', e => report.errors.push(e.message));
  page.on('request', req => {
    if (new URL(req.url()).pathname !== '/api/view') return;
    const { name, args } = req.postDataJSON();
    if (['topic_opening', 'marks', 'pipeline_row'].includes(name)) reads.push({ name, args });
  });
  if (mode === 'stale') await page.route('**/api/view', async route => {
    if (route.request().postDataJSON().name !== 'topic_opening') return route.continue();
    const response = await route.fetch();
    const answer = await response.json();
    answer.commit_seq = 0;
    answer.marks.items = [];
    answer.pipeline_row.pipeline.title = 'Obsolete';
    await route.fulfill({ response, json: answer });
  });
  const draw = async (topic, first) => {
    reads.length = 0;
    if (first) await page.goto(origin + '/?topic=' + topic.id);
    else {
      const disclosure = page.locator('#outline .ol-disclosure[aria-controls="ol-topics-w1"]');
      if (await disclosure.getAttribute('aria-expanded') !== 'true') await disclosure.click();
      await page.locator('#outline a[data-topic-id="' + topic.id + '"]').click();
    }
    await page.locator('body[data-ready="true"] #topic-title').filter({ hasText: topic.title }).waitFor();
    await page.waitForFunction(marked => document.getElementById('pipeline-links').textContent.includes('Opening pipeline') &&
      document.getElementById('topic-marks').hidden !== marked, first);
    report.draws.push({ id: topic.id, reads: [...reads] });
    assert.equal(reads.filter(r => r.name === 'topic_opening' && r.args.topic_id === topic.id).length, 1);
    for (const name of ['marks', 'pipeline_row'])
      assert.equal(reads.filter(r => r.name === name).length, mode === 'bundled' ? 0 : 1, JSON.stringify(reads));
  };
  // An explicit unread landing can clear a mark and trigger its own live read.
  // Start on a plain URL and verify that refresh separately from switching.
  await draw(b, true);
  reads.length = 0;
  await command('message.mark', message, { marked: false }, { mark_revision: 1 });
  await page.waitForFunction(() => document.getElementById('topic-marks').hidden);
  assert.ok(reads.some(r => r.name === 'marks' && r.args.topic_id === b.id));
  report.live = [...reads];
  for (const topic of [a, b, a, b]) await draw(topic, false);
  reads.length = 0;
  await configure('Changed pipeline');
  await page.waitForFunction(() => document.getElementById('pipeline-links').textContent.includes('Changed pipeline'));
  report.live.push(...reads);
  assert.ok(reads.some(r => r.name === 'pipeline_row' && r.args.workspace_id === 'w1'));
  assert.deepEqual(report.errors, []);
} finally {
  await browser?.close();
  fixture.stdin.end();
  const ended = await exit;
  await writeFile(output, JSON.stringify(report, null, 2) + '\n');
  assert.equal(ended.code, 0, errors());
}
