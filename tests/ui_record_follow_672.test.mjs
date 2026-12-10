import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const source = readFileSync(new URL('../web/app.mjs', import.meta.url), 'utf8');
const start = source.indexOf('const newBelow =');
const end = source.indexOf('function watchListAnchor(', start);
assert.ok(start >= 0 && end > start);

function nearBottom() {
  const id = 'arrival';
  const item = { author_id: 'agent', stack_position: { root_id: 'dossier' } };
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
  const style = new Map();
  const context = vm.createContext({
    window, document, desktopTopicBar: null, innerHeight: 900, views: { messages: new Map([[id, item]]) },
    messageEntries: new Map([[id, card]]), bootstrap: { actor: 'reader' },
    retired: false, topicUnavailable: false, authorityReviewPending: () => false, typingField: () => false,
    activeWritingPlace: () => null,
    readingGesture: 1, messageWindows: null, forYouWindow: { place: () => { placements++; } }, anchorHold: null, listEndHold: null, roomy: null,
    stackState: () => ({ arrivalFolds: new Map() }), entries: () => [], captureRecordFolds: () => null,
    drawn: () => true, requestAnimationFrame: callback => frames.push(callback),
    $: name => ({ messages: list, main: { append() {} },
      'new-message-sheet': { getBoundingClientRect: () => ({ top: 1100 }) } })[name],
    button: () => ({
      hidden: false, setAttribute() {},
      style: {
        getPropertyValue: key => style.get(key) ?? '',
        setProperty: (key, value) => style.set(key, value),
      },
    }),
  });
  vm.runInContext(source.slice(start, end), context, { filename: 'actual-app:record-arrivals' });
  const saved = context.beforeRecordArrival([id]);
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

test('672 wheeling away before the first near-bottom glide keeps the arrival in the catch-up pill', () => {
  const page = nearBottom();
  page.scrollAway();
  page.frame();
  assert.deepEqual(page.scrolls, []);
  assert.equal(page.pill(), '↓ 1 new');
  assert.ok(page.placements() > 0, 'the live jump updates the dock boundary');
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
