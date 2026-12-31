import test from 'node:test';
import assert from 'node:assert/strict';
import { checkReply, openWriter, pendingReply, replyContext, restoreReply } from './src/writer.mjs';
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

test('an interrupted public send checks its original operation and never issues a second send', async () => {
  const { journal } = setup();
  let lost, commands = [], mismatched = true;
  const api = {
    async view(name, args) {
      if (name === 'editor_state') {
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
  const open = () => openWriter({ bootstrap, journal, target, api, topicId: 'trail',
    signal: new AbortController().signal, commit: 1 });
  const first = await open();
  first.editor.edit({ body: 'Hello there' });
  await first.send();
  assert.equal(pendingReply(first.editor)?.status, 'prepared');
  const second = await open();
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
