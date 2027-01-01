import test from 'node:test';
import assert from 'node:assert/strict';
import { byHands, clearHands, handOf, handoff, nextForYou, nextHandCheck, stateLine } from './src/thread-hands.mjs';
import { listPage } from './src/thread-overview.mjs';

const sent = { hands: 'theirs', sign: 'received', message_id: 'request', agent_count: 0, who: null, reason: null, since: 100 };
const picked = { ...sent, sign: 'ack', agent_count: 1, who: 'agent-1' };
const answered = { ...picked, hands: 'answered', sign: null };
const yours = { ...answered, hands: 'yours', reason: 'unread_answer' };
const none = { ...sent, hands: 'none', sign: null, message_id: null, since: null };
const name = id => ({ 'agent-1': 'harbor' })[id];
const line = row => stateLine(handOf(row), name);
const row = (id, state) => ({ id, hand: handOf(state) });

test('only evidence of pickup can name a holder, and quiet discards that name', () => {
  assert.equal(line(sent), 'Sent');
  assert.equal(handoff(handOf(sent), name), '');
  for (const sign of ['ack', 'turn', 'thumb']) {
    assert.equal(line({ ...picked, sign }), 'harbor has it');
    assert.equal(handoff(handOf({ ...picked, sign, agent_count: 2 }), name), 'harbor has it +1');
  }
  const quiet = { ...picked, hands: 'yours', sign: 'no_answer_yet', reason: 'no_answer' };
  assert.equal(line(quiet), 'No answer yet');
  assert.equal(handoff(handOf(quiet), name), '');
  assert.equal(line(yours), 'harbor answered');
  assert.equal(line({ ...yours, reason: 'ask' }), 'harbor asks you');
  assert.equal(line({ ...yours, reason: 'ask', who: null, agent_count: 0 }), 'Asks you');
  assert.equal(line(answered), '');
});

test('saved order survives grouping and Next skips self, wraps, and stops when empty', () => {
  const rows = [row('x', none), row('z', answered), row('q', yours), row('y', picked), row('a', yours), row('s', sent)];
  const groups = byHands(rows);
  assert.deepEqual(groups.map(group => group.items.map(item => item.id)), [['q', 'a'], ['y', 's'], ['z'], ['x']]);
  assert.equal(nextForYou(rows, 'y').id, 'q');
  assert.equal(nextForYou(rows, 'q').id, 'a');
  assert.equal(nextForYou(rows, 'a').id, 'q');
  assert.equal(nextForYou(rows, null), undefined);
  assert.equal(nextForYou(rows.slice(0, 3), 'q'), undefined);
  assert.deepEqual(byHands([]), []);
  assert.deepEqual(byHands([row('s', sent)]).map(group => group.group), ['In their hands']);
});

test('one missing or contradictory record requests the whole calendar fallback', () => {
  for (const invalid of [{}, { ...sent, hands: 'unknown' }, { ...picked, who: null },
    { ...picked, agent_count: 0 }, { ...picked, sign: 'received' }, { ...picked, since: null }]) {
    assert.equal(byHands([row('q', yours), row('broken', invalid)]), null);
  }
});

test('an inclusive Keep page carries the same ownership as an opening', async () => {
  const read = async () => ({ topic_id: 't', items: [{ root_id: 'm', title: 'Kept', ...picked }] });
  const page = await listPage(read, 't', 'Open', null, null, 24, true, handOf);
  assert.deepEqual(page.rows[0].hand, handOf(picked));
});

test('only outstanding reader messages request a timed check, without inferring a new owner', () => {
  assert.equal(nextHandCheck([row('x', none), row('y', yours), row('z', answered)], 100), Infinity);
  assert.equal(nextHandCheck([row('s', sent), row('p', picked)], 100), 15_000);
  assert.equal(nextHandCheck([row('s', sent)], 15_100), 45_000);
  assert.equal(nextHandCheck([row('p', picked)], 20 * 60_000), 200);
  assert.equal(nextHandCheck([row('p', picked)], 21 * 60_000), 60_000);
});

test('empty copy never reports a clear list with a pending Ask, missing row or unread answer', () => {
  assert.equal(clearHands([row('s', sent), row('p', picked), row('a', answered)]), 'Two threads are with someone.');
  assert.equal(clearHands([row('a', answered)]), 'One thread has been answered.');
  assert.equal(clearHands([row('x', none)]), '');
  assert.equal(clearHands([{ ...row('x', none), waiting: true }]), undefined);
  assert.equal(clearHands([row('x', {})]), undefined);
  assert.equal(clearHands([row('x', yours)]), undefined);
});
