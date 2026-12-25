import assert from 'node:assert/strict';
import test from 'node:test';
import { HistoryField, SendHistory } from '../web/send-history.mjs';
import { InlineComposer } from '../web/inline-composer.mjs';

function store() {
  const values = new Map(), calls = [];
  const local = {
    getItem(key) { calls.push(['read', key]); return values.get(key) ?? null; },
    setItem(key, value) { calls.push(['write', key]); values.set(key, value); },
  };
  let epoch = 'epoch-1';
  const options = { instanceId: 'board', actor: 'reader', epoch: () => epoch, storage: () => local };
  return { history: new SendHistory(options), options, calls, newEpoch: () => { epoch = 'epoch-2'; }, local };
}

function writingView(history, key, { phone = false, blocked = () => false } = {}) {
  const doc = { defaultView: { Event, matchMedia: () => ({ matches: phone }) } };
  const field = Object.assign(new EventTarget(), {
    ownerDocument: doc, value: '', selectionStart: 0, selectionEnd: 0, selectionDirection: 'none',
    setSelectionRange(start, end, direction = 'none') {
      Object.assign(this, { selectionStart: start, selectionEnd: end, selectionDirection: direction });
    },
  });
  doc.createElement = () => Object.assign(new EventTarget(), { setAttribute() {}, remove() {} });
  const host = { append(button) { this.button = button; } };
  const recall = new HistoryField({ field, host, history, key: typeof key === 'function' ? key : () => key, blocked });
  const press = (key, extra = {}) => {
    const event = Object.assign(new Event('keydown', { cancelable: true }), { key, ...extra });
    if (extra.handled) event.preventDefault();
    return { answered: recall.keydown(event), consumed: event.defaultPrevented };
  };
  const type = (words, start = 0, end = start) => {
    field.value = words;
    field.setSelectionRange(start, end);
    field.dispatchEvent(new Event('input'));
  };
  const focus = () => {
    doc.activeElement = field;
    field.dispatchEvent(new Event('focus'));
  };
  return { field, host, recall, press, type, focus };
}

const cover = ['cover-ask', 'root'];
const pencil = ['pencil', 'topic', 'message'];

test('1447 keeps up to 20 exact non-blank words, separated by device binding and field', () => {
  const { history, options, newEpoch, calls } = store();
  const a = history.key(cover), b = history.key(pencil);
  assert.equal(calls.length, 0);
  for (let i = 0; i < 25; i++) history.record(a, 'send ' + i);
  history.record(a, '  \n');
  history.record(a, 'send 23');
  history.record(a, 'send 23');
  assert.deepEqual(history.read(a), [23, 24, ...Array.from({ length: 18 }, (_, i) => 22 - i)].map(i => 'send ' + i));
  for (const [other, scope] of [
    [history, ['cover-ask', 'other']],
    [history, ['pencil', 'other', 'message']],
    [history, ['pencil', 'topic', 'note-card']],
    [new SendHistory({ ...options, actor: 'other reader' }), cover],
    [new SendHistory({ ...options, instanceId: 'other board' }), cover],
  ]) assert.deepEqual(other.read(other.key(scope)), []);
  history.record(b, '  exact text  \n');
  assert.deepEqual(history.read(b), ['  exact text  \n']);
  newEpoch();
  assert.deepEqual(history.read(history.key(cover)), []);
  assert.equal(history.key(cover, 'epoch-1'), null);
});

test('1447 records only confirmed own-epoch sends and keeps the cover quote out of recall', () => {
  const { history, calls, newEpoch } = store();
  const item = { status: 'preparing', authority: { authority_epoch: 'epoch-1' },
    sendHistory: { scope: cover, bodyStart: '> Cover quote\n\n'.length },
    snapshot: { body: '> Cover quote\n\nMy words.' } };
  history.confirmed(item);
  item.status = 'refused';
  history.confirmed(item);
  assert.equal(calls.length, 0);
  const recovered = structuredClone({ ...item, status: 'confirmed' });
  history.confirmed(recovered);
  history.confirmed(recovered);
  assert.deepEqual(calls.map(([kind]) => kind), ['read', 'write']);
  assert.deepEqual(history.read(history.key(cover)), ['My words.']);
  newEpoch();
  history.confirmed({ ...item, status: 'confirmed' });
  assert.deepEqual(history.read(history.key(cover)), []);
});

test('1447 recalls from empty, browses at the start, and preserves an in-progress draft', () => {
  const { history, calls } = store(), key = history.key(pencil);
  history.record(key, 'Old');
  history.record(key, 'New');
  calls.length = 0;
  const { field, press, type, focus } = writingView(history, key);
  focus();
  type('Draft\nSecond line', 2);
  assert.equal(press('ArrowUp').answered, false);
  type('Draft\nSecond line', 0, 2);
  assert.equal(press('ArrowUp').answered, false);
  field.setSelectionRange(0, 0);
  assert.deepEqual(press('ArrowUp', { repeat: true }), { answered: false, consumed: false });
  assert.deepEqual(press('ArrowUp'), { answered: false, consumed: false });
  field.dispatchEvent(new Event('blur'));
  assert.equal(field.value, 'Draft\nSecond line');
  assert.equal(calls.length, 0);
  type('');
  assert.deepEqual(press('ArrowUp'), { answered: true, consumed: true });
  assert.equal(field.value, 'New');
  assert.equal(field.selectionStart, 0);
  press('ArrowUp');
  press('ArrowUp');
  assert.equal(field.value, 'Old');
  press('ArrowDown');
  assert.equal(field.value, 'New');
  assert.deepEqual(press('Escape'), { answered: true, consumed: true });
  assert.equal(field.value, '');
  assert.equal(field.selectionStart, 0);
  assert.equal(press('ArrowDown').answered, false);
  assert.equal(press('Escape').answered, false);
  assert.equal(calls.length, 1);
  type('');
  press('ArrowUp');
  press('ArrowDown');
  assert.equal(field.value, '');
  press('ArrowUp');
  field.setSelectionRange(1, 1);
  assert.equal(press('ArrowDown').answered, false, 'Down inside the recalled text is native');
  assert.equal(field.value, 'New');
  type('New edited', 10);
  assert.equal(press('Escape').answered, false);
  assert.equal(field.value, 'New edited');
});

test('1447 leaves modifiers, composition and other handlers alone', () => {
  const { history, calls } = store();
  let blocked = false;
  const { press, field, type } = writingView(history, history.key(pencil), { blocked: () => blocked });
  for (const flags of [{ altKey: true }, { ctrlKey: true }, { shiftKey: true }, { metaKey: true },
    { handled: true }, { isComposing: true }, { keyCode: 229 }]) assert.equal(press('ArrowUp', flags).answered, false);
  field.dispatchEvent(new Event('compositionstart'));
  assert.equal(press('ArrowUp').answered, false);
  field.dispatchEvent(new Event('compositionend'));
  blocked = true;
  assert.equal(press('ArrowUp').answered, false);
  blocked = false;
  field.readOnly = true;
  assert.equal(press('ArrowUp').answered, false);
  assert.equal(calls.length, 0);
  field.readOnly = false;
  type('A draft');
  assert.equal(press('ArrowUp').answered, false, 'native motion in existing text does not read history');
  assert.equal(calls.length, 0);
  type('');
  assert.equal(press('ArrowUp').answered, false, 'native motion stays available without history');
  assert.equal(calls.length, 1);
});

test('1447 phone focus reads one suggestion and pressing it edits the field once', () => {
  const { history, calls } = store(), key = history.key(pencil);
  history.record(key, 'Last send');
  calls.length = 0;
  const { field, focus, type, host } = writingView(history, key, { phone: true });
  type('Already written');
  focus();
  assert.equal(calls.length, 0);
  type('');
  assert.equal(calls.length, 0);
  focus();
  assert.equal(calls.length, 1);
  assert.equal(host.button.hidden, false);
  assert.equal(host.button.tabIndex, -1);
  assert.equal(host.button.textContent, '↑ Last send');
  assert.equal(host.button.dispatchEvent(new Event('mousedown', { cancelable: true })), false);
  let edits = 0;
  field.addEventListener('input', () => edits++);
  host.button.onclick();
  assert.equal(field.value, 'Last send');
  assert.equal(edits, 1);
  assert.equal(host.button.hidden, true);
  type('');
  assert.equal(host.button.hidden, true);
  assert.equal(calls.length, 1);
});

test('1447 offers the newly resolved key once while the phone field stays focused', () => {
  const { history, calls } = store();
  const destination = history.key(['pencil', 'destination', 'conversation']);
  const privateKey = history.key(['pencil', 'topic', 'whisper']);
  history.record(destination, 'Conversation send');
  history.record(privateKey, 'Whisper send');
  calls.length = 0;
  let scope = null;
  const { field, focus, recall, host, type } = writingView(history, () => scope, { phone: true });
  focus();
  assert.equal(calls.length, 0);
  scope = destination;
  recall.sync();
  recall.refreshOffer();
  recall.refreshOffer();
  assert.equal(host.button.textContent, '↑ Conversation send');
  assert.deepEqual(calls, [['read', destination]]);
  scope = privateKey;
  recall.sync();
  recall.refreshOffer();
  assert.equal(host.button.textContent, '↑ Whisper send');
  assert.deepEqual(calls, [['read', destination], ['read', privateKey]]);
  type('New text');
  recall.sync();
  type('');
  recall.sync();
  recall.refreshOffer();
  assert.equal(field.ownerDocument.activeElement, field);
  assert.equal(host.button.hidden, true);
  assert.equal(calls.length, 2);
});

test('1447 does not throw on quota, malformed data or an inaccessible storage getter', () => {
  const { options, history, local } = store();
  const key = history.key(cover);
  local.setItem(key, '{broken');
  assert.deepEqual(history.read(key), []);
  local.setItem = () => { throw new DOMException('Full', 'QuotaExceededError'); };
  assert.doesNotThrow(() => history.record(key, 'These words were already sent.'));
  const denied = new SendHistory({ ...options, storage: () => { throw new DOMException('Denied', 'SecurityError'); } });
  assert.deepEqual(denied.read(key), []);
  assert.doesNotThrow(() => denied.record(key, 'Already sent'));
});

test('1447 resolves Pencil history from its tab and destination, including an outcome before its editor loads', () => {
  const composer = {
    historyField: {}, sheet: { open: true }, admits: () => true,
    editor: { context: { topicId: 'source' }, draft: {} }, mode: 'message',
    callbacks: { conversation: { sourceTopicId: 'outcome-conversation' } },
    selectedPost: () => null,
  };
  const scope = choice => InlineComposer.prototype.pencilHistoryScope.call(composer, choice);
  assert.deepEqual(scope({ intent: 'ask' }), ['pencil', 'source', 'message']);
  assert.deepEqual(scope({ intent: 'tell' }), scope());
  assert.deepEqual(scope({ whisper: true }), ['pencil', 'source', 'whisper']);
  composer.firstOfferEditor = composer.editor;
  composer.editor.offeredAddressees = ['recipient'];
  composer.editor.addressingOffer = { intent: 'whisper' };
  assert.deepEqual(scope(), ['pencil', 'source', 'whisper'], 'the empty menu offer has a private key');
  composer.editor.offeredAddressees = [];
  composer.editor.draft.whisper = true;
  assert.deepEqual(scope(), ['pencil', 'source', 'whisper'], 'the applied choice keeps the key');
  composer.editor.draft.whisper = false;
  composer.selectedPost = () => ({ topicId: 'target' });
  assert.deepEqual(scope(), ['pencil', 'target', 'message']);
  composer.outcome = true;
  composer.editor.context = {};
  composer.destinationMode = InlineComposer.prototype.destinationMode;
  composer.selectedPost = InlineComposer.prototype.selectedPost;
  composer.defaultDestination = { kind: 'outcome', topicId: 'outcome-conversation' };
  assert.deepEqual(scope(), ['pencil', 'outcome-conversation', 'message']);
  composer.editor.draft.pencil_destination = { kind: 'topic', topicId: 'another' };
  assert.deepEqual(scope(), ['pencil', 'another', 'message']);
  composer.mode = 'search';
  assert.equal(scope(), null);
});
