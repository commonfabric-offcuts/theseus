import assert from 'node:assert/strict';
import test from 'node:test';
import * as order from '../web/stack-order.mjs';

const { closedStarOrder, earlierOf, gather, rowsOf, shown, starredDossierMembers } = order;

function dossier(stars) {
  const items = Array.from({ length: 13 }, (_, n) => ({
    id: 'm' + n, seq: n + 1, author_id: 'amy', body: 'Crane ' + n,
    ...(n && { reply_to: 'm0' }), acts: { starred: stars.includes(n), folded: n === 3 },
  }));
  return gather(items)[0];
}

test('1761 counts only hidden earlier cards without moving the newest seven', () => {
  const stack = dossier([0, 3, 5]);
  const options = { level: 'open', unread: item => item.id === 'm3' };
  const [line, ...cards] = rowsOf(stack, options);
  assert.deepEqual(earlierOf(stack, 'open').map(item => item.id), ['m0', 'm1', 'm2', 'm3', 'm4', 'm5']);
  assert.equal(line.words, '3 earlier messages');
  assert.deepEqual(line.items.map(item => item.id), ['m1', 'm2', 'm4']);
  assert.equal(line.fresh, 0);
  assert.deepEqual(cards.map(row => row.item.id), ['m3', 'm5', 'm6', 'm7', 'm8', 'm9', 'm10', 'm11', 'm12']);
  assert.ok(cards.every(row => !row.folded));
  const all = rowsOf(stack, { ...options, earlier: true });
  assert.deepEqual(all.map(row => row.item.id), stack.replies.map(item => item.id));
  assert.equal(all[2].folded, false);
  const onlyStars = rowsOf(dossier([0, 1, 2, 3, 4, 5]), options);
  assert.ok(onlyStars.every(row => row.kind === 'reply'));
});

test('1761 a saved fold never hides a star, and resumes after removal', () => {
  const stack = dossier([3]), item = stack.replies[2];
  for (const options of [{ level: 'head' }, { level: 'folded' }, { level: 'open' },
    { level: 'open', openKeep: new Set() }, { record: false }, { record: true }]) {
    assert.ok(shown(stack, item, options));
    const hits = rowsOf(stack, options).filter(row => row.item === item);
    assert.equal(hits.length, 1);
    assert.equal(hits[0].folded, false);
    assert.ok(!rowsOf(stack, options).some(row => row.items?.includes(item)));
  }
  item.acts.starred = false;
  for (const level of ['head', 'folded', 'open']) assert.equal(shown(stack, item, { level }), false);
  assert.ok(rowsOf(stack, { level: 'open' })[0].items.includes(item));
  assert.equal(rowsOf(stack, { level: 'open', earlier: true })[2].folded, true);
});

test('1761 a stale position cannot resurrect a loaded unstar or duplicate an off-page reply', () => {
  const stack = dossier([5]);
  stack.head.stack_position = { root_id: 'm0', starred: ['m3', 'old', 'm5', 'old'] };
  const loaded = new Set([stack.head, ...stack.replies].map(item => item.id));
  const group = starredDossierMembers([stack], id => loaded.has(id)).get('m0');
  assert.deepEqual(group.ids, ['old', 'm5']);
  assert.equal(group.readOrder, true);
});

test('1761 closed cards show active replies once, then remaining stars oldest first', () => {
  const stack = dossier([2, 4, 9, 11]);
  const active = item => ['m7', 'm9'].includes(item.id);
  const old = stack.replies.splice(0, 5);
  stack.replies.push(...old.reverse());
  const original = stack.replies.slice();
  const closed = closedStarOrder(stack, active);
  const rows = rowsOf(closed, { level: 'folded', newReply: active });
  assert.deepEqual(rows.filter(row => row.kind === 'reply').map(row => row.item.id),
    ['m7', 'm9', 'm2', 'm4', 'm11', 'm12']);
  assert.deepEqual(stack.replies, original);
});
