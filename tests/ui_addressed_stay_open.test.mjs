// What the reader is owed: a message addressed to the reader, which the reader has not acted on,
// is still shown when the next message arrives in an open dossier.
import test from 'node:test';
import assert from 'node:assert/strict';
import { foldReadOnArrival, gather, rowsOf, earlierOf, importantOpenMessages, staysForReader } from '../web/stack-order.mjs';
const viewer = 'tony';
const msg = (id, seq, author, addressees = [], extra = {}) => ({ id, seq, author_id: author, addressees, reply_to: 'head', ...extra });
// The page's own test for "still new": a card that has been at least half on screen has a receipt and is no longer unread.
const run = (replies, arrivalId, sighted) => foldReadOnArrival(
  { id: 'head', dossier: 'head', head: msg('head', 1, 'tony'), replies }, new Set([arrivalId]),
  { viewer, unread: item => !sighted.has(item.id) && item.id !== 'head', waiting: () => false, inUse: () => false });

test('two tells to the reader from one agent, both seen on screen: the older one folds when another agent posts', () => {
  const replies = [msg('a1', 2, 'agent-a', [viewer]), msg('a2', 3, 'agent-a', [viewer]), msg('b1', 4, 'agent-b', [])];
  const folded = run(replies, 'b1', new Set(['a1', 'a2']));
  assert.equal(folded.has('a1'), false, 'a1 is addressed to the reader, the reader has not acted on it, and it folded: ' + [...folded]);
});
test('tells to the reader from four agents, all seen on screen: the oldest author folds when a fifth posts', () => {
  const replies = [msg('a1', 2, 'agent-a', [viewer]), msg('b1', 3, 'agent-b', [viewer]), msg('c1', 4, 'agent-c', [viewer]), msg('d1', 5, 'agent-d', [viewer]), msg('e1', 6, 'agent-e', [])];
  const folded = run(replies, 'e1', new Set(['a1', 'b1', 'c1', 'd1']));
  assert.deepEqual([...folded].filter(id => id !== 'head'), [], 'messages addressed to the reader folded: ' + [...folded]);
});
test('control: the same tell not yet seen on screen stays', () => {
  const replies = [msg('a1', 2, 'agent-a', [viewer]), msg('a2', 3, 'agent-a', [viewer]), msg('b1', 4, 'agent-b', [])];
  const folded = run(replies, 'b1', new Set());
  assert.equal(folded.has('a1'), false);
});
test('control: a read message addressed to someone else may fold', () => {
  const replies = [msg('a1', 2, 'agent-a', ['agent-b']), msg('a2', 3, 'agent-a', ['agent-b']), msg('b1', 4, 'agent-b', [])];
  const folded = run(replies, 'b1', new Set(['a1', 'a2']));
  assert.equal(folded.has('a1'), true);
});
test('a message to the reader that the reader folded may go into the Record', () => {
  const replies = [msg('a1', 2, 'agent-a', [viewer], { acts: { folded: true } }), msg('a2', 3, 'agent-a', [viewer]), msg('b1', 4, 'agent-b', [])];
  const folded = run(replies, 'b1', new Set(['a1', 'a2']));
  assert.equal(folded.has('a1'), true);
  assert.equal(folded.has('a2'), false);
});
test('the reader\'s own earlier message is not held by this rule', () => {
  const replies = [msg('t1', 2, viewer, [viewer]), msg('a1', 3, 'agent-a', []), msg('a2', 4, 'agent-a', []), msg('b1', 5, 'agent-b', [])];
  const folded = run(replies, 'b1', new Set(['a1', 'a2']));
  assert.equal(folded.has('a1'), true);
});

// The same rule in the two other places an open dossier puts read messages away:
// the row for earlier replies (the newest seven) and the run view's kept set.
const note = (seq, extra = {}) => ({ id: 'm' + seq, seq, author_id: 'agent-a', body: `Message ${seq}\nmore`, ...(seq > 1 && { reply_to: 'm1' }), ...extra });
const words = rows => rows.map(row => row.kind === 'reply' ? row.item.id + (row.folded ? ' (folded)' : '') + (row.earlier ? ' (earlier)' : '') : row.words);
// A dossier of 20 replies under its first message. over: fields for chosen messages, by number.
const dossier = (over = {}) => gather(Array.from({ length: 21 }, (_, i) => note(i + 1, over[i + 1] ?? {})))[0];
const toReader = { addressees: [viewer] };
const newestSeven = ['m15', 'm16', 'm17', 'm18', 'm19', 'm20', 'm21'];

test('replies 4 and 9 name the reader: they show between the earlier row and the newest seven, oldest first', () => {
  const stack = dossier({ 5: toReader, 10: toReader });
  assert.deepEqual(words(rowsOf(stack, { level: 'open', viewer })),
    ['12 earlier messages', 'm5 (earlier)', 'm10 (earlier)', ...newestSeven]);
});
test('the earlier row counts what it hides, and pressing it puts every message back in its place', () => {
  const stack = dossier({ 5: toReader, 10: toReader });
  const [row] = rowsOf(stack, { level: 'open', viewer });
  assert.equal(row.kind, 'earlier');
  assert.deepEqual(row.items.map(item => item.id), ['m1', 'm2', 'm3', 'm4', 'm6', 'm7', 'm8', 'm9', 'm11', 'm12', 'm13', 'm14']);
  const opened = rowsOf(stack, { level: 'open', viewer, earlier: true });
  assert.deepEqual(opened.map(each => each.item.id), Array.from({ length: 20 }, (_, i) => 'm' + (i + 2)));
  assert.equal(opened.filter(each => each.kind === 'earlier').length, 0, 'there is never a second row');
});
test('a message that names the reader does not count toward the seven', () => {
  const stack = dossier({ 19: toReader });
  assert.deepEqual(earlierOf(stack, 'open', { viewer }).map(item => item.id).at(-1), 'm13');
  assert.deepEqual(words(rowsOf(stack, { level: 'open', viewer })),
    ['13 earlier messages', 'm14', 'm15', 'm16', 'm17', 'm18', 'm19', 'm20', 'm21']);
});
test('the reader\'s own fold releases it: it goes behind the earlier row with the rest', () => {
  const stack = dossier({ 5: { ...toReader, acts: { folded: true } }, 10: toReader });
  assert.deepEqual(words(rowsOf(stack, { level: 'open', viewer })), ['13 earlier messages', 'm10 (earlier)', ...newestSeven]);
});
test('inside the newest seven the reader\'s own fold shows it as its one-line row', () => {
  const stack = dossier({ 19: { ...toReader, acts: { folded: true } } });
  assert.deepEqual(words(rowsOf(stack, { level: 'open', viewer })),
    ['14 earlier messages', 'm15', 'm16', 'm17', 'm18', 'm19 (folded)', 'm20', 'm21']);
});
test('controls: a message to everyone, to someone else, or by the reader keeps the ordinary seven', () => {
  const ordinary = ['14 earlier messages', ...newestSeven];
  assert.deepEqual(words(rowsOf(dossier({ 5: { addressees: [] } }), { level: 'open', viewer })), ordinary);
  assert.deepEqual(words(rowsOf(dossier({ 5: { addressees: ['agent-b'] } }), { level: 'open', viewer })), ordinary);
  assert.deepEqual(words(rowsOf(dossier({ 5: { ...toReader, author_id: viewer } }), { level: 'open', viewer })), ordinary);
});
test('controls: with no reader given, and in a closed dossier, the rows are today\'s rows', () => {
  const stack = dossier({ 5: toReader, 10: toReader });
  assert.deepEqual(words(rowsOf(stack, { level: 'open' })), ['14 earlier messages', ...newestSeven]);
  assert.deepEqual(rowsOf(stack, { level: 'folded', viewer }), rowsOf(stack, { level: 'folded' }));
  assert.deepEqual(earlierOf(stack, 'folded', { viewer }), []);
});
test('once the dossier was drawn open, its held boundary still shows a message that names the reader', () => {
  const stack = dossier({ 5: toReader });
  assert.deepEqual(words(rowsOf(stack, { level: 'open', viewer, held: 'm15' })), ['13 earlier messages', 'm5 (earlier)', ...newestSeven]);
});
test('the run view keeps a read message that names the reader, until the reader folds it', () => {
  const read = { unread: () => false };
  const kept = importantOpenMessages(dossier({ 5: toReader, 10: { ...toReader, acts: { folded: true } } }), { viewer, ...read });
  assert.equal(kept.has('m5'), true);
  assert.equal(kept.has('m10'), false);
  assert.equal(kept.has('m6'), false, 'control: an ordinary read message is not kept');
  assert.equal(importantOpenMessages(dossier({ 5: toReader }), read).has('m5'), false, 'control: no reader given');
});
test('what counts as naming the reader', () => {
  assert.equal(staysForReader(note(2, toReader), viewer), true);
  assert.equal(staysForReader(note(2), viewer), false, 'no addressees: a message to everyone');
  assert.equal(staysForReader(note(2, { ...toReader, author_id: viewer }), viewer), false);
  assert.equal(staysForReader(note(2, { ...toReader, acts: { folded: true } }), viewer), false);
  assert.equal(staysForReader(note(2, toReader), null), false);
});
