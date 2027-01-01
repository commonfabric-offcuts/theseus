import assert from 'node:assert/strict';
import test from 'node:test';
import { Api, AttemptError } from '../web/api.mjs';
import { openingFailuresKey, openingReadOptions, openingRetries } from './src/opening-retry.mjs';
import { mountOutcomes } from './src/outcomes.mjs';

function harness(t) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 100000 });
  const document = new EventTarget(), storage = new Map();
  document.hidden = false;
  const win = document.defaultView = new EventTarget();
  win.navigator = { onLine: true };
  win.sessionStorage = {
    getItem: key => storage.get(key),
    setItem: (key, value) => storage.set(key, value),
  };
  const controller = new AbortController();
  let waiting = [];
  const retry = openingRetries(document, controller.signal);
  const owner = (lifetime = controller.signal) => retry(lifetime, value => waiting.push(value));
  t.after(() => controller.abort());
  return {
    owner, waiting, document, controller, retry,
    online(value) {
      win.navigator.onLine = value;
      win.dispatchEvent(new Event(value ? 'online' : 'offline'));
    },
    visible(value) {
      document.hidden = !value;
      document.dispatchEvent(new Event('visibilitychange'));
    },
    async advance(ms) {
      for (let i = 0; i < 6; i++) await Promise.resolve();
      t.mock.timers.tick(ms);
      for (let i = 0; i < 6; i++) await Promise.resolve();
    },
    records: () => JSON.parse(storage.get(openingFailuresKey) ?? '[]'),
  };
}

const busy = new AttemptError('Synthetic private subject', 503, { error: { code: 'DATABASE_BUSY', title: 'Orchard' } });
const failed = new AttemptError('Private message body', 502, null);
const network = new AttemptError('Local connection interrupted', 0);

test('temporary openings use growing backoff capped at ten seconds and resume without a new owner', async t => {
  const h = harness(t), view = h.owner(), starts = [];
  const ready = view.read(async () => {
    starts.push(Date.now());
    const failure = [busy, failed, network, busy, busy, busy, busy][starts.length - 1];
    if (failure) throw failure;
    return 'opened';
  });
  assert.equal(view.read(() => assert.fail('started a second read')), ready);
  await h.advance(0);
  assert.deepEqual(h.waiting, []);
  for (const delay of [250, 750, 1500, 3000, 6000, 10000, 10000]) {
    await h.advance(delay - 1);
    assert(starts.at(-1) < Date.now());
    await h.advance(1);
    assert.equal(starts.at(-1), Date.now());
  }
  assert.equal(await ready, 'opened');
  assert.deepEqual(h.records(), starts.slice(0, -1).map((at_ms, index) => ({
    at_ms, code: ['DATABASE_BUSY', 'HTTP_502', 'CONNECTION_INTERRUPTED'][index] ?? 'DATABASE_BUSY',
  })));
  assert.equal(h.waiting[0], 'retrying');
  assert.equal(h.waiting.at(-1), false);
});

test('retry waits while hidden and spaces other openings even when an earlier read hangs', { timeout: 3000 }, async t => {
  const h = harness(t), first = h.owner(), second = h.owner();
  const gate = Promise.withResolvers();
  let starts = 0, attempts = 0;
  const a = first.read(async () => {
    if (attempts++ === 0) throw busy;
    starts++;
    return gate.promise;
  });
  const b = second.read(async () => {
    if (attempts++ === 1) throw busy;
    starts++;
    return 'second';
  });
  await h.advance(10);
  h.visible(false);
  assert.equal(first.retry(), a);
  await h.advance(30000);
  assert.equal(starts, 0);
  h.visible(true);
  await h.advance(1);
  assert.equal(starts, 1);
  await h.advance(200);
  assert.equal(starts, 1);
  assert.equal(second.retry(), b);
  await h.advance(60);
  assert.equal(await b, 'second');
  assert.equal(starts, 2);
  assert.equal(first.retry(), a);
  await h.advance(10000);
  assert.equal(starts, 2);
  gate.resolve('first');
  assert.equal(await a, 'first');
});

test('the empty directory backs off without blocking a named outcome lookup', { timeout: 1000 }, async t => {
  const h = harness(t), starts = [];
  const nodes = new Map(['outcomes', 'people', 'show-people', 'retry-outcomes', 'outcome-name']
    .map(id => [id, Object.assign(new EventTarget(), { hidden: true, setAttribute() {}, replaceChildren() {} })]));
  const nav = nodes.get('outcomes');
  nav.insertBefore = button => { nav.firstChild = button; };
  Object.assign(nodes.get('outcome-name'), { firstChild: {}, dataset: {}, removeAttribute() {} });
  h.document.getElementById = id => nodes.get(id);
  h.document.createElement = tag => tag === 'button' ? {
    dataset: {}, classList: { toggle() {} }, setAttribute() {},
    append(first, last) { this.firstChild = first; this.lastChild = last; },
    remove() { nav.firstChild = null; },
  } : {};
  const previous = globalThis.document;
  globalThis.document = h.document;
  t.after(() => { globalThis.document = previous; });
  const row = { id: 'w', title: 'Work' };
  const directory = mountOutcomes({
    api: { async view(name, args, options) {
      assert.equal(name, 'workspaces');
      assert.equal(options.singleRead, true);
      starts.push(Date.now());
      if (starts.length < 3) throw busy;
      return { instance_id: 'board', items: [row] };
    } },
    bootstrap: { instance_id: 'board', actor_kind: 'human', limits: { page_max: 50 } },
    openingReadOptions, openingRetries: h.retry,
  }, h.controller.signal, () => {}, () => {}, () => false);
  assert.equal(await directory.lookup('w'), undefined);
  const ready = directory.first();
  await h.advance(249);
  assert.deepEqual(starts, [100000]);
  await h.advance(1);
  assert.deepEqual(starts, [100000, 100250]);
  assert.equal(nodes.get('retry-outcomes').hidden, false);
  await h.advance(749);
  assert.equal(starts.length, 2);
  await h.advance(1);
  assert.deepEqual(await ready, row);
  assert.equal(nodes.get('retry-outcomes').hidden, true);
  assert.deepEqual(h.records(), [100000, 100250].map(at_ms => ({ at_ms, code: 'DATABASE_BUSY' })));
});

test('retiring a visit cancels its retry and refusals never enter backoff', async t => {
  const h = harness(t), visit = new AbortController();
  let attempts = 0;
  const opening = h.owner(visit.signal);
  const result = opening.read(async () => { attempts++; throw busy; });
  await h.advance(10);
  const cancelled = assert.rejects(result, { name: 'AbortError' });
  visit.abort();
  await cancelled;
  for (const [code, status] of [['FORBIDDEN', 403], ['PERSON_SESSION_REQUIRED', 401],
    ['NOT_FOUND', 404], ['VIEW_TOO_LARGE', 503]]) {
    const owner = h.owner(), refusal = new AttemptError('private words', status, { error: { code, retryable: true } });
    await assert.rejects(owner.read(async () => { attempts++; throw refusal; }), error => error === refusal);
    assert.equal(owner.retry(), false);
  }
  const pageError = new TypeError('Wrong page state');
  await assert.rejects(h.owner().read(async () => { attempts++; throw pageError; }), error => error === pageError);
  await h.advance(40000);
  assert.equal(attempts, 6);
  assert.equal(h.records().at(-1).code, 'READ_FAILED');
});


test('opening owner sees busy and connection failures after one transport attempt', async () => {
  for (const readClass of ['foreground', 'background']) {
    let attempts = 0;
    const api = new Api('test', async () => {
      attempts++;
      if (attempts === 2) throw TypeError('connection interrupted');
      return Response.json({ error: { code: 'DATABASE_BUSY' }, recorded: false }, { status: 503 });
    }, async () => assert.fail('transport should give backoff to the opening owner'));
    await assert.rejects(api.view('topic_opening', {}, { readClass, singleRead: true }),
      error => error.details?.error?.code === 'DATABASE_BUSY');
    await assert.rejects(api.view('topic_opening', {}, { readClass, singleRead: true }),
      error => error.details === null);
    assert.equal(attempts, 2);
  }
});


test('one stalled opening transport times out without waiting for the server', async t => {
  const h = harness(t);
  let aborted = false;
  const api = new Api('test', (_url, { signal }) => new Promise((_, reject) => {
    signal.addEventListener('abort', () => { aborted = true; reject(signal.reason); }, { once: true });
  }));
  const failure = assert.rejects(api.view('topic_opening', {}, { readClass: 'foreground', singleRead: true }),
    error => error.timedOut && error.details === null);
  await h.advance(0);
  await h.advance(20000);
  await failure;
  assert(aborted);
});


test('offline is a notice, and the first read and retries still run', async t => {
  const h = harness(t), view = h.owner();
  let reads = 0;
  h.online(false);
  let reachableReads = 0;
  const reachable = h.owner().read(async () => {
    reachableReads++;
    return 'local board';
  });
  assert.equal(reachableReads, 1, 'first read starts even when the browser reports offline');
  assert.equal(await reachable, 'local board');
  assert.deepEqual(h.waiting, []);
  const result = view.read(async () => {
    if (++reads < 4) throw new AttemptError('Network read failed');
    return reads;
  });
  await h.advance(0);
  assert.deepEqual(h.waiting, ['offline']);
  assert.equal(reads, 1);
  await h.advance(250);
  assert.equal(reads, 2, 'automatic Retry while offline');
  view.retry();
  await h.advance(250);
  assert.equal(reads, 3, 'manual Retry while offline');
  h.online(true);
  await h.advance(1);
  assert.equal(await result, 4);
  assert.deepEqual(h.waiting, ['offline', 'retrying', false]);
});
