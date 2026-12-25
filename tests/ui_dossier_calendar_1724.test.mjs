import assert from 'node:assert/strict';
import test from 'node:test';
import { dossierCalendarRows } from '../web/dossier-calendar.mjs';

test('Calendar uses local dates and sorts the loaded dossiers by their visible activity', () => {
  const now = +new Date(2026, 11, 25, 17);
  const dates = [
    ['Earlier in December', new Date(2026, 11, 8, 10), 'Dec 8'],
    ['Yesterday', new Date(2026, 11, 24, 16, 5), '4:05 PM'],
    ['December 2025', new Date(2025, 11, 30, 16), 'Dec 30'],
    ['Wednesday', new Date(2026, 11, 23, 11), '11:00 AM'],
    ['Last week', new Date(2026, 11, 18, 10), 'Dec 18'],
    ['Today', new Date(2026, 11, 25, 9, 5), '9:05 AM'],
    ['November', new Date(2026, 10, 30, 9), 'Nov 30'],
  ];
  const rows = dates.map(([group, date, label]) => ({ group, activity_ms: +date, label }));
  const result = dossierCalendarRows([...rows, { root_id: 'held' }], now);
  assert.deepEqual(result.map(({ group }) => group),
    ['Today', 'Yesterday', 'Wednesday', 'Last week', 'Earlier in December', 'November', 'December 2025', 'Date unavailable']);
  for (const { row, group, label } of result.slice(0, -1)) {
    assert.equal(group, row.group);
    assert.equal(label, row.label);
  }
  assert.equal(result.at(-1).label, undefined);
});

test('Sunday is Yesterday on Monday and the rest of the previous week remains grouped', () => {
  const now = +new Date(2026, 10, 2, 8);
  const rows = [new Date(2026, 9, 31, 23, 59), new Date(2026, 10, 1, 0, 15), new Date(2026, 10, 2, 0, 1)];
  assert.deepEqual(dossierCalendarRows(rows.map(date => ({ activity_ms: +date })), now).map(({ group }) => group),
    ['Today', 'Yesterday', 'Last week']);
});
