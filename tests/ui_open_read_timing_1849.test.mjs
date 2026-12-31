import assert from 'node:assert/strict';
import test from 'node:test';
import { Api, repeatBusyRead } from '../web/api.mjs';
import { TopicOpeningTiming } from '../web/action-timing.mjs';
import { displayRead, displayView, ReadNotices } from '../web/read-notices.mjs';
import { readTopicOpening, reportFailedOpening } from '../web/topic-opening.mjs';

const topic = 't-' + 'a'.repeat(32);
const args = { topic_id: topic };
const bootstrap = { instance_id: 'fixture', actor: 'reader', build: 'fixture-build',
  authority: { authority_id: 'authority', authority_epoch: 'epoch' },
  transport: { read_admission: { version: 1, header: 'X-AIM-Read-Class',
    foreground: { slots: 1, max_waiters: 8, queue_timeout_ms: 5000 },
    background: { slots: 1, max_waiters: 2, queue_timeout_ms: 500 } } } };

function fixture(respond, pause = async () => {}) {
  const calls = [], scheduled = [];
  const recorder = new TopicOpeningTiming('switch', { Observer: null, later: job => scheduled.push(job) });
  const api = new Api('test-token', async (url, options) => {
    calls.push({ url, options });
    return respond(calls.length, url, options);
  }, pause);
  api.openingTiming = recorder;
  api.readNotices = new ReadNotices({}, () => true);
  return { api, calls, recorder, scheduled };
}

function answer(status = 200, code = null, header = '', recorded) {
  const body = code ? { recorded, error: { code, message: 'private diagnostic text' } } : { instance_id: 'fixture' };
  return Response.json(body, { status, headers: { 'Server-Timing': header } });
}

test('one shared opening read produces one dispatch and keeps measured zero', async () => {
  const { api, calls, recorder } = fixture(() => answer(200, null, 'other;dur=13, aim_admission;dur=0,aim_store;dur=5.25'));
  await Promise.all([api.view('topic_opening', args), api.view('topic_opening', args)]);
  assert.deepEqual(calls.map(call => call.url), ['/api/view']);
  const [read] = recorder.reads;
  assert.equal(recorder.reads.length, 1);
  assert.ok(read.end_ms >= read.start_ms);
  assert.deepEqual(read.transport, { tries: 1, aim_admission_ms: 0, admission_samples: 1,
    aim_store_ms: 5.25, store_samples: 1, busy: {}, busy_waits: 0, busy_wait_ms: 0, refused: 0, failed: 0 });
  assert.doesNotMatch(JSON.stringify(read), new RegExp(topic + '|private diagnostic|other'));
});

async function openingReport(header, { view = 'topic_opening', store = true, retry = false,
  rollback = false, outcome } = {}) {
  const { api, calls, recorder, scheduled } = fixture(count => {
    if (retry && count === 1) return answer(503, 'SERVER_BUSY', '', false);
    const response = answer(200, null, store ? 'aim_store;dur=0' : '');
    if (header) response.headers.set('X-AIM-Opening-Cache', header);
    return response;
  });
  let now = 0, row, confirmed = bootstrap.build;
  recorder.start = 0;
  recorder.perf = { timeOrigin: 1 };
  recorder.clock = () => ++now;
  recorder.modulesRan(null);
  const result = await api.view(view, args, { retryBusy: 'opening', whileBusy: () => true });
  assert.equal(result.instance_id, 'fixture');
  assert.equal(calls.length, retry ? 2 : 1);
  recorder.burstAnswered();
  recorder.finish({ topicId: topic, messageCount: 1, build: bootstrap.build, serverBuild: bootstrap.build,
    confirmedBuild: () => confirmed, current: () => true, send: value => { row = value; }, outcome });
  if (rollback) confirmed = 'older-build';
  await scheduled[0]();
  assert.ok(row);
  delete row.id;
  return row;
}

test('cache flags preserve the opening answer, dispatch count and every timing mark', async () => {
  const legacy = await openingReport(null);
  const row = await openingReport('miss/mixed hit/hit');
  assert.deepEqual(row.reads[0].transport.cache_passes, [
    { front: 'miss', exchange: 'mixed' }, { front: 'hit', exchange: 'hit' },
  ]);
  delete row.reads[0].transport.cache_passes;
  assert.deepEqual(row, legacy);
  const one = await openingReport('hit/bypass');
  assert.deepEqual(one.reads[0].transport.cache_passes, [{ front: 'hit', exchange: 'bypass' }]);
});

test('private, malformed and unattributable cache flags leave the existing sample intact', async () => {
  for (const header of ['mixed/hit', 'miss/private', 'hit/hit, hit/hit', 'hit/hit hit/hit hit/hit', 'hit/hit/id']) {
    assert.deepEqual(await openingReport(header), await openingReport(null));
  }
  for (const options of [{ view: 'topic' }, { store: false }, { retry: true }, { rollback: true }, { outcome: 'failed' }]) {
    assert.deepEqual(await openingReport('miss/hit', options), await openingReport(null, options));
  }
});

test('display retry has a distinct row and observed wait', async () => {
  const { api, calls, recorder } = fixture(count => count === 1 ? answer(500, 'REQUEST_UNCONFIRMED') : answer());
  await displayView(api, 'topic', args);
  assert.equal(calls.length, 2);
  assert.deepEqual(recorder.reads.map(read => read.transport.tries), [1, 1]);
  assert.deepEqual(recorder.reads.map(read => read.transport.failed), [1, 0]);
  assert.equal(recorder.reads[0].transport.display_retry_ms, undefined);
  assert.ok(recorder.reads[1].transport.display_retry_ms >= 700);
  assert.equal(recorder.reads[1].transport.busy_waits, 0);
  assert.equal(recorder.reads[1].transport.aim_admission_ms, null);
  assert.equal(recorder.reads[1].transport.aim_store_ms, null);
});

test('busy waits stay inside the shared row and only observed headers contribute', async () => {
  const pauses = [];
  const { api, calls, recorder } = fixture(count => count === 1
    ? answer(503, 'SERVER_BUSY', 'aim_admission;dur=3.5, aim_store;dur=11', false)
    : answer(200, null, 'aim_store;dur=7'), async delay => { pauses.push(delay); clock += 237; });
  let clock = recorder.start;
  recorder.clock = () => clock;
  const options = { retryBusy: 'opening', whileBusy: () => true };
  await Promise.all([api.view('topic', args, options), api.view('topic', args, options)]);
  assert.equal(calls.length, 2);
  assert.equal(recorder.reads.length, 1);
  assert.deepEqual(pauses, [250]);
  assert.deepEqual(recorder.reads[0].transport, {
    tries: 2, aim_admission_ms: 3.5, admission_samples: 1, aim_store_ms: 18, store_samples: 2,
    busy: { SERVER_BUSY: 1 }, busy_waits: 1, busy_wait_ms: 237, refused: 0, failed: 0,
  });
});

test('HTTP 200 database fallback records the busy code and no retry pause', async () => {
  const { api, calls, recorder } = fixture(() => answer(200, 'DATABASE_BUSY', 'aim_admission;dur=bad, aim_store;dur=-1'));
  assert.equal(await readTopicOpening(api, bootstrap, topic), null);
  assert.equal(calls.length, 1);
  assert.equal(recorder.busyFallbacks, 1);
  assert.deepEqual(recorder.reads[0].transport, {
    tries: 1, aim_admission_ms: null, admission_samples: 0, aim_store_ms: null, store_samples: 0,
    busy: { DATABASE_BUSY: 1 }, busy_waits: 0, busy_wait_ms: 0, refused: 0, failed: 0,
  });
});

test('a forbidden opening produces one private terminal observation with no ready milestone', async () => {
  const sent = [];
  const { api, calls, recorder, scheduled } = fixture((_, url, options) => {
    if (url === '/api/view') return answer(403, 'FORBIDDEN');
    assert.equal(url, '/api/command');
    const command = JSON.parse(options.body);
    sent.push(command.args.records[0]);
    return Response.json({ kind: 'performance.record', status: 'committed', recorded: true,
      instance_id: 'fixture', operation_id: command.operation_id });
  });
  const promise = readTopicOpening(api, bootstrap, topic);
  await assert.rejects(promise, { status: 403 });
  const error = await promise.catch(value => value);
  const shell = { build: bootstrap.build, confirmedBuild: bootstrap.build };
  reportFailedOpening(recorder, api, bootstrap, error, () => true, shell);
  reportFailedOpening(recorder, api, bootstrap, error, () => true, shell);
  assert.equal(scheduled.length, 1);
  await scheduled[0]();
  assert.deepEqual(calls.map(call => call.url), ['/api/view', '/api/command']);
  assert.equal(sent.length, 1);
  const [row] = sent;
  assert.equal(row.outcome, 'refused');
  assert.equal(row.topic_id, null);
  assert.equal(row.visible_at_start, null);
  assert.equal(row.hidden_ms, null);
  assert.equal(row.cards_shown_ms, null);
  assert.equal(row.first_card_ms, null);
  assert.equal(row.ready_ms, null);
  assert.equal(row.reads[0].transport.refused, 1);
  assert.doesNotMatch(JSON.stringify(row), new RegExp(topic + '|private diagnostic text'));
});

test('a foreground retry keeps its wait when the background reader registered first', async () => {
  const { api, recorder, calls } = fixture(count => count <= 2 ? answer(500, 'REQUEST_UNCONFIRMED') : answer());
  let enrolled;
  const joined = new Promise(resolve => { enrolled = resolve; });
  const background = displayView(api, 'topic', args, { readClass: 'background', onRetry: enrolled });
  await joined;
  const foreground = displayView(api, 'topic', args);
  await Promise.all([background, foreground]);
  assert.equal(calls.length, 3);
  assert.deepEqual(recorder.reads.map(read => read.transport.tries), [1, 1]);
  assert.equal(recorder.reads[0].transport.failed, 1);
  assert.ok(recorder.reads[1].transport.display_retry_ms >= 0);
});

test('a foreground wait follows the single retry chosen by the later background reader', async () => {
  const { api, recorder, calls } = fixture(count => count <= 2 ? answer(500, 'REQUEST_UNCONFIRMED')
    : answer(200, null, 'aim_admission;dur=3, aim_store;dur=7'));
  const enrolled = Promise.withResolvers();
  const foreground = displayView(api, 'topic', args, { onRetry: enrolled.resolve });
  await enrolled.promise;
  const background = displayView(api, 'topic', args, { readClass: 'background' });
  await Promise.all([foreground, background]);
  assert.deepEqual(calls.map(call => call.options.headers['X-AIM-Read-Class']),
    [undefined, 'background', 'background']);
  assert.equal(recorder.reads.length, 2);
  assert.equal(recorder.reads[0].transport.failed, 1);
  assert.equal(recorder.reads[1].transport.tries, 1);
  assert.equal(recorder.reads[1].transport.aim_store_ms, 7);
  assert.ok(recorder.reads[1].transport.display_retry_ms >= 700);
});

test('a background-only display retry stays out of opening timing', async () => {
  const { api, recorder, calls } = fixture(count => count === 1 ? answer(500, 'REQUEST_UNCONFIRMED') : answer());
  await displayView(api, 'topic', args, { readClass: 'background' });
  assert.equal(calls.length, 2);
  assert.deepEqual(recorder.reads, []);
});

test('a queued background retry does not measure a foreground reader that left', async () => {
  const { api, recorder, calls } = fixture(count => count <= 2 ? answer(500, 'REQUEST_UNCONFIRMED') : answer());
  const scope = new AbortController();
  const enrolled = Promise.withResolvers();
  const queued = Promise.withResolvers();
  const dispatch = Promise.withResolvers();
  const foreground = displayView(api, 'topic', args, { signal: scope.signal, onRetry: enrolled.resolve });
  const cancelled = assert.rejects(foreground, { name: 'AbortError' });
  await enrolled.promise;
  const background = displayRead(api, 'topic', args, async (retry, openingRetry) => {
    if (retry) {
      queued.resolve();
      await dispatch.promise;
    }
    return api.view('topic', args, { readClass: 'background', openingRetry });
  }, { foreground: () => false });
  await queued.promise;
  scope.abort();
  dispatch.resolve();
  await Promise.all([background, cancelled]);
  assert.equal(calls.length, 3);
  assert.equal(recorder.reads.length, 1);
  assert.equal(recorder.reads[0].transport.failed, 1);
});

test('a direct display retry passes one wait through a wrapper with its own busy loop', async () => {
  const { api, recorder, calls } = fixture(count => {
    if (count === 1) return answer(500, 'REQUEST_UNCONFIRMED');
    return count === 2 ? answer(503, 'SERVER_BUSY', '', true) : answer();
  });
  const current = () => true;
  await displayRead(api, 'topic_messages', args, (_, openingRetry) =>
    repeatBusyRead(() => api.view('topic_messages', args, { openingRetry }), current));
  assert.equal(calls.length, 3);
  assert.equal(recorder.reads.length, 3);
  assert.ok(recorder.reads[1].transport.display_retry_ms >= 700);
  assert.equal(recorder.reads[2].transport.display_retry_ms, undefined);
});

for (const readClass of ['foreground', 'background']) {
  test(`a display retry joins an active ${readClass} flight and records its actual dispatch once`, async () => {
    const hold = Promise.withResolvers(), foregroundReady = Promise.withResolvers(), joined = Promise.withResolvers();
    const background = readClass === 'background';
    const initialFailures = background ? 2 : 1;
    const { api, recorder, calls } = fixture(count => count <= initialFailures ? answer(500, 'REQUEST_UNCONFIRMED') : hold.promise);
    const share = api.shareView.bind(api);
    api.shareView = (...options) => {
      const answer = share(...options);
      if (typeof options.at(-1) === 'function') joined.resolve();
      return answer;
    };
    const first = displayView(api, 'topic_opening', args, { readClass: 'foreground', onRetry: foregroundReady.resolve });
    await foregroundReady.promise;
    let second;
    if (background) {
      const backgroundReady = Promise.withResolvers();
      second = displayView(api, 'topic_opening', args, { readClass, onRetry: backgroundReady.resolve });
      await backgroundReady.promise;
    }
    const fresh = api.view('topic_opening', args, { readClass });
    const flightStarted = recorder.clock() - recorder.start;
    await joined.promise;
    hold.resolve(answer(200, null, 'aim_admission;dur=0, aim_store;dur=4'));
    await Promise.all([first, second, fresh]);
    assert.equal(calls.length, initialFailures + 1);
    assert.equal(recorder.reads.length, 2);
    assert.equal(recorder.reads[0].transport.failed, 1);
    const read = recorder.reads[1];
    assert.ok(read.start_ms <= flightStarted, 'use the original in-flight request start');
    assert.equal(read.transport.tries, 1);
    assert.equal(read.transport.aim_admission_ms, 0);
    assert.equal(read.transport.aim_store_ms, 4);
    assert.ok(read.transport.display_retry_ms >= 700);
  });
}

test('a retry attached as a shared reply settles retains the original end', () => {
  let now = 0;
  const recorder = new TopicOpeningTiming('switch', { clock: () => now, Observer: null });
  now = 20;
  const transport = recorder.transportRead('topic_opening', 'initial', false);
  transport.dispatch();
  now = 40;
  transport.end();
  assert.deepEqual(recorder.reads, []);
  now = 60;
  transport.observeRetry(() => 750);
  const [read] = recorder.reads;
  assert.deepEqual([read.start_ms, read.end_ms, read.transport.tries, read.transport.display_retry_ms],
    [20, 40, 1, 750]);
  assert.equal(recorder.pending, 0);
});
