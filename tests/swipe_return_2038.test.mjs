import assert from 'node:assert/strict';
import test from 'node:test';
import { consumeTail } from '../web/message-fold-swipe.mjs';
import { StackFeed } from '../web/stack-feed.mjs';

// Real Feed listeners, with a replaced card after each fold. Dispatch through
// document capture first, including samples that never reach a swipe surface.
function fixture(single = false) {
  const doc = Object.assign(new EventTarget(), {
    documentElement: { dataset: { foldOnSwipe: 'on' } }, getSelection: () => null,
    defaultView: {}, createElement: () => ({ setAttribute() {} }), body: { append() {} },
  });
  const calls = [];
  class Feed extends StackFeed {
    listen() {}
    starredDragAt() {}
    gestureTarget(target) { return target.gesture; }
    setFold({ id, starred }, on) {
      if (starred || this.state.folded.has(id) === on) return false;
      calls.push([id, on]);
      if (on) this.state.folded.add(id);
      else this.state.folded.delete(id);
      return true;
    }
  }
  const list = Object.assign(new EventTarget(), { ownerDocument: doc });
  const feed = new Feed({ list, doc });
  const section = { isConnected: true, contains: () => true, dataset: {}, querySelector: () => null };
  const found = { stack: { id: 'root' }, section };
  const view = { enabled: single, root: 'root', section: () => section };
  feed.singleDossierWorkflow = { view, sameSelection: () => () => true };
  const card = (id = 'a', starred = false) =>
    ({ closest: () => null, gesture: { found, item: { id, starred }, whole: false } });
  let time = 0;
  const send = (target, type, dt, data, trace) => {
    const event = Object.assign(new Event(type, { cancelable: true }), data);
    const previous = time;
    time += dt;
    Object.defineProperties(event, { timeStamp: { value: time }, target: { value: target } });
    doc.dispatchEvent(event);
    if (trace) trace.push({ gap: event.timeStamp - previous, consumeTail: consumeTail(doc, event) });
    if (target) list.dispatchEvent(event);
    return event.defaultPrevented;
  };
  const wheel = (deltaX, dt = 16, target = card(), keys = {}, trace) =>
    send(target, 'wheel', dt, { deltaX, deltaY: 0, ...keys }, trace);
  const finger = (target, type, dt, x, y = 0, trace) => {
    const points = [{ identifier: 7, clientX: x, clientY: y }];
    return send(target, type, dt, { touches: type === 'touchend' ? [] : points, changedTouches: points }, trace);
  };
  const touch = (dx, gap, target = card(), trace, hold = 16) => {
    finger(target, 'touchstart', gap, 150, 0, trace);
    finger(target, 'touchmove', hold, 150 + dx / 2);
    return finger(target, 'touchend', 16, 150 + dx);
  };
  return { feed, wheel, touch, finger, calls, card, view };
}

const folded = [['a', true]], unfolded = [...folded, ['a', false]];
const right = [-30, -30, -30, -30, -18, -10, -5, -2, -1];
const back = Array(8).fill(30);
const gaps = [150, 300, 399, 400, 430];

for (const single of [false, true]) {
  const mode = single ? 'Single Dossier' : 'Feed';
  for (const gap of [49, 50, ...gaps]) test(`2038 ${mode} RIGHT + BACK then LEFT at ${gap} ms`, t => {
    const { wheel, calls } = fixture(single);
    for (const x of [...right, ...back]) assert.equal(wheel(x), true);
    assert.deepEqual(calls, folded);
    const trace = [];
    wheel(30, gap, undefined, {}, trace);
    for (const x of right.slice(1)) wheel(-x);
    t.diagnostic(JSON.stringify({ trace, calls }));
    assert.deepEqual(trace, [{ gap, consumeTail: gap < 400 }]);
    assert.deepEqual(calls, gap < 50 ? folded : unfolded);
    wheel(-90, 399);
    assert.equal(calls.length, gap < 50 ? 1 : 2);
  });

  for (const gap of [1, ...gaps]) test(`2038 ${mode} contact ${gap} ms after lift`, t => {
    const { touch, calls } = fixture(single);
    const trace = [];
    touch(100, 0);
    touch(-100, gap, undefined, trace, 600);
    t.diagnostic(JSON.stringify({ trace, calls }));
    assert.deepEqual(trace, [{ gap, consumeTail: gap < 400 }]);
    assert.deepEqual(calls, unfolded);
    touch(100, 400);
    touch(-100, 1);
    assert.deepEqual(calls, [...unfolded, ...unfolded]);
  });
}

test('2038 same-direction momentum for 912 ms, a foreign sample and an interrupted return stay guarded', () => {
  const { wheel, calls, card, feed, view } = fixture();
  wheel(-90);
  for (let i = 0; i < 57; i++) wheel(-4);
  wheel(-90, 250);
  wheel(0, 150, null, { deltaY: 30 });
  wheel(90, 49);
  wheel(60, 150);
  wheel(10, 12, null);
  wheel(50, 10);
  feed.state.folded.add('b');
  wheel(90, 150, card('b'));
  wheel(90, 150, card(), { metaKey: true });
  wheel(90, 150, card(), { ctrlKey: true });
  view.enabled = true;
  wheel(90, 150);
  assert.deepEqual(calls, folded);
  view.enabled = false;
  wheel(90, 150);
  assert.deepEqual(calls, unfolded);
});

test('2038 a guarded finger cannot switch rows, input type, direction or axis to unfold', () => {
  const { wheel, touch, finger, calls, card, feed } = fixture();
  touch(90, 0);
  feed.state.folded.add('b');
  touch(-90, 100, card('b'));
  wheel(90, 100);
  const a = card();
  for (const [dx, dy] of [[25, 0], [0, 60]]) {
    finger(a, 'touchstart', 10, 120);
    finger(a, 'touchmove', 16, 120 + dx, dy);
    finger(a, 'touchend', 16, 10);
  }
  assert.deepEqual(calls, folded);
  touch(-90, 1);
  assert.deepEqual(calls, unfolded);
});

test('2038 Single Dossier leaves whole and starred messages alone on a left swipe', () => {
  const { wheel, touch, card, calls } = fixture(true);
  wheel(90);
  touch(-90, 400);
  wheel(-90, 400, card('a', true));
  wheel(90, 100, card('a', true));
  assert.deepEqual(calls, []);
});

for (const single of [false, true]) {
  const mode = single ? 'Single Dossier' : 'Feed';
  test(`2038 ${mode} folding earlier messages does not arm a return on a row that was already folded`, () => {
    const { wheel, feed, calls } = fixture(single);
    feed.state.folded.add('a');
    feed.foldThrough = () => feed.setFold({ id: 'earlier' }, true);
    wheel(-90, 430, undefined, { altKey: true });
    wheel(90, 150);
    assert.deepEqual(calls, [['earlier', true]]);
  });

  test(`2038 ${mode} a held return cannot unfold another row after replacement`, () => {
    const { touch, finger, card, feed, calls } = fixture(single);
    touch(90, 0);
    feed.state.folded.add('b');
    const row = card();
    finger(row, 'touchstart', 1, 120);
    row.gesture = card('b').gesture;
    finger(row, 'touchend', 16, 20);
    assert.deepEqual(calls, folded);
  });

  for (const split of [false, true]) test(`2038 ${mode} ignores Command on the ${split ? 'second' : 'first'} wheel sample of a message swipe`, () => {
    const { wheel, card, calls } = fixture(single);
    const modified = sign => {
      if (split) wheel(50 * sign, 430);
      assert.equal(wheel((split ? 40 : 90) * sign, split ? 16 : 430, card(), { metaKey: true }), false);
    };
    modified(-1);
    assert.deepEqual(calls, []);
    wheel(-90, 430);
    modified(1);
    assert.deepEqual(calls, folded);
    wheel(90, 430);
    assert.deepEqual(calls, unfolded);
  });
}
