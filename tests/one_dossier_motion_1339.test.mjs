import assert from 'node:assert/strict';
import test from 'node:test';
import { afterPaint, holdAfterPaint, swipeLanding } from '../web/after-paint.mjs';
import { OneDossierQueue, OneDossierWorkflow } from '../web/one-dossier-workflow.mjs';
import { OutlineRail } from '../web/outline-rail.mjs';
import { ThingsRail } from '../web/things-rail.mjs';
import { ArchiveShelf } from '../web/archive-shelf.mjs';

function swipe({ warm = true, next = true } = {}) {
  const saving = Promise.withResolvers(), landing = Promise.withResolvers();
  const calls = [];
  let undo, selection = 0;
  const view = {
    root: 'old', enabled: true, lastMessage: () => 'shown',
    rows: () => (next ? ['old', 'new'] : ['old']).map(root_id => ({ root_id, unread: 1, unread_through: 2 })),
    open(root) { ++selection; calls.push('open ' + root); this.root = root; return true; },
    clear() { this.root = null; calls.push('caught up'); },
    preload() { calls.push('preload'); },
  };
  const flow = new OneDossierWorkflow({
    view, topic: 't', queue: new OneDossierQueue(), preloaded: () => warm,
    sameSelection() {
      const captured = selection;
      return () => captured === selection;
    },
    clearNew(root, through) { calls.push('clear ' + root + ' ' + through); return saving.promise; },
    leaving(root) { calls.push('fly ' + root); return landing.promise; },
    arrived() { calls.push('fade ' + view.root); },
    undo(restore, ready) {
      undo = () => ready() ? restore() : false;
      return Object.assign(undo, { discard() { calls.push('discard'); } });
    },
    onChange() { calls.push('changed'); }, failed(error) { calls.push(error.message); },
  });
  const section = { style: { visibility: '' } };
  const done = flow.putAway({ departure: { swipe: section } });
  return { flow, calls, saving, landing, view, section, done, undo };
}

test('the resident center opens at lift and a delayed receipt cannot keep the copy in flight', async () => {
  const { calls, saving, landing, flow, done } = swipe();
  assert.deepEqual(calls, ['clear old shown', 'open new', 'fade new', 'fly old']);
  flow.changed();
  assert.equal(calls.length, 4);
  landing.resolve(true);
  await landing.promise;
  assert.ok(!flow.flight);
  assert.equal(flow.pending, true);
  assert.equal(flow.queue.putAwayByTopic.size, 0);
  saving.resolve(2);
  assert.equal(await done, true);
  assert.equal(flow.queue.putAwayByTopic.get('t').get('old'), 2);
  assert.equal(calls.filter(value => value.startsWith('fly')).length, 1);
});

for (const next of [true, false]) {
  test('a cold swipe leaves immediately and waits until landing for ' + (next ? 'the next dossier' : 'Caught up'), async () => {
    const { calls, saving, landing, section, done } = swipe({ warm: false, next });
    assert.equal(section.style.visibility, 'hidden');
    saving.resolve(2);
    await saving.promise;
    await Promise.resolve();
    assert.deepEqual(calls, ['clear old shown', 'fly old']);
    landing.resolve(true);
    assert.equal(await done, true);
    assert.equal(section.style.visibility, '');
    assert.deepEqual(calls.slice(2), next ? ['open new', 'fade new'] : ['caught up']);
  });
}

test('a refused clear rolls back after cancellation and releases the pending Undo', async () => {
  const { calls, saving, landing, done, flow, view } = swipe();
  saving.reject(Error('clear refused'));
  await Promise.resolve();
  assert.equal(view.root, 'new');
  landing.resolve(false);
  assert.equal(await done, false);
  assert.deepEqual(calls.slice(4), ['discard', 'open old', 'clear refused']);
  assert.equal(view.root, 'old');
  assert.equal(flow.queue.putAwayByTopic.size, 0);
  assert.equal(flow.pending, false);
});

test('a pinned One dossier path does not measure or retarget during a resize', () => {
  const flights = new Map([['old', { fixed: true, dock: () => assert.fail('remeasured Dock') }]]);
  ArchiveShelf.prototype.retarget.call({ flights });
});

test('a landing releases the deferred reads and writes together and respects cancellation', async () => {
  const tasks = [], calls = [];
  const win = { requestAnimationFrame: cb => tasks.push(cb), setTimeout: cb => tasks.push(cb) };
  const landing = Promise.withResolvers();
  const defer = id => afterPaint(win, () => {
    calls.push('read ' + id);
    return () => calls.push('write ' + id);
  });
  defer(1);
  holdAfterPaint(win, landing.promise);
  const cancel = defer(2);
  defer(3);
  while (tasks.length) tasks.shift()();
  cancel();
  assert.deepEqual(calls, []);
  landing.resolve(false);
  await landing.promise;
  assert.deepEqual(calls, ['read 1', 'read 3', 'write 1', 'write 3']);
});

test('Undo at lift belongs to the final departing dossier, even before the clear response', async () => {
  const { calls, saving, landing, done, flow, section, undo, view } = swipe({ next: false });
  assert.equal(undo(), false);
  saving.resolve(2);
  landing.resolve(true);
  assert.equal(await done, true);
  assert.equal(view.root, 'old');
  assert.equal(section.style.visibility, '');
  assert.equal(flow.queue.putAwayByTopic.size, 0);
  assert.deepEqual(calls, ['clear old shown', 'fly old', 'open old']);
});

for (const action of ['Feed', 'new selection', 'dispose']) {
  test('a cold swipe releases the outgoing section on ' + action + ' while the clear is pending', async () => {
    const { flow, saving, landing, view, section, done } = swipe({ warm: false });
    assert.equal(flow.hiddenSource, section);
    if (action === 'dispose') flow.dispose();
    else {
      if (action === 'Feed') view.enabled = false;
      else view.root = 'picked';
      flow.changed();
    }
    assert.equal(section.style.visibility, '');
    assert.equal(flow.hiddenSource, null);
    landing.resolve(false);
    saving.resolve(2);
    assert.equal(await done, true);
    assert.equal(view.root, action === 'new selection' ? 'picked' : 'old');
  });
}

for (const warm of [true, false]) {
  test('reopening the outgoing dossier supersedes a pending ' + (warm ? 'warm' : 'cold') + ' swipe', async () => {
    const { flow, view, calls, saving, landing, done, section } = swipe({ warm });
    view.open('old');
    landing.resolve(true);
    saving.resolve(2);
    assert.equal(await done, true);
    assert.equal(view.root, 'old');
    assert.equal(calls.at(-1), 'open old');
    assert.equal(section.style.visibility, '');
    assert.equal(flow.queue.putAwayByTopic.get('t').get('old'), 2);
  });
}

for (const superseded of [false, true]) {
  test('a rail read that finishes in flight ' + (superseded ? 'drops a superseded result' : 'paints at landing'), async () => {
    const win = {}, reads = Promise.withResolvers(), landing = Promise.withResolvers(), painted = [];
    const rail = Object.assign(Object.create(ThingsRail.prototype), {
      doc: { defaultView: win }, serial: 0,
      handles: { topic: { id: 'trail' }, view: async () => ({ linked: [] }) }, readingVisible: () => false,
      host: { getAttribute: () => null }, holder: { removeAttribute() {} },
      topicPlace: () => ({ id: 'trail' }), readNotebook: async () => null,
      readPipeline: async () => null, readPlace: () => reads.promise, paint: data => painted.push(data.topicId), paintReadStatus() {},
    });
    const loaded = rail.load();
    holdAfterPaint(win, landing.promise);
    reads.resolve({ messages: [], images: [] });
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(painted, []);
    if (superseded) ++rail.serial;
    landing.resolve();
    assert.equal(await loaded, true);
    assert.deepEqual(painted, superseded ? [] : ['trail']);
  });
}

test('the Outline waits before learning an order that could repaint, and rechecks the current page', async () => {
  const win = {}, landing = Promise.withResolvers(), calls = [];
  const rail = Object.assign(Object.create(OutlineRail.prototype), {
    doc: { defaultView: win }, run: 1, handles: {},
    dossiers: { states: new Map() }, notebookStars: { states: new Map() }, imageStars: { states: new Map() },
    pages: { get order() { calls.push('order'); return null; } },
    paint: () => calls.push('paint'),
  });
  holdAfterPaint(win, landing.promise);
  const loaded = rail.load(new Set());
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(calls, []);
  ++rail.run;
  landing.resolve();
  assert.equal(await loaded, true);
  assert.deepEqual(calls, []);
});

test('cancelling after the release paint cannot launch the stale copy', () => {
  const frames = [], tasks = [], calls = [];
  const win = { innerWidth: 1000, innerHeight: 700,
    requestAnimationFrame: run => frames.push(run), setTimeout: run => tasks.push(run) };
  const shelf = Object.assign(Object.create(ArchiveShelf.prototype), {
    doc: { defaultView: win, body: { append: () => calls.push('shown') } },
    flights: new Map(), returnFlights: new Map(),
  });
  const ghost = { style: {}, classList: { add() {} }, setAttribute() {},
    animate: () => assert.fail('cancelled copy started'), remove: () => calls.push('removed') };
  const departure = { ghost, swipe: {}, rect: { left: 10, top: 20, width: 200, height: 100 } };
  assert.equal(shelf.fly(departure, 'old', null, arrived => calls.push(arrived), { dock: () => false }), true);
  assert.deepEqual(calls, ['shown']);
  frames.shift()();
  shelf.cancelFlights();
  tasks.shift()();
  assert.deepEqual(calls, ['shown', 'removed', false]);
  assert.equal(shelf.flights.size, 0);
});

test('overlapping Archive flights release only the latest deferred work after both land', async () => {
  const flow = new OneDossierWorkflow({}), win = {};
  const first = Promise.withResolvers(), second = Promise.withResolvers(), jobs = [];
  for (const flight of [first, second]) {
    holdAfterPaint(win, flight.promise);
    flow.holdFlight(flight.promise);
    assert.equal(flow.defer('refresh', () => jobs.push(flight)), true);
  }
  const pending = flow.flight;
  second.resolve();
  await Promise.resolve();
  assert.deepEqual(jobs, []);
  assert.ok(swipeLanding(win));
  first.resolve();
  await pending;
  assert.deepEqual(jobs, [second]);
  assert.equal(swipeLanding(win), undefined);
  assert.equal(flow.defer('refresh', assert.fail), false);
});
