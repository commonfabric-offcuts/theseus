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

for (const mode of ['message', 'note-card', 'dossier-reply']) {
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
