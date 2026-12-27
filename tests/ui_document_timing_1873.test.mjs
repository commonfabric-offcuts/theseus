import assert from 'node:assert/strict';
import test from 'node:test';
import { TopicOpeningTiming } from '../web/action-timing.mjs';

const navigation = {
  startTime: 10, domainLookupStart: 11, domainLookupEnd: 12.25, connectStart: 13,
  secureConnectionStart: 15, connectEnd: 18, requestStart: 19, responseStart: 23, responseEnd: 24,
};
const fields = {
  document_dns_ms: 1.25, document_connect_ms: 5, document_tls_ms: 3,
  document_request_start_ms: 9, document_response_start_ms: 13, document_response_end_ms: 14,
};
const phases = row => Object.fromEntries(Object.entries(row).filter(([key]) => key in fields));

async function opening(nav, { kind = 'cold', build = 'test-build', serverBuild = 'test-build',
  confirmedBuild = () => build, beforePublish } = {}) {
  const reports = [], callbacks = [];
  const perf = {
    timeOrigin: 1000, getEntriesByType: () => nav ? [nav] : [],
    getEntriesByName: () => [{ responseEnd: 25 }],
  };
  const timing = new TopicOpeningTiming(kind, {
    clock: () => 40, started: 20, perf, Observer: null, later: fn => callbacks.push(fn),
  });
  timing.modulesRan(kind === 'cold' ? '/app.mjs' : null, 27);
  timing.burstAnswered();
  const options = { topicId: 'topic', messageCount: 3, build, serverBuild, confirmedBuild, current: () => true,
    send: row => reports.push(row) };
  timing.finish(options);
  timing.finish(options);
  assert.equal(reports.length, 0);
  beforePublish?.();
  for (const publish of callbacks) await publish();
  assert.equal(reports.length, 1);
  return reports[0];
}

test('cold openings use durations for connections and navigation-relative offsets for the response', async () => {
  const row = await opening(navigation);
  assert.deepEqual(phases(row), fields);
  assert.equal(row.document_ms, 14);
  assert.equal(row.script_loaded_ms, 15);
  assert.equal(row.script_ran_ms, 17);
});

test('equal marks preserve zero durations and independent first and last bytes', async () => {
  const row = await opening({ ...navigation, domainLookupStart: 12.25, connectStart: 18, secureConnectionStart: 18 });
  assert.deepEqual(phases(row), { ...fields, document_dns_ms: 0, document_connect_ms: 0, document_tls_ms: 0 });
  const zero = await opening(Object.fromEntries(Object.keys(navigation).map(key => [key, 0])));
  assert.deepEqual(phases(zero), { document_dns_ms: 0, document_connect_ms: 0, document_tls_ms: null,
    document_request_start_ms: 0, document_response_start_ms: 0, document_response_end_ms: 0 });
  assert.equal(zero.document_ms, 0);
});

test('missing marks stay null without erasing other phases', async () => {
  const row = await opening({ ...navigation, domainLookupStart: null, connectEnd: undefined,
    requestStart: null, responseStart: undefined });
  assert.deepEqual(phases(row), { ...fields, document_dns_ms: null, document_connect_ms: null,
    document_tls_ms: null, document_request_start_ms: null, document_response_start_ms: null });
  assert.equal((await opening({ ...navigation, secureConnectionStart: 0 })).document_tls_ms, null);
  const incomplete = await opening({ ...navigation, responseEnd: null, connectStart: undefined });
  assert.deepEqual(phases(incomplete), { ...fields, document_connect_ms: null, document_response_end_ms: null });
  assert.equal(incomplete.document_ms, null);
  const missing = await opening(null);
  assert.deepEqual(phases(missing), Object.fromEntries(Object.keys(fields).map(key => [key, null])));
  assert.equal(missing.document_ms, null);
});

test('switches and unconfirmed or mismatched server builds omit every optional document phase', async () => {
  const warm = await opening(navigation, { kind: 'switch' });
  assert.deepEqual(phases(warm), {});
  assert.equal(warm.document_ms, null);
  for (const serverBuild of ['previous', null, 'unversioned']) {
    const row = await opening(navigation, { serverBuild, build: serverBuild === 'unversioned' ? serverBuild : 'test-build' });
    assert.deepEqual(phases(row), {});
    assert.equal(row.document_ms, 14);
  }
});

test('a rollback observed before or during deferred publishing sends one legacy opening', async () => {
  for (const beforeCallback of [true, false]) {
    let confirmed = 'test-build';
    const rollback = () => { confirmed = 'previous'; };
    const pending = opening(navigation, {
      confirmedBuild: () => confirmed, beforePublish: beforeCallback ? rollback : undefined,
    });
    // Once the callback has started, it must still await task timing before sending.
    if (!beforeCallback) rollback();
    const row = await pending;
    assert.deepEqual(phases(row), {});
    assert.equal(row.document_ms, 14);
    assert.equal(row.script_loaded_ms, 15);
    assert.equal(row.script_ran_ms, 17);
  }
});
