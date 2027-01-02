import test from 'node:test';
import assert from 'node:assert/strict';
import { dividerCount, historyGaps, unreadBreaks } from './src/history-gaps.mjs';
import { admitHistory } from './src/history.mjs';

const message = seq => ({ id: 'm' + seq, seq, stack_position: { root_id: 'm1' } });

test('New uses the thread total or a lower bound until its own gaps close', () => {
  const thread = { messages: [1, 4, 10, 15].map(message), newAt: 'm4', count: 3 };
  const count = (after, row) => dividerCount(thread, row, new Set(after));
  assert.equal(count(['m1']), 3);
  assert.equal(count(['m4']), '3+');
  assert.equal(count(['m1', 'm10'], { reply_total: 12 }), '3+');
  assert.equal(count(['m15'], { unread: 9 }), 9);
  assert.equal(count(['m4'], { unread: 2 }), '3+');
  assert.equal(count(['m4'], { unread: 14, reply_total: 12 }), '3+');
  assert.equal(count(['m4'], { reply_total: 3 }), 3);
});

test('an older page can include an attention preview without replacing its words or advancing the topic cursor', () => {
  const held = { ...message(5), preview: true, body: 'The first' };
  const views = {
    messages: new Map([[held.id, held]]),
    messagesPage(page, options) {
      assert.deepEqual(options, { sparse: true, anchored: true, cursor: 9, draw: false });
      assert.deepEqual(page.items.map(item => item.id), ['m3', 'm7']);
      return true;
    },
  };
  assert.equal(admitHistory(views, {
    items: [message(3), { ...message(5), body: 'The first and the second' }, message(7)], next_cursor: 3,
  }, 'm1', 9), 3);
});

test('a page must move back within this thread before changing the window', () => {
  const views = { messages: new Map(), messagesPage() { assert.fail('changed the window'); } };
  for (const [items, next_cursor] of [
    [[message(1)], 1], [[message(3)], 4], [[message(9)], null], [[], 2],
    [[{ ...message(3), stack_position: { root_id: 'm2' } }], 3],
  ]) {
    assert.throws(() => admitHistory(views, { items, next_cursor }, 'm1', 9), /Unexpected thread history/);
  }
  views.messagesPage = () => false;
  assert.throws(() => admitHistory(views, { items: [message(3)], next_cursor: null }, 'm1', 9), /out of date/);
});

test('dossier gaps follow known neighbors across interleaved topics and a sparse attention preview', () => {
  const gaps = historyGaps();
  const rows = (...ids) => ids.map(message);
  const thread = { id: 'm1', messages: rows(1, 8, 50, 90), newest: 90 };
  gaps.opening(thread, { message_cursor: 50 }, 1);
  const initial = [
    { left: 'm1', right: 'm8', cursor: 8, leftSeq: 1, rightSeq: 8 },
    { left: 'm8', right: 'm50', cursor: 50, leftSeq: 8, rightSeq: 50 },
  ];
  assert.deepEqual(gaps.breaks(thread.messages), initial);
  gaps.loaded(50, rows(8, 22, 31), true);
  gaps.loaded(8, rows(4), false);
  assert.deepEqual(gaps.breaks(rows(1, 4, 8, 22, 31, 50, 90)), []);
  assert.deepEqual(gaps.breaks(rows(1, 4, 8, 50, 90)), [initial[1]]);
  // If an older page also falls away, restore its edge before advancing.
  assert.deepEqual(gaps.breaks(rows(1, 4, 50, 90)), [{ left: 'm4', right: 'm50', cursor: 50, leftSeq: 4, rightSeq: 50 }]);
  gaps.opening(thread, { message_cursor: 50 }, 2);
  assert.deepEqual(gaps.breaks(thread.messages), initial);
});

test('a completely clipped preview has one trailing gap and no phantom end marker', () => {
  const gaps = historyGaps(), root = message(1);
  gaps.opening({ id: root.id, messages: [root], newest: 1 }, { message_cursor: 94 }, 3);
  assert.deepEqual(gaps.breaks([root]), [{ left: root.id, right: undefined, cursor: 94, leftSeq: 1, rightSeq: 94 }]);
  gaps.loaded(94, [message(93)], false);
  assert.deepEqual(gaps.breaks([root, message(93)]), []);
});

test('a backwards page covers a run of unread previews without joining unrelated gaps', () => {
  const messages = [1, 4, 9, 11, 80, 90, 101, 120].map(message);
  const held = new Map(messages.map(m => [m.id, { ...m, author_id: 'writer', unread: m.seq > 1 }]));
  const link = (a, b) => ({ left: 'm' + a, right: 'm' + b, cursor: b });
  const rows = [link(1, 4), link(4, 9), link(9, 11), link(11, 80), link(101, 120)];
  const active = status => unreadBreaks(rows, held, 'reader', status);
  assert.deepEqual(active('pending'), [rows[0]]);
  assert.deepEqual(active('failed'), rows);
  assert.deepEqual(active('loaded'), [rows[0], rows[3], rows[4]]);
  held.get('m9').unread = false;
  const afterReceipt = () => unreadBreaks(rows, held, 'reader', 'loaded', id => id === 'm9');
  assert.deepEqual(afterReceipt(), [rows[0], rows[3], rows[4]]);
  held.get('m9').removal = {};
  assert.deepEqual(afterReceipt(), rows);
  delete held.get('m9').removal;
  held.get('m9').author_id = 'reader';
  assert.deepEqual(afterReceipt(), rows);
  held.get('m9').unread = true;
  assert.deepEqual(active('pending'), rows.slice(0, 3));
  assert.deepEqual(active('loaded'), rows);
});

test('the live total cannot change the opening divider during a fill', () => {
  const thread = { messages: [1, 5, 10].map(message), newAt: 'm5', count: 2, boundary: {} };
  const gap = new Set(['m5']);
  assert.equal(dividerCount(thread, { unread: 6 }, gap), 6);
  assert.equal(dividerCount(thread, { unread: 7 }, gap), 6);
  assert.equal(dividerCount(thread, { unread: 0 }, gap), 6);
  thread.boundary = {};
  assert.equal(dividerCount(thread, {}, gap), '2+');
  assert.equal(dividerCount(thread, { unread: 9 }, gap), '2+');
  thread.count = 6;
  assert.equal(dividerCount(thread, { unread: 9 }, new Set()), 6);
});
