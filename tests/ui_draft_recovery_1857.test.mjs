import test from 'node:test';
import assert from 'node:assert/strict';
import { EditorRegistry } from '../web/app-session.mjs';
import { Editor, restoreEditor } from '../web/editor.mjs';
import { EditorSession } from '../web/session.mjs';

// The retired page persisted a dispatched ticket before losing the answer.
// Exercise the actual save queue and receipt matching with a controlled clock.
function returning(t, error = null, note = false) {
  const authority = { authority_id: 'test', authority_epoch: 'epoch', continuity: 'initial' };
  const context = { instanceId: 'test', actor: 'person', sourceRef: { kind: 'topic', id: 'topic' }, topicId: 'topic', kind: 'reply' };
  if (note) Object.assign(context, { sourceRef: { kind: 'message', id: 'source' }, kind: 'note' });
  const draft = { id: 'draft', revision: 0, generation: 'generation', body: '' };
  const jobs = new Map(), reads = [], writes = [];
  const receipt = { instance_id: 'test', kind: 'draft.save', operation_id: 'original', recorded: true, status: 'committed',
    result: { draft_id: 'draft', draft_revision: 1, generation: 'generation' } };
  if (note) Object.assign(receipt, { kind: 'note.save', result: { note_id: draft.id, note_revision: 1 } });
  const api = {
    async view(name, args) { reads.push([name, args]); return receipt; },
    async command(envelope) { writes.push(envelope); return receipt; },
  };
  const journal = { save: async () => {} };
  const registry = new EditorRegistry({ api, journal, bootstrap: { instance_id: 'test', actor: 'person', authority },
    timers: { now: () => 0, setTimeout: (fn, ms) => { jobs.set(fn, ms); return fn; }, clearTimeout: fn => jobs.delete(fn) } });
  t.after(() => registry.dispose());
  const options = { api, journal, authority, runtime: registry.runtime };
  const original = new EditorSession(new Editor(context, draft), options);
  original.editor.edit({ body: 'Original draft' });
  const ticket = original.editor.saveTicket('original'), envelope = original.saveEnvelope(ticket);
  Object.assign(original.attempt(envelope, { ticket }), { dispatched: true, error });
  const snapshot = structuredClone(original.snapshot());
  const editor = restoreEditor(context, draft, snapshot);
  const session = new EditorSession(editor, { ...options, snapshot, changed: () => registry.scheduleRecovery(session) });
  registry.sessions.set(editor.key, session);
  session.registered = () => registry.sessions.get(editor.key) === session;
  const entry = session.unsettledSave();
  const schedule = () => registry.scheduleRecovery(session);
  const run = async ms => {
    assert.deepEqual([...jobs.values()], [ms], 'one recovery timer with the expected delay');
    const [fn] = jobs.keys();
    jobs.delete(fn);
    await fn();
    assert.equal(editor.journalError, null);
  };
  return { api, registry, editor, entry, receipt, jobs, reads, writes, schedule, run, ticket, envelope };
}

for (const code of [null, 'CONNECTION_UNKNOWN', 'REQUEST_UNCONFIRMED', 'DATABASE_BUSY']) {
  test('1857 restores a private save after ' + (code ?? 'retirement before the answer'), async t => {
    const f = returning(t, code && { code });
    f.schedule();
    f.schedule();
    await f.run(350);
    assert.deepEqual(f.reads, [['operation', { operation_id: 'original' }]]);
    assert.deepEqual(f.writes, []);
    assert.equal(f.editor.draft.body, 'Original draft');
    assert.equal(f.editor.ackVersion, f.ticket.localVersion);
    assert.equal(f.registry.status(f.editor), 'Saved to Theseus');
    assert.equal(f.jobs.size, 0);
  });
}

test('1857 a restart gap backs off to five seconds and only exact unknown permits the identical private save', async t => {
  const f = returning(t, { code: 'REQUEST_UNCONFIRMED', retryable: true });
  f.api.view = async (name, args) => {
    f.reads.push([name, args]);
    if (f.reads.length < 6) throw Error('Disconnected');
    return { instance_id: 'test', operation_id: 'original', recorded: false, status: 'unknown' };
  };
  f.schedule();
  for (const ms of [350, 700, 1400, 2800, 5000, 5000]) {
    assert.equal(f.editor.dirty, true);
    assert.deepEqual(f.writes, []);
    await f.run(ms);
  }
  assert.deepEqual(f.reads, Array(6).fill(['operation', { operation_id: 'original' }]));
  assert.deepEqual(f.writes, [f.envelope]);
  assert.equal(f.editor.dirty, false);
  assert.equal(f.jobs.size, 0);
});

test('1857 a returned ticket acknowledges only its own version while the next save is pending', async t => {
  const f = returning(t);
  f.editor.edit({ body: 'Newer writing' });
  let observed;
  f.api.command = async envelope => {
    observed = [f.editor.ackVersion, f.editor.dirty, envelope.args.body, envelope.expected.draft_revision, envelope.operation_id];
    return { ...f.receipt, operation_id: envelope.operation_id, result: { ...f.receipt.result, draft_revision: 2 } };
  };
  f.schedule();
  await f.run(350);
  assert.deepEqual(observed.slice(0, 4), [f.ticket.localVersion, true, 'Newer writing', 1]);
  assert.notEqual(observed[4], 'original');
  assert.equal(f.editor.dirty, false);
  assert.equal(f.editor.draft.body, 'Newer writing');
});

test('1857 plain stored errors, blocked retries and unstarted saves stay local', t => {
  for (const error of [{ code: 'INVALID' }, { code: 'SESSION_REFUSED', retryable: true }, { code: 'REVISION_CONFLICT' },
    { code: 'CONNECTION_UNKNOWN', retryable: false }, { code: 'REQUEST_UNCONFIRMED', retryable: false }, null]) {
    const f = returning(t, error);
    if (!error) f.entry.dispatched = false;
    f.schedule();
    assert.equal(f.jobs.size, 0);
    assert.match(f.registry.status(f.editor), /not yet saved/);
  }
});

test('1857 a recorded refusal surfaces the conflict and ends recovery', async t => {
  const f = returning(t);
  f.api.view = async () => ({ ...f.receipt, status: 'rejected', error: { code: 'REVISION_CONFLICT' } });
  f.schedule();
  await f.run(350);
  assert.equal(f.editor.conflict.error.code, 'REVISION_CONFLICT');
  assert.equal(f.editor.dirty, true);
  assert.equal(f.jobs.size, 0);
  assert.deepEqual(f.writes, []);
});

test('1857 recovery defers to an active save and drops work if the owner retires', async t => {
  const f = returning(t);
  f.registry.serverSaves.set(f.editor.key, 1);
  f.schedule();
  assert.equal(f.jobs.size, 0);
  f.registry.serverSaves.clear();
  f.schedule();
  f.registry.sessions.clear();
  await f.run(350);
  assert.deepEqual(f.reads, []);
  assert.deepEqual(f.writes, []);
  assert.equal(f.jobs.size, 0);
});

test('1857 the shared private note queue also checks the dispatched operation without replay', async t => {
  const f = returning(t, null, true);
  f.schedule();
  await f.run(350);
  assert.deepEqual(f.reads, [['operation', { operation_id: 'original' }]]);
  assert.deepEqual(f.writes, []);
  assert.equal(f.editor.draft.revision, 1);
  assert.equal(f.editor.dirty, false);
});

test('1857 a different operation cannot acknowledge the ticket or permit a retry', async t => {
  const f = returning(t);
  f.api.view = async () => ({ ...f.receipt, operation_id: 'other' });
  f.schedule();
  await f.run(350);
  f.api.view = async () => ({ instance_id: 'test', operation_id: 'other', recorded: false, status: 'unknown' });
  await f.run(700);
  assert.deepEqual(f.writes, []);
  assert.equal(f.editor.ackVersion, 0);
  assert.equal(f.editor.dirty, true);
});

test('1857 an interrupted active save resumes after all inline checks fail, without more typing', async t => {
  const f = returning(t);
  const session = f.registry.sessionFor(f.editor);
  session.attempts = [];
  session.id = () => 'original';
  f.api.command = async envelope => {
    f.writes.push(envelope);
    throw Error('Receipt lost');
  };
  f.api.view = async (name, args) => {
    if (name !== 'operation') return { instance_id: 'test', authority: session.authority };
    f.reads.push([name, args]);
    if (f.reads.length === 1) throw Error('Restart still in progress');
    return f.receipt;
  };
  await f.registry.flush(f.editor);
  assert.equal(f.editor.dirty, true);
  assert.equal(f.registry.serverSaves.size, 0);
  await f.run(350);
  assert.equal(f.editor.dirty, false);
  assert.deepEqual(f.reads, Array(2).fill(['operation', { operation_id: 'original' }]));
  assert.deepEqual(f.writes, [f.envelope]);
});

test('1857 signing out while waiting stops save recovery until the editor resumes', async t => {
  const f = returning(t);
  f.schedule();
  f.registry.peopleSignedOut = true;
  await f.run(350);
  assert.equal(f.jobs.size, 0);
  assert.deepEqual(f.reads, []);
  f.registry.peopleSignedOut = false;
  f.schedule();
  await f.run(350);
  assert.equal(f.editor.dirty, false);
});
