// Focused non-browser checks of the actual renderer functions.
// Browser cases separately hold native input, CSS visibility and line placement.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { miniDocument, Element } from './fixtures/mini_dom.mjs';
import { withReaderArchive } from './fixtures/reader_archive.mjs';
import { placeNewLine } from '../web/unanswered.mjs';

const file = new URL('../web/reply-stacks.mjs', import.meta.url);
let source = await readFile(file, 'utf8');
source = source.replace(/from '(\.\/[^']+)'/g, (_, relative) => 'from ' + JSON.stringify(new URL(relative, file).href));
const subject = await import('data:text/javascript;base64,' + Buffer.from(source + '\nexport { paintFolded }; export { paintFoldedNames as reviewPaintNames };').toString('base64'));
// Extend the existing DOM fixture only for the two-hop child selector used here.
const query = Element.prototype.querySelectorAll;
Element.prototype.querySelectorAll = function(selector) {
  if (selector.includes(', ')) return [...new Set(selector.split(', ').flatMap(part => this.querySelectorAll(part)))];
  const parts = selector.split(' > ');
  if (parts.length > 2) return query.call(this, parts.slice(0, 2).join(' > ')).flatMap(child => child.querySelectorAll(':scope > ' + parts.slice(2).join(' > ')));
  return query.call(this, selector);
};
Object.defineProperties(Element.prototype, {
  firstElementChild: { get() { return this.children[0] ?? null; } },
  nextElementSibling: { get() { return this.parent?.children[this.parent.children.indexOf(this) + 1] ?? null; } },
  parentElement: { get() { return this.parent; } },
});
Element.prototype.contains = function(node) { return node === this || [...this.descendants()].includes(node); };
function fixture(items) {
  const doc = withReaderArchive(miniDocument()), list = doc.createElement('div'), messages = new Map(), cards = new Map();
  for (const [id, author, folded = true] of items) {
    const item = { id, seq: items.length - messages.size, author_id: author, body: 'Words ' + id, acts: { folded } }, card = doc.createElement('article'), name = doc.createElement('div');
    card.dataset.id = id; card.dataset.seq = String(item.seq); name.className = 'message-author'; name.textContent = author; card.append(name);
    subject.paintFolded(card, item, folded, { doc, nameOf: id => id });
    messages.set(id, item); cards.set(id, card); list.append(card);
  }
  const state = { folded: new Set(items.filter(x => x[2] !== false).map(x => x[0])), earlierRows: new Set(), showCoordination: true };
  const names = () => [...cards.values()].map(card => {
    const name = card.querySelector(':scope > .message-folded > .folded-author');
    return name && !name.classList.contains('sr-only') ? name.textContent : '';
  });
  return { doc, list, messages, cards, state, names };
}
test('item 645 grouping preserves first sender, changes and whole-card boundaries', () => {
  const f = fixture([['a', 'agent'], ['b', 'agent'], ['c', 'person'], ['d', 'agent', false], ['e', 'agent'], ['f', 'agent']]);
  subject.reviewPaintNames(f.list, f.messages, f.state);
  assert.deepEqual(f.names(), ['agent', '', 'person', '', 'agent', '']);
  const repeated = f.cards.get('b').querySelector(':scope > .message-folded > .folded-author');
  assert.equal(repeated.textContent, 'agent', 'accessible attribution remains exact');
  assert.equal(repeated.getAttribute('aria-hidden'), null);
});
test('item 645 opening a repeated folded message preserves its whole author and restarts the run', () => {
  const f = fixture([['a', 'agent'], ['b', 'agent'], ['c', 'agent']]);
  subject.reviewPaintNames(f.list, f.messages, f.state);
  subject.paintFolded(f.cards.get('b'), f.messages.get('b'), false, { doc: f.doc, nameOf: id => id });
  f.state.folded.delete('b'); subject.reviewPaintNames(f.list, f.messages, f.state);
  assert.equal(f.cards.get('b').querySelector(':scope > .message-author').classList.contains('sr-only'), false, 'opening shows the full author');
  assert.deepEqual(f.names(), ['agent', '', 'agent']);
});
test('item 645 explicit hidden rows and pre-existing separator nodes do not suppress a first sender', () => {
  const f = fixture([['a', 'agent'], ['b', 'person'], ['c', 'agent'], ['d', 'agent']]);
  f.cards.get('b').hidden = true;
  const line = f.doc.createElement('div'); line.dataset.line = 'new'; f.list.insertBefore(line, f.cards.get('d'));
  subject.reviewPaintNames(f.list, f.messages, f.state);
  assert.deepEqual(f.names(), ['agent', 'person', '', 'agent']);
});
test('item 645 regression: Only new leaves the first visible sender named', () => {
  const f = fixture([['a', 'person'], ['b', 'person'], ['c', 'other'], ['d', 'person']]);
  subject.reviewPaintNames(f.list, f.messages, f.state);
  assert.equal(f.names()[1], '');
  f.state.only = item => ['b', 'd'].includes(item.id);
  subject.reviewPaintNames(f.list, f.messages, f.state);
  assert.equal(f.names()[1], 'person', 'a CSS-filtered predecessor cannot supply the visible sender');
  assert.equal(f.names()[3], '', 'a CSS-filtered sender change cannot break a visible run');
  f.state.only = null; subject.reviewPaintNames(f.list, f.messages, f.state);
  assert.deepEqual(f.names(), ['person', '', 'other', 'person'], 'leaving Only new restores the original runs');
});
test('item 645 regression: Only new counts a drawn folded head and skips hidden separators', () => {
  const f = fixture([['a', 'person'], ['b', 'person']]);
  const section = f.doc.createElement('section'), replies = f.doc.createElement('div');
  section.className = 'reply-stack'; section.dataset.headOpen = 'false'; replies.className = 'stack-replies';
  section.append(f.cards.get('a'), replies); replies.append(f.cards.get('b')); f.list.append(section);
  const line = f.doc.createElement('div'); line.dataset.line = 'new'; replies.prepend(line);
  f.state.only = () => true;
  subject.reviewPaintNames(f.list, f.messages, f.state);
  assert.deepEqual(f.names(), ['person', ''], 'Only new draws the head whole and hides separating furniture');
});
test('item 645 harness: filter off excludes the closed head and names the first visible reply', async () => {
  const f = fixture([['head', 'You'], ['reply', 'You']]);
  const section = f.doc.createElement('section'), replies = f.doc.createElement('div');
  section.className = 'reply-stack'; section.dataset.headOpen = 'false'; replies.className = 'stack-replies';
  section.append(f.cards.get('head'), replies); replies.append(f.cards.get('reply')); f.list.append(section);
  f.state.only = () => true; subject.reviewPaintNames(f.list, f.messages, f.state);
  assert.deepEqual(f.names(), ['You', '']);
  f.state.only = null; subject.reviewPaintNames(f.list, f.messages, f.state);
  assert.equal(f.names()[1], 'You', 'actual grouping excludes the closed head outside Only new');
  const css = await readFile(new URL('../web/stack-look.css', import.meta.url), 'utf8');
  assert.ok(css.includes('.reply-stack[data-head-open=false]:not(.only-new *) .stack-head-card>:not(.stack-head){display:none}'));
  // Below-browser CSS contract model only; native cases prove actual drawing.
  const restored = ['', f.names()[1]];
  const stack = await readFile(new URL('./stack_native.mjs', import.meta.url), 'utf8');
  const line = stack.split('\n').find(line => line.includes('assert.deepEqual(restored,'));
  const expectation = new Function('assert', 'restored', line);
  expectation(assert, restored);
  assert.throws(() => expectation(assert, ['', '']), { name: 'AssertionError' }, 'wrong suppression must fail the native expectation');
  const attribution = stack.slice(stack.indexOf('  const item645Attribution ='), stack.indexOf('\n\n', stack.indexOf('  const item645Attribution =')));
  const checkAttribution = new Function('assert', attribution + ';return item645Attribution;')(assert);
  const p = value => ({ evaluate: async () => value });
  await checkAttribution(p([{text:'You',ariaHidden:null},{text:'You',ariaHidden:null}]), ['head','reply']);
  await assert.rejects(() => checkAttribution(p([{text:'fixture-person',ariaHidden:null},{text:'You',ariaHidden:null}]), ['head','reply']), {name:'AssertionError'});
  await assert.rejects(() => checkAttribution(p([{text:'You',ariaHidden:null},{text:'You',ariaHidden:'true'}]), ['head','reply']), {name:'AssertionError'});
});
test('item 645 regression: a separator placed by the arranged callback starts a named run', () => {
  const f = fixture([['a', 'agent'], ['b', 'agent'], ['c', 'agent']]);
  // A run is inside one dossier. Separate roots now each have their own
  // folder (799), and correctly do not suppress one another's sender.
  for (const [index, item] of [...f.messages.values()].entries()) {
    item.seq = index + 1; f.cards.get(item.id).dataset.seq = String(item.seq);
    if (index) item.reply_to = 'a';
  }
  let separated = false;
  const line = f.doc.createElement('div'); line.className = 'stack-join-line';
  const arrange = () => subject.arrangeStacks(f.list, f.messages, { doc: f.doc, on: { arranged() {
    if (separated) f.cards.get('c').parent.insertBefore(line, f.cards.get('c'));
    else line.remove();
  } } });
  arrange();
  assert.deepEqual(f.names(), ['agent', '', '']);
  separated = true; arrange();
  assert.deepEqual(f.names(), ['agent', '', 'agent'], 'a newly inserted separator starts a named run');
  separated = false; arrange();
  assert.deepEqual(f.names(), ['agent', '', ''], 'removing the separator groups the run again');
});

// Execute the page's actual boundary function with the real line renderer.
// Flat folded rows deliberately isolate the line-only regrouping hook. The
// full renderer's dossier boundaries are checked separately below; the real
// New line goes between dossiers, never through one. No layout/native claim.
test('item 645 regression: line-only refresh regroups inserted, moved and removed separators', async () => {
  const f = fixture([['a', 'agent'], ['b', 'agent'], ['c', 'agent']]);
  Object.assign(subject.stackState(f.list), f.state);
  const views = { messages: f.messages, line: { seq: 2 }, olderCursor: null, held: true };
  const app = await readFile(new URL('../web/app.mjs', import.meta.url), 'utf8');
  const body = app.match(/function placeLine\(\) \{([\s\S]*?)\n\}/)[1];
  const place = new Function('$', 'views', 'document', 'placeNewLine', 'lineSeq', 'stackState', 'paintFoldedNames', 'singleDossier',
    body).bind(null, () => f.list, views, f.doc, placeNewLine, subject.lineSeq, subject.stackState, subject.reviewPaintNames, null);
  place();
  assert.deepEqual(f.names(), ['agent', '', 'agent'], 'line-only insertion starts a named run');
  views.line.seq = 3; place();
  assert.deepEqual(f.names(), ['agent', 'agent', ''], 'moving the line names its new successor and groups the old one');
  views.line = null; place();
  assert.deepEqual(f.names(), ['agent', '', ''], 'removing the line groups the run again');
});

test('865 separate singleton dossiers keep each sender named through New-line moves', () => {
  const f = fixture([['a', 'agent'], ['b', 'agent'], ['c', 'agent']]);
  const state = subject.stackState(f.list);
  let seq = 2;
  const arrange = () => subject.arrangeStacks(f.list, f.messages, { doc: f.doc, on: { arranged() {
    placeNewLine(f.list, subject.lineSeq(f.list, seq), f.doc, null);
  } } });
  for (const next of [2, 3, null]) {
    seq = next; arrange();
    assert.equal(state.stacks.length, 3);
    assert.deepEqual(f.names(), ['agent', 'agent', 'agent'], 'a different dossier always restarts the sender run');
    assert.ok([...state.sections.values()].every(section => section.dataset.single === 'true'));
    assert.equal(f.list.querySelectorAll('[data-line=new]').length, next === null ? 0 : 1);
  }
});

test('1266 a missing dossier head preserves reply attribution and the next dossier boundary', () => {
  for (const only of [false, true]) {
    const f = fixture([['gone', 'person'], ['b', 'person'], ['c', 'person'], ['d', 'person']]);
    const section = f.doc.createElement('section'), replies = f.doc.createElement('div');
    section.className = 'reply-stack'; section.dataset.headOpen = 'true'; replies.className = 'stack-replies';
    replies.append(f.cards.get('b'), f.cards.get('c')); section.append(replies);
    f.cards.get('gone').remove(); f.messages.delete('gone'); f.list.insertBefore(section, f.cards.get('d'));
    f.state.only = only ? () => true : null;
    subject.reviewPaintNames(f.list, f.messages, f.state);
    assert.deepEqual(f.names().slice(1), ['person', '', 'person']);
  }
});

test('1266 retirement keeps section cleanup owned until retained replies move during actual arrange', () => {
  const f = fixture([['a', 'person'], ['b', 'person'], ['c', 'person'], ['d', 'other']]); f.list.root = true;
  for (const [n, row] of [...f.messages.values()].entries()) { row.seq = n + 1; f.cards.get(row.id).dataset.seq = String(row.seq); }
  f.messages.get('b').reply_to = 'a'; f.messages.get('c').reply_to = 'a';
  for (const id of ['b', 'c']) f.messages.get(id).stack_position = { root_id: 'a', at: { acts: 0 } };
  const state = subject.stackState(f.list), arrange = () => subject.arrangeStacks(f.list, f.messages, { doc: f.doc,
    on: { arranged: () => subject.reviewPaintNames(f.list, f.messages, state) } });
  arrange(); const old = state.sections.get('a'), b = f.cards.get('b'); b.focus();
  f.messages.delete('a'); f.cards.get('a').remove();
  subject.forgetStackMessages(f.list, new Set(f.messages.keys()));
  arrange();
  assert.equal(old.isConnected, false, 'obsolete section remains owned until arrange removes it');
  assert.equal(state.sections.has('a'), false); assert.equal(b.isConnected, true); assert.equal(f.doc.activeElement, b);
  assert.equal(f.list.querySelectorAll('.reply-stack').length, state.sections.size);
  assert.deepEqual(f.names().slice(1), ['person', '', 'other']);
});

test('1266 repeated whole-dossier retirement leaves no orphaned sections or headless callbacks', () => {
  const f = fixture([['a', 'person'], ['b', 'person']]); f.list.root = true;
  const state = subject.stackState(f.list), arrange = () => subject.arrangeStacks(f.list, f.messages, { doc: f.doc,
    on: { arranged: () => subject.reviewPaintNames(f.list, f.messages, state) } });
  arrange(); const old = [...state.sections.values()];
  for (const card of f.cards.values()) card.remove(); f.messages.clear();
  subject.forgetStackMessages(f.list, new Set()); arrange();
  assert.equal(f.list.querySelectorAll('.reply-stack').length, 0); assert.equal(state.sections.size, 0);
  assert.ok(old.every(section => !section.isConnected));
  for (let n = 0; n < 25; n++) {
    const card = f.doc.createElement('article'), id = 'new-' + n; card.dataset.id = id; card.dataset.seq = String(n + 10);
    f.list.append(card); f.messages.set(id, { id, seq: n + 10, author_id: 'person', body: 'Current' }); arrange();
    assert.equal(state.sections.size, 1); assert.equal(f.list.querySelectorAll('.reply-stack').length, 1);
    card.remove(); f.messages.clear(); subject.forgetStackMessages(f.list, new Set()); arrange();
    assert.equal(state.sections.size, 0); assert.equal(f.list.querySelectorAll('.reply-stack').length, 0);
  }
});
