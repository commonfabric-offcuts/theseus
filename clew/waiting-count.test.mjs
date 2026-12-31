import test from 'node:test';
import assert from 'node:assert/strict';
import { waitingCount } from './src/waiting-count.mjs';

function setup() {
  const seen = [], reads = [], life = new AbortController();
  const count = waitingCount(life.signal, options => {
    const request = Promise.withResolvers();
    reads.push({ ...request, ...options });
    return request.promise;
  }, value => seen.push(value));
  return { ...count, seen, reads, life };
}

test('an answer refreshes the global count without decrementing the value that Live just showed', async () => {
  const { refresh, panelRead, reads, seen } = setup();
  panelRead()(3);
  panelRead()(2);
  const first = refresh('foreground');
  assert.equal(reads[0].readClass, 'foreground');
  reads[0].resolve(2);
  await first;
  assert.deepEqual(seen, [3, 2, 2]);
});

test('an old panel, passive count or previous answer cannot restore a larger count', async () => {
  const { refresh, panelRead, reads, seen } = setup();
  const passive = refresh();
  const panel = panelRead();
  const first = refresh('foreground');
  const second = refresh('foreground');
  assert.deepEqual(reads.map(r => [r.readClass, r.signal.aborted]),
    [['background', true], ['foreground', true], ['foreground', false]]);
  reads[2].resolve(1);
  await second;
  panel(3);
  reads[0].resolve(3);
  reads[1].resolve(2);
  await Promise.all([first, passive]);
  assert.deepEqual(seen, [1]);
});

test('passive arrivals cannot cancel an answer read and coalesce into one later background count', async () => {
  const { refresh, panelRead, reads, seen, life } = setup();
  const saved = refresh('foreground');
  await refresh();
  panelRead()(3);
  await refresh();
  assert.equal(reads.length, 1);
  assert.equal(reads[0].whileBusy, undefined);
  reads[0].resolve(2);
  await saved;
  assert.deepEqual(seen, [2]);
  assert.equal(reads[1].readClass, 'background');
  life.abort();
  assert.equal(reads[1].whileBusy(), false);
  reads[1].resolve(3);
  await Promise.resolve();
  assert.deepEqual(seen, [2]);
});

test('a refused foreground count yields to one fresh background count', async () => {
  const { refresh, panelRead, reads, seen } = setup();
  const saved = refresh('foreground');
  panelRead()(3);
  assert.equal(reads[0].whileBusy, undefined);
  reads[0].reject(Error('busy'));
  await saved;
  assert.equal(reads.length, 2);
  assert.equal(reads[1].readClass, 'background');
  reads[1].resolve(2);
  await Promise.resolve();
  assert.deepEqual(seen, [2]);
});
