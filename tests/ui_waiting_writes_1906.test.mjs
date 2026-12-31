import test from 'node:test';
import assert from 'node:assert/strict';
import { Editor, restoreEditor } from '../web/editor.mjs';
import { RecoveryJournal } from '../web/journal.mjs';
import { MessageEditWriting, messageEditStore } from '../web/message-edit-writing.mjs';
import { EditorSession, RuntimeAuthority } from '../web/session.mjs';

function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

function browserJournal() {
  const writes = [], rows = new Map(), events = [];
  const backend = {
    put(row, current = () => true) {
      const write = deferred();
      writes.push({ ...write, row });
      events.push(row.snapshot.draft.body);
      return write.promise.then(() => {
        if (!current()) throw Error('Editor no longer owns this write.');
        rows.set(row.id, structuredClone(row));
      });
    },
    get: async id => structuredClone(rows.get(id)),
    removeExact: async (id, stamp) => {
      events.push('delete');
      return rows.get(id)?.stamp === stamp && rows.delete(id);
    },
  };
  return { writes, events, backend, journal: new RecoveryJournal(backend, 'fixture-tab') };
}

function editorFixture(kind = 'reply') {
  const context = { instanceId: 'fixture', actor: 'person', topicId: 'topic', kind,
    sourceRef: { kind: 'topic', id: 'topic' } };
  const draft = { id: 'draft', generation: 'gen', revision: 0, body: '' };
  return { context, draft, editor: new Editor(context, draft) };
}

const tick = () => new Promise(resolve => setImmediate(resolve));

for (const kind of ['reply', 'note']) for (const burst of [30, 90]) {
  test(`1906 ${kind} burst of ${burst} edits lands only the in-flight row and the newest row`, async () => {
    const { writes, backend, journal } = browserJournal();
    const { context, draft, editor } = editorFixture(kind);
    editor.edit({ body: 'First' });
    const first = journal.save(editor.snapshot(), undefined, undefined, editor);
    await tick();
    assert.equal(writes[0].row.snapshot.draft.body, 'First');
    const waiters = [];
    for (let index = 0; index < burst; index++) {
      editor.edit({ body: 'First ' + 'X'.repeat(index + 1) });
      waiters.push(journal.save(editor.snapshot(), undefined, undefined, editor));
    }
    editor.edit({ body: 'Last revision shorter' });
    waiters.push(journal.save(editor.snapshot(), undefined, undefined, editor));
    assert.ok(waiters.every(waiter => waiter === waiters[0]));
    let settled = false;
    const waiting = Promise.all(waiters).then(stamps => { settled = true; return stamps; });
    writes[0].resolve();
    await first;
    await tick();
    assert.equal(writes.length, 2);
    assert.equal(settled, false);
    assert.equal(writes[1].row.snapshot.draft.body, 'Last revision shorter');
    writes[1].resolve();
    assert.deepEqual(await waiting, waiters.map(() => writes[1].row.stamp));
    const reload = new RecoveryJournal(backend, 'fixture-tab');
    const kept = await reload.own(editor.key);
    assert.equal(restoreEditor(context, draft, kept.snapshot).draft.body, 'Last revision shorter');
  });
}

test('1906 mixed fixed and latest picture writes share their actual stamp and use the newest predicates', async () => {
  const { writes, journal } = browserJournal();
  const { editor } = editorFixture();
  editor.edit({ body: 'before picture', attachments: [{ id: 'picture' }] });
  const fixed = journal.save(editor.snapshot(), undefined, undefined, editor);
  await tick();
  const obsolete = journal.saveLatest(editor.key, () => { assert.fail('obsolete snapshot ran'); },
    () => { assert.fail('obsolete guard ran'); }, () => { assert.fail('obsolete acknowledgement ran'); }, undefined, editor);
  editor.edit({ body: 'short', attachments: [{ id: 'picture' }] });
  editor.uploadState = { format: 2, client_cycle_id: editor.clientCycleId, revision: 1, entries: [], submission_links: {} };
  const pending = journal.save(editor.snapshot(), () => true, undefined, editor);
  let guards = 0;
  const newest = journal.saveLatest(editor.key, () => editor.snapshot(),
    () => { guards++; return true; }, () => false, undefined, editor);
  assert.equal(obsolete, pending);
  assert.equal(pending, newest);
  writes[0].resolve();
  await fixed;
  await tick();
  assert.equal(writes.length, 2);
  assert.equal(writes[1].row.snapshot.draft.body, 'short');
  assert.equal(writes[1].row.snapshot.format, 2);
  assert.deepEqual(writes[1].row.snapshot.draft.attachments, [{ id: 'picture' }]);
  writes[1].resolve();
  assert.equal(await newest, writes[1].row.stamp);
  assert.equal(guards, 2);
});

test('1906 a replacement at the same key cannot absorb the previous editor’s guard', async () => {
  const { writes, journal } = browserJournal();
  const { editor } = editorFixture();
  const blocker = journal.save(editor.snapshot());
  await tick();
  const old = journal.saveLatest(editor.key, () => assert.fail('retired editor captured'),
    () => false, undefined, undefined, editor);
  const retire = assert.rejects(old, /editor was replaced/);
  const { editor: next } = editorFixture();
  assert.equal(next.key, editor.key);
  next.edit({ body: 'New owner' });
  const latest = journal.save(next.snapshot(), undefined, undefined, next);
  writes[0].resolve();
  await blocker;
  await retire;
  await tick();
  assert.equal(writes[1].row.snapshot.draft.body, 'New owner');
  writes[1].resolve();
  await latest;
});

test('1906 command checkpoints, transitions, reads and exact removal are queue barriers', async () => {
  const { writes, events, journal } = browserJournal();
  const { editor } = editorFixture();
  editor.edit({ body: 'first' });
  const inFlight = journal.save(editor.snapshot(), undefined, undefined, editor);
  await tick();
  editor.edit({ body: 'before ticket' });
  const draft = journal.save(editor.snapshot(), undefined, undefined, editor);
  const ticket = journal.save({ ...editor.snapshot(), attempts: [{ dispatched: true }] });
  const receipt = journal.transition(editor.key, () => ({ ...editor.snapshot(), attempts: [{ receipt: 'committed' }] }),
    () => events.push('transition'));
  const read = journal.own(editor.key);
  const cleared = journal.removeExact(editor.key, 'an earlier stamp');
  editor.edit({ body: 'after barriers' });
  const later = journal.save(editor.snapshot(), undefined, undefined, editor);

  writes[0].resolve();
  await inFlight;
  await tick();
  writes[1].resolve();
  await draft;
  await tick();
  assert.deepEqual(writes[2].row.snapshot.attempts, [{ dispatched: true }]);
  writes[2].resolve();
  await ticket;
  await tick();
  writes[3].resolve();
  await receipt;
  assert.deepEqual((await read).snapshot.attempts, [{ receipt: 'committed' }]);
  assert.equal(await cleared, false);
  await tick();
  assert.deepEqual(events, ['first', 'before ticket', 'before ticket', 'transition', 'after barriers', 'delete', 'after barriers']);
  writes[4].resolve();
  await later;
});

for (const editAfterCheckpoint of [false, true]) {
  test(`1906 a failed dispatch cannot leak into recovery (edit ${editAfterCheckpoint ? 'after' : 'before'} checkpoint)`, async () => {
    const { writes, backend, journal } = browserJournal();
    const { editor, context, draft } = editorFixture();
    const authority = { authority_id: 'authority', authority_epoch: 'epoch', continuity: 'initial' };
    const commands = [];
    const api = { command: request => commands.push(request) };
    const runtime = new RuntimeAuthority({ api, instanceId: context.instanceId, authority });
    const session = new EditorSession(editor, { api, journal, authority, runtime });
    editor.edit({ body: 'first words' });
    const first = session.persist(undefined, true);
    await tick();
    const entry = session.attempt(session.envelope('draft.save', 'dispatch', { draft_id: draft.id }, {}, {}));
    editor.edit({ body: 'later words' });
    const keep = () => session.persist(undefined, true);
    let later;
    if (!editAfterCheckpoint) later = keep();
    const dispatch = session.dispatch(entry);
    const rejected = assert.rejects(dispatch, /fixture device write failed/);
    assert.equal(entry.dispatched, true);
    if (editAfterCheckpoint) later = keep();
    writes[0].resolve();
    await first;
    await tick();
    if (!editAfterCheckpoint) {
      assert.equal(writes[1].row.snapshot.attempts[0].dispatched, false);
      writes[1].resolve();
      await later;
      await tick();
    }
    const checkpoint = writes[editAfterCheckpoint ? 1 : 2];
    assert.equal(checkpoint.row.snapshot.attempts[0].dispatched, true);
    checkpoint.reject(Error('fixture device write failed'));
    await rejected;
    await tick();
    assert.deepEqual(commands, []);
    assert.equal(entry.dispatched, false);
    if (editAfterCheckpoint) {
      assert.equal(writes[2].row.snapshot.attempts[0].dispatched, false);
      writes[2].resolve();
      await later;
    }
    const reload = new RecoveryJournal(backend, 'fixture-tab');
    const { snapshot } = await reload.own(editor.key);
    const recovered = restoreEditor(context, draft, snapshot);
    const restored = new EditorSession(recovered, { api, journal: reload, authority, runtime, snapshot });
    assert.equal(recovered.draft.body, 'later words');
    assert.equal(restored.attempts[0].dispatched, false);
  });
}

test('1906 message edit input coalesces but Done waits for its own exact pending envelope', async () => {
  const writes = [], commands = [];
  let kept;
  const store = {
    put(row) {
      const write = deferred();
      writes.push({ ...write, row });
      return write.promise.then(() => { kept = structuredClone(row); });
    },
    get: () => kept,
  };
  const api = { command(request) { commands.push(request); return Promise.reject(Error('fixture response lost')); } };
  const options = { message: { id: 'message', body: 'Original', revision: 1 },
    bootstrap: { instance_id: 'fixture', actor: 'person', authority: {} }, api, store };
  const editing = new MessageEditWriting(options);
  assert.equal(editing.edit('First change'), true);
  await tick();
  for (const words of ['First much longer change', 'Last shorter change']) assert.equal(editing.edit(words), true);
  const done = editing.save();
  await tick();
  assert.equal(writes.length, 1);
  writes[0].resolve();
  await tick();
  assert.equal(writes[1].row.value, 'Last shorter change');
  assert.equal(writes[1].row.pending, null);
  writes[1].resolve();
  await tick();
  assert.deepEqual(commands, []);
  assert.equal(writes[2].row.pending.args.body, 'Last shorter change');
  writes[2].resolve();
  await done;
  assert.equal(commands.length, 1);
  const reload = new MessageEditWriting(options);
  await reload.load();
  assert.equal(reload.value, 'Last shorter change');
  assert.deepEqual(reload.pending, commands[0]);
});

test('1906 closing a message edit waits for failed coalesced input and releases its store', async () => {
  const writes = [], commands = [];
  let closed = 0;
  const store = {
    put(row) {
      const write = deferred();
      writes.push({ ...write, row });
      return write.promise;
    },
    close() { closed++; },
  };
  const editing = new MessageEditWriting({
    message: { id: 'message', body: 'Original', revision: 1 },
    bootstrap: { instance_id: 'fixture', actor: 'person', authority: {} },
    api: { command: request => commands.push(request) }, store,
  });
  editing.value = 'First change';
  const first = editing.persist(null, true);
  await tick();
  editing.value = 'Second change';
  const second = editing.persist(null, true);
  editing.value = 'Final change';
  const latest = editing.persist(null, true);
  assert.equal(second, latest);
  const refused = assert.rejects(latest, /device write failed/);
  const closing = editing.close(editing.serial);
  assert.equal(closed, 0);
  writes[0].resolve();
  await first;
  await tick();
  assert.equal(writes[1].row.value, 'Final change');
  assert.equal(closed, 0);
  writes[1].reject(Error('device write failed'));
  await refused;
  await closing;
  assert.equal(editing.journalError, 'device write failed');
  assert.equal(closed, 1);
  assert.deepEqual(commands, []);
});

// Hold the actual store's transactions until the test delivers oncomplete.
function editDevice({ strict = true } = {}) {
  let locked = false, saved;
  const writes = [], events = [];
  const locks = {
    async request(key, options, run) {
      if (locked) return run(null);
      locked = true;
      events.push('lock');
      try { await run({ name: key }); }
      finally { locked = false; events.push('unlock'); }
    },
  };
  const indexedDB = {
    open() {
      let closed = false;
      const request = { result: {
        close() { closed = true; events.push('close'); },
        transaction(name, mode, options) {
          if (closed) throw Error('Device is closed');
          const tx = {
            durability: strict ? options?.durability : 'default',
            abort() { events.push('abort'); },
            objectStore: () => ({
              get() { queueMicrotask(() => tx.oncomplete()); return { result: structuredClone(saved) }; },
              put(row) {
                writes.push({ row, tx, commit() { saved = structuredClone(row); tx.oncomplete(); } });
              },
            }),
          };
          return tx;
        },
      } };
      queueMicrotask(() => request.onsuccess());
      return request;
    },
  };
  const binding = { instance_id: 'fixture', actor_id: 'person', message_id: 'message' };
  return { open: () => messageEditStore(binding, { navigator: { locks }, indexedDB }), writes, events };
}

const editOptions = { message: { id: 'message', body: 'Original', revision: 1 },
  bootstrap: { instance_id: 'fixture', actor: 'person', authority: {} } };

for (const capture of [false, true]) {
  test('1906 Reader Escape holds the lock until queued text' + (capture ? ' and picture capture' : '') + ' settle', async () => {
    const { open, writes, events } = editDevice();
    const store = await open();
    const editing = new MessageEditWriting({ ...editOptions, store });
    const picture = deferred();
    if (capture) editing.images = { captures: new Set([picture.promise]), keepCaptures: () => picture.promise };
    editing.edit('A');
    await tick();
    editing.edit('AB');
    editing.edit('ABC');
    const closing = editing.close();
    assert.equal(editing.close(), closing);
    const reopened = open().catch(error => error);
    await tick();
    assert.deepEqual(events, ['lock']);
    assert.equal(writes.length, 1);
    assert.equal(writes[0].row.value, 'A');
    writes[0].commit();
    await tick();
    assert.equal(writes[1].row.value, 'ABC');
    assert.deepEqual(writes.map(write => write.tx.durability), ['strict', 'strict']);
    assert.deepEqual(events, ['lock']);
    writes[1].commit();
    await tick();
    if (capture) {
      assert.deepEqual(events, ['lock']);
      picture.resolve();
    }
    await closing;
    const next = await reopened;
    assert.ok(!(next instanceof Error), next.message);
    assert.deepEqual(events, ['lock', 'close', 'unlock', 'lock']);
    const back = new MessageEditWriting({ ...editOptions, store: next });
    await back.load();
    assert.equal(back.value, 'ABC');
    assert.equal(back.pending, null);
    await back.close();
  });
}

test('1906 message edits refuse a downgraded write before sending', async () => {
  const { open, writes, events } = editDevice({ strict: false });
  const commands = [];
  const editing = new MessageEditWriting({ ...editOptions, store: await open(), api: { command: row => commands.push(row) } });
  editing.value = 'New words';
  const saving = editing.save();
  // The fixture holds every put. Detect an unexpected write before waiting
  // for the save, since no one will complete a downgraded transaction.
  await tick();
  assert.equal(writes.length, 0, 'a downgraded transaction must never reach put');
  await saving;
  assert.match(editing.journalError, /Strict recovery durability/);
  assert.equal(editing.pending, null);
  assert.deepEqual(writes, []);
  assert.deepEqual(commands, []);
  await editing.close();
  assert.deepEqual(events, ['lock', 'abort', 'close', 'unlock']);
});

for (const success of [false, true]) {
  test('1906 repeated Reader Save waits for a picture envelope that ' + (success ? 'commits' : 'fails'), async () => {
    const held = deferred(), writes = [], commands = [];
    const store = { put(row) { writes.push(row); return held.promise; } };
    const lookup = deferred(), reads = [];
    const api = {
      async command(row) { commands.push(row); throw Error('fixture offline'); },
      view(kind, args) { reads.push([kind, args]); return lookup.promise; },
    };
    const editing = new MessageEditWriting({ ...editOptions, store, api });
    editing.value = 'Exact words ';
    editing.images = { refs: [{ id: 'ready' }] };
    const saving = editing.save();
    await tick();
    assert.equal(writes.length, 1);
    const second = editing.save();
    // Retry can also be invoked directly, independently of the Save guard.
    const earlyRetry = editing.retry();
    await tick();
    assert.deepEqual(commands, []);
    if (success) held.resolve();
    else held.reject(Error('device full'));
    await Promise.all([saving, second, earlyRetry]);
    assert.equal(writes.length, 1);
    assert.deepEqual(writes[0].pending.args, { body: 'Exact words ', attachments: [{ id: 'ready' }] });
    assert.deepEqual(commands, success ? [writes[0].pending] : []);
    assert.deepEqual(reads, []);
    if (success) {
      assert.equal(editing.state, 'uncertain');
      const retry = editing.retry();
      const shortcut = editing.save();
      const duplicateRetry = editing.retry();
      await tick();
      const { operation_id, instance_id } = writes[0].pending;
      assert.deepEqual(reads, [['operation', { operation_id }]]);
      assert.deepEqual(commands, [writes[0].pending]);
      lookup.resolve({ instance_id, operation_id, status: 'unknown', recorded: false });
      await Promise.all([retry, shortcut, duplicateRetry]);
      assert.deepEqual(commands, [writes[0].pending, writes[0].pending]);
    } else {
      assert.equal(editing.pending, null);
      assert.equal(editing.journalError, 'device full');
    }
  });
}

test('1906 a committed dispatch survives a waiting edit while the command is unanswered', async () => {
  const { writes, backend, journal } = browserJournal();
  const { editor, context, draft } = editorFixture();
  const authority = { authority_id: 'authority', authority_epoch: 'epoch', continuity: 'initial' };
  const answer = deferred(), commands = [];
  const api = { command(request) { commands.push(request); return answer.promise; } };
  const runtime = new RuntimeAuthority({ api, instanceId: context.instanceId, authority });
  const session = new EditorSession(editor, { api, journal, authority, runtime });
  editor.edit({ body: 'at dispatch' });
  const entry = session.attempt(session.envelope('draft.save', 'dispatch', { draft_id: draft.id }, {}, {}));
  const dispatch = session.dispatch(entry);
  await tick();
  assert.equal(writes[0].row.snapshot.attempts[0].dispatched, true);
  assert.deepEqual(commands, []);
  editor.edit({ body: 'new words' });
  const later = session.persist(undefined, true);
  assert.equal(session.snapshot().attempts[0].dispatched, false);
  writes[0].resolve();
  await tick();
  assert.deepEqual(commands, [entry.envelope]);
  assert.equal(writes[1].row.snapshot.attempts[0].dispatched, true);
  writes[1].resolve();
  await later;
  const row = await new RecoveryJournal(backend, 'fixture-tab').own(editor.key);
  assert.equal(row.snapshot.draft.body, 'new words');
  assert.deepEqual(row.snapshot.attempts, [entry]);
  // The new reader now owns recovery. A late answer cannot overwrite it.
  session.registered = () => false;
  answer.resolve(null);
  await dispatch;
  assert.equal(writes.length, 2);
});

test('1906 a merged save opens no extra queue span and accounts for the actual put', async () => {
  const { writes, journal } = browserJournal();
  const { editor } = editorFixture();
  const spans = [], ended = [], counts = [];
  const trace = name => ({
    span(phase) {
      const key = name + '/' + phase;
      spans.push(key);
      return () => ended.push(key);
    },
    count(counter) { counts.push([name, counter]); },
  });
  const a = journal.save(editor.snapshot(), undefined, trace('first'), editor);
  editor.edit({ body: 'latest' });
  const b = journal.save(editor.snapshot(), undefined, trace('latest'), editor);
  assert.equal(a, b);
  await tick();
  assert.deepEqual(spans, ['first/journal_queue', 'latest/journal_backend']);
  assert.deepEqual(ended, ['first/journal_queue']);
  assert.deepEqual(counts, [['latest', 'backend_puts']]);
  writes[0].resolve();
  await a;
  assert.deepEqual(ended, spans);
});
