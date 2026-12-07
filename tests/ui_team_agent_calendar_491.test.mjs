import assert from 'node:assert/strict';
import test from 'node:test';
import { currentCalendarStart, TeamCardCalendar } from '../web/team-agent-calendar.js';

test('the current calendar shows last week and this week, starting on Sunday', () => {
  assert.equal(currentCalendarStart('2026-12-06'), '2026-11-29');
  assert.equal(currentCalendarStart('2026-12-12'), '2026-11-29');
  assert.equal(currentCalendarStart('2027-01-01'), '2026-12-20');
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
