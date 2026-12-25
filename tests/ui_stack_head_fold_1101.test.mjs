// Actual renderer/menu/handler data checks; native layout, gestures and Core
// persistence are separate. The command double keeps records apart from DOM.
import test from 'node:test';
import assert from 'node:assert/strict';
import { miniDocument, Element } from './fixtures/mini_dom.mjs';
import { withReaderArchive } from './fixtures/reader_archive.mjs';
import { arrangeStacks, stackState, setLevel, headClick, reveal, regroupDossierAfterReply, repaintStackReading } from '../web/reply-stacks.mjs';
import { StackFeed } from '../web/stack-feed.mjs';

const query = Element.prototype.querySelectorAll;
Element.prototype.querySelectorAll = function(selector) {
  if (selector === '*') return [...this.descendants()];
  if (selector.includes(', ')) return [...new Set(selector.split(', ').flatMap(part => this.querySelectorAll(part)))];
  const parts = selector.split(' > ');
  if (parts.length > 2) return query.call(this, parts.slice(0, 2).join(' > ')).flatMap(child => child.querySelectorAll(':scope > ' + parts.slice(2).join(' > ')));
  return query.call(this, selector);
};
Object.defineProperties(Element.prototype, {
  ownerDocument: { get() { return this.document; } },
  firstElementChild: { get() { return this.children[0] ?? null; } },
  nextElementSibling: { get() { return this.parent?.children[this.parent.children.indexOf(this) + 1] ?? null; } },
  parentElement: { get() { return this.parent; } },
  style: { get() { return { setProperty() {}, removeProperty() {} }; } },
});
Element.prototype.contains = function(node) { return node === this || [...this.descendants()].includes(node); };
Element.prototype.after = function(node) { this.parent.insertBefore(node, this.nextElementSibling); };

function fixture({ records = new Map(), count = 14, note = false, starred = false } = {}) {
  const doc = withReaderArchive(miniDocument()), list = doc.createElement('div'); list.root = true;
  const messages = new Map(), cards = new Map(), commands = [];
  const add = seq => {
    const id = 'm' + seq;
    if (!records.has(id)) records.set(id, { folded: false, fold_revision: 0, starred: seq === 1 && starred });
    const item = { id, seq, topic_id: 'isolated-1101', author_id: seq === 1 ? 'you' : 'other',
      body: 'Exact first line ' + seq + '\nSecond line stays.', reply_to: seq === 1 ? null : 'm1',
      acts: structuredClone(records.get(id)), yours: { note: seq === 1 && note } };
    const card = doc.createElement('button'); card.className = 'message-card'; card.dataset.id = id; card.dataset.seq = String(seq);
    const author = doc.createElement('span'); author.className = 'message-author';
    const body = doc.createElement('span'); body.className = 'message-preview'; body.textContent = item.body;
    card.append(author, body); list.append(card); messages.set(id, item); cards.set(id, card); card.scrollIntoView = () => {};
  };
  for (let i = 1; i <= count; i++) add(i);
  const state = stackState(list), draw = () => arrangeStacks(list, messages, { doc, viewer: 'you' });
  const feed = Object.assign(Object.create(StackFeed.prototype), { doc, list, undos: [], hold: paint => paint(),
    actsOf: id => messages.get(id).acts, entryFor: id => cards.get(id), arrange: draw,
    remember(action) { this.undos.push(action); }, focusOn() {}, say() {}, refuseFold: reason => ({ refused: reason }),
    act(kind, item, args) {
      assert.equal(kind, 'message.fold');
      const before = records.get(item.id), kept = { ...before, folded: args.folded, fold_revision: before.fold_revision + 1 };
      records.set(item.id, kept); item.acts = structuredClone(kept);
      commands.push({ kind, id: item.id, args, previous: before.fold_revision, revision: kept.fold_revision });
      return { recorded: true };
    } });
  draw();
  const head = () => cards.get('m1'), section = () => state.sections.get('m1');
  const earlier = () => section().querySelector('.stack-earlier');
  const openEarlier = () => { const button = earlier(); assert.ok(button); button.onclick({ pointerType: 'mouse' }); };
  const menu = () => feed.menuItems(messages.get('m1'), { reader: true }).first.find(item => item.key === 'fold');
  return { doc, list, state, messages, cards, records, commands, draw, add, feed, head, section, earlier, openEarlier, menu };
}
function whole(f) {
  assert.equal(f.section().dataset.headOpen, 'true');
  assert.notEqual(f.head().dataset.folded, 'true', 'the first message is not the personal folded row');
  assert.notEqual(f.head().dataset.earlier, 'true', 'no second temporary single line replaces the unfolded first message');
  assert.equal(f.head().querySelector('.message-earlier'), null);
  assert.equal(f.menu().label, 'Fold');
}
function folded(f) {
  assert.equal(f.head().dataset.folded, 'true');
  assert.notEqual(f.head().dataset.earlier, 'true');
  assert.equal(f.head().querySelector('.message-folded').children[1].textContent, 'Exact first line 1');
  assert.equal(f.menu().label, 'Unfold');
}

test('1719 a cover visit releases transient replies at either saved level without saving a fold', () => {
  for (const level of ['open', 'folded']) {
    const { feed, state, commands } = fixture({ count: 3 });
    const saved = { root: 'm1', revision: 2, level };
    state.savedLevels.set('m1', { ...saved });
    const holds = [state.peeked, state.landingPeeks, state.reading, state.kept, state.unreadKept];
    for (const held of holds) held.add('m2');
    state.on = { ...state.on, level: () => assert.fail('saved a visit fold') };
    feed.foldForCover('m3');
    assert.equal(state.levels.get('m1'), 'folded');
    for (const held of holds) assert.equal(held.has('m2'), false);
    assert.deepEqual(state.savedLevels.get('m1'), saved);
    assert.deepEqual(commands, []);
  }
});

test('1230 a resident switch rebuilds a dossier when a loaded outside row has just joined it', () => {
  for (const joining of [false, true]) {
    const f = fixture({ count: 3 });
    f.messages.get('m2').reply_to = null;
    f.messages.get('m3').reply_to = null;
    f.draw();
    f.state.singleDossierRoot = 'm1';
    f.section().hasAttribute = name => f.section().getAttribute(name) !== null;
    f.section().setAttribute('data-center-dossier', '');
    if (joining) f.messages.get('m3').reply_to = 'm2';

    const projection = { has: id => f.messages.has(id), get: id => f.messages.get(id) };
    const reused = repaintStackReading(f.list, ['m2'], projection, { center: 'm2', records: f.messages });
    assert.equal(reused, !joining);
    assert.equal(f.state.singleDossierRoot, joining ? 'm1' : 'm2');
  }
});

test('556 one context row per parent, with a time link on later nonadjacent replies', () => {
  const f = fixture({ count: 5 }), landed = [];
  const original = Object.assign(f.messages.get('m1'), { author_kind: 'agent', sent_ms: Date.UTC(2026, 10, 27, 18, 12) });
  for (const id of ['m2', 'm3', 'm4', 'm5']) {
    Object.assign(f.messages.get(id), { reply_to_author: original.author_id, reply_to_excerpt: 'Existing excerpt' });
  }
  setLevel(f.state, f.state.stacks[0], 'open');
  arrangeStacks(f.list, f.messages, { doc: f.doc, colorOf: item => item === original ? 'cyan' : null,
    on: { landReply: id => landed.push(id) } });
  const echoes = f.section().querySelectorAll('.reply-echo');
  assert.deepEqual(echoes.map(button => button.nextElementSibling.dataset.id), ['m3']);
  assert.equal(f.cards.get('m2').dataset.replyEcho, undefined);
  assert.equal(f.cards.get('m3').dataset.replyEcho, '');
  assert.equal(echoes[0].dataset.id, undefined);
  assert.ok(echoes[0].classList.contains('agent-cyan'));
  assert.match(echoes[0].getAttribute('aria-label'), /^Go to you's message from /);
  assert.equal(echoes[0].querySelector('.reply-echo-excerpt').dataset.words, 'Exact first line 1');
  assert.equal(echoes[0].textContent, '', 'generated context does not enter message selections');
  echoes[0].onclick();
  for (const id of ['m4', 'm5']) {
    const preview = f.cards.get(id).querySelector('.message-preview');
    const marker = preview.firstElementChild;
    assert.equal(marker.className, 'reply-echo-marker');
    assert.match(marker.dataset.words, /^↩ .* [AP]M$/);
    assert.match(marker.getAttribute('aria-label'), /^Go to you's message from /);
    assert.equal(marker.textContent, '', 'generated context stays outside selected source words');
    marker.onclick({ stopPropagation() {} });
  }
  assert.deepEqual(landed, ['m1', 'm1', 'm1']);
  assert.equal(f.section().querySelector('[data-id=m1]'), f.head());
});

test('556 open runs stay in place and only an explicit first-run expansion requests an older page', () => {
  const f = fixture({ count: 14 }), oldest = f.cards.get('m2'), inner = f.cards.get('m7');
  let loads = 0, cursor = 'older';
  f.messages.get('m6').acts.starred = true;
  Object.assign(f.messages.get('m2'), { sent_ms: Date.UTC(2026, 11, 6, 11) });
  const options = { doc: f.doc, viewer: 'you', headerUnread: () => false, on: {
    earlierReplies: () => cursor && { cursor, load: () => ++loads },
  } };
  const draw = () => arrangeStacks(f.list, f.messages, options);
  draw();
  const [first, middle] = f.section().querySelectorAll('.stack-run');
  assert.equal(first.children[0].textContent, '··· earlier replies');
  assert.equal(first.getAttribute('aria-expanded'), 'false');
  assert.equal(middle.children[0].textContent, '··· 7 replies');
  assert.equal(oldest.hidden, true);
  assert.equal(inner.hidden, true);
  assert.equal(loads, 0);

  middle.focus();
  middle.onclick();
  assert.equal(f.doc.activeElement, middle);
  assert.equal(middle.getAttribute('aria-expanded'), 'true');
  assert.equal(middle.children[0].textContent, 'Fold these 7');
  assert.equal(inner.hidden, false);
  assert.equal(inner.dataset.earlier, 'true');
  assert.equal(oldest.hidden, true);
  assert.equal(loads, 0);
  middle.onclick();
  assert.equal(inner.hidden, true);
  assert.equal(f.doc.activeElement, middle);

  first.focus();
  first.onclick();
  assert.equal(first.getAttribute('aria-expanded'), 'true');
  assert.equal(oldest.hidden, false);
  assert.equal(loads, 1);
  cursor = null;
  f.messages.get('m2').acts.starred = true;
  draw();
  assert.equal(first.isConnected, false);
  assert.equal(f.doc.activeElement.getAttribute('aria-expanded'), 'true', 'focus follows the expanded first run when its first reply is kept');
  assert.equal(f.cards.get('m3').dataset.earlier, 'true');
});

test('556 sending regroups read exchanges while keeping an entire run that intersects the viewport', () => {
  const f = fixture({ count: 9 });
  const parent = f.cards.get('m2'), answer = f.cards.get('m3');
  f.messages.get('m3').reply_to = 'm2';
  f.messages.get('m3').unread = true;
  f.messages.get('m6').acts.starred = true;
  f.doc.defaultView = { innerHeight: 100 };
  for (const card of f.cards.values()) card.getBoundingClientRect = () => ({ top: 150, bottom: 160, height: 10 });
  answer.getBoundingClientRect = () => ({ top: 95, bottom: 105, height: 10 });
  const draw = () => arrangeStacks(f.list, f.messages, { doc: f.doc, viewer: 'you',
    headerUnread: item => item.unread === true });
  draw();
  assert.equal(parent.hidden, false);
  assert.equal(answer.hidden, false);
  const [, middle] = f.section().querySelectorAll('.stack-run');
  middle.onclick();
  f.messages.get('m3').unread = false;
  draw();
  assert.equal(answer.hidden, false, 'reading preserves the open layout');

  f.add(10); f.messages.get('m10').author_id = 'you';
  f.cards.get('m10').getBoundingClientRect = () => ({ top: 150, bottom: 160, height: 10 });
  assert.equal(regroupDossierAfterReply(f.list, 'm1'), true);
  draw();
  assert.equal(parent.hidden, false, 'the visible answer protects the previously kept cards');
  assert.notEqual(answer.dataset.earlier, 'true', 'an adjacent explicit run does not shrink the visible answer');
  assert.equal(f.cards.get('m5').hidden, true, 'a run already collapsed stays collapsed');
  answer.getBoundingClientRect = () => ({ top: 150, bottom: 160, height: 10 });
  f.add(11); f.messages.get('m11').author_id = 'you';
  assert.equal(regroupDossierAfterReply(f.list, 'm1'), true);
  draw();
  assert.equal(parent.hidden, true);
  assert.equal(answer.hidden, true);
  assert.equal(f.cards.get('m11').hidden, false);
});

test('54 a closed dossier echoes a hidden original and omits withdrawn or restricted words', () => {
  const f = fixture({ count: 5 }), parent = f.messages.get('m1');
  Object.assign(f.messages.get('m5'), { reply_to_author: parent.author_id, reply_to_excerpt: 'Existing excerpt' });
  setLevel(f.state, f.state.stacks[0], 'head');
  f.draw();
  assert.equal(f.section().dataset.headOpen, 'false');
  const echo = () => f.section().querySelector('.reply-echo');
  assert.equal(echo()?.nextElementSibling.dataset.id, 'm5');
  parent.withdrawal = { by: parent.author_id };
  f.draw();
  assert.equal(echo()?.querySelector('.reply-echo-excerpt').dataset.words, '');
  assert.match(echo()?.querySelector('.reply-echo-detail').dataset.words, /withdrawn/);
  f.messages.get('m5').reply_to_author = null;
  f.draw();
  assert.equal(echo(), null);
  assert.equal(f.cards.get('m5').dataset.replyEcho, undefined);
});

test('54 an unsent original keeps the cue and takes focus to its dossier', () => {
  const f = fixture({ count: 5 }), parent = f.messages.get('m1'), landed = [];
  Object.assign(f.messages.get('m5'), { reply_to_author: parent.author_id, reply_to_excerpt: 'Words removed by Unsend',
    reply_to_removal: { kind: 'unsent' } });
  f.cards.get('m1').remove();
  f.messages.delete('m1');
  arrangeStacks(f.list, f.messages, { doc: f.doc, on: { landReply: id => landed.push(id) } });
  const echo = f.list.querySelector('.reply-echo'), section = echo.closest('.reply-stack');
  section.scrollIntoView = options => { section.scrollRequested = options.block; };
  assert.equal(echo.querySelector('.reply-echo-excerpt').dataset.words, '');
  assert.match(echo.querySelector('.reply-echo-detail').dataset.words, /withdrawn/);
  assert.match(echo.getAttribute('aria-label'), /^Go to the dossier for /);
  echo.onclick();
  assert.deepEqual(landed, []);
  assert.equal(section.scrollRequested, 'nearest');
  assert.equal(f.doc.activeElement, section);
});

test('54 an unloaded original uses its authorized time, agent tint and withdrawal cue', () => {
  const f = fixture({ count: 5 }), item = f.messages.get('m5');
  Object.assign(item, { reply_to_author: 'agent', reply_to_author_kind: 'agent',
    reply_to_sent_ms: Date.UTC(2026, 10, 27, 18, 12), reply_to_excerpt: 'Off-page excerpt', reply_to_withdrawn: false });
  f.cards.get('m1').remove();
  f.messages.delete('m1');
  const draw = () => arrangeStacks(f.list, f.messages, { doc: f.doc,
    colorOf: parent => parent.author_kind === 'agent' ? 'cyan' : null });
  draw();
  const echo = f.list.querySelector('.reply-echo');
  assert.match(echo.getAttribute('aria-label'), /^Go to agent's message from /);
  assert.ok(echo.classList.contains('agent-cyan'));
  assert.equal(echo.querySelector('.reply-echo-excerpt').dataset.words, 'Off-page excerpt');
  item.reply_to_withdrawn = true;
  draw();
  assert.equal(echo.querySelector('.reply-echo-excerpt').dataset.words, '');
  assert.match(echo.querySelector('.reply-echo-detail').dataset.words, /withdrawn/);
});

test('1101 opening Earlier messages shows an unfolded first message whole and keeps earlier replies as rows', () => {
  const f = fixture(); assert.equal(f.section().dataset.headOpen, 'false');
  const held = f.state.held.get('m1'); f.openEarlier(); whole(f);
  assert.equal(f.cards.get('m2').dataset.earlier, 'true');
  assert.equal(f.cards.get('m8').dataset.earlier, undefined);
  f.add(15); f.draw(); whole(f);
  assert.equal(f.state.held.get('m1'), held, 'a later arrival never recounts the newest seven');
  assert.equal(f.cards.get('m2').dataset.earlier, 'true'); assert.deepEqual(f.commands, []);
});

test('1101 the actual menu Fold then Unfold changes the kept fold and draws whole again, including fresh views', () => {
  const records = new Map([['m1', { folded: true, fold_revision: 4, starred: false }]]), f = fixture({ records });
  f.openEarlier(); folded(f); f.menu().act(); whole(f);
  assert.deepEqual(records.get('m1'), { folded: false, fold_revision: 5, starred: false });
  assert.equal(f.messages.get('m1').body, 'Exact first line 1\nSecond line stays.');
  let fresh = fixture({ records }); fresh.openEarlier(); whole(fresh);
  fresh.menu().act(); folded(fresh);
  assert.deepEqual(records.get('m1'), { folded: true, fold_revision: 6, starred: false });
  const reloaded = fixture({ records }); reloaded.openEarlier(); folded(reloaded);
  reloaded.menu().act(); whole(reloaded);
  assert.deepEqual(records.get('m1'), { folded: false, fold_revision: 7, starred: false });
  assert.deepEqual([...f.commands, ...fresh.commands, ...reloaded.commands].map(x => [x.args.folded, x.previous, x.revision]),
    [[false, 4, 5], [true, 5, 6], [false, 6, 7]]);
});

test('1101 head title/rename/read handlers, closed earlier control and dossier level retain their meanings', () => {
  const f = fixture(), original = f.head(); f.openEarlier();
  const body = original.querySelector('.message-preview');
  assert.equal(headClick(f.list, original, { target: body }), false, 'whole message words continue to the reader/selection owner');
  const title = original.querySelector('.stack-head');
  assert.equal(headClick(f.list, original, { target: title }), true);
  assert.equal(f.section().dataset.fold, 'folded'); assert.equal(f.section().dataset.headOpen, 'false');
  assert.equal(f.commands.length, 0, 'title changes no saved personal fold');
  setLevel(f.state, f.state.stacks[0], 'open'); f.draw();
  assert.equal(f.section().dataset.headOpen, 'false'); assert.ok(f.earlier(), 'closed earlier control still represents the hidden head');
  f.openEarlier(); whole(f); assert.equal(f.head(), original, 'no message node is replaced');
});

test('1101 star, own-note and link-peek exceptions retain their existing fold record without exposing earlier replies', () => {
  for (const option of [{ starred: true }, { note: true }]) {
    const records = new Map([['m1', { folded: true, fold_revision: 3, starred: Boolean(option.starred) }]]), f = fixture({ ...option, records });
    f.openEarlier(); assert.notEqual(f.head().dataset.folded, 'true'); assert.notEqual(f.head().dataset.earlier, 'true');
    assert.equal(records.get('m1').fold_revision, 3); assert.equal(records.get('m1').folded, true); assert.deepEqual(f.commands, []);
  }
  const f = fixture({ records: new Map([['m1', { folded: true, fold_revision: 2, starred: false }]]) });
  reveal(f.head(), { full: true });
  assert.equal(f.section().dataset.headOpen, 'true'); assert.notEqual(f.head().dataset.folded, 'true');
  assert.equal(f.state.earlier.has('m1'), false); assert.equal(f.cards.get('m2').hidden, true);
  assert.deepEqual(f.records.get('m1'), { folded: true, fold_revision: 2, starred: false }); assert.deepEqual(f.commands, []);
});

// Item 1146: the renderer's temporary reveal is distinct from the saved fold.
// These handler/renderer checks make no native gesture or timing claim.
test('1146 Fold closes a saved-folded peek without a command, notice or undo', () => {
  const records = new Map([['m1', { folded: true, fold_revision: 7, starred: false }]]);
  const f = fixture({ records }), notices = [], focuses = [];
  f.feed.say = words => notices.push(['say', words]);
  f.feed.status = words => notices.push(['status', words]);
  f.feed.focusOn = id => focuses.push(id);
  f.feed.refuseFold = StackFeed.prototype.refuseFold;
  reveal(f.head(), { full: true });
  assert.equal(f.state.peeked.has('m1'), true);
  assert.notEqual(f.head().dataset.folded, 'true', 'the revealed body starts open');
  assert.equal(f.feed.setFold(f.messages.get('m1'), true), true, 'closing the peek is a handled action');
  assert.equal(f.state.peeked.has('m1'), false);
  assert.equal(f.head().dataset.folded, 'true', 'the real renderer restores the personal folded row');
  assert.equal(f.head().querySelector('.message-folded').children[1].textContent, 'Exact first line 1');
  assert.deepEqual(records.get('m1'), { folded: true, fold_revision: 7, starred: false });
  assert.deepEqual(f.commands, []);
  assert.deepEqual(f.feed.undos, []);
  assert.deepEqual(notices, []);
  assert.deepEqual(focuses, ['m1']);
  reveal(f.head(), { full: true });
  assert.equal(f.feed.setFold(f.messages.get('m1'), true, { focus: false }), true);
  assert.deepEqual(focuses, ['m1'], 'the existing focus option is respected');
});

test('1146 a starred reveal retains the existing Fold refusal and stays open', () => {
  const records = new Map([['m1', { folded: true, fold_revision: 8, starred: true }]]);
  const f = fixture({ records }), item = f.messages.get('m1');
  reveal(f.head(), { full: true });
  const reason = f.feed.foldReason(item, true);
  assert.ok(reason);
  assert.notEqual(reason, 'Already folded.');
  assert.deepEqual(f.feed.setFold(item, true), { refused: reason });
  assert.equal(f.state.peeked.has('m1'), false);
  assert.notEqual(f.head().dataset.folded, 'true');
  assert.deepEqual(records.get('m1'), { folded: true, fold_revision: 8, starred: true });
  assert.deepEqual(f.commands, []);
});

test('448 landing on an open starred dossier keeps its level without arranging stacks again', () => {
  const f = fixture({ count: 2, starred: true });
  let draws = 0;
  const countArrangements = () => {
    const arrange = f.state.again;
    f.state.again = () => { draws++; arrange(); };
  };
  countArrangements();
  assert.equal(f.section().dataset.headOpen, 'true');
  assert.equal(f.state.levels.has('m1'), false);
  assert.equal(reveal(f.head(), { full: true }), f.head());
  assert.equal(f.state.levels.get('m1'), 'open');
  assert.equal(draws, 0);

  setLevel(f.state, f.state.stacks[0], 'folded');
  f.draw();
  assert.equal(f.section().dataset.fold, 'folded');
  assert.equal(f.section().dataset.headOpen, 'true', 'the starred opening message stays whole under the closed header');
  assert.notEqual(f.head().dataset.earlier, 'true');
  assert.notEqual(f.head().dataset.folded, 'true');
  countArrangements();
  reveal(f.head(), { full: true });
  assert.equal(f.section().dataset.fold, 'open');
  assert.equal(f.section().dataset.headOpen, 'true');
  assert.equal(draws, 1);

  const ordinary = fixture({ count: 2 });
  setLevel(ordinary.state, ordinary.state.stacks[0], 'folded');
  ordinary.draw();
  assert.equal(ordinary.section().dataset.headOpen, 'false', 'an unstarred opening message still closes');
});

test('1146 an unfolded reveal still sends the ordinary saved fold and keeps Undo', () => {
  const f = fixture(), item = f.messages.get('m1');
  reveal(f.head(), { full: true });
  assert.equal(f.state.peeked.has('m1'), false);
  assert.deepEqual(f.feed.setFold(item, true), { recorded: true });
  assert.equal(f.state.peeked.has('m1'), false);
  assert.equal(f.head().dataset.folded, 'true');
  assert.deepEqual(f.commands.map(({ kind, id, args }) => ({ kind, id, args })),
    [{ kind: 'message.fold', id: 'm1', args: { folded: true } }]);
  assert.equal(f.feed.undos.length, 1);
  f.feed.undos[0]();
  assert.equal(f.records.get('m1').folded, false);
});
