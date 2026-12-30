// Contracts below the browser. No native gesture, layout or rendering claim.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import * as order from '../web/stack-order.mjs';
import * as stacks from '../web/reply-stacks.mjs';
import { miniDocument, Element } from './fixtures/mini_dom.mjs';
import { readNow } from '../web/card-reading.mjs';
import { Marks } from '../web/marks.mjs';
import { VisitNew } from '../web/visit-new.mjs';
import { TopicViews } from '../web/topic-views.mjs';
import { revisionOf } from '../web/message-edit-writing.mjs';
import { replyPill } from '../web/reply-pill.mjs';

const app = await readFile(new URL('../web/app.mjs', import.meta.url), 'utf8');
const file = new URL('../web/reply-stacks.mjs', import.meta.url);
const renderer = (await readFile(file, 'utf8')).replace(/from '(\.\/[^']+)'/g, (_, p) => 'from ' + JSON.stringify(new URL(p, file).href));
const { paintHead } = await import('data:text/javascript;base64,' + Buffer.from(renderer + '\nexport { paintHead };').toString('base64'));
Object.defineProperties(Element.prototype, {
  firstElementChild: { get() { return this.children[0] ?? null; } },
  parentElement: { get() { return this.parent; } },
  ownerDocument: { get() { return this.document; } },
});
const item = (id, seq, extra = {}) => ({ id, seq, topic_id: 'fixture-topic', body: 'Exact ' + id, author_id: 'fixture-writer', unread: true, ...extra });
const root = item('z-head', 10), oldest = item('r-last-alphabet', 20), middle = item('r-middle', 30), newest = item('a-newest', 40);
const stack = () => ({ id: root.id, dossier: root.id, head: { ...root }, replies: [{ ...middle }, { ...newest }, { ...oldest }], joins: new Map() });

test('781 greatest New sequence wins, including a head with newer replies; input order stays exact', () => {
  const s = stack(), before = structuredClone(s);
  assert.equal(typeof order.newestNew, 'function', 'the header needs an actual newest-New selection rule');
  const unread = new Set([root.id, oldest.id, middle.id, newest.id]), take = () => order.newestNew(s, each => unread.has(each.id));
  const result = [];
  while (take()) { result.push(take().id); unread.delete(take().id); }
  assert.deepEqual(result, [newest.id, middle.id, oldest.id, root.id]);
  assert.deepEqual(s, before, 'selection must not sort/mutate the dossier');
  assert.equal(take(), null);
});

test('781 actual header routes New before folding; ordinary tab and words retain their acts', () => {
  const doc = miniDocument(), list = doc.createElement('div'), section = doc.createElement('div'), card = doc.createElement('button');
  section.className = 'reply-stack'; section.dataset.stack = root.id; section.dataset.headOpen = 'true';
  card.dataset.id = root.id; list.append(section); section.append(card);
  const row = doc.createElement('span'), mark = doc.createElement('span'); row.className = 'stack-head'; mark.className = 'stack-act stack-new stack-new-action'; mark.dataset.stackAct = 'new'; row.append(mark); card.append(row);
  const state = stacks.stackState(list), s = stack(), calls = [], acted = [];
  Object.assign(state, { stacks: [s], sections: new Map([[s.id, section]]), on: { newest: (...args) => calls.push(args), acted: id => acted.push(id) }, again: () => calls.push('fold') });
  state.levels.set(s.id, 'open');
  assert.equal(stacks.headClick(list, card, { target: mark }), true);
  assert.deepEqual(calls, [[s, mark]], 'red New performs the explicit message act, never a generic tab fold');
  assert.equal(state.levels.get(s.id), 'open');
  assert.deepEqual(acted, [], 'New retains its confirmed-receipt action path');
  calls.length = 0; stacks.headClick(list, card, { target: row }); assert.deepEqual(calls, ['fold']);
  assert.deepEqual(acted, [root.id], 'hiding the first message by its title clears only that message');
  section.dataset.headOpen = 'true'; state.levels.set(s.id, 'open');
  assert.equal(stacks.headClick(list, card, { target: card }), false, 'words still reach their existing Reader handler');
});

test('781 real header renderer derives count from unread messages and removes it at zero', () => {
  const doc = miniDocument(); doc.getElementById = () => null;
  const section = doc.createElement('section'), card = doc.createElement('button'), s = stack();
  section.append(card);
  const unread = new Set([oldest.id, middle.id, newest.id]);
  const state = { renaming: null, checking: new Map() };
  const paint = () => paintHead(card, s, section, { state, open: true, starred: false, unread: each => unread.has(each.id), nameOf: id => id, doc });
  assert.equal(section.dataset.stackNewRoom, undefined);
  for (const [id, expected] of [[newest.id, ' · 3 new'], [middle.id, ' · 2 new'], [oldest.id, ' · 1 new']]) {
    paint(); const mark = card.querySelector('.stack-fresh'); assert.equal(mark.textContent, expected);
    assert.equal(mark.dataset.stackAct, 'new'); assert.equal(mark.getAttribute('role'), 'button');
    unread.delete(id);
  }
  paint(); assert.equal(card.querySelector('.stack-new-action'), null);
  assert.equal(section.dataset.stackNewRoom, '', 'the section retains its New badge space through the visit');
  unread.add(root.id); paint(); assert.equal(card.querySelector('.stack-new').textContent, 'New');
});

test('526 one dossier count follows confirmed sighting while the card keeps its visit look', () => {
  const doc = miniDocument(); doc.getElementById = () => null;
  const section = doc.createElement('section'), card = doc.createElement('button'), s = stack(), viewer = 'fixture-reader';
  section.append(card);
  s.replies[1].unread = false; // Core settled this agent-to-agent delivery on send.
  s.replies[2].author_id = viewer;
  const views = new TopicViews({ instanceId: 'fixture', topicId: root.topic_id, reader: viewer });
  for (const message of [s.head, ...s.replies]) views.messages.set(message.id, message);
  const unread = message => !readNow(message, { viewer });
  const state = { renaming: null, checking: new Map(), headerUnread: message => views.unreadForDossier(message, false) };
  const paint = () => paintHead(card, s, section, { state, open: true, unread, nameOf: id => id, doc });
  paint();
  assert.equal(card.querySelector('.stack-fresh').textContent, ' · 2 for you');
  assert.equal(card.querySelectorAll('.stack-new-action').length, 1);
  const reading = views.dossierReading(10, 30, [root.id, middle.id, oldest.id]);
  const receipt = { status: 'committed', recorded: true, result: { topic_id: root.topic_id, from_seq: 10, seq: 40 } };
  assert.deepEqual(views.confirmDossierReading(reading, { ...receipt, recorded: false }), []);
  s.replies[0].revision = 2;
  s.replies[0].replied = { id: 'old-reply' };
  assert.equal(unread(s.replies[0]), false, 'the prior reply still governs the card appearance');
  assert.deepEqual(views.confirmDossierReading(reading, receipt), [root.id]);
  paint();
  assert.equal(card.querySelector('.stack-fresh').textContent, ' · 1 for you');
  assert.equal(unread(s.head), true, 'seeing the head does not change its visit look');
  const revisedReading = views.dossierReading(30, 30, [middle.id]);
  assert.deepEqual(revisedReading.reopened, [30]);
  assert.deepEqual(views.confirmDossierReading(revisedReading, receipt), [middle.id]);
  paint();
  assert.equal(card.querySelector('.stack-new-action'), null);
});

test('526 only a recorded thumbs-up settlement clears the matching header revision', async () => {
  const viewer = 'fixture-reader';
  const views = new TopicViews({ instanceId: 'fixture', topicId: root.topic_id, reader: viewer });
  views.dossierPaging = {};
  const painted = [], item = { ...middle, revision: 2 };
  views.messages.set(item.id, item);
  let receipt = { status: 'committed', recorded: true, result: {
    message_id: item.id, topic_id: root.topic_id, thumbed: true, settled: true,
  } };
  let duringThumb = () => {};
  const bindings = { views, stackFeed: { say() {}, updateReading: ids => painted.push(...ids) },
    topic: { kind: 'topic' }, listAccessEpoch: 1, revisionOf, clearVisitNew() {},
    placeLineAfresh: () => views.placeAfresh(),
    beginTiming() {}, commitReload: null, reactions: { thumb: async () => { duringThumb(); return receipt; } },
  };
  const source = app.slice(app.indexOf('async function thumbMessage('), app.indexOf('function paintReaderThumb$()'));
  const thumb = new Function(...Object.keys(bindings), source + '\nreturn thumbMessage;')(...Object.values(bindings));
  receipt.recorded = false;
  await thumb(item, true);
  assert.equal(views.unreadForDossier(item, false), true);
  receipt.recorded = true;
  duringThumb = () => views.messages.set(item.id, { ...item, revision: 3 });
  await thumb(item, true);
  const revised = views.messages.get(item.id);
  assert.equal(views.unreadForDossier(revised, false), true);
  duringThumb = () => {};
  await thumb(revised, true);
  assert.equal(views.unreadForDossier(revised, false), false);
  assert.deepEqual(painted, [item.id]);
});

test('526 a reply settles the matching delivery and an older reply cannot clear an edit', () => {
  const viewer = 'fixture-reader';
  const views = new TopicViews({ instanceId: 'fixture', topicId: root.topic_id, reader: viewer });
  const reply = { author_id: viewer, reply_to: middle.id, sent_ms: 10 };
  views.messages.set(middle.id, middle);
  views.learnDossierReply(reply);
  assert.equal(views.unreadForDossier(middle, false), false);
  const revised = { ...middle, revision: 2, edited_ms: 20 };
  views.messages.set(middle.id, revised);
  views.learnDossierReply(reply);
  assert.equal(views.unreadForDossier(revised, false), true);
  views.learnDossierReply({ ...reply, sent_ms: 21 });
  assert.equal(views.unreadForDossier(revised, false), false);
});

test('526 a cover receipt clears its exact delivery even when the Record opens during the read', () => {
  const views = new TopicViews({ instanceId: 'fixture', topicId: root.topic_id, reader: 'fixture-reader' });
  const receipt = { status: 'committed', recorded: true, result: {
    topic_id: root.topic_id, from_seq: middle.seq, seq: middle.seq,
  } };
  const capture = () => views.dossierReading(middle.seq, middle.seq, [], { id: middle.id, revision: 1 });
  const admitted = capture();
  views.messages.set(middle.id, middle);
  assert.deepEqual(views.confirmDossierReading(admitted, receipt), [middle.id]);
  assert.equal(views.unreadForDossier(middle, false), false);
  views.messages.delete(middle.id);
  const later = capture();
  assert.deepEqual(views.confirmDossierReading(later, receipt), []);
  assert.equal(views.unreadForDossier(middle, false), false);
  assert.equal(views.unreadForDossier({ ...middle, revision: 2 }, false), true);
});

function appFixture({ headNew = false, failure = false, marked = false, short = false, waiting = false, floating = null } = {}) {
  const s = stack(); s.head.unread = headNew; if (short) s.replies = [{ ...oldest, unread: false }];
  const messages = new Map([s.head, ...s.replies].map(each => [each.id, each]));
  const entries = new Map();
  const visitNew = new VisitNew('fixture-reader');
  const doc = { visibilityState: 'visible', hasFocus: () => true, addEventListener() {} }, openedIds = new Set(), sent = [], shown = [], focuses = [], focusCalls = [], lights = [], reveals = [];
  let serial = 0, fail = failure, epoch = 1, blockWhole = null, wholeWait = null, afterSend = null, afterRepaint = null, repaints = 0;
  const makeEntry = id => {
    const card = { dataset: { id }, isConnected: true,
      closest: selector => selector === '.reply-stack' ? { dataset: { fold: 'folded' } } : null,
      querySelector: () => ({ revision: revisionOf(messages.get(id)) }) };
    card.focus = () => {
      focusCalls.push(id);
      // A browser does not move focus or emit another focus event when the
      // already-focused node is focused again. Keep calls separately visible.
      if (doc.activeElement === card) return;
      doc.activeElement = card; focuses.push(id);
    };
    return card;
  };
  for (const id of messages.keys()) entries.set(id, makeEntry(id));
  const api = { command: async (envelope, options) => {
    sent.push(structuredClone(envelope));
    if (afterSend) afterSend();
    const identity = { operation_id: envelope.operation_id, instance_id: envelope.instance_id, kind: envelope.kind };
    if (fail === 'refused') return { ...identity, recorded: true, status: 'rejected', error: { code: 'FORBIDDEN' } };
    if (fail) return { recorded: false, operation_id: envelope.operation_id, status: 'unknown' };
    if (envelope.kind === 'topic.read_through') assert.equal(typeof options?.automaticRead, 'function');
    return { ...identity, recorded: true, status: 'committed', result: envelope.kind === 'message.mark'
      ? { message_id: envelope.target.message_id, mark_revision: envelope.expected.mark_revision + 1, topic_id: 'fixture-topic' }
      : { topic_id: 'fixture-topic', from_seq: envelope.args.from_seq, seq: envelope.args.seq, seen_revisions: envelope.args.seen_revisions } };
  } };
  const marks = new Marks({ api, instanceId: 'fixture', authority: () => ({ authority_id: 'a', authority_epoch: 'e' }), doc, win: {}, id: () => 'mark-' + ++serial });
  if (marked) marks.learn(short ? root.id : newest.id, 1);
  const cardRead = each => readNow(each, { viewer: 'fixture-reader', opened: openedIds.has(each.id), marked: marks.state(each.id)?.marked });
  const registry = { disposed: false, runtime: { current: { authority_id: 'a', authority_epoch: 'e' } } };
  const writing = { body: 'Unsent exact\nwords', destination: 'elsewhere', images: ['kept'], guard: 'retained' }, beforeWriting = structuredClone(writing);
  const pending = waiting ? s.replies.splice(s.replies.findIndex(each => each.id === newest.id), 1) : [];
  const messageWindows = floating && { hasWindows: true, isMoved: id => id === floating,
    land: id => id === floating ? entries.get(id) : null };
  const bindings = { messageEntries: entries, messageWindows, lightWaitingCard: card => lights.push(card.dataset.id),
    releaseTopArrivals: () => { s.replies.push(...pending.splice(0)); }, newestNew: order.newestNew, cardRead, visitNew, topic: { id: 'fixture-topic' }, topicUnavailable: false, authorityReviewPending: () => false,
    registry, getEpoch: () => epoch, views: { messages }, stackState: () => ({ stacks: [s] }), $: id => id === 'messages' ? {} : { open: false, inert: false },
    entries: () => [...entries.values()], reveal: (entry, options) => { reveals.push([entry.dataset.id, options]); return entry; }, opened: entry => entry,
    cardScroll: { showFull: async (card, message) => { shown.push([card.dataset.id, message.body]); if (wholeWait) await wholeWait; return true; } },
    revealSelection() {}, menu: { light: entry => lights.push(entry.dataset.id) }, document: doc, onScreen: () => true, marks, api,
    retired: false, bootstrap: { instance_id: 'fixture', actor: 'fixture-reader', authority: registry.runtime.current },
    crypto: { randomUUID: () => 'read-' + ++serial }, revisionOf, drawnRevision: face => face.revision,
    openedHere: id => { visitNew.clear(id); openedIds.add(id); }, stackMessages: () => { repaints++; afterRepaint?.(); },
    // This controller fixture observes the render request;1265 executes the
    // actual affected-dossier painter separately, with real stack owners.
    paintReadChanges: () => { repaints++; afterRepaint?.(); }, attention: { refresh() {} }, commitReload: null,
    run: fn => fn(), checkDossierNew: async () => { shown.push('check'); }, status() {}, writing };
  // Execute the real application block, with no module startup, server or fake Reader open.
  const begin = app.indexOf('const dossierNewFlights ='), end = app.indexOf('// A message a link on the page names');
  assert.ok(begin >= 0 && end > begin, 'application must wire an explicit header-New act');
  const predicate = app.slice(app.indexOf('const newOnPage ='), app.indexOf('let visitPaintQueued ='));
  const landing = app.slice(app.indexOf('function landOn(id,'), app.indexOf('// A rail landing'));
  const sighting = app.slice(app.indexOf('async function sendSighting('), app.indexOf('function floatingReadingPanels('));
  const code = predicate + landing + (sighting + app.slice(begin, end)).replaceAll('listAccessEpoch', 'getEpoch()');
  const actions = new Function(...Object.keys(bindings), code + '\nreturn { openDossierNew };')(...Object.values(bindings));
  return { ...actions, s, messages, marks, sent, shown, focuses, focusCalls, lights, reveals, writing, beforeWriting, openedIds, cardRead, visitNew, registry, doc,
    repaintCount: () => repaints, allow: () => { fail = false; }, leave: () => { epoch++; },
    waitWhole: () => { wholeWait = new Promise(resolve => { blockWhole = resolve; }); }, releaseWhole: () => blockWhole(), afterSend: fn => { afterSend = fn; },
    afterRepaint: fn => { afterRepaint = fn; }, entry: id => entries.get(id),
    replaceEntry: id => {
      const old = entries.get(id), replacement = makeEntry(id);
      old.isConnected = false;
      if (doc.activeElement === old) doc.activeElement = null;
      entries.set(id, replacement);
      return replacement;
    } };
}

test('781 app consumes three replies one by one via exact Core range, never opens Reader or changes writing', async () => {
  const f = appFixture();
  for (const id of [newest.id, middle.id, oldest.id]) {
    await f.openDossierNew(f.s, {});
    assert.equal(f.focuses.at(-1), id); assert.equal(f.openedIds.has(id), true);
  }
  assert.deepEqual(f.sent.map(e => [e.kind, e.target, e.args]), [newest, middle, oldest].map(({ id, seq }) =>
    ['topic.read_through', { topic_id: 'fixture-topic' }, { from_seq: seq, seq, seen_revisions: { [id]: 1 } }]));
  assert.deepEqual(f.shown.map(each => each[0]), [newest.id, middle.id, oldest.id]);
  assert.deepEqual(f.reveals.map(each => each[1]), Array(3).fill({ full: true, open: true, landing: true }));
  assert.deepEqual(f.s.replies.map(each => each.id), [middle.id, newest.id, oldest.id]);
  assert.deepEqual(f.writing, f.beforeWriting);
  assert.equal(f.repaintCount(), 3);
});

test('781 app head New and stale path; ordinary reading preserves retained New', async () => {
  const f = appFixture({ headNew: true, short: true });
  assert.equal(f.cardRead(f.s.head), false);
  // Delivery acknowledgement elsewhere does not mutate the visit snapshot or opened set.
  assert.equal(f.openedIds.size, 0);
  await f.openDossierNew(f.s, {}); assert.deepEqual(f.focuses, [root.id]); assert.equal(f.cardRead(f.s.head), true);
  const before = f.sent.length; await f.openDossierNew(f.s, {});
  assert.equal(f.shown.at(-1), 'check'); assert.equal(f.sent.length, before, 'stale checks fabricate no read');
});

test('865 repeated selection calls keep one focus transition while lighting the exact head at all three stages', async () => {
  const f = appFixture({ headNew: true, short: true });
  f.waitWhole();
  const pending = f.openDossierNew(f.s, {});
  assert.deepEqual(f.focusCalls, [root.id], 'selection precedes waiting for whole words');
  assert.deepEqual(f.lights, [root.id]);
  assert.equal(f.doc.activeElement, f.entry(root.id));
  f.afterSend(() => {
    assert.deepEqual(f.focusCalls, [root.id, root.id], 'whole-word landing reselects before the Core read');
    assert.deepEqual(f.lights, [root.id, root.id]);
  });
  f.releaseWhole(); await pending;
  assert.deepEqual(f.focusCalls, [root.id, root.id, root.id], 'receipt repaint restores the explicit selection');
  assert.deepEqual(f.lights, [root.id, root.id, root.id]);
  assert.deepEqual(f.focuses, [root.id], 'three calls to one already-focused node move focus only once');
  assert.equal(f.doc.activeElement, f.entry(root.id));
  assert.deepEqual(f.sent.map(envelope => envelope.args), [{ from_seq: root.seq, seq: root.seq, seen_revisions: { [root.id]: 1 } }]);
  assert.deepEqual(f.writing, f.beforeWriting);
});

test('865 receipt redraw selects its replacement node and preserves a later user focus', async () => {
  const replaced = appFixture({ headNew: true, short: true });
  const original = replaced.entry(root.id);
  replaced.afterRepaint(() => replaced.replaceEntry(root.id));
  await replaced.openDossierNew(replaced.s, {});
  assert.equal(original.isConnected, false);
  assert.notEqual(replaced.entry(root.id), original);
  assert.equal(replaced.doc.activeElement, replaced.entry(root.id));
  assert.deepEqual(replaced.focuses, [root.id, root.id], 'a replacement node receives actual focus after redraw');
  assert.deepEqual(replaced.lights, [root.id, root.id, root.id]);
  assert.deepEqual(replaced.writing, replaced.beforeWriting);

  const moved = appFixture({ headNew: true, short: true }), writing = { name: 'later writing focus' };
  moved.afterSend(() => { moved.doc.activeElement = writing; });
  await moved.openDossierNew(moved.s, {});
  assert.equal(moved.doc.activeElement === writing, true, 'the receipt does not reclaim later user focus');
  assert.deepEqual(moved.focusCalls, [root.id, root.id]);
  assert.deepEqual(moved.lights, [root.id, root.id]);
  assert.equal(moved.cardRead(moved.s.head), true, 'the confirmed read is retained');
  assert.deepEqual(moved.writing, moved.beforeWriting);
});

test('781 unknown settlement keeps New and exact retry, rapid presses consume sequential messages', async () => {
  const f = appFixture({ failure: true });
  await assert.rejects(f.openDossierNew(f.s, {}));
  assert.equal(f.openedIds.size, 0, 'a cosmetic decrement cannot replace Core settlement');
  f.allow(); await f.openDossierNew(f.s, {}); assert.deepEqual(f.sent[0], f.sent[1], 'retry preserves the exact operation');
  const slow = appFixture(); slow.waitWhole();
  const first = slow.openDossierNew(slow.s, {}); await Promise.resolve(); const second = slow.openDossierNew(slow.s, {});
  slow.releaseWhole(); await first; await second;
  assert.deepEqual(slow.sent.map(e => e.args.seq), [40, 30], 'each explicit press takes the next newest after the prior receipt');
});

test('781 a recorded refusal consumes nothing and a new explicit press makes a new operation', async () => {
  const f = appFixture({ failure: 'refused' });
  await assert.rejects(f.openDossierNew(f.s, {})); assert.equal(f.openedIds.size, 0);
  f.allow(); await f.openDossierNew(f.s, {});
  assert.notEqual(f.sent[0].operation_id, f.sent[1].operation_id);
  assert.equal(f.openedIds.has(newest.id), true);
});

test('781 departure or changed source during whole-text read consumes nothing', async () => {
  for (const change of [f => f.leave(), f => { f.messages.get(newest.id).revision = 2; }, f => { f.doc.activeElement = { writing: 'kept' }; }]) {
    const f = appFixture(); f.waitWhole(); const pending = f.openDossierNew(f.s, {}); await Promise.resolve(); change(f); f.releaseWhole(); await pending;
    assert.equal(f.sent.length, 0); assert.equal(f.openedIds.size, 0);
  }
});

test('781 explicit mark clear is captured before opening; a newer mark survives', async () => {
  const f = appFixture({ marked: true }); await f.openDossierNew(f.s, {});
  assert.deepEqual(f.sent.map(e => e.kind), ['topic.read_through', 'message.mark']);
  assert.equal(f.sent[1].expected.mark_revision, 1); assert.equal(f.marks.state(newest.id).marked, false);
  const newer = appFixture({ marked: true }); newer.waitWhole(); const pending = newer.openDossierNew(newer.s, {}); await Promise.resolve();
  newer.marks.learn(newest.id, 3); newer.releaseWhole(); await pending;
  assert.equal(newer.sent[1].expected.mark_revision, 1, 'never adopts a renewed mark');
  assert.equal(newer.cardRead(newer.messages.get(newest.id)), false, 'renewed mark still owns New');
});

test('781 stale check survives until actual animation endpoint; arriving New is redrawn', async () => {
  const doc = miniDocument(), list = doc.createElement('div'), state = stacks.stackState(list), section = doc.createElement('div'), card = doc.createElement('button'), s = stack();
  doc.getElementById = () => null;
  const unread = new Set([newest.id]); section.append(card); list.append(section); state.sections.set(root.id, section);
  const paint = () => paintHead(card, s, section, { state, open: true, starred: false, unread: each => unread.has(each.id), nameOf: id => id, doc });
  paint(); const mark = card.querySelector('.stack-fresh'); unread.clear();
  let finish, paints = 0, options;
  mark.animate = (frames, timing) => { options = { frames, timing }; return { finished: new Promise(resolve => { finish = resolve; }) }; };
  state.again = () => { paints++; paint(); };
  assert.equal(typeof stacks.checkDossierNew, 'function');
  const pending = stacks.checkDossierNew(list, { id: root.id }, mark);
  await Promise.resolve(); assert.equal(state.checking.has(root.id), true); assert.equal(paints, 1);
  assert.equal(mark.textContent, '✓'); assert.ok(options.timing.duration > 0 && options.timing.duration <= 400);
  unread.add(oldest.id); state.again();
  assert.equal(card.querySelector('.stack-new-action'), mark, 'an arrival repaint keeps the same animated node');
  finish(); await pending; assert.equal(state.checking.has(root.id), false); assert.equal(paints, 3, 'endpoint redraw uses current unread predicate');
  assert.equal(card.querySelector('.stack-fresh').textContent, ' · 1 new', 'new arrival survives the stale check');
});

test('781 actual phone capture listener permits first New tap, ordinary cards still light first', async () => {
  const menuSource = await readFile(new URL('../web/message-menu.mjs', import.meta.url), 'utf8');
  const begin = menuSource.indexOf('    const cardClick = event => {');
  const end = menuSource.indexOf('    // A click or tap in a message or a dossier also', begin);
  assert.ok(begin >= 0 && end > begin);
  const doc = miniDocument(), entry = doc.createElement('button'), mark = doc.createElement('span'); mark.className = 'stack-new-action'; entry.dataset.id = 'tapped';
  const header = doc.createElement('span'); header.className = 'stack-head'; header.append(mark); entry.append(header);
  let stopped = false, lights = 0; const acted = [];
  const menu = { acted: id => acted.push(id), touch: true, before: null, entryOf: () => entry, light: () => { lights++; } };
  // The extracted listener closes over the last Chat author press. Neither tap starts on an author.
  const listener = new Function('onEarlierRow', 'cardIn', 'replyPill', 'chatAuthorPress', menuSource.slice(begin, end) + 'return cardClick;')
    .call(menu, () => false, each => each, replyPill, null);
  const event = target => ({ target, preventDefault() {}, stopPropagation() { stopped = true; } });
  listener(event(mark)); assert.equal(stopped, false, 'first native tap must reach the header action');
  assert.deepEqual(acted, [], 'New keeps its receipt-confirmed clearing path');
  listener(event(entry)); assert.equal(stopped, true, 'ordinary first tap still only selects'); assert.equal(lights, 1);
  assert.deepEqual(acted, ['tapped'], 'ordinary first tap clears its visit mark');
});

test('781 native landing instrument accepts rounding and refuses an offscreen message by 12px', async () => {
  const { assertLanding781 } = await import('./dossier_new_781_native.mjs');
  const state = { reader: false, active: 'chosen', lit: ['chosen'], top: -.7, left: -.5, right: 320.5, width: 321, height: 100, viewportWidth: 320, viewportHeight: 700 };
  assert.doesNotThrow(() => assertLanding781(state, 'chosen'));
  assert.throws(() => assertLanding781({ ...state, top: -12 }, 'chosen'), /viewportEdgePx/);
  assert.throws(() => assertLanding781({ ...state, active: 'other' }, 'chosen'), /same exact/);
  assert.throws(() => assertLanding781({ ...state, reader: true }, 'chosen'), /Reader/);
});

test('833 New selects an already-read live arrival and clears its visit mark only after a confirmed receipt', async () => {
  const f = appFixture({ failure: true });
  for (const message of f.messages.values()) message.unread = false;
  f.visitNew.arrive([f.messages.get(newest.id)]);
  await assert.rejects(f.openDossierNew(f.s, {}));
  assert.equal(f.visitNew.has(newest.id), true);
  const retry = structuredClone(f.sent[0]);
  f.allow(); await f.openDossierNew(f.s, {});
  assert.deepEqual(f.sent[1], retry, 'unknown result retries the same exact operation');
  assert.equal(f.focuses.at(-1), newest.id);
  assert.equal(f.visitNew.has(newest.id), false);
  assert.deepEqual(f.sent[1].args, { from_seq: newest.seq, seq: newest.seq, seen_revisions: { [newest.id]: 1 } });
});

// A waiting arrival is already recorded and connected, but absent from the
// visible stack until an explicit reading destination admits it.
test('785 dossier New admits waiting replies before choosing the newest message', async () => {
  const f = appFixture({ waiting: true });
  await f.openDossierNew(f.s, {});
  assert.equal(f.focuses.at(-1), newest.id);
  assert.equal(f.sent[0].args.seq, newest.seq);
  assert.deepEqual(f.writing, f.beforeWriting);
});

test('866 dossier New follows the displayed reply order while a new reply belongs to a window', async () => {
  const f = appFixture({ waiting: true, floating: middle.id });
  assert.deepEqual(f.s.replies.map(each => each.id), [middle.id, oldest.id]);
  await f.openDossierNew(f.s, {});
  assert.equal(f.focuses.at(-1), middle.id, 'the earlier display position wins over the older send sequence');
  assert.deepEqual(f.reveals, []);
  assert.deepEqual(f.s.replies.map(each => each.id), [middle.id, oldest.id], 'the window landing leaves the feed held');
  await f.openDossierNew(f.s, {});
  assert.equal(f.focuses.at(-1), newest.id, 'an ordinary landing admits the held arrival');
});
