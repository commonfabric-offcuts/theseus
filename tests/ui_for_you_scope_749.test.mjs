import assert from 'node:assert/strict';
import test from 'node:test';
import { ForYouWindow } from '../web/for-you-window.mjs';

test('a retained reply uses the returned dossier topic for the scoped tally', () => {
  const draft = { item: { root_id: 'waiting-root', topic_id: 'original' }, superseded: true };
  const scope = {
    topic: { id: 'original' },
    readRows: new Map([['waiting-root', 'destination']]),
    loaded: true,
    cursor: null,
    count: 1,
  };

  assert.deepEqual(ForYouWindow.prototype.scopeCounts.call(scope, [draft]), { here: '0', elsewhere: '1' });
  scope.readRows.clear();
  scope.count = 0;
  assert.deepEqual(ForYouWindow.prototype.scopeCounts.call(scope, [draft]), { here: '0', elsewhere: '0' });
  assert.equal(draft.item.topic_id, 'original', 'the editor keeps its original binding');
});

test('a moved draft stays in its last returned topic when the wait is answered elsewhere', async () => {
  const item = { root_id: 'waiting-root', topic_id: 'original' };
  const row = { item, actions: {}, status: {}, element: { querySelector: () => ({}) } };
  let answer = { count: 1, items: [{ ...item, topic_id: 'destination' }], next_cursor: null };
  const panel = Object.assign(Object.create(ForYouWindow.prototype), {
    topic: { id: 'destination' },
    scope: { everywhere: false },
    rows: new Map([[item.root_id, row]]),
    readRows: new Map(),
    listeners: new AbortController(),
    dismissed: new Map(),
    serial: 0,
    pages: 1,
    actionEpoch: 0,
    thumbAnswers: new Map(),
    available: () => true,
    read: async () => answer,
    paint() {},
  });

  await panel.load();
  assert.equal(panel.showsRow(row), true);
  assert.deepEqual(panel.scopeCounts([row]), { here: '1', elsewhere: '0' });

  answer = { count: 0, items: [], next_cursor: null };
  await panel.load();
  assert.equal(panel.rows.get(item.root_id), row);
  assert.equal(panel.showsRow(row), true);
  assert.deepEqual(panel.scopeCounts([row]), { here: '0', elsewhere: '0' });
  assert.equal(row.item.topic_id, 'original');
});
