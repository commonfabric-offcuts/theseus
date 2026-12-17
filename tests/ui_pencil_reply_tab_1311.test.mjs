import assert from 'node:assert/strict';
import test from 'node:test';
import { bindPencilReplyTab } from '../web/pencil-keys.mjs';

function fixture() {
  const field = { getAttribute: name => name === 'aria-expanded' && field.expanded ? 'true' : null };
  const composer = {
    mode: 'dossier-reply', dossierPencilOpen: true, hostedReplyField: field,
    kinds: ['dossier-reply', 'message', 'note-card', 'search', 'conversation'],
    admits: () => true,
    $(name) { return { disabled: name === 'kind-note-card' || name === 'kind-message' }; },
    chooseKind(mode) { this.mode = mode; return true; },
  };
  let capture, bubble;
  bindPencilReplyTab({ addEventListener(name, listener, capturing) {
    assert.equal(name, 'keydown');
    if (capturing) capture = listener;
    else bubble = listener;
  } }, composer);
  function press(extra = {}, fieldKey = () => {}) {
    const event = { key: 'Tab', target: field, ...extra,
      preventDefault() { this.defaultPrevented = true; }, stopPropagation() { this.stopped = true; } };
    capture(event);
    fieldKey(event);
    bubble(event);
    if (event.stopped) assert.equal(event.defaultPrevented, true);
    return !!event.stopped;
  }
  return { composer, field, press };
}

test('1311 Reply delegates both directions to the open Pencil and skips disabled modes', () => {
  const { composer, press } = fixture();
  assert.equal(press(), true);
  assert.equal(composer.mode, 'search');
  composer.mode = 'dossier-reply';
  assert.equal(press({ shiftKey: true }), true);
  assert.equal(composer.mode, 'conversation');
});

test('1311 only the current Reply field can hand a free Tab to the Pencil', () => {
  const { composer, field, press } = fixture();
  for (const extra of [{ key: 'Enter' }, { target: { getAttribute: () => null } }, { defaultPrevented: true }, { isComposing: true },
    { keyCode: 229 }, { ctrlKey: true }, { metaKey: true }, { altKey: true }]) assert.equal(press(extra), false);
  field.expanded = true;
  assert.equal(press(), false);
  field.expanded = false;
  composer.dossierPencilOpen = false;
  assert.equal(press(), false);
  assert.equal(composer.mode, 'dossier-reply');
  composer.dossierPencilOpen = true;
  composer.mode = 'conversation';
  assert.equal(press(), false);
});

test('1311 an unselected @everyone can close on Tab without also leaving Reply', () => {
  const { composer, field, press } = fixture();
  field.expanded = true;
  assert.equal(press({}, () => { field.expanded = false; }), false);
  assert.equal(composer.mode, 'dossier-reply');
  assert.equal(press(), true, 'the next Tab is free');
});
