import test from 'node:test';
import assert from 'node:assert/strict';
import * as chatView from '../web/dossier-chat.mjs';
import { laterActs, rowsOf } from '../web/stack-order.mjs';
import { StackFeed, stackActEnvelope } from '../web/stack-feed.mjs';
import { CardScroll } from '../web/card-scroll.mjs';
import { formatWords, redrawMessageWords } from '../web/message-format.mjs';
import { TopicViews } from '../web/topic-views.mjs';
import { arrangeStacks, drawn, stackState, levelOf, reveal, setLevel } from '../web/reply-stacks.mjs';
import { miniDocument, Element } from './fixtures/mini_dom.mjs';
import { withReaderArchive } from './fixtures/reader_archive.mjs';
import { paintAwaiting } from '../web/card-reading.mjs';

// The existing small renderer fixture supplies nodes/selectors, not layout,
// native input or timing. These adapters match ui_dossier_renderer_799.
const query = Element.prototype.querySelectorAll;
Element.prototype.querySelectorAll = function(selector) {
  if (selector === '*') return [...this.descendants()];
  if (selector.includes(', ')) return [...new Set(selector.split(', ').flatMap(part => this.querySelectorAll(part)))];
  const values = [...selector.matchAll(/\[data-([\w-]+)=([^\]]+)\]/g)];
  if (values.length) return this.querySelectorAll(selector.replace(/\[data-([\w-]+)=([^\]]+)\]/g, '[data-$1]'))
    .filter(e => values.every(([, key, value]) => e.dataset[key.replace(/-([a-z])/g, (_, c) => c.toUpperCase())] === value.replace(/[\"']/g, '')));
  const parts = selector.split(' > ');
  if (parts.length > 2) return query.call(this, parts.slice(0, 2).join(' > ')).flatMap(child => child.querySelectorAll(':scope > ' + parts.slice(2).join(' > ')));
  return query.call(this, selector);
};
Object.defineProperties(Element.prototype, {
  firstElementChild: { get() { return this.children[0] ?? null; } },
  nextElementSibling: { get() { return this.parent?.children[this.parent.children.indexOf(this) + 1] ?? null; } },
  parentElement: { get() { return this.parent; } },
  style: { get() { return { setProperty() {}, removeProperty() {} }; } },
});
Element.prototype.contains = function(node) { return node === this || [...this.descendants()].includes(node); };

const position = (level, revision, acts = revision) => ({
  root_id: 'root', level, level_revision: revision, through: null, below: false,
  aside_revision: 0, name: null, name_revision: 0, join_revision: 0,
  placed: null, place_revision: 0, starred: [], at: { messages: 0, acts },
});

test('858 a stale act answer cannot reverse the reader\'s newer saved choice', () => {
  const known = { level: 'folded', level_revision: 4, folded: true, fold_revision: 2 };
  assert.deepEqual(laterActs(known, { level: 'open', level_revision: 3 }), known);
  assert.deepEqual(laterActs(known, { starred: true, star_revision: 1 }), { ...known, starred: true, star_revision: 1 });
  assert.equal(laterActs(known, { level: null, level_revision: 5 }).level, null, 'clear is a newer choice too');
});

test('858 a remote level alone refreshes every loaded fragment without moving unrelated dossiers', () => {
  const views = new TopicViews({ instanceId: 'fixture', topicId: 'topic' });
  for (const id of ['a', 'b']) views.messages.set(id, { id, stack_position: position(null, 0) });
  views.messages.set('other', { id: 'other', stack_position: { ...position(null, 0), root_id: 'other' } });
  const folded = position('folded', 1);
  assert.equal(views.learnPositions([{ message_id: 'a', stack_position: folded }]), true);
  for (const id of ['a', 'b']) assert.deepEqual(views.messages.get(id).stack_position, folded);
  assert.equal(views.messages.get('other').stack_position.level, null);
  assert.equal(views.learnPositions([{ message_id: 'b', stack_position: position(null, 0) }]), false);
  assert.equal(views.learnPositions([{ message_id: 'b', stack_position: { ...folded, at: { messages: 0, acts: 2 } } }]), false,
    'a later watermark alone does not repaint');
});

test('858 a page of replies targets the unloaded canonical root with its exact level fence', () => {
  const place = position('folded', 7), reply = { id: 'reply', stack_position: place };
  const stack = { id: 'reply', dossier: 'root', head: reply, replies: [] };
  const feed = { state: { stacks: [stack] }, messages: () => new Map([['reply', reply]]), standIns: new Map() };
  const root = StackFeed.prototype.rootOf.call(feed, stack).item;
  assert.equal(root.id, 'root');
  assert.deepEqual({ level: root.acts.level, level_revision: root.acts.level_revision }, { level: 'folded', level_revision: 7 });
  const envelope = stackActEnvelope({ instanceId: 'fixture', authority: { authority_id: 'a', authority_epoch: 2 },
    kind: 'stack.level', item: root, args: { level: 'open' }, operationId: 'one-858-choice' });
  assert.deepEqual(envelope, { v: 1, instance_id: 'fixture', operation_id: 'one-858-choice', kind: 'stack.level',
    target: { message_id: 'root' }, expected: { level_revision: 7, authority: { authority_id: 'a', authority_epoch: 2 } }, args: { level: 'open' } });
});

function renderer(level = null, revision = 0, replies = 3) {
  const doc = withReaderArchive(miniDocument()), list = doc.createElement('div'); list.root = true; list.id = 'messages';
  const root = { id: 'root', topic_id: 'topic', seq: 1, author_id: 'writer', body: 'Dossier first message',
    acts: {}, stack_position: position(level, revision) };
  const messages = new Map([['root', root]]), cards = new Map();
  for (let n = 1; n <= replies; n++) messages.set('r' + n, { ...root, id: 'r' + n, seq: n + 1,
    body: 'Reply ' + n, reply_to: 'root', acts: n === 1 ? { folded: true, fold_revision: 1 } : {} });
  for (const item of messages.values()) {
    const card = doc.createElement('button'); card.ownerDocument = doc;
    card.className = 'message-card'; card.dataset.id = item.id; card.dataset.seq = String(item.seq);
    const author = doc.createElement('span'); author.className = 'message-author'; author.textContent = item.author_id;
    const body = doc.createElement('span'); body.className = 'message-preview'; body.textContent = item.body;
    card.append(author, body); list.append(card); cards.set(item.id, card);
  }
  const draw = () => arrangeStacks(list, messages, { doc, viewer: 'reader' });
  const update = (next, rev, acts = rev) => { for (const item of messages.values()) item.stack_position = position(next, rev, acts); };
  draw();
  return { doc, list, messages, cards, draw, update, state: stackState(list) };
}

test('858 a fresh actual renderer honors the saved choice and preserves personal message folds', () => {
  const folded = renderer('folded', 1);
  assert.equal(levelOf(folded.state, 'root'), 'folded');
  assert.equal(folded.state.sections.get('root').dataset.fold, 'folded');
  assert.equal(folded.state.folded.has('r1'), true);
  const freshVisit = renderer('folded', 1);
  assert.equal(freshVisit.state.sections.get('root').dataset.fold, 'folded', 'a different list restores the Core preference');
  assert.equal(renderer(null, 0).state.sections.get('root').dataset.fold, 'open', 'ordinary default on actual336 is open');
  folded.update('open', 2); folded.draw();
  assert.equal(folded.state.sections.get('root').dataset.fold, 'open');
  assert.equal(folded.state.folded.has('r1'), true, 'opening the dossier never unfolds each message');
});

test('564 reopening after a send restores the earlier and whole replies', () => {
  const { state } = renderer('open', 1);
  const [stack] = state.stacks;
  state.earlier.add(stack.id);
  state.whole.add('r1');
  state.held.set(stack.id, 'r1');
  state.sentRows.set(stack.id, 'r3');

  assert.equal(levelOf(state, stack.id), 'folded');
  setLevel(state, stack, 'open');
  assert.equal(levelOf(state, stack.id), 'open');
  assert.equal(state.sentRows.has(stack.id), false);
  assert.equal(state.earlier.has(stack.id), true);
  assert.equal(state.whole.has('r1'), true);
  assert.equal(state.held.get(stack.id), 'r1');
});

test('564 a full-message landing can open a dossier folded by the trial', () => {
  const page = renderer('open', 1);
  page.state.sentRows.set('root', 'r3');
  page.draw();
  assert.equal(levelOf(page.state, 'root'), 'folded');
  reveal(page.cards.get('root'), { full: true });
  assert.equal(levelOf(page.state, 'root'), 'open');
});

test('564 a later send replaces the receipt and its removal releases the trial fold', () => {
  const page = renderer('open', 1);
  page.state.sentRows.set('root', 'r2');
  page.messages.get('r3').author_id = 'reader';
  page.draw();
  assert.equal(page.state.sentRows.get('root'), 'r2', 'reading a newer own reply does not replace this receipt');
  const holds = [];
  const feed = { state: page.state, stackFor: () => page.state.stacks[0], entryFor: id => page.cards.get(id),
    doc: page.doc, arrange: page.draw, hold: (paint, act, options) => { holds.push([act, options]); paint(); } };
  for (const id of ['other', 'r1', 'r2']) StackFeed.prototype.replaceDossierReceipt.call(feed, id);
  assert.deepEqual(holds, []);
  StackFeed.prototype.replaceDossierReceipt.call(feed, 'r3');
  StackFeed.prototype.replaceDossierReceipt.call(feed, 'r3');
  assert.deepEqual(holds, [[null, { incoming: true }]]);
  assert.equal(page.state.sentRows.get('root'), 'r3');
  assert.equal(levelOf(page.state, 'root'), 'folded');

  page.cards.get('r3').remove();
  page.draw();
  assert.equal(levelOf(page.state, 'root'), 'open');
});

test('858 temporary link reveal survives unchanged reads but a later explicit Core choice takes effect', () => {
  const page = renderer('folded', 1);
  reveal(page.cards.get('r2'), { open: true });
  assert.equal(levelOf(page.state, 'root'), 'open');
  for (const item of page.messages.values()) assert.equal(item.stack_position.level, 'folded', 'reveal writes no preference');
  page.update('folded', 1, 2); page.draw();
  assert.equal(levelOf(page.state, 'root'), 'open', 'a read with the same preference preserves the temporary reveal');
  page.state.kept.add('r2');
  page.update('folded', 2, 3); page.draw();
  assert.equal(levelOf(page.state, 'root'), 'folded', 'a new explicit choice supersedes the temporary view');
  assert.equal(page.state.kept.has('r2'), true, 'remote projection does not release writing/reading holds');
});

test('802 a jump shows a hidden reply without disclosing the dossier or saving a level', () => {
  const page = renderer('folded', 1);
  const levelWrites = [];
  page.state.on = { level: (...args) => levelWrites.push(args) };
  const target = page.cards.get('r2');
  const hidden = page.cards.get('r1');
  const toggle = () => page.state.sections.get('root').querySelector('.stack-toggle');
  assert.equal(target.hidden, true);
  assert.equal(hidden.hidden, true);

  reveal(target, { full: true, open: true, landing: true });
  assert.equal(target.hidden, false);
  assert.equal(hidden.hidden, true);
  assert.equal(levelOf(page.state, 'root'), 'folded');
  assert.equal(toggle().getAttribute('aria-expanded'), 'false');
  assert.deepEqual(levelWrites, []);

  page.draw();
  assert.equal(target.hidden, false, 'the peek survives later paints in this visit');
  page.messages.get('r2').acts = { folded: true, fold_revision: 1 };
  page.state.peeked.delete('r2');
  page.draw();
  assert.equal(target.hidden, false, 'a personal fold leaves the visited row in place');
  assert.equal(page.state.folded.has('r2'), true);
  reveal(target, { full: true, landing: true });
  assert.equal(page.state.folded.has('r2'), false, 'jumping here again shows the whole message');
  assert.equal(renderer('folded', 1).cards.get('r2').hidden, true, 'a fresh visit starts without the peek');
  setLevel(page.state, page.state.stacks[0], 'open');
  page.draw();
  assert.equal(toggle().getAttribute('aria-expanded'), 'true');
  assert.equal(hidden.hidden, false);
});

test('858 the existing quiet-header fallback remains a default, outside the two explicit states', () => {
  const state = { levels: new Map(), coordination: new Set(['agents']) };
  assert.equal(levelOf(state, 'ordinary'), 'open');
  assert.equal(levelOf(state, 'agents'), 'head');
  state.levels.set('agents', 'open');
  assert.equal(levelOf(state, 'agents'), 'open');
  state.levels.set('ordinary', 'head');
  assert.equal(levelOf(state, 'ordinary'), 'folded');
});

function queuedFeed() {
  const doc = miniDocument(), feed = Object.create(StackFeed.prototype), calls = [], seen = [], notices = [], failures = [];
  const root = { id: 'root', topic_id: 'topic', acts: { level: null, level_revision: 0 } };
  const reply = { id: 'reply', topic_id: 'topic', acts: {}, stack_position: position(null, 0) };
  const messages = new Map([['reply', reply]]), stack = { id: 'reply', dossier: 'root', head: reply, replies: [] };
  Object.assign(feed, { list: doc.createElement('div'), messages: () => messages, standIns: new Map(), pending: new Map(),
    drawn: new Map(), made: new WeakMap(), makes: 0, chain: Promise.resolve(), undos: [],
    instanceId: 'fixture', authority: () => ({ authority_id: 'a', authority_epoch: 2 }), viewer: 'reader',
    clock: () => 1, acted: id => seen.push(id), say: text => notices.push(text), reread: () => notices.push('reread'),
    settled() {}, failed: (act, error) => failures.push({ act, error }),
    refreshPositions: async () => { const now = feed.standIns.get('root').acts;
      reply.stack_position = position(now.level, now.level_revision); },
    commandOf: async envelope => { calls.push(envelope); assert.equal(envelope.expected.level_revision, root.acts.level_revision);
      root.acts = { level: envelope.args.level, level_revision: root.acts.level_revision + 1 };
      return { status: 'committed', result: { ...root.acts } }; },
  });
  feed.state.stacks = [stack];
  feed.arrange = () => { const projected = feed.shownMessages().get('reply').stack_position;
    feed.state.savedLevels.set('reply', { level: projected.level, revision: projected.level_revision }); };
  return { feed, stack, root, reply, messages, calls, seen, notices, failures };
}

test('858 queued rapid choices and Undo use canonical root and successive receipt fences, including null', async () => {
  const f = queuedFeed();
  f.feed.setDossierLevel(f.stack, 'folded'); f.feed.arrange();
  assert.equal(levelOf(f.feed.state, 'reply'), 'folded', 'optimistic position shows before Core answers');
  f.feed.setDossierLevel(f.stack, 'open'); f.feed.arrange();
  f.feed.undo(); f.feed.arrange();
  await f.feed.chain;
  assert.deepEqual(f.calls.map(e => [e.target.message_id, e.args.level, e.expected.level_revision]),
    [['root', 'folded', 0], ['root', 'open', 1], ['root', 'folded', 2]]);
  assert.equal(new Set(f.calls.map(e => e.operation_id)).size, 3);
  f.feed.undo(); await f.feed.chain; f.feed.arrange();
  assert.deepEqual([f.calls.at(-1).args.level, f.calls.at(-1).expected.level_revision], [null, 3]);
  assert.equal(levelOf(f.feed.state, 'reply'), 'open', 'Undo restores the ordinary default, without manufacturing head');
  assert.deepEqual(f.seen, [], 'saving/Undo itself clears no loaded arrival mark');
  assert.deepEqual(f.failures, []);
});

test('858 a refused level leaves no optimistic or visit-only saved choice', async () => {
  const f = queuedFeed();
  f.feed.commandOf = async envelope => { f.calls.push(envelope); return { status: 'refused', error: { code: 'STACK_CHANGED' } }; };
  f.feed.setDossierLevel(f.stack, 'folded'); f.feed.arrange();
  assert.equal(levelOf(f.feed.state, 'reply'), 'folded');
  await f.feed.chain; f.feed.arrange();
  assert.equal(f.feed.pending.size, 0);
  assert.equal(levelOf(f.feed.state, 'reply'), 'open');
  assert.equal(f.failures.length, 1);
  assert.equal(f.failures[0].error.envelope.operation_id, f.calls[0].operation_id);
  assert.equal(f.root.acts.level_revision, 0);
});

test('858 an unanswered command retries its exact operation and cannot reverse a later Undo', async () => {
  const f = queuedFeed(), original = f.feed.commandOf;
  let lost;
  f.feed.commandOf = async envelope => { const receipt = await original(envelope); lost = receipt; throw Error('actual reply lost after simulated Core commit'); };
  const item = f.feed.rootOf(f.stack).item;
  let failure;
  try { await f.feed.send('stack.level', item, { level: 'folded' }); } catch (error) { failure = error; }
  assert.equal(f.root.acts.level_revision, 1, 'the simulated server actually committed');
  // Another session has since undone that choice at a newer revision.
  item.acts = { level: null, level_revision: 2 };
  f.feed.commandOf = async envelope => { f.calls.push(envelope); return lost; };
  await f.feed.send('stack.level', item, { level: 'folded' }, failure.envelope);
  assert.deepEqual(f.calls[1], f.calls[0], 'same operation, payload, authority and revision');
  assert.deepEqual(item.acts, { level: null, level_revision: 2 }, 'late receipt does not reverse later Undo');
});


test('858 open inline writing remains visible across a remote collapse and releases with its own composer', () => {
  const page = renderer('open', 1);
  page.cards.get('r2').setAttribute('data-card-reply', '');
  page.cards.get('root').setAttribute('data-card-reply', '');
  page.update('folded', 2); page.draw();
  assert.equal(page.state.sections.get('root').dataset.fold, 'folded');
  assert.equal(page.state.sections.get('root').dataset.headOpen, 'true', 'first-message writing remains open');
  assert.equal(page.cards.get('r2').hidden, false, 'reply writing remains visible');
  assert.equal(page.state.folded.has('r1'), true, 'another message keeps its own fold');
  page.cards.get('r2').removeAttribute('data-card-reply');
  page.cards.get('root').removeAttribute('data-card-reply'); page.draw();
  assert.equal(page.cards.get('r2').hidden, true, 'the writing hold ends when its owner closes it');
  assert.equal(page.state.sections.get('root').dataset.headOpen, 'false');
});

test('858 writing outside the newest seven and in quiet coordination stays whole without changing its stored fold', () => {
  const root = { id: 'root', seq: 1 }, replies = Array.from({ length: 9 }, (_, n) => ({ id: 'r' + n, seq: n + 2,
    acts: { folded: n === 0 } }));
  const stack = { head: root, replies, joins: new Map() }, writing = item => item.id === 'r0';
  for (const level of ['open', 'folded', 'head']) {
    const rows = rowsOf(stack, { level, writing });
    const row = rows.find(row => row.kind === 'reply' && row.item.id === 'r0');
    assert.ok(row, 'open composer remains drawn at ' + level);
    assert.equal(row.folded, false);
    assert.ok(!rows.some(row => row.kind === 'earlier' && row.items.some(item => item.id === 'r0')));
  }
  assert.equal(replies[0].acts.folded, true, 'writing presentation does not change Core message fold');
});

test('2112 own Chat Asks stay in order with recipients, the real waiting control and no duplicate on redraw', () => {
  const { doc, list, messages, cards, state } = renderer('open', 1);
  const ask = messages.get('r3'), card = cards.get('r3');
  Object.assign(messages.get('r2'), { author_id: 'reader', body: '## Checklist\n\n- One\n- Two' });
  Object.assign(ask, { author_id: 'reader', intent: 'ask', question: {}, addressees: ['ann', 'bob'],
    awaiting_ask_reply: true, awaiting_reply: false });
  const draw = view => {
    for (const item of messages.values()) item.stack_position.view = view;
    arrangeStacks(list, messages, { doc, viewer: 'reader', nameOf: id => ({ ann: 'Ann', bob: 'Bob' })[id] ?? id,
      headerUnread: () => false, on: { paintAwaiting } });
  };
  draw('chat');
  assert.equal(cards.get('r2').dataset.chatBubble, 'own');
  assert.equal(card.dataset.chatBubble, 'own');
  assert.equal(card.hidden, false);
  assert.equal(card.parentElement, cards.get('r2').parentElement);
  const dots = card.querySelector('.waiting-silence');
  assert.equal(dots.getAttribute('aria-label'), 'Waiting for a reply');
  assert.equal(card.querySelector('.chat-ask-to').textContent, 'Asks Ann, Bob');
  draw('chat');
  assert.equal(card.querySelector('.waiting-silence'), dots);
  assert.equal(card.querySelectorAll('.chat-ask-to').length, 1);
  ask.awaiting_reply = true;
  for (let i = 0; i < 2; i++) {
    draw('cards');
    assert.equal(card.querySelector('.chat-ask-to'), null);
    assert.equal(card.querySelectorAll('.waiting-silence').length, 1, 'Cards keeps the general wait immediately');
    draw('chat');
    assert.equal(card.querySelector('.chat-ask-to').textContent, 'Asks Ann, Bob');
    assert.equal(card.querySelectorAll('.waiting-silence').length, 1);
  }
  ask.acts = { folded: true, fold_revision: 1 };
  draw('chat');
  assert.equal(state.folded.has(ask.id), true);
  assert.equal(card.dataset.chatBubble, 'own');
  assert.equal(card.dataset.chatAsk, undefined);
  assert.equal(card.querySelector('.chat-ask-to'), null);
  ask.acts = { folded: false, fold_revision: 2 };
  draw('chat');
  assert.equal(state.folded.has(ask.id), false);
  assert.equal(card.querySelector('.chat-ask-to').textContent, 'Asks Ann, Bob');
  assert.equal(card.querySelectorAll('.waiting-silence').length, 1);
  ask.awaiting_reply = false;
  ask.added_edit_asks = ['cal'];
  draw('chat');
  assert.equal(card.dataset.chatRun, 'last');
  assert.equal(card.querySelector('.chat-ask-to').textContent, 'Asks Ann, Bob · asks cal (added in an edit)');
  ask.intent = 'tell';
  draw('chat');
  assert.equal(card.querySelector('.chat-ask-to').textContent, 'To Ann, Bob · asks cal (added in an edit)');
  ask.intent = 'ask';
  delete ask.added_edit_asks;
  state.writing.add(ask.id);
  draw('chat');
  assert.equal(card.dataset.chatBubble, 'own');
  state.writing.delete(ask.id);
  ask.awaiting_ask_reply = false;
  ask.addressees = ['ann'];
  draw('chat');
  assert.equal(card.querySelector('.chat-ask-to').textContent, 'Asks Ann');
  assert.equal(card.querySelector('.waiting-silence'), null);
  draw('cards');
  assert.equal(card.querySelector('.reply-wait'), null);
  assert.equal(card.dataset.chatBubble, undefined);
  draw('chat');
  ask.withdrawal = {};
  draw('chat');
  assert.equal(card.hidden, true, 'withdrawn own Ask stays out of the conversation');
  assert.equal(list.querySelector('.stack-replies').querySelector('.chat-ask-to'), null);
});

test('1907 switching the actual renderer preserves the opening and a personal reply fold', () => {
  const page = renderer('open', 1);
  const { cards, state, messages } = page;
  const root = cards.get('root'), first = cards.get('r2'), last = cards.get('r3');
  for (const item of messages.values()) item.stack_position.view = 'chat';
  page.draw();
  assert.equal(state.sections.get('root').dataset.view, 'chat');
  assert.ok(state.folded.has('r1'));
  assert.equal(cards.get('r1').dataset.chatBubble, 'peer');
  assert.equal(cards.get('r1').dataset.chatRun, 'first');
  assert.equal(cards.get('r1').dataset.chatFace, undefined);
  assert.equal(cards.get('r1').querySelector('.folded-words').textContent, 'Reply 1');
  assert.equal(root.dataset.chatBubble, undefined);
  assert.equal(root.dataset.chatCard, undefined);
  assert.equal(first.dataset.chatRun, 'middle');
  assert.equal(last.dataset.chatRun, 'last');
  assert.equal(last.dataset.chatFace, 'WR');
  assert.equal(first.querySelectorAll('.chat-surface').length, 1);
  messages.get('r3').body = 'p'.repeat(601);
  page.draw();
  assert.equal(last.dataset.chatBubble, 'peer');
  assert.equal(last.dataset.chatRun, 'last');
  messages.get('r3').preview = true;
  page.draw();
  assert.equal(last.dataset.chatBubble, undefined);
  assert.equal(last.dataset.chatCard, 'peer');
  assert.equal(last.dataset.chatFace, 'WR');
  assert.equal(last.querySelectorAll('.chat-surface').length, 0);
  assert.equal(first.dataset.chatRun, 'last');
  assert.equal(first.dataset.chatFace, 'WR');
  for (const item of messages.values()) item.stack_position.view = 'cards';
  page.draw();
  assert.equal(state.sections.get('root').dataset.view, 'cards');
  assert.ok(state.folded.has('r1'));
  assert.equal(cards.get('r1').dataset.chatBubble, undefined);
  assert.equal(cards.get('r1').querySelector('.chat-surface'), null);
  assert.equal(cards.get('r1').dataset.folded, 'true');
  for (const card of cards.values()) {
    assert.equal(card.dataset.chatCard, undefined);
    assert.equal(card.dataset.chatFace, undefined);
  }
  assert.equal(first.dataset.chatBubble, undefined);
  assert.equal(first.querySelectorAll('.chat-surface').length, 0);
});

test('2115 folded rich, file-only and between-agent replies keep their Chat sides and personal fold', () => {
  const { cards, messages, draw, state } = renderer('open', 1);
  for (const item of messages.values()) item.stack_position.view = 'chat';
  Object.assign(messages.get('r1'), { author_id: 'reader', body: '# First line\n\nMore' });
  Object.assign(messages.get('r2'), { body: '', attachments: [{ id: 'f', name: 'Pier.pdf' }], acts: { folded: true } });
  Object.assign(messages.get('r3'), { author_id: 'guide', author_kind: 'agent', addressees: ['writer'],
    body: 'Take the ferry.\nMeet on board.', acts: { folded: true } });
  draw();
  for (const [id, side, words] of [['r1', 'own', 'First line'], ['r2', 'peer', 'Pier.pdf'], ['r3', 'outline', 'Take the ferry.']]) {
    const card = cards.get(id);
    assert.equal(card.dataset.chatBubble, side);
    assert.equal(card.dataset.folded, 'true');
    assert.equal(card.querySelector('.folded-words').textContent, words);
  }
  const note = cards.get('r3'), surface = note.querySelector('.chat-surface');
  assert.equal(note.dataset.chatFace, 'GU');
  state.peeked.add('r3');
  draw();
  assert.equal(note.querySelector('.message-folded'), null);
  assert.equal(note.querySelector('.chat-surface'), surface);
  assert.equal(note.dataset.chatBubble, 'outline');
  assert.equal(messages.get('r3').acts.folded, true);
});

test('2113 the Chat cap batches new previews, skips unchanged rows and retires stale controls', () => {
  const { doc, cards, messages, draw } = renderer('open', 1, 4);
  let measure;
  const observed = new Set(), events = [];
  doc.defaultView = { ResizeObserver: class {
    constructor(callback) { assert.equal(measure, undefined); measure = callback; }
    observe(words) { observed.add(words); events.push('observe'); }
    unobserve(words) { observed.delete(words); }
  } };
  const a = cards.get('r2'), b = cards.get('r3');
  messages.get('r4').author_id = 'reader';
  for (const item of messages.values()) item.stack_position.view = 'chat';
  const words = card => card.querySelector('.message-preview');
  const more = card => card.querySelector('.chat-more');
  for (const card of [a, b]) Object.defineProperty(words(card), 'scrollHeight', { get() {
    events.push('read ' + card.dataset.id);
    assert.equal(more(a), null, 'all reads precede the first button');
    return card === a ? 265 : 240;
  } });
  draw();
  assert.deepEqual(events, ['observe', 'observe']);
  assert.deepEqual([...observed], [words(a), words(b)]);
  measure([...observed].map(target => ({ target, contentRect: { width: 140, height: 240 } })));
  assert.deepEqual(events.slice(2), ['read r2', 'read r3']);
  assert.equal(more(b), null);
  const button = more(a);
  assert.equal(button.getAttribute('aria-controls'), words(a).id);
  events.length = 0;
  for (let i = 0; i < 2; i++) {
    assert.equal(button.textContent, 'Show more');
    button.onclick({ stopPropagation() {} });
    draw();
    assert.equal(more(a), button);
    assert.equal(button.getAttribute('aria-expanded'), 'true');
    assert.equal(button.textContent, 'Show less');
    button.onclick({ stopPropagation() {} });
    assert.equal(button.getAttribute('aria-expanded'), 'false');
  }
  assert.deepEqual(events, []);
  messages.get('r2').body = 'Edited.';
  draw();
  assert.deepEqual(events, ['observe']);
  assert.equal(more(a), null);
  for (const item of messages.values()) item.stack_position.view = 'cards';
  draw();
  assert.equal(observed.size, 0);
  measure([{ target: words(a), contentRect: { width: 140, height: 240 } }]);
  assert.equal(more(a), null);
  assert.equal(a.dataset.chatCap, undefined);
});

test('2113 New opens before measurement and a same-size text redraw rechecks clipping', async () => {
  const { doc, cards, messages, draw } = renderer('open', 1, 2);
  const card = cards.get('r2'), item = messages.get('r2'), words = card.querySelector('.message-preview');
  const scroll = new CardScroll({});
  let measure, observations = 0;
  doc.defaultView = { getComputedStyle: () => ({ lineHeight: '20px' }), ResizeObserver: class {
    constructor(callback) { measure = height => callback([{ target: words, contentRect: { width: 180, height } }]); }
    observe(target) { assert.equal(target, words); observations++; }
    unobserve() {}
  } };
  for (const message of messages.values()) message.stack_position.view = 'chat';
  words.ownerDocument = doc;
  Object.defineProperty(words, 'childNodes', { get() { return this.children; } });
  formatWords(words, item.body, { displayRules: [] });
  draw();
  assert.equal(await scroll.showFull(card, item), true);
  assert.equal(card.dataset.chatCap, 'open');
  measure(320);
  assert.equal(card.querySelector('.chat-more').textContent, 'Show less');
  measure(240);
  assert.equal(card.querySelector('.chat-more'), null);
  redrawMessageWords(words, [], { showChanges: true });
  assert.equal(observations, 2);
  Object.defineProperty(words, 'scrollHeight', { value: 260 });
  measure(240);
  assert.ok(scroll.clipped(card, item));
  assert.equal(card.querySelector('.chat-more').textContent, 'Show more');
  await scroll.showFull(card, item);
  assert.equal(scroll.clipped(card, item), false);
  assert.equal(card.querySelector('.chat-more').textContent, 'Show less');
  for (let i = 0; i < 2; i++) {
    item.acts = { folded: true, fold_revision: 2 * i + 1 };
    draw();
    assert.equal(card.querySelector('.chat-more'), null);
    assert.equal(card.dataset.chatCap, undefined);
    item.acts = { folded: false, fold_revision: 2 * i + 2 };
    draw();
    measure(240);
    assert.equal(card.querySelector('.chat-more').textContent, 'Show more');
  }
});

test('1907 Reply holds the bubble and omits only the opening context until Cards returns', () => {
  const { cards, messages, draw, state } = renderer('open', 1);
  const card = cards.get('r3'), item = messages.get('r3');
  Object.assign(item, { author_kind: 'agent', reply_to_author: 'writer',
    reply_basis: { reason: 'All of it.', reason_format: 2 }, body: '> All of it.\n\nHere is my reply.' });
  const view = mode => {
    for (const message of messages.values()) message.stack_position.view = mode;
    draw();
  };
  view('chat');
  const surface = card.querySelector('.chat-surface');
  assert.ok(surface);
  assert.equal(card.dataset.chatOpening, 'prefix');
  assert.equal(card.dataset.replyEcho, undefined);
  card.setAttribute('data-card-reply', '');
  draw();
  assert.ok(state.writing.has('r3'));
  assert.equal(card.querySelector('.chat-surface'), surface);
  assert.equal(card.dataset.chatRun, 'last');
  assert.equal(card.dataset.chatOpening, 'prefix');
  card.removeAttribute('data-card-reply');
  card.setAttribute('data-card-edit', '');
  draw();
  assert.equal(card.dataset.chatBubble, undefined);
  assert.equal(card.dataset.chatOpening, undefined);
  card.removeAttribute('data-card-edit');
  item.reply_to = 'r2';
  draw();
  assert.equal(card.dataset.chatOpening, undefined);
  assert.equal(card.dataset.replyParentVisible, '');
  assert.equal(card.dataset.replyEcho, undefined);
  item.reply_to = 'root';
  delete item.reply_basis;
  draw();
  assert.equal(card.dataset.chatOpening, 'plain', 'an authored blockquote stays visible');
  view('cards');
  assert.equal(card.dataset.chatOpening, undefined);
  assert.equal(card.dataset.replyEcho, '');
  assert.equal(card.querySelectorAll('.chat-surface').length, 0);
});

test('1907 earlier parent links follow the answering bubble and reset in Cards', () => {
  const { cards, messages, list, state, draw } = renderer('open', 1, 4);
  for (const message of messages.values()) message.stack_position.view = 'chat';
  messages.get('r1').acts = {};
  Object.assign(messages.get('r3'), { reply_to: 'r1', reply_to_author: 'writer' });
  Object.assign(messages.get('r4'), { reply_to: 'r2', reply_to_author: 'writer', author_id: 'reader' });
  const landed = [];
  state.on = { landReply: id => landed.push(id) };
  draw();
  const links = list.querySelectorAll('.reply-echo');
  assert.deepEqual(links.map(link => link.dataset.chatSide), ['peer', 'own']);
  for (const link of links) link.onclick();
  assert.deepEqual(landed, ['r1', 'r2']);
  assert.equal(cards.get('r4').dataset.replyParentVisible, undefined);
  for (const message of messages.values()) message.stack_position.view = 'cards';
  draw();
  assert.deepEqual(list.querySelectorAll('.reply-echo').map(link => link.dataset.chatSide), [undefined, undefined]);
});

test('2155 a pending reply to an older message keeps the saved Chat link outside its bubble', () => {
  const { doc, list, messages, state, draw } = renderer('open', 1, 2);
  for (const message of messages.values()) message.stack_position.view = 'chat';
  const parent = messages.get('r1'), now = Date.now();
  Object.assign(parent, { acts: {}, whisper: false, body: 'Can you check the gate before we leave?' });
  messages.get('r2').sent_ms = now - 3600000;
  const landed = [];
  state.on = { landReply: id => landed.push(id) };
  draw();
  const replies = list.querySelector('.stack-replies');
  const card = doc.createElement('div'), heading = doc.createElement('span');
  card.ownerDocument = doc;
  card.className = 'message-card pending-send';
  card.dataset.pendingSend = 'local';
  heading.className = 'message-author';
  card.append(heading);
  replies.append(card);
  const local = { topic_id: 'topic', body: 'Yes', author_id: 'reader', reply_to: 'r1', reply_to_author: 'writer' };
  const paint = () => {
    chatView.rememberPendingReply(card, local, now);
    chatView.refreshPendingChat(replies, [card]);
    return replies.querySelector('.reply-echo');
  };
  const echo = paint(), divider = replies.querySelector('.chat-time-break');
  assert.equal(echo.dataset.chatSide, 'own');
  assert.equal(echo.dataset.chatParent, 'peer');
  assert.equal(echo.querySelector('.reply-echo-excerpt').dataset.words, parent.body);
  assert.equal(card.dataset.replyEcho, '');
  assert.equal(divider.nextElementSibling, echo);
  assert.equal(echo.nextElementSibling, card);
  assert.equal(chatView.pendingReplyStart(card), divider);
  assert.equal(paint(), echo, 'repaint keeps the same link');
  echo.onclick();
  assert.deepEqual(landed, ['r1']);
  const question = messages.get('r2');
  Object.assign(question, { whisper: false, question: {}, options: ['Yes', 'No'] });
  draw();
  local.reply_to = question.id;
  assert.equal(paint(), null, 'a full question ends the run but is still adjacent');
  assert.equal(card.dataset.replyParentVisible, '');
  assert.equal(card.dataset.chatRun, 'only');
  local.reply_to = parent.id;
  assert.ok(paint());
  parent.whisper = true;
  assert.equal(paint(), null, 'a private parent cannot appear on a public send');
  assert.equal(card.dataset.replyEcho, undefined);
  parent.whisper = false;
  parent.withdrawal = {};
  assert.equal(paint().querySelector('.reply-echo-excerpt').dataset.words, '');
  delete parent.withdrawal;
  for (const view of ['cards', 'chat']) {
    for (const message of messages.values()) message.stack_position.view = view;
    draw();
    assert.equal(Boolean(paint()), view === 'chat');
    assert.equal(replies.querySelectorAll('.reply-echo').length, Number(view === 'chat'));
  }
  chatView.releasePendingReply(card);
  assert.equal(card.dataset.replyEcho, undefined);
  assert.equal(replies.querySelector('.reply-echo'), null);
  assert.equal(replies.querySelector('.chat-time-break'), null);
});

test('1907 Chat repeats the words for a shared parent and Cards keeps its compact marker', () => {
  const { cards, messages, list, state, draw } = renderer('open', 1, 4);
  messages.get('r1').acts = {};
  for (const id of ['r3', 'r4']) Object.assign(messages.get(id), { reply_to: 'r1', reply_to_author: 'writer' });
  messages.get('r4').author_id = 'reader';
  const landed = [];
  state.on = { landReply: id => landed.push(id) };
  for (const view of ['cards', 'chat', 'cards', 'chat']) {
    for (const message of messages.values()) message.stack_position.view = view;
    draw();
    const links = list.querySelectorAll('.reply-echo');
    const markers = cards.get('r4').querySelectorAll('.reply-echo-marker');
    if (view === 'cards') {
      assert.equal(links.length, 1);
      assert.equal(markers.length, 1);
      assert.equal(links[0].dataset.chatParent, undefined);
    } else {
      assert.equal(markers.length, 0);
      assert.deepEqual(links.map(link => link.dataset.chatSide), ['peer', 'own']);
      for (const link of links) {
        assert.equal(link.dataset.chatParent, 'peer');
        assert.equal(link.dataset.echoWords, '');
        assert.equal(link.querySelector('.reply-echo-excerpt').dataset.words, 'Reply 1');
        link.onclick();
      }
    }
  }
  assert.deepEqual(landed, ['r1', 'r1', 'r1', 'r1']);
  for (const withdrawal of [{}, null]) {
    messages.get('r1').withdrawal = withdrawal;
    draw();
    assert.equal(list.querySelectorAll('.reply-echo').length, 2);
    for (const link of list.querySelectorAll('.reply-echo')) {
      assert.equal(link.dataset.echoWords, withdrawal ? undefined : '');
      assert.equal(link.querySelector('.reply-echo-excerpt').dataset.words, withdrawal ? '' : 'Reply 1');
    }
  }
});

test('2110 Chat breaks at one hour before the pointer, ends the sender run and resets in Cards', () => {
  const { cards, messages, list, draw } = renderer('open', 1, 5);
  const hour = 3600000, first = Date.UTC(2026, 11, 29, 9);
  const times = [first - 3 * hour, first, first + hour - 1, first + 2 * hour - 1, first + 2 * hour, first + 4 * hour];
  for (const item of messages.values()) item.sent_ms = times[item.seq - 1];
  messages.get('r1').acts = {};
  Object.assign(messages.get('r3'), { reply_to: 'r1', reply_to_author: 'writer' });
  const breaks = () => list.querySelectorAll('.chat-time-break');
  for (const view of ['chat', 'cards', 'chat', 'cards']) {
    for (const item of messages.values()) item.stack_position.view = view;
    draw();
    if (view === 'cards') { assert.equal(breaks().length, 0); continue; }
    const [stamp, last] = breaks();
    assert.deepEqual(breaks().map(n => Number(n.dataset.ms)), [times[3], times[5]]);
    const rows = stamp.parent.children;
    assert.equal(rows[rows.indexOf(stamp) + 1], list.querySelector('.reply-echo'));
    assert.equal(rows[rows.indexOf(stamp) + 2], cards.get('r3'));
    assert.equal(rows[rows.indexOf(last) + 1], cards.get('r5'));
    assert.equal(cards.get('r2').dataset.chatRun, 'last');
    assert.equal(cards.get('r3').dataset.chatRun, 'first');
    draw();
    assert.equal(breaks()[0], stamp, 'reuse the label on a repaint');
  }
});

test('2110 revealing hidden replies recalculates the gap from the preceding visible reply', () => {
  const page = chatPage(), base = Date.UTC(2026, 11, 27);
  for (const message of page.messages.values()) message.sent_ms = base + message.seq * 15 * 60000;
  page.messages.get('r4').acts = { starred: true, star_revision: 1 };
  const breaks = () => page.list.querySelectorAll('.chat-time-break');
  page.chat();
  assert.equal(page.fourth.hidden, false);
  assert.equal(page.cards.get('r8').hidden, true);
  assert.deepEqual(breaks().map(n => Number(n.dataset.ms)), [page.messages.get('r9').sent_ms]);
  page.earlier().onclick();
  assert.equal(page.cards.get('r8').hidden, false);
  assert.equal(breaks().length, 0);
});

test('2110 full Cards in Chat count and a missing or reversed timestamp cannot create a gap', () => {
  const { messages, list, cards, draw } = renderer('open', 1, 6);
  const times = [0, 3600000, 7200000, undefined, 18000000, 14400000, 14400001];
  for (const item of messages.values()) {
    item.sent_ms = times[item.seq - 1];
    item.stack_position.view = 'chat';
  }
  messages.get('r2').body = '## Ordinary heading';
  draw();
  assert.equal(cards.get('r2').dataset.chatBubble, 'peer');
  assert.deepEqual(list.querySelectorAll('.chat-time-break').map(n => Number(n.dataset.ms)), [7200000]);
  messages.get('r2').preview = true;
  draw();
  assert.equal(cards.get('r2').dataset.chatBubble, undefined);
  assert.deepEqual(list.querySelectorAll('.chat-time-break').map(n => Number(n.dataset.ms)), [7200000]);
  Object.assign(messages.get('r2'), { preview: false, question: {}, options: ['Yes', 'No'] });
  draw();
  assert.equal(cards.get('r2').dataset.chatBubble, undefined);
  assert.equal(cards.get('r2').dataset.chatCard, 'peer');
  assert.deepEqual(list.querySelectorAll('.chat-time-break').map(n => Number(n.dataset.ms)), [7200000]);
});

test('2108 a Chat pointer replaces just its own leading parent quote and resets on every redraw', () => {
  const { cards, messages, draw } = renderer('open', 1, 4);
  const parent = messages.get('r1'), reply = messages.get('r3'), card = cards.get('r3');
  parent.acts = {};
  const body = '> Reply 1\n\nSee below.\n\n> Other words.';
  Object.assign(reply, { reply_to: parent.id, reply_to_author: 'writer', body,
    reply_basis: { source: { kind: 'message', id: parent.id, revision: 1 }, excerpt: 'Reply 1' } });
  for (const view of ['chat', 'cards', 'chat', 'cards']) {
    for (const item of messages.values()) item.stack_position.view = view;
    draw();
    assert.equal(card.dataset.replyEcho, view === 'chat' ? 'quote' : '');
    assert.equal(reply.body, body);
    parent.withdrawal = {};
    draw();
    assert.equal(card.dataset.replyEcho, '', 'a withdrawal label has no excerpt');
    delete parent.withdrawal;
  }
  for (const item of messages.values()) item.stack_position.view = 'chat';
  reply.reply_basis.source.id = 'r2';
  draw();
  assert.equal(card.dataset.replyEcho, '', 'a different source is not the parent');
  reply.reply_basis.source.id = parent.id;
  reply.body = '> Other words.\n\nSee below.';
  draw();
  assert.equal(card.dataset.replyEcho, '', 'a nonmatching leading quote stays');
  reply.body = body;
  reply.reply_to = 'r2';
  draw();
  assert.equal(card.dataset.replyEcho, undefined, 'an adjacent parent has no pointer');
});

test('2108 an authored parent quotation needs a matching pointer and a reply after it', () => {
  const { cards, messages, draw } = renderer('open', 1, 4);
  for (const item of messages.values()) item.stack_position.view = 'chat';
  messages.get('r1').acts = {};
  const reply = messages.get('r4');
  Object.assign(reply, { reply_to: 'r1', reply_to_author: 'writer', author_id: 'reader' });
  for (const [body, expected] of [
    ['> Reply 1\n\nYes.', 'quote'], ['> Reply 1', ''], ['> Other words.\n\nYes.', ''],
    ['An answer.\n\n> Reply 1', ''], ['> Reply 1 extra\n\nOkay.', ''],
  ]) {
    reply.body = body;
    draw();
    assert.equal(cards.get('r4').dataset.replyEcho, expected, body);
  }
});

test('2108 the pointer follows a cited passage, but never conceals a superseded quotation', () => {
  const { cards, messages, draw, list } = renderer('open', 1, 4);
  for (const item of messages.values()) item.stack_position.view = 'chat';
  const parent = messages.get('r1'), reply = messages.get('r3');
  Object.assign(parent, { acts: {}, body: 'Which path?\n\nTake **red**.', revision: 1 });
  Object.assign(reply, { reply_to: parent.id, reply_to_author: 'writer',
    body: '> Take **red**.\n\nOn my way.', reply_basis: {
      source: { kind: 'message', id: parent.id, revision: 1 }, excerpt: 'Take **red**.' } });
  const check = (words, marker) => {
    draw();
    assert.equal(cards.get('r3').dataset.replyEcho, marker);
    assert.equal(list.querySelector('.reply-echo-excerpt').dataset.words, words);
  };
  check('Take red.', 'quote');
  Object.assign(parent, { body: 'Take blue.', revision: 2 });
  check('Take blue.', '');
  Object.assign(parent, { body: 'New plan.\n\nTake **red**.', revision: 3 });
  check('Take red.', 'quote');
  delete reply.reply_basis;
  reply.body = '> Take **red**.\nOn my way.';
  check('Take red.', 'quote');
  reply.body = '> Take **red**.\n\nOn my way.';
  reply.reply_basis = { source: { kind: 'message', id: parent.id, revision: 3 },
    reason: 'Take **red**.', reason_format: 2 };
  check('New plan.', '');
});

test('1907 a complete Cards layout respects the selected Chat tail and local Earlier pages', () => {
  const page = renderer('open', 1, 20);
  let count = 7;
  page.state.on = { chatCount: () => count };
  for (const item of page.messages.values()) item.stack_position.view = 'chat';
  const bubbles = () => [...page.cards.values()].filter(card => card.dataset.chatBubble).length;
  const earlier = () => page.list.querySelectorAll('.stack-earlier').find(node => node.textContent.startsWith('··· '));
  page.draw();
  assert.equal(bubbles(), 7);
  assert.equal(earlier().textContent, '··· 13 earlier replies');
  earlier().onclick();
  assert.equal(bubbles(), 19);
  assert.equal(earlier().textContent, '··· 1 earlier reply');
  count = 5;
  page.draw();
  assert.equal(bubbles(), 5);
  assert.equal(earlier().textContent, '··· 15 earlier replies');
});

function chatPage() {
  const page = renderer('open', 1, 15);
  const draw = held => arrangeStacks(page.list, page.messages, {
    doc: page.doc, viewer: 'reader', headerUnread: () => false,
    on: { chatCount: () => 7, heldReply: () => held },
  });
  const earlier = () => page.list.querySelectorAll('.stack-earlier').find(node => node.textContent.startsWith('··· '));
  const chat = held => {
    for (const item of page.messages.values()) item.stack_position.view = 'chat';
    draw(held);
  };
  const checkVisibility = () => {
    for (const [id, card] of page.cards) assert.equal(drawn(page.list, id), !card.hidden, id);
  };
  return { ...page, draw, chat, earlier, checkVisibility, fourth: page.cards.get('r4') };
}

test('1907 switching from Cards keeps the thumbed reading anchor outside the seven-reply tail', () => {
  const page = chatPage();
  page.messages.get('r4').reactions = { thumbs: ['reader'] };
  page.draw();
  assert.equal(drawn(page.list, 'r4'), true);
  page.chat('r4');
  assert.equal(page.fourth.hidden, false);
  page.draw(); // The saved-view receipt no longer has a synchronous reading hold.
  assert.equal(page.fourth.hidden, false);
  assert.equal(page.earlier().textContent, '··· 7 earlier replies');
  page.checkVisibility();
});

test('1907 removing a star in another tab never hides the visible Chat reply or grows Earlier', () => {
  const page = chatPage();
  const reply = page.messages.get('r4');
  reply.acts = { starred: true, star_revision: 1 };
  page.chat();
  assert.equal(page.fourth.hidden, false);
  assert.equal(page.earlier().textContent, '··· 7 earlier replies');
  page.messages.set(reply.id, { ...reply, acts: { starred: false, star_revision: 2 } });
  page.draw();
  assert.equal(page.fourth.hidden, false);
  assert.equal(page.earlier().textContent, '··· 7 earlier replies');
  page.checkVisibility();
});

test('1907 drawn follows the painted Chat rows before and after Earlier and the return to Cards', () => {
  const page = chatPage();
  page.chat();
  assert.equal(page.cards.get('r4').hidden, true);
  assert.equal(page.earlier().textContent, '··· 8 earlier replies');
  page.checkVisibility();
  page.earlier().onclick();
  assert.equal(page.fourth.hidden, false);
  page.checkVisibility();
  page.update('open', 2);
  page.draw();
  assert.equal(page.state.sections.get('root').dataset.view, 'cards');
  assert.equal(drawn(page.list, 'r4'), false);
});

test('1907 Earlier skips visible stars when revealing one reply or a full page', () => {
  for (const size of [20, 33]) {
    const page = renderer('open', 1, size);
    page.messages.get('r1').acts = {};
    page.state.on = { chatCount: () => 7 };
    for (const item of page.messages.values()) item.stack_position.view = 'chat';
    for (let i = 1; i <= 12; i++) page.messages.get('r' + (size === 20 ? i + 1 : 2 * i)).acts.starred = true;
    const earlier = () => page.list.querySelectorAll('.stack-earlier').find(node => node.textContent.startsWith('··· '));
    page.draw();
    assert.equal(earlier().textContent, size === 20 ? '··· 1 earlier reply' : '··· 14 earlier replies');
    earlier().onclick();
    if (size === 33) {
      assert.equal(earlier().textContent, '··· 2 earlier replies');
      assert.equal(page.cards.get('r3').hidden, true);
      assert.equal(page.cards.get('r5').hidden, false);
      earlier().onclick();
    }
    assert.equal(earlier(), undefined);
    assert.equal(page.cards.get('r1').hidden, false);
  }
});

test('1907 a stale positions read and a refused second switch leave the committed Chat view painted', async () => {
  const f = queuedFeed();
  const old = { ...position('open', 0), view: 'cards' };
  f.reply.stack_position = old;
  f.feed.commandOf = async request => {
    f.calls.push(request);
    if (f.calls.length === 2) return { status: 'refused', error: { code: 'STACK_CHANGED' } };
    return { status: 'committed', result: { level: 'open', level_revision: 1, view: 'chat' } };
  };
  f.feed.refreshPositions = async () => { f.reply.stack_position = { ...old }; };
  f.feed.setDossierView(f.stack, 'chat');
  f.feed.setDossierView(f.stack, 'cards');
  await f.feed.chain;
  f.feed.arrange();
  const shown = f.feed.shownMessages().get('reply').stack_position;
  assert.equal(shown.view, 'chat');
  assert.equal(shown.level_revision, 1);
  assert.equal(f.failures.length, 1);
  const page = renderer('open', 1);
  for (const item of page.messages.values()) item.stack_position = shown;
  page.draw();
  assert.equal(page.state.sections.get('root').dataset.view, 'chat');
});

test('1907 rapid view changes on a fragment write just the view to its canonical root', async () => {
  const f = queuedFeed();
  const receipt = { level: 'open', level_revision: 0, view: 'cards' };
  Object.assign(f.reply.stack_position, receipt);
  f.feed.commandOf = async request => {
    f.calls.push(request);
    receipt.level_revision++;
    receipt.view = request.args.view;
    return { status: 'committed', result: { ...receipt } };
  };
  f.feed.refreshPositions = async () => { Object.assign(f.reply.stack_position, receipt); };
  assert.ok(f.feed.setDossierView(f.stack, 'chat'));
  assert.equal(f.feed.shownMessages().get('reply').stack_position.view, 'chat');
  assert.ok(f.feed.setDossierView(f.stack, 'cards'));
  assert.equal(f.feed.shownMessages().get('reply').stack_position.view, 'cards');
  await f.feed.chain;
  assert.deepEqual(f.calls.map(e => [e.target.message_id, e.args, e.expected.level_revision]),
    [['root', { view: 'chat' }, 0], ['root', { view: 'cards' }, 1]]);
  assert.deepEqual(f.failures, []);
});
