import test from 'node:test';
import assert from 'node:assert/strict';
import { Api, Deadline, follow } from '../web/api.mjs';

const turn = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
const held = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
const answer = value => ({ ok: true, json: async () => value });

test('923 foreground reads across API instances stop at four until actual answers complete', async () => {
  const sent = [], gates = [], fetcher = (_path, options) => {
    const gate = held(); gates.push(gate); sent.push(JSON.parse(options.body).args.id);
    return gate.promise;
  };
  const first = new Api('fixture', fetcher), second = new Api('fixture', fetcher);
  const jobs = Array.from({ length: 14 }, (_, id) => (id % 2 ? first : second).view('workspace', { id }, { readClass: 'foreground' }));
  await turn();
  const initial = sent.length;
  // Release all real fetches even when the baseline assertion is red.
  for (let i = 0; i < jobs.length; i++) { await turn(); gates[i]?.resolve(answer({ id: sent[i] })); }
  const values = await Promise.all(jobs);
  assert.equal(initial, 4, 'the fifth foreground request waits outside the server lane');
  assert.deepEqual(sent, Array.from({ length: 14 }, (_, id) => id));
  assert.deepEqual(values.map(value => value.id), sent);
});

test('923 commands and background reads keep their lanes while foreground is full', async () => {
  const sent = [], gates = [];
  const api = new Api('fixture', async (path, options) => {
    sent.push([path, options.headers['X-AIM-Read-Class']]);
    if (path === '/api/command' || options.headers['X-AIM-Read-Class'] === 'background') return answer({ ok: true });
    const gate = held(); gates.push(gate); return gate.promise;
  });
  const foreground = Array.from({ length: 10 }, (_, id) => api.view('workspace', { workspace_id: `w-${id}` }));
  await turn();
  await Promise.all([api.command({ kind: 'fixture' }), api.view('colors', {}, { readClass: 'background' })]);
  const before = sent.slice();
  for (let i = 0; i < 10; i++) { await turn(); gates[i]?.resolve(answer({})); }
  await Promise.all(foreground);
  assert.equal(before.filter(([path, lane]) => path === '/api/view' && lane !== 'background').length, 4);
  assert.equal(before.some(([path]) => path === '/api/command'), true);
  assert.equal(before.some(([, lane]) => lane === 'background'), true);
});

test('923 a queued cancellation is unsent and a refused answer releases capacity', async () => {
  const gates = [], ids = [];
  const api = new Api('fixture', (_path, options) => {
    const id = JSON.parse(options.body).args.id, gate = held(); ids.push(id); gates.push(gate); return gate.promise;
  });
  const first = Array.from({ length: 4 }, (_, id) => api.view('workspace', { id }).catch(error => error));
  await turn();
  const cancelled = new AbortController();
  const fifth = api.view('workspace', { id: 'cancelled' }, { signal: cancelled.signal }).catch(error => error);
  await turn(); cancelled.abort();
  const sixth = api.view('workspace', { id: 'next' });
  await turn();
  gates[0].resolve({ ok: false, status: 503, json: async () => ({ error: { code: 'SERVER_BUSY', message: 'Busy' } }) });
  await turn();
  assert.deepEqual(ids, [0, 1, 2, 3, 'next']);
  for (let index = 1; index < gates.length; index++) gates[index].resolve(answer({}));
  const settled = await Promise.all([...first, fifth, sixth]);
  assert.equal(settled[0].details.error.code, 'SERVER_BUSY');
  assert.equal(settled[4].name, 'AbortError');
});

test('687 background views share three transport places across API instances and drop retired queued reads', async () => {
  const sent = [], gates = [];
  const fetcher = (_path, options) => {
    const id = JSON.parse(options.body).args.id, gate = held();
    sent.push(id);
    gates.push(gate);
    return gate.promise;
  };
  const first = new Api('fixture', fetcher), second = new Api('fixture', fetcher);
  let owns = true;
  const background = { readClass: 'background' };
  const read = (api, id, extra = {}) => api.view('workspace', { id }, { ...background, ...extra });
  const jobs = [read(first, 1), read(first, 2), read(second, 3),
    read(first, 4, { whileBusy: () => owns }).catch(error => error), read(second, 5), read(second, 6)];
  await turn();
  owns = false;
  const initial = [...sent];
  for (let i = 0; i < jobs.length; ++i) { await turn(); gates[i]?.resolve(answer({ id: sent[i] })); }
  const values = await Promise.all(jobs);
  assert.deepEqual(initial, [1, 2, 3]);
  assert.deepEqual(sent, [1, 2, 3, 5, 6]);
  assert.equal(values[3].name, 'AbortError');
});

test('687 a restore batch takes the background places together after the previous opening read', async () => {
  const sent = [], gates = new Map();
  const api = new Api('fixture', (_path, options) => {
    const id = JSON.parse(options.body).args.id, gate = held();
    sent.push(id);
    gates.set(id, gate);
    return gate.promise;
  });
  const background = { readClass: 'background' }, batch = {};
  const opening = api.view('workspace', { id: 'opening' }, background);
  await turn();
  const restore = ['a', 'b', 'c'].map(id => api.view('topic_messages', { id }, { ...background, batch }));
  const later = api.view('workspace', { id: 'later' }, background);
  await turn();
  assert.deepEqual(sent, ['opening']);
  gates.get('opening').resolve(answer({}));
  await turn();
  assert.deepEqual(sent, ['opening', 'a', 'b', 'c']);
  gates.get('a').resolve(answer({}));
  await turn();
  assert.equal(sent.at(-1), 'later', 'a free place can be used while other restore answers are pending');
  for (const id of ['b', 'c']) gates.get(id).resolve(answer({}));
  gates.get('later').resolve(answer({}));
  await Promise.all([opening, ...restore, later]);
});

test('687 a local background deadline does not reopen the live feed for an unsent read', async () => {
  const sent = [], gates = [];
  const api = new Api('fixture', (_path, options) => {
    const id = JSON.parse(options.body).args.id, gate = held();
    sent.push(id);
    gates.push(gate);
    return gate.promise;
  });
  let reopened = 0;
  follow({ state: 'live', listen() {}, reopen() { reopened++; } });
  const background = { readClass: 'background' }, batch = {};
  const active = ['a', 'b', 'c'].map(id => api.view('topic_messages', { id }, { ...background, batch }));
  try {
    const deadline = new Deadline(10_000, 'Read timed out');
    const queued = api.view('workspace', { id: 'queued' }, { ...background, signal: deadline.signal })
      .catch(error => error);
    await turn();
    deadline.failure();
    assert.equal((await queued).name, 'AbortError');
    assert.equal(reopened, 0);
    assert.deepEqual(sent, ['a', 'b', 'c']);
  } finally {
    for (const gate of gates) gate.resolve(answer({}));
    await Promise.all(active);
    follow(null);
  }
});

test('1170 hung background transports are aborted at their admission deadline and release the lane', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const sent = new Map(), gate = held();
  const api = new Api('fixture', (_path, options) => {
    const { name, args } = JSON.parse(options.body);
    sent.set(args.id ?? name, options.signal);
    return name === 'changes' ? Promise.resolve(answer({ checkpoint: 3 })) : gate.promise;
  });
  const background = { readClass: 'background' };
  const outcomes = [1, 2, 3].map(id => api.view('workspace', { id }, background).catch(error => error));
  try {
    await turn();
    const next = api.view('changes', {}, background);
    await turn();
    assert.deepEqual([...sent.keys()], [1, 2, 3]);
    t.mock.timers.tick(19_999);
    await turn();
    assert.deepEqual([...sent.keys()], [1, 2, 3]);
    t.mock.timers.tick(1);
    await turn();
    assert.equal(sent.has('changes'), true, 'the queued freshness read dispatches after the deadline');
    assert.deepEqual(await next, { checkpoint: 3 });
    for (const id of [1, 2, 3]) assert.equal(sent.get(id).aborted, true);
    for (const error of await Promise.all(outcomes)) assert.equal(error.name, 'AttemptError');
  } finally {
    gate.resolve(answer({}));
    await Promise.all(outcomes);
  }
});

test('1170 a shorter caller deadline still cancels the transport and releases capacity', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const gate = held(), sent = new Map();
  const api = new Api('fixture', (_path, options) => {
    const { args } = JSON.parse(options.body);
    sent.set(args.id, options.signal);
    return args.id === 4 ? Promise.resolve(answer({ ready: true })) : gate.promise;
  });
  const background = { readClass: 'background' };
  const deadline = new Deadline(5_000, 'Shorter caller deadline.');
  const first = api.view('workspace', { id: 1 }, { ...background, signal: deadline.signal }).catch(error => error);
  const heldReads = [2, 3].map(id => api.view('workspace', { id }, background));
  const next = api.view('workspace', { id: 4 }, background);
  try {
    await turn();
    assert.deepEqual([...sent.keys()], [1, 2, 3]);
    t.mock.timers.tick(5_000);
    deadline.failure();
    await turn();
    assert.equal(sent.get(1).aborted, true);
    assert.equal(sent.get(2).aborted, false);
    assert.equal(sent.has(4), true);
    const cancelled = await first;
    assert.equal(cancelled.name, 'AttemptError');
    assert.equal(cancelled.cause.name, 'AbortError');
    assert.deepEqual(await next, { ready: true });
  } finally {
    gate.resolve(answer({}));
    await Promise.all([first, ...heldReads, next]);
  }
});

test('1170 cancelling the last reader retains the interrupted body result', async () => {
  const reading = held();
  const controller = new AbortController();
  const api = new Api('fixture', async (_path, { signal }) => ({
    ok: true, status: 200, json: () => new Promise((_, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      reading.resolve();
    }),
  }));
  const view = api.view('workspace', {}, { readClass: 'background', signal: controller.signal });
  await reading.promise;
  controller.abort();
  await assert.rejects(view, {
    name: 'AttemptError', status: 200, message: 'Theseus returned an unreadable response. Confirmation is unknown.',
  });
});

test('1169 cancelled reads give direct notices the same words in every browser', async () => {
  const fetcher = async () => assert.fail('cancelled reads should not reach transport');
  const api = new Api('fixture', fetcher);
  const opening = api.holdOpeningReads();
  const notice = promise => promise.catch(error => error.message);
  const cancelled = 'The read was cancelled.';
  try {
    for (const reason of [
      undefined,
      new DOMException('signal is aborted without reason', 'AbortError'),
      new DOMException('The operation was aborted.', 'AbortError'),
      Object.assign(new Error('Legacy browser cancellation'), { code: 20 }),
    ]) {
      const controller = new AbortController();
      controller.abort(reason);
      assert.equal(await notice(api.view('source', {}, { signal: controller.signal })), cancelled);
      assert.equal(await notice(api.view('changes', {}, { signal: controller.signal })), cancelled);
    }
    const failure = new AbortController();
    failure.abort(new Error('The notebook cannot be read.'));
    assert.equal(await notice(api.view('source', {}, { signal: failure.signal })), 'The notebook cannot be read.');
  } finally {
    opening.finish(false);
  }

  const read = held(), request = held();
  const shared = new Api('fixture', () => { read.resolve(); return request.promise; });
  const first = shared.view('source');
  const controller = new AbortController();
  const second = shared.view('source', {}, { signal: controller.signal });
  await read.promise;
  controller.abort(new DOMException('The operation was aborted.', 'AbortError'));
  try {
    assert.equal(await notice(second), cancelled);
  } finally {
    request.resolve(answer({ id: 'source' }));
    assert.deepEqual(await first, { id: 'source' });
  }
});
