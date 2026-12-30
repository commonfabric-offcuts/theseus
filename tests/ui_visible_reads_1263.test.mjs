import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { seenRanges } from '../web/card-reading.mjs';
import { forgetSeenReplyOffers } from '../web/reply-stacks.mjs';
import { ReadThrough, sightingArgs } from '../web/read-through.mjs';
import { TopicViews } from '../web/topic-views.mjs';
import { revisionOf } from '../web/message-edit-writing.mjs';

const app = readFileSync(new URL('../web/app.mjs', import.meta.url), 'utf8');
const cut = (start, end) => { const a = app.indexOf(start), b = app.indexOf(end, a); assert.ok(a >= 0 && b > a); return app.slice(a, b); };
const reading = cut('function readingAllowed()', 'function revokeMedia()');
const refreshOpeningUnread = cut('  const refreshOpeningUnread = receipt => {', '  // After any recorded answer to a mark');
const setup = cut('  readThrough = new ReadThrough(', "  document.addEventListener('visibilitychange', noteRead);");
const release = cut('function releaseWindowReferences()', 'async function readWindowGap(');
const registration = app.split('\n').findIndex(line => line.trim() === 'messageEntries.set(item.id, entry);');
assert.ok(registration > 0);
const register = app.split('\n').slice(registration, registration + 2).join('\n');
const dispose = cut("window.addEventListener('pagehide', () => { anchorWatch?.stop();", '// A start that fails');
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };

function fixture(count = 3) {
  const nodes = [], records = new Map(), entries = new Map(), observers = [], envelopes = [], sighted = [], opened = [], events = {};
  let walks = 0, visits = 0, geometry = 0, operations = 0;
  const list = { hidden: false }, main = { inert: false }, forYouSheet = { open: false };
  const document = { visibilityState: 'visible', focused: true, hasFocus() { return this.focused; } };
  let receipt = { recorded: true, status: 'committed', result: { acknowledged: 1 } };
  const context = { isolatedChatReply: null, partner: null, retired: false, readingStopped: false, unreadLandingBusy: false, topicUnavailable: false, denied: false, atUnread: false,
    laidOut: true, desktopTopicBar: null, messageWindows: null, innerWidth: 1200, innerHeight: 800, listAccessEpoch: 0, halfShown: new Set(), atMiddle: new Set(), seenEntries: new Map(),
    coverReadEntries: new Map(),
    bootstrap: { instance_id: 'fixture1263', actor: 'viewer', authority: { authority_id: 'a', authority_epoch: 'e' } },
    topic: { id: 't' }, topicKnowledge: null, freshness: null, registry: { disposed: false, cards: new Map(), current: null }, review: { open: false },
    authorityReviewPending: () => context.denied, document,
    $: () => list, entries: () => { walks++; return { *[Symbol.iterator]() { for (const entry of nodes) { visits++; yield entry; } } }; },
    messageEntries: entries, views: { messages: records, runOf: id => records.get(id)?.run ?? 'run',
      opened: seq => opened.push(seq), sighted: (...args) => sighted.push(args), windowRoots: new Set(), windowHints: new Map() },
    newAbove: new Set(), paintNewAbove() {}, paintNewBelow() {}, sightNewArrivals() {}, forgetSeenReplyOffers, openedHere: id => opened.push(id), seenRanges, ReadThrough, sightingArgs, revisionOf,
    crypto: { randomUUID: () => 'operation-' + ++operations }, api: { command: async envelope => {
      envelopes.push(envelope);
      const answer = await receipt;
      return !answer?.result ? answer : { instance_id: envelope.instance_id, kind: envelope.kind,
        operation_id: envelope.operation_id, ...answer, result: { ...envelope.args, ...envelope.target, ...answer.result } };
    } },
    IntersectionObserver: class { constructor(callback, options) { this.callback = callback; this.options = options; this.targets = new Set(); observers.push(this); }
      observe(entry) { this.targets.add(entry); } unobserve(entry) { this.targets.delete(entry); } disconnect() { this.targets.clear(); } },
    window: { addEventListener: (name, fn) => { events[name] = fn; } }, anchorWatch: null, live: null, unheard() {}, stackFeed: null, stopDays() {},
    windowEvictions: new Set(), arrivalsForFeed: null, coldReplyIds: new Set(), coldArrivals: null, openedIds: new Set(), dropCardDocuments() {}, dropCardImages() {}, cardScroll: null,
    cardIn: x => x, drawnRevision: face => face.revision, cardReplies: null, messageChanges: null, questionStates: null, visitNew: null,
    reader: null, messageEdit: null, forgetStackMessages() {}, anchorHold: null,
  };
  context.$ = id => id === 'main' ? main : id === 'for-you-sheet' ? forYouSheet : list;
  const actions = vm.runInNewContext(reading + refreshOpeningUnread + setup + release + '\n' + dispose + '\n' +
    '({ noteRead, register: (item, entry) => {' + register + '}, releaseWindowReferences });', context);
  function add(id, seq, extra = {}) {
    const item = { id, seq, topic_id: 't', author_id: 'outside', ...extra }; records.set(id, item);
    const entry = { dataset: { id, seq: String(seq) }, isConnected: true, top: 20, height: 100, hidden: false,
      face: { revision: revisionOf(item) }, querySelector() { return this.face; },
      getBoundingClientRect() { geometry++; return this.hidden ? { top: 0, bottom: 0, height: 0 } : { left: 100, right: 600, top: this.top, bottom: this.top + this.height, height: this.height }; },
      remove() { this.isConnected = false; const index = nodes.indexOf(this); if (index >= 0) nodes.splice(index, 1); } };
    nodes.push(entry); actions.register(item, entry); return entry;
  }
  for (let n = 1; n <= count; n++) add('m' + n, n);
  const event = (target, on = true, ratio = on ? 0.5 : 0) => ({ target, isIntersecting: on, intersectionRatio: ratio });
  return { context, actions, nodes, records, entries, observers, envelopes, sighted, opened, list, main, forYouSheet, document, add,
    half: (targets, on = true, ratio) => observers[0].callback(targets.map(target => event(target, on, ratio))),
    middle: (targets, on = true) => observers[1].callback(targets.map(target => event(target, on))),
    retire(id) { context.windowEvictions.add(id); records.delete(id); actions.releaseWindowReferences(); },
    dispose() { events.pagehide(); }, receipt(value) { receipt = value; },
    counts: () => ({ walks, visits, geometry }), async flush() { await new Promise(setImmediate); await new Promise(setImmediate); },
  };
}

test('526 a Reader still showing earlier words does not report the newer loaded revision', async () => {
  const f = fixture(1), item = f.records.get('m1');
  item.revision = 2;
  f.context.topic.kind = 'topic';
  f.context.revisionOf = revisionOf;
  f.context.views.dossierReading = () => ({ reopened: [], revisions: new Map() });
  f.context.registry.current = { source: { source_ref: { kind: 'message', id: item.id },
    author: item.author_id, topic_id: item.topic_id, seq: item.seq, revision: 1 } };
  f.actions.noteRead();
  await f.flush();
  assert.equal(f.envelopes.length, 0);
  f.context.registry.current.source.revision = 2;
  f.actions.noteRead();
  await f.flush();
  assert.equal(f.envelopes.length, 1);
  assert.equal(f.envelopes[0].args.seen_revisions.m1, 2);
});

test('526 a standalone Reader receipt also settles the count when the Record later admits its source', async () => {
  const f = fixture(0);
  f.context.topic.kind = 'topic';
  const views = new TopicViews({ instanceId: 'fixture1263', topicId: 't', reader: 'viewer', paint() {}, invalidate() {} });
  views.dossierPaging = {};
  f.context.views = views;
  const source = { source_ref: { kind: 'message', id: 'outside' }, author: 'agent', topic_id: 't', seq: 8, revision: 2 };
  f.context.registry.current = { source };
  f.receipt({ recorded: true, status: 'committed', result: { topic_id: 't', from_seq: source.seq, seq: source.seq, acknowledged: 1 } });
  f.actions.noteRead();
  await f.flush();
  assert.deepEqual(f.envelopes[0].args.seen_revisions, { outside: 2 });
  const admitted = { id: 'outside', seq: source.seq, author_id: 'agent', topic_id: 't', revision: 2, unread: true };
  views.messages.set(admitted.id, admitted);
  assert.equal(views.unreadForDossier(admitted, false), false);
});

test('526 a card awaiting repaint cannot report the newer revision', async () => {
  const f = fixture(1), item = f.records.get('m1');
  item.revision = 2;
  f.half([f.nodes[0]]);
  await f.flush();
  assert.equal(f.envelopes.length, 0);
  f.nodes[0].face.revision = 2;
  f.actions.noteRead();
  await f.flush();
  assert.equal(f.envelopes.length, 1);
  assert.equal(f.envelopes[0].args.seen_revisions.m1, 2);
});

test('526 cover sightings report only the visible revision of the linked decision', async () => {
  const f = fixture(3), item = f.records.get('m2');
  item.unread = true;
  item.revision = 2;
  const cover = {
    dataset: { dossierAsk: item.id, askSeq: String(item.seq), askRevision: '1', waitMet: 'false' },
    isConnected: true,
    getBoundingClientRect: () => ({ top: 20, bottom: 120, height: 100 }),
  };
  f.context.topic.kind = 'topic';
  f.context.revisionOf = revisionOf;
  f.context.views.dossierPaging = {};
  f.context.views.dossierReading = () => ({ reopened: [], revisions: new Map() });
  f.context.coverReadEntries.set(cover, new Set());
  f.half([cover]);
  await f.flush();
  assert.equal(f.envelopes.length, 0);
  cover.dataset.askRevision = '2';
  f.actions.noteRead();
  await f.flush();
  assert.deepEqual(f.envelopes.map(e => [e.args.from_seq, e.args.seq]), [[2, 2]]);
  cover.dataset.dossierAsk = 'older-decision';
  cover.dataset.askSeq = '4';
  cover.dataset.waitMet = 'true';
  f.actions.noteRead();
  await f.flush();
  assert.equal(f.envelopes.length, 1, 'a met cover wait cannot read a delivery');
  cover.dataset.waitMet = 'false';
  f.actions.noteRead();
  await f.flush();
  assert.deepEqual(f.envelopes.map(e => [e.args.from_seq, e.args.seq]), [[2, 2], [4, 4]]);
  assert.equal(f.envelopes[0].args.seen_revisions.m2, 2);
  assert.equal(f.envelopes[1].args.seen_revisions['older-decision'], 2);
});

for (const count of [1, 40, 300]) test(`1263 ${count} retained cards: observer/read processing visits only its current candidates`, async () => {
  const f = fixture(count); f.half([f.nodes[0]]); await f.flush();
  assert.deepEqual(f.counts(), { walks: 0, visits: 0, geometry: 1 });
  assert.deepEqual(f.envelopes.map(e => [e.args.from_seq, e.args.seq]), [[1, 1]]);
  assert.equal(f.observers.length, 2); assert.ok(f.observers.every(o => o.targets.size === count));
  console.log(JSON.stringify({ retained: count, ...f.counts() }));
});

test('1263 half-card and middle channels form a union and a departing channel keeps the other', async () => {
  const f = fixture(); f.half([f.nodes[0]]); f.middle([f.nodes[0]]); f.half([f.nodes[0]], false);
  assert.equal(f.context.seenEntries.size, 1); f.middle([f.nodes[0]], false);
  assert.equal(f.context.seenEntries.size, 0); await f.flush(); assert.equal(f.envelopes.length, 1);
});

test('1263 a tall card crossing the viewport middle is read without reaching half-card ratio', async () => {
  const f = fixture(); f.nodes[0].height = 2000; f.nodes[0].top = -600;
  f.half([f.nodes[0]], true, 0.4); assert.equal(f.sighted.length, 0);
  f.middle([f.nodes[0]]); await f.flush(); assert.equal(f.envelopes.length, 1);
});

test('1263 an open window over the feed defers the read until the card is uncovered', async () => {
  const f = fixture(1);
  const panels = [{ panel: {}, order: 1, box: { left: 250, right: 650, top: 0, bottom: 230 } }];
  f.context.messageWindows = { hasWindows: true, readingEntries: () => [], readingPanels: () => panels };
  f.half([f.nodes[0]]);
  await f.flush();
  assert.equal(f.envelopes.length, 0);
  panels.length = 0;
  f.actions.noteRead();
  await f.flush();
  assert.deepEqual(f.envelopes.map(envelope => envelope.args.seen_revisions), [{ m1: 1 }]);
});

test('723 the phone For you sheet pauses feed reading until the sheet closes', async () => {
  const f = fixture(1);
  f.forYouSheet.open = true;
  f.half([f.nodes[0]]);
  await f.flush();
  assert.equal(f.envelopes.length, 0);

  f.forYouSheet.open = false;
  f.actions.noteRead();
  await f.flush();
  assert.deepEqual(f.envelopes.map(envelope => envelope.args.seen_revisions), [{ m1: 1 }]);
});

test('1263 observer truth is remeasured after scroll, resize, hidden/fold and unrelated repaint', async () => {
  const f = fixture(); f.nodes[0].top = -200; f.half([f.nodes[0]]); assert.equal(f.sighted.length, 0);
  f.nodes[0].top = 20; f.nodes[0].hidden = true; f.actions.noteRead(); assert.equal(f.sighted.length, 0);
  f.nodes[0].hidden = false; f.actions.noteRead(); await f.flush(); assert.equal(f.envelopes.length, 1);
  const before = f.counts().geometry; f.nodes[0].top = 900; f.actions.noteRead();
  assert.equal(f.counts().geometry, before + 1); assert.equal(f.envelopes.length, 1);
});

for (const fault of ['layout', 'unfocused', 'hidden-document', 'inert', 'review', 'hidden-feed', 'landing', 'authority', 'unavailable', 'disposed', 'retired']) test('1263 reading gate: ' + fault, async () => {
  const f = fixture();
  if (fault === 'layout') f.context.laidOut = false;
  if (fault === 'unfocused') f.document.focused = false;
  if (fault === 'hidden-document') f.document.visibilityState = 'hidden';
  if (fault === 'inert') f.main.inert = true;
  if (fault === 'review') f.context.review.open = true;
  if (fault === 'hidden-feed') f.list.hidden = true;
  if (fault === 'landing') f.context.unreadLandingBusy = true;
  if (fault === 'authority') f.context.denied = true;
  if (fault === 'unavailable') f.context.topicUnavailable = true;
  if (fault === 'disposed') f.context.registry.disposed = true;
  if (fault === 'retired') f.context.retired = true;
  f.half([f.nodes[0]]); await f.flush(); assert.equal(f.envelopes.length, 0);
  assert.equal(f.counts().geometry, 0);
});

test('1263 modeled pointer/key/touch observations and focus/visibility return use the same immediate read path', async () => {
  for (const input of ['pointer', 'key', 'touch']) {
    const f = fixture(); f.document.focused = false; f.document.visibilityState = 'hidden'; f.half([f.nodes[0]]); await f.flush(); assert.equal(f.envelopes.length, 0, input);
    f.document.focused = true; f.actions.noteRead(); await f.flush(); assert.equal(f.envelopes.length, 0, input);
    f.document.visibilityState = 'visible'; f.actions.noteRead(); await f.flush(); assert.equal(f.envelopes.length, 1, input);
    assert.deepEqual(JSON.parse(JSON.stringify(f.envelopes[0].expected.authority)), { authority_id: 'a', authority_epoch: 'e' });
  }
});

test('1263 Reader owns its exact message and unavailable/foreign/Notebook sources read no feed card', async () => {
  for (const kind of ['message', 'unavailable', 'foreign', 'memory']) {
    const f = fixture(); const source = { source_ref: { kind: kind === 'memory' ? 'memory' : 'message', id: 'm2' }, topic_id: kind === 'foreign' ? 'other' : 't', author: 'outside', seq: 2 };
    f.context.registry.current = { source, sourceUnavailable: kind === 'unavailable' }; f.half([f.nodes[0]]); await f.flush();
    assert.deepEqual(f.envelopes.map(e => e.args.seq), kind === 'message' ? [2] : []);
    assert.equal(f.counts().geometry, 0);
  }
});

test('1263 loaded hidden messages and run gaps break read ranges; own messages do not bridge gaps', async () => {
  const f = fixture(5); f.records.get('m2').run = 'other'; f.records.get('m3').author_id = 'viewer';
  f.half([f.nodes[0], f.nodes[2], f.nodes[4]]); await f.flush();
  assert.deepEqual(f.envelopes.map(e => [e.args.from_seq, e.args.seq]), [[1, 1], [5, 5]]);
});

test('1263 stale connected replacement and wrong-topic/current-sequence entries cannot authorize reading', async () => {
  for (const fault of ['replacement', 'topic', 'sequence']) {
    const f = fixture(); f.document.focused = false; const old = f.nodes[0]; f.half([old]);
    if (fault === 'replacement') f.add('m1', 1);
    if (fault === 'topic') f.records.get('m1').topic_id = 'other';
    if (fault === 'sequence') f.records.get('m1').seq = 99;
    f.document.focused = true; f.actions.noteRead(); await f.flush(); assert.equal(f.envelopes.length, 0, fault);
  }
});

test('1263 eviction forgets both observations and candidates; late old callbacks do not enroll replacements', async () => {
  const f = fixture(); f.document.focused = false; const old = f.nodes[0]; f.half([old]); f.retire('m1');
  assert.equal(f.context.seenEntries.size, 0); assert.ok(f.observers.every(o => !o.targets.has(old)));
  const replacement = f.add('m1', 1); f.document.focused = true; f.half([old]); await f.flush();
  assert.equal(f.envelopes.length, 0); f.half([replacement]); await f.flush(); assert.equal(f.envelopes.length, 1);
});

test('1263 page disposal clears candidates, disconnects both observers and ignores late callbacks', async () => {
  const f = fixture(); f.document.focused = false; f.half([f.nodes[0]]); f.dispose();
  assert.equal(f.context.seenEntries.size, 0); assert.ok(f.observers.every(o => o.targets.size === 0));
  f.document.focused = true; f.half([f.nodes[0]]); f.actions.noteRead(); await f.flush();
  assert.equal(f.context.seenEntries.size, 0); assert.equal(f.envelopes.length, 0);
});

test('1263 repeated actual window retirement bounds candidate and observer references', () => {
  const f = fixture(2); f.document.focused = false;
  for (let seq = 3; seq <= 502; seq++) {
    const entry = f.add('m' + seq, seq); f.half([entry]);
    assert.equal(f.context.seenEntries.size, 1); f.retire('m' + seq);
    assert.equal(f.context.seenEntries.size, 0); assert.equal(f.context.halfShown.size, 0);
    assert.ok(f.observers.every(observer => observer.targets.size === 2));
    assert.equal(f.records.size, 2); assert.equal(f.entries.size, 2);
  }
});

test('1829 a partial receipt settles only its matching words and a subsequent sighting can still confirm the edit', async () => {
  const f = fixture(2);
  const views = new TopicViews({ instanceId: 'fixture1263', topicId: 't', reader: 'viewer', paint() {}, invalidate() {} });
  views.dossierPaging = {};
  views.messages = f.records;
  for (const item of f.records.values()) item.unread = true;
  f.context.feedOf = () => ({ updateReading() {} });
  f.context.views = views;
  const gate = deferred();
  f.receipt(gate.promise);
  f.half(f.nodes);
  await f.flush();
  assert.deepEqual(f.envelopes[0].args.seen_revisions, { m1: 1, m2: 1 });
  f.records.get('m2').revision = 2;
  gate.resolve({ recorded: true, status: 'committed', result: { acknowledged: 1, seen_revisions: { m1: 1 } } });
  await f.flush();
  assert.deepEqual([...views.dossierSeen], [['m1', 1]]);
  assert.deepEqual(f.context.readThrough.topics.get('t').confirmed.map(([a, b]) => [a, b]), [[1, 1]]);
  f.nodes[1].face.revision = 2;
  f.receipt({ recorded: true, status: 'committed', result: { acknowledged: 1 } });
  f.actions.noteRead();
  await f.flush();
  assert.equal(f.envelopes[1].args.seen_revisions.m2, 2);
  assert.equal(views.dossierSeen.get('m2'), 2);
});

test('1829 stale identity, unrelated receipts and higher boundaries cannot settle the visible message', async () => {
  for (const wrong of [{ instance_id: 'another' }, { kind: 'topic.update' }, { operation_id: 'later' },
    { recorded: false }, { status: 'unknown' }, { error: { code: 'FORBIDDEN' } }, { result: { topic_id: 'elsewhere' } },
    { result: { from_seq: 0 } }, { result: { seq: 2 } }, { result: { seen_revisions: null } },
    { result: { seen_revisions: { other: 1 } } }, { result: { seen_revisions: { m1: 2 } } },
    'actor', 'authority_id', 'authority_epoch', 'retired', 'access']) {
    const f = fixture(1), gate = deferred();
    const views = new TopicViews({ instanceId: 'fixture1263', topicId: 't', reader: 'viewer', paint() {}, invalidate() {} });
    views.dossierPaging = {};
    views.messages = f.records;
    f.context.feedOf = () => ({ updateReading() {} });
    f.records.get('m1').unread = true;
    f.context.views = views;
    f.receipt(gate.promise);
    f.half(f.nodes);
    await f.flush();
    assert.equal(f.envelopes.length, 1);
    const b = f.context.bootstrap;
    if (wrong === 'actor') b.actor = 'other';
    if (wrong === 'authority_id' || wrong === 'authority_epoch') b.authority[wrong] = 'new';
    if (wrong === 'retired') f.context.retired = true;
    if (wrong === 'access') ++f.context.listAccessEpoch;
    gate.resolve({ recorded: true, status: 'committed', result: { acknowledged: 1 },
      ...(typeof wrong === 'object' ? wrong : {}) });
    await f.flush();
    assert.equal(views.dossierSeen.size, 0, JSON.stringify(wrong));
    assert.equal(f.context.readThrough.topics.get('t').confirmed.length, 0, JSON.stringify(wrong));
  }
});

test('1263 unknown reports retain actual New-line truth and only recorded receipts confirm ReadThrough', async () => {
  const f = fixture(); const views = new TopicViews({ instanceId: 'fixture1263', topicId: 't', reader: 'viewer', paint() {}, invalidate() {} });
  views.line = { id: 'm1', seq: 1 }; views.oldestUnread = { id: 'm1', seq: 1 }; views.sightHeld = false;
  f.context.views.sighted = (...args) => { f.sighted.push(args); views.sighted(...args); };
  f.receipt(undefined); f.half([f.nodes[0]]); await f.flush();
  assert.equal(f.context.readThrough.topics.get('t').confirmed.length, 0);
  assert.equal(views.sightHeld, true); assert.equal(views.held, true);
  f.receipt({ recorded: true, status: 'committed', result: { acknowledged: 1 } }); f.actions.noteRead(); await f.flush();
  assert.equal(f.context.readThrough.topics.get('t').confirmed.length, 1); assert.equal(views.held, true);
  views.oldestUnread = null; views.acted(); assert.equal(views.held, false);
});

test('1263 refused unrecorded report and an in-flight report preserve original operation and retry ownership', async () => {
  const f = fixture(); const gate = deferred(); f.receipt(gate.promise); f.half([f.nodes[0]]); await f.flush();
  f.half([f.nodes[0]]); await f.flush(); assert.equal(f.envelopes.length, 1);
  gate.resolve({ recorded: false, status: 'refused' }); await f.flush();
  f.receipt({ recorded: true, status: 'committed', result: { acknowledged: 0 } }); f.actions.noteRead(); await f.flush();
  assert.equal(f.envelopes.length, 2); assert.equal(f.context.readThrough.topics.get('t').confirmed.length, 1);
});
