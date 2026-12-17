import test from 'node:test';
import assert from 'node:assert/strict';
import { Editor, noWriting } from '../web/editor.mjs';
import { InlineComposer } from '../web/inline-composer.mjs';

const target = { kind: 'topic', topicId: 'station', workspaceId: 'field', outcome: 'Field', topic: 'Readings' };
function transfer() {
  const context = { instanceId: 'instance', actor: 'reader', topicId: 'source', kind: 'reply' };
  const from = new Editor({ ...context, sourceRef: { kind: 'message', id: 'root' } }, noWriting());
  const to = new Editor({ ...context, sourceRef: { kind: 'topic', id: 'source' } }, noWriting());
  from.edit({ body: 'Daily #r log' });
  const saves = [], notices = [];
  const registry = {
    ownsInlineDraft: () => true,
    edited: async editor => saves.push([editor === to ? 'Dossier' : 'Reply', editor.draft.body]),
    flush: async editor => { editor.ackVersion = editor.localVersion; },
  };
  const ui = { admits: () => true, drawEditor() {}, paintRecipients() {}, paintStatus() {}, paintChoice() {},
    notice: text => { if (text) notices.push(text); } };
  const pencil = { ...ui, editor: to, presentation: {}, callbacks: { conversation: { replyRegistry: () => registry } },
    conversation: {}, field: { focus() {}, setSelectionRange() {} },
    mode: 'dossier-reply', chooseKind(kind) { this.mode = kind; return true; } };
  const reply = { ...ui, editor: from, presentation: { source: {} } };
  const pick = () => InlineComposer.prototype.moveReplyToDossier.call(pencil, reply, target, { start: 6, end: 8 });
  return { from, to, pick, pencil, reply, registry, saves, notices };
}

test('A Reply pick keeps chosen recipients and declines unrelated names offered to Dossier', async () => {
  for (const intent of ['ask', 'tell']) {
    const f = transfer();
    f.to.offerAddressing(['other'], 'ask');
    f.from.offerAddressees(['writer']);
    f.from.edit({ addressees: ['writer'], intent, whisper: false, mention_exclusions: ['other'] });
    await f.pick();
    assert.equal(f.pencil.mode, 'message');
    assert.deepEqual(f.to.draft.addressees, ['writer']);
    assert.equal(f.to.draft.intent, intent);
    assert.deepEqual(f.to.draft.mention_exclusions, ['other']);
    assert.deepEqual(f.to.draft.pencil_destination, target);
    assert.equal(f.to.draft.caret.start, 6);
    assert.deepEqual(f.saves, [['Dossier', 'Daily  log'], ['Reply', '']]);
    assert.deepEqual(f.notices, []);
  }
});

test('A destination cannot overwrite occupied, private, quoted, attached or conflicted writing', async () => {
  for (const change of [
    f => f.to.edit({ body: 'My draft' }), f => f.to.edit({ pencil_destination: target }),
    f => f.to.edit({ intent: 'tell' }), f => f.from.edit({ whisper: true }),
    f => { f.reply.presentation.source.whisper = true; }, f => f.from.edit({ quotes: [{}] }),
    f => f.from.edit({ attachments: [{}] }), f => { f.from.imageReservation = {}; },
    f => { f.from.conflict = {}; }, f => { f.to.authorityRecovery = {}; },
  ]) {
    const f = transfer();
    change(f);
    const before = structuredClone([f.from.draft, f.to.draft]);
    await f.pick();
    assert.equal(f.pencil.mode, 'dossier-reply');
    assert.deepEqual([f.from.draft, f.to.draft], before);
    assert.deepEqual(f.saves, []);
    assert.equal(f.notices.length, 1);
  }
});

test('An interrupted copy or a later edit cannot clear the original or newer Reply', async () => {
  for (const interrupt of [
    f => f.from.edit({ body: 'More recent reply' }), f => { f.to.conflict = {}; },
    f => { f.registry.ownsInlineDraft = () => false; }, f => { f.from.clientCycleId = 'next'; },
    () => { throw Error('Storage unavailable'); },
  ]) {
    const f = transfer();
    f.registry.edited = async () => interrupt(f);
    const copy = f.pick();
    const writing = f.from.draft.body;
    await copy;
    assert.ok(writing);
    assert.equal(f.from.draft.body, writing);
  }
});

test('If a clear is refused, show that Reply still needs attention', async () => {
  const f = transfer();
  f.registry.flush = async () => ({ status: 'refused' });
  await f.pick();
  assert.equal(f.to.draft.body, 'Daily  log');
  assert.match(f.notices[0], /Check Reply/);
});

test('The author offered automatically to a Reply does not follow it into a new dossier', async () => {
  const f = transfer();
  f.from.edit(noWriting());
  f.from.offerAddressees(['author']);
  f.from.edit({ body: 'Daily #r log' });
  assert.deepEqual(f.from.draft.addressees, ['author']);
  f.from.edit({ addressees: ['author', 'chosen'] });
  await f.pick();
  assert.deepEqual(f.to.draft.addressees, ['chosen']);
  assert.deepEqual(f.from.offeredAddressees, ['author']);
});
