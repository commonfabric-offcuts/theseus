import test from 'node:test';
import assert from 'node:assert/strict';
import { card, details, A, B, CardTextProjection, documentPort, NotebookPage, text867 } from './fixtures/card_text_867.mjs';

test('Notebook rendered word undo and redo move through the corresponding raw snapshots', () => {
  const raw = (card('Walk', 'east', details(A)) + card('Walk', 'east', details(B))).replaceAll('\n', '\r\n');
  const projection = new CardTextProjection();
  const original = projection.show(raw);
  const start = original.lastIndexOf('east');
  for (const [i, letter] of [...'north'].entries()) {
    const at = start + i;
    projection.edit(projection.text.slice(0, at) + letter + projection.text.slice(i ? at : at + 4),
      {start: at, end: i ? at : at + 4, inputType: 'insertText'});
  }
  const revised = projection.body, shown = projection.text;
  assert.equal(revised, raw.slice(0, raw.lastIndexOf('east')) + 'north' + raw.slice(raw.lastIndexOf('east') + 4));
  for (let i = 0; i < 2; i++) {
    assert.equal(projection.edit(original.replaceAll('\n', '\r\n'), {inputType: 'historyUndo', rendered: true}), raw);
    assert.equal(projection.edit(shown, {inputType: 'historyRedo', rendered: true}), revised);
  }
});

for (const saved of [false, true]) test('Notebook cancellation ' + (saved ? 'after' : 'before') + ' autosave keeps the raw body and revision fence', async t => {
  const raw = card('Walk', 'Bring **water**', details(A));
  const {p, input, w, calls} = await text867(t, raw);
  p.text.blur = () => {};
  const at = p.text.value.indexOf('Bring');
  p.textOriginal = raw;
  input(at, at + 5, 'Pack');
  if (saved) await w.flush();
  p.finishText(true);
  await w.flush();
  assert.equal(w.value.body, raw);
  assert.equal(w.dirty, false);
  assert.equal(p.textOriginal, null);
  assert.deepEqual(calls.map(e => [e.kind, e.expected.item_revision, e.args.body]), saved ? [
    ['memory.revise', 1, raw.replace('Bring', 'Pack')], ['memory.revise', 2, raw],
  ] : []);
});

test('Notebook Text and the page menu wait for the first revision', () => {
  const doc = documentPort(), create = doc.createElement;
  doc.createElement = tag => Object.assign(create(tag), {before() {}, after() {}});
  const p = new NotebookPage({doc, host: doc.body, item: 'page', mode: 'text', bootstrap: {},
    viewPreference: {get: () => 'text', set() {}}, header: {title: doc.createElement('h1')}});
  assert.equal(p.more.disabled, true);
  assert.equal(p.text.readOnly, true);
});

test('Cancelling a Text edit restores a released image named in the original body', async t => {
  const line = '![Water](attachment:water)', raw = card('Walk', line, details(A));
  const {p, input, w} = await text867(t, raw);
  const restored = [];
  delete p.keepNamed;
  p.images = {released: new Set(['water']), async restore(id) { restored.push(id); }};
  p.text.blur = () => {};
  p.textOriginal = raw;
  const start = p.text.value.indexOf(line);
  input(start, start + line.length, 'words');
  assert.deepEqual(restored, []);
  p.finishText(true);
  await w.flush();
  assert.equal(w.value.body, raw);
  assert.deepEqual(restored, ['water']);
});
