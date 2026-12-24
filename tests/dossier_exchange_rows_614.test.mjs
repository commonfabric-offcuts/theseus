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
  deepEqual(order(live.rows), ['Senders', 'Google', 'Mail']);
  equal(live.rows[1].open, true);
  deepEqual(live.rows[1].items.map(item => item.seq), [1, 4]);
  const reopened = dossierExchangeRows(updates, null);
  deepEqual(order(reopened.rows), ['Google', 'Senders', 'Mail']);
  equal(reopened.rows[0].open, false);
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
