import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as settle } from 'node:timers/promises';
import { Api } from '../web/api.mjs';
import { directArrival, threadHistory } from './src/history.mjs';
import { admitOpening, reader, workingSet } from './src/reader.mjs';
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

test('editor receipts alone leave the opening intact, even for a draft keyed to the current topic', async () => {
  let reads = 0;
  const api = { view(_name, { cursor }) {
    const items = cursor.scope.kind === 'actor' ? [key('draft', 'id-1', 5), key('dossier_draft', 'a', 6), key('yours', 'id-4', 7)] : [];
    return changes(cursor, items, 7);
  } };
  const { refresh } = setup(async () => opening(4 + 2 * reads++), { api });
  await refresh();
  await refresh();
  assert.equal(reads, 1);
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

test('an early arrival requires an overlapping ordinary preview in the same open thread', () => {
  const held = seq => ({ ...message(seq), stack_position: { root_id: 'id-1' } });
  const snapshot = (...numbers) => ({ reader: 'reader', topicId: 'a', instanceId: 'board',
    newest: numbers.at(-1), membershipRevision: 2, messages: new Map(numbers.map(n => ['id-' + n, held(n)])) });
  const current = snapshot(1, 2, 3, 4), next = snapshot(1, 4, 10);
  const row = { root_id: 'id-1', message_cursor: 4 };
  const first = (views, preview = row, root = row.root_id) => directArrival(current, views, root, 4, preview);
  assert.equal(first(next).id, 'id-10');
  assert.equal(first(next, { ...row, message_cursor: 9 }), undefined, 'an attention card is not overlap');
  assert.equal(first(snapshot(1, 9, 10)), undefined);
  assert.equal(first(snapshot(1, 4, 9, 10)), undefined);
  assert.equal(first(next, row, 'id-3'), undefined);
  for (const patch of [{ reader: 'other' }, { instanceId: 'other' }, { topicId: 'b' }, { membershipRevision: 3 }]) {
    assert.equal(first({ ...next, ...patch }), undefined);
  }
  for (const patch of [{ stack_position: { root_id: 'id-3' } }, { withheld: true }, { removal: {} }, { author_id: 'reader' }]) {
    const views = snapshot(1, 4, 10);
    Object.assign(views.messages.get('id-10'), patch);
    assert.equal(first(views), undefined);
  }
});

test('a failed confirmation leaves the old checkpoint and checks held replies again', async () => {
  const order = [], seen = [];
  let reads = 0;
  const api = { peopleCheckVersion: 0, view(_name, { cursor }) {
    seen.push(cursor.after_seq);
    return changes(cursor, [key('topic', 'a', 5)]);
  } };
  const { refresh, painted } = setup(async () => opening(++reads === 1 ? 4 : 5), {
    api, preview() { order.push('preview'); },
    async prepare(_views, initial) {
      if (initial) return;
      order.push('confirm');
      if (reads === 2) throw Error('missed read');
    },
  });
  await refresh();
  await assert.rejects(refresh(), /missed read/);
  assert.equal(painted.length, 1);
  await refresh();
  assert.deepEqual(order, ['preview', 'confirm', 'preview', 'confirm']);
  assert.deepEqual(seen, [4, 4]);
  assert.equal(painted[1].opening.commit, 5);
});

test('an account check or closing the visit prevents an early paint', async () => {
  for (const reason of ['checking', 'changed', 'closed', 'signedOut']) {
    const api = { peopleCheckVersion: 0, view: (_name, { cursor }) => changes(cursor, [key('topic', 'a', 5)]) };
    let reads = 0, calls = 0;
    const { refresh, controller } = setup(async () => {
      if (!reads++) return opening();
      if (reason === 'checking') api.peopleChecking = true;
      if (reason === 'changed') api.peopleCheckVersion++;
      if (reason === 'closed') controller.abort();
      if (reason === 'signedOut') api.signedOut = true;
      return opening(5);
    }, { api, preview() { calls++; } });
    await refresh();
    await refresh();
    assert.equal(calls, 0);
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

test('one warning deadline covers changes, reopening and named confirmations of held cards', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const api = new Api('fixture'), calls = [], warnings = [];
  const signal = new AbortController().signal;
  const host = { ownerDocument: { getElementById: () => ({ dataset: {} }), getSelection: () => null } };
  const { prepare } = threadHistory({ api, signal, bootstrap, topicId: 'a', host,
    place: { visible: () => ({ id: 'id-3' }) } });
  const busy = { error: { code: 'SERVER_BUSY' } };
  let blocked = 'changes';
  api.view = (name, args, options) => {
    const kind = name === 'topic_messages' ? args.message_ids[0] : name;
    const answer = () => {
      calls.push(kind);
      if (kind === blocked) return busy;
      if (name === 'changes') return changes(args.cursor, [key('topic', 'a', 5)]);
      if (name === 'topic_opening') return opening(5);
      assert.deepEqual(args.message_ids, [kind]);
      return { ...opening().feed, items: [message(Number(kind.slice(3)))], next_cursor: null };
    };
    if (!painted.length) return answer();
    assert.equal(options.readClass, 'background');
    assert(options.whileBusy());
    return options.readTurn(answer);
  };
  const { refresh, painted } = setup((_api, _bootstrap, _topic, options) =>
    painted.length ? api.view('topic_opening', {}, options) : opening(), {
    signal, api, prepare, selection: { id: 'id-2' }, warn: value => warnings.push(value),
  });
  await refresh();
  const updated = refresh();
  await settle();
  async function advance(ms, refuse) {
    blocked = refuse;
    t.mock.timers.tick(ms);
    await settle();
    if (refuse) assert.equal(calls.at(-1), refuse);
  }
  await advance(25000, 'topic_opening');
  await advance(250, 'id-3');
  for (const delay of [250, 750, 1500]) await advance(delay, 'id-3');
  assert.equal(calls.filter(kind => kind === 'id-3').length, 4);
  await advance(2249, 'id-3');
  assert.deepEqual(warnings, []);
  await advance(1, 'id-3');
  assert.deepEqual(warnings, [busy]);
  await advance(4000, null);
  await updated;
  assert.deepEqual(painted.map(row => row.opening.commit), [4, 5]);
  assert(painted[1].views.messages.has('id-3'));
  await advance(60000, null);
  assert.equal(warnings.length, 1);
});
