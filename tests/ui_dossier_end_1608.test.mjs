import test from 'node:test';
import assert from 'node:assert/strict';
import { AttemptError } from '../web/api.mjs';
import { CardScroll } from '../web/card-scroll.mjs';
import { MessageMenu } from '../web/message-menu.mjs';
import { miniDocument } from './fixtures/mini_dom.mjs';

const busy = () => new AttemptError('Busy', 503, { error: { code: 'SERVER_BUSY' } });
const source = { source_ref: { id: 'm' }, body: 'The complete sentence.', revision: 1 };
const settle = () => new Promise(setImmediate);

function fixture(t, read = () => { throw busy(); }) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 10000 });
  const doc = miniDocument(), card = doc.byId('message'), words = doc.createElement('span'), cue = doc.createElement('span');
  words.className = 'message-preview';
  cue.className = 'message-preview-cue';
  words.textContent = 'The complete';
  card.append(words, cue);
  card.ownerDocument = words.ownerDocument = doc;
  card.getBoundingClientRect = words.getBoundingClientRect = () => ({ height: 100 });
  card.style = {};
  const events = new EventTarget(), reads = [];
  let visible = true, report;
  doc.defaultView = Object.assign(events, { IntersectionObserver: class {
    constructor(callback) { report = () => callback([{ target: card, isIntersecting: visible }]); }
    observe() { queueMicrotask(report); }
    unobserve() {}
  } });
  const item = { id: 'm', revision: 1, preview: true };
  const scroll = new CardScroll({ read: async (id, lane) => {
    reads.push([lane, Date.now() - 10000]);
    return read(reads.length, lane);
  } });
  const draw = (row = item) => scroll.dossierEnds(new Map([[card, row]]));
  const tick = async ms => { t.mock.timers.tick(ms); await settle(); };
  const full = () => MessageMenu.prototype.cardToolState.call({ clipped: scroll.clipped.bind(scroll) }, card, item).full;
  const light = () => scroll.expand(card, item, undefined, { intent: true });
  const online = () => events.dispatchEvent(new Event('online'));
  draw();
  return { doc, card, item, scroll, reads, draw, tick, light, online, full,
    visible(value) { visible = value; report(); } };
}

test('1608 busy reads retry at 2, 8 and 30 second intervals, never promoting an automatic retry on focus', async t => {
  const f = fixture(t);
  await f.tick(0);
  f.draw({ ...f.item });
  await f.tick(1999);
  assert.equal(f.reads.length, 1);
  f.doc.activeElement = f.card;
  await f.tick(1);
  await f.tick(7999);
  assert.equal(f.reads.length, 2);
  await f.tick(1);
  await f.tick(29999);
  assert.equal(f.reads.length, 3);
  await f.tick(1);
  f.draw(); f.visible(false); f.visible(true);
  await f.tick(60000);
  assert.deepEqual(f.reads, [0, 2000, 10000, 40000].map(ms => ['background', ms]));
});

test('1608 a slow excerpt stays quiet, shows loading, then Retry and Show all only after exhaustion', async t => {
  let finish;
  const f = fixture(t, n => {
    if (n === 1 || n === 5) return new Promise((resolve, reject) => { finish = n === 1 ? reject : resolve; });
    throw busy();
  });
  await f.tick(0);
  assert.equal(f.full(), false);
  await f.tick(1999);
  assert.doesNotMatch(f.card.text, /Loading|Retry/);
  await f.tick(1);
  assert.match(f.card.text, /Loading the rest…/);
  finish(busy()); await settle();
  for (const ms of [2000, 8000, 30000]) {
    assert.equal(f.full(), false);
    assert.doesNotMatch(f.card.text, /Retry/);
    await f.tick(ms);
  }
  assert.match(f.card.text, /Couldn't load the rest · Retry/);
  assert.equal(f.full(), true);
  const button = f.card.querySelector('button');
  button.listeners.click({ stopPropagation() {} });
  await settle();
  assert.equal(f.reads.at(-1)[0], 'foreground');
  assert.doesNotMatch(f.card.text, /Couldn't load/);
  // The old Excerpt cue or a lingering retry line adds a row to the
  // measured height that would persist after a new reply arrives.
  f.card.getBoundingClientRect = () => ({ height: !f.card.dataset.endRead || /Loading|Retry/.test(f.card.text) ? 127 : 100 });
  finish(source); await settle();
  assert.equal(f.card.style.maxHeight, '100px');
  assert.equal(f.card.dataset.endRead, undefined);
  assert.equal(f.card.dataset.whole, 'shown');
  assert.equal(f.full(), false);
  assert.doesNotMatch(f.card.text, /Loading|Retry/);
});

test('1608 retries recheck visibility, reconnect restarts once, and success cancels later reads', async t => {
  const f = fixture(t, n => {
    if (n === 1) throw new AttemptError('Offline');
    if (n === 2) throw new TypeError('Failed to fetch');
    return source;
  });
  await f.tick(0);
  f.visible(false);
  await f.tick(12000);
  assert.equal(f.reads.length, 1);
  f.visible(true);
  await settle();
  f.online();
  await settle();
  f.online();
  await f.tick(60000);
  assert.deepEqual(f.reads, [['background', 0], ['background', 12000], ['background', 12000]]);
  assert.equal(f.card.dataset.whole, 'shown');
});

test('1608 lighting a waiting excerpt gets one foreground read, passive repaints cannot promote it', async t => {
  const f = fixture(t, n => { if (n === 1) throw busy(); return source; });
  await f.tick(0);
  await f.scroll.expand(f.card, f.item);
  assert.equal(f.reads.length, 1);
  await Promise.all([f.light(), f.light()]);
  await f.tick(41000);
  assert.deepEqual(f.reads, [['background', 0], ['foreground', 0]]);
  assert.equal(f.card.dataset.whole, 'shown');
});

test('1608 edits get a new retry budget, demotion cancels timers and restores middle-card tools', async t => {
  const f = fixture(t);
  await f.tick(0);
  await f.tick(1500);
  f.scroll.forget('m', f.card);
  f.draw({ ...f.item, revision: 2 });
  await settle();
  await f.tick(500);
  assert.equal(f.reads.length, 2);
  assert.doesNotMatch(f.card.text, /Loading/);
  await f.tick(1500);
  assert.equal(f.reads.length, 3);
  f.scroll.dossierEnds(new Map());
  await f.tick(60000);
  assert.equal(f.reads.length, 3);
  assert.doesNotMatch(f.card.text, /Loading|Retry/);
  assert.equal(f.card.dataset.endRead, undefined);
  assert.equal(f.full(), true);
});

for (const [status, code] of [[401, 'PERSON_SESSION_REQUIRED'], [403, 'FORBIDDEN'], [404, 'NOT_FOUND'], [503, 'AUTHORITY_CHANGED']]) {
  test(`1608 ${code} keeps manual Show all without passive, lighting or reconnect retries`, async t => {
    const f = fixture(t, () => { throw new AttemptError('Denied', status, { error: { code } }); });
    await f.tick(0);
    f.draw(); f.online(); f.visible(true);
    await f.light();
    await f.tick(60000);
    assert.deepEqual(f.reads, [['background', 0]]);
    assert.doesNotMatch(f.card.text, /Loading|Retry/);
    assert.equal(f.full(), true);
  });
}

test('1608 folding and reopening during a read repaints only the current visible end', async t => {
  let finish;
  const f = fixture(t, () => new Promise(resolve => { finish = resolve; }));
  await f.tick(0);
  f.scroll.dossierEnds(new Map());
  f.draw();
  await settle();
  finish(source); await settle();
  assert.deepEqual(f.reads, [['background', 0]]);
  assert.equal(f.card.dataset.whole, 'shown');
  await f.tick(10000);
  assert.doesNotMatch(f.card.text, /Loading|Retry/);
});

test('1608 reconnect resets an exhausted budget and an obsolete timer cannot read a replacement', async t => {
  const f = fixture(t);
  for (const ms of [0, 2000, 8000, 30000]) await f.tick(ms);
  assert.equal(f.full(), true);
  f.online(); await settle();
  assert.equal(f.full(), false);
  assert.doesNotMatch(f.card.text, /Retry/);
  await f.tick(2000);
  assert.deepEqual(f.reads.slice(4), [['background', 40000], ['background', 42000]]);
  f.scroll.dossierEnds(new Map());
  await f.tick(8000);
  assert.equal(f.reads.length, 6);
});

test('1608 transient foreground failure does not spend a background attempt or duplicate the timer', async t => {
  const f = fixture(t);
  await f.tick(0);
  await f.light();
  for (const ms of [2000, 8000, 30000]) await f.tick(ms);
  assert.deepEqual(f.reads.map(row => row[0]), ['background', 'foreground', 'background', 'background', 'background']);
  assert.match(f.card.text, /Retry/);
  await f.tick(60000);
  assert.equal(f.reads.length, 5);
});

for (const [reason, error] of [
  ['empty gateway response', new AttemptError('Restarting', 502, null)],
  ['gateway timeout', new AttemptError('Timed out', 504, null)],
  ['interrupted background deadline', new AttemptError('Interrupted', 0, null,
    { cause: new DOMException('The request deadline passed.', 'AbortError') })],
]) {
  test(`1608 a failed read with no server answer retries in the background on ${reason}`, async t => {
    const f = fixture(t, n => { if (n === 1) throw error; return source; });
    await f.tick(0);
    await f.tick(1999);
    assert.equal(f.reads.length, 1);
    await f.tick(1);
    assert.deepEqual(f.reads, [['background', 0], ['background', 2000]]);
    assert.equal(f.card.dataset.whole, 'shown');
    assert.equal(f.card.dataset.endRead, undefined);
  });
}

test('1608 cancelling the read itself clears the hint and permits a later read without scheduling a retry', async t => {
  const f = fixture(t, n => { if (n === 1) throw new DOMException('Cancelled', 'AbortError'); return source; });
  await f.tick(0);
  await f.tick(41000);
  assert.equal(f.reads.length, 1);
  assert.equal(f.card.dataset.endRead, undefined);
  assert.doesNotMatch(f.card.text, /Loading|Retry/);
  f.visible(true); await settle();
  assert.deepEqual(f.reads, [['background', 0], ['background', 41000]]);
  assert.equal(f.card.dataset.whole, 'shown');
});

for (const outcome of ['success', 'busy', 'hidden', 'demoted', 'refused', 'already loaded']) {
  test(`1608 explicit intent during the last background retry is consumed once (${outcome})`, async t => {
    let finishRetry, finishForeground;
    const f = fixture(t, n => {
      if (n === 4) return new Promise((resolve, reject) => {
        finishRetry = () => {
          if (outcome === 'already loaded') resolve(source);
          else if (outcome === 'refused') reject(new AttemptError('Denied', 403, { error: { code: 'FORBIDDEN' } }));
          else reject(busy());
        };
      });
      if (n === 5) return new Promise((resolve, reject) => {
        finishForeground = () => outcome === 'busy' ? reject(busy()) : resolve(source);
      });
      throw busy();
    });
    for (const ms of [0, 2000, 8000, 30000]) await f.tick(ms);
    assert.equal(f.reads.length, 4);
    const first = f.light(), second = f.light();
    f.draw();
    if (outcome === 'hidden') f.visible(false);
    if (outcome === 'demoted') f.scroll.dossierEnds(new Map());
    finishRetry(); await settle();
    if (outcome === 'success' || outcome === 'busy') {
      assert.deepEqual(f.reads[4], ['foreground', 40000]);
      assert.match(f.card.text, /Loading the rest…/);
      assert.doesNotMatch(f.card.text, /Couldn't load|Retry/);
      assert.equal(f.full(), false);
      finishForeground();
    }
    await Promise.all([first, second]);
    await f.tick(42000);
    assert.equal(f.reads.length, outcome === 'success' || outcome === 'busy' ? 5 : 4);
    if (outcome === 'busy') assert.match(f.card.text, /Couldn't load the rest · Retry/);
    if (outcome === 'success' || outcome === 'already loaded') assert.equal(f.card.dataset.whole, 'shown');
  });
}
