import test from 'node:test';
import assert from 'node:assert/strict';
import { RecoveryCleanup } from '../web/cleanup.mjs';
import { RecoveryJournal, interruptedReply } from '../web/journal.mjs';
import { Uploads } from '../web/uploads.mjs';
import { canClear, clearEarlierReply, earlierId, copyId, discardCopy, pendingReplies, DiscardReview } from '../web/recovery-discard.mjs';

function fixture() {
  const context = { instanceId: 'fixture', actor: 'person', kind: 'reply', topicId: 'topic', sourceRef: { kind: 'topic', id: 'topic' } };
  const snapshot = { key: 'key', context, format: 1, submissions: [], attempts: [], draft: { body: 'Older words' } };
  const candidate = { id: 'other', editorKey: 'key', stamp: 'shown', snapshot, availability: 'available' };
  const editor = { key: 'key', context, draft: { body: 'Current words' }, imageCopies: new Map(), submissions: [] };
  const cleanup = new RecoveryCleanup({});
  const journal = new RecoveryJournal({}, 'here');
  return { editor, candidate, snapshot, writing: { journal, cleanup } };
}
function uncertain(snapshot, preparing = false) {
  const id = preparing ? 'prepare' : 'send', kind = preparing ? 'submission.prepare' : 'message.send';
  snapshot.submissions.push({ id: 'reply', status: preparing ? 'preparing' : 'prepared', prepareOperationId: 'prepare', sendOperationId: 'send' });
  snapshot.attempts.push({ dispatched: true, submissionId: 'reply', envelope: { operation_id: id, kind } });
  return { recorded: true, status: 'committed', instance_id: 'fixture', operation_id: id, kind, result: { submission_id: 'reply' } };
}
for (const preparing of [true, false]) test('1684 exact recorded confirmation protects a pending ' + (preparing ? 'prepare' : 'send'), async () => {
  const { editor, candidate, snapshot, writing } = fixture();
  const answer = uncertain(snapshot, preparing), id = answer.operation_id;
  assert.ok(interruptedReply(snapshot));
  const receipts = new Map();
  writing.journal.backend.retireAcknowledged = (_key, _row, confirm) => confirm(structuredClone(candidate));
  for (const invalid of [{ recorded: false }, { instance_id: 'elsewhere' }, { operation_id: 'different' },
    { kind: 'draft.save' }, { result: { submission_id: 'other' } }, { status: 'unknown' }]) {
    receipts.set(id, { ...answer, ...invalid });
    assert.deepEqual(pendingReplies(snapshot, receipts), [id]);
    assert.equal(await discardCopy(writing, editor, candidate, receipts, assert.fail), false);
  }
  for (const valid of [answer, { ...answer, status: 'rejected', error: { code: 'SEND_NOT_RECEIVED' } }]) {
    receipts.set(id, valid);
    assert.deepEqual(pendingReplies(snapshot, receipts), []);
    let removed = 0;
    assert.ok(await discardCopy(writing, editor, candidate, receipts, () => removed++));
    assert.equal(removed, 1);
  }
  assert.equal(snapshot.attempts[0].receipt, undefined);
  assert.equal(editor.draft.body, 'Current words');
});
test('1684 prepared but never dispatched remains protected, recorded missing send can be discarded without changing reload', () => {
  const { snapshot } = fixture();
  const send = uncertain(snapshot);
  snapshot.attempts = [];
  const item = snapshot.submissions[0];
  Object.assign(item, { preparationConfirmed: true, topicId: 'topic', sourceRef: snapshot.context.sourceRef,
    prepareReceipt: { ...send, kind: 'submission.prepare', operation_id: 'prepare', result: { submission_id: item.id, send_operation_id: 'send' } } });
  assert.deepEqual(pendingReplies(snapshot), ['send']);
  Object.assign(item, { status: 'refused', waitingForBox: true, receipt: { ...send, status: 'rejected', error: { code: 'SEND_NOT_RECEIVED' } } });
  assert.equal(interruptedReply(snapshot), true);
  assert.deepEqual(pendingReplies(snapshot), []);
});
test('1684 rechecks the displayed stamp and send state under the writer lock', async () => {
  const { editor, candidate, writing } = fixture();
  for (const newer of [true, false]) {
    const changed = structuredClone(candidate);
    if (newer) changed.stamp = 'later';
    else uncertain(changed.snapshot);
    writing.journal.backend.retireAcknowledged = (_key, _row, confirm) => confirm(changed);
    assert.equal(await discardCopy(writing, editor, candidate, new Map(), assert.fail), false);
  }
  candidate.availability = 'open-in-another-tab';
  writing.journal.backend.retireAcknowledged = assert.fail;
  assert.equal(await discardCopy(writing, editor, candidate, new Map(), assert.fail), false);
});
test('1684 a single transaction retires the captured bytes, including an unknown image publish', async () => {
  const { editor, candidate, snapshot, writing } = fixture();
  const entries = ['png', 'pdf'].map(id => ({ selection_id: id, origin: 'file', owner: { kind: 'cycle', id: 'a' }, version: 1,
    selected: true, binding: {}, bytes_ref: id, bytes_state: 'durable', attempts: [{ role: 'file', phase: 'publish-unknown' }] }));
  Object.assign(snapshot, { format: 2, clientCycleId: 'a', uploadState: { format: 2, client_cycle_id: 'a', revision: 3, submission_links: {}, entries } });
  editor.imageCopies.set(candidate.id, candidate);
  let calls = 0;
  writing.updateImageBarrier = e => { assert.equal(e.imageCopies.size, 0); };
  writing.journal.backend.retireImageCandidate = (key, row, prove) => {
    ++calls;
    assert.equal(key, editor.key);
    assert.equal(prove({ ...row, stamp: 'changed' }), null);
    const proof = prove(structuredClone(row));
    assert.equal(proof.retire, true);
    assert.deepEqual(proof.ids, ['png', 'pdf']);
    assert.deepEqual(proof.next.snapshot.uploadState.entries.map(e => e.bytes_ref), [null, null]);
    return { retired: true };
  };
  assert.ok(await discardCopy(writing, editor, candidate, new Map(), () => {}));
  assert.equal(calls, 1);
  assert.equal(editor.imageCopies.size, 0);
  assert.equal(entries[0].bytes_ref, 'png');
});
test('1684 clear only a settled earlier entry through the real uploads transition', async () => {
  const { editor, writing } = fixture();
  const entry = { selection_id: 'a', owner: { kind: 'submission', id: 'reply' } }, other = { selection_id: 'b' };
  const item = { id: 'reply', status: 'prepared' };
  editor.submissions.push(item);
  editor.uploadState = { revision: 5, entries: [entry, other] };
  const session = { editor, journal: writing.journal, snapshot: () => structuredClone(editor) };
  const uploads = new Uploads(session, { sessions: new Map([['key', session]]), changed() {} });
  assert.equal(await clearEarlierReply(uploads, earlierId(entry)), false);
  item.receipt = { recorded: false, status: 'rejected' };
  assert.equal(canClear(uploads, entry), false);
  item.receipt.recorded = true;
  assert.equal(canClear(uploads, entry), true);
  item.status = 'confirmed'; item.receipt.status = 'committed';
  entry.bytes_ref = 'bytes';
  assert.equal(await clearEarlierReply(uploads, earlierId(entry)), false);
  entry.bytes_ref = null;
  uploads.running.set('a', true);
  assert.equal(await clearEarlierReply(uploads, earlierId(entry)), false);
  uploads.running.clear();
  const before = structuredClone(item);
  let persisted;
  writing.journal.backend.put = row => { persisted = row.snapshot; };
  const key = earlierId(entry);
  editor.uploadState.entries[0] = { ...entry, version: 3 };
  assert.equal(await clearEarlierReply(uploads, key), false);
  editor.uploadState.entries[0] = { ...entry, owner: { kind: 'submission', id: 'newer' } };
  editor.submissions.push({ id: 'newer', status: 'confirmed' });
  assert.equal(await clearEarlierReply(uploads, key), false);
  editor.submissions.pop();
  editor.uploadState.entries[0] = structuredClone(entry);
  assert.equal(await clearEarlierReply(uploads, key), true);
  assert.deepEqual(persisted.uploadState, { revision: 6, entries: [other] });
  assert.deepEqual(editor.submissions, [before]);
  assert.equal(await clearEarlierReply(uploads, earlierId(entry)), false);
});
test('1684 Undo is lossless, duplicate cards retire once, and refusal is reported once on reopening', async () => {
  const { editor, candidate } = fixture();
  const key = copyId(candidate), review = new DiscardReview(editor);
  let calls = 0;
  const stage = () => review.stage([[key, () => { calls++; return false; }]]);
  stage(); review.undo(); await review.finish();
  assert.equal(calls, 0);
  stage(); stage(); review.finish();
  const reopened = new DiscardReview(editor);
  assert.equal(await reopened.notice(), 'This copy changed and was kept.');
  assert.equal(await reopened.notice(), '');
  assert.equal(calls, 1);
});
