import assert from 'node:assert/strict';
import test from 'node:test';
import { TeamCardCalendar } from '../web/team-agent-calendar.js';
import { TeamCardOutputs } from '../web/team-agent-outputs.js';
import { TeamCardViews } from '../web/team-agent-cards.js';
import { wheelhouseActivity, wheelhouseOutputs } from '../web/team-agent-wheelhouse.js';
import { miniDocument } from './fixtures/mini_dom.mjs';

const HOUR = 3_600_000;
const agents = Array.from({ length: 12 }, (_, index) => ({ actor_id: 'builder-' + index }));
const ids = agents.map(agent => agent.actor_id);
const hours = (from, countOf) => Array.from({ length: 12 }, (_, index) => ({
  start_ms: from + index * HOUR, act_count: countOf(index),
}));

test('every team row compares the same 12 instants at the busiest hour’s scale', () => {
  const start = Date.parse('2026-11-01T04:00:00Z');
  const readings = new Map([
    [ids[0], { hours: hours(start, () => 1) }],
    [ids[1], { hours: hours(start, i => i === 5 ? 4 : 0) }],
    [ids[2], { hours: hours(start, i => i === 2 ? 4 : 0) }],
    [ids[11], { hours: hours(start, i => i === 10 ? 16 : 0) }],
  ]);
  const projected = wheelhouseActivity(agents, actor => readings.get(actor));
  assert.deepEqual(projected.rows.slice(0, 4).map(row => row.agent.actor_id), [ids[11], ids[0], ids[1], ids[2]]);
  assert.equal(projected.peak, 16);
  assert.equal(projected.total, 36);
  assert.equal(projected.starts.length, 12);
  assert.equal(projected.rows[2].hours[5] / projected.peak, .25);
  // These two distinct instants share the same local hour when the clocks fall back.
  assert.equal(projected.starts[2] - projected.starts[1], HOUR);

  readings.set(ids[0], { hours: hours(start + HOUR, () => 1) });
  const rolled = wheelhouseActivity(agents, actor => readings.get(actor));
  assert.equal(rolled.starts.at(-1), start + 12 * HOUR);
  assert.deepEqual(rolled.starts.slice(0, -1), projected.starts.slice(1));
  const older = rolled.rows.find(row => row.agent === agents[1]);
  assert.equal(older.hours[4], 4);
  assert.equal(older.loaded, false);
  assert.equal(rolled.total, 12);
});

test('the team output previews merge exactly to six, including an offscreen agent', () => {
  const authors = ids.map((actor, index) => ({ actor, name: 'Builder ' + index }));
  const ranked = (prefix, start, count) => Array.from({ length: count }, (_, i) =>
    ({ title: prefix + i, recorded_ms: start - i }));
  const previews = new Map([
    [ids[0], { outputs: ranked('First ', 35, 6) }],
    [ids[1], { outputs: ranked('Second ', 34, 6) }],
    [ids[11], { outputs: ranked('Offscreen ', 100, 7).slice(0, 6) }],
  ]);
  assert.deepEqual(wheelhouseOutputs(authors, actor => previews.get(actor)).map(entry => entry.output.title),
    Array.from({ length: 6 }, (_, i) => 'Offscreen ' + i));
  previews.set(ids[11], { outputs: [{ title: 'Most recent', recorded_ms: 40 }] });
  const result = wheelhouseOutputs(authors, actor => previews.get(actor));
  assert.deepEqual(result.map(entry => entry.output.title),
    ['Most recent', 'First 0', 'First 1', 'Second 0', 'First 2', 'Second 1']);
  assert.equal(result[0].author, authors[11]);
});

test('two team calendar batches feed mounted cards and cards shown later', async context => {
  context.mock.method(Date, 'now', () => Date.parse('2026-12-20T20:00:00Z'));
  const doc = miniDocument();
  doc.visibilityState = 'visible';
  const readings = [];
  const pending = Promise.withResolvers();
  const visible = new Set([ids[0]]);
  const calendar = new TeamCardCalendar({
    host: { ownerDocument: doc }, workspace: 'sample', visible,
    async read(name, args) {
      readings.push({ name, ...args });
      await pending.promise;
      return {
        start_date: args.start_date,
        items: args.actor_ids.map(actor_id => ({ actor_id, days: ['calendar'], activity: { hours: hours(0, () => 1) } })),
      };
    },
  });
  calendar.paint = () => {};
  calendar.setTeam(ids);
  calendar.mount(doc.createElement('article'), agents[0], { bars: true });
  const first = calendar.refresh();
  await calendar.refresh();
  assert.equal(readings.length, 1);
  pending.resolve();
  await first;
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(readings.map(read => read.actor_ids), [ids.slice(0, 8), ids.slice(8)]);
  calendar.mount(doc.createElement('article'), agents[11], { bars: true });
  const offscreen = calendar.cards.get(ids[11]);
  assert.deepEqual(offscreen.ranges.get(offscreen.start).days, ['calendar']);
  assert.equal(offscreen.activity, calendar.team.get(ids[11]).activity);
  visible.add(ids[11]);
  await calendar.refresh();
  assert.equal(readings.length, 2);
});

test('two team output batches feed all card previews without a visibility read', async context => {
  context.mock.method(Date, 'now', () => Date.parse('2026-12-20T20:00:00Z'));
  const doc = miniDocument();
  doc.visibilityState = 'visible';
  const readings = [];
  const pending = Promise.withResolvers();
  const outputs = new TeamCardOutputs({ host: { ownerDocument: doc }, workspace: 'sample', shareTeam: true,
    async read(name, args) {
      readings.push({ name, ...args });
      await pending.promise;
      return { items: args.actor_ids.map(actor_id => ({ actor_id, outputs: [actor_id] })) };
    },
  });
  outputs.setTeam(ids);
  const first = outputs.refreshTeam();
  await outputs.refreshTeam();
  assert.equal(readings.length, 1);
  const cards = { doc, workspace: 'sample', visible: new Set([ids[0], ids[11]]),
    outputs, nodes: new Map(), cache: new Map(), async read() { return { items: [] }; }, schedule() {} };
  await TeamCardViews.prototype.readVisible.call(cards);
  assert.equal(readings.length, 1);
  pending.resolve();
  await first;
  assert.deepEqual(readings.map(read => read.actor_ids), [ids.slice(0, 8), ids.slice(8)]);
  assert.deepEqual(outputs.cache.get(ids[11]).outputs, [ids[11]]);
  await outputs.refreshTeam();
  assert.equal(readings.length, 2);
});

test('adding a visible agent to the team reuses its in-flight and cached output previews', async context => {
  context.mock.method(Date, 'now', () => Date.parse('2026-12-20T20:00:00Z'));
  const doc = miniDocument();
  doc.visibilityState = 'visible';
  const actor = ids[0];
  let reads = 0;
  const pending = Promise.withResolvers();
  const outputs = new TeamCardOutputs({
    host: { ownerDocument: doc }, workspace: 'sample', shareTeam: true,
    async read() {
      reads++;
      await pending.promise;
      return { items: [{ actor_id: actor, outputs: [actor] }] };
    },
  });
  const visible = outputs.load([actor]);
  outputs.setTeam([actor]);
  const joined = outputs.refreshTeam();
  assert.equal(reads, 1);
  pending.resolve();
  await Promise.all([visible, joined]);
  await outputs.refreshTeam();
  assert.equal(reads, 1);
  assert.deepEqual(outputs.cache.get(actor).outputs, [actor]);
});

test('a visible card joining the team shares its already-read hours', async context => {
  context.mock.method(Date, 'now', () => Date.parse('2026-12-20T20:00:00Z'));
  const doc = miniDocument();
  doc.visibilityState = 'visible';
  const actor = ids[0];
  let reads = 0;
  const activity = { hours: hours(0, () => 1) };
  const calendar = new TeamCardCalendar({
    host: { ownerDocument: doc }, workspace: 'sample', visible: new Set([actor]),
    async read(name, args) {
      reads++;
      return { start_date: args.start_date, items: [{ actor_id: actor, days: [], activity }] };
    },
  });
  calendar.paint = () => {};
  calendar.mount(doc.createElement('article'), agents[0], { bars: true });
  await calendar.refresh();
  const card = calendar.cards.get(actor);
  calendar.setTeam([actor]);
  await calendar.refresh();
  assert.equal(reads, 1);
  assert.equal(calendar.team.get(actor).ranges, card.ranges);
  assert.equal(calendar.team.get(actor).activity, activity);
});

test('a failed second calendar batch can retry without discarding or rereading the first', async context => {
  context.mock.method(Date, 'now', () => Date.parse('2026-12-20T20:00:00Z'));
  const doc = miniDocument();
  doc.visibilityState = 'visible';
  const release = Promise.withResolvers();
  const calls = [];
  const calendar = new TeamCardCalendar({ host: { ownerDocument: doc }, workspace: 'sample', visible: new Set(),
    async read(name, { actor_ids, start_date }) {
      calls.push(actor_ids);
      if (calls.length === 2) {
        await release.promise;
        throw Error('The second batch could not be read');
      }
      return { start_date, items: actor_ids.map(actor_id => ({ actor_id, days: [], activity: { hours: hours(0, () => 1) } })) };
    },
  });
  calendar.setTeam(ids);
  await calendar.refresh();
  assert.deepEqual(calls, [ids.slice(0, 8), ids.slice(8)]);
  assert.equal(calendar.teamRange(ids[11]).failed, undefined);
  assert.ok(calendar.team.get(ids[0]).activity);
  release.resolve();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calendar.teamRange(ids[11]).failed, true);
  await calendar.retryTeam();
  assert.deepEqual(calls[2], ids.slice(8));
  assert.equal(calendar.teamRange(ids[11]).failed, false);
  assert.ok(calendar.team.get(ids[11]).activity);
});

test('a failed refresh marks cached output previews partial until the missing agents are read', async context => {
  let now = Date.parse('2026-12-20T20:00:00Z');
  context.mock.method(Date, 'now', () => now);
  const doc = miniDocument();
  doc.visibilityState = 'visible';
  const calls = [];
  const outputs = new TeamCardOutputs({ host: { ownerDocument: doc }, workspace: 'sample', shareTeam: true,
    async read(name, { actor_ids }) {
      calls.push(actor_ids);
      if (calls.length === 4) throw Error('The second batch could not be refreshed');
      return { items: actor_ids.map(actor_id => ({ actor_id, outputs: [actor_id] })) };
    },
  });
  outputs.setTeam(ids);
  await outputs.refreshTeam();
  now += 60_000;
  await outputs.refreshTeam();
  assert.equal(outputs.teamReadFailed(ids[11]), true);
  assert.equal(outputs.teamReadFailed(ids[0]), false);
  assert.deepEqual(outputs.cache.get(ids[11]).outputs, [ids[11]]);
  await outputs.retryTeam();
  assert.deepEqual(calls, [ids.slice(0, 8), ids.slice(8), ids.slice(0, 8), ids.slice(8), ids.slice(8)]);
  assert.equal(outputs.teamReadFailed(ids[11]), false);
});
