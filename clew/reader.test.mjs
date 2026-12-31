import test from 'node:test';
import assert from 'node:assert/strict';
import { admitOpening, reader, topics, workingSet } from './src/reader.mjs';
import { leaveFormattedText, listen, shell } from './src/format-visit.mjs';

const bootstrap = { instance_id: 'board', actor: 'reader', authority: { authority_id: 'test', authority_epoch: 1 }, limits: { page_max: 20 } };
const cursor = (kind, after_seq) => ({ v: 1, kind: 'checkpoint', after_seq,
  instance_id: 'board', actor_id: 'reader', authority_id: 'test', authority_epoch: 1,
  scope: { kind, id: kind === 'topic' ? 'a' : 'reader' } });
function changes(input, items = [], through = input.after_seq + 1) {
  const { scope } = input;
  return { scope, instance_id: 'board', baseline: false, has_more: false, continuation: null,
    items, checkpoint: cursor(scope.kind, through), covered_versions: scope.kind === 'topic' ? { topic: 1, notebook: 0 } : {} };
}
const key = (resource_kind, resource_id, seq) => ({ resource_kind, resource_id, seq, version: 1 });
const message = seq => ({ id: 'id-' + seq, topic_id: 'a', seq, author_id: 'smith', body: 'body ' + seq });
function opening(commit = 4) {
  return { header: { topic: { id: 'a', title: 'A', version: 1 }, participants: [] }, commit,
    checkpoint: cursor('topic', commit), actorCheckpoint: cursor('actor', commit),
    feed: { topic_id: 'a', instance_id: 'board', next_cursor: 'dossiers', relevant_versions: { topic: 1 },
      newest_seq: 4, items: [message(1), message(4)] } };
}

function setup(read, extra = {}) {
  const painted = [], controller = new AbortController();
  const refresh = reader({ bootstrap, topicId: 'a', signal: controller.signal,
    read, changed: update => painted.push(update), ...extra });
  return { refresh, painted, controller };
}

test('a sparse opening leaves a gap and never treats a dossier cursor as a message cursor', () => {
  const views = admitOpening(bootstrap, 'a', opening());
  const set = workingSet(views, 2);
  assert.deepEqual(set.loaded, ['id-1', 'id-4']);
  assert.equal(set.fullRecords, 2);
  assert.equal(set.runs, 2);
  assert.equal(views.newest, 4);
  assert.equal(views.olderCursor, null);
});

test('reject another instance, wrong topic, future row or inconsistent order before rendering', async () => {
  for (const corrupt of [
    o => { o.feed.instance_id = 'other'; },
    o => { o.header.topic.id = 'b'; },
    o => { o.feed.items[0].topic_id = 'b'; },
    o => { o.feed.newest_seq = 3; },
    o => { o.feed.items.reverse(); },
    o => { o.commit = undefined; },
  ]) {
    const answer = opening();
    corrupt(answer);
    const { refresh, painted } = setup(async () => answer);
    await assert.rejects(refresh());
    assert.deepEqual(painted, []);
  }
});

test('a burst of commits during a read coalesces and a later old snapshot cannot replace the newest', async () => {
  const first = Promise.withResolvers();
  const classes = [];
  const { refresh, painted } = setup(async (_api, _bootstrap, _topic, options) => {
    classes.push(options.readClass);
    return classes.length === 1 ? first.promise : opening(classes.length === 2 ? 6 : 5);
  }, { api: { view: (_name, { cursor }) => changes(cursor, [key('topic', 'a', cursor.after_seq + 1)]) } });
  const started = refresh();
  assert.equal(refresh(), started);
  assert.equal(refresh(), started);
  first.resolve(opening());
  await started;
  await refresh();
  assert.deepEqual(classes, ['foreground', 'background', 'background']);
  assert.deepEqual(painted.map(p => [p.opening.commit, p.initial]), [[4, true], [6, false]]);
});

test('leaving during the first read drops the answer and any queued live refresh', async () => {
  const answer = Promise.withResolvers();
  let calls = 0;
  const { refresh, painted, controller } = setup(() => { calls++; return answer.promise; });
  const started = refresh();
  refresh();
  controller.abort();
  answer.resolve(opening());
  await started;
  assert.equal(calls, 1);
  assert.deepEqual(painted, []);
});

test('load a missing linked message by ID and cancel when leaving during the second read', async () => {
  for (const leave of [true, false]) {
    const extra = { messageId: 'id-2', api: { view(name, args, { signal }) {
      assert.equal(name, 'topic_messages');
      assert.deepEqual(args, { topic_id: 'a', message_ids: ['id-2'] });
      assert.equal(signal, controller.signal);
      if (leave) controller.abort();
      return { ...opening().feed, items: [message(2)], next_cursor: null };
    } } };
    const { refresh, painted, controller } = setup(async () => opening(), extra);
    await refresh();
    if (leave) assert.deepEqual(painted, []);
    else assert.equal(painted[0].views.messages.get('id-2').body, 'body 2');
  }
});

test('the topic list is bounded to the confirmed board and workspace', async () => {
  const api = { async view(name, args) {
    assert.equal(args.limit, 20);
    if (name === 'workspaces') return { instance_id: 'board', items: [{ id: 'w' }] };
    assert.equal(args.workspace_id, 'w');
    return { instance_id: 'board', items: [{ id: 'a', workspace_id: 'w', title: 'A' },
      { id: 'b', workspace_id: 'other', title: 'B' }] };
  } };
  assert.deepEqual((await topics(api, bootstrap)).map(topic => topic.id), ['a']);
});

test('the formatter gets native events and clears held text on navigation', () => {
  const target = new EventTarget();
  let clicks = 0, left = 0;
  listen(target, 'click', () => { clicks++; }, { once: true });
  const stop = shell.follow({ begin() { left++; } });
  target.dispatchEvent(new Event('click'));
  target.dispatchEvent(new Event('click'));
  leaveFormattedText();
  stop();
  leaveFormattedText();
  assert.deepEqual([clicks, left], [1, 1]);
});

test('ten unrelated commits advance both windows together, then one local reply refreshes', async () => {
  let reads = 0, seq = 4;
  const api = { view(name, { windows, limit }, { readClass, signal }) {
    assert.equal(name, 'changes');
    assert.equal(readClass, 'background');
    assert.equal(signal, controller.signal);
    assert.equal(limit, 50);
    assert.deepEqual(windows.map(w => w.cursor.after_seq), [seq, seq]);
    assert.equal(windows[1].delivery_topics, true);
    seq++;
    return { instance_id: 'board', windows: [
      changes(windows[0].cursor, seq === 15 ? [key('topic', 'a', seq)] : []),
      changes(windows[1].cursor, [key('delivery', 'elsewhere', seq)]),
    ] };
  } };
  const { refresh, painted, controller } = setup(async () => { reads++; return opening(seq); },
    { live: { connected: true }, api });
  await refresh();
  for (let i = 0; i < 10; i++) await refresh();
  assert.equal(reads, 1);
  await refresh();
  assert.deepEqual(painted.map(p => p.opening.commit), [4, 15]);
});

test('private changes on a later page still refresh the reader without a topic version change', async () => {
  for (const [kind, id] of [['whisper', 'a'], ['edit', 'id-1'], ['removal', 'id-4'], ['edit_placement', 'a/id-1']]) {
    let reads = 0;
    const api = { view(_name, { cursor }) {
      if (cursor.scope.kind === 'topic') return changes(cursor, [], 6);
      if (cursor.kind === 'continuation') return changes(cursor, [key(kind, id, 6)], 6);
      return { ...changes(cursor), has_more: true, covered_versions: null, checkpoint: null,
        continuation: { ...cursor, kind: 'continuation', after_seq: 5, through_seq: 6, covered_versions: {} } };
    } };
    const { refresh, painted } = setup(async () => opening(4 + 2 * reads++), { api });
    await refresh();
    await refresh();
    assert.deepEqual(painted.map(p => p.opening.commit), [4, 6], kind);
  }
});

test('a bad private page cannot advance the public checkpoint or hide a refusal', async () => {
  for (const fail of [() => ({ error: { code: 'FORBIDDEN' } }), c => ({ ...changes(c), scope: { kind: 'actor', id: 'other' } })]) {
    let reads = 0, failed = false;
    const api = { view(_name, { cursor }) {
      assert.equal(cursor.after_seq, 4);
      if (cursor.scope.kind === 'actor' && !failed) {
        failed = true;
        return fail(cursor);
      }
      return changes(cursor);
    } };
    const { refresh } = setup(async () => { reads++; return opening(); }, { api });
    await refresh();
    await assert.rejects(refresh());
    await refresh();
    assert.equal(reads, 1);
  }
});

test('resync and a missed topic version each require a new confirmed opening', async () => {
  for (const action of ['resync', 'version']) {
    const api = { view(_name, { cursor }) {
      if (action === 'resync') return { error: { code: 'RESYNC_REQUIRED' } };
      return { ...changes(cursor), covered_versions: { topic: 2, notebook: 0 } };
    } };
    let commit = 4;
    const { refresh, painted } = setup(async () => opening(commit++), { api });
    await refresh();
    await refresh();
    assert.equal(painted.length, 2);
  }
});

test('only a successful session renewal permits one repeat of an interrupted opening', async () => {
  for (const renewed of [true, false]) {
    let reads = 0;
    const { refresh, painted } = setup(async () => {
      if (reads++ === 0) throw Object.assign(Error('Refused'), { renewal: Promise.resolve(renewed) });
      return opening();
    });
    if (renewed) await refresh();
    else await assert.rejects(refresh(), /Refused/);
    assert.equal(painted.length, Number(renewed));
    assert.equal(reads, renewed ? 2 : 1);
  }
});

test('retain the reply selected after opening when the next preview omits it', async () => {
  let commit = 4;
  const selection = {};
  const api = { view(name, args) {
    if (name === 'changes') return changes(args.cursor, [key('topic', 'a', 5)]);
    assert.equal(name, 'topic_messages');
    assert.deepEqual(args.message_ids, ['id-4']);
    return { ...opening().feed, items: [message(4)], next_cursor: null };
  } };
  const { refresh, painted } = setup(async () => {
    const response = opening(commit);
    if (commit > 4) response.feed.items.pop();
    return response;
  }, { api, selection });
  await refresh();
  selection.id = 'id-4';
  commit++;
  await refresh();
  assert.equal(painted[1].views.messages.get('id-4').body, 'body 4');
  assert.equal(painted[1].initial, false);
});

test('a sparse opening keeps all six attention previews between the root and last two rows', () => {
  const data = opening();
  const items = [1, 41, 42, 43, 44, 45, 46, 99, 100].map(n => ({
    ...message(n * 3), stack_position: { root_id: 'id-3', at: { acts: 1, messages: 300 } }, unread: n > 1,
  }));
  Object.assign(data.feed, { items, newest_seq: 300 });
  const views = admitOpening(bootstrap, 'a', data);
  assert.deepEqual([...views.messages.keys()], items.map(m => m.id));
});
