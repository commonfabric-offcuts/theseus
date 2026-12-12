import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AgentDayReplies } from '../web/agent-day-replies.mjs';
import { CrossTopicDossiers } from '../web/cross-topic-dossiers.mjs';

test('live refresh keeps Earlier replies behind the admitted boundary', async () => {
  const pane = Object.create(AgentDayReplies.prototype);
  const opening = { root_id: 'root' };
  const message = seq => ({ id: String(seq), seq });
  let newest = 9;
  let earlierStarted, releaseEarlier;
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
        if (pane.readingEarlier) {
          earlierStarted();
          await unblock;
        }
        const top = Math.min(newest, cursor == null ? newest : cursor - 1);
        const seqs = [top, top - 1, top - 2].filter(seq => seq > 0);
        return { items: seqs.map(message), next_cursor: top > 3 ? seqs.at(-1) : null };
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
  const requested = pane.load(true);
  await earlier;
  newest = 11;
  await pane.load();
  releaseEarlier();
  await requested;
  await new Promise(resolve => setImmediate(resolve));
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
