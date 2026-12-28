import test from 'node:test';
import assert from 'node:assert/strict';
import { pencilWritingKey } from '../web/pencil-keys.mjs';

function fixture() {
  const field = { value: 'Keep these words', selectionStart: 0, selectionEnd: 0, readOnly: false };
  const strip = { hidden: false };
  const choices = [];
  const tabs = new Map();
  const composer = {
    field, kind: 'message', kinds: ['message', 'note-card', 'search'],
    admits: () => true,
    $(name) { return name === 'kind' ? strip : tabs.get(name); },
    chooseKind(kind) { choices.push(kind); this.kind = kind; return true; },
  };
  let focused;
  for (const kind of composer.kinds) tabs.set('kind-' + kind, { focus() { focused = kind; } });
  const press = (key, extra = {}) => {
    const event = {
      key, target: field, ...extra,
      preventDefault() { this.defaultPrevented = true; },
      stopPropagation() { this.stopped = true; },
    };
    return { used: pencilWritingKey(event, composer), event };
  };
  return { field, strip, composer, choices, press, focused: () => focused };
}

test('145 Tab cycles forward and Shift-Tab cycles backward in the available modes', () => {
  const f = fixture();
  const first = f.press('Tab');
  assert.equal(first.used, true);
  assert.equal(first.event.defaultPrevented, true);
  assert.equal(first.event.stopped, true);
  assert.equal(f.press('Tab').used, true);
  assert.equal(f.press('Tab').used, true);
  assert.equal(f.press('Tab', { shiftKey: true }).used, true);
  assert.equal(f.press('Tab', { repeat: true }).used, true);
  assert.deepEqual(f.choices, ['note-card', 'search', 'message', 'search']);
  assert.equal(f.field.value, 'Keep these words');
  assert.equal(f.focused(), undefined);
});

test('145 Tab already consumed by a picker stays consumed by that picker', () => {
  const f = fixture();
  const { used } = f.press('Tab', { defaultPrevented: true });
  assert.equal(used, false);
  assert.deepEqual(f.choices, []);
});

test('145 Tab off the writing field or without an available mode keeps its native action', () => {
  const f = fixture();
  assert.equal(f.press('Tab', { target: {} }).used, false);
  assert.equal(f.press('Tab', { isComposing: true }).used, false);
  f.strip.hidden = true;
  assert.equal(f.press('Tab').used, false);
  assert.deepEqual(f.choices, []);
});

test('145 Up reaches the selected tab only at the collapsed start of the draft', () => {
  const f = fixture();
  f.field.selectionEnd = 3;
  assert.equal(f.press('ArrowUp').used, false);
  f.field.selectionStart = f.field.selectionEnd = 0;
  assert.equal(f.press('ArrowUp', { shiftKey: true }).used, false);
  assert.equal(f.press('ArrowUp').used, true);
  assert.equal(f.focused(), 'message');
  f.field.selectionStart = f.field.selectionEnd = 3;
  assert.equal(f.press('ArrowUp').used, false);
});

test('2003 Tab reaches Show while the receipt is present and cycles modes again on expiry', () => {
  const f = fixture(), focus = [];
  const button = { isConnected: true, focus: options => focus.push(options) };
  f.composer.dossierReceipt = { button };
  assert.equal(f.press('Tab', { isComposing: true }).used, false);
  assert.equal(f.press('Tab', { defaultPrevented: true }).used, false);
  assert.equal(f.press('Tab').event.defaultPrevented, true);
  assert.deepEqual(focus, [{ preventScroll: true }]);
  assert.deepEqual(f.choices, []);
  button.isConnected = false;
  f.press('Tab');
  assert.deepEqual(f.choices, ['note-card']);
});

test('2003 Shift-Tab still cycles backwards with Show available and keeps routed receipt behavior', () => {
  const f = fixture(), focus = [];
  const button = { isConnected: true, focus: () => focus.push('dossier') };
  f.composer.dossierReceipt = { button };
  assert.equal(f.press('Tab', { shiftKey: true }).event.defaultPrevented, true);
  assert.deepEqual(f.choices, ['search']);
  assert.deepEqual(focus, []);
  f.composer.routedReceipt = { link: { isConnected: true, focus: () => focus.push('routed') } };
  f.press('Tab', { shiftKey: true });
  assert.deepEqual(focus, ['routed']);
});
