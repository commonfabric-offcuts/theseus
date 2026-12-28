// The page's use of the rule in tests/ui_addressed_stay_open.test.mjs, drawn by the real dossier code
// (web/reply-stacks.mjs) on the small DOM: an open dossier keeps a read message that names the reader
// whole through an arrival and inside a settled exchange, a closed dossier is drawn as it was before
// the rule, and an arrival that folds nothing in an open dossier leaves its row for earlier replies in place.
import { withReaderArchive } from './fixtures/reader_archive.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { miniDocument, Element } from './fixtures/mini_dom.mjs';
import { arrangeStacks, stackState } from '../web/reply-stacks.mjs';
const query = Element.prototype.querySelectorAll;
Element.prototype.querySelectorAll = function(selector) {
  if (selector === '*') return [...this.descendants()];
  if (selector.includes(', ')) return [...new Set(selector.split(', ').flatMap(part => this.querySelectorAll(part)))];
  const values = [...selector.matchAll(/\[data-([\w-]+)=([^\]]+)\]/g)];
  if (values.length) return this.querySelectorAll(selector.replace(/\[data-([\w-]+)=([^\]]+)\]/g, '[data-$1]')).filter(e => values.every(([, key, value]) => e.dataset[key.replace(/-([a-z])/g, (_, c) => c.toUpperCase())] === value.replace(/^"|"$/g, '')));
  const parts = selector.split(' > ');
  if (parts.length > 2) return query.call(this, parts.slice(0, 2).join(' > ')).flatMap(child => child.querySelectorAll(':scope > ' + parts.slice(2).join(' > ')));
  return query.call(this, selector);
};
Object.defineProperties(Element.prototype, {
  firstElementChild: { get() { return this.children[0] ?? null; } },
  nextElementSibling: { get() { return this.parent?.children[this.parent.children.indexOf(this) + 1] ?? null; } },
  parentElement: { get() { return this.parent; } },
  firstChild: { get() { return this.children[0] ?? null; } },
  lastChild: { get() { return this.children.at(-1) ?? null; } },
  style: { get() { return { setProperty() {}, removeProperty() {} }; } },
});
Element.prototype.hasAttribute = function(name) { return this.getAttribute(name) !== null; };
Element.prototype.contains = function(node) { return node === this || [...this.descendants()].includes(node); };

const reader = 'reader';
const message = (seq, extra = {}) => ({ id: 'm' + seq, seq, topic_id: 't', author_id: seq === 1 ? reader : 'agent-a',
  author_kind: seq === 1 ? 'human' : 'agent', body: 'Message ' + seq, reply_to: seq === 1 ? null : 'm1', acts: {}, ...extra });
const toReader = { addressees: [reader] };
// A dossier whose messages are read, drawn at a level; arrive() adds one unread message from another agent and draws again.
function dossier(count, level, over = {}) {
  const doc = miniDocument(); withReaderArchive(doc);
  const list = doc.createElement('div'); list.root = true;
  const messages = new Map(), cards = new Map(), arrivals = new Set(), fresh = new Set();
  const add = item => {
    const card = doc.createElement('button'); card.className = 'message-card'; card.dataset.id = item.id; card.dataset.seq = String(item.seq);
    const author = doc.createElement('span'); author.className = 'message-author'; author.textContent = item.author_id;
    const body = doc.createElement('span'); body.className = 'message-preview'; body.textContent = item.body;
    card.append(author, body); list.append(card); cards.set(item.id, card); messages.set(item.id, item);
  };
  for (let seq = 1; seq <= count; seq++) add(message(seq, over[seq] ?? {}));
  const draw = () => arrangeStacks(list, messages, { doc, viewer: reader, unread: item => fresh.has(item.id),
    headerUnread: item => fresh.has(item.id), arrivals, on: { unfold() {} } });
  const state = stackState(list); state.again = draw;
  state.levels.set('m1', level);
  draw();
  let next = count;
  const arrive = (author = 'agent-b') => {
    arrivals.clear();
    const item = message(++next, { author_id: author });
    add(item); arrivals.add(item.id); fresh.add(item.id);
    draw();
    return item.id;
  };
  // Each message as W (whole), f (its one-line row) or - (not shown).
  const look = () => [...cards].map(([id, card]) => id + ':' + (card.hidden || card.parent?.hidden ? '-' : card.dataset.folded === 'true' ? 'f' : 'W')).join(' ');
  const shown = id => { const card = cards.get(id); return !(card.hidden || card.parent?.hidden); };
  const rows = selector => list.querySelectorAll(selector).filter(node => !node.hidden);
  return { state, messages, draw, arrive, look, shown, rows };
}
const tells = { 3: toReader, 4: toReader, 5: toReader, 6: toReader, 7: toReader, 8: toReader };

test('open: read messages that name the reader stay shown through an arrival, and the rest go into the Record', () => {
  const page = dossier(12, 'open', tells);
  page.arrive();
  for (const seq of [3, 4, 5, 6, 7, 8]) assert.equal(page.shown('m' + seq), true, 'm' + seq + ' names the reader: ' + page.look());
  const record = [...page.state.arrivalFolds.get('m1').ids];
  assert.deepEqual(record.filter(id => tells[id.slice(1)]), [], 'none of them is in the Record');
  assert.ok(record.includes('m9') && record.includes('m10'), 'ordinary read messages are: ' + record);
});
test('open, control: the same messages to everyone go into the Record as before', () => {
  const page = dossier(12, 'open');
  page.arrive();
  const record = [...page.state.arrivalFolds.get('m1').ids];
  for (const seq of [3, 4, 5, 6, 7, 8]) assert.ok(record.includes('m' + seq), 'm' + seq + ': ' + record);
});
test('open: the reader\'s own fold releases a message that names them', () => {
  const page = dossier(12, 'open', { ...tells, 5: { ...toReader, acts: { folded: true } } });
  page.arrive();
  assert.ok([...page.state.arrivalFolds.get('m1').ids].includes('m5'));
  assert.equal(page.shown('m6'), true);
});
test('closed: a dossier with messages that name the reader is drawn exactly as one without, before and after an arrival', () => {
  const named = dossier(12, 'folded', tells), plain = dossier(12, 'folded');
  assert.equal(named.look(), plain.look());
  named.arrive(); plain.arrive();
  assert.equal(named.look(), plain.look());
  assert.deepEqual([...named.state.arrivalFolds.get('m1').ids], [...plain.state.arrivalFolds.get('m1').ids]);
  named.arrive(); plain.arrive();
  assert.equal(named.look(), plain.look());
});
test('open: an arrival that folds nothing leaves the dossier as drawn, with its run row and no empty Record', () => {
  // The first message is the reader's; m2 and m3 are read replies from two agents, so each is its author's newest read card.
  const page = dossier(3, 'open', { 3: { author_id: 'agent-c' } });
  assert.equal(page.state.openRuns.has('m1'), true, 'the open dossier is drawn by its run view');
  const before = page.look();
  const arrived = page.arrive('agent-d');
  assert.equal(page.state.arrivalFolds.has('m1'), false, 'no Record is made of nothing');
  assert.equal(page.state.openRuns.has('m1'), true, 'the run view, which holds the row for earlier replies, is still drawing it');
  assert.equal(page.look(), before + ' ' + arrived + ':W');
});
test('open: a later arrival that does fold something still makes its Record', () => {
  const page = dossier(3, 'open', { 3: { author_id: 'agent-c' } });
  page.arrive('agent-d');
  page.arrive('agent-e'); page.arrive('agent-f');
  assert.equal(page.state.arrivalFolds.has('m1'), true);
  assert.ok(page.state.arrivalFolds.get('m1').ids.size > 0);
});
test('closed: an arrival that folds nothing is drawn as it was before this change', () => {
  const page = dossier(3, 'folded', { 3: { author_id: 'agent-c' } });
  page.arrive('agent-d');
  assert.equal(page.state.arrivalFolds.has('m1'), true, 'the closed level keeps its empty Record, as on Release 1229');
  assert.equal(page.shown('m3'), true, 'the card that was showing still shows: ' + page.look());
});

// A dossier with named exchanges is drawn by exchange: a settled one shows as one row and hides its messages, a star excepted.
const exchange = (id, state, first, last) => ({ id, labelled: true, state, label: 'Exchange ' + id, first_seq: first, last_seq: last });
const byExchange = (level, over = {}) => dossier(6, level, {
  2: { exchange: 'Access', dossier_exchange: exchange('m2', 'settled', 2, 3), ...over[2] },
  3: { dossier_exchange: exchange('m2', 'settled', 2, 3) },
  4: { exchange: 'Supplies', dossier_exchange: exchange('m4', 'settled', 4, 4) },
  5: { exchange: 'Schedule', dossier_exchange: exchange('m5', 'open', 5, 6) },
  6: { dossier_exchange: exchange('m5', 'open', 5, 6) },
});
test('open: inside a settled exchange a message that names the reader stays shown, and its neighbour does not', () => {
  const page = byExchange('open', { 2: toReader });
  assert.equal(page.rows('.stack-exchange-toggle').length, 3, 'the dossier is drawn by its three exchanges');
  assert.equal(page.shown('m2'), true, page.look());
  assert.equal(page.shown('m3'), false, 'an ordinary message in the settled exchange stays put away');
  assert.equal(page.shown('m4'), false);
  assert.equal(page.shown('m5'), true, 'control: the open exchange shows its messages');
});
test('open, controls: to everyone, or folded by the reader, it is put away with its settled exchange', () => {
  assert.equal(byExchange('open').shown('m2'), false);
  assert.equal(byExchange('open', { 2: { addressees: ['agent-b'] } }).shown('m2'), false);
  assert.equal(byExchange('open', { 2: { ...toReader, acts: { folded: true } } }).shown('m2'), false);
  assert.equal(byExchange('open', { 2: { acts: { starred: true } } }).shown('m2'), true, 'a star stays, as before');
});
test('closed: a dossier with exchanges is drawn the same with and without a message that names the reader', () => {
  assert.equal(byExchange('folded', { 2: toReader }).look(), byExchange('folded').look());
});
