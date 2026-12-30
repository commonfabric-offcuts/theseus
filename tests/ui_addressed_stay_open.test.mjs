// What the reader is owed: in a feed dossier drawn open, a message whose tells or asks name the
// reader stays whole until the reader folds it. The rule functions alone; the page's use of them is
// in tests/ui_addressed_arrival.test.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { foldReadOnArrival, gather, importantOpenMessages, rowsOf, staysForReader } from '../web/stack-order.mjs';
const viewer = 'reader';
const msg = (id, seq, author, addressees = [], extra = {}) => ({ id, seq, author_id: author, addressees, reply_to: 'head', ...extra });
// The page's own test for "still new": a card that has been at least half on screen has a receipt and is no longer unread.
const run = (replies, arrivalId, sighted) => foldReadOnArrival(
  { id: 'head', dossier: 'head', head: msg('head', 1, viewer), replies }, new Set([arrivalId]),
  { viewer, unread: item => !sighted.has(item.id) && item.id !== 'head', waiting: () => false, inUse: () => false });

test('what counts as naming the reader', () => {
  const tell = (extra = {}) => msg('a1', 2, 'agent-a', [viewer], extra);
  assert.equal(staysForReader(tell(), viewer), true);
  assert.equal(staysForReader(msg('a1', 2, 'agent-a', []), viewer), false, 'no addressees: a message to everyone');
  assert.equal(staysForReader(msg('a1', 2, 'agent-a', ['agent-b']), viewer), false);
  assert.equal(staysForReader(msg('a1', 2, viewer, [viewer]), viewer), true, 'own reply');
  assert.equal(staysForReader(msg('a1', 2, viewer, null), viewer), true, 'no recipient needed for own reply');
  assert.equal(staysForReader(msg('head', 1, viewer, [viewer], { reply_to: null }), viewer), false, 'own root');
  for (const extra of [{ acts: { folded: true } }, { withdrawal: {} }, { removal: {} }, { withheld: true }]) {
    assert.equal(staysForReader(msg('a1', 2, viewer, [], extra), viewer), false);
  }
  assert.equal(staysForReader(tell({ acts: { folded: true } }), viewer), false, 'the reader folded it');
  assert.equal(staysForReader(tell({ acts: { starred: true } }), viewer), true, 'a star is not a fold');
  for (const gone of ['withdrawal', 'removal', 'withheld']) assert.equal(staysForReader(tell({ [gone]: true }), viewer), false, gone);
  assert.equal(staysForReader(tell(), null), false);
  assert.equal(staysForReader(tell(), undefined), false);
  assert.equal(staysForReader(msg('a1', 2, 'agent-a'), viewer), false, 'no addressees field');
  assert.equal(staysForReader(msg('a1', 2, 'agent-a', null), viewer), false, 'addressees null');
});

// The arrival's archive is the release's. The page lifts a message that names the reader out of
// what the Record hides when it draws an open dossier; the archive itself never learns of the rule.
test('the arrival archive files a read tell to the reader like any other read card', () => {
  const replies = [msg('a1', 2, 'agent-a', [viewer]), msg('a2', 3, 'agent-a', [viewer]), msg('b1', 4, 'agent-b', [])];
  const folded = run(replies, 'b1', new Set(['a1', 'a2']));
  assert.equal(folded.has('a1'), true);
  assert.equal(folded.has('a2'), false, 'the newest read card of a recent author stays, as before');
});
test('the arrival archive keeps its three recent authors when every read card names the reader', () => {
  const replies = [msg('a1', 2, 'agent-a', [viewer]), msg('b1', 3, 'agent-b', [viewer]), msg('c1', 4, 'agent-c', [viewer]), msg('d1', 5, 'agent-d', [viewer]), msg('e1', 6, 'agent-e', [])];
  const folded = run(replies, 'e1', new Set(['a1', 'b1', 'c1', 'd1']));
  assert.deepEqual([...folded].sort(), ['a1', 'b1']);
});

// The run view of an open dossier keeps "the useful points" whole and folds the rest into runs. The set
// it keeps is stored for the visit and is the center view's too, so the rule is no part of it: the page
// adds what stays for the reader for one draw of a feed dossier (web/reply-stacks.mjs, openDossierRows).
const note = (seq, extra = {}) => ({ id: 'm' + seq, seq, author_id: 'agent-a', body: `Message ${seq}\nmore`, ...(seq > 1 && { reply_to: 'm1' }), ...extra });
const dossier = (over = {}) => gather(Array.from({ length: 21 }, (_, i) => note(i + 1, over[i + 1] ?? {})))[0];
const read = { viewer, unread: () => false }, toReader = { addressees: [viewer] };
const mixed = () => dossier({ 5: toReader, 10: { ...toReader, acts: { folded: true } }, 12: { addressees: ['agent-b'] } });
test('the dossier\'s stored kept set is the release\'s: no message is in it for naming the reader, and no caller can put the rule there', () => {
  const stack = mixed();
  assert.deepEqual([...importantOpenMessages(stack, read)], ['m1', 'm21']);
  assert.deepEqual([...importantOpenMessages(dossier(), read)], ['m1', 'm21'], 'control: the same dossier naming no one');
  assert.deepEqual([...importantOpenMessages(stack, { ...read, stays: () => true })], ['m1', 'm21']);
});
test('the run view keeps whole what the page adds for one draw, each in its own place between the runs', () => {
  const stack = mixed();
  const staying = stack.replies.filter(item => staysForReader(item, viewer)).map(item => item.id);
  assert.deepEqual(staying, ['m5'], 'm10 was folded by the reader, m12 is to someone else');
  const kept = importantOpenMessages(stack, read);
  const rows = keep => rowsOf(stack, { level: 'open', openKeep: keep }).map(row => (row.kind === 'fold' ? `(${row.items.length})` : row.item.id)).join(' ');
  assert.equal(rows(kept), '(19) m21', 'control: the release');
  assert.equal(rows(new Set([...kept, ...staying])), '(3) m5 (15) m21');
  assert.deepEqual([...kept], ['m1', 'm21'], 'the stored set is left as it was');
});
