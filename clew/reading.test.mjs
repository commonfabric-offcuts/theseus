import test from 'node:test';
import assert from 'node:assert/strict';
import { confirms, exposed, visibleRuns } from './src/reading.mjs';
import { sightingArgs } from '../web/read-through.mjs';

const row = (seq, revision = 1) => ({ seq, id: 'm' + seq, revision });

test('each run contains only consecutive shown sequences and the revisions actually drawn', () => {
  const reports = visibleRuns([row(90), row(5, 3), row(3), row(6), row(89), row(1), row(2)])
    .map(({ from, through, versions }) => sightingArgs(from, through, versions));
  assert.deepEqual(reports, [
    { from_seq: 1, seq: 3, seen_revisions: { m1: 1, m2: 1, m3: 1 } },
    { from_seq: 5, seq: 6, seen_revisions: { m5: 3, m6: 1 } },
    { from_seq: 89, seq: 90, seen_revisions: { m89: 1, m90: 1 } },
  ]);
  assert.deepEqual(visibleRuns([]), []);
});

test('measure the actual visible viewport, including a raised keyboard and a tall message', () => {
  const seen = (top, bottom) => exposed({ top, bottom, height: bottom - top }, 50, 650);
  assert.equal(seen(0, 100), true);
  assert.equal(seen(-1, 100), false);
  assert.equal(seen(600, 700), true);
  assert.equal(seen(601, 700), false);
  assert.equal(seen(-1500, 350), true);
  assert.equal(seen(-1500, 349), false);
  assert.equal(seen(350, 350), false);
  assert.equal(seen(650, 720), false);
});

test('only matching committed receipts can settle a read, including a subset after an edit', () => {
  const record = { kind: 'topic.read_through', operation_id: 'op', instance_id: 'board' };
  const target = { topic_id: 'garden' };
  const args = { from_seq: 2, seq: 3, seen_revisions: { m2: 1, m3: 3 } };
  const request = { ...record, target, args };
  const result = { ...target, ...args, acknowledged: 2 };
  const receipt = { ...record, status: 'committed', recorded: true, result };
  assert.equal(confirms(request, receipt), true);
  assert.equal(confirms(request, { ...receipt, result: { ...result, acknowledged: 1, seen_revisions: { m3: 3 } } }), true);
  for (const change of [{ recorded: false }, { status: 'rejected' }, { kind: 'message.post' },
    { error: {} }, { operation_id: 'other' }, { instance_id: 'other' }, { result: null }]) {
    assert.equal(confirms(request, { ...receipt, ...change }), false);
  }
  for (const change of [{ topic_id: 'other' }, { seq: 4 }, { from_seq: 1 }, { acknowledged: -1 },
    { seen_revisions: { m3: 4 } }, { seen_revisions: { m1: 1 } }, { seen_revisions: [] }, { seen_revisions: null }]) {
    assert.equal(confirms(request, { ...receipt, result: { ...result, ...change } }), false);
  }
  assert.equal(confirms(request, null), false);
});
