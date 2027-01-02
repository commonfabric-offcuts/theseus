import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as settle } from 'node:timers/promises';
import { Api } from '../web/api.mjs';
import { directArrival, threadHistory } from './src/history.mjs';
import { admitOpening, reader, workingSet } from './src/reader.mjs';
import { openingRetries } from './src/opening-retry.mjs';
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
      assert.equal(signal.aborted, false);
      if (leave) controller.abort();
      assert.equal(signal.aborted, leave);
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
  let reads = 0, seq = 4, active;
  const api = { view(name, { windows, limit }, { readClass, signal }) {
    assert.equal(name, 'changes');
    assert.equal(readClass, 'background');
    assert.equal(signal.aborted, false);
    active = signal;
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
  controller.abort();
  assert.ok(active.aborted);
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

test('a quiet boundary can change hands without a commit and still rejects an older read', async () => {
  const sent = { root_id: 'id-1', hands: 'theirs', sign: 'received', message_id: 'id-1', agent_count: 0,
    who: null, since: 100, reason: null };
  const quiet = { ...sent, hands: 'yours', sign: 'no_answer_yet', reason: 'no_answer' };
  const reads = [[4, sent], [4, quiet], [3, sent]];
  const { refresh, painted } = setup(async () => {
    const [commit, hand] = reads.shift();
    const result = opening(commit);
    result.feed.dossiers = [hand];
    return result;
  });
  await refresh();
  await refresh(true);
  await refresh(true);
  assert.deepEqual(painted.map(update => update.views.threadHands.get('id-1').hands), ['theirs', 'yours']);
});

test('renewal and Retry still confirm a failed quiet check when neither cursor moved', async () => {
  for (const renewal of [true, false]) {
    let reads = 0;
    const api = { view: (_name, { cursor }) => changes(cursor, []) };
    const { refresh, painted } = setup(async () => {
      if (++reads === 2) throw Object.assign(Error('missed'), { renewal: Promise.resolve(renewal) });
      return opening();
    }, { api });
    await refresh();
    if (renewal) await refresh(true);
    else {
      await assert.rejects(refresh(true), /missed/);
      await refresh();
    }
    assert.equal(reads, 3);
    assert.equal(painted.length, 2);
    await refresh();
    assert.equal(reads, 3);
  }
});

test('a deadline queued as the tab hides stays due for the next visible pass', async () => {
  let visible = true, reads = 0;
  const api = { view: (_name, { cursor }) => changes(cursor, []) };
  const { refresh, painted } = setup(async () => { reads++; return opening(); }, { api, visible: () => visible });
  await refresh();
  visible = false;
  await refresh(true);
  await refresh();
  assert.equal(reads, 1);
  visible = true;
  await refresh();
  assert.equal(reads, 2);
  assert.equal(painted.length, 2);
});

test('private pin hits, including unloaded edits and workspace pages, do not reopen the chat', async () => {
  const hits = [];
  let seq = 4;
  const api = { view(name, { windows }) {
    assert.equal(name, 'changes');
    const [topic, actor] = windows;
    assert.equal(topic.pin_topic, undefined);
    assert.equal(actor.pin_topic, 'a');
    const keys = [
      { ...key('edit', 'id-3', ++seq), pin_hit: true },
      key('pin_workspace', 'a', ++seq),
      key('pin_workspace', 'other', ++seq),
      { ...key('delivery', 'unrelated', ++seq), pin_hit: false },
    ];
    return { instance_id: 'board', windows: [
      changes(topic.cursor, [], seq), changes(actor.cursor, keys, seq),
    ] };
  } };
  const { refresh, painted } = setup(async () => opening(seq),
    { api, live: { connected: true }, pinsChanged: kinds => hits.push([...kinds]) });
  await refresh();
  await refresh();
  assert.equal(painted.length, 1);
  assert.deepEqual(hits, [['edit', 'pin_workspace']]);
});

test('a pin hit after a private continuation is observed, unrelated windows cost no pin read', async () => {
  const hits = [];
  const api = { view(name, { scope, cursor, pin_topic }) {
    if (scope.kind === 'topic') {
      assert.equal(pin_topic, undefined);
      return changes(cursor, [], cursor.after_seq + 2);
    }
    assert.equal(pin_topic, 'a');
    if (cursor.kind === 'continuation') return changes(cursor, [{ ...key('delivery', 'opaque', 6), pin_hit: true }], 6);
    if (cursor.after_seq === 6) return changes(cursor, [
      { ...key('edit', 'id-2', 7), pin_hit: false }, key('pin_workspace', 'other', 8)], 8);
    return { ...changes(cursor), has_more: true, covered_versions: null, checkpoint: null,
      continuation: { ...cursor, kind: 'continuation', after_seq: 5, through_seq: 6, covered_versions: {} } };
  } };
  const { refresh, painted } = setup(async () => opening(), { api, pinsChanged: kinds => hits.push([...kinds]) });
  await refresh();
  await refresh();
  await refresh();
  assert.equal(painted.length, 1);
  assert.deepEqual(hits, [['delivery']]);
});

test('a reload invalidates pins even if the topic change preempts the private window', async () => {
  let reads = 0;
  const hits = [];
  const api = { view(name, { cursor }) {
    assert.equal(cursor.scope.kind, 'topic');
    return changes(cursor, [key('topic', 'a', 5)]);
  } };
  const { refresh, painted } = setup(async () => opening(4 + reads++), { api, pinsChanged: kinds => hits.push([...kinds]) });
  await refresh();
  await refresh();
  assert.equal(painted.length, 2);
  assert.deepEqual(hits, [['reload']]);
});

test('Notebook and linked wiki signals only refresh a matching pinned source', async () => {
  const hits = [];
  const api = { view(name, { cursor }) {
    return cursor.scope.kind === 'topic'
      ? changes(cursor, [key('memory', 'my-page', 5), key('memory', 'other-page', 6)], 8)
      : changes(cursor, [key('linked_knowledge', 'here', 7), key('linked_knowledge', 'elsewhere', 8)], 8);
  } };
  const { refresh, painted } = setup(async () => opening(), { api,
    pinnedSource: item => ['my-page', 'here'].includes(item.resource_id),
    pinsChanged: kinds => hits.push([...kinds]) });
  await refresh();
  await refresh();
  assert.equal(painted.length, 1);
  assert.deepEqual(hits, [['memory', 'linked_knowledge']]);
});

test('a save overtakes a blocked change window and discards the old queued pass, result and error', async () => {
  for (const fail of [false, true]) {
    const gate = Promise.withResolvers(), started = Promise.withResolvers();
    const reads = [], windows = [];
    let confirmed = 0;
    const api = { view(name, { cursor }, options) {
      assert.equal(name, 'changes');
      windows.push([options.readClass, cursor.after_seq]);
      if (windows.length > 1) return changes(cursor);
      started.resolve(options.signal);
      return gate.promise;
    } };
    const { refresh, painted } = setup(async (_api, _b, _t, options) => {
      reads.push(options.readClass);
      return opening(reads.length === 1 ? 4 : 6);
    }, { api, confirmed: () => confirmed++ });
    await refresh();
    const passive = refresh();
    const signal = await started.promise;
    assert.equal(refresh(), passive);
    await refresh.foreground();
    assert.ok(signal.aborted);
    assert.deepEqual(painted.map(p => p.opening.commit), [4, 6]);
    if (fail) gate.reject(Error('stale'));
    else gate.resolve(changes(cursor('topic', 4), [key('topic', 'a', 5)]));
    await passive;
    assert.equal(confirmed, 2);
    assert.deepEqual(reads, ['foreground', 'foreground']);
    assert.deepEqual(windows, [['background', 4]]);
    await refresh();
    assert.deepEqual(windows.slice(1), [['background', 6], ['background', 6]]);
  }
});

test('a late background opening cannot preview, prepare or paint after a save', async () => {
  const gate = Promise.withResolvers(), started = Promise.withResolvers();
  let commit = 4;
  const seen = [];
  const api = { view: (_n, { cursor }) => changes(cursor, [key('topic', 'a', 5)]) };
  const { refresh, painted } = setup((_api, _b, _t, { readClass }) => {
    if (readClass === 'foreground') return opening(commit++);
    started.resolve();
    return gate.promise;
  }, { api, preview(_views, value) { seen.push(value.commit); },
    prepare(_views, _initial, options) { seen.push(options.readClass); } });
  await refresh();
  const old = refresh();
  await started.promise;
  await refresh.foreground();
  gate.resolve(opening(9));
  await old;
  assert.deepEqual(seen, ['foreground', 5, 'foreground']);
  assert.deepEqual(painted.map(p => p.opening.commit), [4, 5]);
});

test('a newer save supersedes pending preparation and later arrivals follow only the new cursors', async () => {
  const gate = Promise.withResolvers(), preparing = Promise.withResolvers();
  const reads = [], windows = [];
  const api = { view(name, { cursor }, { readClass }) {
    assert.equal(name, 'changes');
    windows.push([readClass, cursor.after_seq]);
    return changes(cursor, [key('topic', 'a', cursor.after_seq + 1)]);
  } };
  const { refresh, painted } = setup((_api, _b, _t, { readClass }) => {
    reads.push(readClass);
    return opening(3 + reads.length);
  }, { api, async prepare(_views, _initial, { signal }) {
    if (reads.length === 2) { preparing.resolve(signal); await gate.promise; }
  } });
  await refresh();
  const old = refresh.foreground();
  const signal = await preparing.promise;
  const saved = refresh.foreground();
  const arrival = refresh();
  await saved;
  assert.ok(signal.aborted);
  gate.resolve();
  await Promise.all([old, arrival]);
  assert.deepEqual(painted.map(p => p.opening.commit), [4, 6, 7]);
  assert.deepEqual(windows, [['background', 6]]);
  assert.deepEqual(reads, ['foreground', 'foreground', 'foreground', 'background']);
});

// The current Reader deliberately skips window checks unless a thread
// is open. Commit the first paint before asking it to re-read held cards.
function heldWindow(api, signal, reply = { dataset: {} }, place = {}, messageId) {
  return threadHistory({ api, signal, bootstrap, topicId: 'a', messageId,
    host: { querySelectorAll: () => [], ownerDocument: { getElementById: () => reply, getSelection: () => null } },
    place: Object.assign(place, { visible: () => ({ id: 'id-3' }), paint: show => show() }),
    paint: views => ({ id: 'id-1', messages: [views.messages.get('id-1')], newest: 1, boundary: { later: new Set() } }),
    fold() {} });
}
function showWindow(history, first) {
  const { views, opening } = first;
  history.update(views, { ...opening, feed: { ...opening.feed, dossiers: [{ root_id: 'id-1' }] } }, true);
}

for (const source of ['position', 'reply', 'session']) {
  test('a refused saved ' + source + ' opens a fresh topic without the missing message', async () => {
    const { signal } = new AbortController();
    const calls = [];
    const api = { view(name, args) {
      assert.equal(name, 'topic_messages');
      calls.push(args.message_ids);
      return { error: { code: 'FORBIDDEN' } };
    } };
    const place = {
      resume: source === 'position' ? { id: 'gone' } : null,
      replyId: source === 'reply' ? 'gone' : null,
      forget() { calls.push('forget'); this.resume = this.replyId = null; },
    };
    const selection = { id: source === 'position' ? 'id-1' : 'gone', remember: id => calls.push(id) };
    const history = heldWindow(api, signal, undefined, place);
    let count = 0;
    const { refresh, painted } = setup(() => opening(4 + count++),
      { api, signal, place, selection, prepare: history.prepare });
    await refresh();
    assert.deepEqual(painted.map(p => [p.opening.commit, p.initial]), [[5, true]]);
    assert.equal(place.resume, null);
    assert.equal(place.replyId, null);
    assert.equal(selection.id, source === 'position' ? 'id-1' : null);
    assert.deepEqual(calls, source === 'position' ? [['gone'], 'forget'] : [['gone'], 'forget', null]);
  });
}

test('a refused saved place drops only the place when the link is still readable', async () => {
  const { signal } = new AbortController();
  const place = { resume: { id: 'gone' }, forget() { this.resume = null; } };
  const api = { view(name, args) {
    assert.equal(name, 'topic_messages');
    assert.deepEqual(args.message_ids, ['gone']);
    return { error: { code: 'FORBIDDEN' } };
  } };
  const messageId = 'id-1', links = [];
  const history = heldWindow(api, signal, undefined, place, messageId);
  const { refresh, painted } = setup((api, bootstrap, topic, options, unused, id) => {
    links.push(id);
    return opening(3 + links.length);
  }, { api, signal, place, messageId, prepare: history.prepare });
  await refresh();
  assert.deepEqual(links, [messageId, messageId]);
  assert.equal(place.resume, null);
  assert.deepEqual(painted.map(p => p.opening.commit), [5]);
});

test('a refused saved message cannot authorize a revoked topic or revive a refused visit', async () => {
  let count = 0, named = 0;
  const refused = Object.assign(Error('Topic access lost'), { code: 'FORBIDDEN' });
  const { refresh, painted } = setup(() => {
    if (++count > 1) throw refused;
    return opening();
  }, { api: { view() { named++; return { error: { code: 'FORBIDDEN' } }; } },
    selection: { id: 'gone', remember() {} }, place: { forget() {} } });
  await assert.rejects(refresh(), e => e === refused);
  await assert.rejects(refresh(), e => e === refused);
  assert.deepEqual([count, named, painted.length], [2, 1, 0]);
});

test('only a saved hint can recover from a message refusal during opening', async () => {
  for (const [code, link, details] of [
    ['FORBIDDEN', 'gone'], ['FORBIDDEN', null, { status: 401 }], ['FORBIDDEN', null, { renewal: Promise.resolve(false) }],
    ['SESSION_REQUIRED'], ['AUTHORITY_CHANGED'], ['SERVER_BUSY'],
  ]) {
    const error = Object.assign(Error('Denied'), { code }, details);
    let count = 0;
    const { refresh, painted } = setup(() => { count++; return opening(); },
      { api: { view() { throw error; } }, messageId: link, selection: { id: 'gone', remember: assert.fail },
        place: { resume: { id: 'gone' }, forget: assert.fail } });
    await assert.rejects(refresh(), e => e === error);
    assert.deepEqual([count, painted.length], [1, 0]);
  }
});

test('a refused newest page or a later reply refresh cannot discard saved state', async () => {
  const { signal } = new AbortController();
  const denied = Object.assign(Error('Access lost'), { code: 'FORBIDDEN' });
  const place = { forget: assert.fail };
  const api = { view() { throw denied; } };
  const history = heldWindow(api, signal, undefined, place);
  const newest = setup(() => {
    const snapshot = opening();
    snapshot.feed.items.pop();
    return snapshot;
  }, { signal, api, place, prepare: history.prepare });
  await assert.rejects(newest.refresh(), e => e === denied);
  assert.equal(newest.painted.length, 0);

  let count = 0;
  const selection = { id: 'id-4', remember: assert.fail };
  const read = setup(() => {
    const snapshot = opening(4 + count++);
    if (count > 1) snapshot.feed.items.pop();
    return snapshot;
  }, { signal, api, place, selection });
  await read.refresh();
  await assert.rejects(read.refresh.foreground(), e => e === denied);
  assert.deepEqual([count, read.painted.length, selection.id], [2, 1, 'id-4']);
});

test('leaving while the saved lookup is pending cannot clear a later visit', async () => {
  const visit = new AbortController();
  const api = { view() {
    visit.abort();
    return { error: { code: 'FORBIDDEN' } };
  } };
  const { refresh, painted } = setup(() => opening(), { api, signal: visit.signal,
    selection: { id: 'gone', remember: assert.fail }, place: { forget: assert.fail } });
  await refresh();
  assert.equal(painted.length, 0);
});

test('pinned replies, held cards and missing roots are rechecked in the class of their opening', async () => {
  const named = [], selected = {}, reply = { dataset: {} };
  const api = { view(name, args, { readClass }) {
    if (name === 'changes') return changes(args.cursor, [key('topic', 'a', args.cursor.after_seq + 1)]);
    assert.equal(name, 'topic_messages');
    named.push([readClass, ...args.message_ids]);
    const items = args.message_ids.map(id => ({ ...message(Number(id.slice(3))),
      body: readClass, stack_position: { root_id: 'id-2', at: { acts: 1, messages: 4 } } }));
    return { ...opening().feed, next_cursor: null, items };
  } };
  const signal = new AbortController().signal;
  const history = heldWindow(api, signal, reply);
  let commit = 4;
  const { refresh, painted } = setup(() => opening(commit++), { api, selection: selected, signal, prepare: history.prepare });
  await refresh();
  showWindow(history, painted[0]);
  selected.id = 'id-3';
  await refresh();
  await refresh.foreground();
  selected.id = null;
  await refresh.foreground();
  assert.deepEqual(named, ['background', 'foreground', 'foreground'].flatMap(kind =>
    [[kind, 'id-3'], [kind, 'id-2']]));
  assert.deepEqual(painted.slice(1).map(p => p.views.messages.get('id-3').body),
    ['background', 'foreground', 'foreground']);
});

test('Retry goes directly to the opening even at the same commit and reports current errors', async () => {
  let attempts = 0, confirmations = 0;
  const { refresh, painted } = setup(() => {
    if (++attempts === 2) throw Error('current failure');
    return opening();
  }, { confirmed() { confirmations++; } });
  await refresh();
  await assert.rejects(refresh.foreground(), /current failure/);
  await refresh.foreground();
  assert.equal(painted.length, 1);
  assert.equal(confirmations, 2);
});


test('a live update reopens the topic when the newest message changes before first paint', async t => {
  const life = new AbortController();
  t.after(() => life.abort());
  let reads = 0;
  const { refresh, painted } = setup(async () => opening(++reads + 3), {
    openingRetries: openingRetries(new EventTarget(), life.signal),
    prepare() {
      if (reads === 1) throw Error('The newest message changed.');
    },
  });

  await assert.rejects(refresh(), /The newest message changed/);
  assert.equal(reads, 1);
  assert.deepEqual(painted, []);
  await refresh();
  assert.equal(reads, 2);
  assert.deepEqual(painted.map(({ opening: answer }) => answer.commit), [5]);
});

test('a queued live refresh preserves the terminal opening error and an explicit Retry starts fresh', async () => {
  const denied = Object.assign(new Error('denied'), { code: 'FORBIDDEN' });
  const response = Promise.withResolvers();
  let calls = 0;
  const { refresh, painted } = setup(async (_api, _bootstrap, _topic, options) => {
    assert.equal(options.singleRead, true);
    return ++calls === 1 ? response.promise : opening();
  }, { openingRetries: () => ({ read: run => run(), retry: () => false }) });
  const initial = refresh();
  assert.equal(refresh(), initial);
  const refused = assert.rejects(initial, error => error === denied);
  response.reject(denied);
  await refused;
  assert.equal(calls, 1);
  assert.deepEqual(painted, []);
  await assert.rejects(refresh(), error => error === denied);
  assert.equal(calls, 1);
  await refresh.foreground();
  assert.equal(calls, 2);
  assert.equal(painted.length, 1);
});


test('an opening still retries once after successful reader renewal', async () => {
  const refusal = Object.assign(new Error('renewal required'), { renewal: Promise.resolve(true) });
  let calls = 0;
  const { refresh, painted } = setup(async () => {
    if (++calls === 1) throw refusal;
    return opening();
  }, { openingRetries: () => ({ read: run => run(), retry: () => false }) });
  await refresh();
  assert.equal(calls, 2);
  assert.equal(painted.length, 1);
});

test('one warning deadline covers changes, reopening and named confirmations of held cards', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const api = new Api('fixture'), calls = [], warnings = [];
  const signal = new AbortController().signal;
  const history = heldWindow(api, signal);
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
    signal, api, prepare: history.prepare, selection: { id: 'id-2' }, warn: value => warnings.push(value),
  });
  await refresh();
  showWindow(history, painted[0]);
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

test('only the foreground confirmation and its held rows share the send timing', async () => {
  const reads = [], failures = [], timing = { finish: (...args) => failures.push(args) };
  let calls = 0;
  const { refresh, painted } = setup((_, __, ___, options) => {
    reads.push(options.timing);
    if (++calls === 3) throw Object.assign(Error('Refused'), { status: 403 });
    return opening(3 + calls);
  }, { prepare(_, initial, options) { reads.push(options.timing); } });
  await refresh();
  await refresh.foreground(timing);
  assert.deepEqual(failures, []);
  await assert.rejects(refresh.foreground(timing), /Refused/);
  assert.deepEqual(failures, [['failed', 'refused']]);
  await refresh.foreground();
  assert.deepEqual(reads, [undefined, undefined, timing, timing, timing, undefined, undefined]);
  assert.equal(painted.length, 3);
});
