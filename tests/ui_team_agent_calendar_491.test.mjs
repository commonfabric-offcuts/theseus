import assert from 'node:assert/strict';
import test from 'node:test';
import { currentCalendarStart, TeamCardCalendar } from '../web/team-agent-calendar.js';
import { miniDocument } from './fixtures/mini_dom.mjs';

test('the current calendar shows last week and this week, starting on Sunday', () => {
  assert.equal(currentCalendarStart('2026-12-06'), '2026-11-29');
  assert.equal(currentCalendarStart('2026-12-12'), '2026-11-29');
  assert.equal(currentCalendarStart('2027-01-01'), '2026-12-20');
});

test('a recorded calendar day with no posts can be opened after its range loads', () => {
  const doc = miniDocument();
  const calendar = new TeamCardCalendar({ host: { ownerDocument: doc }, workspace: 'work' });
  calendar.today = '2026-12-07';
  calendar.mount(doc.createElement('article'), { actor_id: 'agent' });
  const state = calendar.cards.get('agent');
  const outputOnly = state.buttons.get('2026-12-06');
  const postDay = state.buttons.get('2026-12-07');
  const empty = state.buttons.get('2026-12-05');
  assert.equal(outputOnly.disabled, true);
  state.ranges.set(state.start, { days: [
    { date: '2026-12-06', post_count: 0, output_count: 2 },
    { date: '2026-12-07', post_count: 3, output_count: 1 },
    { date: '2026-12-05', post_count: 0, output_count: 0 },
    { date: '2026-12-08', post_count: 0, output_count: 1 },
  ] });
  calendar.paint(state);
  assert.equal(outputOnly.disabled, false);
  assert.equal(outputOnly.getAttribute('data-output-only'), '');
  assert.match(outputOnly.getAttribute('aria-label'), /, 2 outputs$/);
  assert.equal(postDay.disabled, false);
  assert.equal(postDay.dataset.dot, '2');
  assert.equal(postDay.getAttribute('data-output-only'), null);
  assert.equal(empty.disabled, true);
  assert.equal(empty.getAttribute('data-output-only'), null);
  assert.equal(state.buttons.get('2026-12-08').disabled, true);
  assert.equal(state.today.getAttribute('aria-label'), 'Today');
});

test('calendar reads group visible card ranges and throttle each range to a minute', async context => {
  const start = '2026-11-29';
  let now = Date.parse('2026-12-07T21:00:00Z');
  context.mock.method(Date, 'now', () => now);
  const snapshots = [];
  const states = [
    { actor: 'recent-a', start, ranges: new Map() },
    { actor: 'recent-b', start, ranges: new Map() },
    { actor: 'past', start: '2026-11-15', ranges: new Map() },
    { actor: 'offscreen', start, ranges: new Map() },
  ];
  const calendar = Object.assign(Object.create(TeamCardCalendar.prototype), {
    cards: new Map(states.map(state => [state.actor, state])),
    visible: new Set(['recent-a', 'recent-b', 'past']),
    today: '2026-12-07',
    zone: 'UTC',
    workspace: 'work',
    doc: { visibilityState: 'visible' },
    paint() {},
    async read(name, args) {
      snapshots.push({ name, ...args });
      return { start_date: args.start_date, records_begin: '2026-11-26', today: '2026-12-07',
        items: [...args.actor_ids, 'offscreen'].map(actor_id => ({ actor_id, days: [] })) };
    },
  });
  await calendar.refresh();
  assert.deepEqual(snapshots.map(row => row.actor_ids), [['recent-a', 'recent-b'], ['past']]);
  assert.equal(states[3].ranges.size, 0);
  assert.ok(snapshots.every(row => row.name === 'workspace_team_card_calendar' && row.time_zone === 'UTC'));
  now += 59_999;
  await calendar.refresh();
  assert.equal(snapshots.length, 2);
  calendar.navigate(states[0], '2026-11-15');
  assert.equal(snapshots.length, 3);
  calendar.navigate(states[0], start);
  await Promise.resolve();
  assert.equal(snapshots.length, 3);
  calendar.doc.visibilityState = 'hidden';
  now += 1;
  await calendar.refresh();
  assert.equal(snapshots.length, 3);
  calendar.doc.visibilityState = 'visible';
  await calendar.refresh();
  assert.equal(snapshots.length, 5);
});

test('a Saturday range response received on Sunday advances current calendars', async context => {
  const saturday = '2026-12-12';
  const sunday = '2026-12-13';
  const oldStart = '2026-11-29';
  const newStart = '2026-12-06';
  const pastStart = '2026-11-15';
  let now = Date.parse('2026-12-13T07:59:59Z');
  context.mock.method(Date, 'now', () => now);
  const requests = [];
  const beforeMidnight = Promise.withResolvers();
  const doc = miniDocument();
  doc.visibilityState = 'visible';
  const calendar = new TeamCardCalendar({
    host: { ownerDocument: doc },
    visible: new Set(['current', 'past']),
    workspace: 'work',
    async read(_name, args) {
      requests.push(args);
      if (requests.length === 1) await beforeMidnight.promise;
      return { start_date: args.start_date, records_begin: '2026-11-26', today: sunday,
        items: args.actor_ids.map(actor_id => ({ actor_id, days: [] })) };
    },
  });
  calendar.zone = 'America/Los_Angeles';
  calendar.today = saturday;
  for (const actor of ['current', 'past', 'offscreen']) {
    calendar.mount(doc.createElement('article'), { actor_id: actor });
  }
  const current = calendar.cards.get('current');
  const past = calendar.cards.get('past');
  const offscreen = calendar.cards.get('offscreen');
  past.start = pastStart;
  past.ranges.set(pastStart, { started: now });
  calendar.paint(past);
  assert.equal(current.grid.children[0].dataset.calendarDate, oldStart);
  const pending = calendar.refresh();
  assert.equal(requests[0].start_date, oldStart);
  now += 1_000;
  beforeMidnight.resolve();
  await pending;
  assert.equal(calendar.today, sunday);
  assert.equal(current.start, newStart);
  assert.equal(current.grid.children[0].dataset.calendarDate, newStart);
  assert.equal(current.grid.children.at(-1).dataset.calendarDate, '2026-12-19');
  assert.equal(current.buttons.get(sunday).getAttribute('data-today'), '');
  assert.equal(offscreen.start, newStart);
  assert.equal(offscreen.ranges.size, 0);
  assert.equal(past.start, pastStart);
  now += 60_000;
  await calendar.refresh();
  assert.deepEqual(requests.filter(read => read.actor_ids.includes('current')).map(read => read.start_date),
    [oldStart, newStart, newStart]);
  past.forward.listeners.click();
  assert.equal(past.start, oldStart);
  past.forward.listeners.click();
  assert.equal(past.start, newStart);
  assert.equal(past.forward.getAttribute('aria-disabled'), 'true');
  assert.equal(past.today.getAttribute('aria-disabled'), 'true');
  past.forward.listeners.click();
  assert.equal(past.start, newStart);
  await new Promise(resolve => setImmediate(resolve));
});
