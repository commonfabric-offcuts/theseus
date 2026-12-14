import assert from 'node:assert/strict';
import test from 'node:test';
import { afterPaint } from '../web/after-paint.mjs';
import { KeyTree } from '../web/key-tree.mjs';
import { OpenDossiers } from '../web/open-dossiers.mjs';

function clock() {
  const frames = new Map(), tasks = new Map();
  let sequence = 0;
  const queue = work => callback => {
    const id = ++sequence;
    work.set(id, callback);
    return id;
  };
  const flush = work => {
    const callbacks = [...work.values()];
    work.clear();
    callbacks.forEach(callback => callback());
  };
  return {
    win: { requestAnimationFrame: queue(frames), cancelAnimationFrame: id => frames.delete(id),
      setTimeout: queue(tasks), clearTimeout: id => tasks.delete(id) },
    frames, tasks, paint: () => flush(frames), runTasks: () => flush(tasks),
  };
}

test('1044 reads the painted frame before applying deferred writes', () => {
  const time = clock(), calls = [];
  afterPaint(time.win, () => {
    calls.push('read first');
    return () => calls.push('write first');
  });
  afterPaint(time.win, () => {
    calls.push('read second');
    return () => calls.push('write second');
  });
  assert.equal(time.frames.size, 1);
  time.paint();
  assert.deepEqual(calls, []);
  time.runTasks();
  assert.deepEqual(calls, ['read first', 'read second', 'write first', 'write second']);
});

test('1044 cancelling a frame, a task or a measured write leaves other jobs intact', () => {
  const time = clock(), calls = [];
  afterPaint(time.win, () => assert.fail('cancelled frame read'))();
  assert.equal(time.frames.size, 0);
  const cancelTask = afterPaint(time.win, () => assert.fail('cancelled task read'));
  time.paint();
  assert.equal(time.tasks.size, 1);
  cancelTask();
  assert.equal(time.tasks.size, 0);

  const cancelWrite = afterPaint(time.win, () => {
    calls.push('read cancelled job');
    return () => assert.fail('cancelled write');
  });
  afterPaint(time.win, () => {
    cancelWrite();
    return () => calls.push('write remaining job');
  });
  time.paint();
  time.runTasks();
  assert.deepEqual(calls, ['read cancelled job', 'write remaining job']);
});

test('1044 a cue that gives its focus to a dossier keeps the new Tab stop', () => {
  const time = clock();
  const cue = { isConnected: true }, dossier = { isConnected: true };
  const doc = { defaultView: time.win, activeElement: cue };
  const applied = [];
  const tree = Object.assign(Object.create(KeyTree.prototype), {
    doc, current: cue, currentKey: 'cue',
    measure() {
      return { before: this.current, key: this.currentKey, focused: doc.activeElement, place: { el: this.current } };
    },
    refresh({ place }) { applied.push(place.el); },
  });
  afterPaint(time.win, () => () => {
    doc.activeElement = dossier;
    tree.current = dossier;
    tree.currentKey = 'dossier';
  });
  tree.soon();
  time.paint();
  time.runTasks();
  assert.deepEqual(applied, []);
  assert.equal(tree.currentKey, 'dossier');

  time.paint();
  time.runTasks();
  assert.deepEqual(applied, [dossier]);
});

test('1044 work queued after the frame waits for its own paint', () => {
  const time = clock(), calls = [];
  const cancel = afterPaint(time.win, () => assert.fail('cancelled sealed batch'));
  time.paint();
  afterPaint(time.win, () => { calls.push('read the later frame'); });
  cancel();
  assert.equal(time.tasks.size, 0);
  time.runTasks();
  assert.deepEqual(calls, []);
  time.paint();
  time.runTasks();
  assert.deepEqual(calls, ['read the later frame']);
});

test('1044 takes the Dock loading hold before batch writes and a fresh hold for the response', async () => {
  const time = clock(), calls = [];
  const reply = Promise.withResolvers();
  const list = {};
  const dock = Object.assign(Object.create(OpenDossiers.prototype), {
    win: time.win,
    doc: { visibilityState: 'visible' },
    popup: { open: false },
    rail: {
      visible() { calls.push('visibility'); return true; },
      part: { details: { open: true } },
      list: { list, box: { contains: node => node === list }, words: '', more: { hidden: true } },
    },
    unfiltered: { dirty: true, items: new Map(), cursor: null },
    archiveFolds: new Map(),
    count: 1,
    countAt: 1,
    readCurrent: () => true,
    read() { calls.push('request'); return reply.promise; },
    holdScroll({ includeRail = this.rail.visible() } = {}) {
      assert.equal(includeRail, true);
      const hold = { discardMovedPorts() {} };
      calls.push(hold);
      return hold;
    },
    paint(hold = this.holdScroll()) { calls.push(['paint', hold]); },
    setCount(_count, _at, hold) { this.paint(hold); },
  });
  afterPaint(time.win, () => () => calls.push('earlier write'));
  dock.shown({ deferVisibility: true });
  time.paint();
  time.runTasks();
  const loadingHold = calls[1];
  assert.deepEqual(calls, ['visibility', loadingHold, 'earlier write', ['paint', loadingHold], 'request']);

  const loading = dock.unfiltered.loading;
  reply.resolve({ counts: { open: 1 }, items: [{ root_id: 'one' }], next_cursor: null, commit_seq: 2 });
  await loading;
  assert.equal(calls[5], 'visibility');
  assert.notEqual(calls[6], loadingHold);
  assert.deepEqual(calls[7], ['paint', calls[6]]);
});

test('1044 a Dock loading hold yields to an earlier keyboard scroll', () => {
  const dock = Object.create(OpenDossiers.prototype);
  const row = {
    getClientRects: () => [{}],
    getBoundingClientRect: () => {
      const top = 70 - port.scrollTop;
      return { top, bottom: top + 20, height: 20 };
    },
  };
  const port = {
    scrollTop: 20, clientTop: 0, clientHeight: 100, isConnected: true,
    ownerDocument: { defaultView: { innerHeight: 100 } },
    closest: () => null, querySelectorAll: () => [row],
    getClientRects: () => [{}], getBoundingClientRect: () => ({ top: 0, bottom: 100 }),
    contains: candidate => candidate === row,
  };
  dock.rail = { visible: () => true, list: { box: port } };
  const first = dock.holdScroll({ guardScroll: true });
  port.scrollTop = 60;
  first.discardMovedPorts();
  first.restore();
  assert.equal(port.scrollTop, 60, 'an earlier write retains its scroll');
  const second = dock.holdScroll({ guardScroll: true });
  second.discardMovedPorts();
  port.scrollTop = 50;
  second.restore();
  assert.equal(port.scrollTop, 60, 'the loading paint itself still receives scroll compensation');
});
