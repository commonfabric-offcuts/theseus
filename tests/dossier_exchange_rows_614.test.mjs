import { deepEqual, equal } from 'node:assert/strict';
import test from 'node:test';
import { dossierExchangeRows } from '../web/dossier-exchange-rows.mjs';

const reply = (seq, id, state = 'settled', labelled = true) => ({
  id: `m-${seq}`, seq, sent_ms: seq * 1000,
  ...(id && { dossier_exchange: { id, label: id, state, labelled } }),
});
const order = rows => rows.map(row => row.kind === 'exchange' ? row.id : row.item.id);

test('one labelled exchange keeps the normal dossier layout', () => {
  equal(dossierExchangeRows([reply(1, 'Google'), reply(2, 'Other', 'settled', false)], null), null);
});

// The two folded exchanges here each have one message. The interleaved
// case below distinguishes first from latest activity.
test('settled exchanges fold in first-message order and open exchanges go by last activity', () => {
  const { rows } = dossierExchangeRows([
    reply(1, 'Google', 'open'), reply(2, 'Senders'), reply(3),
    reply(4, 'Signal', 'moved_on'), reply(5, 'Mail', 'open'), reply(6, 'Google', 'open'),
  ], null);
  deepEqual(order(rows), ['Senders', 'm-3', 'Signal', 'Mail', 'Google']);
  deepEqual(rows.filter(row => row.kind === 'exchange').map(row => row.open), [false, false, true, true]);
  deepEqual(rows.at(-1).items.map(item => item.seq), [1, 6]);
});

test('a live answer keeps the same slot and expansion until the dossier reopens', () => {
  const messages = [reply(1, 'Google', 'open'), reply(2, 'Senders'), reply(3, 'Mail', 'open')];
  const first = dossierExchangeRows(messages, null);
  const updates = [reply(1, 'Google'), ...messages.slice(1), reply(4, 'Google')];
  const live = dossierExchangeRows(updates, first.view);
  deepEqual(order(live.rows), ['Google', 'Senders', 'Mail']);
  equal(live.rows[0].open, true);
  deepEqual(live.rows[0].items.map(item => item.seq), [1, 4]);
  const reopened = dossierExchangeRows(updates, null);
  deepEqual(order(reopened.rows), ['Senders', 'Mail', 'Google']);
  equal(reopened.rows[2].open, false);
});

test('open, folded, moved-on and plain rows share one latest-activity order', () => {
  const messages = [
    reply(1, 'Plan'), reply(2, 'Venue', 'moved_on'), reply(3, 'Access', 'open'),
    reply(4), reply(5, 'Venue', 'moved_on'), reply(6, 'Plan'), reply(7),
  ];
  const { rows } = dossierExchangeRows(messages, null);
  deepEqual(order(rows), ['Access', 'm-4', 'Venue', 'Plan', 'm-7']);
  deepEqual(rows.filter(row => row.summary).map(row => row.open), [true, false, false]);
  deepEqual(rows[3].items.map(item => item.seq), [1, 6]);
});

test('a partial exchange uses the full last sequence on entry and when filling older pages', () => {
  const partial = (seq, id, last, state) => {
    const item = reply(seq, id, state);
    Object.assign(item.dossier_exchange, { first_seq: seq, last_seq: last });
    return item;
  };
  const initial = [partial(10, 'Plan', 60), reply(20, 'Venue', 'open'), reply(40)];
  const { rows, view } = dossierExchangeRows(initial, null);
  deepEqual(order(rows), ['Venue', 'm-40', 'Plan']);
  view.open.delete('Venue');
  const page = [partial(1, 'Signs', 50), partial(2, 'Access', 15, 'open'), reply(3), ...initial];
  for (const loaded of [page, [...page, reply(50, 'Signs'), reply(60, 'Plan')]]) {
    const earlier = dossierExchangeRows(loaded, view);
    deepEqual(order(earlier.rows), ['m-3', 'Access', 'Venue', 'm-40', 'Signs', 'Plan']);
    equal(earlier.rows[1].open, true);
    equal(earlier.rows[2].open, false, 'manual fold sticks');
  }
});

test('a mixed update inserts history around occupied rows and appends live rows by latest activity', () => {
  const initial = [reply(10, 'A', 'open'), reply(20), reply(30, 'B')];
  const { view } = dossierExchangeRows(initial, null);
  const live = [...initial, reply(70, 'A'), reply(35, 'C'), reply(60, 'C'),
    reply(5, 'Earlier', 'open'), reply(50), reply(40, 'D', 'open')];
  for (let i = 0; i < 2; i++) {
    deepEqual(order(dossierExchangeRows(live, view).rows), ['Earlier', 'A', 'm-20', 'B', 'D', 'm-50', 'C']);
  }
  deepEqual(order(dossierExchangeRows(live, null).rows), ['Earlier', 'm-20', 'B', 'D', 'm-50', 'C', 'A']);
});

test('an older preview that names a loaded exchange stays accessible inside it', () => {
  const preview = { ...reply(1), exchange: 'Plan' };
  const recent = [reply(10, 'm-1'), reply(11, 'Signs')];
  const { rows, view } = dossierExchangeRows([preview, ...recent], null);
  deepEqual(order(rows), ['m-1', 'Signs']);
  deepEqual(rows[0].items.map(item => item.seq), [1, 10]);
  deepEqual(dossierExchangeRows([reply(1, 'm-1'), ...recent], view).rows[0].items.map(item => item.seq), [1, 10]);
});

test('equal activity breaks ties by id on entry and on insertion', () => {
  const tied = id => ({ ...reply(5, id), id: 'message-' + id });
  const initial = [tied('Z'), tied('B')];
  const { rows, view } = dossierExchangeRows(initial, null);
  deepEqual(order(rows), ['B', 'Z']);
  deepEqual(order(dossierExchangeRows([tied('M'), ...initial, tied('A')], view).rows), ['A', 'B', 'M', 'Z']);
});

test('a new label on an earlier message leaves its old exchange in place for this visit', () => {
  const messages = [reply(1, 'Google'), reply(2, 'Google'), reply(3, 'Signal')];
  const first = dossierExchangeRows(messages, null);
  const live = dossierExchangeRows([messages[0], reply(2, 'Signal'), messages[2]], first.view);
  deepEqual(live.rows.map(row => row.items.map(item => item.seq)), [[1, 2], [3]]);
});

test('an older page fills earlier slots without moving an open exchange', () => {
  const initial = [reply(10, 'A'), reply(20, 'B', 'open')];
  const first = dossierExchangeRows(initial, null);
  const earlier = dossierExchangeRows([...initial, reply(1), reply(2, 'C')], first.view);
  deepEqual(order(earlier.rows), ['m-1', 'C', 'A', 'B']);
  equal(earlier.rows.at(-1).open, true);
});

test('a live label moves the ordinary reply above its answer without moving other exchanges', () => {
  const initial = [reply(1, 'Access', 'open'), reply(2, 'Schedule', 'open')];
  const { view } = dossierExchangeRows(initial, null);
  dossierExchangeRows([...initial, reply(3, 'm-3', 'open', false), reply(4)], view);
  equal(view.members.get('m-3'), null);
  deepEqual(view.order, ['Access', 'Schedule', 'm-3', 'm-4']);

  // The answer can precede its newly assigned parent in the incoming page.
  const { rows } = dossierExchangeRows([...initial, reply(5, 'Access'), reply(4), reply(3, 'Access')], view);
  deepEqual(view.order, ['Access', 'Schedule', 'm-4']);
  deepEqual(order(rows), view.order);
  equal(view.members.get('m-3'), 'Access');
  deepEqual(rows[0].items.map(item => item.seq), [1, 3, 5]);
  equal(rows[0].open, true);
});

for (const state of ['open', 'settled']) {
  test('a visible reply opens its folded exchange once even when the update is ' + state, () => {
    const initial = [reply(1, 'Access'), reply(2, 'Schedule')];
    const { view } = dossierExchangeRows([...initial, reply(3)], null);
    const live = [...initial, reply(3, 'Access', state), reply(4, 'Access', state)];
    const { rows } = dossierExchangeRows(live, view);
    deepEqual(rows.map(row => row.open), [true, false]);
    deepEqual(rows[0].items.map(item => item.seq), [1, 3, 4]);
    view.open.delete('Access');
    equal(dossierExchangeRows(live, view).rows[0].open, false, 'a later manual fold sticks');
  });
}

test('a newly named exchange can reuse a standalone message id without leaving a duplicate slot', () => {
  const initial = [reply(1, 'Access'), reply(2, 'Schedule')];
  const { view } = dossierExchangeRows([...initial, reply(3), reply(4)], null);
  const { rows } = dossierExchangeRows([...initial, reply(3, 'm-4'), reply(4, 'm-4')], view);
  deepEqual(view.order, ['Access', 'Schedule', 'm-4']);
  deepEqual(rows.at(-1).items.map(item => item.seq), [3, 4]);
  equal(rows.at(-1).open, true);
});

test('an incremental page can deliver only the labelled answer, leaving the stored human reply unchanged', () => {
  const question = { ...reply(3), author_kind: 'human' };
  const initial = [reply(1, 'Access'), reply(2, 'Schedule'), question];
  const { view } = dossierExchangeRows(initial, null);
  const answer = { ...reply(4, 'Access'), exchange: 'Access', reply_to: question.id };
  const later = { ...reply(5, 'Schedule'), exchange: 'Schedule', reply_to: question.id };
  const { rows } = dossierExchangeRows([...initial, later, answer], view);
  deepEqual(rows[0].items.map(item => item.seq), [1, 3, 4]);
  equal(rows[0].open, true);
  equal(question.dossier_exchange, undefined, 'grouping leaves the stored message alone');
});

test('only an explicit label assigns a human parent and a server label takes precedence', () => {
  const human = { ...reply(3), author_kind: 'human' };
  const agent = { ...reply(4), author_kind: 'agent' };
  const initial = [reply(1, 'Access'), reply(2, 'Schedule'), human, agent];
  const { view } = dossierExchangeRows(initial, null);
  const inherited = { ...reply(5, 'Access'), reply_to: human.id };
  const named = { ...reply(6, 'Access'), exchange: 'Access', reply_to: agent.id };
  dossierExchangeRows([...initial, inherited, named], view);
  equal(view.members.get(human.id), null);
  equal(view.members.get(agent.id), null);
  const assigned = { ...human, ...reply(3, 'Schedule') };
  dossierExchangeRows([assigned, { ...inherited, exchange: 'Access' }, named], view);
  equal(view.members.get(human.id), 'Schedule');
});

test('a new settled exchange adopting a visible question stays after older open exchanges', () => {
  const open = [reply(1, 'Access', 'open'), reply(2, 'Schedule', 'open')];
  const { view } = dossierExchangeRows(open, null);
  const question = { ...reply(3), author_kind: 'human' };
  dossierExchangeRows([...open, question], view);
  const answer = { ...reply(4, 'm-4'), exchange: 'Door', reply_to: question.id };
  const { rows } = dossierExchangeRows([...open, question, answer], view);
  deepEqual(order(rows), ['Access', 'Schedule', 'm-4']);
  deepEqual(rows[2].items.map(item => item.seq), [3, 4]);
  equal(rows[2].open, true);
  view.open.delete(answer.id);
  equal(dossierExchangeRows([...open, question, answer], view).rows[2].open, false);
});

test('unlabelled follow-ups inherit a live assignment down the chain in sequence order', () => {
  const open = [reply(1, 'Access', 'open'), reply(2, 'Schedule', 'open')];
  const question = { ...reply(3, 'm-3', 'open', false), author_kind: 'human' };
  const more = { ...reply(4, 'm-3', 'open', false), reply_to: question.id, author_kind: 'human' };
  const detail = { ...reply(5), reply_to: more.id };
  const separate = { ...reply(6, 'Schedule', 'open'), reply_to: more.id };
  const { view } = dossierExchangeRows([...open, question, more, detail, separate], null);
  const answer = { ...reply(7, 'Access'), exchange: 'Access', reply_to: question.id };
  const page = [...open, answer, detail, separate, more, question];
  const { rows } = dossierExchangeRows(page, view);
  deepEqual(view.order, ['Access', 'Schedule']);
  deepEqual(rows.map(row => row.items.map(item => item.seq)), [[1, 3, 4, 5, 7], [2, 6]]);
  equal(page.at(-1), question, 'sorting does not reorder the caller’s page');
  equal(more.dossier_exchange.labelled, false);
});

test('an earlier page compares against the slots from entry even after a live reply', () => {
  const initial = [reply(10, 'A', 'open'), reply(20), reply(30, 'B')];
  const { view } = dossierExchangeRows(initial, null);
  const updated = [...initial, reply(70, 'A')];
  dossierExchangeRows(updated, view);
  const earlier = [...updated, reply(25, 'Mid'), reply(5, 'Early')];
  const { rows } = dossierExchangeRows(earlier, view);
  deepEqual(order(rows), ['Early', 'A', 'm-20', 'Mid', 'B']);
  equal(rows[1].newest, 70, 'the displayed summary still reflects the latest answer');
  deepEqual(order(dossierExchangeRows(earlier, null).rows), ['Early', 'm-20', 'Mid', 'B', 'A']);
});

test('a delayed answer promotes a question by answer activity after another group updated', () => {
  const question = { ...reply(30), author_kind: 'human' };
  const initial = [reply(10, 'A', 'open'), reply(20, 'B'), question];
  const { view } = dossierExchangeRows(initial, null);
  const updated = [...initial, reply(35, 'A')];
  dossierExchangeRows(updated, view);
  const answer = { ...reply(32, 'm-32'), exchange: 'C', reply_to: question.id };
  const { rows } = dossierExchangeRows([...updated, answer], view);
  deepEqual(order(rows), ['A', 'B', 'm-32']);
  deepEqual(rows.at(-1).items.map(item => item.seq), [30, 32]);
  equal(rows.at(-1).open, true);
});
