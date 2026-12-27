import assert from 'node:assert/strict';
import test from 'node:test';
import { dossierCalendarRows } from '../web/dossier-calendar.mjs';
import { OpenDossiers } from '../web/open-dossiers.mjs';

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

test('a calendar hold appends newcomers and releases them into chronological order', () => {
  const view = {};
  const page = { busy: false };
  const dock = Object.create(OpenDossiers.prototype);
  let holding = false;
  dock.holdsRowOrder = () => holding;
  const rows = stamps => new Map(stamps.map(([root_id, activity_ms]) => [root_id, { root_id, activity_ms }]));
  const order = shown => dock.calendarLayout(view, page, shown, false).map(({ row }) => row.root_id);
  const previous = rows([['first', 30], ['older', 10]]);
  assert.deepEqual(order(previous), ['first', 'older']);
  holding = true;
  const current = rows([['newest', 40], ['first', 30], ['older', 10]]);
  assert.deepEqual(order(current), ['first', 'older', 'newest']);
  assert.equal(view.orderDeferred, true);
  holding = false;
  assert.deepEqual(order(current), ['newest', 'first', 'older']);
  holding = true;
  assert.deepEqual(order(rows([['only', 50]])), ['only']);
});
