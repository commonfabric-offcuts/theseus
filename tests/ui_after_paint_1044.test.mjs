import assert from 'node:assert/strict';
import test from 'node:test';
import { afterPaint } from '../web/after-paint.mjs';
import { KeyTree } from '../web/key-tree.mjs';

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
