import test from 'node:test';
import assert from 'node:assert/strict';
import { Attention } from '../web/attention.mjs';
import { Api } from '../web/api.mjs';
import { HealthLight } from '../web/health-light.mjs';
import { miniDocument } from './fixtures/mini_dom.mjs';

const tick = () => new Promise(setImmediate);
function clock() {
  let at = 0;
  const jobs = new Map();
  return { now: () => at, jobs,
    timers: { setTimeout(fn, delay) { jobs.set(fn, at + delay); return fn; }, clearTimeout(fn) { jobs.delete(fn); } },
    async advance(ms) {
      at += ms;
      for (const [fn, when] of [...jobs]) if (when <= at) { jobs.delete(fn); fn(); }
      await tick();
    } };
}
const answer = seq => ({ instance_id: 'fixture', unread: 1, addressed: 1,
  latest_addressed: [{ seq, id: 'd' + seq, message: { author_id: 'a', body: 'News' }, topic: { title: 'Harbor' } }] });

test('1743 attention keeps one trailing change, including a same-count replacement, and stops after retirement', async () => {
  const time = clock(), starts = [], shown = [];
  let active = true, finish;
  class Notice {
    static permission = 'granted';
    constructor(title, { tag }) { shown.push(tag); }
  }
  const attention = new Attention({ clock: time, current: () => active, instanceId: 'fixture', after: 1,
    doc: { hidden: true }, notifications: Notice, api: { async view(name, args, { readClass }) {
      starts.push([time.now(), readClass]);
      if (starts.length === 2) return new Promise(resolve => { finish = resolve; });
      return answer(starts.length);
    } } });
  await attention.refresh();
  const first = attention.refresh('commit');
  for (let n = 0; n < 40; n++) attention.refresh('reading');
  await time.advance(300);
  assert.deepEqual(starts, [[0, 'foreground'], [0, 'background']]);
  finish(answer(2)); await first;
  for (let n = 0; n < 40; n++) attention.refresh('commit');
  assert.equal(time.jobs.size, 1);
  await time.advance(699); assert.equal(starts.length, 2);
  await time.advance(1); assert.deepEqual(starts[2], [1000, 'background']);
  assert.deepEqual(shown, ['d2', 'd3']);
  attention.refresh('commit');
  active = false; await time.advance(3000);
  assert.equal(starts.length, 3); assert.equal(time.jobs.size, 0);
});

test('1743 busy and failed background attention use only the trailing timer, and visibility and reconnect take priority', async () => {
  const time = clock(), starts = [];
  const api = new Api('fixture', async (path, { headers }) => {
    starts.push([time.now(), headers['X-AIM-Read-Class']]);
    if (starts.length === 1) return Response.json({ error: { code: 'SERVER_BUSY' }, recorded: false }, { status: 503 });
    if (starts.length === 2) throw Error('offline');
    return Response.json(answer(9));
  });
  const pauses = [];
  api.pause = async ms => { pauses.push(ms); };
  const attention = new Attention({ api, clock: time, instanceId: 'fixture', doc: {}, notifications: null });
  await attention.refresh('reading');
  assert.equal(time.jobs.size, 1);
  await time.advance(999); assert.equal(starts.length, 1);
  await time.advance(1); await time.advance(1000);
  assert.deepEqual(starts, [[0, 'background'], [1000, 'background'], [2000, 'background']]);
  assert.equal(attention.after, 9);
  assert.deepEqual(pauses, [], 'the transport did not independently retry a busy change');
  for (const cause of ['visibility', 'reconnect', 'linked_reader']) {
    attention.refresh('commit');
    await attention.refresh(cause);
    assert.deepEqual(starts.at(-1), [2000, 'foreground']);
    assert.equal(time.jobs.size, 0);
  }
  await time.advance(2000); assert.equal(starts.length, 6);
});

test('1743 a foreground read supersedes a slow change without overlap or stale painting', async () => {
  const time = clock(), starts = [];
  let finish;
  const attention = new Attention({ clock: time, instanceId: 'fixture', doc: {}, notifications: null,
    api: { view(name, args, { readClass, signal }) {
      starts.push(readClass);
      if (starts.length === 1) return new Promise(resolve => { finish = () => { assert.equal(signal.aborted, true); resolve(answer(20)); }; });
      return answer(21);
    } } });
  const seen = [];
  attention.listen(() => seen.push(attention.after));
  attention.refresh('commit');
  await time.advance(1800);
  attention.refresh('reading');
  const returning = attention.refresh('visibility');
  attention.refresh('commit');
  assert.equal(starts.length, 1);
  finish(); await returning;
  assert.deepEqual(starts, ['background', 'foreground']);
  assert.deepEqual(seen, [21]); assert.equal(time.jobs.size, 0);
});

test('1743 a slow failure and a failed foreground replacement keep exactly one retry owed', async () => {
  const time = clock(), starts = [];
  let fail;
  const attention = new Attention({ clock: time, instanceId: 'fixture', doc: {}, notifications: null,
    api: { async view(name, args, { readClass }) {
      starts.push([time.now(), readClass]);
      if (starts.length === 1) return new Promise((resolve, reject) => { fail = reject; });
      if (starts.length === 2) throw Error('still busy');
      return answer(8);
    } } });
  const first = attention.refresh('commit');
  await time.advance(1800);
  fail(Error('busy')); await first;
  await time.advance(100); assert.equal(starts.length, 1);
  await attention.refresh('visibility');
  await time.advance(999); assert.equal(starts.length, 2);
  await time.advance(1);
  assert.deepEqual(starts, [[0, 'background'], [1900, 'foreground'], [2900, 'background']]);
  assert.equal(attention.after, 8); assert.equal(time.jobs.size, 0);
});

test('1743 a complete Health feed needs no reads for release observation, but missing and behind frames do', async () => {
  const observations = [];
  let reads = 0, seq = 1;
  const light = new HealthLight({ link: miniDocument().createElement('a'), feed: () => 'live',
    observe: answer => observations.push(answer.commit_seq), read: async () => { reads++; return { commit_seq: seq, red: [] }; } });
  await light.load();
  for (seq = 2; seq <= 41; seq++) await light.heard({ kind: 'commit', seq, health: { seq, red: seq % 2 ? ['host_attention'] : [] } });
  assert.equal(reads, 1);
  await light.heard({ kind: 'commit', seq });
  await light.heard({ kind: 'commit', seq: ++seq, health: { seq: seq - 1, red: [] } });
  await light.load();
  assert.deepEqual(observations, [1, 42, 43, 43]);
});
