import assert from 'node:assert/strict';
import test from 'node:test';
import { Api } from '../web/api.mjs';
import { expandPositions } from '../web/dossier-positions.mjs';
import { openingRetries } from './src/opening-retry.mjs';
import { reader } from './src/reader.mjs';
import { threadHistory } from './src/history.mjs';

const instance_id = 'board', actor = 'reader', topic_id = 'garden';
const authority = { authority_id: 'garden', authority_epoch: 1 };
const bootstrap = { instance_id, actor, authority, limits: { page_max: 100 },
  transport: { read_admission: { version: 1, header: 'X-AIM-Read-Class',
    foreground: { slots: 1, max_waiters: 8, queue_timeout_ms: 5000 },
    background: { slots: 1, max_waiters: 2, queue_timeout_ms: 500 } } } };
const card = seq => ({ topic_id, id: 'm' + seq, seq, author_id: 'writer', body: 'Note ' + seq, unread: true });
const refused = code => ({ instance_id, error: { code } });
const tooLarge = refused('VIEW_TOO_LARGE');
const header = { instance_id, topic: { id: topic_id, kind: 'topic', version: 2, workspace_id: 'w' },
  participants: [], summary: { topic_id, message_count: 4 } };
function feed(commit = 4) {
  return { instance_id, topic_id, commit_seq: commit, relevant_versions: { topic: 2 }, newest_seq: commit,
    items: [card(1), card(commit)], dossiers: [{ root_id: 'm1', message_cursor: 4, reply_total: 3 }],
    next_cursor: [1, 'm1'], counts: { open: 10 } };
}
function changes(scope, after_seq = 13, baseline = true, items = []) {
  return { instance_id, scope, baseline, items, has_more: false, continuation: null,
    covered_versions: scope.kind === 'topic' ? { topic: 2, notebook: 0 } : {},
    checkpoint: { v: 1, kind: 'checkpoint', instance_id, actor_id: actor, ...authority, scope, after_seq } };
}
function valid() {
  return { instance_id, topic_id, commit_seq: 4, header, feed: feed(), editor: null,
    topic_changes: changes({ kind: 'topic', id: topic_id }), actor_changes: changes({ kind: 'actor', id: actor }) };
}
function visit(overrides, options = {}) {
  const calls = [], paints = [], controller = new AbortController();
  const views = { topic_opening: () => tooLarge, topic: () => header, topic_dossiers: () => feed(),
    changes: ({ scope }) => changes(scope), ...overrides };
  const api = { async view(name, args, { signal }) {
    signal.throwIfAborted();
    calls.push(name);
    return views[name](args, signal);
  } };
  const refresh = reader({ api, bootstrap, topicId: topic_id, signal: controller.signal,
    changed: update => paints.push(update), ...options });
  return { refresh, paints, calls, controller };
}

test('the ordinary fast path has one request and no baseline reads', async () => {
  const { refresh, calls, paints } = visit({ topic_opening(args) {
    assert.deepEqual(args, { topic_id });
    return valid();
  } });
  await refresh();
  assert.deepEqual(calls, ['topic_opening']);
  assert.equal(paints.length, 1);
});

test('a busy fallback window cancels its sibling before the next pair starts', { timeout: 1000 }, async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const lifetime = new AbortController();
  const document = new EventTarget();
  const actorStarted = Promise.withResolvers();
  let topics = 0, actors = 0, cancelled = false;
  const { refresh, paints, controller } = visit({
    changes({ scope }, signal) {
      if (scope.kind === 'topic' && topics++ === 0) return refused('DATABASE_BUSY');
      if (scope.kind !== 'actor' || actors++ !== 0) return changes(scope);
      actorStarted.resolve();
      return new Promise((resolve, reject) => signal.addEventListener('abort', () => {
        cancelled = true;
        reject(signal.reason);
      }, { once: true }));
    },
  }, { openingRetries: openingRetries(document, lifetime.signal) });
  t.after(() => {
    controller.abort();
    lifetime.abort();
  });
  const ready = refresh();
  void ready.catch(() => {});
  await actorStarted.promise;
  await new Promise(setImmediate);
  assert.equal(cancelled, true);
  assert.equal(actors, 1);
  t.mock.timers.tick(250);
  await ready;
  assert.equal(actors, 2);
  assert.equal(paints.length, 1);
});

for (const [label, opening] of Object.entries({
  oversized: () => tooLarge,
  unsupported: () => refused('UNKNOWN_VIEW'),
  unconfirmed: () => ({ ...valid(), actor_changes: changes({ kind: 'actor', id: actor }, 15) }),
  'missing commit': () => ({ ...valid(), commit_seq: null }),
  'bad message order': () => ({ ...valid(), feed: { ...feed(), items: [card(4), card(1)] } }),
  'broken position table': () => expandPositions({ position_format: 'root-table-v1', positions: {}, items: [card(1)] }),
})) {
  test(label + ' falls back once without turning a sparse cursor into a history cursor', async () => {
    const { calls, refresh, paints } = visit({ topic_opening: opening });
    await refresh();
    assert.deepEqual(calls, ['topic_opening', 'changes', 'changes', 'topic', 'topic_dossiers']);
    assert.equal(paints.length, 1);
    const [{ views, opening: snapshot }] = paints;
    assert.deepEqual(views.threadCursor, [1, 'm1']);
    assert.equal(views.olderCursor, null);
    assert.equal(snapshot.feed.dossiers[0].message_cursor, 4);
    assert.equal(views.messages.get('m1').unread, true);
    assert.equal(snapshot.commit, 4);
  });
}

test('a whisper after the feed read is seen on the next pass even when the topic version stays fixed', async () => {
  let delivered = false;
  const seen = [];
  const { refresh, paints } = visit({
    changes({ scope, cursor }) {
      if (!cursor) return changes(scope, delivered ? 16 : scope.kind === 'topic' ? 12 : 13);
      seen.push([scope.kind, cursor.after_seq]);
      return changes(scope, 16, false, scope.kind === 'actor' && cursor.after_seq < 16 ?
        [{ seq: 16, version: 1, resource_kind: 'delivery', resource_id: topic_id }] : []);
    },
    topic_dossiers() {
      const result = feed(delivered ? 5 : 4);
      delivered = true;
      return result;
    },
  });
  await refresh();
  await refresh();
  await refresh();
  assert.deepEqual(seen, [['topic', 12], ['actor', 13], ['topic', 16], ['actor', 16]]);
  assert.deepEqual(paints.map(p => p.views.newest), [4, 5]);
});

test('a delivery already in the feed is retired by a confirmed opening at the same commit', async () => {
  const seen = [];
  let openings = 0;
  const { refresh, paints } = visit({
    topic_opening: () => ++openings === 1 ? tooLarge : valid(),
    changes({ scope, cursor }) {
      if (!cursor) return changes(scope, 12);
      seen.push([scope.kind, cursor.after_seq]);
      return changes(scope, 13, false, scope.kind === 'actor' && cursor.after_seq < 13 ?
        [{ seq: 13, version: 1, resource_kind: 'delivery', resource_id: topic_id }] : []);
    },
  });
  await refresh();
  await refresh();
  await refresh();
  assert.deepEqual(seen, [['topic', 12], ['actor', 12], ['topic', 13], ['actor', 13]]);
  assert.equal(openings, 2);
  assert.equal(paints.length, 1);
});

test('permission, session, temporary and transport failures never trigger ordinary reads', async () => {
  for (const value of [refused('DATABASE_BUSY'), refused('SERVER_BUSY'), refused('FORBIDDEN'),
    refused('SESSION_REQUIRED'), refused('NOT_FOUND'), { ...valid(), landing: refused('FORBIDDEN') },
    new TypeError('offline'), Object.assign(Error('server'), { status: 503, details: tooLarge })]) {
    const { calls, refresh, paints } = visit({ topic_opening() {
      if (value instanceof Error) throw value;
      return value;
    } });
    await assert.rejects(refresh(), error => value instanceof Error ? error === value :
      error.details.error.code === (value.error ?? value.landing.error).code);
    assert.deepEqual(calls, ['topic_opening']);
    assert.deepEqual(paints, []);
  }
});

test('queued refreshes stop on an initial access refusal', async () => {
  for (const code of ['FORBIDDEN', 'SESSION_REQUIRED', 'NOT_FOUND']) {
    const { calls, refresh, paints } = visit({ topic_opening: () => refused(code) });
    const first = refresh();
    assert.equal(refresh(), first);
    await assert.rejects(first, error => error.details.error.code === code);
    assert.deepEqual(calls, ['topic_opening']);
    assert.deepEqual(paints, []);
  }
});

test('a denied link cannot borrow access from a preview, including after an unconfirmed landing', async () => {
  const { refresh, calls, paints } = visit({ topic_opening: valid, topic_messages({ message_ids }) {
    assert.deepEqual(message_ids, ['m1']);
    return refused('FORBIDDEN');
  } }, { messageId: 'm1' });
  const first = refresh();
  assert.equal(refresh(), first);
  await assert.rejects(first, /FORBIDDEN/);
  assert.equal(calls.filter(n => n === 'topic_dossiers').length, 1);
  assert.equal(calls.filter(n => n === 'topic_messages').length, 1);
  assert.equal(calls.at(-1), 'topic_messages');
  assert.deepEqual(paints, []);
});

test('an oversized fallback does not loop on queued or later refreshes and explicit Retry starts over', async () => {
  let retry = false;
  const { calls, refresh, paints } = visit({ topic_dossiers: () => retry ? feed() : tooLarge });
  const load = refresh();
  assert.equal(refresh(), load);
  await assert.rejects(load, /VIEW_TOO_LARGE/);
  await assert.rejects(refresh(), /VIEW_TOO_LARGE/);
  assert.deepEqual(calls, ['topic_opening', 'changes', 'changes', 'topic', 'topic_dossiers']);
  assert.deepEqual(paints, []);
  retry = true;
  await refresh.foreground();
  assert.equal(paints.length, 1);
  assert.equal(calls.filter(name => name === 'topic_dossiers').length, 2);
});

test('malformed ordinary reads stop before painting or advancing checkpoints', async () => {
  for (const overrides of [
    { topic: () => ({ ...header, summary: { topic_id: 'other' } }) },
    { topic_dossiers: () => ({ ...feed(), relevant_versions: { topic: 3 } }) },
    { topic_dossiers: () => ({ ...feed(), dossiers: [null] }) },
    { topic_dossiers: () => ({ ...feed(), next_cursor: 4 }) },
    { topic_dossiers: () => ({ ...feed(), dossiers: [{ root_id: 'm1', message_cursor: -1 }] }) },
    { changes: ({ scope }) => changes({ ...scope, id: 'wrong' }) },
  ]) {
    const { refresh, paints, calls } = visit(overrides);
    await assert.rejects(refresh());
    assert.equal(paints.length, 0);
    assert(calls.filter(n => n === 'topic_dossiers').length <= 1);
  }
});

test('a stale fallback cannot paint after a new foreground visit takes over', async () => {
  let complete, arrived, first = true;
  const waiting = new Promise(resolve => { arrived = resolve; });
  const { refresh, paints } = visit({
    topic_opening() {
      if (!first) return valid();
      first = false;
      return tooLarge;
    },
    topic_dossiers() {
      arrived();
      return new Promise(resolve => { complete = resolve; });
    },
  });
  const initial = refresh();
  await waiting;
  await refresh.foreground();
  complete(feed(15));
  await initial;
  assert.deepEqual(paints.map(p => p.opening.commit), [4]);
});

test('a failed refresh keeps the last confirmed view and waits for explicit retry', async () => {
  let mode = 'first';
  const { refresh, paints, calls } = visit({
    topic_opening() { return mode === 'first' ? valid() : tooLarge; },
    topic_dossiers() { return mode === 'failed' ? tooLarge : feed(5); },
  });
  await refresh();
  mode = 'failed';
  await assert.rejects(refresh.foreground(), /VIEW_TOO_LARGE/);
  await assert.rejects(refresh(), /VIEW_TOO_LARGE/);
  assert.equal(calls.filter(n => n === 'topic_opening').length, 2);
  assert.deepEqual(paints.map(p => p.opening.commit), [4]);
  mode = 'retry';
  await refresh.foreground();
  assert.deepEqual(paints.map(p => p.opening.commit), [4, 5]);
});

test('a named message proves its topic on the card even without a page-level topic ID', async () => {
  for (const topic of [topic_id, 'other']) {
    const { refresh, paints } = visit({
      topic_messages: () => ({ instance_id, items: [{ ...card(4), topic_id: topic }] }),
    }, { messageId: 'm4' });
    if (topic === topic_id) await refresh();
    else await assert.rejects(refresh(), /unavailable/);
    assert.equal(paints.length, topic === topic_id ? 1 : 0);
  }
});

const older = { ...card(3), stack_position: { root_id: 'm2', at: { acts: 1, messages: 4 } } };
const named = items => ({ instance_id, relevant_versions: { topic: 2 }, items, next_cursor: null });

test('saved reply, position and opener arrive in the first read, with no change to the feed cursor', async () => {
  const place = { resume: { id: 'm3' }, replyId: 'm3' };
  const { prepare } = threadHistory({ api: { view() { assert.fail('unexpected history read'); } },
    signal: new AbortController().signal, bootstrap, topicId: topic_id, place,
    host: { ownerDocument: { getElementById: () => ({ dataset: {} }) } } });
  const { refresh, calls, paints } = visit({ topic_opening(args) {
    assert.deepEqual(args, { topic_id, remembered_message_ids: ['m3'] });
    return { ...valid(), remembered: named([card(2), older]) };
  } }, { selection: { id: 'm3' }, remembered: [place.resume.id, place.replyId], prepare });
  await refresh();
  assert.deepEqual(calls, ['topic_opening']);
  assert.deepEqual([...paints[0].views.messages.keys()].sort(), ['m1', 'm2', 'm3', 'm4']);
  assert.deepEqual(paints[0].views.threadCursor, [1, 'm1']);
  assert.equal(paints[0].views.newest, 4);
  assert.equal(paints[0].views.olderCursor, null);
});

test('a missing or unconfirmed extra uses only the named fallback and preserves the opening', async () => {
  for (const remembered of [undefined, named([card(2)]), { ...named([older]), instance_id: 'elsewhere' },
    { ...named([older]), membership_revision: 1 }, { ...named([older]), relevant_versions: { topic: 1 } },
    named([{ ...older, topic_id: 'elsewhere' }]), named([older, older]), named([{ ...older, seq: 4 }]),
    named([{ ...older, seq: 5 }])]) {
    const { calls, refresh, paints } = visit({ topic_opening: () => ({ ...valid(), remembered }),
      topic_messages(args) {
        assert.deepEqual(args, { topic_id, message_ids: ['m3'] });
        return named([older]);
      } }, { selection: { id: 'm3' }, remembered: ['m2'] });
    await refresh();
    assert.deepEqual(calls, ['topic_opening', 'topic_messages']);
    assert.equal(paints[0].views.membershipRevision, 0);
    assert.equal(paints[0].views.messages.get('m3').body, older.body);
  }
});

test('identical saved sets reuse an in-flight opening while plain and different sets stay separate', async () => {
  const api = new Api('fixture'), sent = [];
  api.request = async (_path, { args }) => { sent.push(args); return valid(); };
  const reads = [[], ['m3', 'm2'], ['m2', 'm3', 'm2'], ['m3'], [], ['m2', '', false, 'm3']].map(remembered =>
    visit({}, { api, remembered }).refresh());
  await Promise.all(reads);
  assert.deepEqual(sent, [{ topic_id }, { topic_id, remembered_message_ids: ['m2', 'm3'] },
    { topic_id, remembered_message_ids: ['m3'] }]);
});
