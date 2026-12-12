import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AgentDayReplies } from '../web/agent-day-replies.mjs';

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
