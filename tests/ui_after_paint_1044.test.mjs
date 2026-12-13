import assert from 'node:assert/strict';
import test from 'node:test';
import { afterPaint } from '../web/after-paint.mjs';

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
