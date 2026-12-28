import test from 'node:test';
import assert from 'node:assert/strict';
import { Api } from '../web/api.mjs';
import { readDirectory } from '../web/people.mjs';
import { TopicViews } from '../web/topic-views.mjs';
import { Freshness, actorBaseline, initialViews } from '../web/freshness.mjs';

const bootstrap = { instance_id: 'fixture', actor: 'a-private', authority: { authority_id: 'a', authority_epoch: 'e' },
  transport: { read_admission: { version: 1, header: 'X-AIM-Read-Class',
    foreground: { slots: 1, max_waiters: 8, queue_timeout_ms: 5000 },
    background: { slots: 1, max_waiters: 2, queue_timeout_ms: 500 } } } };
const topicId = 't-private';
const topic = { kind: 'topic', id: topicId };
const cause = 'X-AIM-Read-Cause';
const checkpoint = (scope, after_seq) => ({ v: 1, kind: 'checkpoint', instance_id: 'fixture', actor_id: bootstrap.actor,
  authority_id: 'a', authority_epoch: 'e', scope, after_seq });
function fixture() {
  const calls = [];
  const api = new Api('fixture', async (path, { headers, body }) => {
    const { name, args } = JSON.parse(body ?? '{}');
    calls.push({ path, name, args, headers });
    if (name !== 'changes') return Response.json(bootstrap);
    const { scope, cursor } = args;
    return Response.json({ instance_id: 'fixture', scope, baseline: !cursor, has_more: false, continuation: null,
      checkpoint: checkpoint(scope, cursor ? cursor.after_seq + 1 : 0),
      items: cursor && scope.kind === 'actor'
        ? [{ seq: cursor.after_seq + 1, version: 1, resource_kind: 'edit', resource_id: 'm-private' }] : [],
      covered_versions: scope.kind === 'actor' ? {} : { [scope.kind]: 1, notebook: 0 } });
  });
  return { calls, api };
}

test('1822 baselines, later topic and actor scans, and a resulting edit label the actual requests', async t => {
  const { api, calls } = fixture();
  const start = await initialViews({ api, bootstrap, topicId, load: async () => {} });
  const actorCheckpoint = await actorBaseline({ api, bootstrap });
  const watcher = new Freshness({ api, bootstrap, topicId, checkpoint: start, actorCheckpoint,
    keys: () => [], read: action => action({ readClass: 'background' }),
    refresh: async (key, version, read) => {
      assert.equal(key, 'edit:m-private');
      await read('source', { id: key.slice(5) });
      return true;
    } });
  t.after(() => watcher.dispose());
  await watcher.request();
  assert.deepEqual(calls.map(c => c.headers[cause]), ['changes_topic', 'changes_actor', 'changes_topic', 'changes_actor', 'edit']);
  assert.deepEqual(calls.at(-1).args, { id: 'm-private' });
  assert.equal(calls.at(-1).headers['X-AIM-Read-Class'], 'background');
});

test('1822 private refresh keys stay local with or without the live read notice wrapper', async t => {
  for (const notices of [null, { current: () => true }]) {
    const { api, calls } = fixture();
    api.readNotices = notices;
    const watcher = new Freshness({ api, bootstrap, topicId, checkpoint: checkpoint(topic, 0),
      read: action => action({ readClass: 'background' }), yieldRead: async () => {},
      refresh: async (key, version, read) => { await read('topic', { topic_id: topicId }); return true; } });
    t.after(() => watcher.dispose());
    const keys = ['acts', 'topic', 'whisper:947231', 'memory:n-private', 'edit_placement:m-private:extra',
      'design:m-private', 'reaction:m-private', 'yours:m-private', 'unknown:m-private', 'constructor:m-private'];
    for (const key of keys) watcher.invalidate(key, 1);
    await watcher.request({ changes: false });
    assert.deepEqual(calls.map(c => c.headers[cause]),
      ['acts', 'topic', 'whisper', 'memory', 'edit_placement', 'design', 'reaction', 'yours', 'other', 'other']);
  }
});

test('1822 untrusted options cannot supply raw header text, including on direct dispatch and bootstrap', async () => {
  const { api, calls } = fixture();
  for (const readCause of ['edit:m-private', 'a-private\r\nOther: bad', '__proto__', ['edit'], { id: 'm-private' }])
    await api.view('source', {}, { readCause, whileBusy: () => true });
  await api.bootstrap({ readCause: 'm-private' });
  await api.bootstrap({ readCause: 'actors' });
  await api.command({ operation_id: 'private' }, { readCause: 'acts' });
  assert.deepEqual(calls.map(c => c.headers[cause]), [...Array(6).fill('other'), 'actors', undefined]);
});

test('1822 browser readers with different causes share the first dispatch', async () => {
  const { api, calls } = fixture();
  const [one, two] = await Promise.all(['edit', 'reaction'].map(readCause =>
    api.view('source', { id: 'm-private' }, { readCause })));
  assert.deepEqual(one, two);
  assert.deepEqual(calls.map(c => c.headers[cause]), ['edit']);
});

test('1822 the two refreshes queued by a new topic tip retain the topic cause', async t => {
  const { api, calls } = fixture();
  const dirty = [];
  const views = new TopicViews({ instanceId: bootstrap.instance_id, topicId, invalidate: key => dirty.push(key) });
  await views.refresh('topic', 2, async () => ({
    instance_id: bootstrap.instance_id, topic: { id: topicId, version: 2 },
    participants: [], summary: { topic_id: topicId, latest_message_id: 'm-private' },
  }));
  assert.deepEqual(dirty, ['messages', 'neighbors']);
  const watcher = new Freshness({ api, bootstrap, topicId, checkpoint: checkpoint(topic, 0),
    read: action => action({ readClass: 'background' }), yieldRead: async () => {},
    refresh: async (key, version, read) => {
      await read(key === 'messages' ? 'topic_messages' : 'source', { id: 'm-private' });
      return true;
    } });
  t.after(() => watcher.dispose());
  for (const key of dirty) watcher.invalidate(key, 2);
  await watcher.request({ changes: false });
  assert.deepEqual(calls.map(c => [c.name, c.headers[cause]]), [['topic_messages', 'topic'], ['source', 'topic']]);
});

test('1822 directory continuations keep the actors cause and their requested lane', async () => {
  const calls = [];
  const api = new Api('fixture', async (url, { headers, body }) => {
    const { name, args } = JSON.parse(body);
    calls.push([name, headers[cause], headers['X-AIM-Read-Class']]);
    return Response.json({ instance_id: 'fixture', items: [], next_cursor: args.cursor ? null : 'a-private' });
  });
  await readDirectory(api, 'fixture', { readClass: 'foreground' });
  assert.deepEqual(calls, [['actors', 'actors', 'foreground'], ['actors', 'actors', 'foreground']]);
});
