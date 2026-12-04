import test from 'node:test';
import assert from 'node:assert/strict';
import { Reader } from '../web/reader.mjs';

function setup(t) {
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
  Reader.prototype.bindSwipe.call(r);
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
  return { r, target, calls, fire, wheel, railWheel, touch, gap: () => { stamp += 300; } };
}

test('item 648: a right finger swipe and a natural trackpad swipe fold once, momentum never unfolds', t => {
  const f = setup(t); f.touch(100); assert.deepEqual(f.calls, [f.r.source]);
  f.calls.length = 0;
  assert.equal(f.wheel(-45), true); assert.equal(f.calls.length, 0);
  f.wheel(-40); f.wheel(-100); f.wheel(200);
  assert.deepEqual(f.calls, [f.r.source]);
  f.gap(); f.wheel(-100); assert.equal(f.calls.length, 2);
});

test('319 drag feedback tracks the threshold and closes once on release, cancellation, or wheel commit', t => {
  const f = setup(t), feedback = [];
  f.r.callbacks.starredFoldDrag = () => ({
    move: (distance, ready) => feedback.push(['move', distance, ready]),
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

  start(); move(65); f.fire('touchcancel'); release(120);
  assert.deepEqual(feedback.splice(0), [['move', 45, false], ['end', false]]);
  start(); move(65);
  f.fire('touchmove', { touches: [{ ...touchAt(65), clientY: 100 }] });
  move(100); release(100);
  assert.deepEqual(feedback.splice(0), [['move', 45, false], ['end', false]], 'vertical motion ends the existing resistance');
  f.wheel(-42); f.wheel(-38); f.wheel(-90); f.gap(); f.wheel(8, 30);
  assert.deepEqual(feedback, [['move', 42, false], ['move', 80, true], ['end', true]]);
  assert.equal(f.calls.length, 3);
});

test('215 a consumed wheel stream crosses the rail and keeps the existing 250 ms boundary', t => {
  const f = setup(t), first = f.r.source;
  assert.equal(f.wheel(-90, 0, { timeStamp: 20 }), true);
  const next = f.r.source = { source_ref: { kind: 'message', id: 'm2' } };
  for (const timeStamp of [80, 140, 200, 260]) assert.equal(f.railWheel(-16, 0, timeStamp), false);
  assert.equal(f.wheel(-84, 0, { timeStamp: 320 }), true);
  assert.deepEqual(f.calls, [first], 'the feed only missed events while the pointer crossed the rail');
  assert.equal(f.wheel(0, 45, { timeStamp: 340 }), false);
  f.wheel(-85, 0, { timeStamp: 589 });
  assert.deepEqual(f.calls, [first], '249 ms still belongs to the same stream');
  f.wheel(-90, 0, { timeStamp: 839 });
  assert.deepEqual(f.calls, [first, next], '250 ms begins a fresh swipe');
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
  f.r.source = null; f.touch(100); f.wheel(-100); f.gap();
  f.r.source = { source_ref: { kind: 'memory', id: 'page' } }; f.touch(100); f.wheel(-100);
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
