import assert from 'node:assert/strict';
import test from 'node:test';
import { SPARK_MS, StationTools } from '../web/work-through-tools.mjs';
import { WorkThroughPage } from '../web/work-through.mjs';

const turn = (id, kinds, by = 'hosted-builder') => ({ id, by, kinds });
const command = by => ({ by, kind: 'command' });

test('hosted strips show proportions and external seats retain an unknown remainder', () => {
  const activity = new StationTools();
  activity.stations = {
    build: [{ actor_id: 'hosted-builder', hosted: true }],
    design: [{ actor_id: 'drawing-seat', hosted: false }],
  };
  activity.receive([command('drawing-seat'), command('drawing-seat')], [turn('one', { shell: 3, theseus: 1 })], false);
  assert.deepEqual(activity.tally('build').segments, [['shell', .75], ['theseus', .25]]);
  assert.equal(activity.tally('build').detail, '4 tool calls last turn · 3 shell · 1 theseus');
  assert.equal(activity.tally('design').detail, '2 Theseus commands · built-ins unknown');
  assert.equal(activity.tally('design').unknown, true);
  assert.equal(activity.tally('audit'), null);
  activity.resetDay();
  assert.equal(activity.tally('design').detail, '0 Theseus commands · built-ins unknown');
  assert.equal(activity.tally('build').detail, '4 tool calls last turn · 3 shell · 1 theseus');
});

test('live commands emit one spark at a time and a finished turn emits one scaled burst', () => {
  const activity = new StationTools();
  activity.receive([command('architect')], [turn('one', { shell: 1 })], false);
  assert.equal(activity.active, false, 'initial catch-up has no effects');
  activity.receive([command('architect'), command('designer')], [turn('two', { shell: 20, edit: 4 })], true);
  activity.advance(0);
  assert.deepEqual(activity.sparks.map(spark => [spark.by, spark.kinds]), [
    ['hosted-builder', [['shell', 10], ['edit', 2]]], ['architect', [['theseus', 1]]],
  ]);
  activity.receive([], [turn('two', { shell: 20, edit: 4 })], true);
  activity.advance(119);
  assert.equal(activity.sparks.length, 2);
  activity.advance(120);
  assert.equal(activity.sparks.length, 3);
  assert.equal(activity.sparks[2].by, 'designer');
  activity.advance(SPARK_MS + 120);
  assert.equal(activity.active, false);
});

test('a role change moves tool strips and several holders each keep their own tally', () => {
  const activity = new StationTools();
  const holder = actor_id => ({ actor_id, hosted: true });
  activity.stations = { build: [holder('hosted-builder')] };
  activity.receive([], [turn('one', { shell: 2 }), turn('two', { read: 3 }, 'replacement')], false);
  assert.deepEqual(activity.tally('build').segments, [['shell', 1]]);
  activity.stations = { build: [holder('replacement')], audit: [holder('hosted-builder')] };
  assert.deepEqual(activity.tally('build').segments, [['read', 1]]);
  assert.deepEqual(activity.tally('audit').segments, [['shell', 1]]);
  activity.stations = { build: [holder('hosted-builder'), holder('replacement')], audit: [] };
  assert.equal(activity.tally('build'), null);
  assert.deepEqual(activity.tally('build', 'hosted-builder').segments, [['shell', 1]]);
  assert.deepEqual(activity.tally('build', 'replacement').segments, [['read', 1]]);
  assert.equal(activity.tally('audit'), null);
});

test('live stations read role holders and replay keeps the actors in recorded work', () => {
  const page = Object.create(WorkThroughPage.prototype);
  page.run = { mode: 'live' };
  page.tools = new StationTools();
  page.tools.stations = { build: [{ actor_id: 'new-builder', hosted: true }], audit: [] };
  page.tools.receive([], [turn('new', { shell: 4 }, 'new-builder')], false);
  page.seats = new Map([['build', new Map([['old-builder', 10]])],
    ['audit', new Map([['past-reviewer', 20]])]]);
  page.members = new Map([['new-builder', { name: 'Current builder' }]]);
  assert.deepEqual(page.stationPeople('build'), ['new-builder']);
  assert.deepEqual(page.stationPeople('audit'), []);
  assert.equal(page.stationFor('new-builder'), 'build');
  assert.equal(page.stationFor('old-builder'), 'asks');
  assert.equal(page.stationTally('build').detail, '4 tool calls last turn · 4 shell');
  page.run.mode = 'replay';
  assert.deepEqual(page.stationPeople('build'), ['old-builder']);
  assert.deepEqual(page.stationPeople('audit'), ['past-reviewer']);
  assert.equal(page.stationFor('new-builder'), 'asks');
  assert.equal(page.stationTally('build'), null);
  page.selected = { kind: 'tools', id: 'build' };
  page.canvas = {};
  page.detail = {};
  page.showDetail();
  assert.equal(page.detail.textContent, 'Build');
  assert.equal(page.canvas.title, undefined);
});

test('live activity always lands on a drawn station for Intake and Operate holders', () => {
  const page = Object.create(WorkThroughPage.prototype);
  page.run = { mode: 'live' };
  page.seats = new Map();
  const intake = [{ actor_id: 'intake-agent', hosted: true }];
  page.tools = { stations: {
    intake, operate: [{ actor_id: 'operator', hosted: true }], triage: intake, filing: intake,
  } };
  assert.equal(page.stationFor('intake-agent'), 'triage');
  assert.equal(page.stationFor('operator'), 'asks');
});
