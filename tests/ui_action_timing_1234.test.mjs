import test from 'node:test';
import assert from 'node:assert/strict';
import { ActionTimings, TopicOpeningTiming, actionReporter, finishPaint, timingCall } from '../web/action-timing.mjs';
import { Api, AttemptError } from '../web/api.mjs';
import { AskChoices } from '../web/ask-choice-controls.mjs';
import { OutlineMenus } from '../web/outline-menus.mjs';
import { RailMenuCommands } from '../web/rail-menu-commands.mjs';
import { RecoveryJournal, openJournal } from '../web/journal.mjs';
import { Editor } from '../web/editor.mjs';
import { Reactions } from '../web/reactions.mjs';
import { healthLines } from '../web/health.mjs';
import { TeamPage } from '../web/team-page.mjs';
import { WikiPageFrame } from '../web/wiki-page-frame.mjs';
import { WikiFirstTabPreviews } from '../web/wiki-first-tab-previews.mjs';
import { WikiPageDocuments } from '../web/wiki-page-documents.mjs';
import { TopicKnowledge } from '../web/topic-knowledge.mjs';
import { StackFeed } from '../web/stack-feed.mjs';
import { miniDocument } from './fixtures/mini_dom.mjs';

const flush = async () => { for (let n = 0; n < 12; n++) await Promise.resolve(); };
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };
function fixture(extra = {}) {
  let clock = 0, serial = 0;
  const timers = new Map(), frames = new Map(), sent = [];
  const owner = new ActionTimings({ instanceId: 'instance', build: 'loaded-build', uuid: () => `id-${++serial}`,
    now: () => clock, wall: () => 1000000 + clock, Observer: null,
    timers: { setTimeout: (fn, ms) => { const id = ++serial; timers.set(id, { fn, ms }); return id; }, clearTimeout: id => timers.delete(id) },
    frame: fn => { const id = ++serial; frames.set(id, fn); return id; }, cancelFrame: id => frames.delete(id),
    report: async (records, operation_id) => { sent.push({ records, operation_id }); return { instance_id: 'instance', kind: 'performance.record', operation_id, recorded: true, status: 'committed' }; },
    burden: () => ({ loaded_messages: 30, retained_messages: 300, rendered_cards: 24, window_limit: 300 }), ...extra });
  return { owner, timers, frames, sent, advance: ms => { clock += ms; }, frame: () => { const callbacks = [...frames.values()]; frames.clear(); callbacks.forEach(fn => fn()); } };
}

test('overlapping actions retain their operations, DOM endpoints and two later frame callbacks', async () => {
  const f = fixture(), a = f.owner.begin('thumb'), b = f.owner.begin('send');
  a.link('thumb-operation'); b.link('send-operation', 'submission');
  f.advance(12); a.endpoint('thumb_pending_dom'); b.endpoint('send_pending_dom'); a.finish();
  assert.equal(a.row.outcome, 'running'); assert.equal(b.row.outcome, 'running');
  f.advance(4); f.frame(); assert.equal(a.row.outcome, 'running');
  f.advance(4); f.frame(); assert.equal(a.row.outcome, 'complete'); assert.equal(b.row.outcome, 'running');
  assert.deepEqual(a.row.operations, ['thumb-operation']); assert.deepEqual(b.row.operations, ['send-operation']);
  assert.deepEqual(a.row.phases.filter(p => p.name.startsWith('frame')).map(p => [p.name, p.request, p.at_ms]), [['frame1', 'thumb_pending_dom', 16], ['frame2', 'thumb_pending_dom', 20]]);
  await f.owner.flush(); assert.equal(f.sent[0].records.length, 2);
  assert.equal(f.sent[0].records[1].build, 'loaded-build'); assert.equal(f.sent[0].records[1].burden.retained_messages, 300);
});

test('a synchronous report failure retries immutable payload and operation; later observations stay dirty', async () => {
  const calls = []; let fail = true;
  const f = fixture({ report: (records, operation_id) => { calls.push({ records, operation_id }); if (fail) throw Error('offline'); return { instance_id: 'instance', operation_id, kind: 'performance.record', recorded: true, status: 'committed' }; } });
  const a = f.owner.begin('send');
  assert.equal(await f.owner.flush(), false); assert.equal(f.owner.reporting, null);
  a.link('later-operation'); a.finish(); fail = false;
  assert.equal(await f.owner.flush(), true); assert.deepEqual(calls[1], calls[0]);
  assert.equal(f.owner.dirty.size, 1, 'newer sequence is still owed');
  await f.owner.flush(); assert.notEqual(calls[2].operation_id, calls[0].operation_id);
  assert.deepEqual(calls[2].records[0].operations, ['later-operation']); assert.equal(calls[2].records[0].report_failures, 1);
});


function timingTransport(fetcher) {
  const api = new Api('fixture-token', fetcher, async () => {});
  return actionReporter({
    instanceId: 'instance',
    send: envelope => api.command(envelope),
    authority: () => ({ authority_id: 'authority', authority_epoch: 'epoch' }),
  });
}

function timingReceipt(envelope) {
  return Response.json({ instance_id: 'instance', operation_id: envelope.operation_id,
    kind: 'performance.record', recorded: true, status: 'committed' });
}

for (const [status, code] of [[503, 'SERVER_BUSY'], [200, 'DATABASE_BUSY']]) {
  test('topic opening counts one lost upload after four ' + code + ' attempts and reports it on the next batch', async () => {
    const attempts = [], jobs = [];
    let refuseOpening = true;
    const report = timingTransport(async (_url, options) => {
      const envelope = JSON.parse(options.body);
      attempts.push(envelope);
      if (envelope.args.records[0].kind === 'topic_open' && refuseOpening) {
        return Response.json({ recorded: false, status: 'retryable', error: { code, retryable: true } }, { status });
      }
      return timingReceipt(envelope);
    });
    const f = fixture({ report });
    const open = new TopicOpeningTiming('switch', { clock: () => 25, perf: null, Observer: null,
      later: job => jobs.push(job) });
    const openingSettled = deferred();
    const options = { topicId: 'fixture-topic', messageCount: 4, build: 'loaded-build', actions: f.owner,
      current: () => true, send: row => {
        const attempt = report([row], row.id);
        void attempt.then(openingSettled.resolve, openingSettled.resolve);
        return attempt;
      } };

    open.finish(options);
    open.finish(options);
    assert.equal(jobs.length, 1);
    await jobs.shift()();
    await openingSettled.promise;
    await flush();
    assert.equal(attempts.length, 4);
    assert.ok(attempts.every(attempt => attempt.operation_id === attempts[0].operation_id));
    assert.deepEqual(attempts[3], attempts[0]);
    assert.equal(f.owner.failedReports, 1);
    assert.equal(f.owner.flight, null);

    refuseOpening = false;
    const next = new TopicOpeningTiming('switch', { clock: () => 30, perf: null, Observer: null,
      later: job => jobs.push(job) });
    next.finish(options);
    await jobs.shift()();
    assert.equal(attempts.length, 5);
    assert.equal(f.owner.failedReports, 1);

    f.owner.begin('send');
    assert.equal(await f.owner.flush(), true);
    assert.equal(attempts.length, 6);
    const [row] = attempts[5].args.records;
    assert.equal(row.kind, 'send');
    assert.equal(row.report_failures, 1);
  });
}

test('an action batch survives four refused attempts and confirms on its next flush', async () => {
  const attempts = [];
  const report = timingTransport(async (_url, options) => {
    const envelope = JSON.parse(options.body);
    attempts.push(envelope);
    if (attempts.length <= 4) {
      return Response.json({ recorded: false, error: { code: 'SERVER_BUSY', retryable: true } }, { status: 503 });
    }
    return timingReceipt(envelope);
  });
  const f = fixture({ report });
  const action = f.owner.begin('send');

  assert.equal(await f.owner.flush(), false);
  assert.equal(attempts.length, 4);
  assert.equal(f.owner.failedReports, 1);
  assert.ok(f.owner.dirty.has(action.row.id));
  assert.equal(await f.owner.flush(), true);
  assert.equal(attempts.length, 5);
  for (const attempt of attempts) assert.deepEqual(attempt, attempts[0]);
  assert.equal(f.owner.flight, null);
  assert.equal(f.owner.dirty.size, 0);
});

test('mismatched receipt is not reporting success and concurrent flush shares one flight', async () => {
  const gate = deferred(); let calls = 0;
  const f = fixture({ report: () => { calls++; return gate.promise; } });
  f.owner.begin('send'); const first = f.owner.flush(), second = f.owner.flush(); await flush(); assert.equal(calls, 1);
  gate.resolve({ instance_id: 'foreign', operation_id: f.owner.flight.id, kind: 'performance.record', recorded: true, status: 'committed' });
  assert.equal(await first, false); assert.equal(await second, false); assert.equal(f.owner.dirty.size, 1);
});

test('retirement cancels old frames and a missing frame times out rather than completing', () => {
  const f = fixture(), a = f.owner.begin('reply_open'); a.endpoint('reply_focused');
  const old = [...f.frames.values()][0]; a.retire(); old();
  assert.equal(a.row.outcome, 'incomplete'); assert.equal(a.row.failure, 'retired');
  assert.equal(a.row.phases.some(p => p.name === 'frame1'), false);
  const b = f.owner.begin('send'); b.endpoint('send_canonical_dom'); b.finish();
  const timeout = [...f.timers.values()].find(t => t.ms === 60000); timeout.fn();
  assert.equal(b.row.outcome, 'incomplete'); assert.equal(b.row.failure, 'timeout');
  f.frame(); f.frame(); assert.equal(b.row.outcome, 'incomplete', 'late frames cannot turn timeout into completion');
});

test('local cap, phase omission and batch cap are explicit and retain endpoints', async () => {
  const f = fixture(); for (let n = 0; n < 130; n++) f.owner.begin('thumb');
  assert.equal(f.owner.records.size, 128); assert.equal(f.owner.localDropped, 2);
  const trace = [...f.owner.records.values()].at(-1);
  for (let n = 0; n < 60; n++) trace.mark('response_decoded', { request: `request-${n}`, operation: `operation-${n}` });
  trace.endpoint('thumb_confirmed_dom'); trace.finish(); f.frame(); f.frame();
  const record = trace.snapshot(); assert.ok(record.dropped_phases > 0); assert.equal(record.lost_records, 2);
  assert.ok(record.phases.some(p => p.name === 'thumb_confirmed_dom')); assert.ok(Buffer.byteLength(JSON.stringify(record)) <= 4096);
  await f.owner.flush(); assert.equal(f.sent[0].records.length, 16);
});

test('a crowded send keeps each request and its canonical paint in the reported timing', async () => {
  const f = fixture(), trace = f.owner.begin('send');
  const requests = [];
  const api = new Api('fixture-token', async (url, options) => {
    requests.push({
      request: new URL(url, 'https://fixture.test').searchParams.get('__aim_timing'),
      operation: JSON.parse(options.body).operation_id,
    });
    f.advance(5);
    return new Response(JSON.stringify({ recorded: true, status: 'committed' }),
      { headers: { 'Server-Timing': 'aim_admission;dur=1.5, aim_store;dur=3.25' } });
  });

  for (const operation of ['save', 'prepare', 'send']) {
    for (let write = 0; write < 2; write++) {
      trace.count('journal_writes');
      for (const name of ['journal_queue', 'journal_put', 'journal_transaction']) trace.mark(name);
    }
    await api.command({ operation_id: operation, kind: 'message.send', args: {} }, { timing: trace });
  }
  trace.endpoint('send_canonical_dom');
  trace.mark('composer_settled');
  trace.finish();
  f.frame();
  f.frame();
  await f.owner.flush();

  const [record] = f.sent[0].records;
  assert.equal(requests.length, 3);
  assert.equal(record.counts.journal_writes, 6);
  for (const name of ['fetch_dispatch', 'response_headers', 'server_admission', 'server_store']) {
    assert.deepEqual(record.phases.filter(phase => phase.name === name).map(({ request, operation }) => ({
      request, operation,
    })), requests, name);
  }
  for (const name of ['send_canonical_dom', 'composer_settled', 'action_end', 'frame1', 'frame2']) {
    assert.ok(record.phases.some(phase => phase.name === name), name);
  }
  assert.ok(record.dropped_phases > 0);
  assert.ok(record.phases.length <= 32);
  assert.ok(Buffer.byteLength(JSON.stringify(record)) <= 4096);
});

test('byte trimming drops diagnostic phases before request and paint milestones', () => {
  const f = fixture(), trace = f.owner.begin('send');
  const required = ['fetch_dispatch', 'response_headers', 'server_admission', 'server_store'];
  for (let request = 1; request <= 3; request++) {
    const fields = { request: 'r'.repeat(60) + request, operation: 'o'.repeat(60) + request };
    for (const name of required) trace.mark(name, fields);
    trace.mark('response_decoded', fields);
    trace.mark('api_queue');
    trace.mark('journal_transaction');
    trace.mark('session_queue');
  }
  trace.endpoint('send_canonical_dom');
  trace.finish();
  f.frame();
  f.frame();

  assert.ok(trace.row.phases.length < 32, 'the count cap did not trim this record');
  assert.equal(trace.row.dropped_phases, 0);
  assert.ok(Buffer.byteLength(JSON.stringify(trace.row)) > 4096);
  const record = trace.snapshot();
  for (const name of required) assert.equal(record.phases.filter(phase => phase.name === name).length, 3, name);
  assert.ok(record.phases.some(phase => phase.name === 'send_canonical_dom'));
  assert.ok(record.dropped_phases > 0);
  assert.ok(Buffer.byteLength(JSON.stringify(record)) <= 4096);
});

for (const steps of [
  ['draft.save', 'message.prepare', 'message.send'],
  ['message.prepare', 'message.send', 'read'],
  ['draft.save', 'message.prepare', 'message.send', 'read'],
]) {
  test(`the byte cap keeps every request in a full-length ${steps.join(', ')} trace`, async () => {
    const f = fixture({ uuid: () => crypto.randomUUID(), build: 'a'.repeat(20), wall: () => 1797344238123 });
    const trace = f.owner.begin('send'), requests = [], operations = new Map();
    const advance = ms => f.advance(ms + 0.0999999642372);
    const journal = () => {
      for (const name of ['journal_queue', 'journal_queue', 'journal_put', 'journal_transaction', 'journal_backend']) {
        trace.mark(name, { duration_ms: 2.0999999642372 });
      }
    };
    const api = new Api('fixture-token', async (url, options) => {
      const request = new URL(url, 'https://fixture.test').searchParams.get('__aim_timing');
      requests.push(request);
      operations.set(request, JSON.parse(options.body).operation_id ?? null);
      advance(340);
      return new Response(JSON.stringify({ recorded: true, status: 'committed' }),
        { headers: { 'Server-Timing': 'aim_admission;dur=0.123, aim_store;dur=691.234' } });
    });

    trace.link(null, crypto.randomUUID());
    trace.endpoint('send_pending_dom');
    trace.mark('session_queue', { duration_ms: 1.0999999642372 });
    journal();
    journal();
    advance(20);
    trace.endpoint('composer_settled');
    for (let frame = 0; frame < 2; frame++) {
      advance(16);
      f.frame();
    }
    for (const step of steps) {
      advance(0.1);
      if (step === 'read') await api.attempt('/api/view', { name: 'topic' }, { timing: trace });
      else {
        await api.command({ kind: step, operation_id: crypto.randomUUID(), args: {} }, { timing: trace });
        journal();
      }
    }
    advance(40);
    trace.endpoint('send_canonical_dom');
    trace.finish();
    for (let frame = 0; frame < 2; frame++) {
      advance(16);
      f.frame();
    }
    const before = JSON.stringify(trace.row);
    assert.ok(Buffer.byteLength(before) > 4096, 'this shape must exercise byte trimming');
    await f.owner.flush();

    const [record] = f.sent[0].records;
    assert.equal(requests.length, steps.length);
    const required = ['fetch_dispatch', 'response_headers', 'server_store'];
    if (steps.length === 3) required.push('server_admission');
    for (const name of required) {
      assert.deepEqual(record.phases.filter(phase => phase.name === name).map(phase => phase.request), requests, name);
    }
    const dispatches = record.phases.filter(phase => phase.name === 'fetch_dispatch');
    assert.deepEqual(dispatches.map(phase => phase.call), steps.map(step => step === 'read' ? 'topic' : step));
    for (const phase of dispatches) {
      assert.equal(phase.operation, operations.get(phase.request), 'the dispatch keeps the request-to-operation link');
    }
    for (const phase of record.phases.filter(phase => operations.has(phase.request) && phase.operation !== null)) {
      assert.equal(phase.operation, operations.get(phase.request));
    }
    for (const name of ['send_pending_dom', 'composer_settled', 'send_canonical_dom', 'action_end']) {
      assert.ok(record.phases.some(phase => phase.name === name), name);
    }
    assert.equal(record.phases.filter(phase => phase.name === 'frame1').length, 3);
    assert.equal(record.phases.filter(phase => phase.name === 'frame2').length, 3);
    assert.ok(record.dropped_phases > 0);
    assert.ok(Buffer.byteLength(JSON.stringify(record)) <= 4096);
    assert.equal(JSON.stringify(trace.row), before, 'only the reported snapshot may lose precision');
  });
}

test('idle windows and long tasks report support, gaps and overlap without CPU claims', () => {
  let observer;
  class Observer { constructor(callback) { this.callback = callback; observer = this; } observe() {} disconnect() {} }
  const f = fixture({ Observer }); f.owner.observe(); const a = f.owner.begin('send');
  f.advance(5500); const sample = [...f.timers.values()].find(t => t.ms === 5000); sample.fn();
  observer.callback({ getEntries: () => [{ startTime: 1, duration: 100 }] });
  assert.equal(a.row.support.long_tasks, true); assert.equal(a.row.long_tasks.count, 1); assert.equal(a.row.long_tasks.duration_ms, 100);
  const idle = [...f.owner.records.values()].find(t => t.row.kind === 'idle'); assert.equal(idle.row.idle.maximum_gap_ms, 500);
  assert.equal(idle.row.support.frames, true); assert.equal(Object.hasOwn(idle.row, 'cpu'), false);
});

test('observer and recorder failures cannot refuse an owner using timingCall', () => {
  assert.equal(timingCall({ mark() { throw Error('diagnostics'); } }, 'mark', 'input'), undefined);
  const f = fixture({ Observer: class { observe() { throw Error('unsupported'); } disconnect() {} } });
  f.owner.observe(); assert.equal(f.owner.support.long_tasks, false);
});

test('actual Api attempts preserve one operation through busy retry and separate each request and clock', async () => {
  const f = fixture(), trace = f.owner.begin('send'), calls = []; let serial = 0;
  const api = new Api('secret', async (url, options) => {
    calls.push({ url, body: JSON.parse(options.body) }); f.advance(5);
    return new Response(JSON.stringify(++serial === 1 ? { recorded: false, error: { code: 'SERVER_BUSY' } } : { recorded: true, status: 'committed' }), { headers: { 'Server-Timing': 'aim_admission;dur=1.5, aim_store;dur=3.25' } });
  }, async () => { f.advance(20); });
  const envelope = { operation_id: 'same-operation', kind: 'message.send', args: {} };
  await api.command(envelope, { timing: trace });
  assert.equal(calls.length, 2); assert.deepEqual(calls[0].body, calls[1].body); assert.notEqual(calls[0].url, calls[1].url);
  assert.deepEqual(trace.row.operations, ['same-operation']); assert.equal(trace.row.counts.requests, 2); assert.equal(trace.row.counts.retries, 1);
  assert.equal(trace.row.phases.filter(p => p.name === 'response_decoded').length, 2);
  assert.ok(trace.row.phases.some(p => p.name === 'server_store' && p.clock === 'server' && p.at_ms === 0 && p.duration_ms === 3.25));
  assert.ok(trace.row.phases.some(p => p.name === 'api_busy_wait' && p.duration_ms === 20));
  assert.doesNotMatch(JSON.stringify(trace.snapshot()), /secret|api\/command/);
});

test('journal queue wait ends at admission; skipped writes are not backend puts', async () => {
  const f = fixture(), a = f.owner.begin('send'), b = f.owner.begin('send'), gate = deferred(), rows = [];
  const journal = new RecoveryJournal({ put: async row => { rows.push(row); if (rows.length === 1) await gate.promise; } }, 'tab');
  const snapshot = { key: 'key', context: { instanceId: 'instance', actor: 'person' }, draft: {} };
  const first = journal.save(snapshot, () => false, a); await flush();
  const second = journal.save(snapshot, () => false, b); f.advance(30); await flush(); assert.equal(b.row.counts.backend_puts, 0);
  gate.resolve(); await first; await second;
  assert.equal(b.row.counts.backend_puts, 1); assert.ok(b.row.phases.some(p => p.name === 'journal_queue' && p.duration_ms === 30));
  await journal.save(snapshot, () => true, b); assert.equal(b.row.counts.backend_puts, 1);
  assert.doesNotMatch(JSON.stringify(rows), /elapsed_ms|overhead_ms/, 'diagnostics never enter durable editor writing');
});

test('actual IndexedDB put success is distinct from the transaction completion still awaited by save', async t => {
  const savedNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator'), savedIDB = globalThis.indexedDB;
  const holds = new Map();
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { locks: { request: (name, _options, callback) => { holds.set(name, true); return Promise.resolve(callback({ name })).finally(() => holds.delete(name)); }, query: async () => ({ held: [...holds.keys()].map(name => ({ name })) }) } } });
  let tx, write;
  globalThis.indexedDB = { open: () => { const request = {}; queueMicrotask(() => { request.result = { close() {}, transaction: () => {
    tx = { durability: 'strict', objectStore: () => ({ get: () => { const get = {}; queueMicrotask(() => get.onsuccess({ target: { result: undefined } })); return get; }, put: () => { write = {}; return write; } }), abort() { this.onabort(); } }; return tx;
  } }; request.onsuccess(); }); return request; } };
  t.after(() => { Object.defineProperty(globalThis, 'navigator', savedNavigator); globalThis.indexedDB = savedIDB; });
  const f = fixture(), trace = f.owner.begin('send');
  const journal = await openJournal({ instanceId: 'instance', actor: 'person', win: { addEventListener() {} } }); t.after(() => journal.close());
  const editor = new Editor({ instanceId: 'instance', actor: 'person', sourceRef: { kind: 'topic', id: 'topic' }, topicId: 'topic', kind: 'reply' }, { id: 'draft', generation: 'generation', revision: 0, body: 'private writing' });
  let settled = false; const saving = journal.save(editor.snapshot(), () => false, trace).then(() => { settled = true; }); await flush();
  assert.ok(write); assert.equal(trace.row.counts.journal_writes, 1); assert.equal(trace.row.counts.journal_transactions, 1);
  f.advance(10); write.onsuccess(); await flush(); assert.equal(settled, false);
  assert.ok(trace.row.phases.some(p => p.name === 'journal_put' && p.duration_ms === 10)); assert.equal(trace.row.phases.some(p => p.name === 'journal_transaction'), false);
  f.advance(5); tx.oncomplete(); await saving; assert.equal(settled, true);
  assert.ok(trace.row.phases.some(p => p.name === 'journal_transaction' && p.duration_ms === 15));
});

test('thumb pending and learned DOM owners get the same explicit context; failed read stays incomplete', async () => {
  for (const readFailed of [false, true]) {
    const f = fixture(), trace = f.owner.begin('thumb'), contexts = [];
    const reactions = new Reactions({ instanceId: 'instance', authority: () => ({ authority_id: 'authority', authority_epoch: 'epoch' }),
      api: { command: async (_envelope, options) => { contexts.push(options.timing); return { status: 'committed', result: {} }; }, view: async (_name, _args, options) => { contexts.push(options.timing); if (readFailed) throw Error('read failed'); return { instance_id: 'instance', message_id: 'message' }; } },
      changed: (_id, timing, endpoint) => { if (timing) timing.endpoint(endpoint); }, learned() {} });
    await reactions.thumb({ id: 'message', reactions: { version: 0, thumbs: [], answers: [], thumb_revision: 0, answer_revision: 0 } }, true, null, trace);
    f.frame(); f.frame(); assert.deepEqual(contexts, [trace, trace]);
    assert.equal(trace.row.outcome, readFailed ? 'incomplete' : 'complete');
    assert.equal(trace.hasEndpoint('thumb_confirmed_dom'), !readFailed);
  }
});

test('Health exposes incomplete and drop limits alongside own slowest observations', () => {
  const f = fixture(), trace = f.owner.begin('send'); trace.finish('incomplete', 'timeout');
  const row = trace.snapshot(), now = 1000000;
  const line = healthLines({ runner: {}, agents: [], tab_performance: { retained: 1, record_limit: 256, retention_ms: 3600000, window_start_ms: now, window_end_ms: now,
    counts: { complete: 0, failed: 0, incomplete: 1, running: 0 }, cap_dropped: 2, expired: 3, local_lost: 4, report_failures: 5, slowest: [row], unfinished: [row] } }, { now }).find(row => row.key === 'action-timing');
  assert.match(line.summary, /1 recorded/); assert.match(line.details.join(' '), /1 incomplete/); assert.match(line.details.join(' '), /at least 4 local drops/);
  assert.match(line.details.join(' '), /Frame callbacks do not prove pixels/); assert.match(line.details.join(' '), /loaded build loaded-build/);
});

test('a crowded reply open spends bytes on one call name per request and keeps its phases', async () => {
  let id = 0;
  const f = fixture({ uuid: () => String(++id).padStart(36, 'a') });
  const trace = f.owner.begin('reply_open');
  const names = ['topic_messages', 'message_acts', 'stack_positions'];
  const api = new Api('fixture-token', async () => {
    f.advance(120);
    return new Response(JSON.stringify({ instance_id: 'instance' }),
      { headers: { 'Server-Timing': 'aim_admission;dur=2, aim_store;dur=8' } });
  });
  for (const name of names) {
    for (let n = 0; n < 2; n++) trace.mark('api_queue');
    await api.attempt('/api/view', { name }, { timing: trace });
  }
  trace.finish();

  const original = JSON.stringify(trace.row);
  const withoutCalls = JSON.stringify(trace.row, (key, value) => key === 'call' ? undefined : value);
  const addedBytes = names.reduce((total, name) => total + Buffer.byteLength(`,"call":"${name}"`), 0);
  assert.equal(Buffer.byteLength(original) - Buffer.byteLength(withoutCalls), addedBytes);
  assert.deepEqual(trace.row.phases.filter(phase => phase.call).map(phase => [phase.name, phase.call]),
    names.map(name => ['fetch_dispatch', name]));
  const bytes = Buffer.byteLength(original);
  assert.ok(bytes > 3700 && bytes <= 4096, `crowded trace is ${bytes} bytes`);
  assert.equal(trace.snapshot().phases.length, trace.row.phases.length);
  assert.equal(trace.snapshot().dropped_phases, 0);
});

test('Health shows the slowest named request and latest sends without guessing old or unfinished calls', async () => {
  const f = fixture(), trace = f.owner.begin('send');
  const api = new Api('fixture-token', async (_url, options) => {
    const body = JSON.parse(options.body);
    f.advance(body.name === 'topic_messages' ? 80 : 12);
    return new Response(JSON.stringify({ instance_id: 'instance', recorded: true, status: 'committed' }),
      { headers: { 'Server-Timing': 'aim_admission;dur=2, aim_store;dur=8' } });
  });
  await api.view('topic_messages', { topic_id: 'private-topic' }, { timing: trace });
  await api.command({ operation_id: 'send-op', kind: 'message.send', args: { body: 'private writing' } }, { timing: trace });
  trace.mark('fetch_dispatch', { request: 'unfinished', call: 'workspace_team' });
  trace.mark('api_queue', { call: 'should_not_be_kept' });
  trace.finish();
  const row = trace.snapshot();
  assert.equal(row.phases.find(phase => phase.name === 'api_queue').call, undefined);
  assert.deepEqual(row.phases.filter(phase => phase.call).map(({ name, call }) => [name, call]),
    ['topic_messages', 'message.send', 'workspace_team'].map(call => ['fetch_dispatch', call]));
  for (const phase of row.phases.filter(phase => phase.call)) assert.ok(phase.request);
  assert.doesNotMatch(JSON.stringify(row), /private-topic|private writing|should_not_be_kept/);
  assert.ok(Buffer.byteLength(JSON.stringify(row)) < 3900);
  assert.ok(row.phases.length < 32);

  const oldTab = f.owner.begin('send').snapshot();
  oldTab.outcome = 'complete'; oldTab.build = 'earlier-build';
  const now = 1000000;
  const line = healthLines({ runner: {}, agents: [], tab_performance: {
    retained: 2, record_limit: 256, retention_ms: 3600000, window_start_ms: now, window_end_ms: now,
    counts: { complete: 2, failed: 0, incomplete: 0, running: 0 }, cap_dropped: 0, expired: 0, local_lost: 0,
    report_failures: 0, slowest: [{ ...row, kind: 'reply_open' }], latest_sends: [row, oldTab], unfinished: [],
  } }, { now }).find(line => line.key === 'action-timing');
  const details = line.details.slice(3, 7);
  assert.match(details[0], /^reply_open: 92 ms · complete · slowest call topic_messages 80 ms · loaded build loaded-build/);
  assert.equal(details[1], 'Latest completed send per loaded build:');
  assert.match(details[2], /^send: 92 ms · complete · slowest call topic_messages 80 ms · loaded build loaded-build/);
  assert.match(details[3], /^send: 0 ms · complete · loaded build earlier-build/);
});

test('evicting an already confirmed local observation does not invent an upload loss', async () => {
  const f = fixture();
  for (let n = 0; n < 129; n++) { f.owner.begin('thumb').finish('failed', 'refused'); await f.owner.flush(); }
  assert.equal(f.owner.records.size, 128); assert.equal(f.owner.localDropped, 0);
});

function clocked(extra = {}) {
  let now = 0, serial = 0; const jobs = new Map();
  const f = fixture({ now: () => now, timers: { setTimeout: (fn, ms) => { const id = ++serial; jobs.set(id, { fn, at: now + ms }); return id; }, clearTimeout: id => jobs.delete(id) }, ...extra });
  return { ...f, jobs, async run(ms) { const end = now + ms; for (;;) { const next = [...jobs].filter(([, job]) => job.at <= end).sort((a,b) => a[1].at-b[1].at)[0]; if (!next) break; const [id,job]=next; jobs.delete(id); now=job.at; job.fn(); await flush(); } now=end; await flush(); } };
}
test('an idle tab writes nothing for ten minutes and carries a bounded idle observation on a finished action', async () => {
  const f = clocked(); f.owner.observe(); await f.run(600000); assert.equal(f.sent.length, 0);
  f.owner.begin('thumb').finish('failed', 'refused'); await f.run(10000); assert.equal(f.sent.length, 1);
  assert.ok(f.sent[0].records.some(row => row.kind === 'idle' && row.idle.samples > 0));
  await f.run(120000); assert.equal(f.sent.length, 1, 'sampling after the action does not commit');
});
test('failed reporting parks its original batch until another action, without an idle retry timer', async () => {
  const calls = []; let fail = true;
  const f = clocked({ report: async (records, operation_id) => { calls.push({ records, operation_id }); if (fail) throw Error('offline'); return { instance_id: 'instance', kind: 'performance.record', operation_id, recorded: true, status: 'committed' }; } });
  f.owner.observe(); f.owner.begin('thumb').finish('failed', 'refused'); await f.run(10000); assert.equal(calls.length, 1);
  await f.run(120000); assert.equal(calls.length, 1);
  fail = false; f.owner.begin('send').finish('failed', 'refused'); await f.run(20000); assert.deepEqual(calls[1], calls[0]);
  const total = calls.length; await f.run(120000); assert.equal(calls.length, total);
});
test('1876 delayed long tasks are clipped to each pending card and its own first frame', () => {
  let observer;
  class Observer { constructor(callback) { observer = this; this.callback = callback; } observe() {} disconnect() {} }
  const f = fixture({ Observer });
  f.owner.observe();
  const a = f.owner.begin('send');
  f.advance(10); a.endpoint('send_pending_dom');
  f.advance(30);
  const b = f.owner.begin('send');
  b.endpoint('send_pending_dom');
  const busy = trace => trace.snapshot().phases.find(phase => phase.name === 'send_pending_busy');
  assert.equal(busy(a), undefined);
  f.advance(30); f.frame();
  f.advance(50);
  for (const trace of [a, b]) { trace.endpoint('send_canonical_dom'); trace.finish(); }
  f.frame(); f.frame();
  f.advance(80);
  observer.callback({ getEntries: () => [{ startTime: 5, duration: 50 }, { startTime: 65, duration: 50 }] });
  assert.deepEqual([busy(a).at_ms, busy(a).duration_ms], [10, 50]);
  assert.deepEqual([busy(b).at_ms, busy(b).duration_ms], [0, 20]);
  assert.deepEqual([a.row.long_tasks.duration_ms, b.row.long_tasks.duration_ms], [100, 65]);
  assert.deepEqual([a.row.elapsed_ms, b.row.elapsed_ms], [120, 80]);
  const unsupported = fixture({ Observer: class { static supportedEntryTypes = ['resource']; observe() {} } });
  unsupported.owner.observe();
  const other = unsupported.owner.begin('send');
  other.endpoint('send_pending_dom'); unsupported.frame();
  assert.equal(other.row.support.long_tasks, false);
  assert.equal(busy(other), undefined);
});

test('1876 a crowded send keeps the send decode distinct from the placement read', () => {
  const f = fixture({ uuid: () => crypto.randomUUID() }), trace = f.owner.begin('send');
  trace.endpoint('send_pending_dom');
  trace.endpoint('composer_settled');
  f.frame(); f.frame();
  const send = crypto.randomUUID();
  for (const call of ['submission.prepare', 'message.send', 'topic_messages']) {
    const request = call === 'message.send' ? send : crypto.randomUUID();
    const operation = call === 'topic_messages' ? null : crypto.randomUUID();
    if (operation) trace.link(operation);
    trace.mark('fetch_dispatch', { request, operation, call });
    trace.mark('response_headers', { request, operation });
    trace.mark('response_decoded', { request, operation });
    if (call === 'message.send') trace.span('send_persist')();
    // Journal spans are dropped before any decode. Queue spans force the
    // recorder to distinguish the send from the later placement read.
    for (let i = 0; i < 20; i++) trace.mark('session_queue', { duration_ms: i });
  }
  trace.span('send_page')();
  trace.endpoint('send_canonical_dom'); trace.finish(); f.frame(); f.frame();
  const row = trace.snapshot();
  assert.ok(row.phases.some(p => p.name === 'response_decoded' && p.request === send));
  assert.deepEqual(row.phases.filter(p => p.name === 'fetch_dispatch').map(p => p.call),
    ['submission.prepare', 'message.send', 'topic_messages']);
  for (const name of ['send_persist', 'send_page', 'send_canonical_dom']) assert.ok(row.phases.some(p => p.name === name), name);
  assert.ok(row.dropped_phases > 0 && row.phases.length <= 32 && Buffer.byteLength(JSON.stringify(row)) <= 4096);
});

test('a send refits after pending overlap and final overhead and retries the same bytes', async () => {
  for (const stage of ['pending', 'overhead']) {
    let now = 0, observer;
    const tries = [], bytes = row => Buffer.byteLength(JSON.stringify(row));
    class Observer {
      constructor(callback) { observer = callback; }
      observe() {}
      disconnect() {}
    }
    const f = fixture({ Observer, now: () => now, report: async (records, operation_id) => {
      tries.push(structuredClone({ records, operation_id }));
      if (tries.length === 1) throw Error('offline');
      return { instance_id: 'instance', operation_id, kind: 'performance.record', status: 'committed', recorded: true };
    } });
    f.owner.observe();
    const send = f.owner.begin('send');
    now = 2; send.endpoint('send_pending_dom');
    now = 70; f.frame();
    now = 80; f.frame();
    send.mark('fetch_dispatch', { request: 'send-request', call: 'message.send', operation: 'send-op' });
    send.mark('server_admission', { request: 'send-request', clock: 'server', duration_ms: 3 });
    send.mark('response_decoded', { request: 'send-request' });
    send.span('send_projected')();
    for (let i = 0; i < 14; i++) send.mark('api_queue');
    finishPaint(send, 'send_canonical_dom');
    now = 90; f.frame();
    now = 100; f.frame();
    observer({ getEntries: () => [{ startTime: 0, duration: 60.125 }] });

    const rawBudget = stage === 'pending' ? 4096 : 4094;
    const busy = row => row.phases.find(p => p.name === 'send_pending_busy').duration_ms;
    assert.equal(busy(send.row), null);
    assert.equal(send.row.dropped_phases, 0);
    for (const phase of send.row.phases.filter(p => p.name === 'api_queue')) {
      const left = rawBudget - bytes(send.row);
      if (left <= 0) break;
      phase.request = 'q'.repeat(Math.min(left + 2, 100));
    }
    assert.equal(bytes(send.row), rawBudget);
    const original = structuredClone(send.row);
    const snapshot = send.snapshot.bind(send);
    const beforeOverhead = snapshot();
    assert.equal(busy(beforeOverhead), 58.125);
    if (stage === 'pending') {
      assert.ok(bytes(beforeOverhead) <= 4096);
      assert.equal(beforeOverhead.dropped_phases, 1);
    } else {
      assert.equal(bytes(beforeOverhead), 4096);
      assert.equal(beforeOverhead.dropped_phases, 0);
      send.snapshot = () => { const row = snapshot(); now += 0.375; return row; };
    }
    assert.equal(await f.owner.flush(), false);
    assert.equal(await f.owner.flush(), true);
    assert.deepEqual(tries[1], tries[0]);
    assert.deepEqual(send.row, original);
    const rows = tries[0].records;
    for (const row of rows) assert.ok(bytes(row) <= 4096 && row.phases.length <= 32);
    const sent = rows.find(row => row.kind === 'send');
    assert.equal(busy(sent), 58.125);
    assert.equal(sent.dropped_phases, 1);
    if (stage === 'overhead') assert.ok(sent.overhead_ms > 0);
    for (const name of ['response_decoded', 'server_admission', 'send_projected', 'send_canonical_dom'])
      assert.ok(sent.phases.some(p => p.name === name), name);
  }
});

test('delayed long-task enrichment preserves the completed interval and excludes tasks wholly after it', () => {
  let observer; class Observer { constructor(callback) { this.callback=callback; observer=this; } observe() {} disconnect() {} }
  const f = fixture({ Observer }); f.owner.observe(); const trace=f.owner.begin('send'); f.advance(10); trace.endpoint('send_canonical_dom'); trace.finish();
  f.advance(5); f.frame(); f.advance(5); f.frame(); assert.equal(trace.row.outcome,'complete'); assert.equal(trace.row.elapsed_ms,20);
  f.advance(80); observer.callback({ getEntries: () => [{ startTime:5,duration:10 }] });
  assert.equal(trace.row.long_tasks.count,1); assert.equal(trace.row.elapsed_ms,20,'observer delivery is not action completion');
  observer.callback({ getEntries: () => [{ startTime:30,duration:10 }] }); assert.equal(trace.row.long_tasks.count,1); assert.equal(trace.row.elapsed_ms,20);
});


test('a diagnostic retry preserves its entire envelope including the authority observed on first dispatch', async () => {
  const sent = []; let epoch = 'old';
  const report = actionReporter({ instanceId:'instance', authority:()=>({authority_id:'authority',authority_epoch:epoch}), send: envelope => { sent.push(envelope); return Promise.resolve({}); } });
  const records=[{id:'record',sequence:1}]; await report(records,'one'); epoch='new'; records[0].sequence=2; await report(records,'one');
  assert.deepEqual(sent[1],sent[0]); assert.equal(sent[1].expected.authority.authority_epoch,'old'); assert.equal(sent[1].args.records[0].sequence,1);
  await report(records,'two'); assert.equal(sent[2].expected.authority.authority_epoch,'new');
});

test('late publication after a measurement timeout cannot replace its incomplete outcome or interval', () => {
  const f=fixture(), trace=f.owner.begin('send'); f.advance(20); trace.finish('incomplete','timeout');
  f.advance(80); trace.endpoint('send_canonical_dom'); trace.finish('complete'); f.frame(); f.frame();
  assert.equal(trace.row.outcome,'incomplete'); assert.equal(trace.row.failure,'timeout'); assert.equal(trace.row.elapsed_ms,20);
  assert.equal(trace.hasEndpoint('send_canonical_dom'),false);
});

for (const mode of ['complete', 'failed', 'incomplete', 'frame-settle']) {
  test(`an advancing clock seals one ${mode} endpoint before delayed long-task enrichment`, () => {
    let clock = 0, observer;
    class Observer { constructor(callback) { observer = this; this.callback = callback; } observe() {} disconnect() {} }
    const f = fixture({ now: () => ++clock, Observer });
    f.owner.observe(); const trace = f.owner.begin('send');
    if (mode === 'frame-settle') {
      trace.endpoint('send_canonical_dom'); trace.finish(); f.frame(); f.frame();
    } else trace.finish(mode, mode === 'complete' ? null : mode === 'incomplete' ? 'timeout' : 'refused');
    const completed = { elapsed_ms: trace.row.elapsed_ms, end: trace.start + trace.row.elapsed_ms,
      outcome: trace.row.outcome, failure: trace.row.failure };
    const interval = () => ({ elapsed_ms: trace.row.elapsed_ms, end: trace.terminalAt,
      outcome: trace.row.outcome, failure: trace.row.failure });
    const atCompletion = interval(); clock += 100;
    observer.callback({ getEntries: () => [{ startTime: trace.start, duration: completed.elapsed_ms + 1000 }] });
    const afterOverlap = interval(), overlap = { ...trace.row.long_tasks };
    observer.callback({ getEntries: () => [{ startTime: completed.end + 0.5, duration: 10 }] });
    assert.deepEqual({ atCompletion, afterOverlap, afterLater: interval() },
      { atCompletion: completed, afterOverlap: completed, afterLater: completed }, 'completion and enrichment use the same original endpoint');
    assert.deepEqual(overlap, { count: 1, duration_ms: completed.elapsed_ms }, 'overlap clips to the completed interval');
    assert.deepEqual(trace.row.long_tasks, overlap, 'a wholly later entry is excluded');
  });
}

for (const mode of ['fresh', 'joined', 'retried']) {
  test(`Team opening names the ${mode} shared Agents read in Health without tagging the URL`, async t => {
    let now = 100;
    t.mock.method(performance, 'now', () => now);
    const f = fixture({ now: () => now }), calls = [], urls = [];
    const attempts = mode === 'retried' ? 2 : 1;
    const reached = Array.from({ length: attempts }, deferred);
    const responses = Array.from({ length: attempts }, deferred);
    const headers = { 'Server-Timing': 'aim_admission;dur=1.5, aim_store;dur=3.25' };
    const api = new Api('secret', async (url, options) => {
      calls.push(JSON.parse(options.body));
      if (url === '/api/command') return new Response('{}');
      const attempt = urls.push(url) - 1;
      reached[attempt].resolve();
      return responses[attempt].promise;
    }, async () => { now += 29; });
    const args = { workspace_id: 'room', directory_count: true };
    const preexisting = mode === 'joined' ? api.view('workspace_team', args) : null;
    if (preexisting) {
      await reached[0].promise;
      now += 50;
    }

    const timing = f.owner.begin('agents_open');
    const doc = miniDocument(), host = Object.assign(doc.byId('team'), { ownerDocument: doc });
    const page = new TeamPage({ host, workspace: 'room', read: (name, args, timing) => api.view(name, args, { timing }) });
    page.grid.contains = page.additions.grid.contains = () => false;
    const open = page.load(timing);
    await reached[0].promise;

    if (preexisting) await api.command({ kind: 'performance.record', operation_id: 'earlier-batch' });
    const likewise = preexisting ? api.view('workspace_team', args) : null;
    if (mode === 'retried') {
      now += 13;
      responses[0].resolve(Response.json({ recorded: false, error: { code: 'SERVER_BUSY' } }, { status: 503, headers }));
      await reached[1].promise;
    }
    now = mode === 'retried' ? now + 191 : 291;
    responses.at(-1).resolve(Response.json({
      workspace_id: 'room', items: [], retired_revision: '0', directory_agents: 0,
      hosted_seats: { in_use: 0, limit: 8 },
    }, { headers }));
    await Promise.all([preexisting, likewise]);
    assert.equal(await open, true, page.note.textContent);
    assert.deepEqual(calls.map(call => call.name ?? call.kind), mode === 'joined'
      ? ['workspace_team', 'performance.record'] : Array(attempts).fill('workspace_team'));
    assert.deepEqual(urls, Array(attempts).fill('/api/view'));
    now += 9; f.frame();
    now += 9; f.frame();
    await f.owner.flush();
    assertObservation(f, 'agents_open', 'agents_grid_dom', attempts);

    const [row] = f.sent[0].records;
    const dispatches = row.phases.filter(phase => phase.name === 'fetch_dispatch');
    const replies = row.phases.filter(phase => phase.name === 'response_headers');
    assert.equal(dispatches.length, attempts);
    assert.equal(new Set(dispatches.map(phase => phase.request)).size, attempts);
    assert.deepEqual(dispatches.map(phase => phase.request), replies.map(phase => phase.request));
    for (const phase of dispatches) {
      assert.match(phase.request, /^[a-f0-9-]{36}$/);
      assert.equal(phase.call, 'workspace_team');
    }
    assert.ok(replies.every(phase => !Object.hasOwn(phase, 'call')));
    if (mode === 'joined') {
      assert.equal(dispatches[0].at_ms, 0, 'a late observer clips the dispatch offset at its own start');
      assert.equal(replies[0].at_ms, 141);
    }
    assert.deepEqual(replies.map(phase => phase.duration_ms), attempts === 1 ? [191] : [13, 191]);
    assert.ok(Buffer.byteLength(JSON.stringify(row)) <= 4096 && row.phases.length <= 32);
    const line = healthLines({ runner: {}, agents: [], tab_performance: {
      retained: 1, window_start_ms: now, window_end_ms: now, record_limit: 256, retention_ms: 3600000,
      counts: { complete: 1, failed: 0, incomplete: 0, running: 0 }, cap_dropped: 0, expired: 0,
      local_lost: 0, report_failures: 0, slowest: [row], unfinished: [],
    } }, { now }).find(line => line.key === 'action-timing');
    assert.match(line.details[3], /agents_open: .* · complete · slowest call workspace_team 191 ms · loaded build/);
  });
}

test('a Wiki page switch times one existing pinned-facts read before painting the empty section', async () => {
  const f = fixture(), reads = [], urls = [];
  const pinsRequested = deferred(), releasePins = deferred();
  const doc = miniDocument(), pageBody = doc.byId('page');
  const api = new Api('secret', async (url, options) => {
    const { name, args } = JSON.parse(options.body);
    reads.push({ name, pinned: Boolean(args.pinned) }); urls.push(url);
    if (args.pinned) { pinsRequested.resolve(); await releasePins.promise; }
    const page = { id: args.page_id };
    return new Response(JSON.stringify({
      page, page_id: args.page_id, section: args.section,
      items: name === 'knowledge_wiki_sections' ? [{ name: 'About', line_only: true }, { name: 'Heading' }] : [],
      ...(name === 'knowledge_wiki_sections' ? { about_line_only: true } : {}),
      document_count: 0,
      next_cursor: null,
    }), { headers: { 'Server-Timing': 'aim_admission;dur=1.5, aim_store;dur=3.25' } });
  });
  const frame = Object.assign(Object.create(WikiPageFrame.prototype), {
    abort: new AbortController(), current: () => true, doc, pageBody, wiki: { id: 'wiki' }, contents: new Map(), questionRows: new Map(),
    search: { query: '' }, card: {}, closePage() {}, paintContents() {}, closeFact() {}, clearSectionView() {},
    beginTiming: kind => f.owner.begin(kind),
    read: (name, args, signal, whileBusy, readClass, timing) => api.view(name, args, { signal, whileBusy, readClass, timing }),
    paintPage() {
      this.sectionList = doc.byId('section');
      this.footer = { read() {} };
      this.documents = new WikiPageDocuments(this, this.page, this.current, this.pageAbort.signal);
    },
    refreshOffer() {},
    restoreFactOpener() {},
    recoverQuestionActions() {},
  });
  frame.firstTabPreviews = new WikiFirstTabPreviews(frame, {});
  const opening = frame.openPage('page-one');
  await pinsRequested.promise;
  try {
    assert.equal(frame.sectionList.querySelector('.wiki-section-empty'), null);
    f.frame(); f.frame();
    assert.equal(await f.owner.flush(), false);
  } finally { releasePins.resolve(); }
  assert.equal(await opening, true);
  assert.equal(frame.section, 'Heading', 'the page line does not own the first section or its documents read');
  assert.equal(frame.sectionList.querySelector('.wiki-section-empty').text, 'No facts in this section.');
  assert.deepEqual(reads, [
    { name: 'knowledge_wiki_sections', pinned: false },
    { name: 'knowledge_page_view', pinned: false },
    { name: 'knowledge_page_sources', pinned: false },
    { name: 'knowledge_page', pinned: false },
    { name: 'knowledge_page', pinned: true },
  ]);
  assert.deepEqual(urls, reads.map(() => '/api/view'));
  f.advance(22); f.frame(); f.frame();
  await f.owner.flush();
  assertObservation(f, 'wiki_open', 'wiki_content_dom', 4);
});

test('a saved card fold records one command and its paint despite a failed report', async () => {
  let reporting = 0;
  const f = fixture({ report: () => { reporting++; throw Error('offline'); } });
  const operations = [];
  const api = new Api('secret', async (url, options) => {
    operations.push({ path: url, payload: JSON.parse(options.body) });
    return new Response(JSON.stringify({ status: 'committed', result: { folded: true, fold_revision: 1 } }),
      { headers: { 'Server-Timing': 'aim_admission;dur=1.5, aim_store;dur=3.25' } });
  });
  const item = { id: 'message', acts: { folded: false, fold_revision: 0 } };
  const feed = Object.assign(Object.create(StackFeed.prototype), {
    viewer: 'reader', instanceId: 'instance', messages: () => new Map([[item.id, item]]),
    beginTiming: kind => f.owner.begin(kind), commandOf: (envelope, timing) => api.command(envelope, { timing }),
    pending: new Map(), made: new WeakMap(), notices: new Map(), makes: 0, clock: () => 0, chain: Promise.resolve(),
    authority: () => ({ authority_id: 'authority', authority_epoch: 'one' }),
    acted() {}, paintNotice() {}, settled() {},
  });
  assert.equal((await feed.act('message.fold', item, { folded: true })).folded, true);
  assert.equal(item.acts.folded, true);
  assert.equal(reporting, 0);
  assert.deepEqual(operations.map(({ path, payload }) => [path, payload.kind]), [['/api/command', 'message.fold']]);
  f.advance(12); f.frame(); f.frame();
  assert.equal(await f.owner.flush(), false);
  assert.equal(reporting, 1);
  assert.equal(item.acts.folded, true);
  assertObservation(f, 'fold', 'fold_dom', 1, f.owner.flight.records);
});

function assertObservation(f, kind, endpoint, requests, rows = f.sent.flatMap(batch => batch.records)) {
  assert.equal(rows.length, 1);
  const [row] = rows;
  assert.equal(row.kind, kind);
  assert.equal(row.outcome, 'complete');
  assert.ok(row.elapsed_ms > 0);
  assert.equal(row.counts.requests, requests);
  for (const [name, duration] of [['server_admission', 1.5], ['server_store', 3.25]]) {
    assert.equal(row.phases.filter(phase => phase.name === name && phase.clock === 'server' && phase.duration_ms === duration).length, requests);
  }
  for (const name of [endpoint, 'action_end', 'frame1', 'frame2']) {
    assert.equal(row.phases.filter(phase => phase.name === name).length, 1);
  }
}

test('an unfinished opening stays out of another flush and its later paint records once', async () => {
  const f = fixture();
  const opened = f.owner.begin('wiki_open');
  f.owner.begin('send').finish();
  await f.owner.flush();
  assert.deepEqual(f.sent.flatMap(batch => batch.records.map(row => row.kind)), ['send']);
  f.advance(12);
  finishPaint(opened, 'wiki_content_dom');
  finishPaint(opened, 'wiki_content_dom');
  f.frame(); f.frame();
  assert.equal(await f.owner.flush(), true);
  assert.equal(await f.owner.flush(), false);
  const rows = f.sent.flatMap(batch => batch.records).filter(row => row.kind === 'wiki_open');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].phases.filter(phase => phase.name === 'action_end').length, 1);
});

test('Research Home owns the Wiki opening sample when Contents finishes first', async () => {
  const f = fixture(), slow = deferred(), reads = [];
  const timing = f.owner.begin('wiki_open');
  const api = new Api('secret', async (url, options) => {
    const { name } = JSON.parse(options.body);
    reads.push(name);
    if (name === 'knowledge_research') await slow.promise;
    return new Response('{}', { headers: { 'Server-Timing': 'aim_admission;dur=1.5, aim_store;dur=3.25' } });
  });
  const research = api.view('knowledge_research', { wiki_id: 'wiki' }, { timing }).then(() =>
    finishPaint(timing, 'wiki_content_dom'));
  const frame = {
    researchOpening: { ready: research },
    loadContents: async (_cursor, _read, timing) => {
      await api.view('knowledge_wiki_contents', { wiki_id: 'wiki' }, { timing });
      return true;
    },
  };
  await TopicKnowledge.prototype.loadWikiFrame(frame, null, timing, () => true);
  assert.equal(timing.hasEndpoint('wiki_content_dom'), false);
  f.advance(30); f.frame(); f.frame();
  assert.equal(await f.owner.flush(), false, 'no sample before the Research Home paint');
  slow.resolve();
  await research;
  f.advance(10); f.frame(); f.frame();
  assert.equal(await f.owner.flush(), true);
  assert.deepEqual(reads, ['knowledge_research', 'knowledge_wiki_contents']);
  assertObservation(f, 'wiki_open', 'wiki_content_dom', reads.length);
  const [row] = f.sent[0].records;
  assert.equal(row.phases.find(phase => phase.name === 'wiki_content_dom').at_ms, 30);
});

const actionPin = { authority_id: 'private-authority', authority_epoch: 'epoch' };
const actionMessage = 'private-message', optionText = 'private-option', replyId = 'private-reply';
const actionRow = { actor_id: 'private-reader', ask_id: actionMessage, revision: 4,
  can_choose: true, options: [optionText, 'other'] };
function actionReceipt(request, changes = {}) {
  const result = request.kind === 'message.choose'
    ? { message_id: actionMessage, choice: { ordinal: 0, option: optionText, reply_id: replyId } }
    : { message_id: actionMessage, starred: request.args.starred, star_revision: 2, changed: true };
  return { instance_id: 'instance', kind: request.kind, operation_id: request.operation_id,
    status: 'committed', recorded: true, result, ...changes };
}
function timingResponse(receipt) {
  return new Response(JSON.stringify(receipt), { headers: { 'Server-Timing': 'aim_admission;dur=1.5, aim_store;dur=3.25' } });
}
function actionFeed(f, api, initial = false) {
  const item = { id: actionMessage, acts: { starred: initial, star_revision: 1 } };
  const card = { isConnected: true, dataset: { id: item.id, starred: String(initial) } };
  const feed = Object.assign(Object.create(StackFeed.prototype), {
    viewer: actionRow.actor_id, instanceId: 'instance', messages: () => new Map([[item.id, item]]),
    list: { isConnected: true, addEventListener() {} }, cardEntryFor: () => card,
    beginTiming: kind => f.owner.begin(kind), commandOf: (envelope, timing) => api.command(envelope, { timing }),
    pending: new Map(), drawn: new Map(), made: new WeakMap(), notices: new Map(), makes: 0, clock: () => 0,
    chain: Promise.resolve(), authority: () => actionPin, actsOf: () => item.acts,
    draws: new Map(), press: { after: (key, draw) => feed.draws.set(key, draw) },
    draw() { for (const draw of this.draws.values()) draw(); this.draws.clear(); },
    arrange() { card.dataset.starred = String(item.acts.starred); },
    acted() {}, paintNotice() {}, starsChanged() {}, failed() {},
  });
  return { item, feed, card };
}
function actionChoices(f, api) {
  return new AskChoices({ api, instanceId: 'instance', authority: () => actionPin, beginTiming: kind => f.owner.begin(kind) });
}
function actionDetails(row) {
  return healthLines({ runner: {}, agents: [], tab_performance: {
    retained: 1, record_limit: 256, retention_ms: 3600000, window_start_ms: 1000000, window_end_ms: 1000000,
    counts: { complete: 0, failed: 0, incomplete: 0, running: 0, [row.outcome]: 1 },
    cap_dropped: 0, expired: 0, local_lost: 0, report_failures: 0, slowest: [row], unfinished: [],
  } }, { now: 1000000 }).find(line => line.key === 'action-timing').details.join(' ');
}
async function finalAction(f, kind, request) {
  f.advance(16); f.frame(); await f.owner.flush(); assert.deepEqual(f.sent, []);
  f.advance(16); f.frame(); await f.owner.flush(); await f.owner.flush();
  assertObservation(f, kind, kind + '_confirmed_dom', 1);
  const [row] = f.sent[0].records;
  assert.ok(row.elapsed_ms >= 300);
  assert.deepEqual(row.operations, []); assert.equal(row.submission, null);
  assert.ok(row.phases.every(p => p.operation === null));
  assert.doesNotMatch(JSON.stringify(row), /private-/);
  assert.ok(!JSON.stringify(row).includes(request.operation_id));
  assert.ok(actionDetails(row).includes(kind + ': ' + Math.round(row.elapsed_ms) + ' ms · complete'));
}

for (const starred of [true, false]) test('1830 a delayed reply star waits for its settled draw, starred=' + starred, async () => {
  const f = fixture(), held = deferred();
  let request;
  const api = new Api('secret', async (_, options) => {
    request = JSON.parse(options.body); await held.promise; return timingResponse(actionReceipt(request));
  });
  const { feed, item, card } = actionFeed(f, api, !starred);
  const sent = feed.act('message.star', item, { starred });
  await flush(); f.advance(300);
  card.dataset.starred = String(starred); // A preview alone cannot stop this trace.
  await f.owner.flush(); assert.deepEqual(f.sent, []);
  held.resolve(); await sent;
  assert.equal(f.frames.size, 0); assert.equal(item.acts.starred, starred);
  f.advance(45); feed.draw();
  await finalAction(f, 'star', request);
});

test('1830 an Ask highlights pending but only its exact saved reply can confirm a choice', async () => {
  const f = fixture(), held = deferred();
  let request;
  const choices = actionChoices(f, new Api('secret', async (_, options) => {
    request = JSON.parse(options.body); await held.promise; return timingResponse(actionReceipt(request));
  }));
  const sent = choices.choose(actionRow, 0, () => choices.state(actionRow)?.reply);
  await flush(); f.advance(300);
  assert.equal(choices.state(actionRow).busy, true);
  assert.equal(f.frames.size, 0); await f.owner.flush(); assert.deepEqual(f.sent, []);
  held.resolve(); await sent;
  assert.equal(choices.state(actionRow).reply, replyId);
  await finalAction(f, 'choose', request);
});

for (const kind of ['star', 'choose']) for (const mode of ['refused', 'unknown', 'retired', 'mismatched']) {
  test('1830 ' + kind + ' cannot report a confirmed draw for ' + mode, async () => {
    const f = fixture();
    const api = { command: async request => {
      if (mode === 'unknown') throw new AttemptError('private-error', 500, { error: { code: 'REQUEST_UNCONFIRMED' } });
      if (mode === 'refused') return actionReceipt(request, { status: 'rejected', error: { code: 'DENIED' } });
      return actionReceipt(request, mode === 'mismatched' ? { operation_id: 'private-foreign' } : {});
    }, view: async () => null };
    if (kind === 'star') {
      const { feed, item, card } = actionFeed(f, api);
      if (mode === 'retired') card.isConnected = false;
      const sent = feed.act('message.star', item, { starred: true });
      if (mode === 'unknown' || mode === 'refused') await assert.rejects(sent);
      else { await sent; feed.draw(); }
    } else {
      const choices = actionChoices(f, api);
      await choices.choose(actionRow, 0, () => mode === 'retired' ? null : choices.state(actionRow)?.reply);
    }
    await f.owner.flush();
    const rows = f.sent.flatMap(batch => batch.records);
    assert.equal(rows.length, 1);
    const [row] = rows;
    assert.equal(row.kind, kind);
    assert.equal(row.failure, mode === 'mismatched' ? 'unknown' : mode);
    assert.equal(row.outcome, mode === 'retired' ? 'incomplete' : 'failed');
    assert.equal(row.phases.some(p => p.name.endsWith('_confirmed_dom')), false);
    if (row.failure === 'unknown') assert.match(actionDetails(row), /ms · unconfirmed/);
    assert.doesNotMatch(JSON.stringify(row), /private-/);
  });
}

for (const starred of [true, false]) test('1830 rail star waits for a fresh row without blocking the menu, starred=' + starred, async () => {
  const f = fixture(), refreshed = deferred(), id = actionMessage;
  const item = { id, topic_id: 'private-topic', acts: { starred: !starred, star_revision: 1 } };
  const state = { box: { isConnected: true }, stars: [], links: new Map() };
  const show = present => {
    state.stars = present ? [{ dossier: { id } }] : [];
    state.links = new Map(present ? [[id, { isConnected: true }]] : []);
  };
  show(!starred);
  let request;
  const handles = { bootstrap: { instance_id: 'instance', actor: 'private-reader', authority: actionPin },
    beginTiming: kind => f.owner.begin(kind), api: new Api('secret', async (_, options) => {
      request = JSON.parse(options.body); return timingResponse(actionReceipt(request));
    }) };
  const menus = Object.assign(Object.create(OutlineMenus.prototype), {
    commands: new RailMenuCommands(), notice() {}, outline: { handles,
      dossiers: { states: new Map([[item.topic_id, state]]), refresh: () => refreshed.promise } },
  });
  const restore = await menus.railStar(handles, item, starred, observation => starred ?
    menus.commands.message(handles, item, 'star', 'Star', observation.timing, observation) :
    menus.commands.unstar(handles, item, observation));
  if (!starred) assert.equal(typeof restore, 'function');
  f.advance(300); await f.owner.flush(); assert.deepEqual(f.sent, []); assert.equal(f.frames.size, 0);
  show(starred); refreshed.resolve(); await flush();
  await finalAction(f, 'star', request);
});

test('1830 after an unconfirmed choice only the checked operation and live draw can settle it', async () => {
  const f = fixture(), read = deferred();
  let request, trace;
  const choices = actionChoices(f, {
    command(envelope, { timing }) { request = envelope; trace = timing; throw new AttemptError('private-error'); },
    view(name, args, { timing }) {
      assert.equal(name, 'operation'); assert.equal(args.operation_id, request.operation_id); assert.equal(timing, undefined);
      return read.promise;
    },
  });
  const sent = choices.choose(actionRow, 0, () => choices.state(actionRow)?.reply);
  await flush(); f.advance(400); await f.owner.flush(); assert.deepEqual(f.sent, []);
  read.resolve(actionReceipt(request)); await sent;
  assert.equal(trace.row.phases.find(p => p.name === 'followup_read').duration_ms, 400);
  f.frame(); f.frame(); await f.owner.flush();
  assertObservation(f, 'choose', 'choose_confirmed_dom', 0);
});

test('1830 a newer star press or authority change blocks the previous settled draw', async () => {
  for (const change of ['press', 'authority', 'revision']) {
    const f = fixture(), { feed, item } = actionFeed(f, { command: async request => actionReceipt(request) });
    await feed.act('message.star', item, { starred: true });
    if (change === 'press') feed.pending.set(item.id, [{ starred: false }]);
    if (change === 'authority') feed.authority = () => ({ ...actionPin, authority_epoch: 'other' });
    if (change === 'revision') item.acts.star_revision++;
    feed.draw(); await f.owner.flush();
    const [row] = f.sent[0].records;
    assert.equal(row.outcome, 'incomplete'); assert.equal(row.failure, 'retired');
    assert.equal(row.phases.some(p => p.name === 'star_confirmed_dom'), false);
  }
});

test('1830 one dossier Unstar waits for every member and the final header draw', async () => {
  const f = fixture(), last = deferred(), started = deferred(), requests = [];
  const { feed, item, card } = actionFeed(f, new Api('secret', async (_, options) => {
    const request = JSON.parse(options.body);
    requests.push(request);
    if (requests.length === 2) { started.resolve(); await last.promise; }
    const receipt = actionReceipt(request);
    receipt.result.message_id = request.target.message_id;
    return timingResponse(receipt);
  }), true);
  const other = { id: 'private-second', acts: { starred: true, star_revision: 1 } };
  const messages = new Map([[item.id, item], [other.id, other]]);
  feed.messages = () => messages;
  const header = { isConnected: true, dataset: { starred: 'true' } };
  card.closest = () => ({ dataset: { stack: item.id }, querySelector: () => header });
  const position = { root_id: item.id, starred: [item.id, other.id], at: { messages: 2, acts: 2 } };
  for (const member of messages.values())
    Object.assign(member, { topic_id: 'private-topic', stack_position: position });
  feed.readNamed = async () => ({ instance_id: 'instance', items: [...messages.values()] });
  feed.reread = feed.say = () => {};
  feed.status = error => assert.fail(error.message);
  const sent = feed.unstarDossier(item, { head: item, replies: [other] });
  await started.promise; f.advance(350); feed.draw();
  await f.owner.flush(); assert.deepEqual(f.sent, []); assert.equal(f.frames.size, 0);
  last.resolve(); await sent;
  assert.equal(f.frames.size, 0);
  header.dataset.starred = 'false';
  feed.draw(); f.frame(); f.frame(); await f.owner.flush();
  assertObservation(f, 'star', 'star_confirmed_dom', 2);
  assert.equal(requests.length, 2);
  assert.doesNotMatch(JSON.stringify(f.sent), /private-/);
});

test('1830 a changed choice authority retires a saved result before the draw', async () => {
  const f = fixture(), held = deferred();
  let authority = actionPin;
  const choices = actionChoices(f, { async command(request) { await held.promise; return actionReceipt(request); } });
  choices.authority = () => authority;
  const sent = choices.choose(actionRow, 0, () => replyId);
  authority = { ...actionPin, authority_epoch: 'changed' };
  held.resolve(); await sent;
  await f.owner.flush();
  assert.equal(f.frames.size, 0);
  const [row] = f.sent[0].records;
  assert.equal(row.outcome, 'incomplete');
  assert.equal(row.failure, 'retired');
  assert.ok(!row.phases.some(p => p.name === 'choose_confirmed_dom'));
});

test('1830 a star receipt must advance precisely the revision it changed', async () => {
  const f = fixture(), { feed, item } = actionFeed(f, { command: async request => {
    const receipt = actionReceipt(request);
    receipt.result.star_revision += 1;
    return receipt;
  } });
  await feed.act('message.star', item, { starred: true });
  feed.draw(); await f.owner.flush();
  const [row] = f.sent[0].records;
  assert.equal(row.failure, 'unknown');
  assert.equal(row.outcome, 'failed');
  assert.ok(!row.phases.some(p => p.name === 'star_confirmed_dom'));
});

test('1830 a Reader-only Star or Unstar needs the same saved message and drawn button', async () => {
  for (const mode of ['star', 'unstar', 'closed', 'replaced', 'revision', 'hidden', 'pending', 'glyph']) {
    const f = fixture(), held = deferred(), initial = mode === 'unstar';
    const { feed, item } = actionFeed(f, { command: async request => { await held.promise; return actionReceipt(request); } }, initial);
    const button = { isConnected: true, hidden: false, getAttribute: name => name === 'aria-pressed' ? button.pressed : null };
    let visible = item;
    Object.assign(feed, {
      messages: () => new Map(), standIns: new Map(), cardEntryFor: () => null, refreshPositions: async () => {},
      redrawn() { button.pressed = String(item.acts.starred); },
      readerStar: id => id === item.id ? () => visible && { item: visible, button } : null,
    });
    const sent = feed.act('message.star', item, { starred: !initial });
    button.pressed = String(!initial);
    await flush(); f.advance(350); await f.owner.flush(); assert.deepEqual(f.sent, []);
    held.resolve(); await sent;
    if (mode === 'closed') visible = null;
    if (mode === 'replaced') visible = { ...item, id: 'private-other' };
    if (mode === 'revision') item.acts.star_revision++;
    if (mode === 'hidden') button.hidden = true;
    if (mode === 'pending') feed.pending.set(item.id, [{ starred: initial }]);
    if (mode === 'glyph') button.pressed = String(initial);
    feed.draw();
    if (mode === 'star' || mode === 'unstar') {
      f.frame(); f.frame(); await f.owner.flush();
      assertObservation(f, 'star', 'star_confirmed_dom', 0);
    } else {
      assert.equal(f.frames.size, 0, mode); await f.owner.flush();
      const [row] = f.sent[0].records;
      assert.equal(row.outcome, 'incomplete', mode); assert.equal(row.failure, 'retired', mode);
      assert.equal(row.phases.some(p => p.name === 'star_confirmed_dom'), false, mode);
    }
  }
});

test('1830 a failed positions read preserves Reader recovery and leaves a saved Star to its draw', async () => {
  for (const mode of ['immediate', 'held', 'closed']) {
    const f = fixture(), error = Error('positions unavailable'), recovery = [];
    const { feed, item } = actionFeed(f, { command: async request => actionReceipt(request) });
    const button = { isConnected: true, getAttribute: name => name === 'aria-pressed' ? button.pressed : null };
    const others = new Map([['other', { id: 'other' }]]);
    Object.assign(feed, {
      messages: () => others, standIns: new Map(), cardEntryFor: () => null,
      refreshPositions: async () => { throw error; },
      redrawn() { button.pressed = String(item.acts.starred); },
      readerStar: () => () => ({ item, button }),
      failed: StackFeed.prototype.failed, status: reason => recovery.push(reason), reread: () => recovery.push('reread'),
    });
    if (mode === 'immediate') feed.press.after = (_, draw) => draw();
    const sent = feed.act('message.star', item, { starred: true });
    f.advance(300);
    await assert.rejects(sent, error);
    assert.deepEqual(recovery, [error, 'reread']);
    assert.equal(item.acts.star_revision, 2);
    await f.owner.flush(); assert.deepEqual(f.sent, [], mode);
    if (mode === 'closed') button.isConnected = false;
    feed.draw();
    if (mode === 'closed') {
      assert.equal(f.frames.size, 0); await f.owner.flush();
      const [row] = f.sent[0].records;
      assert.equal(row.outcome, 'incomplete'); assert.equal(row.failure, 'retired');
      assert.ok(!row.phases.some(p => p.name === 'star_confirmed_dom'));
    } else {
      f.frame(); await f.owner.flush(); assert.deepEqual(f.sent, []);
      f.frame(); await f.owner.flush();
      assertObservation(f, 'star', 'star_confirmed_dom', 0);
    }
  }
});

test('1830 a refused rail Unfold cannot turn a saved Star into a refusal', async () => {
  for (const refused of ['message.fold', 'message.star']) {
    const f = fixture(), requests = [];
    const item = { id: actionMessage, topic_id: 'private-topic', acts: { starred: false, star_revision: 1, folded: true } };
    const handles = { bootstrap: { instance_id: 'instance', actor: 'private-reader', authority: actionPin },
      beginTiming: kind => f.owner.begin(kind), api: new Api('secret', async (_, options) => {
        const request = JSON.parse(options.body);
        requests.push(request.kind);
        return timingResponse(actionReceipt(request, request.kind === refused ?
          { status: 'refused', error: { message: 'refused ' + refused }, result: null } : {}));
      }) };
    const menus = Object.assign(Object.create(OutlineMenus.prototype), {
      commands: new RailMenuCommands(), outline: { handles }, notice: () => assert.fail('unexpected success'),
    });
    await assert.rejects(menus.dossierAction(item, 'star', 'Star', {}, handles), { message: 'refused ' + refused });
    const saved = refused === 'message.fold';
    assert.deepEqual(requests, saved ? ['message.star', 'message.fold'] : ['message.star']);
    await f.owner.flush();
    const rows = f.sent.flatMap(batch => batch.records);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].outcome, saved ? 'incomplete' : 'failed');
    assert.equal(rows[0].failure, saved ? 'retired' : 'refused');
    assert.ok(!rows[0].phases.some(p => p.name === 'star_confirmed_dom'));
    assert.equal(rows[0].counts.requests, 1);
    assert.doesNotMatch(JSON.stringify(rows), /private-/);
  }
});

test('1830 only a fully saved dossier Unstar with a matching draw survives a positions failure', async () => {
  for (const mode of ['cleared', 'unchanged', 'partial', 'all', 'changed', 'pending']) {
    const f = fixture(), requests = [], error = Error('positions unavailable');
    const { feed, item, card } = actionFeed(f, { command: async request => {
      requests.push(request.target.message_id);
      const receipt = actionReceipt(request);
      receipt.result.message_id = request.target.message_id;
      return receipt;
    } });
    const other = { id: 'private-off-page', acts: { starred: true, star_revision: 1 } };
    const members = mode === 'partial' ? [other, item] : mode === 'all' ? [item, other] : [other];
    item.acts.starred = members.includes(item);
    const position = { root_id: item.id, starred: members.map(member => member.id), at: { messages: 2, acts: 2 } };
    for (const member of [item, other]) Object.assign(member, { topic_id: 'private-topic', stack_position: position });
    const header = { isConnected: true, dataset: { starred: 'true' } };
    card.closest = () => ({ dataset: { stack: item.id }, querySelector: () => header });
    const starredMembers = new Map([[item.id, { ids: position.starred }]]);
    Object.defineProperty(feed, 'state', { value: { starredMembers } });
    let recovery = 0;
    Object.assign(feed, {
      standIns: new Map(), redrawn() {}, readNamed: async () => ({ instance_id: 'instance', items: members }),
      refreshPositions: async () => { throw error; }, failed: StackFeed.prototype.failed,
      status: reason => assert.equal(reason, error), reread: () => ++recovery,
    });
    const sent = feed.unstarDossier(item, { head: item, replies: [] });
    f.advance(250); await sent;
    assert.equal(recovery, 1);
    assert.deepEqual(requests, mode === 'all' ? [item.id, other.id] : [other.id]);
    assert.deepEqual(other.acts, { starred: false, star_revision: 2 });
    if (mode !== 'unchanged') { header.dataset.starred = 'false'; starredMembers.clear(); }
    if (mode === 'changed') feed.standIns.set(other.id, { ...other, acts: { starred: true, star_revision: 3 } });
    if (mode === 'pending') feed.pending.set(other.id, [{ starred: true }]);
    feed.draw();
    if (mode === 'all' || mode === 'cleared') {
      f.frame(); await f.owner.flush(); assert.deepEqual(f.sent, []);
      f.frame(); await f.owner.flush(); assertObservation(f, 'star', 'star_confirmed_dom', 0);
    } else {
      assert.equal(f.frames.size, 0, mode); await f.owner.flush();
      const rows = f.sent.flatMap(batch => batch.records);
      assert.equal(rows.length, 1, mode);
      assert.equal(rows[0].outcome, 'incomplete', mode);
      assert.equal(rows[0].failure, 'retired', mode);
      assert.ok(!rows[0].phases.some(p => p.name === 'star_confirmed_dom'));
    }
  }
});
