import test from 'node:test';
import assert from 'node:assert/strict';
import { Api, isBusy } from '../web/api.mjs';
import { Editor } from '../web/editor.mjs';
import { EditorSession, RuntimeAuthority } from '../web/session.mjs';
import { RecoveryJournal } from '../web/journal.mjs';
import { healthLines } from '../web/health.mjs';

const busy = { status: 'retryable', recorded: false, error: { code: 'DATABASE_BUSY', retryable: true } };
const envelope = () => ({ v: 1, instance_id: 'busy1194', operation_id: 'post-once', kind: 'message.send',
  target: { topic_id: 'topic' }, expected: { authority: { authority_id: 'scratch', authority_epoch: 'epoch' } },
  args: { submission_id: 'submission', body: 'Original writing' } });
const committed = value => ({ instance_id: value.instance_id, operation_id: value.operation_id, kind: value.kind,
  status: 'committed', recorded: true, result: { submission_id: 'submission', message_id: 'sent' } });
const response = (value, status = 200) => ({ ok: status < 400, status, json: async () => structuredClone(value) });
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };
function journal() {
  const rows = new Map();
  return new RecoveryJournal({ put: async row => rows.set(row.id, structuredClone(row)),
    get: async id => structuredClone(rows.get(id)),
    forEditor: async key => [...rows.values()].filter(row => row.editorKey === key).map(row => structuredClone(row)),
    currentCandidates: async (key, ids) => ids.map(id => rows.get(id)).filter(row => row?.editorKey === key).map(row => structuredClone(row)),
    removeExact: async (id, stamp) => { if (rows.get(id)?.stamp === stamp) rows.delete(id); } }, 'scratch-tab');
}

test('a busy public send stays pending in its real editor session, then commits the same operation', async () => {
  const waiting = deferred(), release = deferred(), calls = [], original = envelope();
  const api = new Api('scratch', async (path, options) => {
    calls.push(JSON.parse(options.body));
    return calls.length === 1 ? response(busy, 503) : response(committed(original));
  }, async ms => { assert.equal(ms, 250); waiting.resolve('backoff'); await release.promise; });
  const authority = { ...original.expected.authority, continuity: 'initial' };
  const editor = new Editor({ instanceId: 'busy1194', actor: 'person', sourceRef: { kind: 'message', id: 'source' }, topicId: 'topic', kind: 'reply' },
    { id: 'draft', revision: 0, generation: 'g', body: 'newer private writing' });
  editor.submissions.push({ id: 'submission', sendOperationId: original.operation_id, preparationConfirmed: true, status: 'prepared' });
  const storage = journal(), runtime = new RuntimeAuthority({ api, instanceId: 'busy1194', authority });
  const session = new EditorSession(editor, { api, journal: storage, runtime, authority });
  const entry = session.attempt(original);
  const sending = session.dispatch(entry, { retries: 0 });
  const outcome = sending.then(() => 'settled', () => 'settled');
  try {
    assert.equal(await Promise.race([waiting.promise, outcome]), 'backoff');
    assert.equal(entry.dispatched, true);
    assert.equal(entry.error, null);
    assert.equal(entry.receipt, null);
    assert.equal(editor.submissions[0].status, 'prepared');
    assert.equal((await storage.own(editor.key)).snapshot.attempts[0].error, null);
    assert.equal(calls.length, 1);
  } finally { release.resolve(); }
  assert.equal((await sending).status, 'committed');
  assert.deepEqual(calls, [original, original]);
  assert.equal(editor.submissions[0].status, 'confirmed');
  assert.equal(editor.draft.body, 'newer private writing');
});

test('snapshot survives caller edits while an unrecorded busy receipt waits', async () => {
  const value = envelope(), original = structuredClone(value), calls = [], waits = [];
  const api = new Api('scratch', async (_path, options) => {
    calls.push(options.body); return response(calls.length === 1 ? busy : committed(original));
  }, async ms => { waits.push(ms); value.operation_id = 'replacement'; value.args.body = 'changed'; });
  assert.equal((await api.command(value)).status, 'committed');
  assert.deepEqual(calls, [JSON.stringify(original), JSON.stringify(original)]);
  assert.deepEqual(waits, [250]);
});

test('exhausted busy replies settle after exactly four attempts and three backoffs', async () => {
  let calls = 0; const waits = [];
  const api = new Api('scratch', async () => { calls++; return response(busy); }, async ms => waits.push(ms));
  assert.deepEqual(await api.command(envelope()), busy);
  assert.equal(calls, 4); assert.deepEqual(waits, [250, 750, 1500]);
});

test('exhausted HTTP busy error remains a usable busy failure', async () => {
  let calls = 0;
  const api = new Api('scratch', async () => { calls++; return response(busy, 503); }, async () => {});
  await assert.rejects(api.command(envelope()), isBusy);
  assert.equal(calls, 4);
});

test('recorded, conflict, lost, unreadable and refused-session outcomes do not retry', async () => {
  const cases = [response({ ...busy, recorded: true, status: 'rejected' }),
    response({ recorded: true, status: 'rejected', error: { code: 'REVISION_CONFLICT' } }),
    response({ recorded: false, error: { code: 'SESSION_REFUSED' } }, 401),
    { ok: true, status: 200, json: async () => { throw Error('unreadable'); } }, null];
  for (const answer of cases) {
    let calls = 0;
    const api = new Api('scratch', async () => { calls++; if (!answer) throw Error('lost'); return answer; },
      async () => assert.fail('not definite retry authority'));
    await api.command(envelope()).catch(() => {});
    assert.equal(calls, 1);
  }
});

test('uploads retry the identical command and bytes', async () => {
  const value = envelope(), original = structuredClone(value), blob = new Blob(['scratch image']), calls = [];
  const api = new Api('scratch', async (_path, options) => {
    calls.push(options); return calls.length === 1 ? response(busy, 503) : response(committed(original));
  }, async () => { value.args.body = 'changed'; });
  assert.equal((await api.upload(value, blob)).status, 'committed');
  assert.deepEqual(calls.map(call => JSON.parse(call.headers['X-AIM-Command'])), [original, original]);
  assert.ok(calls.every(call => call.body === blob));
});

test('a busy page read waits and retries the same scoped request', async () => {
  const delays = [], calls = [];
  const refused = { recorded: false, error: { code: 'SERVER_BUSY', retryable: true } };
  const answer = { instance_id: 'scratch', topic: { id: 't-123' } };
  const api = new Api('scratch', async (path, { body, headers }) => {
    calls.push([path, body, headers['X-AIM-Read-Class']]);
    return calls.length <= 2 ? response(refused, 503) : response(answer);
  }, async ms => delays.push(ms));
  assert.deepEqual(await api.view('topic', { topic_id: 't-123' }, { readClass: 'foreground' }), answer);
  assert.deepEqual(delays, [250, 750]);
  assert.deepEqual(calls, Array(3).fill(['/api/view', JSON.stringify({ name: 'topic', args: { topic_id: 't-123' } }), 'foreground']));
});

test('busy bootstrap backoff is bounded and does not take a retry on authority refusal', async () => {
  const delays = [];
  let calls = 0;
  const api = new Api('scratch', async () => { ++calls; return response(busy, 503); }, async ms => delays.push(ms));
  await assert.rejects(api.bootstrap(), isBusy);
  assert.deepEqual(delays, [250, 750, 1500]);
  assert.equal(calls, 4);
  api.fetcher = async () => { ++calls; return response({ recorded: false, error: { code: 'INVALID_BINDING' } }, 409); };
  await assert.rejects(api.view('topic'), error => error.details.error.code === 'INVALID_BINDING');
  assert.equal(calls, 5);
});

test('cancellation during a busy backoff prevents the next mutation', async () => {
  const controller = new AbortController(), reached = deferred(); let calls = 0;
  const api = new Api('scratch', async () => { calls++; reached.resolve(); return response(busy, 503); });
  const pending = api.command(envelope(), { signal: controller.signal });
  await reached.promise; controller.abort();
  await assert.rejects(pending); assert.equal(calls, 1);
});

test('Health names database-busy replies in the last minute without a new red lamp', () => {
  const now = Date.now(), lines = healthLines({ red: [], runner: { live: true, state: 'running', since_ms: now }, agents: [],
    server: { started_ms: now, live_feed: true, database_busy_last_minute: 7 }, schema_version: 69, read_ms: now }, { now });
  const server = lines.find(line => line.key === 'server');
  assert.match(server.details.join(' '), /7 database-busy replies in the last minute/);
  assert.equal(server.bad, false);
});

test('owned reads keep trying typed busy replies beyond the initial backoff', async () => {
  const delays = [], calls = [];
  const api = new Api('scratch', async (path, options) => {
    calls.push([path, options.body]);
    if (calls.length <= 5) return response({ error: { code: 'DATABASE_BUSY', message: 'Raw database wording' } }, 503);
    return response({ instance_id: 'busy1194', items: [] });
  }, async ms => delays.push(ms));
  assert.deepEqual(await api.view('workspaces', { limit: 20 }, { whileBusy: () => true }), { instance_id: 'busy1194', items: [] });
  assert.deepEqual(calls, Array(6).fill(calls[0]));
  assert.deepEqual(delays.slice(0, 3), [250, 750, 1500]);
  assert.ok(delays.slice(3).every(ms => ms >= 3000 && ms < 4000));
});

test('an owned busy retry stops when its reader is replaced', async () => {
  let calls = 0, current = true;
  const api = new Api('scratch', async () => {
    calls++;
    return response({ error: { code: 'SERVER_BUSY' } }, 503);
  }, async () => { current = false; });
  await assert.rejects(api.view('workspaces', {}, { whileBusy: () => current }), { name: 'AbortError' });
  assert.equal(calls, 1);
});

for (const result of ['committed', 'unknown']) {
  test('automatic confirmation respects an exact ' + result + ' result after a busy lookup', async () => {
    const { EditorRegistry } = await import('../web/app-session.mjs');
    const original = envelope(), authority = { ...original.expected.authority, continuity: 'initial' };
    const jobs = new Map(), calls = [], published = [];
    let nextTimer = 0, receipts = 0;
    const api = {
      async view(name, args) {
        assert.equal(name, 'operation');
        assert.equal(args.operation_id, original.operation_id);
        calls.push(args.operation_id);
        if (++receipts === 1) return busy;
        return result === 'committed' ? committed(original)
          : { instance_id: original.instance_id, operation_id: original.operation_id, recorded: false, status: 'unknown' };
      },
      async command() { assert.fail('a lookup cannot replay an uncertain public send'); },
    };
    const registry = new EditorRegistry({ api, journal: journal(),
      bootstrap: { instance_id: original.instance_id, actor: 'person', authority },
      timers: { setTimeout: fn => { jobs.set(++nextTimer, fn); return nextTimer; }, clearTimeout: id => jobs.delete(id) },
      published: (_editor, item) => published.push(item.id),
    });
    const editor = new Editor({ instanceId: original.instance_id, actor: 'person',
      sourceRef: { kind: 'topic', id: 'topic' }, topicId: 'topic', kind: 'reply' }, { id: 'draft', revision: 0, generation: 'g', body: 'Later writing' });
    const session = new EditorSession(editor, { api, journal: registry.journal, authority, runtime: registry.runtime, published: registry.published });
    registry.sessions.set(editor.key, session);
    session.registered = () => !registry.disposed && registry.sessions.get(editor.key) === session;
    const item = { id: 'submission', sendOperationId: original.operation_id, preparationConfirmed: true, status: 'prepared' };
    editor.submissions.push(item);
    const attempt = session.attempt(original, { submissionId: item.id });
    attempt.dispatched = true;
    const next = async () => {
      assert.equal(jobs.size, 1, 'one lookup is scheduled for this writing');
      const [id, run] = jobs.entries().next().value;
      jobs.delete(id); await run();
    };
    registry.scheduleRecovery(session);
    registry.scheduleRecovery(session);
    assert.equal(registry.checkingConfirmation(editor, item), true);
    await next();
    assert.equal(registry.checkingConfirmation(editor, item), true);
    await next();
    assert.equal(registry.checkingConfirmation(editor, item), false);
    assert.equal(jobs.size, 0);
    assert.deepEqual(calls, [original.operation_id, original.operation_id]);
    assert.equal(item.status, result === 'committed' ? 'confirmed' : 'prepared');
    assert.deepEqual(published, result === 'committed' ? ['submission'] : []);
    assert.equal(editor.draft.body, 'Later writing');
    registry.dispose();
  });
}
