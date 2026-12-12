import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AgentDayReplies } from '../web/agent-day-replies.mjs';
import { CrossTopicDossiers } from '../web/cross-topic-dossiers.mjs';

test('live refresh keeps Earlier replies behind the admitted boundary', async () => {
  const pane = Object.create(AgentDayReplies.prototype);
  const opening = { root_id: 'root' };
  const message = seq => ({ id: String(seq), seq });
  let newest = 9;
  let earlierStarted, releaseEarlier, holdEarlier = false;
  let active = 0, maxActive = 0;
  const earlier = new Promise(resolve => { earlierStarted = resolve; });
  const unblock = new Promise(resolve => { releaseEarlier = resolve; });
  Object.assign(pane, {
    opening,
    host: { isConnected: true },
    rows: new Map(),
    more: {},
    notice: {},
    day: {
      row: {},
      current: () => true,
      holdOpeningPlace: paint => paint(),
      inside: { read: async (_opening, cursor) => {
        maxActive = Math.max(maxActive, ++active);
        try {
          if (holdEarlier) {
            holdEarlier = false;
            earlierStarted();
            await unblock;
          }
          const top = Math.min(newest, cursor == null ? newest : cursor - 1);
          const seqs = [top, top - 1, top - 2].filter(seq => seq > 0);
          return { items: seqs.map(message), next_cursor: top > 3 ? seqs.at(-1) : null };
        } finally {
          active--;
        }
      } },
    },
    paint(items) {
      this.rows = new Map(items.sort((a, b) => a.seq - b.seq).map(item => [item.seq, { item }]));
    },
  });

  await pane.load();
  assert.deepEqual([...pane.rows.keys()], [7, 8, 9]);
  newest = 10;
  await pane.load();
  assert.deepEqual([...pane.rows.keys()], [7, 8, 9, 10]);
  assert.equal(pane.cursor, 7);
  holdEarlier = true;
  const requested = pane.load(true);
  await earlier;
  newest = 11;
  let refreshed = false;
  const refresh = pane.load().then(() => { refreshed = true; });
  const duplicate = pane.load();
  await Promise.resolve();
  assert.equal(refreshed, false);
  releaseEarlier();
  await Promise.all([requested, refresh, duplicate]);
  assert.equal(maxActive, 1);
  assert.deepEqual([...pane.rows.keys()], [4, 5, 6, 7, 8, 9, 10, 11]);
  assert.equal(pane.cursor, 4);
});

test('a cross-topic window retries its unfinished messages without rereading the accepted changes page', async () => {
  const follow = new CrossTopicDossiers({ current: () => true });
  let changes = 0, messages = 0, painted = 0;
  const state = { owner: () => true, windows: new Map(), items: new Map(), events: [],
    cursor: { after_seq: 1 }, handled: 1, version: 1, topic: 'remote', sequence: 10 };
  follow.changes = async (_state, cursor) => {
    changes++;
    assert.deepEqual(cursor, { after_seq: 1 });
    return { has_more: false, checkpoint: { after_seq: 2 }, covered_versions: { topic: 2 } };
  };
  follow.messages = async (_state, args) => {
    messages++;
    assert.deepEqual(args, { direction: 'after', cursor: 10, limit: 24 });
    if (messages === 1) throw Object.assign(Error('Busy'), { code: 'SERVER_BUSY' });
    return { items: [], next_cursor: null, newest_seq: 11, relevant_versions: { topic: 2 } };
  };
  follow.paint = source => { assert.equal(source, state); painted++; };
  await assert.rejects(follow.refresh(state, 2, []), /Busy/);
  assert.equal(state.handled, 2);
  await follow.refresh(state, 2, []);
  assert.deepEqual([changes, messages, painted, state.sequence], [1, 2, 1, 11]);
});

test('an actor change that reaches a cross-topic window before its page changes the first paint', async () => {
  const follow = new CrossTopicDossiers({ current: () => true, live: () => null });
  const state = follow.scope('remote');
  const root = { id: 'root', stack_position: { root_id: 'root' }, body: 'Old name' };
  const earlier = { id: 'earlier', stack_position: { root_id: 'root' }, body: 'Earlier' };
  const index = { remote: { rootId: 'root', reads: new Set(), current: () => true } };
  state.windows.set(root.id, index);
  const requests = [];
  follow.view = async (_state, name, args) => {
    assert.equal(name, 'message_acts');
    requests.push(args.versions[0]);
    return { topic_id: state.topic, items: [{ kind: 'name', message_id: root.id }] };
  };
  let respond, startedExact, releaseExact;
  const exactStarted = new Promise(resolve => { startedExact = resolve; });
  const exactRelease = new Promise(resolve => { releaseExact = resolve; });
  follow.messages = async (_state, args) => {
    if (args.message_ids) {
      if (args.message_ids.includes(earlier.id)) {
        startedExact();
        await exactRelease;
      }
      return { commit_seq: 3, items: args.message_ids.filter(id => id === root.id).map(() => ({ ...root, body: 'New name' })) };
    }
    return new Promise(resolve => { respond = resolve; });
  };
  const opening = follow.readWindow(state, index);
  follow.changed([{ resource_kind: 'acts', resource_id: state.topic, version: 2 }]);
  // The scope already consumed the change while the held page's IDs were unknown.
  await follow.applyEvents(state, state.events.splice(0));
  respond({ commit_seq: 1, items: [root] });
  assert.deepEqual((await opening).items.map(item => item.body), ['New name']);
  assert.deepEqual(requests, [2, 2]);

  const paints = [];
  follow.hold = (_index, paint) => paint();
  follow.nameOf = () => 'Author';
  Object.assign(index, { panel: { setAttribute() {}, toggleAttribute() {} }, byline: {}, preview: {} });
  Object.assign(index.remote, {
    loaded: true, origin: {}, shown: new Set(), cover: { firstElementChild: null },
    replies: { paint: items => paints.push(items.map(item => item.id)) },
  });
  const older = follow.readWindow(state, index, 10);
  follow.changed([{ resource_kind: 'dossier_move', resource_id: state.topic, version: 3 }]);
  await follow.applyEvents(state, state.events.splice(0));
  respond({ commit_seq: 2, items: [earlier] });
  await exactStarted;
  follow.paint(state);
  assert.deepEqual(paints, []);
  releaseExact();
  assert.deepEqual((await older).items, []);
  assert.deepEqual(paints, [['root']]);
  assert.equal(state.items.has(earlier.id), false);
  assert.equal(index.remote.reads.size, 0);
});

test('a denied dossier read closes only that dossier in a still readable topic', async () => {
  const closed = [];
  const follow = new CrossTopicDossiers({ current: () => true, live: () => null, close: key => closed.push(key) });
  const state = follow.scope('remote');
  for (const key of ['first', 'second']) {
    state.windows.set(key, { key, remote: { rootId: key, reads: new Set(), current: () => !closed.includes(key) } });
  }
  follow.messages = async () => { throw Object.assign(Error('Forbidden'), { code: 'FORBIDDEN' }); };
  const index = state.windows.get('second');
  await assert.rejects(follow.readWindow(state, index), /Forbidden/);
  assert.deepEqual(closed, ['second']);
  assert.equal(index.remote.reads.size, 0);
});
