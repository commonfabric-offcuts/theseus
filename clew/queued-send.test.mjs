import test from 'node:test';
import assert from 'node:assert/strict';
import { Editor } from '../web/editor.mjs';
import { Uploads } from '../web/uploads.mjs';
import { insertAttachment } from '../web/upload-state.mjs';
import { pictureWork, queuedSend, recoverPicture, stopped } from './src/queued-send.mjs';

// Use the actual selection, addressing, edit history and publication barriers.
// Only the transport completions and the visible writer are controlled here.
function setup(count = 1, roster) {
  const editor = new Editor({ instanceId: 'test', actor: 'author', kind: 'reply', topicId: 'thread',
    sourceRef: { kind: 'message', id: 'ask' } });
  editor.offerAddressing(['friend'], 'tell');
  const session = { editor }, uploads = new Uploads(session, { sessions: new Map([[editor.key, session]]) });
  const gates = Array.from({ length: count }, () => Promise.withResolvers());
  const { entries } = uploads.initialize();
  for (const [i, gate] of gates.entries()) {
    const id = String(i);
    entries.push({ selection_id: id, binding: {}, origin: 'file', file: { type: 'image/png' }, selected: true,
      owner: { kind: 'cycle', id: editor.clientCycleId }, bytes_state: 'durable', attempts: [], version: 1 });
    uploads.adding.set(id, gate.promise);
  }
  const view = new AbortController(), sent = [];
  const queue = queuedSend({ editor, uploads, signal: view.signal, view: () => !view.signal.aborted && view,
    changed() { queue.observe(); }, mentions: roster && {
      async whenChecked(send, version) {
        const before = version();
        if (await roster.promise && version() === before) return send();
      },
      cancelSubmit() {},
    } });
  function finish(index = 0, failed = false) {
    const e = entries[index], id = e.selection_id;
    if (!failed) {
      e.association = { cycle_id: editor.clientCycleId, media_id: id };
      e.ready_descriptor = { media_id: id, state: 'ready', media_revision: 2 };
      editor.edit({ attachments: insertAttachment(editor.draft.attachments, id, entries.map(e => e.association?.media_id)) });
    }
    uploads.adding.delete(id);
    queue.observe();
    gates[index].resolve();
  }
  const press = () => queue.submit(() => sent.push(structuredClone(editor.draft)));
  return { editor, uploads, view, sent, queue, finish, press };
}

test('picture-only Send is accepted immediately and a repeat does not publish twice', async () => {
  const { queue, finish, press, sent } = setup();
  const complete = press();
  assert(queue.waiting);
  await press();
  assert.deepEqual(sent, []);
  finish();
  await complete;
  assert.equal(queue.waiting, false);
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0].addressees, ['friend']);
  assert.deepEqual(sent[0].attachments, [{ id: '0' }]);
});

for (const first of ['roster', 'images']) test(first + ' first still sends one addressed draft in selection order', async () => {
  const roster = Promise.withResolvers();
  const { press, sent, queue, finish, editor } = setup(2, roster);
  editor.edit({ body: 'Check this.' });
  const complete = press();
  if (first === 'roster') roster.resolve(true);
  finish(1);
  assert.equal(sent.length, 0);
  finish(0);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(sent.length, first === 'roster' ? 1 : 0);
  if (first === 'images') {
    assert(queue.waiting);
    await press();
    roster.resolve(true);
  }
  await complete;
  assert.equal(sent.length, 1);
  assert.equal(sent[0].body, 'Check this.');
  assert.deepEqual(sent[0].addressees, ['friend']);
  assert.deepEqual(sent[0].attachments, [{ id: '0' }, { id: '1' }]);
});

for (const action of ['undo', 'recipients', 'file', 'close', 'abort']) test(action + ' stops the queued Send', async () => {
  const { editor, uploads, press, sent, finish, queue, view } = setup();
  editor.edit({ body: 'Original' });
  const complete = press();
  if (action === 'undo') { editor.edit({ body: 'Other' }); editor.edit({ body: 'Original' }); }
  if (action === 'recipients') { editor.edit({ addressees: ['guest'] }); editor.edit({ addressees: ['friend'] }); }
  if (action === 'file') uploads.lastAddition = Symbol();
  if (action === 'close') queue.cancel();
  if (action === 'abort') view.abort();
  queue.observe();
  assert.equal(queue.message, stopped);
  assert(!queue.waiting);
  finish();
  await complete;
  assert.equal(sent.length, 0);
});

test('a replacement request owns the wait even when it shares the original transfer', async () => {
  const { press, sent, queue, finish, editor } = setup();
  const first = press();
  editor.edit({ body: 'New words' });
  queue.observe();
  const second = press();
  finish();
  await Promise.all([first, second]);
  assert.deepEqual(sent.map(s => s.body), ['New words']);
});

test('a resolved transfer with no association stops immediately even while a second upload is held', async () => {
  const { press, sent, queue, finish, uploads } = setup(2);
  const complete = press();
  finish(0, true);
  assert(!queue.waiting);
  assert.equal(pictureWork(uploads), null);
  finish(1);
  await complete;
  assert.equal(sent.length, 0);
});

test('a refused recipient or an edit after image completion cannot send', async () => {
  for (const edit of [false, true]) {
    const roster = Promise.withResolvers();
    const { press, sent, queue, finish, editor } = setup(1, roster);
    const complete = press();
    finish();
    await new Promise(resolve => setImmediate(resolve));
    if (edit) { editor.edit({ body: 'Updated' }); queue.observe(); }
    roster.resolve(edit);
    await complete;
    assert(!queue.waiting);
    assert.equal(sent.length, 0);
  }
});

test('an unknown confirmation is checked once on reload, only an explicit retry can resume', async () => {
  for (const committed of [true, false]) {
    const attempt = { phase: 'publish-unknown' };
    const entry = { selection_id: 'a', attempts: [attempt], choice: 0 };
    const calls = [];
    const uploads = { selected: () => true,
      async check(id) {
        calls.push('check ' + id);
        if (committed) entry.ready_descriptor = { state: 'ready' };
        else attempt.retry_allowed = true;
      },
      async retry(id) { calls.push('retry ' + id); } };
    await recoverPicture(uploads, entry, false);
    assert.deepEqual(calls, ['check a']);
    if (!committed) {
      await recoverPicture(uploads, entry, true);
      assert.deepEqual(calls, ['check a', 'retry a']);
    }
  }
});

test('a recorded begin refusal wins over the retry flag from an operation lookup', async () => {
  const attempt = { phase: 'begin-unknown' };
  const entry = { selection_id: 'picture', attempts: [attempt], choice: 0 };
  await recoverPicture({
    selected: () => true,
    async check() {
      attempt.phase = 'refused';
      attempt.retry_allowed = true;
      attempt.begin_response = { recorded: true, status: 'rejected' };
    },
    retry() { assert.fail('replayed a recorded refusal'); },
  }, entry, true);
});

test('removing the picture while checking prevents both association and retry', async () => {
  const { editor, uploads } = setup();
  const [entry] = uploads.current(), gate = Promise.withResolvers(), begun = Promise.withResolvers();
  entry.choice = 0;
  const attempt = { role: 'image', phase: 'publish-unknown', publish_operation_id: 'op', media_id: 'media',
    content_type: entry.file.type };
  entry.attempts.push(attempt);
  uploads.adding.clear();
  uploads.registry.cancelSave = uploads.registry.schedule = uploads.registry.changed = () => {};
  uploads.journal = { transition: async (_, snapshot, mutate) => mutate() };
  uploads.api = { view: () => { begun.resolve(); return gate.promise; } };
  uploads.retry = () => assert.fail('retried a removed picture');
  const recovery = recoverPicture(uploads, entry, true);
  await begun.promise;
  await uploads.remove(entry.selection_id);
  const result = { instance_id: 'test', state: 'ready', inline: true, media_revision: 2, media_id: 'media',
    content_type: entry.file.type };
  gate.resolve({ instance_id: 'test', operation_id: 'op', kind: 'media.publish', recorded: true, status: 'committed', result });
  await recovery;
  assert.equal(entry.ready_descriptor.media_id, 'media');
  assert.deepEqual(uploads.current(), []);
  assert.deepEqual(editor.draft.attachments, []);
});

test('the quiet line appears only during a long transfer and disappears for the roster wait', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const count of [1, 2]) {
    const roster = Promise.withResolvers();
    const { queue, press, finish } = setup(count, roster);
    const complete = press();
    t.mock.timers.tick(999);
    assert.equal(queue.message, '');
    t.mock.timers.tick(1);
    assert.equal(queue.message, count === 1 ? 'Sends when your picture is ready' : 'Sends when your pictures are ready');
    for (let i = 0; i < count; i++) finish(i);
    await new Promise(resolve => setImmediate(resolve));
    assert(queue.waiting);
    assert.equal(queue.message, '');
    roster.resolve(true);
    await complete;
  }
});
