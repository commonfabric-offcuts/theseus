import test from 'node:test';
import assert from 'node:assert/strict';
import { foldLabel, historyGroup, knownTotal, watchTotal } from './src/fold-state.mjs';

const items = Array.from({ length: 12 }, (_, n) => ({
  id: 'a' + n, author_id: 'writer', seq: n + 1, stack_position: { root_id: 'a0' },
}));

test('the history row needs at least four hidden messages and keeps three before New', () => {
  assert.equal(historyGroup(items.slice(0, 6), 'reader', 6).count, 0);
  assert.equal(historyGroup(items.slice(0, 7), 'reader', 7).count, 4);
  const rows = structuredClone(items);
  rows[1].question = { waiting_on: ['reader'] };
  rows[3].acts = { starred: true };
  rows[10].unread = true;
  const group = historyGroup(rows, 'reader', 12, new Set(['a4']));
  assert.deepEqual([...group.hidden], ['a0', 'a2', 'a5', 'a6']);
  assert.equal(group.count, 4);
  assert.equal(historyGroup(rows, 'reader', 20, new Set(['a4'])).count, null);
  assert.equal(historyGroup(rows, 'reader', 20, new Set(['a4']), { gaps: new Set(['a0']) }).count, 12);
  assert.equal(foldLabel(12, false), '12 earlier messages');
  assert.equal(foldLabel(12, true), 'Fold 12 earlier messages');
  assert.equal(foldLabel(5412, false), '5,412 earlier messages');
  assert.equal(foldLabel(null, false), 'Earlier messages');
});

test('the position count includes the opener while the feed counts replies', () => {
  const thread = { id: 'a0', messages: structuredClone(items) };
  assert.equal(knownTotal(thread, { message_cursor: null }), 12);
  assert.equal(knownTotal(thread, { message_cursor: 3 }), null);
  assert.equal(knownTotal(thread, { reply_total: 29 }), 30);
  thread.messages[0].stack_position.member_count = 31;
  assert.equal(knownTotal(thread, { message_cursor: 3 }), 31);
});

test('a single count after first paint includes a newer live reply exactly once', async () => {
  for (const stale of [true, false]) {
    const count = Promise.withResolvers();
    let calls = 0, shown;
    const api = { view(name, args, options) {
      assert.equal(name, 'topic_messages');
      assert.equal(args.limit, 1);
      assert.equal(args.dossier_id, 'a0');
      assert.equal(args.exchange_layout, true);
      assert.equal(options.readClass, 'background');
      calls++;
      return count.promise;
    } };
    const watch = watchTotal({ api, bootstrap: { instance_id: 'b' }, root: 'a0',
      signal: new AbortController().signal, topicId: 't', update: n => { shown = n; } });
    const row = { message_cursor: 5 };
    const observe = n => watch.observe({ id: 'a0', newest: n, messages: items.slice(0, n) }, row, n);
    assert.equal(observe(9), null);
    assert.equal(calls, 0);
    const pending = watch.nearby();
    await watch.nearby();
    assert.equal(observe(10), null);
    count.resolve({ instance_id: 'b', commit_seq: stale ? 9 : 10, reply_total: stale ? 22 : 23 });
    await pending;
    assert.equal(shown, 24);
    assert.equal(observe(11), 25);
    assert.equal(observe(11), 25);
    await watch.nearby();
    assert.equal(calls, 1);
  }
});

test('a sparse opening never adds omissions after New to earlier history', () => {
  const preview = [items[0], ...items.slice(1, 9).map(m => ({ ...m, unread: true }))];
  const both = { newAt: 'a1', gaps: new Set(['a0', 'a6']) };
  assert.equal(historyGroup(preview, 'reader', 100, new Set(), both).count, null);
  assert.equal(historyGroup(preview, 'reader', 100, new Set(), { ...both, gaps: new Set(['a6']) }).count, 0);
  assert.equal(historyGroup(preview, 'reader', 100, new Set(), { ...both, gaps: new Set(['a0']) }).count, 91);
  // The visit's divider can remain in place as some of the newest cards become read.
  const partial = items.map((row, i) => ({ ...row, unread: i >= 11 }));
  assert.equal(historyGroup(partial, 'reader', 12, new Set(), { newAt: 'a8', gaps: new Set() }).count, 5);
});

test('an idle scroll keeps live arrivals visible even if Core has no unread marks', () => {
  const visit = { newAt: 'a2', gaps: new Set(), hasArrivals: true };
  assert.equal(historyGroup(items, 'reader', items.length, new Set(), visit).count, 0);
  const later = historyGroup(items, 'reader', items.length, new Set(), { ...visit, newAt: 'a8' });
  assert.deepEqual([...later.hidden], ['a0', 'a1', 'a2', 'a3', 'a4']);
});

test('a cleared divider stops pinning only fully read, complete history', () => {
  const visit = { newAt: 'a2', gaps: new Set() };
  assert.equal(historyGroup(items, 'reader', items.length, new Set(), visit).count, items.length - 3);
  assert.equal(historyGroup(items, 'reader', items.length, new Set(items.map(row => row.id)), visit).count, 0);
  assert.equal(historyGroup(items, 'reader', items.length + 1, new Set(), { ...visit, gaps: new Set(['a3']) }).hidden.size, 0);
});
