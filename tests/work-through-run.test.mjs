import { WorkThroughPage } from '../web/work-through.mjs';
import { StationTools } from '../web/work-through-tools.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { arcPoint, WorkRun } from '../web/work-through-run.mjs';

const event = (id, kind, ms, details = {}) => ({ id, kind, ms, items: [225], ...details });

test('replay follows recorded moves at four times speed and gathers the approved item once', () => {
  const run = new WorkRun();
  const events = [
    event('file', 'filed', 0, { section: 'later' }),
    event('place', 'moved', 3600000),
    event('build', 'build', 3600010, { piece_id: 'p-225' }),
    event('hold', 'review', 3600020, { outcome: 'held' }),
    event('again', 'build', 3600020),
    event('approve', 'review', 3600060, { outcome: 'approved' }),
    event('wait', 'wait', 3600060),
    event('release', 'release', 3600070, { release: 202 }),
  ];
  run.setSnapshot([], 202);
  run.receive(events.slice(0, 4), true, 0);
  run.advance(0, false);
  assert.equal(run.active, null);
  run.receive(events.slice(4), false, 0);
  run.receive([events.at(-1)], false, 0);

  const paths = [];
  let heldWhileBuilding = false;
  let waitContainedItem = false;
  let last;
  let time = 0;
  for (; time < 5000 && run.mode === 'replay'; time += 10) {
    run.advance(time, false);
    if (run.active && run.active !== last) {
      last = run.active;
      paths.push([last.from, last.to, last.duration]);
    }
    const item = run.positions.get(225);
    if (item?.at === 'build' || item?.at === 'preview' || item?.at === 'audit') {
      assert.equal(item.pieceId, 'p-225');
    }
    heldWhileBuilding ||= item?.at === 'build' && item.held;
    waitContainedItem ||= item?.at === 'wait';
  }
  assert.deepEqual(paths, [
    ['filing', 'later', 180], ['later', 'next', 180], ['next', 'build', 180],
    ['build', 'preview', 180], ['preview', 'audit', 180], ['audit', 'build', 180],
    ['build', 'preview', 180], ['preview', 'audit', 180], ['audit', 'wait', 180],
    ['wait', 'wait', 120], ['wait', 'live', 180],
  ]);
  assert.equal(run.mode, 'live');
  assert.ok(time < 2600, 'the hour of idle time contributes less than 300 ms');
  assert.ok(heldWhileBuilding && waitContainedItem);
  assert.equal(run.positions.has(225), false);
  assert.equal(run.release, 202);
  assert.equal(run.flash?.at, 'live');
});

test('Pause and document suspension hold the animation clock', () => {
  const run = new WorkRun();
  run.receive([event('first', 'filed', 10, { section: 'later' })], false, 0);
  run.advance(0, false);
  run.advance(40, false);
  assert.equal(run.active.elapsed, 40);
  run.choose('pause');
  run.advance(8000, false);
  assert.equal(run.active.elapsed, 40);
  run.choose('pause');
  run.advance(9000, false);
  assert.equal(run.active.elapsed, 40);
  run.suspend();
  run.advance(50000, false);
  assert.equal(run.active.elapsed, 40);
  run.advance(50020, false);
  assert.equal(run.active.elapsed, 60);
  run.choose('live');
  run.advance(50040, false);
  assert.equal(run.mode, 'live');
  assert.equal(run.active, null);
  assert.equal(run.positions.get(225).at, 'later');
  run.receive([event('while-hidden', 'moved', 50)], false, 75);
  run.advance(50060, false);
  assert.equal(run.active, null);
  assert.equal(run.positions.get(225).at, 'next');
  run.receive([event('visible', 'build', 100)], false, 75);
  run.advance(50080, false);
  assert.equal(run.active.duration, 720);
  assert.deepEqual([run.active.from, run.active.to], ['next', 'build']);
});

test('the ease reaches both ends and lifts the midpoint by 40 to 90 pixels', () => {
  const from = { x: 0, y: 100 };
  const to = { x: 600, y: 100 };
  assert.deepEqual(arcPoint(from, to, 0), from);
  assert.deepEqual(arcPoint(from, to, 1), to);
  assert.deepEqual(arcPoint(from, to, .5), { x: 300, y: 10 });
  assert.deepEqual(arcPoint(from, { x: 20, y: 100 }, .5), { x: 10, y: 60 });
});

test('Live uses the queue order and numbers already present before the replay window', () => {
  const run = new WorkRun();
  run.setSnapshot([], 202, { later: [22], next: [19, 17] });
  run.receive([event('file', 'filed', 0, { section: 'later' })], false, 0);
  run.choose('live');
  run.advance(0, false);
  assert.deepEqual([...run.positions].map(([n, place]) => [n, place.at]), [
    [22, 'later'], [19, 'next'], [17, 'next'],
  ]);
});

test('a snapshot waits for the event page that includes its Build start', () => {
  const run = new WorkRun();
  const queued = { later: [], next: [225] };
  const building = [{ items: [225], stage: { stage_id: 'build' } }];
  run.setSnapshot([], 202, queued, '41:99');
  run.receive([], false, 0, '41:99');
  run.choose('live');
  run.advance(0, false);

  run.setSnapshot(building, 202, { later: [], next: [] }, '42:100');
  run.receive([], false, 0, '41:99');
  run.advance(8, false);
  assert.equal(run.positions.get(225).at, 'next');

  run.receive([event('build', 'build', 100)], false, 0, '42:100');
  run.advance(16, false);
  assert.deepEqual([run.active.from, run.active.to, run.active.duration], ['next', 'build', 720]);

  run.setSnapshot([], 202, queued, '41:99');
  for (let now = 32; now <= 752; now += 16) run.advance(now, false);
  assert.equal(run.active, null);
  assert.equal(run.positions.get(225).at, 'build');
});

test('addressed messages arrive as pulses and untimed live pages use the visible interval', () => {
  const run = new WorkRun(actor => actor);
  run.receive([], false, 0);
  run.choose('live');
  run.advance(0, false);

  const message = { id: 'letter', kind: 'message', ms: 10, addressees: ['builder', 'auditor'], items: [] };
  run.receive([message, { ...message, id: 'unaddressed', addressees: [] }], false, 0);
  run.advance(10, false);
  assert.equal(run.active?.writing, message);
  const end = 10 + run.active.duration;
  for (let now = 20; now <= end && run.active; now += 10) run.advance(now, false);
  assert.equal(run.active, null);
  assert.deepEqual([...run.messagePulses.keys()], ['builder', 'auditor']);

  const page = { id: 'page', kind: 'page', ms: null, items: [] };
  run.receive([page], false, 100, undefined, false);
  run.advance(1000, false);
  assert.equal(run.active, null, 'the first poll after being hidden settles untimed pages without animation');
  assert.deepEqual(run.shelves.notebook, ['page']);
  const newer = { ...page, id: 'newer' };
  run.receive([newer], false, 100, undefined, true);
  run.advance(1010, false);
  assert.equal(run.active.writing, newer);
});

test('each shelf keeps its newest 24 records through catch-up and replay', () => {
  const run = new WorkRun();
  const records = [];
  for (let index = 0; index < 26; ++index) {
    records.push({ id: 'dossier' + index, kind: 'dossier', by: 'builder', ms: index, items: [] });
    records.push({ id: 'page' + index, kind: 'page', ms: null, items: [] });
  }
  run.receive(records, false, 0);
  run.choose('live');
  run.advance(0, false);
  assert.equal(run.shelves.dossiers.length, 24);
  assert.equal(run.shelves.notebook.length, 24);
  assert.deepEqual([run.shelves.dossiers[0], run.shelves.notebook[0]], ['dossier2', 'page2']);
  assert.deepEqual([run.shelves.dossiers.at(-1), run.shelves.notebook.at(-1)], ['dossier25', 'page25']);
  run.choose('replay');
  assert.deepEqual(run.shelves, { dossiers: [], notebook: [] });
  run.advance(80, true);
  assert.deepEqual([run.shelves.dossiers.at(-1), run.shelves.notebook.at(-1)], ['dossier25', 'page25']);
});

test('writing keeps its departure, arrival and pulse stations when seats change', () => {
  let recipientStation = 'filing';
  let authorStation = 'preview';
  const run = new WorkRun(actor => actor === 'recipient' ? recipientStation : authorStation);
  run.receive([], false, 0);
  run.choose('live');
  run.advance(0, false);

  const message = { id: 'first', kind: 'message', ms: 10, addressees: ['recipient'], items: [] };
  run.receive([message], false, 0);
  run.advance(10, false);
  assert.deepEqual(run.active?.destinations, ['filing']);
  recipientStation = 'build';
  run.advance(26, false);
  assert.deepEqual(run.active.destinations, ['filing']);
  for (let now = 44; now <= 494 && run.active; now += 18) run.advance(now, false);
  assert.equal(run.active, null);
  assert.deepEqual([...run.messagePulses.keys()], ['filing']);

  recipientStation = 'asks';
  run.advance(502, false);
  assert.deepEqual([...run.messagePulses.keys()], ['filing']);
  recipientStation = 'build';

  const dossier = { id: 'dossier', kind: 'dossier', by: 'author', ms: 500, items: [] };
  run.receive([dossier, { ...message, id: 'second', ms: 510 }], false, 0);
  run.advance(510, false);
  assert.equal(run.active?.from, 'preview');
  authorStation = 'audit';
  run.advance(526, false);
  assert.equal(run.active.from, 'preview');
  for (let now = 544; now <= 1012 && run.active?.writing === dossier; now += 18) run.advance(now, false);
  assert.deepEqual(run.active?.destinations, ['build']);
});

test('the run counts displayed writing and distinct work without double-counting cursor pages', () => {
  const run = new WorkRun();
  const letter = { id: 'unaddressed', kind: 'message', ms: 5, addressees: [], items: [750] };
  const records = [
    letter, event('file', 'filed', 10, { section: 'next' }), event('build', 'build', 20),
    event('hold', 'review', 30, { outcome: 'held' }),
    { id: 'dossier', kind: 'dossier', by: 'builder', ms: 40, items: [] },
    { id: 'page', kind: 'page', ms: null, items: [] },
    event('release', 'release', 50, { release: 203 }),
  ];
  run.receive(records, false, 0);
  run.receive([letter], false, 0);
  run.advance(0, true);
  assert.deepEqual(run.totals, { message: 1, dossier: 1, page: 1, release: 1 });
  assert.deepEqual([...run.itemNumbers], [225]);
  assert.equal(run.holdCounts.get(225), 1);
  assert.equal(run.records.get('page').kind, 'page');
  assert.equal(run.active, null);
  assert.equal(run.releaseDepth, 1);
  run.choose('replay');
  assert.deepEqual(run.totals, { message: 0, dossier: 0, page: 0, release: 0 });
  run.advance(80, true);
  assert.equal(run.totals.message, 1);
});

test('replay keeps the lane of each Build entry and live can show an unchanged stage with a new lane', () => {
  const run = new WorkRun();
  const first = { id: 'build-one', kind: 'build', ms: 1, items: [7], piece_id: 'p1', lane_actor_id: 'coder' };
  run.receive([first], false, 0, 1);
  run.advance(0, true);
  assert.equal(run.positions.get(7).laneActor, 'coder');
  run.setSnapshot([{ id: 'p1', items: [7], stage: { stage_id: 'build' } }], null, null, 1,
    new Map([['p1', { actor_id: 'relief-coder' }]]));
  run.advance(1, true);
  assert.equal(run.positions.get(7).laneActor, 'relief-coder');
  assert.equal(run.records.get('build-one').lane_actor_id, 'coder');

  const rounds = new WorkRun();
  rounds.receive([first, { ...first, id: 'build-two', ms: 2, lane_actor_id: 'relief-coder' }], false, 0, 2);
  rounds.advance(0, true);
  assert.equal(rounds.positions.get(7).laneActor, 'relief-coder');
  assert.equal(rounds.records.get('build-one').lane_actor_id, 'coder');
});

test('starting the same item on a different piece replaces the replay credit', () => {
  const run = new WorkRun();
  run.receive([
    { id: 'first', kind: 'build', ms: 1, items: [7], piece_id: 'p1', lane_actor_id: 'coder' },
    { id: 'second', kind: 'build', ms: 2, items: [7], piece_id: 'p2', by: 'coordinator' },
  ], false, 0, 1);
  run.advance(0, true);
  assert.deepEqual(run.positions.get(7), { at: 'build', held: false, pieceId: 'p2', laneActor: 'coordinator' });
});

test('live Build seating changes on a handoff without rewriting replay seats', () => {
  const page = {
    openLanes: new Map([['p1', { piece_id: 'p1', stage_id: 'build', actor_id: 'relief-coder' }]]),
    pieceSeats: new Map(), seats: new Map(),
    run: { mode: 'replay', positions: new Map([[7, { at: 'build', laneActor: 'coder' }]]) },
  };
  const show = () => Array.from(WorkThroughPage.prototype.visibleBuildSeats.call(page).keys());
  assert.deepEqual(show(), ['coder']);
  page.run.mode = 'live';
  assert.deepEqual(show(), ['relief-coder']);
  page.openLanes.clear();
  assert.deepEqual(show(), []);
});

test('Build tool credit follows the current lane when it differs from the role roster', () => {
  const page = Object.create(WorkThroughPage.prototype);
  page.run = { mode: 'live' };
  page.openLanes = new Map([['p1', { piece_id: 'p1', stage_id: 'build', actor_id: 'coder' }]]);
  page.pieceSeats = new Map();
  page.members = new Map();
  page.tools = new StationTools();
  page.tools.stations = {
    build: [{ actor_id: 'coder', hosted: false }],
    audit: [{ actor_id: 'relief-coder', hosted: true }],
  };
  page.tools.receive([
    { by: 'tony', writer_id: 'coder' },
    { by: 'tony', writer_id: 'extra-coder' },
  ], [{ by: 'relief-coder', kinds: { read: 2 } }], false);

  assert.match(page.stationTally('build')?.detail ?? '', /^1 Theseus command\b/);
  page.openLanes.get('p1').actor_id = 'relief-coder';
  assert.equal(page.stationTally('build')?.detail, '2 tool calls last turn · 2 reads');
  assert.equal(page.stationTally('build', 'coder'), null);
  page.openLanes.set('p2', { piece_id: 'p2', stage_id: 'build', actor_id: 'extra-coder' });
  assert.equal(page.stationTally('build'), null);
  assert.match(page.stationTally('build', 'extra-coder')?.detail ?? '', /^1 Theseus command\b/);
  assert.equal(page.stationTally('audit')?.detail, '2 tool calls last turn · 2 reads');
  page.members.set('new-coder', { name: 'New coder' });
  page.openLanes.get('p2').actor_id = 'new-coder';
  assert.ok(page.stationPeople('build').includes('new-coder'));
  assert.equal(page.stationTally('build', 'new-coder'), null);
});

test('a former lane holder cannot route sparks to Build through its retained role', () => {
  const page = Object.create(WorkThroughPage.prototype);
  page.run = { mode: 'live' };
  page.openLanes = new Map([['p1', { piece_id: 'p1', stage_id: 'build', actor_id: 'coder' }]]);
  page.pieceSeats = new Map();
  page.seats = new Map([['build', new Map([['coder', 10]])]]);
  page.tools = new StationTools();
  const holder = { actor_id: 'coder', hosted: false };
  page.tools.stations = { build: [holder], audit: [] };
  page.tools.receive([{ by: 'coder' }], [], true);
  page.tools.advance(0);
  const spark = page.tools.sparks[0];

  assert.equal(page.stationFor(spark.by), 'build');
  page.openLanes.get('p1').actor_id = 'relief-coder';
  assert.deepEqual(page.stationPeople('build'), ['relief-coder']);
  assert.equal(page.stationFor('relief-coder'), 'build');
  assert.equal(page.stationFor(spark.by), 'asks');
  page.tools.stations.audit.push(holder);
  assert.equal(page.stationFor(spark.by), 'audit');
  page.openLanes = null;
  assert.equal(page.stationFor(spark.by), 'build');
});


test('an unbound second Build round credits its writer', () => {
  const run = new WorkRun();
  run.receive([
    { id: 'round-1', kind: 'build', ms: 1, items: [7], piece_id: 'p1', by: 'alice' },
    { id: 'round-2', kind: 'build', ms: 2, items: [7], piece_id: 'p1', by: 'tony', writer_id: 'bob' },
  ], false, 0, 1);
  run.advance(0, true);
  assert.equal(run.positions.get(7).laneActor, 'bob');
});

test('a person at a lane keeps the reader’s choice and has a neutral default', () => {
  const page = Object.create(WorkThroughPage.prototype);
  page.members = new Map([['reader-fixture', { name: 'Fixture Person', kind: 'human' }]]);
  page.choices = new Map();
  const theme = { palette: ['green', 'blue', 'indigo', 'violet', 'rose', 'peach', 'cyan', 'olive'], human: 'neutral' };
  assert.deepEqual(page.seat('reader-fixture', theme), { name: 'Fixture Person', color: 'neutral' });
  page.choices.set('reader-fixture', 'rose');
  assert.deepEqual(page.seat('reader-fixture', theme), { name: 'Fixture Person', color: 'rose' });
});
