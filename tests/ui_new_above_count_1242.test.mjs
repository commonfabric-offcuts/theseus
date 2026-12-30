import { preparedDossierOf } from '../web/reply-stacks.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { miniDocument } from './fixtures/mini_dom.mjs';
import { seenRanges } from '../web/card-reading.mjs';

const source = readFileSync(new URL('../web/app.mjs', import.meta.url), 'utf8');
const start = source.indexOf('function inArrivalScope(');
const end = source.indexOf('const newBelow =', start);
assert.ok(start >= 0 && end > start, 'actual New above painter boundaries');
const code = source.slice(start, end);
const observerStart = source.indexOf('const cardsSeen =');
const observerEnd = source.indexOf('function revokeMedia()', observerStart);
assert.ok(observerStart >= 0 && observerEnd > observerStart, 'actual visibility callback boundaries');
const observerCode = source.slice(observerStart, observerEnd);
const geometryStart = source.indexOf('function readingFeedTop(');
const geometryCode = source.slice(geometryStart, observerStart);
const windowLandingCode = source.slice(source.indexOf('function arrivalFocused('), source.indexOf('function jumpToNewArrival('));
const arrivalPositionCode = source.slice(source.indexOf('function arrivalPosition('), source.indexOf('function arrivalEarlier('));
const eligibilityStart = source.indexOf('function readingAllowed()');
const readStart = source.indexOf('function noteRead()');
const readEnd = source.indexOf('// A card counts as on screen', readStart);
const eligibilityCode = eligibilityStart < 0 ? '' : source.slice(eligibilityStart, readStart);
const readCode = source.slice(readStart, readEnd);

function fixture(stackFeed = null) {
  const doc = miniDocument(), list = doc.createElement('div'), main = doc.createElement('main');
  list.root = true; list.style = {}; list.hidden = false; doc.visibilityState = 'visible'; doc.hasFocus = () => !flags.unfocused;
  let columnReads = 0, geometryReads = 0, released = 0, remembered = 0, scrolls = 0, noteReads = 0; const reports = [], halfShown = new Set(), atMiddle = new Set();
  let columnLeft = 40;
  list.getBoundingClientRect = () => { columnReads++; return { left: columnLeft }; };
  const records = new Map(), entries = new Map(), flags = { authority: false, geometry: false, unavailable: false, unfocused: false };
  const writing = { text: 'Exact draft', selection: [2, 5] }; doc.activeElement = writing;
  const desktopTopicBar = { get visible() { return !!flags.pinned; },
    bar: { getBoundingClientRect: () => ({ bottom: 48 }) } };
  const window = { scrollY: 200, scrollTo({ top }) {
    for (const entry of list.children) entry.top += window.scrollY - top;
    window.scrollY = top;
    scrolls++;
  } };
  const ports = { stackFeed, preparedDossierOf, desktopTopicBar, feedViewportTop: () => 48, messageWindows: null, singleDossier: null, arrivalsForFeed: new Set(), window, document: doc, innerHeight: 800, retired: false, readingStopped: false, seenEntries: new Map(), cardObserver: null, middleObserver: null, topicUnavailable: false,
    authorityReviewPending: () => flags.authority, topic: { id: 'topic' }, topicAgents: null, bootstrap: { actor: 'viewer' },
    cardIn: entry => entry, drawnRevision: () => 1, revisionOf: () => 1,
    views: { messages: records, runOf: () => 0, sighted() {} }, seenRanges, halfShown, atMiddle, unreadLandingBusy: false, readThrough: { seen: (...args) => { reports.push(args); return Promise.resolve(null); } }, registry: {}, laidOut: true, review: { open: false }, messageEntries: entries, anchorHold: null,
    button: (text, activate) => { const control = doc.createElement('button'); control.textContent = text; control.style = {}; control.activate = activate; return control; },
    releaseTopArrivals: () => { released++; }, reveal() {}, opened: entry => entry, forgetSeenReplyOffers() {},
    lightWaitingCard: () => {}, floatingReadingPanels: () => [], innerWidth: 1280,
    rememberListAnchor: () => { remembered++; }, readWitness: () => { noteReads++; },
    $: id => ({ messages: list, main })[id], entries: () => list.children,
    stackState: () => ({ waiting: new Set() }), drawn: (_, id) => entries.get(id)?.drawn !== false };
  const api = new Function(...Object.keys(ports), 'const newAbove = new Set(), newBelow = new Map(); function sightNewArrivals() {} function paintNewBelow() {} let newAboveButton = null, newBelowJump = null;\n' + code + eligibilityCode + readCode.replace('function noteRead()', 'function actualNoteRead()') + geometryCode + arrivalPositionCode + windowLandingCode + '\nfunction noteRead(){readWitness(); actualNoteRead();}\n' + observerCode +
    '\nreturn { paintNewAbove, jumpToNewAbove, cardsSeen, pruneOffCenterArrivals, center: root => { singleDossier = { enabled: true, root }; }, pending: arrivalsForFeed, jump: id => { newBelowJump = { id }; }, currentJump: () => newBelowJump?.id, offers: newAbove, below: newBelow, pill: () => newAboveButton, unavailable: value => { topicUnavailable = value; }, retire: () => { retired = true; }, review: value => { review.open = value; }, reading: value => { readThrough = value; }, layout: value => { laidOut = value; }, landing: value => { unreadLandingBusy = value; }, reader: value => { registry.current = value; }, windows: value => { messageWindows = value; } };')(...Object.values(ports));
  const add = (id, extra = {}) => {
    const entry = doc.createElement('article'); entry.dataset.id = id; entry.dataset.seq = String(records.size + 1); entry.drawn = true; entry.top = -100;
    entry.contains = node => node === entry;
    entry.getBoundingClientRect = () => { geometryReads++; if (!flags.geometry) throw Error('PASSIVE_CARD_GEOMETRY'); return { top: entry.top, bottom: entry.top + 80, height:80 }; };
    entry.scrollIntoView = () => { scrolls++; entry.top = 0; };
    list.append(entry); entries.set(id, entry); records.set(id, { id, seq: Number(entry.dataset.seq), topic_id: 'topic', author_id: 'outside', ...extra });
    api.offers.add(id); return entry;
  };
  return { api, doc, list, main, window, records, entries, flags, writing, add, halfShown, atMiddle, reports,
    setColumnLeft: left => { columnLeft = left; },
    counts: () => ({ columnReads, geometryReads, released, remembered, scrolls, noteReads }) };
}

test('1242 passive count paints never measure any offered card or move writing', () => {
  const f = fixture(); for (let i = 0; i < 250; i++) f.add('arrival-' + i);
  for (let i = 0; i < 32; i++) f.api.paintNewAbove();
  assert.equal(f.counts().geometryReads, 0);
  assert.equal(f.api.pill().textContent, 'New above · 250 ↑');
  assert.equal(f.main.children.length, 1, 'one persistent control');
  assert.equal(f.doc.activeElement, f.writing); assert.equal(f.writing.text, 'Exact draft');
  assert.deepEqual(f.writing.selection, [2, 5]); assert.equal(f.counts().scrolls, 0);
});

test('2057 New above relies on CSS anchors and measures the legacy edge only while shown', () => {
  const f = fixture();
  f.window.CSS = { supports: property => property === 'left: anchor(--message-column center)' };
  f.add('first'); f.api.paintNewAbove();
  assert.equal(f.counts().columnReads, 0);
  assert.equal(f.api.pill().style.left, undefined);

  f.window.CSS.supports = () => false;
  f.api.offers.clear(); f.api.paintNewAbove();
  assert.equal(f.counts().columnReads, 0);
  f.setColumnLeft(70);
  f.add('second'); f.api.paintNewAbove();
  assert.equal(f.counts().columnReads, 1);
  assert.equal(f.api.pill().style.left, '70px');
});

test('1242 count reconciles record/entry/topic truth while retaining connected arrival offers', () => {
  const f = fixture(); f.flags.geometry = true;
  const visible = f.add('visible'); visible.top = 50;
  f.add('wrong-topic', { topic_id: 'elsewhere' }); f.add('own', { author_id: 'viewer' });
  f.add('gone').remove(); f.add('no-record'); f.records.delete('no-record');
  f.add('no-entry'); f.entries.delete('no-entry');
  f.api.paintNewAbove();
  assert.deepEqual([...f.api.offers], ['visible']);
  assert.equal(f.api.pill().textContent, 'New above · 1 ↑');
  assert.equal(f.counts().geometryReads, 0, 'count is arrival offers, not a viewport estimate');
});

test('1340 an off-center arrival leaves both offers and the pending paint, including on Caught up', () => {
  const f = fixture();
  for (const [id, root] of [['centered', 'center'], ['other', 'away'], ['floating', 'away']]) {
    f.add(id, { stack_position: { root_id: root } });
    f.api.below.set(id, null);
    f.api.pending.add(id);
  }
  f.api.center('center');
  f.api.windows({ isMoved: id => id === 'floating' });
  f.api.jump('other');
  assert.equal(f.api.pruneOffCenterArrivals(), true);
  assert.equal(f.api.currentJump(), undefined);
  assert.deepEqual([...f.api.offers], ['centered', 'floating']);
  assert.deepEqual([...f.api.below.keys()], ['centered', 'floating']);
  assert.deepEqual([...f.api.pending], ['centered', 'floating']);
  f.api.paintNewAbove();
  assert.equal(f.api.pill().textContent, 'New above · 2 ↑');

  f.api.center(null);
  f.api.jump('floating');
  assert.equal(f.api.pruneOffCenterArrivals(), true);
  assert.equal(f.api.currentJump(), 'floating');
  f.api.paintNewAbove();
  assert.deepEqual([...f.api.offers], ['floating']);
  assert.deepEqual([...f.api.below.keys()], ['floating']);
  assert.deepEqual([...f.api.pending], ['floating']);
  assert.equal(f.api.pill().textContent, 'New above · 1 ↑');
  assert.equal(f.counts().geometryReads, 0);
});

test('1242 activation reveals/scrolls/focuses the current arrival and retires only that identity', () => {
  const f = fixture(); f.flags.geometry = true;
  const first = f.add('first'), second = f.add('second');
  second.top = -420;
  f.api.paintNewAbove(); f.api.pill().activate();
  assert.equal(f.doc.activeElement, first);
  assert.deepEqual([...f.api.offers], ['second']);
  assert.equal(f.counts().scrolls, 1); assert.equal(f.counts().released, 1);
  assert.equal(f.counts().remembered, 1);
});

test('1210 after landing, remaining arrivals on each side keep the appropriate control', () => {
  const f = fixture(); f.flags.geometry = true;
  const chosen = f.add('first-released');
  const behind = f.add('now-behind'), ahead = f.add('now-ahead');
  behind.top = -420;
  ahead.top = 900;
  f.api.paintNewAbove();
  f.api.pill().activate();
  assert.equal(f.doc.activeElement, chosen);
  assert.deepEqual([...f.api.offers], ['now-behind']);
  assert.deepEqual([...f.api.below.keys()], ['now-ahead']);
  f.api.paintNewAbove();
  assert.equal(f.api.pill().textContent, 'New above · 1 ↑');
});

test('1210 the combined arrival control keeps its specified upper target', () => {
  const f = fixture(); f.flags.geometry = true;
  const first = f.add('first-offered'), requested = f.add('from-combined-control');
  first.top = -420;
  f.api.jumpToNewAbove(f.list, requested);
  assert.equal(f.doc.activeElement, requested);
  assert.deepEqual([...f.api.offers], ['first-offered']);
  assert.equal(f.api.below.size, 0);
});

test('1242 failed focus, stale source and out-of-view activation retain the offered identity', () => {
  for (const fault of ['focus', 'source', 'landing']) {
    const f = fixture(); f.flags.geometry = true;
    const entry = f.add('arrival'); f.api.paintNewAbove();
    if (fault === 'focus') entry.focus = () => {};
    if (fault === 'source') entry.focus = () => { f.records.set('arrival', { ...f.records.get('arrival') }); };
    if (fault === 'landing') f.window.scrollTo = () => { entry.top = -10; };
    f.api.pill().activate();
    assert.equal(f.api.offers.has('arrival'), true, fault);
  }
});

test('866 New above keeps its offer while the owning window clips the focused card', () => {
  const f = fixture(), card = f.add('in-window'), following = f.add('in-feed');
  f.flags.geometry = true;
  following.top = 940;
  const body = { clientTop: 0, clientHeight: 0, getBoundingClientRect: () => ({ left: 20, right: 480, top: 720 }),
    closest: () => null };
  card.closest = () => body;
  card.getBoundingClientRect = () => ({ left: 20, right: 480, top: 720, bottom: 800, height: 80 });
  f.api.windows({ isMoved: id => id === 'in-window', land: () => card, placeholder: () => null });
  f.api.paintNewAbove();
  f.api.pill().activate();
  assert.equal(f.doc.activeElement, card);
  assert.equal(f.api.offers.has('in-window'), true);
  assert.equal(f.api.offers.has('in-feed'), true);
  body.clientHeight = 80;
  f.api.pill().activate();
  assert.equal(f.api.offers.has('in-window'), false);
  assert.equal(f.api.offers.has('in-feed'), false);
  assert.equal(f.api.below.has('in-feed'), true);
  assert.equal(f.counts().scrolls, 0);
});

test('1242 unavailable, authority, retired and hidden pages cannot activate an old offer', () => {
  for (const fault of ['unavailable', 'authority', 'retired', 'hidden']) {
    const f = fixture(); f.flags.geometry = true; f.add('arrival'); f.api.paintNewAbove();
    if (fault === 'unavailable') f.api.unavailable(true);
    if (fault === 'authority') f.flags.authority = true;
    if (fault === 'retired') f.api.retire();
    if (fault === 'hidden') f.list.hidden = true;
    f.api.pill().activate();
    assert.equal(f.counts().scrolls, 0, fault); assert.equal(f.doc.activeElement, f.writing);
    assert.equal(f.api.offers.has('arrival'), true, 'unconfirmed access does not invent a read');
  }
});

test('1242 changing count updates one accessible control and hides it at zero', () => {
  const f = fixture(); f.add('a'); f.api.paintNewAbove(); const control = f.api.pill();
  assert.equal(control.getAttribute('aria-label'), 'Read 1 new message above');
  f.add('b'); f.api.paintNewAbove(); assert.equal(f.api.pill(), control);
  assert.equal(control.getAttribute('aria-label'), 'Read 2 new messages above');
  f.api.offers.clear(); f.api.paintNewAbove(); assert.equal(control.hidden, true);
});


test('a swipe holds the read report and its geometry until landing', () => {
  let settle;
  const workflow = { defer(key, read) { assert.equal(key, 'reading'); settle = read; return true; } };
  const f = fixture({ singleDossierWorkflow: workflow });
  const entry = f.add('next');
  entry.top = 0;
  const observe = f.api.cardsSeen(f.halfShown, item => item.isIntersecting);
  observe([{ target: entry, isIntersecting: true, intersectionRatio: 1 }]);
  assert.equal(f.counts().geometryReads, 0);
  assert.equal(f.reports.length, 0);
  workflow.defer = () => false;
  f.flags.geometry = true;
  settle();
  assert.equal(f.counts().geometryReads, 1);
  assert.equal(f.reports.length, 1);
});

test('1242 actual read pass clears manually read arrivals and reuses its existing card measurements', () => {
  const f = fixture(), arrivals = Array.from({ length: 5 }, (_, i) => f.add('manual-' + i));
  f.flags.geometry = true; for (const entry of arrivals) entry.top = 0;
  f.api.paintNewAbove(); const before = f.counts().columnReads, shown = f.halfShown;
  const observe = f.api.cardsSeen(shown, entry => entry.isIntersecting && entry.intersectionRatio >= 0.5);
  observe([{ target: arrivals[0], isIntersecting: true, intersectionRatio: 0.49 }]);
  assert.equal(f.api.offers.size, 5); assert.equal(f.counts().columnReads, before, 'unchanged count repaints nothing');
  observe(arrivals.map(target => ({ target, isIntersecting: true, intersectionRatio: 0.5 })));
  assert.equal(shown.size, 5, 'original visibility owner still learns all five');
  assert.equal(f.api.offers.size, 0); assert.equal(f.api.pill().hidden, true);
  assert.equal(f.counts().columnReads, before, 'hiding the last offer needs no column geometry');
  assert.equal(f.counts().geometryReads, 5, 'existing read pass measures each accepted card once'); assert.equal(f.counts().noteReads, 2);
  const versions = new Map(arrivals.map((entry, i) => [i + 1, { id: entry.dataset.id, revision: 1 }]));
  assert.deepEqual(f.reports, [['topic', 1, 5, [], versions]], 'the range carries the exact visible messages');
});

test('1242 stale, hidden and unavailable observer events retain current offers', () => {
  for (const fault of ['old-entry', 'topic', 'hidden-document', 'unavailable', 'authority', 'retired', 'disconnected']) {
    const f = fixture(), current = f.add('current'); f.flags.geometry = true; f.api.paintNewAbove(); let target = current;
    if (fault === 'old-entry') { target = f.doc.createElement('article'); target.dataset.id = 'current'; target.dataset.seq = current.dataset.seq; target.root = true; }
    if (fault === 'topic') f.records.set('current', { ...f.records.get('current'), topic_id: 'elsewhere' });
    if (fault === 'hidden-document') f.doc.visibilityState = 'hidden';
    if (fault === 'unavailable') f.api.unavailable(true);
    if (fault === 'authority') f.flags.authority = true;
    if (fault === 'retired') f.api.retire();
    if (fault === 'disconnected') current.remove();
    f.api.cardsSeen(new Set(), e => e.isIntersecting && e.intersectionRatio >= 0.5)([{ target, isIntersecting: true, intersectionRatio: 0.5 }]);
    assert.equal(f.api.offers.has('current'), true, fault); assert.ok(f.counts().geometryReads <= 1, 'only the read owner may measure');
  }
});

// Use the real noteRead guard, with its post-guard work returning at the
// existing unloaded-layout fence; no fake counter stands in for eligibility.
test('1242 observer and actual read owner share refusal eligibility', () => {
  for (const fault of ['unfocused', 'inert', 'review', 'hidden-feed', 'landing', 'no-read-owner']) {
    const f = fixture(), arrival = f.add('guarded'); f.api.paintNewAbove();
    if (fault === 'unfocused') f.flags.unfocused = true;
    if (fault === 'inert') f.main.inert = true;
    if (fault === 'review') f.api.review(true);
    if (fault === 'hidden-feed') f.list.hidden = true;
    if (fault === 'landing') f.api.landing(true);
    if (fault === 'no-read-owner') f.api.reading(null);
    const notePorts = { stackFeed: null, retired: false, readingStopped: false, unreadLandingBusy: fault === 'landing', $: id => ({main:f.main,messages:f.list})[id],
      readThrough: fault === 'no-read-owner' ? null : {}, topic: {id:'topic'}, topicUnavailable: false,
      authorityReviewPending: () => false, review: {open:fault === 'review'}, document:f.doc,
      registry:{}, laidOut:false, sightNewArrivals() {} };
    const read = new Function(...Object.keys(notePorts), eligibilityCode + readCode + ';return noteRead;')(...Object.values(notePorts));
    assert.doesNotThrow(read, 'actual read owner refuses this context before reading');
    const shown = new Set();
    f.api.cardsSeen(shown, e => e.isIntersecting)([{target:arrival,isIntersecting:true}]);
    assert.equal(shown.has(Number(arrival.dataset.seq)),true,'visibility state still updates');
    assert.equal(f.api.offers.has('guarded'), true, fault);
  }
});

test('1242 observer cannot count a feed read before layout or while Reader owns reading', () => {
  for (const fault of ['layout','Reader']) {
    const f=fixture(),arrival=f.add('guarded');f.api.paintNewAbove();
    if(fault==='layout')f.api.layout(false);else f.api.reader({source:{source_ref:{kind:'message',id:'reader'}}});
    f.api.cardsSeen(new Set(),e=>e.isIntersecting)([{target:arrival,isIntersecting:true}]);
    assert.equal(f.api.offers.has('guarded'),true,fault);
  }
});

// Actual noteRead, onScreen and seenRanges; only report transport is modeled.
test('1242 stale true observer event preserves the offer until current geometry is accepted', () => {
 const f=fixture(), card=f.add('stale'); f.flags.geometry=true; f.api.paintNewAbove();
 const observe=f.api.cardsSeen(f.halfShown,e=>e.isIntersecting);
 observe([{target:card,isIntersecting:true}]);
 assert.equal(f.counts().geometryReads,1); assert.equal(f.api.offers.has('stale'),true,'queued true event is now offscreen');
 assert.deepEqual(f.reports,[]);
 card.top=0; observe([{target:card,isIntersecting:true}]);
 assert.equal(f.counts().geometryReads,2,'one existing read measurement per pass, no duplicate scan');
 assert.equal(f.api.offers.has('stale'),false); assert.deepEqual(f.reports, [['topic', 1, 1, [], new Map([[1, { id: 'stale', revision: 1 }]])]]);
});

test('747 the pinned bar keeps a covered arrival out of the read report', () => {
  const f = fixture(), card = f.add('covered');
  f.flags.geometry = f.flags.pinned = true;
  card.getBoundingClientRect = () => ({ top: card.top, bottom: card.top + 40, height: 40 });
  f.api.paintNewAbove();
  const visible = f.api.cardsSeen(f.halfShown, entry => entry.isIntersecting);
  const intersection = [{ target: card, isIntersecting: true }];
  card.top = 2;
  visible(intersection);
  assert.equal(f.api.offers.has('covered'), true);
  assert.deepEqual(f.reports, []);
  card.top = 50;
  visible(intersection);
  assert.equal(f.api.offers.has('covered'), false);
  assert.deepEqual(f.reports, [['topic', 1, 1, [], new Map([[1, { id: 'covered', revision: 1 }]])]]);
});

test('1210 a retracted reply leaves New above even while its entry is connected', () => {
  const f = fixture();
  const entry = f.add('reply');
  f.api.paintNewAbove();
  assert.equal(f.api.pill().hidden, false);
  f.records.get('reply').removal = { kind: 'retracted' };
  f.api.pill().activate();
  assert.equal(f.counts().released, 0, 'a stale button cannot activate the retracted reply');
  f.api.paintNewAbove();
  assert.equal(entry.isConnected, true);
  assert.equal(f.api.pill().hidden, true);
});
