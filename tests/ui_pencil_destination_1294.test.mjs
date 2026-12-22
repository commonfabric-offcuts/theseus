import test from 'node:test';
import assert from 'node:assert/strict';
import { miniDocument } from './fixtures/mini_dom.mjs';
import { replyBody } from '../web/draft-move.mjs';
import { Editor, noWriting } from '../web/editor.mjs';
import { InlineComposer } from '../web/inline-composer.mjs';

const target = { kind: 'topic', topicId: 'station', workspaceId: 'field', outcome: 'Field', topic: 'Readings' };

test('1579 the Pencil chip exposes the full current destination on hover and keeps its clear action', () => {
  const doc = miniDocument();
  const $ = doc.byId;
  const chip = $('post-destination');
  chip.firstElementChild = doc.createElement('span');
  const composer = { $, root: $('composer'), conversation: {}, destinationMode: () => false, waitingImageSend: () => false };
  const paint = selected => InlineComposer.prototype.paintConversation.call(composer, false, selected);
  for (const topic of ['Readings', 'West station measurements and weekly weather observations']) {
    paint({ ...target, topic });
    assert.equal(chip.getAttribute('title'), 'Field › ' + topic);
    assert.equal(chip.firstElementChild.textContent, 'New dossier in Field › ' + topic);
    assert.equal(chip.getAttribute('aria-label'), 'Clear destination Field › ' + topic);
  }
  paint(null);
  assert.equal(chip.hidden, true);
  assert.equal(chip.getAttribute('title'), null);
});

function transfer() {
  const context = { instanceId: 'instance', actor: 'reader', topicId: 'source', kind: 'reply' };
  const from = new Editor({ ...context, sourceRef: { kind: 'message', id: 'root' } }, noWriting());
  const to = new Editor({ ...context, sourceRef: { kind: 'topic', id: 'source' } }, noWriting());
  from.edit({ body: 'Daily #r log' });
  const saves = [], notices = [];
  const registry = {
    ownsInlineDraft: () => true,
    persistLocal: async editor => { editor.journalError = null; },
    edited: async editor => saves.push([editor === to ? 'Dossier' : 'Reply', editor.draft.body]),
    flush: async editor => { editor.ackVersion = editor.localVersion; },
  };
  const api = { view: async name => name === 'topic' ?
    { instance_id: 'site', topic: { id: 'station', workspace_id: 'field' }, participants: [{ actor_id: 'writer' }] } :
    { instance_id: 'site', items: [{ actor_id: 'chosen' }], next_cursor: null } };
  const ui = { admits: () => true, members: () => [], callbacks: {}, drawEditor() {}, paintRecipients() {}, paintStatus() {}, paintChoice() {},
    notice: text => { if (text) notices.push(text); } };
  const pencil = { ...ui, editor: to, presentation: {}, callbacks: { conversation: { api, bootstrap: { instance_id: 'site' }, replyRegistry: () => registry } },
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
    f => f.to.edit({ intent: 'tell' }), f => f.to.edit({ whisper: true }),
    f => f.to.edit({ quotes: [{ excerpt: 'Keep this quote' }] }), f => f.to.edit({ attachments: [{ id: 'held' }] }),
    // A private or quoted Reply can move into a blank Dossier only.
    f => { f.from.edit({ whisper: true }); f.to.edit({ body: 'My draft' }); },
    f => { f.reply.presentation.source.whisper = true; f.to.edit({ body: 'My draft' }); },
    f => { f.from.edit({ quotes: [{}] }); f.to.edit({ body: 'My draft' }); },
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

test('1404 a quoted private Reply sheds the old anchor, Whisper and absent name on its way to Dossier', async () => {
  const f = transfer();
  f.from.edit({ body: 'Daily #r log\n\n> First\n> Second\n\nmy note', quotes: [{ excerpt: 'First\nSecond' }],
    addressees: ['gone'], whisper: true });
  await f.pick();
  assert.equal(f.to.draft.body, 'Daily  log\n\nmy note');
  assert.equal(f.to.draft.whisper, false);
  assert.deepEqual(f.to.draft.quotes, []);
  assert.deepEqual(f.to.draft.addressees, []);
  assert.equal(f.from.draft.body, '');
});

test('1404 Undo puts anchored excerpts back without restoring the picker or erasing later typing', () => {
  const draft = { body: '> A\n\none\n\n> B\n\ntwo #r', quotes: [{ excerpt: 'A' }, { excerpt: 'B' }] };
  const result = replyBody(draft, { start: draft.body.length - 2, end: draft.body.length });
  assert.equal(result.body, 'one\n\ntwo ');
  assert.equal(result.caret.start, result.body.length);
  assert.equal(result.restore(result.body + 'three'), draft.body.slice(0, -2) + 'three');
});

test('1404 chart times leave with the quote, and edits before the quote do not split a word on Undo', () => {
  const draft = { body: 'one\n\n> Release · Live 6:00 PM Wed PST\n\ntwo #r', quotes: [{ excerpt: 'Release', source: { kind: 'cover' } }] };
  const moved = replyBody(draft, { start: draft.body.length - 2, end: draft.body.length });
  assert.equal(moved.body, 'one\n\ntwo ');
  assert.equal(moved.restore('Earlier ' + moved.body), 'Earlier ' + draft.body.slice(0, -2));
  const edited = replyBody({ body: '> Release changes\n\n#r', quotes: draft.quotes }, { start: 19, end: 21 });
  assert.equal(edited.body, '> Release changes\n\n');
});

test('1404 a deliberate public Ask survives a private source, and Send waits for the Reply clear', async () => {
  const f = transfer();
  f.reply.presentation.source.whisper = true;
  f.from.edit({ addressees: ['writer'], intent: 'ask', whisper: false });
  let finish, started;
  const waiting = new Promise(resolve => { started = resolve; });
  f.registry.flush = async editor => {
    started();
    await new Promise(resolve => { finish = resolve; });
    editor.ackVersion = editor.localVersion;
  };
  const moved = f.pick();
  await waiting;
  assert.equal(f.pencil.destinationClearing, f.to);
  assert.equal(f.to.draft.intent, 'ask');
  assert.equal(f.to.draft.whisper, false);
  finish();
  await moved;
  assert.equal(f.pencil.destinationClearing, null);
});

test('1404 a failed Reply clear restores the private draft for review and removes its public copy', async () => {
  const f = transfer();
  f.from.edit({ whisper: true, addressees: ['writer'], body: 'Daily #r log\n\n> First\n\nmy note',
    quotes: [{ excerpt: 'First' }] });
  f.registry.flush = async editor => {
    if (editor === f.from) editor.conflict = { revision: 2 };
    else editor.ackVersion = editor.localVersion;
  };
  await f.pick();
  assert.equal(f.pencil.mode, 'dossier-reply');
  assert.equal(f.from.draft.body, 'Daily  log\n\n> First\n\nmy note');
  assert.equal(f.from.draft.whisper, true);
  assert.deepEqual(f.from.draft.quotes, [{ excerpt: 'First' }]);
  assert.deepEqual(f.from.conflict, { revision: 2 });
  assert.equal(f.to.draft.body, '');
  assert.ok(!f.to.draft.pencil_destination);
  assert.match(f.notices.at(-1), /Review/);
});

test('1404 a topic participant can move a draft without access to the team list', async () => {
  const f = transfer();
  const api = f.pencil.callbacks.conversation.api;
  const view = api.view;
  api.view = async name => { assert.equal(name, 'topic'); return view(name); };
  f.from.edit({ addressees: ['writer'], intent: 'tell' });
  await f.pick();
  assert.equal(f.pencil.mode, 'message');
  assert.deepEqual(f.to.draft.addressees, ['writer']);
});

test('1404 edited excerpts stay in the draft even before an intact copy or after a chart label', () => {
  const edited = '> Release · About tomorrow’s meeting\n\n> Release notes\n\n';
  const body = edited + '> Release\n\n#r';
  const quotes = [{ excerpt: 'Release', source: { kind: 'cover' } }];
  const result = replyBody({ body, quotes }, { start: body.length - 2, end: body.length });
  assert.equal(result.body, edited);
  assert.equal(result.restore(edited), body.slice(0, -2));
});

test('1404 an autosave conflict before clearing Reply leaves only the original private draft', async () => {
  const f = transfer();
  f.from.edit({ whisper: true, addressees: ['writer'] });
  const before = structuredClone(f.from.draft);
  f.registry.edited = async editor => { if (editor === f.to) f.from.conflict = { revision: 2 }; };
  await f.pick();
  assert.equal(f.pencil.mode, 'dossier-reply');
  assert.deepEqual(f.from.draft, before);
  assert.deepEqual(f.from.conflict, { revision: 2 });
  assert.equal(f.to.draft.body, '');
  assert.ok(!f.to.draft.pencil_destination);
  assert.match(f.notices.at(-1), /Review/);
});

test('1404 a final quote keeps its ending on immediate Undo and stays separate from later writing', () => {
  for (const ending of ['', '\n', '\n\n']) {
    const draft = { body: 'Daily #r log\n\n> First' + ending, quotes: [{ excerpt: 'First' }] };
    const moved = replyBody(draft, { start: 6, end: 8 });
    assert.equal(moved.restore(moved.body), 'Daily  log\n\n> First' + ending);
    assert.equal(moved.restore(moved.body + 'new words'), 'Daily  log\n\n> First\n\nnew words');
  }
});

test('1404 Undo keeps the private Reply available for retry after an image storage error', async () => {
  const f = transfer();
  const doc = f.pencil.doc = miniDocument();
  doc.body = doc.byId('body');
  f.from.edit({ whisper: true, addressees: ['writer'] });
  await f.pick();
  const undo = () => doc.body.querySelector('.draft-move-notice')?.querySelector('button') ?? null;
  f.to.imageStorageError = 'disk full';
  await undo().onclick();
  assert.ok(undo());
  assert.match(f.notices.at(-1), /image/);
  assert.equal(f.to.draft.body, 'Daily  log');
  f.to.imageStorageError = null;
  f.to.edit({ body: 'Later words' });
  await Promise.all([undo().onclick(), undo().onclick()]);
  assert.equal(f.from.draft.body, 'Later words');
  assert.equal(f.from.draft.whisper, true);
  assert.equal(f.to.draft.body, '');
  assert.equal(f.pencil.mode, 'dossier-reply');
  assert.equal(undo(), null);
  assert.equal(f.saves.filter(([kind, text]) => kind === 'Reply' && text === 'Later words').length, 1);
});

test('1404 retry a failed Undo save without overwriting edits in either box', async () => {
  for (const edit of ['neither', 'Reply', 'Dossier']) {
    const f = transfer();
    const doc = f.pencil.doc = miniDocument();
    doc.body = doc.byId('body');
    f.from.edit({ whisper: true, addressees: ['writer'] });
    await f.pick();
    const undo = doc.body.querySelector('.draft-move-notice').querySelector('button');
    const save = f.registry.edited;
    f.registry.edited = async editor => {
      if (editor === f.from) { editor.journalError = 'Storage full'; throw Error(editor.journalError); }
      return save(editor);
    };
    await undo.onclick();
    assert.equal(f.from.draft.whisper, true);
    assert.ok(doc.body.querySelector('.draft-move-notice'));
    f.registry.edited = save;
    if (edit === 'Reply') f.from.edit({ body: 'Different reply' });
    if (edit === 'Dossier') f.to.edit({ body: 'Different dossier' });
    await undo.onclick();
    assert.equal(f.from.draft.body, edit === 'Reply' ? 'Different reply' : 'Daily  log');
    assert.equal(f.to.draft.body, edit === 'Dossier' ? 'Different dossier' : edit === 'Reply' ? 'Daily  log' : '');
    if (edit === 'neither') {
      assert.equal(f.pencil.mode, 'dossier-reply');
      assert.equal(doc.body.querySelector('.draft-move-notice'), null);
      assert.equal(f.from.journalError, null);
      assert.deepEqual(f.saves.slice(-2), [['Reply', 'Daily  log'], ['Dossier', '']]);
    }
    f.pencil.dismissMove?.();
  }
});

test('1404 retry after the Dossier emptied but its save or flush failed', async () => {
  for (const method of ['edited', 'flush']) {
    const f = transfer();
    const doc = f.pencil.doc = miniDocument();
    doc.body = doc.byId('body');
    f.from.edit({ whisper: true, addressees: ['writer'] });
    await f.pick();
    const undo = doc.body.querySelector('.draft-move-notice').querySelector('button');
    const save = f.registry[method];
    f.registry[method] = async editor => {
      if (editor === f.to) { editor.journalError = 'Dossier not saved'; throw Error(editor.journalError); }
      return save(editor);
    };
    await undo.onclick();
    assert.equal(f.from.draft.whisper, true);
    assert.equal(f.to.draft.body, '');
    assert.ok(doc.body.querySelector('.draft-move-notice'));
    f.registry[method] = save;
    await undo.onclick();
    assert.equal(f.pencil.mode, 'dossier-reply');
    assert.equal(doc.body.querySelector('.draft-move-notice'), null);
    assert.equal(f.to.journalError, null);
    assert.equal(f.to.ackVersion, f.to.localVersion);
    assert.equal(f.from.draft.body, 'Daily  log');
  }
});

test('1402 a restored Reply can move to Dossier once its send is conclusively refused', async () => {
  const f = transfer();
  f.from.bindDraftIdentity({ id: 'draft', revision: 0, generation: 'first' });
  const send = f.from.beginPrepare({ submissionId: 'attempt', prepareOperationId: 'prepare', sendOperationId: 'send' });
  for (const status of ['preparing', 'prepared']) {
    send.status = status;
    await f.pick();
    assert.deepEqual(f.saves, []);
    assert.match(f.notices.pop(), /Review your drafts/);
  }
  f.from.bindDraftIdentity({ id: 'draft', revision: 1, generation: 'next' });
  send.status = 'refused';
  send.receipt = { error: { code: 'SEND_NOT_RECEIVED' } };
  send.waitingForBox = true;
  f.from.edit({ body: 'Newer #r writing' });
  await f.pick();
  assert.deepEqual(f.saves, []);
  assert.equal(f.from.draft.body, 'Newer #r writing');
  f.from.edit(noWriting());
  assert.ok(f.from.restoreRefused(send));
  assert.equal(f.from.retryNotice, true);
  await f.pick();
  assert.deepEqual(f.saves, [['Dossier', 'Daily  log'], ['Reply', '']]);
  assert.deepEqual(f.to.draft.pencil_destination, target);
  assert.equal(f.from.retryNotice, false);
  assert.equal(send.snapshot.body, 'Daily #r log');
});
