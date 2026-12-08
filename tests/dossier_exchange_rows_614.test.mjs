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
