// The page's use of the rule in tests/ui_addressed_stay_open.test.mjs, drawn by the real dossier code
// (web/reply-stacks.mjs) on the small DOM. In a feed dossier drawn open, a read message that names the
// reader is drawn whole: in the folded runs, under a folded exchange's row and beside the arrival Record.
// A closed dossier, the center view and the dossiers beside it, a page without a viewer or without
// headerUnread, and a dossier in which no message stays are drawn as the release draws them; the cases
// marked "as in the release" pin that, most of them against a dossier of the same shape whose messages
// name no one. The page's arrival path reads layout; the cases under "The page's own arrival path" run
// its functions' own text, cut from web/app.mjs, over a synthetic layout, as no browser is run here.
import { withReaderArchive } from './fixtures/reader_archive.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { miniDocument, Element } from './fixtures/mini_dom.mjs';
import { arrangeStacks, drawn, entries, setLevel, stackState, setMessagePins } from '../web/reply-stacks.mjs';
import { captureRecordFolds, recordFoldAnchor } from '../web/fold-motion.mjs';
import { messagePinned } from '../web/stack-order.mjs';
import { readNamedMessagePages } from '../web/named-message-reads.mjs';
import { StackFeed } from '../web/stack-feed.mjs';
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
  ownerDocument: { get() { return this.document; } },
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
// A dossier whose messages are read, drawn at a level (null: the page's own default, open).
// options: more of what the page hands arrangeStacks (the center view, its hooks, another viewer). The
// page reads them again at every draw, so a case may change them between draws.
function dossier(count, level, over = {}, options = {}) {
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
    headerUnread: item => fresh.has(item.id), arrivals: arrivals.size ? arrivals : null, on: { unfold() {} }, ...options });
  const state = stackState(list); state.again = draw;
  if (level) state.levels.set('m1', level);
  draw();
  let next = count;
  // Each of batch arrives in the same paint: { author, extra, isNew }. isNew false: Core does not count it
  // unread for this reader, as it does not a reply between agents. Every arrival is read once drawn.
  const arriveMany = batch => {
    arrivals.clear();
    const ids = batch.map(({ author = 'agent-b', extra = {}, isNew = true }) => {
      const item = message(++next, { author_id: author, ...extra });
      add(item); arrivals.add(item.id); if (isNew) fresh.add(item.id);
      return item.id;
    });
    draw(); arrivals.clear();
    for (const id of ids) fresh.delete(id);
    return ids;
  };
  const arrive = (author = 'agent-b', extra = {}) => arriveMany([{ author, extra }])[0];
  const receiveOwnReply = () => {
    // A local send receipt redraws the stack without an incoming arrival.
    const sent = message(++next, { author_id: reader, author_kind: 'human' });
    add(sent);
    draw();
    return sent.id;
  };
  const stack = (id = 'm1') => state.stacks.find(each => each.id === id);
  const setTo = to => { setLevel(state, stack(), to); draw(); };
  // Each message as W (whole), f (its one-line row) or - (not shown).
  const look = () => [...cards].map(([id, card]) => id + ':' + (card.hidden || card.parent?.hidden ? '-' : card.dataset.folded === 'true' ? 'f' : 'W')).join(' ');
  const shown = id => { const card = cards.get(id); return !(card.hidden || card.parent?.hidden); };
  const rows = selector => list.querySelectorAll(selector).filter(node => !node.hidden);
  // The Record row's words, null without one; and whether the plain Show earlier replies button is drawn.
  const recordRow = () => rows('.stack-record-toggle')[0]?.getAttribute('aria-label') ?? null;
  const earlierOffered = () => rows('.stack-earlier').some(node => node.text.trim() === 'Show earlier replies');
  const numeric = (a, b) => a.slice(1) - b.slice(1);
  const hidden = () => [...state.arrivalFolds.get('m1')?.ids ?? []].sort(numeric).join(' ');
  const archive = () => [...state.arrivalFolds.get('m1')?.archive ?? []].sort(numeric).join(' ');
  // The dossier's visible lines, top to bottom as they sit in the page: a message by its id ("(f)" as its
  // one-line row), the Record row by its label, a run row by its count, any other row by its words.
  const lines = (id = 'm1') => {
    const out = [];
    const walk = node => {
      for (const child of node.children) {
        if (typeof child !== 'object' || child.hidden) continue;
        const names = child.className.split(' ');
        if (child.dataset.id && child.dataset.seq) out.push(child.dataset.id + (child.dataset.folded === 'true' ? '(f)' : ''));
        else if (names.includes('stack-record-toggle')) out.push(`[${child.getAttribute('aria-label')}]`);
        else if (names.includes('stack-run')) out.push(`[${child.children[0].text}]`);
        else if (names.includes('stack-earlier') || names.includes('stack-exchange-toggle')) out.push(`[${child.text.trim()}]`);
        else walk(child);
      }
    };
    walk(state.sections.get(id));
    return out.join(' ');
  };
  // What the feed would do with this dossier after a reply sent from card id: the dossier's id to fold
  // it, null to leave it open (web/stack-feed.mjs).
  const afterSend = (id = 'm3') => StackFeed.prototype.dossierToFoldAfterSend.call(
    { list, state, stackFor: () => stack(), openedThisVisit: null }, cards.get(id).children[0]);
  return { state, messages, cards, list, draw, arrive, arriveMany, receiveOwnReply, setTo, stack, look, shown, rows, recordRow, earlierOffered, hidden, archive, lines, afterSend };
}
const tells = { 3: toReader, 4: toReader, 5: toReader, 6: toReader, 7: toReader, 8: toReader };
const plainClosed = 'm1:W m2:- m3:- m4:- m5:- m6:- m7:- m8:- m9:- m10:- m11:- m12:W m13:W';
const openWithTells = 'm1:W m2:- m3:W m4:W m5:W m6:W m7:W m8:W m9:- m10:- m11:- m12:W';

test('the first own receipt cancels the pending Cards fold and a closed dossier stays closed', () => {
  const open = dossier(12, 'open');
  assert.equal(open.afterSend(), 'm1', 'a fold is possible before the first receipt');
  for (let pass = 0; pass < 2; pass++) {
    const id = open.receiveOwnReply();
    assert.equal(open.afterSend(id), null, 'foldAfterSend rechecks the sent entry');
    assert.equal(open.shown(id), true);
    assert.notEqual(open.cards.get(id).dataset.folded, 'true');
    assert.equal(open.state.arrivalFolds.has('m1'), false);
  }
  const closed = dossier(12, 'folded', { 3: { author_id: reader, author_kind: 'human' } });
  for (let pass = 0; pass < 2; pass++) {
    const id = closed.receiveOwnReply();
    assert.equal(closed.afterSend(id), null);
    assert.equal(closed.state.levels.get('m1'), 'folded');
    assert.equal(closed.shown('m3'), false);
    assert.equal(closed.shown(id), true);
  }
});

test('Fold through releases earlier own replies but leaves a later one whole in Cards and Chat', () => {
  const own = { author_id: reader, author_kind: 'human' };
  for (const view of ['cards', 'chat']) {
    const page = dossier(20, 'open', { 2: own, 4: own, 6: own });
    page.state.savedLevels.set('m1', { view, level: 'open' });
    page.draw();
    const feed = {
      list: page.list, state: page.state, messages: () => page.messages, undos: [],
      actsOf: id => page.messages.get(id).acts, remember() {}, settled() {}, say() {},
      act(kind, item, args, shown, { committed }) {
        assert.equal(kind, 'message.fold_through');
        const folds = shown.map(([id, acts]) => {
          Object.assign(page.messages.get(id).acts, acts);
          return { message_id: id };
        });
        committed({ folds });
      },
      cardAct: () => page.draw(),
    };
    for (const id of ['m2', 'm4', 'm6']) assert.ok(drawn(page.list, id));
    StackFeed.prototype.foldThrough.call(feed, page.stack(), page.messages.get('m4'));
    for (const id of ['m2', 'm4']) {
      assert.equal(page.messages.get(id).acts.folded, true);
      assert.ok(!drawn(page.list, id) || page.cards.get(id).dataset.folded === 'true');
    }
    assert.ok(drawn(page.list, 'm6'));
    assert.notEqual(page.cards.get('m6').dataset.folded, 'true');
  }
});

test('16 own replies stay whole across arrivals and Cards/Chat switches without taking over the recent tail', () => {
  const ids = Array.from({ length: 16 }, (_, i) => 2 + i * 2);
  const own = Object.fromEntries(ids.map(n => [n, { author_id: reader, author_kind: 'human' }]));
  const page = dossier(40, 'open', own);
  const latest = Array.from({ length: 7 }, (_, i) => 'm' + (34 + i));
  const visible = () => [...page.messages.keys()].slice(1).filter(id => drawn(page.list, id));
  const check = () => {
    for (const n of ids) {
      const id = 'm' + n;
      assert.ok(drawn(page.list, id), id);
      assert.notEqual(page.cards.get(id).dataset.folded, 'true', id);
    }
    assert.equal(page.afterSend('m2'), null);
  };
  check();
  for (let pass = 0; pass < 2; pass++) {
    page.state.savedLevels.set('m1', { view: 'chat', level: 'open' });
    page.draw();
    check();
    assert.deepEqual(visible(), [...ids.map(n => 'm' + n), ...latest]);
    const incoming = page.arrive();
    latest.push(incoming);
    check();
    page.state.savedLevels.set('m1', { view: 'cards', level: 'open' });
    page.draw();
    check();
    latest.shift();
  }
});

test('switching between Chat and Cards preserves the Chat tail and the addressed replies in the arrival Record', () => {
  const page = dossier(12, 'open', tells);
  const change = view => {
    page.state.savedLevels.set('m1', { view, level: 'open' });
    page.draw();
    assert.equal(page.state.sections.get('m1').dataset.view, view);
  };
  const visible = () => {
    const replies = [...page.messages.keys()].slice(1);
    assert.deepEqual(replies.filter(id => drawn(page.list, id)), replies.filter(page.shown));
    return replies.filter(page.shown);
  };
  change('chat');
  const tail = ['m6', 'm7', 'm8', 'm9', 'm10', 'm11', 'm12'];
  assert.deepEqual(visible(), tail);
  page.arrive();
  assert.equal(page.recordRow(), null);
  assert.deepEqual(visible(), [...tail, 'm13']);
  for (let pass = 0; pass < 2; pass++) {
    change('cards');
    assert.equal(page.recordRow(), '4 earlier messages');
    assert.equal(page.look(), openWithTells + ' m13:W');
    assert.deepEqual(visible(), ['m3', 'm4', 'm5', 'm6', 'm7', 'm8', 'm12', 'm13']);
    change('chat');
    assert.equal(page.recordRow(), null);
    assert.deepEqual(visible(), [...tail.slice(1), 'm13']);
    page.rows('.stack-earlier')[0].onclick();
    assert.deepEqual(visible(), [...page.messages.keys()].slice(1));
  }
});

test('open: read messages that name the reader stay shown through an arrival, and the Record hides and counts the rest', () => {
  const page = dossier(12, 'open', tells);
  assert.equal(page.look(), openWithTells, 'before the arrival, by the dossier\'s runs');
  page.arrive();
  assert.equal(page.look(), openWithTells + ' m13:W');
  assert.equal(page.hidden(), 'm2 m9 m10 m11');
  assert.equal(page.recordRow(), '4 earlier messages');
});
test('open, control: the same messages to everyone, or to someone else, go into the Record as before', () => {
  for (const to of [{}, { addressees: ['agent-z'] }]) {
    const page = dossier(12, 'open', Object.fromEntries(Object.keys(tells).map(seq => [seq, to])));
    page.arrive();
    assert.equal(page.look(), plainClosed);
    assert.equal(page.recordRow(), '10 earlier messages');
  }
});
test('open: the archive under the Record is the release\'s, with or without messages that name the reader', () => {
  const named = dossier(12, 'open', tells), plain = dossier(12, 'open');
  named.arrive(); plain.arrive();
  assert.equal(named.archive(), plain.archive());
  assert.equal(named.archive().split(' ').length, 10);
});
test('open: the reader\'s own fold files a message that names them, at an arrival and at once; unfolding brings it back', () => {
  const before = dossier(12, 'open', { ...tells, 5: { ...toReader, acts: { folded: true } } });
  before.arrive();
  assert.equal(before.hidden(), 'm2 m5 m9 m10 m11');
  assert.equal(before.shown('m6'), true);
  const page = dossier(12, 'open', tells);
  page.arrive();
  page.messages.get('m5').acts = { folded: true }; page.draw();
  assert.equal(page.hidden(), 'm2 m5 m9 m10 m11');
  assert.equal(page.recordRow(), '5 earlier messages');
  page.messages.get('m5').acts = {}; page.draw();
  assert.equal(page.hidden(), 'm2 m9 m10 m11');
  assert.equal(page.shown('m5'), true);
});
test('open: a message that names the reader and was withdrawn, or the reader\'s own, is filed as before', () => {
  // The reader has folded their own reply. Arrival must still file it.
  const page = dossier(12, 'open', { ...tells, 4: { ...toReader, withdrawal: { note: 'Question withdrawn' } }, 6: { ...toReader, author_id: reader, author_kind: 'human', acts: { folded: true } } });
  page.arrive();
  assert.equal(page.shown('m4'), false);
  assert.equal(page.shown('m6'), false);
  assert.equal(page.shown('m5'), true);
});
test('open: a withdrawn message is filed while the reader’s own reply stays whole', () => {
  const page = dossier(12, 'open', { ...tells, 4: { ...toReader, withdrawal: { note: 'Question withdrawn' } }, 6: { ...toReader, author_id: reader, author_kind: 'human' } });
  page.arrive();
  assert.equal(page.shown('m4'), false);
  assert.equal(page.shown('m6'), true);
  assert.equal(page.cards.get('m6').dataset.folded === 'true', false);
  assert.equal(page.shown('m5'), true);
});
test('open, by its runs: the rule is asked at each draw, and the dossier\'s stored kept set is the release\'s', () => {
  const named = dossier(12, 'open', tells), plain = dossier(12, 'open');
  assert.equal(named.look(), openWithTells);
  assert.deepEqual([...named.state.openRuns.get('m1').kept].sort(), [...plain.state.openRuns.get('m1').kept].sort());
  assert.deepEqual([...named.state.openRuns.get('m1').kept].sort(), ['m1', 'm12']);
});
test('open, by its runs: a message the reader folds is put away at once, as the release draws a read message', () => {
  const page = dossier(12, 'open', tells);
  page.messages.get('m5').acts = { folded: true }; page.draw();
  assert.equal(page.look(), 'm1:W m2:- m3:W m4:W m5:- m6:W m7:W m8:W m9:- m10:- m11:- m12:W');
  assert.equal(page.lines(), 'm1 [··· 1 reply] m3 m4 [··· 1 reply] m6 m7 m8 [··· 3 replies] m12');
  page.messages.get('m5').acts = {}; page.draw();
  assert.equal(page.look(), openWithTells);
});

// A closed dossier is drawn as the release draws it: the messages that name the reader wait inside.
test('closed: a dossier with messages that name the reader is drawn exactly as one without, before and after an arrival', () => {
  const named = dossier(12, 'folded', tells), plain = dossier(12, 'folded');
  assert.equal(named.look(), plain.look());
  named.arrive(); plain.arrive();
  assert.equal(named.look(), plain.look());
  assert.equal(named.hidden(), plain.hidden());
  assert.equal(named.recordRow(), plain.recordRow());
  named.arrive(); plain.arrive();
  assert.equal(named.look(), plain.look());
});
// The Record follows the level the dossier is drawn at now, whatever it was when the arrival came.
test('closed, then opened: the Record made while closed gives up the messages that name the reader, and takes them back when closed', () => {
  const page = dossier(12, 'folded', tells);
  page.arrive();
  assert.equal(page.look(), plainClosed);
  assert.equal(page.recordRow(), 'Record · 10');
  page.setTo('open');
  assert.equal(page.look(), openWithTells + ' m13:W');
  assert.equal(page.recordRow(), '4 earlier messages');
  page.setTo('folded');
  assert.equal(page.look(), plainClosed);
  assert.equal(page.recordRow(), 'Record · 10');
});
test('open, then closed: the dossier is drawn exactly as one without such messages, and so is its next arrival', () => {
  const named = dossier(12, 'open', tells), plain = dossier(12, 'open');
  named.arrive(); plain.arrive();
  named.setTo('folded'); plain.setTo('folded');
  assert.equal(named.look(), plainClosed);
  assert.equal(named.look(), plain.look());
  assert.equal(named.recordRow(), plain.recordRow());
  named.arrive('agent-c'); plain.arrive('agent-c');
  assert.equal(named.look(), plainClosed + ' m14:W');
  assert.equal(named.look(), plain.look());
  assert.equal(named.hidden(), plain.hidden());
});
// The release takes a card that is held, starred or opened by a link out of the Record for good.
// A card that names the reader is no exception, though it was drawn whole when the reader took hold of it.
for (const [how, take, letGo] of [
  ['held', hold => { hold.id = 'm5'; }, hold => { hold.id = null; }],
  ['starred', (hold, page) => { page.messages.get('m5').acts = { starred: true }; }, (hold, page) => { page.messages.get('m5').acts = {}; }],
]) test(`open, then closed: a card that names the reader and was ${how} and let go is drawn closed as in the release`, () => {
  const run = over => {
    const hold = { id: null };
    const page = dossier(12, 'open', over, { on: { unfold() {}, heldReply: () => hold.id } });
    page.arrive();
    take(hold, page); page.draw();
    letGo(hold, page); page.draw();
    page.setTo('folded');
    return page;
  };
  const named = run(tells), plain = run({});
  assert.equal(named.look(), 'm1:W m2:- m3:- m4:- m5:W m6:- m7:- m8:- m9:- m10:- m11:- m12:W m13:W');
  assert.equal(named.recordRow(), 'Record · 9');
  assert.equal(named.look(), plain.look());
  assert.equal(named.recordRow(), plain.recordRow());
  assert.equal(named.archive(), plain.archive());
});

// The first message is the reader's; m2 and m3 are read replies from two agents, so each is its author's newest read card.
const small = (over = {}, level = 'open') => dossier(3, level, { 3: { author_id: 'agent-c' }, ...over });
const smallTells = { 2: toReader, 3: { ...toReader, author_id: 'agent-c' } };
const between = (author, to) => ({ author, isNew: false, extra: { addressees: [to] } });
test('open: an arrival that folds nothing leaves an empty Record and every card whole, as in the release', () => {
  const page = small();
  assert.equal(page.look(), 'm1:W m2:- m3:W', 'before, the run view folds the read reply into a run');
  page.arrive('agent-d');
  assert.equal(page.state.arrivalFolds.has('m1'), true);
  assert.equal(page.hidden(), '');
  assert.equal(page.recordRow(), null);
  assert.equal(page.look(), 'm1:W m2:W m3:W m4:W');
});
test('open: an arrival that folds nothing is drawn the same beside messages that name the reader', () => {
  const named = small(smallTells), plain = small();
  named.arrive('agent-d'); plain.arrive('agent-d');
  assert.equal(named.state.arrivalFolds.has('m1'), true);
  assert.equal(named.look(), plain.look());
  assert.equal(named.lines(), plain.lines());
  named.setTo('folded'); plain.setTo('folded');
  assert.equal(named.lines(), plain.lines());
});
test('open: two arrivals in one paint that are not New to the reader are both drawn whole, as in the release', () => {
  const page = small();
  page.arriveMany([{ author: 'agent-a', isNew: false }, { author: 'agent-c', isNew: false }]);
  assert.equal(page.look(), 'm1:W m2:W m3:W m4:W m5:W');
  assert.equal(page.rows('.stack-run').length, 0);
});
// Ruling b. In the release this arrival files m2 and m3. Here both stay, so its fold would hide nothing:
// it makes no Record, the dossier keeps its runs, and closed it shows what a dossier with no Record shows.
test('open: an arrival that would file only messages that name the reader makes no Record, open or closed', () => {
  const named = small(smallTells), plain = small();
  named.arriveMany([between('agent-a', 'agent-c'), between('agent-c', 'agent-a')]);
  plain.arriveMany([between('agent-a', 'agent-c'), between('agent-c', 'agent-a')]);
  assert.equal(plain.look(), 'm1:W m2:- m3:- m4:W m5:W', 'control: the release files the two read replies');
  assert.equal(plain.recordRow(), '2 earlier messages');
  assert.equal(named.state.arrivalFolds.has('m1'), false);
  assert.equal(named.recordRow(), null);
  assert.equal(named.lines(), 'm1 m2 m3 [··· 1 reply] m5', 'the dossier is still drawn by its runs');
  named.messages.get('m2').acts = { folded: true }; named.draw();
  assert.equal(named.recordRow(), null, 'the reader\'s fold makes no Record row either');
  assert.equal(named.lines(), 'm1 [··· 1 reply] m3 [··· 1 reply] m5', 'the folded message joins a run, as a read message does');
  named.setTo('folded');
  assert.equal(named.recordRow(), null);
  assert.equal(named.look(), 'm1:W m2:- m3:- m4:- m5:W', 'closed: the first and the newest message only');
  named.setTo('open');
  assert.equal(named.lines(), 'm1 [··· 1 reply] m3 [··· 1 reply] m5');
});
test('open: a later arrival with a card to file makes the Record as the release does', () => {
  const page = small(smallTells);
  page.arriveMany([between('agent-a', 'agent-c'), between('agent-c', 'agent-a')]);
  assert.equal(page.state.arrivalFolds.has('m1'), false);
  page.arrive('agent-a');
  assert.equal(page.state.arrivalFolds.has('m1'), false, 'm4 is agent-a\'s newest read card: still only m2 and m3 to file');
  page.arrive('agent-a');
  assert.equal(page.state.arrivalFolds.has('m1'), true);
  assert.equal(page.hidden(), 'm4', 'the read reply between agents is filed; m2 and m3 are archived and drawn whole');
  assert.equal(page.archive(), 'm2 m3 m4');
  assert.equal(page.recordRow(), '1 earlier message');
  page.setTo('folded');
  assert.equal(page.recordRow(), 'Record · 3');
});
test('open: where the dossier already has a Record, an arrival that files only messages that name the reader brings it up to date', () => {
  // m2 is agent-a's newest read card until the read tell m4 takes its place and m2 is filed.
  const named = small({ 2: toReader }), plain = small({});
  for (const page of [named, plain]) {
    page.arrive('agent-a', toReader);
    assert.equal(page.archive(), '', 'the first arrival folds nothing: an empty Record, as in the release');
    page.arrive('agent-d');
  }
  assert.equal(named.archive(), plain.archive());
  assert.equal(named.archive(), 'm2');
  assert.equal(named.look(), 'm1:W m2:W m3:W m4:W m5:W', 'no card the release shows is hidden, and m2 stays');
  assert.equal(named.recordRow(), null);
  named.setTo('folded'); plain.setTo('folded');
  assert.equal(named.lines(), plain.lines());
  assert.equal(named.recordRow(), 'Record · 1');
});
test('closed: an arrival that folds nothing is drawn as in the release', () => {
  const page = small({}, 'folded');
  page.arrive('agent-d');
  assert.equal(page.state.arrivalFolds.has('m1'), true);
  assert.equal(page.shown('m3'), true, 'the card that was showing still shows: ' + page.look());
});

// Ruling a. The feed folds an open dossier after a send unless an arrival has given it a Record
// (web/stack-feed.mjs, dossierToFoldAfterSend). A dossier that holds a message that names the reader is
// left open whatever became of its arrivals.
test('a reply sent from a dossier in which no message stays is handled as in the release', () => {
  const page = small();
  assert.equal(page.afterSend(), 'm1', 'before any arrival the send folds it');
  page.arrive('agent-d');
  assert.equal(page.state.arrivalFolds.has('m1'), true);
  assert.equal(page.afterSend(), null);
  const other = dossier(12, 'open', { 5: { addressees: ['agent-z'] }, 6: { ...toReader, acts: { folded: true } }, 7: { ...toReader, author_id: reader, author_kind: 'human' } });
  assert.equal(other.afterSend(), null, 'the reader’s own reply keeps the dossier open');
  other.messages.get('m7').acts.folded = true;
  other.draw();
  assert.equal(other.afterSend(), 'm1', 'all protected replies are now personally folded');
});
test('a reply sent from an open dossier that holds a message that names the reader never folds it', () => {
  const page = small(smallTells);
  assert.equal(page.afterSend(), null, 'before any arrival');
  page.arriveMany([between('agent-a', 'agent-c'), between('agent-c', 'agent-a')]);
  assert.equal(page.state.arrivalFolds.has('m1'), false, 'the arrival made no Record');
  assert.equal(page.afterSend(), null, 'after an arrival that made no Record');
  const long = dossier(12, 'open', tells);
  assert.equal(long.afterSend('m5'), null);
  long.arrive();
  assert.equal(long.afterSend('m5'), null);
});
test('a send folds no dossier that the release would leave open: an arrival that came while a message stayed counts as the release\'s Record does', () => {
  const named = small(smallTells), plain = small();
  for (const page of [named, plain]) {
    page.arriveMany([between('agent-a', 'agent-c'), between('agent-c', 'agent-a')]);
    for (const id of ['m2', 'm3']) page.messages.get(id).acts = { folded: true };
    page.draw();
  }
  assert.equal(plain.afterSend(), null, 'control: the release left it open for its Record');
  assert.equal(named.state.arrivalFolds.has('m1'), false);
  assert.equal(named.afterSend(), null, 'no message stays any more, and the dossier is still left open');
});
test('once the reader has folded every message that named them and no arrival came meanwhile, a send is the release\'s again', () => {
  const page = small(smallTells);
  for (const id of ['m2', 'm3']) page.messages.get(id).acts = { folded: true };
  page.draw();
  assert.equal(page.afterSend(), 'm1');
});

// Ruling c. A dossier with earlier replies to load offers them, drawn by its runs, in its first row:
// "··· earlier replies". The Record offers them behind its own row, as a plain button once it is opened.
const agent = { ...toReader, author_id: 'agent', author_kind: 'agent' };
const more = { on: { unfold() {}, earlierReplies: () => ({ load() {} }) } };
test('open: an arrival that files only messages that name the reader leaves the earlier-replies row as it was', () => {
  const page = dossier(3, 'open', { 2: toReader, 3: toReader }, more);
  assert.equal(page.lines(), 'm1 [··· earlier replies] m2 m3');
  page.arrive();
  assert.equal(page.lines(), 'm1 [··· earlier replies] m2 m3 m4');
  assert.equal(page.earlierOffered(), false, 'no plain Show earlier replies button takes the row\'s place');
  page.arrive();
  assert.equal(page.lines(), 'm1 [··· earlier replies] m2 m3 m4 m5');
  assert.equal(page.earlierOffered(), false);
});
test('open: a Record that hides nothing because its cards name the reader offers earlier replies in the run row\'s words', () => {
  let loads = 0;
  const page = dossier(5, 'folded', { 2: agent, 3: agent, 4: agent, 5: agent }, { on: { unfold() {}, earlierReplies: () => ({ load() { loads += 1; } }) } });
  page.arrive('agent', toReader);
  assert.equal(page.recordRow(), 'Record · 3');
  assert.equal(page.earlierOffered(), false, 'closed, as in the release');
  page.setTo('open');
  assert.equal(page.recordRow(), null);
  assert.equal(page.lines(), 'm1 [··· earlier replies] m2 m3 m4 m5 m6');
  assert.equal(page.earlierOffered(), false, 'never the plain button outside an opened Record');
  page.rows('.stack-run')[0].onclick({});
  assert.equal(loads, 1, 'pressed, the row loads earlier replies');
  assert.equal(page.lines(), 'm1 [··· earlier replies] m2 m3 m4 m5 m6', 'and stays a row');
  page.arrive('agent', toReader);
  assert.equal(page.lines(), 'm1 [··· earlier replies] m2 m3 m4 m5 m6 m7', 'a later arrival keeps the way to earlier replies');
  page.setTo('folded');
  assert.equal(page.recordRow(), 'Record · 4');
  assert.equal(page.earlierOffered(), false);
  assert.equal(page.rows('.stack-run').length, 0);
});
test('open: while the Record still hides a card, earlier replies stay behind its row', () => {
  // m3 and m4 are to everyone from one author: m4 is that author's newest read card, m3 is filed.
  const page = dossier(6, 'open', { 2: agent, 5: agent, 6: agent }, more);
  page.arrive('agent', toReader);
  assert.equal(page.hidden(), 'm3');
  assert.equal(page.recordRow(), '1 earlier message');
  assert.equal(page.earlierOffered(), false);
  assert.equal(page.rows('.stack-run').length, 0);
  page.rows('.stack-record-toggle')[0].onclick();
  assert.equal(page.earlierOffered(), true);
  assert.equal(page.rows('.stack-run').length, 0);
});
test('unfolding the last filed tell replaces the opened Record with one earlier-replies row', () => {
  const page = dossier(5, 'open', { 2: { ...agent, acts: { folded: true } }, 3: agent, 4: agent, 5: agent }, more);
  page.arrive('agent', toReader);
  for (let pass = 0; pass < 2; pass++) {
    assert.equal(page.recordRow(), '1 earlier message');
    page.rows('.stack-record-toggle')[0].onclick();
    assert.equal(page.earlierOffered(), true);
    page.messages.get('m2').acts = {};
    page.draw();
    assert.equal(page.recordRow(), null);
    assert.equal(page.rows('.stack-run').length, 1);
    assert.equal(page.earlierOffered(), false);
    page.messages.get('m2').acts = { folded: true };
    page.draw();
  }
});
test('the earlier-replies row survives starring and unstarring the last lifted reply until paging ends', () => {
  let loads = 0, morePages = true;
  const page = dossier(3, 'folded', { 2: agent, 3: agent }, { on: {
    unfold() {}, earlierReplies: () => morePages ? { load() { loads++; } } : null,
  } });
  page.arrive('agent');
  page.setTo('open');
  assert.equal(page.archive(), 'm2');
  const lines = 'm1 [··· earlier replies] m2 m3 m4';
  assert.equal(page.lines(), lines);
  for (const starred of [true, false]) {
    page.messages.get('m2').acts = { starred };
    page.draw();
    assert.equal(page.archive(), '', 'a star takes the reply out of the archive for good');
    assert.equal(page.lines(), lines);
    assert.equal(page.earlierOffered(), false);
    page.rows('.stack-run')[0].onclick({});
    assert.equal(page.lines(), lines);
    page.setTo('folded');
    assert.equal(page.rows('.stack-run').length, 0);
    page.setTo('open');
    assert.equal(page.lines(), lines);
  }
  assert.equal(loads, 2);
  morePages = false;
  page.draw();
  assert.equal(page.lines(), 'm1 m2 m3 m4');
});
for (const level of ['folded', 'open']) test('a later empty fold preserves earlier replies after a star, initially ' + level, () => {
  const page = dossier(3, level, { 2: agent, 3: agent }, more);
  page.arrive('other');
  if (level === 'folded') page.setTo('open');
  assert.equal(page.lines(), 'm1 [··· earlier replies] m2 m3 m4');
  page.messages.get('m2').acts = { starred: true };
  page.draw();
  page.arrive('third');
  assert.equal(page.archive(), '', 'each author has only a recent or starred reply');
  assert.equal(page.lines(), 'm1 [··· earlier replies] m2 m3 m4 m5');
  page.messages.get('m2').acts = {};
  page.draw();
  assert.equal(page.lines(), 'm1 [··· earlier replies] m2 m3 m4 m5');
});
for (const named of [false, true]) test('open, control: a Record that is empty in the release too gains no offer, addressed ' + named, () => {
  const page = dossier(3, 'open', { 2: named ? toReader : {}, 3: { author_id: 'agent-c' } }, more);
  page.arrive('agent-d');
  assert.equal(page.hidden(), '');
  assert.equal(page.recordRow(), null);
  assert.equal(page.earlierOffered(), false);
  assert.equal(page.rows('.stack-run').length, 0);
});

// Ruling d. Opened, the Record lists its cards in the dossier's order; a message that names the reader
// sits whole in its own place among them.
const inOrder = page => page.lines().replace(/\[[^\]]*\]/g, '').split(' ').filter(part => /^m\d+(\(f\))?$/.test(part)).map(part => part.replace('(f)', '')).join(' ');
test('open: the opened Record lists the messages that name the reader whole in their places, never after later replies', () => {
  const page = dossier(12, 'open', tells);
  page.arrive();
  assert.equal(page.lines(), '[4 earlier messages] m1 m3 m4 m5 m6 m7 m8 m12 m13');
  page.rows('.stack-record-toggle')[0].onclick();
  assert.equal(page.lines(), '[4 earlier messages] m1 m2(f) m3 m4 m5 m6 m7 m8 m9(f) m10(f) m11(f) m12 m13');
  page.rows('.stack-record-toggle')[0].onclick();
  assert.equal(page.lines(), '[4 earlier messages] m1 m3 m4 m5 m6 m7 m8 m12 m13');
});
test('open: two messages that name the reader among many sit in their own places once the Record is opened', () => {
  const named = dossier(21, 'open', { 5: toReader, 10: toReader }), plain = dossier(21, 'open');
  named.arrive(); plain.arrive();
  assert.equal(named.recordRow(), '17 earlier messages');
  assert.equal(plain.recordRow(), '19 earlier messages');
  named.rows('.stack-record-toggle')[0].onclick(); plain.rows('.stack-record-toggle')[0].onclick();
  assert.equal(inOrder(named), inOrder(plain), 'the same order as the release lists them');
  assert.equal(inOrder(named), Array.from({ length: 22 }, (_, index) => 'm' + (index + 1)).join(' '));
  assert.equal(named.look().split(' ').filter(part => part.endsWith(':W')).join(' '), 'm1:W m5:W m10:W m21:W m22:W');
});
test('an addressed reply kept for another reason still belongs in its time slot when the Record opens', () => {
  for (const otherReason of [{ acts: { starred: true } }, { author_id: 'other-agent' }, { yours: { note: true } }]) {
    const page = dossier(12, 'open', { 5: { ...toReader, ...otherReason } });
    page.arrive();
    assert.equal(page.state.arrivalFolds.get('m1').archive.has('m5'), false);
    for (let pass = 0; pass < 2; pass++) {
      page.rows('.stack-record-toggle')[0].onclick();
      assert.equal(inOrder(page), 'm1 m2 m3 m4 m5 m6 m7 m8 m9 m10 m11 m12 m13');
      assert.equal(page.shown('m5'), true);
      assert.notEqual(page.cards.get('m5').dataset.folded, 'true');
      page.rows('.stack-record-toggle')[0].onclick();
    }
  }
});
test('open, control: a starred card keeps the place the release gives it beside an opened Record', () => {
  for (const over of [{ 5: { acts: { starred: true } } }, { 5: { acts: { starred: true } }, 7: toReader }]) {
    const page = dossier(12, 'open', over);
    page.arrive();
    page.rows('.stack-record-toggle')[0].onclick();
    assert.equal(inOrder(page), 'm1 m2 m3 m4 m6 m7 m8 m9 m10 m11 m5 m12 m13');
  }
});

// A dossier with named exchanges is drawn by exchange: a settled one shows as one row and hides its messages, a star excepted.
const exchange = (id, state, first, last) => ({ id, labelled: true, state, label: 'Exchange ' + id, first_seq: first, last_seq: last });
const byExchange = (level, over = {}, options = {}) => dossier(6, level, {
  2: { exchange: 'Access', dossier_exchange: exchange('m2', 'settled', 2, 3), ...over[2] },
  3: { dossier_exchange: exchange('m2', 'settled', 2, 3) },
  4: { exchange: 'Supplies', dossier_exchange: exchange('m4', 'settled', 4, 4) },
  5: { exchange: 'Schedule', dossier_exchange: exchange('m5', 'open', 5, 6) },
  6: { dossier_exchange: exchange('m5', 'open', 5, 6) },
}, options);
test('when only addressed cards would be filed, drawn follows the actual settled exchange rows', () => {
  const over = {};
  for (const [first, last, state] of [[2, 3, 'settled'], [4, 6, 'open'], [7, 7, 'settled']]) {
    for (let seq = first; seq <= last; seq++) {
      over[seq] = { author_id: seq === 6 ? 'other' : 'agent-b', ...(seq <= 5 ? toReader : {}),
        dossier_exchange: exchange('m' + first, state, first, last) };
    }
  }
  const page = dossier(7, 'open', over);
  page.arriveMany([{ author: 'agent-a', extra: toReader, isNew: false }]);
  assert.equal(page.recordRow(), null);
  assert.equal(page.shown('m2'), true);
  for (const id of page.messages.keys()) assert.equal(drawn(page.list, id), page.shown(id), id);
});
test('a held tell keeps its time slot without opening the rest of its settled exchange', () => {
  let held = null;
  const page = byExchange('open', { 2: toReader }, { on: { heldReply: () => held, unfold() {} } });
  page.arrive();
  held = 'm2';
  page.draw();
  page.rows('.stack-record-toggle')[0].onclick();
  assert.equal(page.shown('m2'), true);
  assert.equal(page.shown('m3'), false);
  assert.equal(page.shown('m4'), false);
  assert.equal(inOrder(page), 'm1 m2 m5 m6 m7');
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
// The page asks drawn() before it quotes a selection, keeps a scroll anchor or moves the keys' focus.
// Twelve messages: m2 and m3 are one settled exchange, m4 and m5 another, m6 to m12 one open exchange.
const twelveByExchange = over2 => {
  const over = {};
  for (let seq = 2; seq <= 12; seq++) {
    const [id, state, first, last] = seq <= 3 ? ['m2', 'settled', 2, 3] : seq <= 5 ? ['m4', 'settled', 4, 5] : ['m6', 'open', 6, 12];
    over[seq] = { ...(seq === first ? { exchange: 'X' + seq } : {}), dossier_exchange: exchange(id, state, first, last) };
  }
  over[2] = { ...over[2], ...over2 };
  return dossier(12, 'open', over);
};
test('open, by exchange: the page\'s own "is this message drawn" agrees with what is drawn for a message that names the reader', () => {
  for (const [name, over2, m2] of [['names the reader', toReader, true], ['starred', { acts: { starred: true } }, true], ['plain', {}, false]]) {
    const page = twelveByExchange(over2);
    assert.equal(page.rows('.stack-exchange-toggle').length, 3);
    assert.equal(page.shown('m2'), m2, name);
    for (const id of page.messages.keys()) if (id !== 'm1') assert.equal(drawn(page.list, id), page.shown(id), `${name}: ${id}`);
  }
});
function threeExchanges(changes = {}) {
  // m2 to m4 are the settled exchange Access, m5 to m7 the settled Supplies, m8 to m12 the open Schedule.
  const over = {};
  for (let seq = 2; seq <= 12; seq++) {
    const [id, label, state, first, last] = seq <= 4 ? ['m2', 'Access', 'settled', 2, 4] : seq <= 7 ? ['m5', 'Supplies', 'settled', 5, 7] : ['m8', 'Schedule', 'open', 8, 12];
    over[seq] = { ...(seq === first ? { exchange: label } : {}), dossier_exchange: { ...exchange(id, state, first, last), label },
      ...(seq === 3 || seq === 9 ? toReader : {}), ...changes[seq] };
  }
  return dossier(12, 'open', over);
}
const byRow = page => page.lines().replace(/\[[^\]]*?(Access|Supplies|Schedule)[^\]]*\]/g, '[$1]');
test('open, by exchange: in the opened Record a message that names the reader sits whole under its own exchange\'s row', () => {
  const page = threeExchanges();
  assert.equal(byRow(page), 'm1 [Access] m3 [Supplies] [Schedule] m8 m9 m10 m11 m12');
  page.arrive();
  assert.equal(byRow(page), '[8 earlier messages] m1 m3 m9 m12 m13');
  page.rows('.stack-record-toggle')[0].onclick();
  assert.equal(byRow(page), '[8 earlier messages] m1 [Access] m3 [Supplies] [Schedule] m8 m9 m10 m11 m12 m13');
  assert.equal(page.cards.get('m3').dataset.dossierExchange, 'm2');
  assert.equal(page.cards.get('m9').dataset.dossierExchange, 'm8');
  for (const id of page.messages.keys()) if (id !== 'm1') assert.equal(drawn(page.list, id), page.shown(id), id);
});
for (const [reason, change] of [
  ['star', { acts: { starred: true } }], ['recent author', { author_id: 'other' }],
]) test('a ' + reason + ' keeps the last addressed reply under its own exchange when the Record opens', () => {
  const page = threeExchanges({ 4: { ...toReader, ...change } });
  page.arrive();
  assert.equal(page.state.arrivalFolds.get('m1').archive.has('m4'), false);
  for (let pass = 0; pass < 2; pass++) {
    assert.equal(byRow(page), '[7 earlier messages] m1 m3 m4 m9 m12 m13');
    page.rows('.stack-record-toggle')[0].onclick();
    assert.equal(byRow(page), '[7 earlier messages] m1 [Access] m3 m4 [Supplies] [Schedule] m8 m9 m10 m11 m12 m13');
    assert.equal(page.cards.get('m4').dataset.dossierExchange, 'm2');
    for (const id of page.messages.keys()) if (id !== 'm1') assert.equal(drawn(page.list, id), page.shown(id), id);
    page.rows('.stack-record-toggle')[0].onclick();
  }
});
test('a note added after arrival preserves both exchange boundaries without expanding their neighbours', () => {
  const page = threeExchanges({ 4: toReader, 7: toReader });
  page.arrive();
  page.rows('.stack-record-toggle')[0].onclick();
  for (const note of [true, false]) {
    for (const id of ['m4', 'm7']) page.messages.get(id).yours = { note };
    page.draw();
    assert.equal(byRow(page), '[6 earlier messages] m1 [Access] m3 m4 [Supplies] m7 [Schedule] m8 m9 m10 m11 m12 m13');
    assert.equal(page.cards.get('m4').dataset.dossierExchange, 'm2');
    assert.equal(page.cards.get('m7').dataset.dossierExchange, 'm5');
  }
});
// The first arrival would archive only m2 and m3. Without a Record the
// exchange rows still draw the live reply, even if its parent has settled.
const addressedHistory = () => dossier(4, 'open', {
  2: { ...toReader, exchange: 'Access', dossier_exchange: exchange('m2', 'settled', 2, 3) },
  3: { ...toReader, dossier_exchange: exchange('m2', 'settled', 2, 3) },
  4: { ...toReader, exchange: 'Schedule', dossier_exchange: exchange('m4', 'open', 4, 4) },
});
for (const [name, extra] of [
  ['everyone', {}], ['another agent', { addressees: ['agent-z'] }], ['the reader', toReader],
  ['everyone with a new summary', { dossier_exchange: exchange('m2', 'settled', 2, 5) }],
]) test('a reply to ' + name + ' stays visible in a settled exchange when only addressed replies would be filed', () => {
  const page = addressedHistory();
  const id = page.arrive('agent-b', { reply_to: 'm2', ...extra });
  for (let pass = 0; pass < 2; pass++) {
    assert.equal(page.shown(id), true);
    assert.equal(drawn(page.list, id), true);
    assert.equal(page.cards.get(id).dataset.dossierExchange, 'm2');
    assert.equal(page.recordRow(), null);
    assert.equal(page.rows('.stack-exchange-toggle')[0].getAttribute('aria-expanded'), 'false');
    page.draw();
  }
});
for (const atArrival of ['cards', 'chat']) {
  test('a live follow-up arriving in ' + atArrival + ' survives switching views until the reader folds its exchange', () => {
    const page = addressedHistory();
    const change = view => {
      page.state.savedLevels.set('m1', { view, level: 'open' });
      page.draw();
      assert.equal(page.state.sections.get('m1').dataset.view, view);
    };
    change(atArrival);
    const id = page.arrive('agent-b', { reply_to: 'm2' });
    for (const view of [atArrival, 'chat', 'cards', 'chat', 'cards']) {
      change(view);
      for (const reply of ['m2', 'm3', id]) {
        assert.equal(page.shown(reply), true, view + ' shows ' + reply);
        assert.equal(drawn(page.list, reply), true, view + ' draws ' + reply);
      }
      assert.equal(page.recordRow(), null);
    }
    const access = () => page.rows('.stack-exchange-toggle')[0];
    assert.equal(access().getAttribute('aria-expanded'), 'false');
    access().onclick({});
    access().onclick({});
    change('chat');
    change('cards');
    assert.equal(page.shown(id), false);
    assert.equal(drawn(page.list, id), false);
    assert.equal(page.shown('m2'), true);
    assert.equal(page.shown('m3'), true);
  });
}
test('Fold all releases a live follow-up without hiding addressed replies', () => {
  const page = addressedHistory();
  const id = page.arrive('agent-b', { reply_to: 'm2' });
  const all = () => page.rows('.stack-exchanges-all')[0];
  assert.equal(page.shown(id), true);
  all().onclick();
  assert.equal(all().textContent, 'Fold all');
  all().onclick();
  assert.equal(page.shown(id), false);
  assert.equal(drawn(page.list, id), false);
  for (const reply of ['m2', 'm3', 'm4']) assert.equal(page.shown(reply), true);
});
test('a live follow-up is released when the reader closes the dossier after switching to Chat', () => {
  const page = addressedHistory();
  const id = page.arrive('agent-b', { reply_to: 'm2' });
  page.state.savedLevels.set('m1', { view: 'chat', level: 'open' });
  page.draw();
  assert.equal(page.shown(id), true);
  page.setTo('folded');
  page.state.savedLevels.set('m1', { view: 'cards', level: 'open' });
  page.setTo('open');
  assert.equal(page.shown(id), false);
  assert.equal(drawn(page.list, id), false);
  assert.equal(page.shown('m2'), true);
});
test('new replies in a settled exchange respect an explicit collapse and do not expose other members', () => {
  const page = addressedHistory();
  const ids = page.arriveMany([{ extra: { reply_to: 'm2' } }, { extra: { reply_to: 'm3' } }]);
  page.messages.get('m3').acts = { folded: true };
  page.draw();
  assert.equal(page.shown('m3'), false);
  for (const id of ids) assert.equal(page.shown(id), true);
  page.rows('.stack-exchange-toggle')[0].onclick({});
  page.rows('.stack-exchange-toggle')[0].onclick({});
  for (const id of ids) assert.equal(drawn(page.list, id), false);
  assert.equal(page.shown('m2'), true);
});

// Every read reply is its author's newest, so the arrival folds nothing; it follows up a settled exchange.
const settled = () => dossier(4, 'open', {
  2: { exchange: 'Access', dossier_exchange: exchange('m2', 'settled', 2, 2), author_id: 'agent-a' },
  3: { exchange: 'Supplies', dossier_exchange: exchange('m3', 'settled', 3, 3), author_id: 'agent-b' },
  4: { exchange: 'Schedule', dossier_exchange: exchange('m4', 'open', 4, 4), author_id: 'agent-c' },
});
for (const [name, extra] of [
  ['to everyone, labelled into the settled exchange', { reply_to: 'm2', dossier_exchange: exchange('m2', 'settled', 2, 5) }],
  ['to everyone, an unlabelled follow-up', { reply_to: 'm2' }],
  ['to another agent', { reply_to: 'm2', addressees: ['agent-z'] }],
  ['to the reader', { reply_to: 'm2', addressees: [reader] }],
]) test('open, by exchange: an arrival that follows up a settled exchange is drawn whole, as in the release: ' + name, () => {
  const page = settled();
  assert.equal(page.look(), 'm1:W m2:- m3:- m4:W');
  const id = page.arrive('agent-a', extra);
  assert.equal(page.shown(id), true);
  assert.equal(page.look(), 'm1:W m2:W m3:W m4:W m5:W');
  assert.equal(page.state.arrivalFolds.has('m1'), true);
});

// The center view keeps the release's drawing, and so does every dossier beside it: the rule is the feed's.
const center = { singleDossierRoot: 'm1' };
test('center view: a dossier is drawn the same with and without messages that name the reader', () => {
  const named = dossier(12, null, tells, center), plain = dossier(12, null, {}, center);
  assert.equal(named.state.openRuns.has('m1'), true, 'the center draws its open dossier by the run view');
  assert.equal(named.look(), 'm1:W m2:- m3:- m4:- m5:- m6:- m7:- m8:- m9:- m10:- m11:- m12:W');
  assert.equal(named.look(), plain.look());
  assert.equal(dossier(12, 'open', tells).look(), openWithTells, 'control: the feed keeps them');
  assert.equal(named.afterSend('m5'), plain.afterSend('m5'), 'and a send from the center is the release\'s');
  named.arrive(); plain.arrive();
  assert.equal(named.look(), plain.look());
  assert.equal(byExchange(null, { 2: toReader }, center).look(), byExchange(null, {}, center).look());
  assert.equal(byExchange(null, { 2: toReader }, center).shown('m2'), false);
});
test('an arrival while a message stays open in the feed does not change a send from the center', () => {
  const options = {};
  const page = dossier(3, 'open', { 2: toReader, 3: toReader }, options);
  page.arrive();
  assert.equal(page.state.arrivalFolds.size, 0);
  assert.equal(page.afterSend(), null);
  options.singleDossierRoot = 'm1';
  page.draw();
  assert.equal(page.afterSend(), 'm1');
  delete options.singleDossierRoot;
  page.draw();
  assert.equal(page.afterSend(), null);
});
test('feed, then center, then feed: the center draws the dossier as the release does, whatever the feed drew before', () => {
  const options = {}, plainOptions = {};
  const named = dossier(12, 'open', tells, options), plain = dossier(12, 'open', {}, plainOptions);
  assert.equal(named.look(), openWithTells);
  options.singleDossierRoot = plainOptions.singleDossierRoot = 'm1'; named.draw(); plain.draw();
  assert.equal(named.look(), plain.look(), 'center');
  assert.equal(named.shown('m5'), false);
  named.draw(); plain.draw();
  assert.equal(named.look(), plain.look(), 'center, drawn again');
  delete options.singleDossierRoot; delete plainOptions.singleDossierRoot; named.draw(); plain.draw();
  assert.equal(named.look(), openWithTells, 'back in the feed');
});
test('center view with a second dossier loaded: the dossier beside the center, and each one centered in turn, is the release\'s', () => {
  // m1 to m12 are one dossier, m13 to m24 another; replies 3 to 8 of each name the reader in `named`.
  const build = withTells => {
    const over = { 13: { reply_to: null, author_id: reader, author_kind: 'human' } };
    for (let seq = 14; seq <= 24; seq++) over[seq] = { reply_to: 'm13', ...(withTells && seq >= 15 && seq <= 20 ? toReader : {}) };
    if (withTells) Object.assign(over, tells);
    const options = { singleDossierRoot: 'm1' };
    return { options, page: dossier(24, null, over, options) };
  };
  const named = build(true), plain = build(false);
  const same = step => {
    assert.equal(named.page.look(), plain.page.look(), step);
    for (const root of ['m1', 'm13']) assert.deepEqual([...named.page.state.openRuns.get(root)?.kept ?? []].sort(),
      [...plain.page.state.openRuns.get(root)?.kept ?? []].sort(), `${step}: what dossier ${root} keeps`);
  };
  same('dossier 1 at the center');
  assert.equal(named.page.shown('m16'), false, 'the dossier beside the center is drawn without the rule');
  for (const [root, step] of [['m13', 'dossier 2 at the center'], ['m13', 'drawn again'], ['m1', 'dossier 1 at the center again']]) {
    named.options.singleDossierRoot = plain.options.singleDossierRoot = root; named.page.draw(); plain.page.draw();
    same(step);
  }
});

// No viewer, and a page that hands the dossier code no headerUnread (review finding 5, left as it is):
// the rule is off, and each step is the release's.
test('without a viewer, or on a page without headerUnread, a dossier is drawn the same with and without messages that name the reader', () => {
  for (const options of [{ viewer: null }, { viewer: undefined }, { headerUnread: undefined }]) {
    const named = dossier(12, 'open', tells, options), plain = dossier(12, 'open', {}, options);
    const same = step => {
      assert.equal(named.lines(), plain.lines(), step + ' ' + JSON.stringify(Object.keys(options)));
      assert.equal(named.afterSend('m5'), plain.afterSend('m5'), step);
    };
    same('open');
    named.arrive(); plain.arrive(); same('after an arrival');
    named.setTo('folded'); plain.setTo('folded'); same('closed');
    named.setTo('open'); plain.setTo('open'); same('opened again');
  }
});

// The fixture of tests/dossier_arrival_record_668_native.mjs: the reader's first message, two read
// exchanges from two agents with every agent message a tell to the reader, then one live reply.
test('open: with every agent message a tell to the reader, the Record holds only the reader\'s own first message', () => {
  const page = dossier(5, null, {
    2: { ...toReader, author_id: 'agent', exchange: 'Rooms' }, 3: { ...toReader, author_id: 'other', exchange: 'Signs' },
    4: { ...toReader, author_id: 'agent', reply_to: 'm2' }, 5: { ...toReader, author_id: 'other', reply_to: 'm3' } });
  page.arrive('agent', { ...toReader, reply_to: 'm4' });
  assert.equal(page.archive(), 'm1 m2 m3', 'the release says "3 earlier messages"');
  assert.equal(page.hidden(), 'm1');
  assert.equal(page.recordRow(), '1 earlier message');
  assert.equal(page.shown('m2') && page.shown('m3'), true);
});

// The page's own arrival path. Before an arrival is painted the page notes where things are
// (beforeRecordArrival); after it, a fold that pulled the reading place up by more than the page can scroll
// is put off until the dossier is off screen (deferRecordFolds), and the dossier is left with no Record.
// The four functions below are the page's, cut as text from web/app.mjs and run as they are; fold-motion's
// two helpers and the dossier code are the real modules. Layout is not real: the small DOM has none, so each
// box comes from fixed heights (a card 120 px, a run row or other row 44 px, the Record row 44 px, 7.2 px
// between). No browser was run for these cases.
const appText = readFileSync(new URL('../web/app.mjs', import.meta.url), 'utf8');
const cut = name => {
  const found = new RegExp(`^(?:async )?function ${name}\\([\\s\\S]*?^}\\n`, 'm').exec(appText);
  assert.ok(found, 'web/app.mjs has a function ' + name);
  return found[0];
};
const CARD = 120, ROW = 44, GAP = 7.2;
const classed = (node, name) => node.className.split(' ').includes(name);
function boxes(root) {
  const found = new Map();
  const flow = (node, y) => {
    if (typeof node !== 'object') return y;
    if (node.hidden) { found.set(node, { top: y, height: 0 }); return y; }
    if (node.dataset.id !== undefined && node.dataset.seq !== undefined) {
      const height = node.dataset.folded === 'true' ? 30 : CARD;
      found.set(node, { top: y, height }); return y + height + GAP;
    }
    if (classed(node, 'stack-record-toggle')) { found.set(node, { top: y, height: ROW }); return y + ROW; }
    if (classed(node, 'stack-earlier') || classed(node, 'stack-exchange')) { found.set(node, { top: y, height: ROW }); return y + ROW + GAP; }
    const start = y;
    for (const child of node.children) y = flow(child, y);
    found.set(node, { top: start, height: y - start });
    return y;
  };
  flow(root, 0);
  return found;
}
// Runs act with the page scrolled to scrollY. act is given arrive(page, batch): an arrival that passes
// through the page's own functions around the dossier's paint.
function onPage(scrollY, act) {
  const top = node => { let at = node; while (at.parent) at = at.parent; return at; };
  const inFlow = node => { for (let at = node; at; at = at.parent) if (at.hidden) return false; return top(node).root === true; };
  const closest = Element.prototype.closest;
  Object.assign(Element.prototype, {
    getBoundingClientRect() {
      const box = boxes(top(this)).get(this) ?? { top: 0, height: 0 };
      const height = inFlow(this) ? box.height : 0, y = box.top - scrollY;
      return { top: y, bottom: y + height, height, left: 0, right: 800, width: 800 };
    },
    getClientRects() { return inFlow(this) && (boxes(top(this)).get(this)?.height ?? 0) > 0 ? [this.getBoundingClientRect()] : []; },
    // The small DOM keeps `hidden` as a property, which its own matcher does not read.
    closest(selector) {
      if (selector !== '[hidden], .record-fold-space') return closest.call(this, selector);
      for (let at = this; at; at = at.parent) if (at.hidden || classed(at, 'record-fold-space')) return at;
      return null;
    },
  });
  const source = ['beforeRecordArrival', 'newlyFoldedRecord', 'deferRecordFolds', 'applyDeferredRecordFolds'].map(cut).join('\n');
  const arrive = (page, batch = [{}]) => {
    page.list.ownerDocument.defaultView = { requestAnimationFrame() {}, innerHeight: 4000, matchMedia: () => ({ matches: true }) };
    const env = {
      $: () => page.list, stackState, entries, readingGesture: 0,
      views: { messages: { get: () => ({ stack_position: { root_id: 'm1' } }) } },
      window: { get scrollY() { return scrollY; }, matchMedia: () => ({ matches: false }) },
      replyPlaceVisible: () => true, phoneReplyOpening: () => null, firstInView: null, captureRecordFolds, recordFoldAnchor,
      messageEntries: { get: id => entries(page.list).find(entry => entry.dataset.id === id) },
      captureOpeningFrame: () => null, feedDistance: () => 1000, feedOf: () => ({ arrange: () => page.draw() }),
    };
    const fns = new Function('env', `with (env) { let recordFoldEnd = null;\n${source}\nreturn { beforeRecordArrival, deferRecordFolds, applyDeferredRecordFolds }; }`)(env);
    const ids = new Set(batch.map((_, index) => 'm' + (page.cards.size + 1 + index)));
    const saved = fns.beforeRecordArrival(ids, null, false);
    page.arriveMany(batch);
    fns.deferRecordFolds(saved);
    return () => {
      fns.applyDeferredRecordFolds(page.list, [...page.state.deferredArrivalFolds.keys()]);
      page.draw();
    };
  };
  try { return act(arrive); } finally {
    delete Element.prototype.getBoundingClientRect; delete Element.prototype.getClientRects;
    Element.prototype.closest = closest;
  }
}
for (const parent of ['m1', 'm2']) test('a deferred Record restores live replies through Chat when the next reply is to ' + parent, () => {
  onPage(0, arrive => {
    const page = addressedHistory();
    const ids = page.arriveMany(Array.from({ length: 5 },
      () => ({ author: 'agent-b', extra: { reply_to: 'm2' } })));
    const newest = ids.at(-1);
    assert.equal(page.recordRow(), null);
    for (const id of ids) assert.equal(page.shown(id), true);
    const apply = arrive(page, [{ author: 'agent-c', extra: { reply_to: parent } }]);
    const pending = page.state.deferredArrivalFolds.get('m1');
    assert.ok(pending);
    assert.equal(pending.ids.has(newest), false);
    for (const view of ['cards', 'chat', 'cards']) {
      page.state.savedLevels.set('m1', { view, level: 'open' });
      page.draw();
      assert.equal(page.recordRow(), null);
      for (const id of [...ids, 'm10']) {
        assert.equal(page.shown(id), true, view + ' restores ' + id);
        assert.equal(drawn(page.list, id), true, view + ' draws ' + id);
      }
    }
    apply();
    assert.equal(page.state.deferredArrivalFolds.size, 0);
    for (const id of [newest, 'm10']) {
      assert.equal(page.shown(id), true);
      assert.equal(drawn(page.list, id), true);
    }
    for (const id of ids.slice(0, -1)) {
      assert.equal(page.shown(id), false, 'filed ' + id);
      assert.equal(drawn(page.list, id), false);
    }
  });
});
test('the reader’s last fold and an arrival can reach the same paint before a send', () => {
  onPage(0, arrive => {
    const page = dossier(12, 'open', tells);
    for (const n of Object.keys(tells)) page.messages.get('m' + n).acts = { folded: true };
    arrive(page);
    assert.equal(page.state.deferredArrivalFolds.has('m1'), true);
    assert.equal(page.afterSend('m12'), null);
  });
});
test('applying a deferred arrival twice preserves addressed cards, time order and the reply target', () => {
  onPage(0, arrive => {
    for (let pass = 0; pass < 2; pass++) {
      const page = dossier(12, 'open', tells);
      const apply = arrive(page);
      assert.equal(page.state.deferredArrivalFolds.has('m1'), true);
      assert.equal(page.afterSend('m5'), null);
      apply();
      assert.equal(page.state.deferredArrivalFolds.size, 0);
      assert.equal(page.hidden(), 'm2 m9 m10 m11');
      assert.equal(page.afterSend('m5'), null);
      page.rows('.stack-record-toggle')[0].onclick();
      assert.equal(inOrder(page), 'm1 m2 m3 m4 m5 m6 m7 m8 m9 m10 m11 m12 m13');
      assert.equal(page.shown('m5'), true);
      assert.notEqual(page.cards.get('m5').dataset.folded, 'true');
    }
  });
});
test('the page\'s arrival path, control: in a dossier where no message stays, a fold the page puts off leaves the send to fold it, as in the release', () => {
  onPage(0, arrive => {
    const page = dossier(12, 'open');
    arrive(page);
    assert.equal(page.state.deferredArrivalFolds.has('m1'), true, 'at the top of the page the fold is put off');
    assert.equal(page.state.arrivalFolds.has('m1'), false);
    assert.equal(page.afterSend('m5'), 'm1');
  });
  onPage(100, arrive => {
    const page = dossier(12, 'open');
    arrive(page);
    assert.equal(page.state.arrivalFolds.has('m1'), true, 'scrolled, the fold is kept');
    assert.equal(page.recordRow(), '10 earlier messages');
    assert.equal(page.afterSend('m5'), null);
  });
});
test('the page\'s arrival path: a send leaves a dossier that holds messages that name the reader open, whether the page kept the arrival\'s fold or put it off', () => {
  const kept = [];
  for (const scrollY of [0, 10, 30, 55, 65, 100, 150]) onPage(scrollY, arrive => {
    for (const over of [tells, { 3: toReader, 4: toReader, 7: toReader, 8: toReader }]) {
      const page = dossier(12, 'open', over);
      arrive(page);
      kept.push(page.state.arrivalFolds.has('m1'));
      assert.equal(page.afterSend('m5'), null, `scrolled ${scrollY}, ${Object.keys(over)}: fold kept ${kept.at(-1)}`);
      for (const id of Object.keys(over)) page.messages.get('m' + id).acts = { folded: true };
      page.draw();
      assert.equal(page.afterSend('m5'), null, `scrolled ${scrollY}: still open once the reader has folded them all`);
    }
  });
  assert.equal(kept.includes(true) && kept.includes(false), true, 'the layout put the fold off at some of these places and kept it at others');
});
test('the page\'s arrival path, at the top of the page: opened, arrivals, the reader folds a message that names them, closed, reopened, each as the release draws it', () => {
  onPage(0, arrive => {
    // m2 and m3 name the reader in `named`; every arrival is to everyone. The release puts each fold off here.
    const named = dossier(4, 'open', { 2: toReader, 3: toReader }, more), plain = dossier(4, 'open', {}, more);
    for (let n = 0; n < 3; n++) { arrive(named); arrive(plain); }
    assert.equal(plain.state.arrivalFolds.has('m1'), false, 'control: the release has put its folds off');
    assert.equal(named.state.arrivalFolds.has('m1'), false);
    assert.equal(named.lines(), 'm1 [··· earlier replies] m2 m3 m4 m5 m6 m7');
    named.messages.get('m3').acts = { folded: true }; named.draw();
    assert.equal(named.recordRow(), null, 'the reader\'s fold brings no Record row');
    assert.equal(named.lines(), 'm1 [··· earlier replies] m2 [··· 1 reply] m4 m5 m6 m7');
    assert.equal(named.afterSend('m4'), null);
    named.setTo('folded'); plain.setTo('folded');
    assert.equal(named.lines(), 'm1 m7', 'closed: the first and the newest message, no Record row');
    assert.equal(named.lines(), plain.lines());
    named.setTo('open'); plain.setTo('open');
    assert.equal(plain.lines(), 'm1 [··· earlier replies] m7');
    assert.equal(named.lines(), 'm1 [··· earlier replies] m2 [··· 4 replies] m7', 'reopened: by its runs, with the message that still names the reader whole');
  });
});

// Pin to top is a separate, confirmed topic summary. It never sets a star.
const messagePins = (page, ...ids) => setMessagePins(page.state, ids.map(id => ({ pin: { id, kind: 'message', root_id: 'm1' } })));
const assertPinned = (page, id) => {
  assert.equal(page.shown(id), true, page.lines());
  assert.equal(drawn(page.list, id), true);
  assert.notEqual(page.cards.get(id).dataset.folded, 'true');
  assert.notEqual(page.cards.get(id).dataset.starred, 'true');
  assert.ok(!page.state.earlierRows.has(id));
};

for (const level of ['open', 'folded', 'head']) test('2045 message pin takes the star position twice in a twenty-message dossier at ' + level, () => {
  const page = dossier(20, level, { 4: { acts: { folded: true } }, 7: { acts: { starred: true } } });
  const stars = dossier(20, level, { 4: { acts: { folded: true, starred: true } }, 7: { acts: { starred: true } } });
  const ordinary = page.lines();
  for (let cycle = 0; cycle < 2; cycle++) {
    messagePins(page, 'm4');
    assertPinned(page, 'm4');
    assert.equal(page.lines(), stars.lines());
    assert.deepEqual(page.state.starredMembers.get('m1').ids, ['m7']);
    assert.deepEqual(page.messages.get('m4').acts, { folded: true });
    messagePins(page);
    assert.equal(page.lines(), ordinary);
    assert.equal(page.shown('m4'), false);
    assert.equal(drawn(page.list, 'm4'), false);
  }
});

test('2045 the same pin follows the open and closed dossier, without creating a star or keeping the unpinned reply', () => {
  const page = dossier(20, 'open');
  messagePins(page, 'm4');
  for (const level of ['folded', 'open', 'folded', 'open']) {
    page.setTo(level);
    assertPinned(page, 'm4');
    assert.equal(page.state.starred.size, 0);
    assert.equal(page.state.kept.has('m4'), false);
  }
  messagePins(page);
  assert.equal(page.shown('m4'), false);
});

test('2045 message pins leave the newest seven and the earlier count intact, including the head and the boundary', () => {
  const page = dossier(20, 'open', {}, { headerUnread: null });
  const original = page.lines(), held = page.state.held.get('m1');
  assert.equal(held, 'm14');
  for (const seq of [1, 4, 13, 14, 20]) {
    const stars = dossier(20, 'open', { [seq]: { acts: { starred: true } } }, { headerUnread: null });
    messagePins(page, 'm' + seq);
    assertPinned(page, 'm' + seq);
    assert.equal(page.lines(), stars.lines());
    assert.equal(page.state.held.get('m1'), held);
    for (let n = 14; n <= 20; n++) assert.ok(page.shown('m' + n));
    messagePins(page);
    assert.equal(page.lines(), original);
  }
  messagePins(page, 'm4');
  page.rows('.stack-earlier')[0].onclick();
  assertPinned(page, 'm4');
  messagePins(page);
  assert.equal(page.state.earlierRows.has('m4'), true);
});

for (const level of ['open', 'folded']) test('2045 unpin restores the arrival Record and rechecks the same archive at ' + level, () => {
  const page = dossier(20, level), baseline = dossier(20, level);
  const stars = dossier(20, level, { 4: { acts: { starred: true } } });
  messagePins(page, 'm4');
  for (const each of [page, baseline, stars]) each.arrive();
  for (let cycle = 0; cycle < 2; cycle++) {
    assertPinned(page, 'm4');
    assert.equal(page.lines(), stars.lines());
    assert.equal(page.recordRow(), stars.recordRow());
    for (const each of [page, stars]) each.rows('.stack-record-toggle')[0].onclick();
    assertPinned(page, 'm4');
    assert.equal(inOrder(page), inOrder(stars));
    for (const each of [page, stars]) each.rows('.stack-record-toggle')[0].onclick();
    messagePins(page);
    assert.equal(page.hidden(), baseline.hidden());
    assert.equal(page.lines(), baseline.lines());
    messagePins(page, 'm4');
  }
});

test('2045 applying a deferred Record observes a pin added during the hold and restores the count on unpin', () => {
  onPage(0, arrive => {
    const page = dossier(20, 'open'), apply = arrive(page);
    assert.equal(page.state.deferredArrivalFolds.get('m1').ids.has('m4'), true);
    messagePins(page, 'm4');
    apply();
    assertPinned(page, 'm4');
    assert.equal(page.recordRow(), '17 earlier messages');
    messagePins(page);
    assert.equal(page.recordRow(), '18 earlier messages');
    assert.equal(page.shown('m4'), false);
  });
});

for (const [count, addressed] of [[4, 3], [3, 2]]) {
  test('2045 a pin before arrival preserves the Record decision with a reader message at m' + addressed, () => {
    for (const unpinAt of ['open', 'folded']) {
      const make = () => dossier(count, 'open', { [addressed]: toReader }, more);
      const page = make(), control = make();
      messagePins(page, 'm2');
      for (const each of [page, control]) each.arrive();
      assertPinned(page, 'm2');
      for (const each of [page, control]) each.setTo(unpinAt);
      assertPinned(page, 'm2');
      messagePins(page);
      for (const level of [unpinAt, 'folded', 'open']) {
        for (const each of [page, control]) each.setTo(level);
        assert.equal(page.recordRow(), control.recordRow(), level);
        assert.equal(page.lines(), control.lines(), level);
        assert.equal(page.hidden(), control.hidden(), level);
      }
    }
  });
}

for (const when of ['before load', 'before unpin', 'after unpin']) test('2045 late pin restores the same Record when applied ' + when, () => {
  onPage(0, arrive => {
    const page = dossier(20, 'open'), control = dossier(20, 'open');
    const reply = page.messages.get('m4'), card = page.cards.get('m4');
    page.messages.delete(reply.id);
    card.remove();
    page.draw();
    const apply = arrive(page);
    arrive(control)();
    assert.equal(page.state.deferredArrivalFolds.get('m1').archive.has(reply.id), false);
    messagePins(page, reply.id);
    if (when === 'before load') apply();
    page.messages.set(reply.id, reply);
    page.list.append(card);
    page.draw();
    if (when === 'before unpin') apply();
    assertPinned(page, reply.id);
    if (when !== 'after unpin') assert.equal(page.recordRow(), '17 earlier messages');
    messagePins(page);
    if (when === 'after unpin') apply();
    assert.equal(page.recordRow(), '18 earlier messages');
    assert.equal(page.hidden(), control.hidden());
    assert.equal(page.shown(reply.id), false);
  });
});

test('2045 adding an older pin keeps the newest read by each recent author and a previously held reply', () => {
  let writing = true;
  const page = dossier(20, 'open', { 4: { author_id: 'agent-c' } }, {
    on: { unfold() {}, writingSource: id => writing && id === 'm5' },
  });
  const reply = page.messages.get('m4'), card = page.cards.get('m4');
  page.messages.delete('m4');
  card.remove();
  page.arrive();
  writing = false;
  const before = page.hidden();
  messagePins(page, 'm4', 'm5');
  page.messages.set(reply.id, reply);
  page.list.append(card);
  page.draw();
  assertPinned(page, 'm4');
  messagePins(page);
  assert.equal(page.hidden(), before);
  for (const id of ['m4', 'm5', 'm20', 'm21']) assert.equal(page.shown(id), true, id);
});

test('2045 pinning the only filed reply leaves one working way to load earlier replies', () => {
  let loads = 0, available = true;
  const page = dossier(3, 'open', {}, { on: {
    unfold() {}, earlierReplies: () => available ? { load() { loads++; } } : null,
  } });
  page.arrive();
  for (const open of [false, true]) {
    assert.equal(page.recordRow(), '1 earlier message');
    if (open) page.rows('.stack-record-toggle')[0].onclick();
    messagePins(page, 'm2');
    assertPinned(page, 'm2');
    assert.equal(page.recordRow(), null);
    page.draw();
    const controls = page.rows('.stack-earlier');
    assert.equal(controls.length, 1);
    controls[0].onclick({});
    assert.equal(loads, open ? 2 : 1);
    messagePins(page);
    assert.equal(page.recordRow(), '1 earlier message');
    assert.equal(page.shown('m2'), false);
  }
  messagePins(page, 'm2');
  available = false;
  page.draw();
  assert.equal(page.rows('.stack-earlier').length, 0);
});

test('2045 only available message pins lift a settled reply and duplicate summaries never repaint it', () => {
  const page = byExchange('open'), draw = page.state.again;
  let paints = 0;
  page.state.again = function counted() { paints++; draw(); page.state.again = counted; };
  const other = ['picture', 'file', 'cover', 'dossier', 'wiki_page', 'page', 'link'].map(kind => ({ pin: { kind, id: 'm2', root_id: 'm1' } }));
  const msg = { kind: 'message', id: 'm2', root_id: 'm1' };
  setMessagePins(page.state, [...other, { pin: { ...msg, moved: true } }, { pin: { ...msg, gone: true } }]);
  assert.equal(paints, 0);
  assert.equal(page.shown('m2'), false);
  setMessagePins(page.state, [...other, { pin: msg }]);
  assertPinned(page, 'm2');
  assert.equal(page.shown('m3'), false);
  setMessagePins(page.state, [{ pin: { ...msg, title: 'Renamed' } }]);
  assert.equal(paints, 1);
  messagePins(page);
  assert.equal(paints, 2);
  assert.equal(page.shown('m2'), false);
});

// Run the actual page lookup and its post-hold validation. Only transport,
// the page owner and the final cache write are adapters.
function sparseCards({ response = {}, held = () => {}, stars = [], loaded = [] } = {}) {
  const section = { dataset: { fold: 'folded', dossier: 'm1' }, isConnected: true };
  const state = { starredMembers: new Map([['m1', { ids: stars }]]),
    messagePins: new Map([['m4', 'm1'], ['m8', 'offscreen']]) };
  const reads = [], writes = [], messages = new Map(['m1', ...loaded].map(id => [id, {}]));
  const views = { dossierPaging: { topicId: 'orchard' }, messages, messagesPage(page) {
    for (const card of page.items) {
      messages.set(card.id, card);
      writes.push(card.id);
    }
    return true;
  } };
  const env = { $, views, stackState: () => state, dossierSection: root => root === 'm1' ? section : null,
    messagePinned, readNamedMessagePages, listAccessEpoch: 1, readingStopped: false, openDossierPage: () => true,
    stackFeed: null, bootstrap: {}, checkedView: data => data, windowTargets: new Set(), paintViews() {},
    pressHold: { over: () => held(state) }, api: { view(name, { topic_id, message_ids }) {
      reads.push([name, topic_id, ...message_ids]);
      return { next_cursor: null, items: message_ids.map(id => ({ id, topic_id, stack_position: { root_id: 'm1' },
        acts: { starred: stars.includes(id) }, ...(id === 'm4' ? response : {}) })) };
    } } };
  function $() { return section; }
  const source = cut('loadDossierStarsAndPins') + cut('loadDossierMembers');
  const load = new Function('env', `with (env) {
    const starReads = new WeakMap(), pinReads = new WeakMap();
    ${source}
    return loadDossierStarsAndPins;
  }`)(env);
  return { reads, writes, state, section, async draw() {
    load();
    await new Promise(done => setImmediate(done));
  } };
}

test('2045 missing unstarred pins load once in displayed dossiers and leave star reads intact', async () => {
  const f = sparseCards({ stars: ['m7'] });
  await f.draw();
  await f.draw();
  assert.deepEqual(f.reads, [['topic_messages', 'orchard', 'm7'], ['topic_messages', 'orchard', 'm4']]);
  assert.deepEqual(f.writes.sort(), ['m4', 'm7']);
  assert.deepEqual(f.state.starredMembers.get('m1').ids, ['m7']);
  const both = sparseCards({ stars: ['m4', 'm7'] });
  await both.draw();
  assert.deepEqual(both.reads, [['topic_messages', 'orchard', 'm4', 'm7']]);
  const loaded = sparseCards({ loaded: ['m4'] });
  await loaded.draw();
  assert.deepEqual(loaded.reads, []);
});

test('2045 a stale or unavailable pin cannot enter the page or block a valid star', async () => {
  for (const response of [{ stack_position: { root_id: 'other' } }, { topic_id: 'moved' },
    { withheld: true }, { removal: {} }, { withdrawal: {} }, { acts: { trashed: true } }]) {
    const f = sparseCards({ response, stars: ['m7'] });
    await f.draw();
    assert.deepEqual(f.writes, ['m7'], JSON.stringify(response));
  }
});

test('2045 unpin or move while a sparse read waits for a press discards the returned reply', async () => {
  for (const held of [state => state.messagePins.clear(), state => state.messagePins.set('m4', 'other')]) {
    const f = sparseCards({ held });
    await f.draw();
    assert.deepEqual(f.reads, [['topic_messages', 'orchard', 'm4']]);
    assert.deepEqual(f.writes, []);
  }
});

test('2045 pin visibility survives switching between Chat and Cards without expanding the Chat tail', () => {
  const page = dossier(20, 'open');
  messagePins(page, 'm4');
  for (const view of ['chat', 'cards', 'chat', 'cards']) {
    page.state.savedLevels.set('m1', { view, level: 'open' });
    page.draw();
    assertPinned(page, 'm4');
    if (view === 'chat') {
      const visible = [...page.messages.keys()].slice(1).filter(page.shown);
      assert.deepEqual(visible, ['m4', 'm14', 'm15', 'm16', 'm17', 'm18', 'm19', 'm20']);
    }
  }
  messagePins(page);
  assert.equal(page.shown('m4'), false);
});

test('2045 a pinned reply stays whole in the center and a stale pin never follows a moved card', () => {
  const page = dossier(20, null, { 4: { stack_position: { root_id: 'm1' } } }, center);
  const ordinary = page.lines();
  messagePins(page, 'm4');
  assertPinned(page, 'm4');
  setMessagePins(page.state, [{ pin: { kind: 'message', id: 'm4', root_id: 'other' } }]);
  assert.equal(page.lines(), ordinary);
  assert.equal(page.shown('m4'), false);
});

test('2045 unpinning preserves independent reasons to show the message', () => {
  for (const over of [{ acts: { starred: true } }, toReader, { yours: { note: true } }]) {
    const page = dossier(20, 'open', { 4: over });
    const original = page.lines();
    messagePins(page, 'm4');
    messagePins(page);
    assert.equal(page.lines(), original);
    assert.equal(page.shown('m4'), true);
    assert.equal(drawn(page.list, 'm4'), true);
  }
});

function agentChat2119(view, level = null, covered = true) {
  const acts = covered ? { cover: { stands: 'Ready for review.', waiting: [] }, cover_revision: 1 } : {};
  const page = dossier(2, null, {
    1: { author_id: 'agent-b', author_kind: 'agent', addressees: ['agent-a'], acts },
    2: { addressees: ['agent-b'] },
  }, { quiet: item => item.author_kind === 'agent' });
  page.state.showCoordination = true;
  page.state.savedLevels.set('m1', { view, level });
  page.draw();
  const section = page.state.sections.get('m1');
  assert.equal(section.dataset.coordination, 'agents');
  return { page, section, toggle: section.querySelector('.stack-toggle') };
}

for (const view of ['chat', 'cards']) for (const level of [null, 'folded']) {
  test(`2119 covered agent ${view} keeps its cover at ${level ?? 'default'}`, () => {
    const { page, section, toggle } = agentChat2119(view, level);
    assert.equal(toggle.dataset.state, level ?? 'head');
    assert.equal(section.dataset.compact, 'false');
    assert.equal(page.rows('.dossier-cover').length, 1);
    assert.equal(Boolean(page.recordRow()), view === 'cards');
  });

  test(`2119 covered agent ${view} opens directly from ${level ?? 'default'} twice`, () => {
    const { page, toggle } = agentChat2119(view, level);
    for (let pass = 0; pass < 2; pass++) {
      assert.equal(toggle.dataset.state, level ?? 'head');
      toggle.onclick();
      assert.equal(toggle.dataset.state, 'open');
      assert.equal(page.shown('m2'), true);
      page.setTo(level ?? 'head');
    }
  });
}

test('2119 uncovered read agent exchanges keep their quiet title', () => {
  for (const view of ['chat', 'cards']) {
    const { section, toggle } = agentChat2119(view, null, false);
    assert.equal(section.dataset.compact, 'true');
    toggle.onclick();
    assert.equal(toggle.dataset.state, 'folded');
  }
});

function closedChat2119(count, extra, fresh, hooks = {}, header = fresh) {
  const landings = [], saved = [];
  const unread = item => fresh.has(item.id);
  const page = dossier(count, 'folded', extra, { unread, headerUnread: item => header.has(item.id),
    on: { level: (_, level) => saved.push(level), landReply: id => landings.push(id), ...hooks } });
  page.state.savedLevels.set('m1', { view: 'chat', level: 'folded' });
  page.draw();
  const visible = () => [...page.messages.keys()].filter(id => id === 'm1'
    ? page.state.sections.get('m1').dataset.headOpen === 'true' : page.shown(id));
  const control = () => page.rows('.stack-chat-more')[0];
  return { ...page, control, visible, landings, saved };
}

test('2119 a redraw leaves the Open label alone until the hidden count changes', () => {
  const fresh = new Set();
  const page = closedChat2119(4, {}, fresh);
  const button = page.control();
  let label = button.textContent;
  assert.equal(label, '4 more in this chat · Open');
  // This DOM stores text as a string. Even an identical write would replace
  // the real text node while WebKit is tracking a press.
  const writes = [];
  Object.defineProperty(button, 'textContent', {
    get() { return label; },
    set(value) { writes.push(value); label = value; },
  });
  page.draw();
  page.draw();
  assert.equal(page.control(), button);
  assert.deepEqual(writes, []);
  fresh.add('m4');
  page.draw();
  page.draw();
  assert.equal(page.control(), button);
  assert.deepEqual(writes, ['3 more in this chat · Open']);
  button.onclick();
  assert.deepEqual(page.landings, ['m4']);
  assert.equal(page.control(), undefined);
});

test('2119 closed Chat keeps all new and starred replies whole and opens at the first new one', () => {
  const fresh = new Set(['m7', 'm4', 'm5', 'm6']);
  const page = closedChat2119(10, { 2: { acts: { starred: true } }, 4: { acts: { folded: true } },
    6: { acts: { starred: true } }, 9: { author_id: reader, author_kind: 'human' } }, fresh);
  for (let pass = 0; pass < 2; pass++) {
    const before = page.visible();
    assert.deepEqual(before, ['m2', 'm4', 'm5', 'm6', 'm7']);
    for (const id of before) {
      assert.ok(drawn(page.list, id));
      assert.notEqual(page.cards.get(id).dataset.folded, 'true');
      assert.ok(page.cards.get(id).dataset.chatBubble);
    }
    assert.equal(page.recordRow(), null);
    assert.equal(page.control().textContent, '4 more in this chat · Open');
    page.control().onclick();
    assert.deepEqual(page.visible().filter(id => !before.includes(id)), ['m1', 'm8', 'm9', 'm10']);
    assert.equal(page.control(), undefined);
    assert.equal(page.landings[pass], 'm4');
    assert.equal(page.saved[pass], 'open');
    page.setTo('folded');
  }
});

test('2119 Open targets the first new bubble even when a sighting already reduced the header count', () => {
  const fresh = new Set(['m16', 'm18', 'm19']);
  const header = new Set(fresh);
  const page = closedChat2119(38, { 4: { acts: { starred: true } } }, fresh, {}, header);
  // Scrolling to the bottom can settle a receipt for the first visible
  // bubble. Its new styling stays on the page for this visit.
  header.delete('m16');
  page.draw();
  assert.deepEqual(page.visible(), ['m4', 'm16', 'm18', 'm19']);
  page.control().onclick();
  assert.deepEqual(page.landings, ['m16']);
});

test('2119 Open skips a bubble read in the Reader while its header receipt is pending', () => {
  for (const starred of [false, true]) {
    const fresh = new Set(['m16', 'm18']);
    const page = closedChat2119(20, { 16: { acts: { starred } } }, fresh, {}, new Set(fresh));
    fresh.delete('m16');
    page.draw();
    assert.deepEqual(page.visible(), ['m16', 'm18']);
    page.control().onclick();
    assert.deepEqual(page.landings, ['m18']);
  }
});

test('2119 Open makes no jump after the last visible new bubble is read', () => {
  const fresh = new Set(['m16']);
  const page = closedChat2119(20, { 16: { acts: { starred: true } } }, fresh);
  fresh.clear();
  page.draw();
  assert.deepEqual(page.visible(), ['m16']);
  page.control().onclick();
  assert.deepEqual(page.landings, []);
});

test('2119 the label follows the open Chat window, including an older own reply and excluding unloaded history', () => {
  const page = closedChat2119(20, { 3: { author_id: reader, author_kind: 'human' }, 4: { acts: { starred: true } },
    18: { yours: { note: true } } }, new Set(['m6', 'm16']), {
    earlierReplies: () => ({ remaining: 52, cursor: 2 }), chatCount: () => 5 });
  const before = page.visible();
  assert.deepEqual(before, ['m4', 'm6', 'm16', 'm18']);
  assert.equal(page.control().textContent, '5 more in this chat · Open');
  page.control().onclick();
  assert.deepEqual(page.visible().filter(id => !before.includes(id)), ['m1', 'm3', 'm17', 'm19', 'm20']);
  assert.deepEqual(page.landings, ['m6']);
});

test('2119 closed Chat has no empty disclosure and no effect on switching back to Cards', () => {
  const fresh = new Set(['m1', 'm2', 'm3']);
  const page = closedChat2119(3, {}, fresh);
  assert.deepEqual(page.visible(), ['m1', 'm2', 'm3']);
  assert.equal(page.control(), undefined);
  fresh.clear();
  page.setTo('open');
  page.setTo('folded');
  assert.deepEqual(page.visible(), []);
  assert.equal(page.control().textContent, '3 more in this chat · Open');
  page.state.savedLevels.set('m1', { view: 'cards', level: 'folded' });
  page.draw();
  assert.equal(page.control(), undefined);
  assert.equal(page.look(), dossier(3, 'folded').look());
});

test('2119 unstar and an addressed personal fold keep their place across Open', () => {
  const page = closedChat2119(12, { 2: { acts: { starred: true } }, 3: { acts: { folded: true } } },
    new Set(), { chatCount: () => 5 });
  page.messages.get('m2').acts.starred = false;
  page.state.peeked.add('m3');
  page.state.landingPeeks.add('m3');
  page.draw();
  assert.deepEqual(page.visible(), ['m2', 'm3']);
  assert.equal(page.control().textContent, '6 more in this chat · Open');
  page.control().onclick();
  assert.deepEqual(page.visible(), ['m1', 'm2', 'm3', 'm8', 'm9', 'm10', 'm11', 'm12']);
  assert.notEqual(page.cards.get('m3').dataset.folded, 'true');
  assert.deepEqual(page.landings, []);
});

test('2119 a read opening message and reply are released together off screen', () => {
  const fresh = new Set(['m1', 'm2']);
  const page = closedChat2119(4, { 1: { author_id: 'agent-a', author_kind: 'agent' } }, fresh);
  fresh.clear();
  StackFeed.prototype.cameBack.call(page, () => true);
  assert.deepEqual(page.visible(), ['m1', 'm2']);
  StackFeed.prototype.cameBack.call(page, () => false);
  assert.deepEqual(page.visible(), []);
  assert.equal(page.control().textContent, '4 more in this chat · Open');
});

test('2119 wait for the opening window before offering a count and use current unread state on tap', () => {
  let loading = true;
  const fresh = new Set(['m4', 'm5']);
  const page = closedChat2119(8, {}, fresh, { earlierReplies: () => ({ cursor: 2, remaining: 10, chatPending: () => loading }) });
  assert.equal(page.control(), undefined);
  assert.deepEqual(page.visible(), ['m4', 'm5']);
  loading = false;
  page.draw();
  assert.equal(page.control().textContent, '6 more in this chat · Open');
  fresh.delete('m4');
  page.control().onclick();
  assert.deepEqual(page.landings, ['m5']);
  assert.equal(page.visible().length, 8);
});

test('2036 the first run and its expanded paging button report only the addresses still to load', () => {
  let count = 9, loads = 0;
  const page = dossier(12, 'open', { 5: toReader }, { on: {
    unfold() {}, earlierReplies: () => ({ toYou: count, load() { loads++; } }),
  } });
  const labels = () => page.rows('.stack-earlier').map(row => row.text);
  assert.match(labels()[0], /earlier replies · 9 to you/);
  assert.equal(labels().filter(label => label.includes('to you')).length, 1);
  page.rows('.stack-run')[0].onclick({});
  assert.equal(loads, 1);
  count = 2;
  page.draw();
  const more = page.rows('.stack-run-more')[0];
  assert.equal(more.textContent, 'Load earlier replies · 2 to you');
  more.onclick();
  assert.equal(loads, 2);
  count = 0;
  page.draw();
  assert.equal(more.textContent, 'Load earlier replies');
  assert.equal(page.shown('m5'), true);
});

test('2036 overlapping history, Chat fill and a named read spend each missing address once', async () => {
  const { rememberEarlier, rememberAddressed, remainingAddressed } = await import('../web/dossier-fill.mjs');
  const paging = { replies: new Map([['m1', 30]]), earlierCounts: new Map() };
  const at = (seq, extra = {}) => message(seq, { ...toReader, stack_position: { root_id: 'm1' }, ...extra });
  const snapshot = { dossiers: [{ root_id: 'm1', message_cursor: 30, earlier_to_you: 3 }], items: [at(4), at(30)] };
  rememberAddressed(paging, snapshot);
  const stack = { id: 'm1', dossier: 'm1', head: message(1), replies: [...snapshot.items, at(31), at(2, { author_id: reader }),
    at(3, { acts: { folded: true } }), at(5, { withdrawal: true }), at(6, { addressees: [] })] };
  assert.equal(remainingAddressed(paging, stack, reader), 3);
  stack.replies.push(at(29), at(12), at(12));
  for (let pass = 0; pass < 2; pass++) {
    rememberEarlier(paging, 'm1', 12, 10);
    assert.equal(remainingAddressed(paging, stack, reader), 1);
  }
  stack.replies.push(at(10));
  assert.equal(remainingAddressed(paging, stack, reader), 0);
  assert.equal(paging.addressed.size, 0);
  rememberAddressed(paging, snapshot);
  rememberEarlier(paging, 'm1', null, 0);
  assert.equal(paging.addressed.size, 0);
});

test('2036 a promoted reply keeps the dossier count and spends its own address once', async () => {
  const { rememberAddressed, remainingAddressed } = await import('../web/dossier-fill.mjs');
  const { visibleStacks } = await import('../web/stack-order.mjs');
  const paging = { replies: new Map([['m1', 30]]) };
  const head = message(1, { intent: 'ask', withdrawal: { by: reader }, stack_position: { root_id: 'm1' } });
  const recent = message(30, { ...toReader, stack_position: { root_id: 'm1' } });
  rememberAddressed(paging, { dossiers: [{ root_id: 'm1', message_cursor: 30, earlier_to_you: 2 }],
    items: [head, recent] });
  const stack = { id: 'm1', dossier: 'm1', head, replies: [recent] };
  const visible = () => visibleStacks([stack], reader)[0];
  assert.equal(visible().id, 'm30');
  assert.equal(remainingAddressed(paging, visible(), reader), 2);
  stack.replies.unshift(message(20, toReader));
  assert.equal(visible().id, 'm20');
  assert.equal(remainingAddressed(paging, visible(), reader), 1);
  assert.equal(remainingAddressed(paging, visible(), reader), 1);
  stack.replies.unshift(message(10, toReader));
  assert.equal(remainingAddressed(paging, visible(), reader), 0);
  assert.equal(paging.addressed.size, 0);
});

test('2036 one press skips only complete duplicate pages and stops on a stale read', async () => {
  const { readPastOverlap } = await import('../web/dossier-fill.mjs');
  const seen = new Set(['m2', 'm3', 'm4', 'm5']);
  const read = async n => ({ items: [message(n - 2), message(n - 1)], next_cursor: n - 2 });
  const all = () => true;
  const cursors = pages => pages.map(({ page }) => page.next_cursor);
  assert.deepEqual(cursors(await readPastOverlap(6, seen, read, all, all)), [4, 2, 0]);
  assert.equal(seen.size, 4);
  assert.deepEqual(cursors(await readPastOverlap(6, seen, read, all, id => id !== 'm3')), [4, 2]);
  assert.deepEqual(cursors(await readPastOverlap(6, seen, async n => ({ ...await read(n), next_cursor: n }),
    all, all)), [6]);
  let current = true;
  assert.equal(await readPastOverlap(6, seen, async n => {
    current = false;
    return read(n);
  }, () => current, all), null);
});

test('2036 even without a remaining count one press can reach the older unaddressed reply', async () => {
  const { addressedOverlap, readPastOverlap } = await import('../web/dossier-fill.mjs');
  const replies = Array.from({ length: 25 }, (_, i) => message(i + 3, toReader));
  const stack = { dossier: 'm1', head: message(1), replies: [...replies, message(28), message(29)] };
  const overlap = addressedOverlap(stack, 28, reader);
  assert.deepEqual(overlap, replies.map(item => item.id));
  const history = [message(2), ...replies];
  const pages = await readPastOverlap(28, overlap, async cursor => {
    const items = history.filter(item => item.seq < cursor).slice(-12);
    return { items, next_cursor: items[0].seq === 2 ? null : items[0].seq };
  }, () => true, () => true);
  assert.deepEqual(pages.map(({ page }) => page.next_cursor), [16, 4, null]);
  assert.equal(pages.at(-1).page.items[0].id, 'm2');
  assert.equal(addressedOverlap(stack, 3, reader), null);
  assert.equal(addressedOverlap(stack, 28, 'other'), null);
});
