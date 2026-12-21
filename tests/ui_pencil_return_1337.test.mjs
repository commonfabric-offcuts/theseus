import assert from 'node:assert/strict';
import test from 'node:test';
import { pencilKey } from '../web/pencil-keys.mjs';
import { InlineComposer } from '../web/inline-composer.mjs';

function fixture(mode) {
  const button = { closest: () => null };
  const doc = { activeElement: button, querySelector: () => null };
  const calls = [], reply = { field: {}, send: current => calls.push({ mode: 'reply', current }) };
  const pencil = {
    opening: Symbol(), mode, popped: true, admits: () => true,
    root: { isConnected: true, ownerDocument: doc, contains: node => node === button },
    sheet: { open: true, classList: { contains: () => false } },
    conversation: {}, dossierReply: { composer: reply }, hostedReplyField: reply.field,
    send: current => calls.push({ mode: 'main', current }), sendFromPencil: InlineComposer.prototype.sendFromPencil,
  };
  const press = extra => {
    const event = { key: 'Enter', metaKey: true, target: button,
      preventDefault() { this.defaultPrevented = true; }, stopPropagation() { this.stopped = true; }, ...extra };
    const used = pencilKey(event, pencil);
    if (used) assert.ok(event.defaultPrevented && event.stopped);
    return used;
  };
  return { pencil, calls, press };
}

for (const mode of ['message', 'conversation', 'note-card', 'dossier-reply']) {
  test('1337 Command-Return from a control follows the active editor once in ' + mode, () => {
    const { pencil, calls, press } = fixture(mode);
    assert.equal(press(), true);
    assert.equal(press({ repeat: true }), true);
    assert.deepEqual(calls.map(call => call.mode), [mode === 'dossier-reply' ? 'reply' : 'main']);
    const { current } = calls[0];
    assert.ok(current());
    pencil.mode = 'search';
    assert.equal(current(), false);
    pencil.mode = mode;
    pencil.sheet.open = false;
    assert.equal(current(), false);
    pencil.sheet.open = true;
    pencil.opening = Symbol();
    assert.equal(current(), false, 'a later opening owns its own close');
  });
}

test('1337 another hosted Reply, Search, composition and other dialogs retain ownership', () => {
  const { pencil, calls, press } = fixture('dossier-reply');
  for (const extra of [{ isComposing: true }, { keyCode: 229 }, { defaultPrevented: true }, { shiftKey: true },
    { ctrlKey: true }, { altKey: true }, { target: {} }]) assert.equal(press(extra), false);
  pencil.sheet.open = false;
  assert.equal(press(), false);
  pencil.sheet.open = true;
  pencil.mode = 'search';
  assert.equal(press(), false);
  pencil.mode = 'dossier-reply';
  pencil.root.ownerDocument.querySelector = () => ({});
  assert.equal(press(), false);
  pencil.root.ownerDocument.querySelector = () => null;
  assert.equal(calls.length, 0);
  press();
  pencil.hostedReplyField = {};
  assert.equal(calls[0].current(), false);
  press();
  assert.equal(calls.length, 1, 'a changed Reply cannot send the old field or the main draft');
});

test('1337 Conversation waits for the empty successor and leaves later edits or openings alone', async () => {
  for (const after of ['unchanged', 'reopen', 'type', 'failed save', 'button', 'away']) {
    const { pencil } = fixture('conversation');
    const editor = {
      context: { kind: 'reply' }, draft: { body: 'Question' }, clientCycleId: 'one', localVersion: 0,
      edit(change) { Object.assign(this.draft, change); ++this.localVersion; },
    };
    const closed = [], opened = [];
    const opening = pencil.opening;
    const keepDraft = async () => {
      assert.equal(editor.draft.body, '');
      assert.equal(closed.length, 0);
      if (after === 'away') pencil.admits = () => false;
      if (after === 'reopen') pencil.opening = Symbol();
      if (after === 'type') editor.edit({ body: 'Second question' });
      return after !== 'failed save';
    };
    Object.assign(pencil, {
      callbacks: { conversation: { ownsDraft: () => true, keepDraft, open: (target, direct) => opened.push({ target, direct }) } },
      conversation: { send: async () => ({ topic: { id: 'room' }, message_id: 'posted' }), holdsDraft: d => d.body === 'Question', remember() {} },
      bar: { fold() {} }, paintStatus() {}, drawEditor() {}, destinationMode: () => true,
      notice(error) { throw error; },
    });
    pencil.sheet.close = () => { closed.push(pencil.opening); pencil.sheet.open = false; };
    const options = after === 'button' ? undefined : { pencilCurrent: () => pencil.opening === opening };
    await InlineComposer.prototype.sendToConversation.call(pencil, {}, editor, options);
    const direct = ['button', 'unchanged'].includes(after);
    assert.deepEqual(closed, direct ? [opening] : [], after);
    assert.deepEqual(opened, [{ target: { kind: 'topic', id: 'room', message: 'posted', land: 'dossier' }, direct }], after);
    assert.equal(editor.draft.body, after === 'type' ? 'Second question' : '');
  }
});
