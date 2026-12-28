// What the reader is owed: in an open dossier, a message whose tells or asks name the reader
// stays whole until the reader folds it. The rule functions alone; the page's use of them is
// in tests/ui_addressed_arrival.test.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { foldReadOnArrival, gather, importantOpenMessages, staysForReader } from '../web/stack-order.mjs';
const viewer = 'tony';
const msg = (id, seq, author, addressees = [], extra = {}) => ({ id, seq, author_id: author, addressees, reply_to: 'head', ...extra });
// The page's own test for "still new": a card that has been at least half on screen has a receipt and is no longer unread.
// open: the caller passes the rule for an open dossier and leaves it out for a closed one.
const run = (replies, arrivalId, sighted, { open = true } = {}) => foldReadOnArrival(
  { id: 'head', dossier: 'head', head: msg('head', 1, viewer), replies }, new Set([arrivalId]),
  { viewer, unread: item => !sighted.has(item.id) && item.id !== 'head', waiting: () => false, inUse: () => false,
    ...(open && { stays: item => staysForReader(item, viewer) }) });

test('two tells to the reader from one agent, both seen on screen: both stay when another agent posts', () => {
  const replies = [msg('a1', 2, 'agent-a', [viewer]), msg('a2', 3, 'agent-a', [viewer]), msg('b1', 4, 'agent-b', [])];
  const folded = run(replies, 'b1', new Set(['a1', 'a2']));
  assert.equal(folded.has('a1'), false, 'a1 names the reader, the reader has not folded it, and it went into the Record: ' + [...folded]);
  assert.equal(folded.has('a2'), false);
});
test('tells to the reader from four agents, all seen on screen: none goes into the Record when a fifth posts', () => {
  const replies = [msg('a1', 2, 'agent-a', [viewer]), msg('b1', 3, 'agent-b', [viewer]), msg('c1', 4, 'agent-c', [viewer]), msg('d1', 5, 'agent-d', [viewer]), msg('e1', 6, 'agent-e', [])];
  const folded = run(replies, 'e1', new Set(['a1', 'b1', 'c1', 'd1']));
  assert.deepEqual([...folded].filter(id => id !== 'head'), []);
});
test('control: without the rule, as in a closed dossier, the older read tell folds as it did', () => {
  const replies = [msg('a1', 2, 'agent-a', [viewer]), msg('a2', 3, 'agent-a', [viewer]), msg('b1', 4, 'agent-b', [])];
  const folded = run(replies, 'b1', new Set(['a1', 'a2']), { open: false });
  assert.equal(folded.has('a1'), true);
  assert.equal(folded.has('a2'), false, 'the newest read card of a recent author stays, as before');
});
test('control: a read message addressed to someone else, or to everyone, may fold', () => {
  for (const addressees of [['agent-b'], []]) {
    const replies = [msg('a1', 2, 'agent-a', addressees), msg('a2', 3, 'agent-a', addressees), msg('b1', 4, 'agent-b', [])];
    assert.equal(run(replies, 'b1', new Set(['a1', 'a2'])).has('a1'), true);
  }
});
test('a message to the reader that the reader folded may go into the Record', () => {
  const replies = [msg('a1', 2, 'agent-a', [viewer], { acts: { folded: true } }), msg('a2', 3, 'agent-a', [viewer]), msg('b1', 4, 'agent-b', [])];
  const folded = run(replies, 'b1', new Set(['a1', 'a2']));
  assert.equal(folded.has('a1'), true);
  assert.equal(folded.has('a2'), false);
});
test('the reader\'s own message is not held by this rule, even when it names the reader', () => {
  const replies = [msg('t1', 2, viewer, [viewer]), msg('t2', 3, viewer, []), msg('a1', 4, 'agent-a', []), msg('b1', 5, 'agent-b', [])];
  const seen = new Set(['t1', 't2', 'a1']);
  const withRule = run(replies, 'b1', seen), without = run(replies, 'b1', seen, { open: false });
  assert.equal(withRule.has('t1'), true);
  assert.deepEqual([...withRule].sort(), [...without].sort());
});
test('what counts as naming the reader', () => {
  const tell = (extra = {}) => msg('a1', 2, 'agent-a', [viewer], extra);
  assert.equal(staysForReader(tell(), viewer), true);
  assert.equal(staysForReader(msg('a1', 2, 'agent-a', []), viewer), false, 'no addressees: a message to everyone');
  assert.equal(staysForReader(msg('a1', 2, 'agent-a', ['agent-b']), viewer), false);
  assert.equal(staysForReader(msg('a1', 2, viewer, [viewer]), viewer), false, 'the reader\'s own message');
  assert.equal(staysForReader(tell({ acts: { folded: true } }), viewer), false, 'the reader folded it');
  assert.equal(staysForReader(tell({ acts: { starred: true } }), viewer), true, 'a star is not a fold');
  for (const gone of ['withdrawal', 'removal', 'withheld']) assert.equal(staysForReader(tell({ [gone]: true }), viewer), false, gone);
  assert.equal(staysForReader(tell(), null), false);
  assert.equal(staysForReader(msg('a1', 2, 'agent-a'), viewer), false, 'no addressees field');
});

// The run view of an open dossier keeps "the useful points" whole and folds the rest into runs.
const note = (seq, extra = {}) => ({ id: 'm' + seq, seq, author_id: 'agent-a', body: `Message ${seq}\nmore`, ...(seq > 1 && { reply_to: 'm1' }), ...extra });
const dossier = (over = {}) => gather(Array.from({ length: 21 }, (_, i) => note(i + 1, over[i + 1] ?? {})))[0];
test('the run view keeps a read message that names the reader, until the reader folds it', () => {
  const read = { unread: () => false }, toReader = { addressees: [viewer] };
  const kept = importantOpenMessages(dossier({ 5: toReader, 10: { ...toReader, acts: { folded: true } }, 12: { addressees: ['agent-b'] } }), { viewer, ...read });
  assert.equal(kept.has('m5'), true);
  assert.equal(kept.has('m10'), false, 'the reader folded it');
  assert.equal(kept.has('m12'), false, 'control: a message to someone else');
  assert.equal(kept.has('m6'), false, 'control: an ordinary read message');
  assert.equal(importantOpenMessages(dossier({ 5: toReader }), read).has('m5'), false, 'control: no reader given');
});
