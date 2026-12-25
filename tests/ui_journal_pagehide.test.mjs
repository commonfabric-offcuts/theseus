import test from 'node:test';
import { journalEnvironment } from './fixtures/item_721_idb.mjs';
import assert from 'node:assert/strict';

// Item 67: another tab asks whether a saved copy's writer is still open by
// looking for that writer's Web Lock (journal.mjs, free()). A page that goes
// into the back/forward cache is hidden but not gone, and a lock it still
// holds there makes its saved copy read "open in another tab" for as long as
// the page sits in the cache. So the journal lets its locks go on every
// pagehide from the moment it holds one, not only once the page's start has
// got as far as registering its own pagehide handler, which a page hidden
// earlier, or one whose start failed, never reaches.

// Web Locks as a browser keeps them: one holder per name, query lists them.
function fakeLocks() {
  const held = new Map();
  return {
    held,
    request(name, options, callback) {
      if (held.has(name)) return Promise.resolve(callback(null));
      const lock = { name, mode: options.mode };
      held.set(name, lock);
      return Promise.resolve(callback(lock)).finally(() => held.delete(name));
    },
    query: async () => ({ held: [...held.values()] }),
  };
}
function fakeIndexedDB(transaction = () => { throw Error('no store in this check'); }) {
  return { open() {
    const request = {};
    queueMicrotask(() => { request.result = { close() {}, transaction }; request.onsuccess(); });
    return request;
  } };
}
// A window that can be hidden: pagehide, as a browser sends it on entering the cache.
function fakeWindow() {
  const listeners = [];
  return { addEventListener: (name, fn) => listeners.push([name, fn]),
    hide: persisted => { for (const [name, fn] of listeners) if (name === 'pagehide') fn({ type: 'pagehide', persisted }); } };
}

test('a page hidden before its start registers anything lets its writer lock go', async t => {
  const locks = fakeLocks(), saved = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { locks } });
  globalThis.indexedDB = fakeIndexedDB();
  t.after(() => { Object.defineProperty(globalThis, 'navigator', saved); delete globalThis.indexedDB; });
  const { openJournal } = await import('../web/journal.mjs');
  const win = fakeWindow();
  const journal = await openJournal({ instanceId: 'i1', actor: 'person', win });
  const name = 'aim-next-recovery-writer:' + JSON.stringify(['i1', 'person', journal.writerId]);
  assert.ok(locks.held.has(name), 'the open journal holds its writer lock');
  // The page goes into the back/forward cache; nothing else ran.
  win.hide(true);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal((await navigator.locks.query()).held.some(lock => lock.name === name), false,
    'once the page is hidden, another tab finds the writer free');
});

test('item 721 recovery retains the originating request error before transaction abort supplies one', async t => {
  const saved = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { locks: fakeLocks() } });
  const failure = new DOMException('The selected file could not be stored', 'UnknownError');
  let puts = 0;
  globalThis.indexedDB = fakeIndexedDB(() => {
    const tx = { durability: 'strict', error: null, objectStore: () => ({
      get() { const request = {}; queueMicrotask(() => request.onsuccess({ target: { result: undefined } })); return request; },
      put() { puts++; queueMicrotask(() => tx.onerror({ target: { error: failure } })); },
    }) };
    return tx;
  });
  t.after(() => { Object.defineProperty(globalThis, 'navigator', saved); delete globalThis.indexedDB; });
  const { openJournal } = await import('../web/journal.mjs'), { editorKey } = await import('../web/editor.mjs');
  const journal = await openJournal({ instanceId: 'i1', actor: 'person', win: fakeWindow() });
  t.after(() => journal.close());
  const context = { instanceId: 'i1', actor: 'person', kind: 'reply', sourceRef: { kind: 'message', id: 'source' }, topicId: 'topic' };
  await assert.rejects(journal.save({ format: 2, context, key: editorKey(context) }), error => error === failure, 'the exact originating storage error is retained');
  assert.equal(puts, 1, 'the real journal reached the failed storage boundary');
});

function rowDatabase(rows) {
  return fakeIndexedDB(() => {
    let pending = 0;
    const tx = { durability: 'strict', error: null, abort() { queueMicrotask(() => tx.onabort?.()); } };
    const schedule = action => { pending++; queueMicrotask(() => { action(); if (!--pending) queueMicrotask(() => { if (!pending) tx.oncomplete?.(); }); }); };
    tx.objectStore = () => ({
      get(id) { const request = {}; schedule(() => request.onsuccess({ target: { result: rows.get(id) } })); return request; },
      delete(id) { schedule(() => rows.delete(id)); },
      put(row) { const request = {}; schedule(() => { rows.set(row.id, structuredClone(row)); request.onsuccess?.(); }); return request; },
    });
    return tx;
  });
}

test('item 721 the real journal adapter stores binary once and reads exact bytes and legacy Blob rows', async t => {
  const saved = Object.getOwnPropertyDescriptor(globalThis, 'navigator'), rows = new Map();
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { locks: fakeLocks() } });
  globalThis.indexedDB = rowDatabase(rows);
  t.after(() => { Object.defineProperty(globalThis, 'navigator', saved); delete globalThis.indexedDB; });
  const { openJournal } = await import('../web/journal.mjs'), { editorKey } = await import('../web/editor.mjs');
  const journal = await openJournal({ instanceId: 'i1', actor: 'person', win: fakeWindow() });
  t.after(() => journal.close());
  const context = { instanceId: 'i1', actor: 'person', kind: 'reply', sourceRef: { kind: 'message', id: 'source' }, topicId: 'topic' }, key = editorKey(context);
  const original = new Uint8Array([1, 3, 9, 255]), metadata = { name: 'image.png', size: 4, type: 'image/png', last_modified: 0 };
  const entry = { selection_id: 'selected', file: metadata, bytes_ref: null, bytes_state: 'capturing' };
  const snapshot = () => ({ format: 2, context, key, uploadState: { entries: [entry] } });
  const bytes = { id: JSON.stringify([key, 'upload-bytes', entry.selection_id]), kind: 'upload-bytes-v1', scope: JSON.stringify(['i1', 'person']),
    editorKey: key, selection_id: entry.selection_id, created_by_writer: journal.writerId, metadata, blob: new Blob([original], { type: metadata.type }) };
  await journal.capture(key, snapshot, bytes, entry, () => true);
  const stored = rows.get(bytes.id);
  assert.ok(stored.data instanceof ArrayBuffer); assert.equal(stored.blob, undefined, 'IDB receives no Blob/File backing');
  assert.deepEqual(new Uint8Array(stored.data), original); assert.equal(rows.size, 2, 'one byte row and one metadata row');
  assert.equal(entry.bytes_state, 'durable');
  const read = await journal.readBytes(key, bytes.id);
  assert.deepEqual(new Uint8Array(await read.blob.arrayBuffer()), original); assert.equal(read.blob.type, metadata.type);
  assert.equal(read.data, undefined, 'the logical read keeps the existing Blob interface');
  rows.set(bytes.id, bytes);
  assert.deepEqual(new Uint8Array(await (await journal.readBytes(key, bytes.id)).blob.arrayBuffer()), original, 'legacy Blob rows stay readable');
  rows.set(bytes.id, { ...stored, scope: 'another instance' });
  await assert.rejects(journal.readBytes(key, bytes.id), /retained image bytes are unavailable/, 'the physical representation never bypasses scope');
  await assert.rejects(journal.save({ ...snapshot(), misplaced: original }), /identity does not match/, 'binary bytes remain forbidden inside editor metadata');
});

test('the signed-out writer can reopen its journal only in the same confirmed actor and free tab', async t => {
  const saved = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { locks: fakeLocks() } });
  globalThis.indexedDB = fakeIndexedDB();
  t.after(() => { Object.defineProperty(globalThis, 'navigator', saved); delete globalThis.indexedDB; });
  const { openJournal } = await import('../web/journal.mjs');
  const hints = new Map(), win = { ...fakeWindow(), sessionStorage: {
    getItem: key => hints.get(key), setItem: (key, value) => hints.set(key, value),
  } };
  const options = { instanceId: 'i1', actor: 'person', person: true, win };
  const first = await openJournal(options);
  const writer = first.writerId;
  first.keepForSignIn();
  const clone = await openJournal(options);
  assert.notEqual(clone.writerId, writer, 'an open tab retains its writer lock');
  clone.close();
  first.close();
  await new Promise(resolve => setImmediate(resolve));
  const different = await openJournal({ ...options, actor: 'somebody else' });
  assert.notEqual(different.writerId, writer);
  different.close();
  const returning = await openJournal(options);
  assert.equal(returning.writerId, writer, 'the confirmed returning actor can read the same journal');
  returning.close();
});

test('1402 a reload can resume only its own interrupted send, without taking an open tab or a plain draft', async t => {
  const { rows } = journalEnvironment(t), hints = new Map();
  const { openJournal } = await import('../web/journal.mjs'), { editorKey } = await import('../web/editor.mjs');
  const tab = async (storage, type) => {
    const win = { ...fakeWindow(), performance: { getEntriesByType: () => [{ type }] },
      sessionStorage: { getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value) } };
    const journal = await openJournal({ instanceId: 'i1', actor: 'person', win });
    t.after(() => journal.close());
    return journal;
  };
  const first = await tab(hints, 'navigate');
  const save = async (id, dispatched) => {
    const context = { instanceId: 'i1', actor: 'person', kind: 'reply', sourceRef: { kind: 'message', id }, topicId: 'topic' };
    const key = editorKey(context);
    await first.save({ format: 1, context, key, draft: { body: id },
      submissions: dispatched ? [{ id, status: 'prepared', sendOperationId: 'original' }] : [],
      attempts: dispatched ? [{ envelope: { kind: 'message.send', operation_id: 'original' }, dispatched, submissionId: id }] : [] });
    return key;
  };
  const pending = await save('unsent', true), draft = await save('draft', false);
  const waiting = await save('waiting', false);
  const row = (await first.own(waiting)).snapshot;
  row.draft.body = 'Second';
  row.submissions = [{ id: 'first', status: 'refused', snapshot: { body: 'First' }, waitingForBox: true,
    receipt: { error: { code: 'SEND_NOT_RECEIVED' } } }];
  await first.save(row);
  const invalid = await save('unverified', false);
  const copy = (await first.own(invalid)).snapshot;
  copy.submissions = [{ id: 'unverified', status: 'prepared', preparationConfirmed: true, topicId: 'topic',
    sourceRef: copy.context.sourceRef, prepareOperationId: 'prepare', sendOperationId: 'reserved',
    prepareReceipt: { recorded: true, instance_id: 'i1', operation_id: 'prepare', kind: 'submission.prepare',
      status: 'committed', result: { submission_id: 'unverified', send_operation_id: 'different' } } }];
  await first.save(copy);
  // Before the single box, this tab stored its offline text under its writer ID.
  const legacy = await save('legacy-draft', false);
  const old = rows.get(first.id(legacy));
  Object.assign(old.snapshot, { localVersion: 1, ackVersion: 0, activeAuthority: { authority_id: 'a', authority_epoch: 'e' } });
  const clone = await tab(new Map(hints), 'reload');
  assert.equal(await clone.resumeInterruptedSend(pending), null, 'another tab owns the send');
  first.close();
  await new Promise(resolve => setImmediate(resolve));
  const fresh = await tab(new Map(hints), 'navigate');
  assert.equal(fresh.resumeInterruptedSend, undefined);
  const reload = await tab(hints, 'reload');
  assert.equal((await reload.resumeUnsaved(legacy)).snapshot.draft.body, 'legacy-draft');
  assert.equal(rows.has(first.id(legacy)), false);
  assert.equal(await reload.resumeInterruptedSend(draft), null);
  assert.equal(await reload.resumeInterruptedSend(invalid), null, 'preparation must reserve this send ID');
  assert.equal((await reload.resumeInterruptedSend(pending)).snapshot.draft.body, 'unsent');
  assert.equal((await reload.own(pending)).snapshot.attempts[0].envelope.operation_id, 'original');
  const deferred = (await reload.resumeInterruptedSend(waiting)).snapshot;
  assert.equal(deferred.draft.body, 'Second');
  assert.equal(deferred.submissions[0].snapshot.body, 'First');
  assert.deepEqual([...rows.keys()].sort(), [
    first.id(draft), first.id(invalid), JSON.stringify([legacy, 'unsaved']), reload.id(pending), reload.id(waiting),
  ].sort());
  assert.equal(await clone.resumeInterruptedSend(pending), null);
});

for (const [cut, picture] of [['prepared', false], ['prepared', true], ['busy', false], ['unknown', false]]) {
  test(`1402 same-tab reload after ${cut}${picture ? ' with picture' : ''} preserves the reserved message reply and posts once`, async t => {
    const { spawn } = await import('node:child_process');
    const { fixtureControl } = await import('./fixture_control.mjs');
    const { openJournal } = await import('../web/journal.mjs');
    const { Api } = await import('../web/api.mjs');
    const { EditorRegistry } = await import('../web/app-session.mjs');
    const child = spawn('/usr/bin/python3', ['-B', 'tests/fixtures/ui_http.py', '--freshness', '--media']);
    const { control, exit, errors } = fixtureControl(child);
    const hints = new Map();
    journalEnvironment(t);
    t.after(async () => {
      child.stdin.end(); assert.equal((await exit).code, 0, errors());
    });
    const facts = await control({ method: 'ready' }), source = facts.sources[0];
    const sends = [], checks = [], prepares = [];
    let reloaded = false;
    const api = new Api(facts.token, async (url, init) => {
      const envelope = JSON.parse(init.body ?? '{}');
      if (envelope.kind === 'submission.prepare') prepares.push(envelope.args.send_operation_id);
      if (envelope.kind === 'message.send') {
        sends.push(envelope.operation_id);
        if (!reloaded && cut === 'busy') return Response.json({ recorded: false, status: 'retryable',
          error: { code: 'SERVER_BUSY', retryable: true } });
      }
      const response = await fetch(new URL(url, facts.origin), { ...init, headers: { ...init.headers, Origin: facts.origin } });
      if (!reloaded && cut === 'unknown' && envelope.kind === 'message.send') throw Error('Lost response');
      return response;
    });
    api.pause = async () => {};
    const view = api.view.bind(api);
    api.view = (name, args, options) => {
      if (name === 'operation') checks.push(args.operation_id);
      return view(name, args, options);
    };
    const bootstrap = await api.bootstrap();
    const open = async type => {
      const win = { ...fakeWindow(), performance: { getEntriesByType: () => [{ type }] },
        sessionStorage: { getItem: key => hints.get(key), setItem: (key, value) => hints.set(key, value) } };
      const journal = await openJournal({ instanceId: bootstrap.instance_id, actor: bootstrap.actor, win });
      // No other device copies to list. Exercise the real row transaction, writer locks and registry.
      journal.backend.forEditor = async () => ({ items: [], nextCursor: null });
      journal.backend.currentCandidates = async () => [];
      const changed = editor => {
        if (type !== 'reload') return;
        for (const item of editor.submissions) for (const attachment of item.snapshot.attachments)
          registry.sessionFor(editor).uploads.previewSubmissionSize(item, attachment);
      };
      const registry = new EditorRegistry({ api, bootstrap, journal, changed, timers: {
        setTimeout: run => run, clearTimeout: () => {}, now: () => 0,
      } });
      const close = () => { registry.dispose(); journal.close(); };
      t.after(close);
      const { editors: { reply } } = await registry.initializeCard(source, { id: facts.topic_id });
      return { reply, session: registry.sessionFor(reply), journal, registry, close };
    };
    const first = await open('navigate'), body = 'Keep these exact words ' + cut;
    first.reply.edit({ body, attachments: picture ? [{ id: facts.media[0].id }] : [] });
    if (picture) await first.session.uploads.validateRetained();
    if (cut === 'prepared') first.session.sendPrepared = async () => {}; // stop at the durable preparation
    const item = await first.session.send({ stay: true });
    assert.equal(item.status, 'prepared');
    const id = item.sendOperationId;
    const row = (await first.journal.own(first.reply.key)).snapshot;
    assert.equal(row.attempts.find(e => e.envelope.kind === 'message.send')?.dispatched,
      cut === 'prepared' ? undefined : cut === 'unknown');
    assert.deepEqual(sends, Array(cut === 'busy' ? 4 : cut === 'prepared' ? 0 : 1).fill(id));
    first.close();
    await new Promise(resolve => setImmediate(resolve));
    reloaded = true;
    const next = await open('reload');
    const pending = next.reply.submissions.find(s => s.id === item.id);
    assert.equal(pending?.sendOperationId, id, 'reload adopts this tab’s reserved reply');
    // Wait for the registry’s automatic resume. Only the lost response needs the lookup timer.
    await Promise.all(next.session.sends.values());
    if (cut === 'unknown') await next.registry.recoveryTimers.get(next.session)();
    assert.equal(pending.status, 'confirmed');
    await next.registry.resumeHeld();
    assert.deepEqual(prepares, [id]);
    assert.deepEqual(checks, cut === 'unknown' ? [id] : []);
    assert.deepEqual(sends, Array(cut === 'busy' ? 5 : 1).fill(id));
    const messages = await api.view('topic_messages', { topic_id: facts.topic_id });
    const posted = messages.items.filter(message => message.body === body);
    assert.equal(posted.length, 1);
    if (picture) assert.equal(posted[0].attachments[0].id, facts.media[0].id);
  });
}

test('219 one unsaved box survives reload, late saves, and actor switches without taking an active writer', async t => {
  const { rows } = journalEnvironment(t);
  const { openJournal } = await import('../web/journal.mjs'), { Editor } = await import('../web/editor.mjs');
  const scope = { instanceId: 'i1', actor: 'person' };
  const tab = async (actor = scope.actor) => {
    const journal = await openJournal({ ...scope, actor, win: fakeWindow() });
    t.after(() => journal.close());
    return journal;
  };
  const a = await tab(), b = await tab(), other = await tab('someone-else');
  const boxes = ['note', 'reply'].map(kind => new Editor({ ...scope, kind,
    sourceRef: { kind: 'message', id: 'm1' }, topicId: 't1' }, { id: kind, revision: 1, generation: 'ga' }));
  for (const editor of boxes) {
    const snapshot = () => ({ ...editor.snapshot(), activeAuthority: { authority_id: 'a', authority_epoch: 'e' }, attempts: [] });
    editor.edit({ body: 'Old' });
    const old = snapshot();
    old.attempts.push({ ticket: editor.saveTicket('offline-save'),
      envelope: { kind: editor.context.kind === 'reply' ? 'draft.save' : 'note.save', operation_id: 'offline-save' } });
    await a.save(old);
    editor.edit({ body: 'Typed offline' });
    await b.save(snapshot());
    await b.save(snapshot());
    assert.equal(await a.resumeUnsaved(editor.key), null);
    await assert.rejects(async () => other.resumeUnsaved(editor.key), /actor/);
    assert.equal((await a.own(editor.key)).snapshot.draft.body, 'Old');
    assert.equal([...rows.values()].find(row => row.pending?.[0].editorKey === editor.key).pending.length, 2);
    editor.ackVersion = editor.localVersion;
    const ack = editor.context.kind === 'note' ? a : b;
    await ack.save(snapshot());
    assert.equal((await ack.own(editor.key)).snapshot.ackVersion, editor.localVersion);
    assert.equal([...rows.values()].find(row => row.pending?.[0].editorKey === editor.key).pending.length, 1);
  }
  assert.equal([...rows.values()].filter(row => row.pending).length, 2);
  a.close(); b.close();
  await new Promise(resolve => setImmediate(resolve));
  const reload = await tab();
  for (const editor of boxes) {
    const restored = await reload.resumeUnsaved(editor.key);
    if (editor.context.kind === 'reply') {
      assert.equal(restored.snapshot.draft.body, 'Old');
      assert.equal(restored.snapshot.attempts[0].envelope.operation_id, 'offline-save');
    } else assert.equal(restored.snapshot.draft.body, 'Typed offline');
    assert.equal(restored.writerId, reload.writerId);
    await reload.save({ ...restored.snapshot, ackVersion: restored.snapshot.localVersion });
  }
  assert.equal([...rows.values()].filter(row => row.pending).length, 0);
});

for (const kind of ['reply', 'note']) {
  test('219 upgrade reloads a refused ' + kind + ' as local writing, keeping only unresolved save IDs', async t => {
    const { rows } = journalEnvironment(t);
    const { openJournal } = await import('../web/journal.mjs'), { Editor, restoreEditor } = await import('../web/editor.mjs');
    const scope = { instanceId: 'i1', actor: 'person' };
    const context = { ...scope, kind, sourceRef: { kind: 'message', id: 'm1' }, topicId: 't1' };
    const tab = async type => {
      const win = { ...fakeWindow(), sessionStorage, performance: { getEntriesByType: () => [{ type }] } };
      const journal = await openJournal({ ...scope, win });
      t.after(() => journal.close());
      return journal;
    };
    const first = await tab('navigate');
    const initial = { id: 'shared', revision: 1, generation: 'g', body: 'Friday at noon', reply_through: 7 };
    const editor = new Editor(context, { id: 'provisional', generation: 'local', revision: 0, reply_through: 7 });
    if (kind === 'reply') editor.uploadState = { format: 2, client_cycle_id: editor.clientCycleId,
      entries: [], revision: 0, submission_links: {} };
    editor.edit({ body: 'Friday at two' });
    const attempt = operation_id => ({ ticket: editor.saveTicket(operation_id), dispatched: true,
      envelope: { kind: kind === 'note' ? 'note.save' : 'draft.save', operation_id } });
    const refused = attempt('refused'), pending = attempt('unresolved');
    const error = { code: 'REVISION_CONFLICT' };
    refused.receipt = { ...refused.envelope, instance_id: scope.instanceId, recorded: true, status: 'rejected', error };
    const old = first.row({ ...editor.snapshot(), activeAuthority: { authority_id: 'a', authority_epoch: 'e' },
      attempts: [refused, pending], conflict: { error, attempted: refused.ticket.draft } });
    rows.set(old.id, old);
    first.close();
    await new Promise(resolve => setImmediate(resolve));
    const reload = await tab('reload');
    assert.equal(reload.previousWriter, first.writerId);
    assert.equal(await reload.resumeInterruptedSend(editor.key), null);
    const restored = await reload.resumeUnsaved(editor.key, initial);
    assert.equal(rows.has(old.id), false);
    assert.deepEqual(restored.snapshot.attempts, [pending]);
    const current = restoreEditor(context, initial, restored.snapshot);
    assert.equal(current.draft.body, 'Friday at two');
    assert.equal(current.conflict, null);
    assert.ok(current.dirty);
  });
}

test('219 fresh open takes only the latest available legacy text in the same reply cycle', async t => {
  const { rows } = journalEnvironment(t);
  const { openJournal } = await import('../web/journal.mjs'), { Editor } = await import('../web/editor.mjs');
  const scope = { instanceId: 'i1', actor: 'person' };
  const context = { ...scope, kind: 'reply', sourceRef: { kind: 'message', id: 'm1' }, topicId: 't1' };
  const initial = { id: 'draft', revision: 2, generation: 'g', reply_through: 7 };
  const editor = new Editor(context, { ...initial, revision: 1 });
  const tab = async () => {
    const journal = await openJournal({ ...scope, win: fakeWindow() });
    t.after(() => journal.close());
    return journal;
  };
  let ms = 0;
  const legacy = async (body, change = () => {}, active = false) => {
    const previous = await tab();
    editor.edit({ body });
    const row = previous.row({ ...editor.snapshot(), activeAuthority: { authority_id: 'a', authority_epoch: 'e' }, attempts: [] });
    row.saved_ms = ++ms;
    change(row.snapshot);
    rows.set(row.id, row);
    if (!active) previous.close();
    return row;
  };
  const older = await legacy('Older offline writing');
  const latest = await legacy('Flight moved to Tuesday', s => s.attempts.push({
    ticket: editor.saveTicket('offline'), envelope: { kind: 'draft.save', operation_id: 'offline' }, dispatched: true }));
  await legacy('Still open', undefined, true);
  await legacy('New send', s => s.submissions.push({ status: 'prepared' }));
  await legacy('File', s => s.draft.attachments = [{ id: 'photo' }]);
  await legacy('Other cycle', s => s.draft.reply_through--);
  await legacy('Old generation', s => s.draft.generation = 'previous');
  await legacy('Other actor', s => s.context.actor = 'other');
  await legacy('Different refusal', s => s.conflict = { error: { code: 'OTHER_ERROR' } });
  await legacy('Already saved', s => s.ackVersion = s.localVersion);
  await new Promise(resolve => setImmediate(resolve));
  const fresh = await tab();
  assert.equal(fresh.previousWriter, null);
  const restored = await fresh.resumeUnsaved(editor.key, initial);
  assert.equal(restored.snapshot.draft.body, 'Flight moved to Tuesday');
  assert.deepEqual(restored.snapshot.attempts, latest.snapshot.attempts);
  assert.equal(rows.has(latest.id), false);
  assert.equal(rows.has(older.id), true);
  await fresh.save({ ...restored.snapshot, attempts: [], ackVersion: restored.snapshot.localVersion });
  fresh.close();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(await (await tab()).resumeUnsaved(editor.key, initial), null, 'older text cannot replace the accepted save');
});

test('219 fresh open cannot revive older closed tabs after the latest offline save commits', async t => {
  const { rows, win } = journalEnvironment(t);
  const { openJournal } = await import('../web/journal.mjs'), { Editor } = await import('../web/editor.mjs');
  const scope = { instanceId: 'i1', actor: 'person' };
  const tab = async () => {
    const journal = await openJournal({ ...scope, win });
    t.after(() => journal.close());
    return journal;
  };
  const editor = new Editor({ ...scope, kind: 'reply', sourceRef: { kind: 'message', id: 'm1' }, topicId: 't1' },
    { id: 'draft', revision: 1, generation: 'g' });
  const key = editor.key, box = JSON.stringify([key, 'unsaved']);
  const type = async (body, ms) => {
    const writer = await tab();
    editor.edit({ body });
    await writer.save({ ...editor.snapshot(), activeAuthority: { authority_id: 'a', authority_epoch: 'e' },
      attempts: [{ ticket: editor.saveTicket(writer.writerId), envelope: { kind: 'draft.save', operation_id: writer.writerId } }] });
    rows.get(box).pending[0].saved_ms = ms;
    return writer;
  };
  const open = await type('Still editing', 50);
  const a = await type('Older offline writing', 100);
  const b = await type('Newer offline writing', 200);
  a.close(); b.close();
  await new Promise(resolve => setImmediate(resolve));
  const fresh = await tab();
  const restored = await fresh.resumeUnsaved(key, editor.draft);
  assert.equal(restored.snapshot.draft.body, 'Newer offline writing');
  assert.equal(restored.snapshot.attempts[0].envelope.operation_id, b.writerId);
  await fresh.save({ ...restored.snapshot, attempts: [], ackVersion: restored.snapshot.localVersion });
  fresh.close();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(await (await tab()).resumeUnsaved(key, editor.draft), null);
  assert.equal((await open.own(key)).snapshot.draft.body, 'Still editing');
  assert.deepEqual(rows.get(box).pending.map(row => row.writerId), [open.writerId]);
});

test('1753 a return after intervening topics reopens only the original account, topic and free writer', async t => {
  journalEnvironment(t);
  const { openJournal } = await import('../web/journal.mjs');
  const hints = new Map();
  const tab = async (topicId, actor = 'person', instanceId = 'i1') => {
    const win = { ...fakeWindow(), sessionStorage: {
      getItem: key => hints.get(key), setItem: (key, value) => hints.set(key, value), removeItem: key => hints.delete(key),
    } };
    const journal = await openJournal({ instanceId, actor, topicId, win });
    t.after(() => journal.close());
    return journal;
  };
  const a = await tab('original');
  const { editorKey } = await import('../web/editor.mjs');
  const context = { instanceId: 'i1', actor: 'person', topicId: 'original', kind: 'reply', sourceRef: { kind: 'message', id: 'source' } };
  const key = editorKey(context), metadata = { name: 'image.png', type: 'image/png', size: 3, last_modified: 0 };
  const selection = { selection_id: 'photo', file: metadata, bytes_state: 'capturing' };
  const bytes = { id: JSON.stringify([key, 'upload-bytes', 'photo']), kind: 'upload-bytes-v1', scope: JSON.stringify(['i1', 'person']),
    editorKey: key, selection_id: 'photo', created_by_writer: a.writerId, metadata, blob: new Blob(['abc'], { type: metadata.type }) };
  await a.capture(key, () => ({ format: 2, key, context, draft: { body: 'Keep these words', attachments: [{ id: 'photo' }] },
    uploadState: { entries: [selection] } }), bytes, selection, () => true);
  a.keepForTopicSwitch();
  assert.ok([...hints.values()].every(value => value === a.writerId), 'session storage contains only the writer ID');
  const writer = a.writerId;
  const clone = await tab('original');
  assert.notEqual(clone.writerId, writer, 'an active tab keeps its lock');
  clone.close();
  a.close();
  await new Promise(resolve => setImmediate(resolve));
  for (const args of [['other'], ['original', 'peer'], ['original', 'person', 'i2']]) {
    const other = await tab(...args);
    assert.notEqual(other.writerId, writer);
    other.close();
  }
  // A brief visit never mounts the reply, so there is no new handoff on departure.
  const brief = await tab('original');
  assert.equal(brief.writerId, writer);
  brief.close();
  await new Promise(resolve => setImmediate(resolve));
  const next = await tab('other');
  next.close();
  await new Promise(resolve => setImmediate(resolve));
  const back = await tab('original');
  assert.equal(back.writerId, writer, 'a later visit can still open the untouched reply');
  const copy = (await back.own(key)).snapshot;
  assert.deepEqual(copy.context, context);
  assert.deepEqual(copy.draft, { body: 'Keep these words', attachments: [{ id: 'photo' }] });
  assert.equal(await (await back.readBytes(key, copy.uploadState.entries[0].bytes_ref)).blob.text(), 'abc');
  back.close();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal((await tab('original')).writerId, writer, 'the same tab can return again');
});
