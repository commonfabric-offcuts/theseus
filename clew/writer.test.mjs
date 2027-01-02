import test from 'node:test';
import assert from 'node:assert/strict';
import { keepFollowing, settleFollowing } from './src/send-preview.mjs';
import { checkReply, flushReply, openWriter, pendingReply, recoverTopicReply, replyContext, restoreReply } from './src/writer.mjs';
import { RecoveryJournal } from '../web/journal.mjs';

const bootstrap = { instance_id: 'board', actor: 'reader', actor_kind: 'human',
  authority: { authority_id: 'one', authority_epoch: 'epoch', continuity: 'initial' } };
const target = { topic_id: 'trail', author_id: 'mate', id: 'm1' };
const context = replyContext(bootstrap, 'trail', target);
const state = { instance_id: 'board', source_ref: context.sourceRef, source_available: true,
  destination: { topic_id: 'trail' }, destination_available: true, draft: null,
  submissions: { instance_id: 'board', items: [], reply_through: 0 } };
const setup = () => {
  const store = new Map();
  const journal = new RecoveryJournal({ get: id => store.get(id), put: row => store.set(row.id, row) }, 'writer');
  journal.resumeUnsaved = async () => null;
  return { journal, store };
};

test('a linked public message and an empty topic address separate writing', () => {
  assert.deepEqual(context.sourceRef, { kind: 'message', id: 'm1' });
  assert.deepEqual(replyContext(bootstrap, 'trail').sourceRef, { kind: 'topic', id: 'trail' });
  for (const patch of [{ topic_id: 'away' }, { whisper: true }, { withheld: true }, { removal: {} }]) {
    assert.throws(() => replyContext(bootstrap, 'trail', { ...target, ...patch }));
  }
});

test('reject foreign or unavailable state and hidden draft choices without any local write', async () => {
  const { journal, store } = setup();
  const draft = { id: 'id', revision: 1, generation: 'generation', source_ref: context.sourceRef };
  for (const patch of [{ instance_id: 'other' }, { source_ref: {} }, { source_available: false },
    { destination: { topic_id: 'other' } }, { destination_available: false }, { submissions: {} },
    { draft: { ...draft, source_ref: { kind: 'message', id: 'different' } } },
    { draft: { ...draft, whisper: true } }, { draft: { ...draft, intent: 'ask' } },
    { draft: { ...draft, quotes: [{}] } }, { draft: { ...draft, pencil_destination: {} } }]) {
    await assert.rejects(restoreReply(context, { ...state, ...patch }, journal));
  }
  assert.equal(store.size, 0);
});

test('Reader restores only complete quoted lines from the public reply target', async () => {
  const { journal } = setup();
  const quote = { source: { ...context.sourceRef, revision: 2 }, excerpt: 'One\n\nTwo' };
  const draft = { id: 'id', revision: 1, generation: 'generation', source_ref: context.sourceRef,
    body: 'Before\n\n> One\n> \n> Two\n\nAfter', quotes: [quote] };
  const open = patch => restoreReply(context, { ...state, draft: { ...draft, ...patch } }, journal);
  assert.deepEqual((await open({})).editor.draft.quotes, [quote]);
  for (const body of ['', 'Before > One\n> \n> Two', '> One\n> \n> Two more', '> One\n> Two']) {
    await assert.rejects(open({ body }));
  }
  for (const patch of [{ withheld: true }, { excerpt: '' }, { source: { ...quote.source, revision: 0 } },
    { source: { ...quote.source, kind: 'memory' } }, { source: { ...quote.source, id: 'another' } }]) {
    await assert.rejects(open({ quotes: [{ ...quote, ...patch }] }));
  }
});

test('the journal restores an immediate switch including the caret, and cannot cross an actor', async () => {
  const { journal, store } = setup();
  const { editor } = await restoreReply(context, state, journal);
  editor.edit({ body: 'saved here', caret: { start: 2, end: 7 } });
  await journal.save(editor.snapshot());
  const restored = await restoreReply(context, state, journal);
  assert.deepEqual(restored.editor.draft, editor.draft);
  const row = store.get(journal.id(editor.key));
  row.snapshot.context.actor = 'other';
  await assert.rejects(restoreReply(context, state, journal), /another reply/);
});

test('a temporary writer cannot resume unrelated text or a send while the thread is still locked', async () => {
  const { journal, store } = setup();
  journal.heldWriter = 'previous-writer';
  journal.own = journal.resumeUnsaved = journal.resumeInterruptedSend = journal.current =
    () => assert.fail('temporary writer must not take a draft');
  for (const id of ['m1', 'sibling']) {
    const next = replyContext(bootstrap, 'trail', { ...target, id });
    const draft = { id: 'id', revision: 1, generation: 'g', source_ref: next.sourceRef, body: 'Saved ' + id };
    const result = await restoreReply(next, { ...state, source_ref: next.sourceRef, draft }, journal);
    assert.equal(result.editor.draft.body, draft.body);
    assert.equal(result.snapshot, undefined);
  }
  assert.equal(store.size, 0);
});

test('an upgrade adopts only this editor from the previous topic writer while the page owns it', async () => {
  const { journal } = setup();
  const { editor } = await restoreReply(context, state, journal);
  const key = editor.key, owner = new AbortController(), previous = 'previous';
  const id = JSON.stringify([key, previous]);
  const row = { id, editorKey: key, writerId: previous, availability: 'available' };
  const recover = () => recoverTopicReply(journal, key, owner.signal);
  assert.equal(await recover(), undefined);
  journal.previousTopicWriter = previous;
  let result, guard;
  journal.current = async (requested, ids) => {
    assert.equal(requested, key);
    assert.deepEqual(ids, [id]);
    return [result];
  };
  journal.adopt = async (requested, candidate, check) => {
    assert.equal(requested, key);
    assert.equal(candidate, row);
    guard = check;
    return row;
  };
  for (const patch of [{ id: 'redirected' }, { writerId: 'other' }, { editorKey: 'different' }]) {
    result = { ...row, ...patch };
    assert.equal(await recover(), undefined);
  }
  result = { ...row, availability: 'open-in-another-tab' };
  await assert.rejects(recover(), /Close the other copy/);
  assert.equal(guard, undefined);
  result = row;
  assert.equal(await recover(), row);
  assert.equal(guard(), true);
  owner.abort();
  assert.equal(guard(), false);
  assert.equal(await recover(), undefined);
});

test('an upgrade keeps existing writing ahead of the old topic hint', async () => {
  const { journal } = setup();
  const { editor } = await restoreReply(context, state, journal);
  editor.edit({ body: 'already here' });
  await journal.save(editor.snapshot());
  journal.previousTopicWriter = 'previous';
  journal.current = () => assert.fail('must not consult an older copy');
  assert.equal((await restoreReply(context, state, journal)).editor.draft.body, 'already here');
});

for (const bundled of [false, true]) test(
  'an interrupted public send checks its original operation without resending via ' +
  (bundled ? 'the opening' : 'a separate read'), async () => {
  const { journal } = setup();
  let lost, commands = [], mismatched = true, reads = 0;
  const api = {
    async view(name, args) {
      if (name === 'editor_state') {
        reads++;
        assert.deepEqual(args.source_ref, context.sourceRef);
        return state;
      }
      assert.equal(name, 'operation');
      assert.equal(args.operation_id, lost.operation_id);
      if (mismatched) return { ...lost, operation_id: 'unrelated' };
      return lost;
    },
    async command(envelope) {
      const { instance_id, kind, operation_id, args } = envelope;
      commands.push(kind);
      const receipt = { instance_id, operation_id, kind, status: 'committed', recorded: true };
      if (kind === 'submission.prepare') {
        assert.equal(args.visible_reply.body, 'Hello there');
        assert.deepEqual(args.visible_reply.addressees, ['mate']);
        return { ...receipt, result: { seq: 2, submission_id: args.submission_id,
          send_operation_id: args.send_operation_id, next_draft: { id: 'next', generation: 'g', revision: 1, reply_through: 2 } } };
      }
      assert.equal(kind, 'message.send');
      lost = { ...receipt, result: { submission_id: args.submission_id } };
      throw Error('Dropped answer');
    },
  };
  const open = editor => openWriter({ bootstrap, journal, target, api, editor, topicId: 'trail',
    signal: new AbortController().signal, commit: 1 });
  const first = await open();
  first.editor.edit({ body: 'Hello there' });
  await first.send();
  assert.equal(pendingReply(first.editor)?.status, 'prepared');
  const second = await open(bundled ? state : undefined);
  assert.equal(reads, bundled ? 1 : 2);
  const item = pendingReply(second.editor);
  assert.equal(item.snapshot.body, 'Hello there');
  await checkReply(second, item);
  assert.equal(item.status, 'prepared');
  assert.deepEqual(commands, ['submission.prepare', 'message.send']);
  mismatched = false;
  await checkReply(second, item);
  assert.equal(item.status, 'confirmed');
  assert.equal(pendingReply(second.editor), undefined);
  assert.deepEqual(commands, ['submission.prepare', 'message.send']);
});

test('New thread uses its scoped opening and newer saved writing, with an authoritative Retry', async () => {
  const { journal } = setup();
  const source = replyContext(bootstrap, 'trail').sourceRef;
  const draft = { id: 'slot', revision: 1, generation: 'g', source_ref: source, body: 'before' };
  const opening = { ...state, source_ref: source, draft };
  const reads = [];
  const api = { async view(name, args) { reads.push([name, args.source_ref]); return opening; } };
  const open = patch => openWriter({ bootstrap, journal, api, topicId: 'trail', newThread: {},
    signal: new AbortController().signal, editor: opening, ...patch });
  const first = await open();
  assert.equal(first.editor.draft.body, 'before');
  const latest = first.editor.snapshot();
  latest.draft.body = 'after';
  latest.draft.revision++;
  await journal.save(latest);
  const again = await open();
  assert.equal(again.editor.draft.body, 'after');
  assert.equal(again.editor.draft.revision, 2);
  await assert.rejects(open({ editor: { ...opening, source_available: false } }), /destination/);
  await assert.rejects(restoreReply(context, null, journal, undefined, true), /destination/);
  assert.deepEqual(reads, []);
  // An unrelated opening must be replaced by a scoped read, just like Retry.
  const wrong = { ...opening, source_ref: context.sourceRef, draft: null };
  await open({ editor: wrong });
  assert.deepEqual(reads, [['editor_state', source]]);
  await open({ retrying: true });
  assert.deepEqual(reads, [['editor_state', source], ['editor_state', source]]);
  await assert.rejects(open({ editor: wrong, api: { async view() { return wrong; } } }), /destination/);
});

test('later typing stays separate from the original and only enters its own blank successor', async () => {
  const later = { body: 'next thought', caret: { start: 2, end: 5 } };
  for (const outcome of ['confirmed', 'refused', 'unrelated', 'detached', 'occupied', 'reload']) {
    const { journal } = setup();
    const { editor } = await restoreReply(context, state, journal);
    editor.edit({ body: 'first thought' });
    const version = editor.localVersion;
    keepFollowing(editor, later);
    assert.equal(editor.localVersion, version);
    assert.equal(editor.draft.body, 'first thought');
    const item = editor.beginPrepare({ prepareOperationId: 'prep', sendOperationId: 'send', submissionId: 'submission' });
    keepFollowing(editor, later, item);
    assert.equal(item.snapshot.body, 'first thought');
    assert.equal(editor.draft.body, '');
    if (outcome === 'reload') {
      await journal.save(editor.snapshot());
      const reopened = (await restoreReply(context, state, journal)).editor;
      assert.equal(pendingReply(reopened).sendOperationId, 'send');
      assert.equal(pendingReply(reopened).snapshot.body, 'first thought');
      assert.deepEqual(reopened.journalExtras.clewCopies, [later.body]);
      continue;
    }
    item.status = outcome === 'refused' ? 'refused' : 'confirmed';
    if (outcome === 'detached') item.detached = true;
    if (outcome === 'occupied') editor.edit({ body: 'another draft' });
    settleFollowing(editor, outcome === 'unrelated' ? { ...item, id: 'other' } : item);
    assert.equal(editor.journalExtras.clewFollowing, undefined);
    if (outcome === 'confirmed') {
      assert.equal(editor.draft.body, later.body);
      assert.deepEqual(editor.draft.caret, later.caret);
    } else {
      assert.deepEqual(editor.journalExtras.clewCopies, [later.body]);
      assert.equal(editor.draft.body, outcome === 'occupied' ? 'another draft' : '');
    }
  }
});

test('closing after a failed preflight keeps later typing behind a slow local write', async () => {
  const { journal } = setup(), owner = new AbortController(), blocked = Promise.withResolvers();
  const session = await openWriter({ bootstrap, journal, target, api: {}, topicId: 'trail',
    signal: owner.signal, editor: { ...state, draft: { id: 'one', generation: 'g', revision: 1,
      source_ref: context.sourceRef, body: 'Saved text' } } });
  const { editor } = session;
  const prior = journal.enqueue(editor.key, () => blocked.promise);
  keepFollowing(editor, { body: 'Later writing' });
  const typing = session.persist(undefined, true);
  settleFollowing(editor);
  const copying = session.persist(undefined, true);
  assert(!editor.dirty && !pendingReply(editor) && !editor.journalExtras.clewFollowing);
  const leaving = flushReply(session, owner.signal, copying).then(() => owner.abort());
  await new Promise(resolve => setImmediate(resolve));
  assert(!owner.signal.aborted);
  blocked.resolve();
  await Promise.all([prior, typing, copying, leaving]);
  const row = await journal.own(editor.key);
  assert.equal(row.snapshot.draft.body, 'Saved text');
  assert.deepEqual(row.snapshot.clewCopies, ['Later writing']);
});
