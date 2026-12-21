import test from 'node:test';
import assert from 'node:assert/strict';
import { applyAct, cardText, deckBody, parseDeck } from '../web/deck.mjs';
import { stripDetails } from '../web/card-details.mjs';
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

// A second writer uses Copy link or Set color on the already saved page.
// Both operations change the raw body while its visible Text stays identical.
async function changeDetails({p, w, source}, details, near = 0) {
  const remote = source(), deck = parseDeck(remote.body);
  const act = {kind: 'details', text: cardText(deck.cards[near]), near, ...details};
  remote.body = deckBody(applyAct(deck, act).deck);
  remote.source_ref.revision++;
  const before = p.text.value;
  assert.equal(await w.refresh(), true);
  p.sync();
  assert.equal(p.text.value, before);
  return remote.body;
}

function renderedHistory(p, body, inputType) {
  p.text.value = stripDetails(body);
  p.text.listeners.input({inputType});
}

for (const action of ['Cancel', 'Undo']) for (const linked of [false, true]) {
  test('Notebook Text ' + action + ' preserves a second writer’s ' + (linked ? 'color change' : 'new link'), async t => {
    const original = card('Walk', 'Bring water', linked ? details(A, 'blue', [B]) : null) + card('Home', 'Rest', null);
    const f = await text867(t, original), {p, w, source, calls} = f;
    p.textTools = {paint() {}};
    p.text.blur = () => {};
    const at = p.text.value.indexOf('Bring');
    f.input(at, at + 5, 'Pack');
    await w.flush();
    const other = await changeDetails(f, linked ? {color: 'rose'} : {id: A});
    if (action === 'Cancel') p.finishText(true);
    else renderedHistory(p, original, 'historyUndo');
    await w.flush();
    assert.equal(w.conflict, null);
    assert.equal(calls.at(-1).expected.item_revision, 3);
    assert.equal(source().body, other.replace('Pack water', 'Bring water'));
    if (action === 'Undo') {
      const again = await changeDetails(f, {color: 'green'});
      renderedHistory(p, other, 'historyRedo');
      await w.flush();
      assert.equal(calls.at(-1).expected.item_revision, 5);
      assert.equal(source().body, again.replace('Bring water', 'Pack water'));
      p.finishText(true);
      await w.flush();
      assert.equal(source().body, again);
    }
  });
}

for (const action of ['Cancel', 'Undo']) test('Notebook Text ' + action + ' cannot silently remove a newly linked card', async t => {
  const original = card('Walk', 'Bring water', null) + card('Home', 'Rest', null);
  const f = await text867(t, original), {p, w, source, calls} = f;
  p.textTools = {paint() {}};
  p.text.blur = () => {};
  f.input(0, 0, card('New', 'Private walk', null));
  await w.flush();
  const other = await changeDetails(f, {id: A});
  if (action === 'Cancel') p.finishText(true);
  else renderedHistory(p, original, 'historyUndo');
  await w.flush();
  assert.equal(calls.length, 1);
  assert.equal(source().body, other);
  assert.equal(w.conflict?.content.body, other);
  assert.equal(w.value.body, original);
  await w.resolve(false);
  assert.equal(w.value.body, other);
});

test('A second Text edit after a link refresh can undo across both checkpoints', async t => {
  const original = card('Walk', 'Bring water', null) + card('Home', 'Rest', null);
  const f = await text867(t, original), {p, w, source} = f;
  p.textTools = {paint() {}};
  const at = p.text.value.indexOf('Bring');
  f.input(at, at + 5, 'Pack');
  await w.flush();
  const linked = await changeDetails(f, {id: A});
  const end = p.text.value.indexOf('Rest');
  f.input(end, end + 4, 'Read');
  await w.flush();
  const colored = await changeDetails(f, {color: 'rose'});
  const first = colored.replace('Read', 'Rest');
  for (const [type, expected] of [
    ['historyUndo', first], ['historyUndo', first.replace('Pack', 'Bring')],
    ['historyRedo', first], ['historyRedo', colored]
  ]) {
    renderedHistory(p, expected, type);
    await w.flush();
    assert.equal(w.conflict, null);
    assert.equal(source().body, expected);
  }
  assert.equal(stripDetails(linked), stripDetails(first));
});

test('A new ID on an ambiguous same-title card cannot be moved by restoring a stale snapshot', async t => {
  const original = card('Walk', 'Bring water', null) + card('Walk', 'Rest', null);
  const f = await text867(t, original), {p, w, source, calls} = f;
  p.textTools = {paint() {}};
  const at = p.text.value.indexOf('Bring');
  f.input(at, at + 5, 'Pack');
  await w.flush();
  const linked = await changeDetails(f, {id: A});
  renderedHistory(p, original, 'historyUndo');
  await w.flush();
  assert.equal(calls.length, 1);
  assert.equal(source().body, linked);
  assert.equal(w.value.body, original);
  assert.equal(w.conflict?.content.body, linked);
});
