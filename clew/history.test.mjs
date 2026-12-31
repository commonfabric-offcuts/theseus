import test from 'node:test';
import assert from 'node:assert/strict';
import { admitHistory } from './src/history.mjs';

const message = seq => ({ id: 'm' + seq, seq, stack_position: { root_id: 'm1' } });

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
