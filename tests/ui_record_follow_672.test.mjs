import { preparedDossierOf } from '../web/reply-stacks.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const source = readFileSync(new URL('../web/app.mjs', import.meta.url), 'utf8');
const scope = source.indexOf('function inArrivalScope(');
const prune = source.indexOf('function pruneOffCenterArrivals(', scope);
const start = source.indexOf('const newBelow =');
const end = source.indexOf('function watchListAnchor(', start);
assert.ok(scope >= 0 && prune > scope && start > prune && end > start);

function nearBottom(withWindow = false) {
  const id = 'arrival';
  const item = { topic_id: 'topic', author_id: 'agent', stack_position: { root_id: 'dossier' } };
  const frames = [], scrolls = [];
  let placements = 0;
  const window = { scrollY: 1022, scrollTo: request => scrolls.push(request) };
  let cardBottom = 2250, cardHeight = 180;
  const card = {
    dataset: { id, seq: '2' }, isConnected: true,
    getBoundingClientRect: () => ({ left: 20, right: 620, height: cardHeight,
      top: cardBottom - window.scrollY - cardHeight, bottom: cardBottom - window.scrollY }),
  };
  const list = {
    isConnected: true, hidden: false, contains: entry => entry === card,
    querySelectorAll: () => [], getBoundingClientRect: () => ({ left: 20, width: 600 }),
  };
  const document = {
    visibilityState: 'visible', scrollingElement: { scrollHeight: 2000 }, querySelector: () => null,
  };
  const style = () => {
    const values = new Map();
    return { getPropertyValue: key => values.get(key) ?? '', setProperty: (key, value) => values.set(key, value),
      removeProperty: key => values.delete(key) };
  };
  const main = { append() {}, hasAttribute: () => false, querySelector: () => null, style: style() };
  const sheet = { style: style() };
  const context = vm.createContext({
    isolatedChatReply: null, preparedDossierOf, singleDossier: null,
    window, document, desktopTopicBar: null, innerHeight: 900, topic: { id: 'topic' }, topicAgents: null, topicKnowledgeHost: null, views: { messages: new Map([[id, item]]) },
    messageEntries: new Map([[id, card]]), bootstrap: { actor: 'reader' },
    retired: false, topicUnavailable: false, authorityReviewPending: () => false, typingField: () => false,
    activeWritingPlace: () => null, actedListCard: () => null, listActAnchor: null, savedDossierHold: null,
    feedViewportTop: () => 0, cardIn: entry => entry,
    readingFeedTop: () => 0, cardRead: () => false, revisionOf: item => item?.revision ?? 1, newAbove: new Set(), newAboveButton: null, getComputedStyle: () => ({ fontSize: '16px' }),
    readingGesture: 1, messageWindows: null, forYouWindow: { place: () => { placements++; } }, anchorHold: null, listEndHold: null, roomy: null,
    stackState: () => ({ arrivalFolds: new Map() }), entries: () => [], captureRecordFolds: () => null, holdVisibleReplyPlaces() {},
    drawn: () => true, requestAnimationFrame: callback => frames.push(callback),
    $: name => ({ messages: list, main, 'new-message-sheet': sheet,
      'inline-composer': { getBoundingClientRect: () => ({ top: 1100 }) } })[name],
    button: () => ({
      hidden: false, setAttribute() {},
      style: style(),
      getBoundingClientRect: () => ({ height: 36 }),
    }),
  });
  vm.runInContext(source.slice(scope, prune) + source.slice(start, end), context, { filename: 'actual-app:record-arrivals' });
  const ids = [id];
  if (withWindow) {
    const moved = 'in-window';
    ids.push(moved);
    context.views.messages.set(moved, { ...item, id: moved });
    context.messageEntries.set(moved, { dataset: { id: moved, seq: '3' }, isConnected: true });
    context.messageWindows = { isMoved: id => id === moved };
    context.dossierForYou = reply => reply.id === moved;
    context.paintNewBelow = () => {};
  }
  const saved = context.beforeRecordArrival(ids);
  assert.equal(document.scrollingElement.scrollHeight - 900 - window.scrollY, 78);
  assert.equal(saved.nearBottom, true);
  document.scrollingElement.scrollHeight += 180;
  context.afterRecordArrival(saved);
  assert.equal(frames.length, 1, 'the arrival schedules its first follow frame');
  return {
    context, scrolls, frame: (time = 16) => frames.shift()(time),
    placements: () => placements,
    pill: () => vm.runInContext('newBelowButton?.textContent', context),
    scrollAway() { context.readingGesture++; window.scrollY -= 160; },
    exposeCard() { cardBottom = window.scrollY + 550; },
    growCard(height) { cardBottom += height; cardHeight += height; document.scrollingElement.scrollHeight += height; },
  };
}

test('2027 a gesture selecting other replies blocks the pending fold until the selection clears', () => {
  const page = nearBottom(), { context } = page;
  const section = {}, fold = { readingId: 'r1', gesture: context.readingGesture, archive: new Set(['r2', 'r3']) };
  const state = { sections: new Map([['root', section]]), deferredArrivalFolds: new Map([['root', fold]]), arrivalFolds: new Map() };
  const selection = { isCollapsed: false, containsNode: (node, partial) => node === section && partial };
  const list = { ownerDocument: { getSelection: () => selection } };
  let paints = 0;
  context.stackState = () => state;
  context.entryOf = () => null;
  context.keepListAnchor = paint => paint();
  context.feedOf = () => ({ arrange: () => paints++ });
  page.scrollAway();
  context.releaseFocusedRecordFolds(list);
  assert.equal(paints, 0);
  assert.equal(state.deferredArrivalFolds.get('root'), fold);
  selection.isCollapsed = true;
  context.releaseFocusedRecordFolds(list);
  context.releaseFocusedRecordFolds(list);
  assert.equal(paints, 1);
  assert.equal(state.deferredArrivalFolds.size, 0);
  assert.equal(state.arrivalFolds.get('root'), fold);
});

test('2027 clearing a selection keeps its end reply as the anchor even if the drag left focus on its start', () => {
  const { context } = nearBottom();
  const start = { dataset: { id: 'r2' } }, end = { isConnected: true, contains: () => true };
  const fold = { readingId: 'r3', fromSelection: true, gesture: context.readingGesture, archive: new Set(['r1']) };
  const state = { sections: new Map([['root', {}]]), deferredArrivalFolds: new Map([['root', fold]]), arrivalFolds: new Map() };
  context.messageEntries.set('r3', end);
  context.document.activeElement = start;
  context.entryOf = () => start;
  context.inView = () => true;
  context.stackState = () => state;
  context.keepListAnchor = (paint, act, options) => {
    assert.equal(options.replyOpening.node, end);
    assert.equal(options.replyOpening.selected, true, 'hold the body even when its reply label changes');
    paint();
  };
  context.feedOf = () => ({ arrange() {} });
  context.releaseFocusedRecordFolds({ ownerDocument: { getSelection: () => ({ isCollapsed: true }) } });
  assert.equal(state.arrivalFolds.get('root'), fold);
});

test('a feed arrival never scrolls the open Knowledge tab', () => {
  const page = nearBottom();
  page.context.topicKnowledgeHost = {};
  page.frame();
  assert.equal(page.scrolls.length, 0);
});

test('866 the floating reply still gets a feed offer when the same update follows an ordinary arrival', () => {
  const page = nearBottom(true);
  assert.deepEqual([...vm.runInContext('newBelow.keys()', page.context)], ['in-window']);
  page.frame();
  assert.equal(page.scrolls.length, 1, 'the ordinary arrival still starts its glide');
});

test('672 wheeling away before the first near-bottom glide keeps the arrival in the catch-up pill', () => {
  const page = nearBottom();
  page.scrollAway();
  page.frame();
  assert.deepEqual(page.scrolls, []);
  assert.equal(page.pill(), '↓ 1 new');
  assert.ok(page.placements() > 0, 'the live jump updates the dock boundary');
  const { $, views, paintNewBelow } = page.context;
  const gaps = () => ['main', 'new-message-sheet'].map(id => $(id).style.getPropertyValue('--arrival-room'));
  assert.deepEqual(gaps(), ['48px', '48px'], 'the page and composer both reserve space for the pill');
  views.messages.delete('arrival');
  paintNewBelow();
  assert.deepEqual(gaps(), ['', ''], 'both gaps close when the arrival goes away');
});

test('672 interrupted following does not count a card now exposed in the feed', () => {
  const page = nearBottom();
  page.scrollAway();
  page.exposeCard();
  page.frame();
  assert.deepEqual(page.scrolls, []);
  assert.equal(page.pill(), undefined);
});

test('713 a sent card takes priority over a queued near-bottom glide', () => {
  const page = nearBottom();
  page.context.activeWritingPlace = () => ({});
  page.frame();
  assert.deepEqual(page.scrolls, []);
  assert.equal(page.pill(), '↓ 1 new');
});

for (const retire of ['new data source', 'retired page']) {
  test(`672 an interrupted glide cannot change the catch-up count on a ${retire}`, () => {
    const page = nearBottom();
    page.scrollAway();
    if (retire === 'new data source') page.context.views = { messages: page.context.views.messages };
    else page.context.retired = true;
    page.frame();
    assert.deepEqual(page.scrolls, []);
    assert.equal(page.pill(), undefined);
  });
}

test('672 a glide that times out while its arrival grows leaves a catch-up count', () => {
  const page = nearBottom();
  page.frame(0);
  assert.equal(page.scrolls.length, 1, 'glide started toward the arriving card');
  page.growCard(200);
  page.frame(1000);
  assert.equal(page.pill(), '↓ 1 new');
});

test('716 a counted revision clears only after one sustained second of qualified sight', () => {
  const { context } = nearBottom(), visible = new Set(['arrival']);
  let now = 0, delay = null;
  context.performance = { now: () => now };
  context.setTimeout = (_callback, ms) => { delay = ms; return 1; };
  context.clearTimeout = () => { delay = null; };
  context.noteRead = () => {};
  context.revisionOf = item => item.revision ?? 1;
  vm.runInContext("newBelow.set('arrival', null); newBelow.set('another', null);", context);
  // Isolate the real dwell logic from the unrelated paint fixture.
  context.paintNewBelow = () => {};
  const retained = id => vm.runInContext('newBelow.has(' + JSON.stringify(id) + ')', context);
  context.sightNewArrivals(visible);
  assert.equal(delay, 1000);
  now = 700;
  context.sightNewArrivals();
  assert.equal(delay, null, 'leaving the reading viewport cancels the dwell');
  now = 1000;
  context.sightNewArrivals(visible);
  now = 1700;
  context.views.messages.get('arrival').revision = 2;
  context.sightNewArrivals(visible);
  assert.equal(delay, 1000, 'new published words start a new dwell');
  now = 2699;
  context.sightNewArrivals(visible);
  assert.ok(retained('arrival'));
  assert.equal(delay, 1);
  now = 2700;
  context.sightNewArrivals(visible);
  assert.equal(retained('arrival'), false);
  assert.ok(retained('another'), 'the unobserved identity stays counted');
});

test('1210 a near-bottom arrival cannot follow past a partly visible topic header', () => {
  const page = nearBottom();
  const { context } = page;
  const element = context.$;
  context.$ = id => id === 'main'
    ? { querySelector: () => ({ getBoundingClientRect: () => ({ top: -20, bottom: 40, height: 60 }) }) }
    : element(id);
  assert.equal(vm.runInContext('canFollowRecord()', context), false);
});

test('1310 at the header only an unrepresented root waits, even when the returning dossier was archived', () => {
  const { context } = nearBottom(), waiting = new Set();
  context.topicHeaderInView = () => true;
  context.stackState = () => ({ stacks: [{ id: 'dossier', dossier: 'dossier' }], below: new Set(['dossier']), waiting });
  context.views.messages.get('arrival').reply_to = 'dossier';
  context.views.messages.set('fresh', { id: 'fresh', topic_id: 'topic', author_id: 'agent' });
  assert.equal(context.holdFeedArrivals(context.$('messages'), new Set(['arrival', 'fresh'])), true);
  assert.deepEqual([...waiting], ['fresh']);
});

test('1310 a previous arrival cannot resume scrolling after a newer dossier returns', () => {
  const page = nearBottom(), { context } = page;
  page.frame(0);
  assert.equal(page.scrolls.length, 1, 'the first arrival starts a glide');
  // A newer reply brings its dossier above the reading place. Its paint
  // shifts the old destination while the first glide still has a frame queued.
  const id = 'returning';
  context.views.messages.set(id, { id, reply_to: 'b', author_id: 'agent', stack_position: { root_id: 'b' } });
  context.messageEntries.set(id, { dataset: { id, seq: '3' }, isConnected: true,
    getBoundingClientRect: () => ({ top: -350, bottom: -100, height: 250 }) });
  const next = context.beforeRecordArrival(new Set([id]));
  page.growCard(250);
  context.afterRecordArrival(next);
  page.frame(30);
  assert.equal(page.scrolls.length, 1, 'the old glide must not retarget after the new paint');
  assert.equal(page.pill(), '↓ 1 new', 'the earlier card is still offered below');
});
