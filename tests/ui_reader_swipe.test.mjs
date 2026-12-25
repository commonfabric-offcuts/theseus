import test from 'node:test';
import assert from 'node:assert/strict';
import { Reader } from '../web/reader.mjs';
import { StackFeed } from '../web/stack-feed.mjs';
import { finishRailWheel, wheelSwipe } from '../web/message-fold-swipe.mjs';

function setup(t, feedFeedback = null) {
  const previous = globalThis.window;
  globalThis.window = { getSelection: () => ({ isCollapsed: true }) };
  t.after(() => { globalThis.window = previous; });
  const events = new Map(), calls = [];
  const doc = Object.assign(new EventTarget(), {
    getSelection: () => window.getSelection(),
    defaultView: { innerHeight: 568, getComputedStyle: at => ({ overflowX: at.overflowX ?? 'visible' }) },
    addEventListener() { assert.fail('the wheel observer must outlive the page run'); },
  });
  const surface = { clientWidth: 320, ownerDocument: doc,
    addEventListener: (name, fn) => events.set(name, fn) };
  const target = { parentElement: surface, scrollWidth: 100, clientWidth: 100, closest: () => null };
  const source = { source_ref: { kind: 'message', id: 'm1' } };
  const r = { dialog: { open: true }, source, presentation: {}, sourceBody: surface, callbacks: { foldMessage: s => calls.push(s) } };
  assert.equal(typeof Reader.prototype.bindSwipe, 'function', 'item 648: the Reader binds native swipe events');
  if (feedFeedback) {
    doc.createElement = () => ({ setAttribute() {} });
    doc.body = { append() {} };
    const feed = new StackFeed({ list: surface, doc });
    feed.starredDragAt = () => feedFeedback;
    feed.swipeAct = (target, folds) => calls.push({ target, folds });
    t.after(() => feed.deafen());
  } else Reader.prototype.bindSwipe.call(r);
  let stamp = 0;
  const fire = (name, data = {}, onSurface = true) => {
    stamp += 20;
    const { timeStamp = stamp, ...input } = data;
    const event = Object.assign(new Event(name, { cancelable: true }), input);
    Object.defineProperties(event, {
      timeStamp: { value: timeStamp },
      target: { value: onSurface ? target : doc },
    });
    doc.dispatchEvent(event);
    if (onSurface) events.get(name)?.(event);
    return event.defaultPrevented;
  };
  const wheel = (deltaX, deltaY = 0, data = {}) => fire('wheel', { deltaX, deltaY, deltaMode: 0, ...data });
  const railWheel = (deltaX, deltaY, timeStamp) => fire('wheel', { deltaX, deltaY, deltaMode: 0, timeStamp }, false);
  const touch = (dx, dy = 0) => { fire('touchstart', { touches: [{ identifier: 1, clientX: 20, clientY: 50 }] }); fire('touchend', { changedTouches: [{ identifier: 1, clientX: 20 + dx, clientY: 50 + dy }] }); };
  return { r, target, calls, fire, wheel, railWheel, touch, gap: () => { stamp += 400; } };
}

test('item 648: a right finger swipe and a natural trackpad swipe fold once, momentum never unfolds', t => {
  const f = setup(t); f.touch(100); assert.deepEqual(f.calls, [f.r.source]);
  f.gap(); f.calls.length = 0;
  assert.equal(f.wheel(-45), true); assert.equal(f.calls.length, 0);
  f.wheel(-40); f.wheel(-100); f.wheel(200);
  assert.deepEqual(f.calls, [f.r.source]);
  f.gap(); f.wheel(-100); assert.equal(f.calls.length, 2);
});

test('319 drag feedback tracks the threshold and closes once on release, cancellation, or wheel commit', t => {
  const f = setup(t), feedback = [];
  f.r.callbacks.starredFoldDrag = () => ({
    move: (distance, ready) => feedback.push(['move', distance, ready]),
    stopPreview: () => feedback.push(['stop preview']),
    end: accepted => feedback.push(['end', accepted]),
  });
  const touchAt = x => ({ identifier: 1, clientX: x, clientY: 50 });
  const start = () => f.fire('touchstart', { touches: [touchAt(20)] });
  const move = x => f.fire('touchmove', { touches: [touchAt(x)] });
  const release = x => f.fire('touchend', { changedTouches: [touchAt(x)] });

  start(); move(75); release(75);
  assert.deepEqual(feedback.splice(0), [['move', 55, false], ['end', false]]);
  assert.equal(f.calls.length, 0);
  start(); move(100);
  assert.equal(f.calls.length, 0);
  release(100);
  assert.deepEqual(feedback.splice(0), [['move', 80, true], ['end', true]]);
  assert.equal(f.calls.length, 1);

  f.gap(); start(); move(65); f.fire('touchcancel'); release(120);
  assert.deepEqual(feedback.splice(0), [['move', 45, false], ['end', false]]);
  assert.equal(f.calls.length, 1);
  start(); move(65);
  f.fire('touchmove', { touches: [{ ...touchAt(65), clientY: 100 }] });
  assert.deepEqual(feedback, [['move', 45, false], ['stop preview']]);
  move(100); release(100);
  assert.deepEqual(feedback.splice(0), [['move', 45, false], ['stop preview'], ['end', true]]);
  assert.equal(f.calls.length, 2);
  f.gap(); f.wheel(-42); f.wheel(-38); f.wheel(-90); f.gap(); f.wheel(8, 30);
  assert.deepEqual(feedback, [['move', 42, false], ['move', 80, true], ['end', true]]);
  assert.equal(f.calls.length, 3);
});

test('319 feed touch drift stops the preview and still reports the accepted release', t => {
  const seen = [];
  const f = setup(t, { move: (distance, ready) => seen.push(['move', distance, ready]),
    stopPreview: () => seen.push(['stop preview']), end: accepted => seen.push(['end', accepted]) });
  const at = (clientX, clientY) => ({ identifier: 1, clientX, clientY });
  const drift = () => {
    f.fire('touchstart', { touches: [at(20, 50)] });
    f.fire('touchmove', { touches: [at(65, 50)] });
    f.fire('touchmove', { touches: [at(65, 100)] });
    f.fire('touchmove', { touches: [at(100, 50)] });
  };
  drift();
  assert.deepEqual(seen, [['move', 45, false], ['stop preview']]);
  assert.equal(f.fire('touchend', { changedTouches: [at(100, 50)] }), true);
  assert.deepEqual(seen.splice(0), [['move', 45, false], ['stop preview'], ['end', true]]);
  assert.deepEqual(f.calls, [{ target: f.target, folds: true }]);
  f.gap(); drift();
  f.fire('touchcancel');
  assert.equal(f.fire('touchend', { changedTouches: [at(100, 50)] }), false);
  assert.deepEqual(seen, [['move', 45, false], ['stop preview'], ['end', false]]);
  assert.equal(f.calls.length, 1);
});

test('215 a consumed wheel stream crosses the rail and keeps the existing 250 ms boundary', t => {
  // A cancelled pull has no committed act, so its old boundary still applies.
  const f = setup(t);
  const rail = { ownerDocument: f.r.sourceBody.ownerDocument };
  wheelSwipe(rail, { timeStamp: 20, deltaX: -45, deltaY: 0, preventDefault() {} },
    () => () => assert.fail('short pull'), x => x < 0, { release: true });
  assert.equal(finishRailWheel(rail, false), true);
  for (const timeStamp of [80, 140, 200, 260]) assert.equal(f.railWheel(-16, 0, timeStamp), true);
  f.wheel(-90, 0, { timeStamp: 509 });
  assert.deepEqual(f.calls, []);
  f.wheel(-90, 0, { timeStamp: 759 });
  assert.deepEqual(f.calls, [f.r.source]);
});

test('1334 a committed Reader swipe crosses the rail and needs 400 ms of quiet', t => {
  const f = setup(t), first = f.r.source;
  assert.equal(f.wheel(-90, 0, { timeStamp: 20 }), true);
  const next = f.r.source = { source_ref: { kind: 'message', id: 'm2' } };
  for (const timeStamp of [80, 140, 200, 260]) assert.equal(f.railWheel(-16, 0, timeStamp), true);
  assert.equal(f.wheel(-84, 0, { timeStamp: 320 }), true);
  assert.deepEqual(f.calls, [first], 'the feed only missed events while the pointer crossed the rail');
  assert.equal(f.wheel(0, 45, { timeStamp: 340 }), false);
  f.wheel(-85, 0, { timeStamp: 589 });
  assert.deepEqual(f.calls, [first], '249 ms still belongs to the same stream');
  f.wheel(-90, 0, { timeStamp: 839 });
  assert.deepEqual(f.calls, [first], '250 ms no longer splits a committed swipe');
  f.wheel(-90, 0, { timeStamp: 1238 });
  assert.deepEqual(f.calls, [first], '399 ms still belongs to the same stream');
  f.wheel(-90, 0, { timeStamp: 1638 });
  assert.deepEqual(f.calls, [first, next], '400 ms begins a fresh swipe');
});

for (const { signal, accept, releasedAt, distance = 90, delayed, tailDelay = 20 } of [
  { signal: 'late Escape', accept: false, releasedAt: 350 },
  { signal: 'late pointer motion', accept: true, releasedAt: 350 },
  { signal: 'Escape with a delayed wheel event', accept: false, releasedAt: 350, delayed: 40 },
  { signal: 'pointer motion during a short swipe', accept: true, releasedAt: 230, distance: 60, tailDelay: 30 },
]) {
  test(`374 ${signal} suppresses momentum from the signal time`, t => {
    const doc = new EventTarget(), row = { ownerDocument: doc };
    let now = 0;
    doc.defaultView = { performance: { now: () => now } };
    let prepared = 0, acted = 0;
    const prepare = () => { prepared++; return () => acted++; };
    const wheel = (timeStamp, deltaX) => {
      const event = Object.assign(new Event('wheel', { cancelable: true }), { deltaX, deltaY: 0 });
      Object.defineProperty(event, 'timeStamp', { value: timeStamp });
      doc.dispatchEvent(event);
      wheelSwipe(row, event, prepare, x => x < 0, { release: true });
      return event.defaultPrevented;
    };
    t.after(() => finishRailWheel(row, false));

    assert.equal(wheel(0, -distance), true);
    assert.equal(acted, 0);
    const released = Number(accept && distance >= 80);
    now = releasedAt;
    assert.equal(finishRailWheel(row, accept, !accept), true);
    assert.equal(acted, released);
    if (delayed !== undefined) assert.equal(wheel(delayed, -6), true);
    const firstTail = releasedAt + tailDelay;
    for (const [index, delta] of [-45, -30, -10].entries()) assert.equal(wheel(firstTail + index * 20, delta), true);
    assert.equal(prepared, 1, 'the same tail cannot arm another swipe');
    assert.equal(finishRailWheel(row, true, true), false);
    assert.equal(acted, released);
    const boundary = firstTail + 40 + (released ? 400 : 250);
    assert.equal(wheel(boundary, -90), true);
    assert.equal(prepared, 2, 'a new stream at the quiet boundary can arm');
    now = boundary + 20;
    assert.equal(finishRailWheel(row, true, true), true);
    assert.equal(acted, released + 1);
  });
}

test('1263 Command-swipe momentum stays consumed across the rail', () => {
  const doc = new EventTarget();
  const surface = { ownerDocument: doc };
  const options = { release: true, strictVertical: true, allowMeta: true, commitAtThreshold: true };
  let archives = 0;
  const wheel = (timeStamp, deltaX, onSurface = true) => {
    const event = Object.assign(new Event('wheel', { cancelable: true }), {
      deltaX, deltaY: 0, deltaMode: 0, metaKey: true,
    });
    Object.defineProperty(event, 'timeStamp', { value: timeStamp });
    doc.dispatchEvent(event);
    if (onSurface) wheelSwipe(surface, event, () => () => { archives++; }, x => x < 0, options);
    return event.defaultPrevented;
  };

  assert.equal(wheel(20, -90), true);
  for (const stamp of [80, 140, 200, 260]) assert.equal(wheel(stamp, -16, false), true);
  assert.equal(wheel(320, -90), true);
  assert.equal(archives, 1, 'returning to the next dossier during the same gesture does not archive it');
  assert.equal(wheel(720, -90), true);
  assert.equal(archives, 2, 'a fresh gesture at the idle boundary can archive again');
});

test('item 648: short, left, vertical, zoom, control, selection and sideways scrolling fold nothing', t => {
  const f = setup(t);
  f.touch(79); f.touch(-100); f.touch(100, 41);
  f.wheel(100); f.gap(); f.wheel(-79); f.gap();
  f.wheel(-100, 120); f.wheel(-100, 0, { ctrlKey: true }); f.wheel(-100, 0, { metaKey: true });
  f.target.closest = () => ({}); f.touch(100); f.wheel(-100); f.gap(); f.target.closest = () => null;
  f.target.scrollWidth = 200; f.target.overflowX = 'auto'; f.touch(100); f.wheel(-100); f.gap();
  f.target.scrollWidth = 100; window.getSelection = () => ({ isCollapsed: false }); f.touch(100); f.wheel(-100);
  assert.deepEqual(f.calls, []);
});

test('item 648: unavailable, unconfirmed and closed sources admit no fold', t => {
  const f = setup(t);
  for (const state of ['sourceUnavailable', 'availabilityUnconfirmed']) {
    f.r.presentation[state] = true; f.touch(100); f.wheel(-100); f.gap(); delete f.r.presentation[state];
  }
  f.r.dialog.open = false; f.touch(100); f.wheel(-100); f.gap(); f.r.dialog.open = true;
  assert.deepEqual(f.calls, []);
});

test('917 empty and Notebook Reader swipes reach the shared no-message refusal and are consumed', t => {
  const f = setup(t);
  f.r.source = null; f.touch(100); f.gap(); f.wheel(-100); f.gap();
  f.r.source = { source_ref: { kind: 'memory', id: 'page' } }; f.touch(100); f.gap(); f.wheel(-100);
  assert.deepEqual(f.calls, [null, null, f.r.source, f.r.source]);
});

test('item 648: cancellation, multi-touch and changing source mid-gesture fold neither source', t => {
  const f = setup(t), start = () => f.fire('touchstart', { touches: [{ identifier: 1, clientX: 20, clientY: 50 }] });
  start(); f.fire('touchcancel'); f.fire('touchend', { changedTouches: [{ identifier: 1, clientX: 120, clientY: 50 }] });
  f.fire('touchstart', { touches: [{}, {}] }); f.fire('touchend', { changedTouches: [{ identifier: 1, clientX: 120, clientY: 50 }] });
  start(); f.r.source = { source_ref: { kind: 'message', id: 'm2' } }; f.fire('touchend', { changedTouches: [{ identifier: 1, clientX: 120, clientY: 50 }] });
  f.wheel(-40); f.r.source = { source_ref: { kind: 'message', id: 'm3' } }; f.wheel(-50);
  assert.deepEqual(f.calls, []);
});
