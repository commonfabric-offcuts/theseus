import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as settle } from 'node:timers/promises';
import { Api } from '../web/api.mjs';
import { refreshQueue } from './src/refresh.mjs';

const busy = { error: { code: 'DATABASE_BUSY' } };
const refused = Object.assign(Error('Busy'), { details: { error: { code: 'SERVER_BUSY' } } });

test('both owners share one retry clock and rotate after each refused dispatch', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const queue = refreshQueue(new Api('fixture'));
  const topic = new AbortController(), list = new AbortController();
  const calls = [], warnings = [];
  let available = false;
  const one = queue.owner(topic.signal, () => warnings.push('topic')).options.readTurn(async () => {
    calls.push('topic');
    if (!available) throw refused;
    return 1;
  });
  const two = queue.owner(list.signal, () => warnings.push('list')).options.readTurn(() => {
    calls.push('list');
    return available ? 2 : busy;
  });
  await settle();
  for (const ms of [250, 750, 1500]) {
    t.mock.timers.tick(ms);
    await settle();
  }
  assert.deepEqual(calls, ['topic', 'list', 'topic', 'list']);
  t.mock.timers.tick(27499);
  await settle();
  assert.deepEqual(warnings, []);
  t.mock.timers.tick(1);
  assert.deepEqual(warnings, ['topic']);
  t.mock.timers.tick(250);
  assert.deepEqual(warnings, ['topic', 'list']);
  available = true;
  assert(queue.retry(topic.signal));
  assert.deepEqual(await Promise.all([one, two]), [1, 2]);
  assert.deepEqual(calls.slice(-2), ['topic', 'list']);
  assert(!queue.retry(topic.signal));
  t.mock.timers.tick(60000);
  assert.equal(calls.length, 7);
  assert.equal(warnings.length, 2);
});

test('retirement cancels queued work and sleeping retries without a late warning', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const queue = refreshQueue(new Api('fixture'));
  const topic = new AbortController(), list = new AbortController();
  const calls = [];
  const topicRead = queue.owner(topic.signal, assert.fail).options;
  const first = topicRead.readTurn(() => { calls.push('topic'); throw refused; });
  const second = queue.owner(list.signal, assert.fail).options.readTurn(() => calls.push('list'));
  await settle();
  list.abort();
  topic.abort();
  await assert.rejects(first, { name: 'AbortError' });
  await assert.rejects(second, { name: 'AbortError' });
  assert(!topicRead.whileBusy());
  await assert.rejects(topicRead.readTurn(assert.fail), { name: 'AbortError' });
  t.mock.timers.tick(60000);
  await settle();
  assert.deepEqual(calls, ['topic']);
});

test('a non-busy failure and a cancelled transport never retire a different visit', async () => {
  const queue = refreshQueue(new Api('fixture'));
  const previous = new AbortController(), current = new AbortController();
  const transport = Promise.withResolvers();
  const old = queue.owner(previous.signal, assert.fail).options.readTurn(() => transport.promise);
  const read = queue.owner(current.signal, assert.fail).options;
  const denial = Object.assign(Error('Denied'), { code: 'FORBIDDEN' });
  const next = read.readTurn(() => { throw denial; });
  previous.abort();
  await assert.rejects(old, { name: 'AbortError' });
  transport.reject(refused);
  await assert.rejects(next, error => error === denial);
  assert.equal(await read.readTurn(() => 42), 42);
});

test('preempting list transport leaves the warning tied to the unconfirmed cursors', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const queue = refreshQueue(new Api('fixture'));
  const visit = new AbortController(), first = new AbortController(), next = new AbortController();
  const warnings = [];
  const list = queue.owner(visit.signal, error => warnings.push(error));
  const prior = list.forPass(first.signal).readTurn(() => busy);
  await settle();
  t.mock.timers.tick(20000);
  first.abort();
  await assert.rejects(prior, { name: 'AbortError' });
  const current = list.forPass(next.signal).readTurn(() => busy);
  await settle();
  t.mock.timers.tick(9999);
  assert.deepEqual(warnings, []);
  t.mock.timers.tick(1);
  assert.deepEqual(warnings, [busy]);
  next.abort();
  visit.abort();
  await assert.rejects(current, { name: 'AbortError' });
  t.mock.timers.tick(30000);
  assert.deepEqual(warnings, [busy]);
});
