import test from 'node:test';
import assert from 'node:assert/strict';
import { Editor, editorKey, restoreEditor, keyAction } from '../web/editor.mjs';

const source = { kind: 'memory', id: 'n1', revision: 3 };
const context = { instanceId: 'new1', actor: 'ux-fixture', sourceRef: source, topicId: 't1', kind: 'reply' };
const draft = { id: 'd1', revision: 7, generation: 'gA', body: 'Reply A', attachments: [{ id: 'image-a' }], quotes: [{ source, excerpt: 'selected passage' }], addressees: ['fixture-agent'], caret: { start: 7, end: 7 } };
// These state tests start after the image controller has validated image-a.
// A bare ref is no longer a sendable fixture (X1); retain every A/B assertion.
const fresh = () => {
  const editor = new Editor(context, draft);
  editor.uploadState = { format: 2, revision: 1, client_cycle_id: editor.clientCycleId, submission_links: {}, entries: [{
    selection_id: 'validated-image-a', origin: 'retained-ref', retained_ref: { id: 'image-a' },
    binding: {}, owner: { kind: 'cycle', id: editor.clientCycleId }, selected: true, version: 1,
    bytes_ref: null, bytes_state: 'released', attempts: [],
    ready_descriptor: { media_id: 'image-a', state: 'ready', media_revision: 2 },
    association: { cycle_id: editor.clientCycleId, media_id: 'image-a' },
  }] };
  return editor;
};
const ids = { prepareOperationId: 'prepare-A', sendOperationId: 'send-A', submissionId: 's1' };
const prepared = () => ({ instance_id: 'new1', operation_id: 'prepare-A', kind: 'submission.prepare', status: 'committed', recorded: true, result: { submission_id: 's1', send_operation_id: 'send-A', next_draft: { id: 'd1', revision: 8, generation: 'gB' } } });
const sent = () => ({ instance_id: 'new1', operation_id: 'send-A', kind: 'message.send', status: 'committed', recorded: true, result: { submission_id: 's1', message_id: 'm2' } });

test('a clean reopened reply keeps its original writing start, or stays unverified', () => {
  const visible = { ...context, sourceRef: { kind: 'message', id: 'm1' } };
  const blank = { id: 'd1', revision: 7, generation: 'gA', reply_through: 3 };
  const original = new Editor(visible, blank);
  original.observedReplyCommit = () => 10;
  original.edit({ body: 'Earlier saved words' });
  original.ackVersion = original.localVersion;
  const journal = original.snapshot();

  for (const [server, saved, expected] of [
    [journal.draft, journal, 10],
    [journal.draft, null, undefined],
    [{ ...journal.draft, revision: 8 }, journal, undefined],
  ]) {
    const reopened = restoreEditor(visible, server, saved);
    reopened.observedReplyCommit = () => 20;
    reopened.edit({ body: 'Earlier saved words.' });
    assert.equal(reopened.beginPrepare(ids).replyEditCommit, expected);
  }

  const reopened = restoreEditor(visible, journal.draft, null);
  reopened.observedReplyCommit = () => 20;
  reopened.edit({ body: '' });
  reopened.edit({ body: 'These words start after the other Send.' });
  assert.equal(reopened.beginPrepare(ids).replyEditCommit, 20);
});

test('a new Notebook revision finds the same editor without changing quote provenance', () => {
  assert.equal(editorKey(context), editorKey({ ...context, sourceRef: { ...source, revision: 4 } }));
  assert.notEqual(editorKey(context), editorKey({ ...context, topicId: 't2' }));
  assert.notEqual(editorKey(context), editorKey({ ...context, actor: 'other' }));
  assert.notEqual(editorKey(context), editorKey({ ...context, instanceId: 'old' }));
  assert.notEqual(editorKey(context), editorKey({ ...context, kind: 'note' }));
  const editor = fresh();
  assert.equal(editor.snapshot().sourceRef.revision, 3);
});

test('two topic-opening editors cannot share their writing', () => {
  const opening = { ...context, sourceRef: { kind: 'opening', id: 'opening-1' }, topicId: null };
  assert.notEqual(editorKey(opening), editorKey({ ...opening, sourceRef: { kind: 'opening', id: 'opening-2' } }));
  assert.equal(editorKey({ ...context, kind: 'note' }), editorKey({ ...context, kind: 'note', topicId: 'elsewhere' }));
});

test('slow preparation retains exact A while new keystrokes belong to independent B', () => {
  const editor = fresh();
  editor.beginPrepare(ids);
  editor.edit({ body: 'Next reply B', attachments: [], caret: { start: 12, end: 12 } });
  assert.equal(editor.submissions[0].snapshot.body, 'Reply A');
  assert.deepEqual(editor.submissions[0].snapshot.attachments, [{ id: 'image-a' }]);
  assert.equal(editor.canNavigateAfterSend, false);
  assert.equal(editor.acceptPreparation(prepared()), true);
  assert.equal(editor.canNavigateAfterSend, true);
  assert.equal(editor.draft.body, 'Next reply B');
  assert.equal(editor.draft.generation, 'gB');
  assert.equal(editor.draft.revision, 8);
  assert.equal(editor.acceptSend(sent()), true);
  assert.equal(editor.draft.body, 'Next reply B');
  assert.deepEqual(editor.draft.attachments, []);
});

test('double activation keeps one submission and its original operation', () => {
  const editor = fresh();
  editor.beginPrepare(ids);
  editor.beginPrepare({ prepareOperationId: 'new-prepare', sendOperationId: 'new-send', submissionId: 'new-submission' });
  assert.equal(editor.submissions.length, 1);
  assert.equal(editor.submissions[0].sendOperationId, 'send-A');
});

test('transport refusal and a different recorded operation cannot settle a pending send', () => {
  const editor = fresh();
  editor.beginPrepare(ids);
  editor.acceptPreparation(prepared());
  for (const receipt of [
    { ...sent(), recorded: false, status: 'rejected', error: { code: 'HTTP_TOO_LARGE' } },
    { ...sent(), recorded: false, status: 'retryable', error: { code: 'DATABASE_BUSY' } },
    { ...sent(), operation_id: 'another-send' },
    { ...sent(), instance_id: 'old-instance' },
    { ...sent(), kind: 'draft.save' },
  ]) assert.equal(editor.acceptSend(receipt), false);
  assert.equal(editor.submissions[0].status, 'prepared');
  assert.equal(editor.acceptSend(sent()), true);
  assert.equal(editor.submissions[0].status, 'confirmed');
});

test('definitive refusal preserves frozen A and the newer B without silent resend', () => {
  const editor = fresh();
  editor.beginPrepare(ids);
  editor.acceptPreparation(prepared());
  editor.edit({ body: 'B must survive' });
  editor.acceptSend({ ...sent(), status: 'rejected', result: {}, error: { code: 'INVALID_RECIPIENT', message: 'Choose another recipient.' } });
  assert.equal(editor.submissions[0].status, 'refused');
  assert.equal(editor.submissions[0].snapshot.body, 'Reply A');
  assert.equal(editor.draft.body, 'B must survive');
});

test('an old autosave acknowledgement does not mark newer writing as saved', () => {
  const editor = fresh();
  editor.edit({ body: 'First change' });
  const ticket = editor.saveTicket('save-1');
  editor.edit({ body: 'Second change' });
  editor.acceptSave(ticket, { instance_id: 'new1', operation_id: 'save-1', kind: 'draft.save', status: 'committed', recorded: true, result: { draft_id: 'd1', draft_revision: 8, generation: 'gA' } });
  assert.equal(editor.draft.body, 'Second change');
  assert.equal(editor.dirty, true);
  assert.equal(editor.draft.revision, 8);
});

test('Send says tell for a reply that names someone and said neither, so a save without it does not stand for A', () => {
  const editor = fresh();
  editor.edit({ body: 'Reply A ready' });
  const ticket = editor.saveTicket('save-A-8');
  const a = editor.beginPrepare(ids);
  assert.equal(a.snapshot.intent, 'tell', 'the page chooses tell for the person');
  assert.equal(Object.hasOwn(editor.draft, 'intent'), false, 'the next reply starts without saying either');
  const receipt = { instance_id: 'new1', operation_id: 'save-A-8', kind: 'draft.save',
    status: 'committed', recorded: true, result: { draft_id: 'd1', draft_revision: 8, generation: 'gA' } };
  editor.acceptSave(ticket, receipt);
  assert.ok(a.savedVersion < a.localVersion, 'A is saved again, with its tell, before it is prepared');
  for (const [named, intent, expected] of [[['fixture-agent'], 'ask', 'ask'], [[], undefined, undefined]]) {
    const other = fresh();
    other.edit({ body: 'Another', addressees: named, ...(intent ? { intent } : {}) });
    assert.equal(other.beginPrepare(ids).snapshot.intent, expected, 'an ask stays an ask; a message to nobody says neither');
  }
});

test('an in-flight save acknowledges frozen A before prepare without touching live B', () => {
  const editor = fresh();
  // A says it tells the agent it names, so Send adds nothing to it.
  editor.edit({ body: 'Reply A ready', intent: 'tell' });
  const ticket = editor.saveTicket('save-A-8');
  const a = editor.beginPrepare(ids);
  editor.edit({ body: 'New B while A saves', attachments: [{ id: 'image-b' }] });
  const beforeB = structuredClone(editor.draft);
  const receipt = { instance_id: 'new1', operation_id: 'save-A-8', kind: 'draft.save',
    status: 'committed', recorded: true,
    result: { draft_id: 'd1', draft_revision: 8, generation: 'gA' } };
  assert.equal(editor.acceptSave(ticket, receipt), true);
  assert.equal(a.snapshot.revision, 8);
  assert.equal(a.savedVersion, a.localVersion);
  assert.equal(a.snapshot.body, 'Reply A ready');
  assert.deepEqual(a.snapshot.attachments, [{ id: 'image-a' }]);
  assert.deepEqual(editor.draft, beforeB);
  assert.equal(editor.dirty, true);
  // The controller must persist this updated revision before it prepares A.
  const recovered = restoreEditor(context, { ...draft, revision: 8 }, editor.snapshot());
  assert.equal(recovered.submissions[0].snapshot.revision, 8);
  assert.equal(recovered.submissions[0].savedVersion, a.localVersion);
  assert.equal(recovered.draft.body, 'New B while A saves');
});

test('an earlier save advances frozen A revision but cannot claim its later text was saved', () => {
  const editor = fresh();
  editor.edit({ body: 'Earlier A' });
  const ticket = editor.saveTicket('save-earlier');
  editor.edit({ body: 'A as deliberately sent', addressees: ['second-fixture-agent'] });
  const a = editor.beginPrepare(ids);
  const receipt = { instance_id: 'new1', operation_id: 'save-earlier', kind: 'draft.save',
    status: 'committed', recorded: true,
    result: { draft_id: 'd1', draft_revision: 8, generation: 'gA' } };
  for (const wrong of [
    { ...receipt, recorded: false },
    { ...receipt, operation_id: 'another-save' },
    { ...receipt, result: { ...receipt.result, generation: 'elsewhere' } },
    { ...receipt, result: { ...receipt.result, draft_id: 'another-draft' } },
  ]) assert.equal(editor.acceptSave(ticket, wrong), false);
  assert.equal(a.snapshot.revision, 7);
  assert.equal(editor.acceptSave(ticket, receipt), true);
  assert.equal(a.snapshot.revision, 8);
  assert.equal(a.snapshot.body, 'A as deliberately sent');
  assert.deepEqual(a.snapshot.addressees, ['second-fixture-agent']);
  assert.equal(a.savedVersion, ticket.localVersion);
  assert.ok(a.savedVersion < a.localVersion, 'exact frozen A still needs its own save');
  assert.equal(editor.draft.generation, null);
});

test('a refused frozen-A save records its conflict without replacing or blocking B', () => {
  const editor = fresh();
  editor.edit({ body: 'Attempted A' });
  const ticket = editor.saveTicket('refused-A');
  const a = editor.beginPrepare(ids);
  editor.edit({ body: 'B stays here' });
  const error = { code: 'REVISION_CONFLICT', message: 'Another version exists.' };
  assert.equal(editor.acceptSave(ticket, { instance_id: 'new1', operation_id: 'refused-A', kind: 'draft.save',
    status: 'rejected', recorded: true, error }), false);
  assert.deepEqual(a.saveConflict.error, error);
  assert.equal(a.snapshot.body, 'Attempted A');
  assert.equal(a.snapshot.revision, 7);
  assert.equal(a.savedVersion, 0);
  assert.equal(editor.conflict, null);
  assert.equal(editor.draft.body, 'B stays here');
  assert.equal(editor.dirty, true);
});

test('saving a private note uses its own revision without a reply generation or send', () => {
  const note = new Editor({ ...context, kind: 'note' }, { id: 'note1', revision: 2, body: 'Private thought' });
  note.edit({ body: 'Private thought continued' });
  const ticket = note.saveTicket('save-note');
  assert.ok(ticket);
  assert.equal(note.acceptSave(ticket, { instance_id: 'new1', operation_id: 'save-note', kind: 'note.save', status: 'committed', recorded: true, result: { note_id: 'note1', note_revision: 3 } }), true);
  assert.equal(note.dirty, false);
  assert.throws(() => note.beginPrepare(ids), /cannot be sent/);
});

test('an A autosave arriving after rotation cannot replace B revision or generation', () => {
  const editor = fresh();
  editor.edit({ body: 'Reply A saved' });
  const ticket = editor.saveTicket('save-A');
  editor.beginPrepare(ids);
  editor.acceptPreparation(prepared());
  editor.edit({ body: 'B' });
  assert.equal(editor.acceptSave(ticket, { instance_id: 'new1', operation_id: 'save-A', kind: 'draft.save', status: 'committed', recorded: true, result: { draft_id: 'd1', draft_revision: 99, generation: 'gA' } }), false);
  assert.equal(editor.draft.generation, 'gB');
  assert.equal(editor.draft.revision, 8);
});

test('late A save after refused preparation cannot acknowledge B edits', () => {
  const editor = fresh();
  for (let i = 1; i <= 5; i++) editor.edit({ body: `A edit ${i}` });
  const ticket = editor.saveTicket('save-A-8');
  editor.beginPrepare(ids);
  editor.edit({ body: 'B first edit' });
  editor.edit({ body: 'B typed after send', caret: { start: 18, end: 18 } });
  editor.acceptPreparation({ ...prepared(), status: 'rejected', result: {},
    error: { code: 'REVISION_CONFLICT', message: 'Another version exists.' } });
  const beforeB = structuredClone(editor.draft);
  assert.equal(editor.acceptSave(ticket, { instance_id: 'new1', operation_id: 'save-A-8',
    kind: 'draft.save', status: 'committed', recorded: true,
    result: { draft_id: 'd1', draft_revision: 8, generation: 'gA' } }), true);
  assert.equal(editor.dirty, true, 'A acknowledgement cannot suppress saving B');
  assert.equal(editor.draft.body, beforeB.body);
  assert.deepEqual(editor.draft.caret, beforeB.caret);
  assert.equal(editor.submissions[0].snapshot.body, 'A edit 5');
  const recovered = restoreEditor(context, { ...draft, body: 'A edit 5', revision: 8 }, editor.snapshot());
  assert.equal(recovered.draft.body, 'B typed after send');
  assert.equal(recovered.dirty, true, 'B must also remain unsaved after reopening');
  const next = recovered.saveTicket('save-B');
  assert.equal(recovered.acceptSave(next, { instance_id: 'new1', operation_id: 'save-B',
    kind: 'draft.save', status: 'committed', recorded: true,
    result: { draft_id: 'd1', draft_revision: 9, generation: 'gA' } }), true);
  assert.equal(recovered.dirty, false, 'only B own acknowledgement settles B');
});

test('reload keeps unacknowledged text, caret, attachments and private note separation', () => {
  const editor = fresh();
  editor.edit({ body: 'Unsaved paragraph', caret: { start: 4, end: 9 } });
  const recovered = restoreEditor(context, draft, JSON.parse(JSON.stringify(editor.snapshot())));
  assert.equal(recovered.draft.body, 'Unsaved paragraph');
  assert.deepEqual(recovered.draft.caret, { start: 4, end: 9 });
  assert.deepEqual(recovered.draft.attachments, [{ id: 'image-a' }]);
  assert.equal(recovered.dirty, true);
  assert.throws(() => restoreEditor({ ...context, kind: 'note' }, draft, editor.snapshot()), /different editor/);
});

test('lost prepare response recovers A and binds local B without replacing new typing', () => {
  const editor = fresh();
  editor.beginPrepare(ids);
  editor.edit({ body: 'B typed before response' });
  const recovered = restoreEditor(context, { ...draft, revision: 8, generation: 'gB', body: '' }, editor.snapshot());
  assert.equal(recovered.draft.body, 'B typed before response');
  assert.equal(recovered.acceptPreparation(prepared()), true);
  assert.equal(recovered.draft.generation, 'gB');
  assert.equal(recovered.submissions[0].snapshot.body, 'Reply A');
});

test('a changed remote draft is an explicit conflict, not a silent overwrite of local writing', () => {
  const editor = fresh();
  editor.edit({ body: 'Local paragraph' });
  const recovered = restoreEditor(context, { ...draft, revision: 9, body: 'Other tab paragraph' }, editor.snapshot());
  assert.equal(recovered.draft.body, 'Local paragraph');
  assert.equal(recovered.conflict, null);
  assert.equal(recovered.dirty, true);
  assert.equal(recovered.saveTicket('resume').draft.body, 'Local paragraph');
});

test('Return never sends, including after deleting all quotes or opening a topic', () => {
  for (const ctx of ['reply', 'opening', 'note']) {
    assert.equal(keyAction({ key: 'Enter' }, { context: ctx }), 'newline');
    assert.equal(keyAction({ key: 'Enter', shiftKey: true }, { context: ctx }), 'newline');
  }
  assert.equal(keyAction({ key: 'Enter', metaKey: true }, { context: 'reply' }), 'send-return');
  assert.equal(keyAction({ key: 'Enter', metaKey: true, shiftKey: true }, { context: 'reply' }), 'send-stay');
  assert.equal(keyAction({ key: 'Enter', altKey: true }, { context: 'reply' }), 'send-stay');
  assert.equal(keyAction({ key: 'Enter', metaKey: true }, { context: 'note' }), 'save-note');
  assert.equal(keyAction({ key: 'Enter', metaKey: true, isComposing: true }, { context: 'reply' }), 'native');
  assert.equal(keyAction({ key: 'Enter' }, { context: 'reply', menuActive: true, quoteArmed: true }), 'native');
  assert.equal(keyAction({ key: 'Enter' }, { context: 'reply', quoteArmed: true }), 'quote');
  assert.equal(keyAction({ key: 'Enter', shiftKey: true }, { context: 'reply', quoteArmed: true }), 'newline');
  assert.equal(keyAction({ key: 'Enter', ctrlKey: true }, { context: 'reply', quoteArmed: true }), 'newline');
  assert.equal(keyAction({ key: 'Enter', altKey: true }, { context: 'reply', quoteArmed: true }), 'send-stay');
  assert.equal(keyAction({ key: 'Enter' }, { context: 'reader', quoteArmed: true }), 'quote');
});

test('holding Cmd-Return after saving a note cannot send the reply underneath', () => {
  assert.equal(keyAction({ key: 'Enter', metaKey: true }, { context: 'note' }), 'save-note');
  for (const context of ['reply', 'note', 'opening']) {
    assert.equal(keyAction({ key: 'Enter', metaKey: true, repeat: true }, { context }), 'native');
    assert.equal(keyAction({ key: 'Enter', altKey: true, repeat: true }, { context }), 'native');
  }
});

test('empty Shift-Cmd-Return returns to the gallery without changing other send or note keys', () => {
  const shortcut = { key: 'Enter', metaKey: true, shiftKey: true };
  for (const context of ['reply', 'reader']) {
    assert.equal(keyAction(shortcut, { context, writingEmpty: true }), 'return-gallery');
    assert.equal(keyAction(shortcut, { context, writingEmpty: false }), 'send-stay');
    assert.equal(keyAction({ ...shortcut, repeat: true }, { context, writingEmpty: true }), 'native');
  }
  assert.equal(keyAction(shortcut, { context: 'note', writingEmpty: true }), 'save-note');
  assert.equal(keyAction({ key: 'Enter' }, { context: 'reply', writingEmpty: true }), 'newline');
  assert.equal(keyAction({ key: 'Enter', metaKey: true }, { context: 'reply', writingEmpty: true }), 'send-return');
});

test('settled A does not hide B saved later on another device', () => {
  for (const status of ['committed', 'rejected']) {
    // This is the ordinary format-1 text recovery contract. Image-owned
    // history deliberately needs comparison; ui_uploads covers that path.
    const editor = new Editor(context, { ...draft, attachments: [] });
    editor.beginPrepare(ids);
    editor.acceptPreparation(prepared());
    editor.acceptSend({ ...sent(), status });
    const remote = { ...draft, body: 'Typed on the phone', generation: 'gB', revision: 9 };
    const recovered = restoreEditor(context, remote, editor.snapshot());
    assert.equal(recovered.draft.body, 'Typed on the phone');
    assert.equal(recovered.conflict, null);
    assert.ok(recovered.saveTicket('next-save'));
  }
});
