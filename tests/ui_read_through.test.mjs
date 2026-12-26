import test from 'node:test';
import assert from 'node:assert/strict';
import { ReadThrough, UNKNOWN } from '../web/read-through.mjs';

const settle = () => new Promise(resolve => setImmediate(resolve));
function fixture() {
  const calls = [], answers = [];
  let inFlight = 0, most = 0;
  const reads = new ReadThrough({ send: (topicId, from, through) => {
    calls.push([topicId, from, through]); most = Math.max(most, ++inFlight);
    let settleAnswer;
    const answer = new Promise((resolve, reject) => { settleAnswer = { resolve, reject }; }).finally(() => { --inFlight; });
    answers.push(settleAnswer); return answer;
  } });
  return { reads, calls, answers, most: () => most };
}

test('read-through reports exactly the range seen, never what lies below or above it', async () => {
  const f = fixture();
  f.reads.seen('t1', 4, 9); await settle();
  assert.deepEqual(f.calls, [['t1', 4, 9]]);
  f.answers[0].resolve({ recorded: true }); await settle();
  f.reads.seen('t1', 5, 7); f.reads.seen('t1', 4, 9); await settle();
  assert.deepEqual(f.calls, [['t1', 4, 9]], 'a confirmed range is not reported again');
  f.reads.seen('t1', 2, 3); await settle();
  assert.deepEqual(f.calls, [['t1', 4, 9], ['t1', 2, 3]], 'older messages seen later are their own range');
  for (const bad of [[0, 3], [5, 4], [1.5, 3], ['1', 3]]) f.reads.seen('t1', ...bad);
  await settle();
  assert.equal(f.calls.length, 2, 'an invalid range is never sent');
});

test('a failed or unrecorded report is sent again the next time the same messages are seen', async () => {
  const f = fixture();
  f.reads.seen('t1', 5, 6); await settle();
  f.answers[0].reject(Error('Connection interrupted')); await settle();
  assert.deepEqual(f.calls, [['t1', 5, 6]], 'no timer retries it');
  f.reads.seen('t1', 5, 6); await settle();
  assert.deepEqual(f.calls, [['t1', 5, 6], ['t1', 5, 6]], 'seeing the same messages again sends again');
  f.answers[1].resolve({ recorded: false, status: 'retryable', error: { code: 'DATABASE_BUSY', retryable: true } }); await settle();
  f.reads.seen('t1', 5, 6); await settle();
  assert.equal(f.calls.length, 3, 'a receipt that recorded nothing confirms nothing');
  f.answers[2].resolve({ recorded: true, status: 'committed' }); await settle();
  f.reads.seen('t1', 5, 6); await settle();
  assert.equal(f.calls.length, 3);
});

test('ranges seen during a request coalesce, one request per topic at a time', async () => {
  const f = fixture();
  f.reads.seen('t1', 2, 3); f.reads.seen('t1', 2, 3); f.reads.seen('t1', 5, 8); f.reads.seen('t1', 4, 6); f.reads.seen('t1', 20, 21); await settle();
  assert.deepEqual(f.calls, [['t1', 2, 3]], 'one request in flight per topic; the same range is not queued twice');
  f.reads.seen('t2', 1, 1); await settle();
  assert.deepEqual(f.calls, [['t1', 2, 3], ['t2', 1, 1]], 'another topic has its own request');
  f.answers[0].resolve({ recorded: true }); await settle();
  assert.deepEqual(f.calls.at(-1), ['t1', 4, 8], 'overlapping and touching ranges merge, a separate one waits');
  f.answers[2].resolve({ recorded: true }); await settle();
  assert.deepEqual(f.calls.at(-1), ['t1', 20, 21]);
  f.answers[3].resolve({ recorded: true }); f.answers[1].resolve({ recorded: true }); await settle();
  assert.equal(f.calls.length, 4, 'nothing more to send');
  f.reads.seen('t1', 2, 8); await settle();
  assert.equal(f.calls.length, 4, 'confirmed ranges that touch cover the range between them');
  assert.equal(f.most(), 2, 'never two requests at once for one topic');
});

test('an edited delivery is reported again at the same sequence, even during the earlier report', async () => {
  const f = fixture();
  const first = f.reads.seen('t1', 4, 6);
  await settle();
  const revised = f.reads.seen('t1', 5, 5, [5]);
  assert.equal(await f.reads.seen('t1', 5, 5), null, 'the revised range is already queued');
  f.answers[0].resolve({ status: 'committed', recorded: true });
  await first;
  await settle();
  assert.deepEqual(f.calls, [['t1', 4, 6], ['t1', 5, 5]]);
  f.answers[1].resolve({ status: 'rejected', recorded: true });
  await revised;
  const later = f.reads.seen('t1', 5, 5);
  await settle();
  assert.deepEqual(f.calls.at(-1), ['t1', 5, 5]);
  f.answers[2].resolve({ status: 'committed', recorded: true });
  await later;
  assert.equal(await f.reads.seen('t1', 4, 6), null, 'the new receipt restores the range');
  const editedAgain = f.reads.seen('t1', 5, 5, [5]);
  await settle();
  assert.equal(f.calls.length, 4, 'another edit reopens an already confirmed range');
  f.answers[3].resolve({ status: 'committed', recorded: true });
  await editedAgain;
});

test('exact revisions coalesce without lending the old sighting to the new words', async () => {
  const calls = [], answers = [];
  const reads = new ReadThrough({ send: (topic, from, through, versions) => {
    calls.push({ from, through, versions: [...versions.values()] });
    return new Promise(resolve => answers.push(resolve));
  } });
  const sight = (seq, revision) => reads.seen('t1', seq, seq, [],
    new Map([[seq, { id: 'm' + seq, revision }]]));
  const old = sight(4, 1);
  await settle();
  const edited = sight(4, 2), adjacent = sight(5, 1);
  assert.deepEqual(calls, [{ from: 4, through: 4, versions: [{ id: 'm4', revision: 1 }] }]);
  const done = seen_revisions => ({ status: 'committed', recorded: true, result: { seen_revisions } });
  answers[0](done({}));
  await old;
  await settle();
  assert.deepEqual(calls[1], { from: 4, through: 5, versions: [{ id: 'm5', revision: 1 }, { id: 'm4', revision: 2 }] });
  answers[1](done({ m4: 2, m5: 1 }));
  await Promise.all([edited, adjacent]);
  assert.equal(await sight(4, 2), null);
});

test('1829 a late view of older words cannot consume the next retry of a failed edit at the same sequence', async () => {
  const calls = [];
  const reads = new ReadThrough({ send: async (topic, from, seq, versions) => {
    const revision = versions.get(seq).revision;
    calls.push(revision);
    if (calls.length === 1) throw Error('lost');
    return { recorded: true, status: 'committed', result: { seen_revisions: { m: revision } } };
  } });
  const see = revision => reads.seenMessage('t', { id: 'm', seq: 4, revision });
  await see(2);
  await see(1);
  await see(2);
  assert.equal(calls.at(-1), 2);
  assert.equal(calls.filter(n => n === 2).length, 2);
  assert.equal(await see(2), null);
});

for (const queued of [false, true]) {
  test(`1829 a failed edit can retry while an older sighting is ${queued ? 'queued' : 'in flight'}`, async () => {
    const calls = [], finish = [];
    const reads = new ReadThrough({ send: (topic, from, through, versions) => {
      const seen_revisions = Object.fromEntries([...versions.values()].map(({ id, revision }) => [id, revision]));
      calls.push(seen_revisions);
      return new Promise(resolve => finish.push((lost = false) => resolve(lost ? UNKNOWN : {
        recorded: true, status: 'committed', result: { seen_revisions },
      })));
    } });
    const see = (revision, seq = 4) => reads.seenMessage('t', { id: 'm' + seq, seq, revision });
    const failed = see(2);
    await settle();
    finish[0](true);
    assert.equal(await failed, UNKNOWN);
    const waiting = [];
    if (queued) waiting.push(see(1, 9));
    waiting.push(see(1));
    await settle();
    const retry = see(2);
    const duplicate = see(2);
    if (queued) waiting.push(see(1, 5));
    await settle();
    assert.deepEqual(calls, [{ m4: 2 }, queued ? { m9: 1 } : { m4: 1 }]);
    finish[1]();
    await settle();
    assert.deepEqual(calls[2], queued ? { m4: 2, m5: 1 } : { m4: 2 });
    finish[2]();
    assert.equal((await retry).result.seen_revisions.m4, 2);
    await Promise.all(waiting);
    assert.equal(await duplicate, null);
    assert.equal(await see(2), null);
    assert.equal(calls.length, 3);
  });
}

// Each call answers with the receipt of the report that carries its range, so
// the page can tell what its own sighting settled (TopicViews.sighted): null
// only when the call reported nothing new, and UNKNOWN when the report failed,
// since its answer may have been lost after Core recorded it.
test('each sighting is answered with the receipt of the report that carries it, null when it reported nothing new, unknown when the report failed', async () => {
  const f = fixture();
  const answered = [];
  const watch = (name, receipt) => { receipt.then(value => answered.push([name, value === UNKNOWN ? 'unknown' : value?.n ?? null])); };
  watch('first', f.reads.seen('t1', 4, 6)); await settle();
  watch('in flight', f.reads.seen('t1', 5, 6));
  watch('waits', f.reads.seen('t1', 8, 9));
  watch('already waiting', f.reads.seen('t1', 8, 8));
  watch('joins', f.reads.seen('t1', 9, 10));
  watch('invalid', f.reads.seen('t1', 3, 2)); await settle();
  assert.deepEqual(answered, [['in flight', null], ['already waiting', null], ['invalid', null]], 'what is in flight or waiting already is nothing new');
  f.answers[0].resolve({ recorded: true, n: 1 }); await settle();
  assert.deepEqual(f.calls, [['t1', 4, 6], ['t1', 8, 10]]);
  assert.deepEqual(answered.slice(3), [['first', 1]], 'the first report\'s receipt answers the range it carried');
  watch('confirmed', f.reads.seen('t1', 4, 5)); await settle();
  f.answers[1].reject(Error('Connection interrupted')); await settle();
  assert.deepEqual(answered.slice(4).sort(), [['confirmed', null], ['joins', 'unknown'], ['waits', 'unknown']], 'confirmed already, nothing new; a failed report answers unknown to each range it carried');
  watch('again', f.reads.seen('t1', 8, 10)); await settle();
  watch('after it', f.reads.seen('t1', 11, 12)); await settle();
  // #4..#6 confirmed, #8..#10 in flight, #11..#12 waiting: together they hold
  // every message of #8..#12 and of #4..#12 but #7.
  watch('spans flight and waiting', f.reads.seen('t1', 9, 12));
  watch('spans a gap', f.reads.seen('t1', 4, 12)); await settle();
  assert.deepEqual(answered.slice(7), [['spans flight and waiting', null]], 'nothing new across what is in flight and waiting');
  f.answers[2].resolve({ recorded: true, n: 3 }); await settle();
  assert.deepEqual(answered.slice(8), [['again', 3]], 'sent again, its receipt answers');
  assert.deepEqual(f.calls.at(-1), ['t1', 4, 12], '#7 is new: the range that holds it goes out, joined with what waited');
  f.answers[3].resolve({ recorded: true, n: 3 }); await settle();
  assert.deepEqual(answered.slice(9).sort(), [['after it', 3], ['spans a gap', 3]]);
  watch('answered nothing', f.reads.seen('t1', 30, 30)); await settle();
  f.answers[4].resolve(undefined); await settle();
  assert.deepEqual(answered.slice(11), [['answered nothing', 'unknown']], 'a report answered with nothing is unknown, not nothing new');
});
