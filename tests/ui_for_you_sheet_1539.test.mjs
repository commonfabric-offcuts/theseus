import test from 'node:test';
import assert from 'node:assert/strict';
import { resizeForYouSheet } from '../web/for-you-sheet.mjs';

// Drive the timing and cancellation boundaries deterministically. The native
// companion covers real capture, layout, keyboard, scrolling and draft storage.
function setup(opening = 480) {
  const win = new EventTarget(), header = new EventTarget(), handle = new EventTarget();
  const signal = new AbortController().signal;
  let captured = null, px, closes = 0;
  const attrs = new Map();
  const sheet = {
    open: true, ownerDocument: { defaultView: win },
    getBoundingClientRect: () => ({ height: Math.min(px ?? opening, 659) }),
    style: {
      setProperty: (_, value) => { px = parseFloat(value); },
      removeProperty: () => { px = undefined; },
    },
  };
  Object.assign(win, { innerHeight: 667, getComputedStyle: () => ({ maxBlockSize: '659px' }) });
  Object.assign(handle, { setAttribute: (key, value) => attrs.set(key, value) });
  Object.assign(header, {
    closest: () => null,
    setPointerCapture: id => { captured = id; },
    hasPointerCapture: id => id === captured,
    releasePointerCapture: () => { captured = null; },
  });
  const { reset, setEmpty } = resizeForYouSheet(sheet, header, handle, () => ++closes, { matches: true }, signal);
  function send(target, type, y, time, detail) {
    const event = Object.assign(new Event(type, { cancelable: true }),
      { isPrimary: true, pointerId: 1, button: 0, clientY: y, detail });
    Object.defineProperty(event, 'timeStamp', { value: time });
    return target.dispatchEvent(event);
  }
  return {
    down: () => send(header, 'pointerdown', 0, 0),
    move: (y, time = 40) => send(win, 'pointermove', y, time),
    up: (y, time = 200) => send(win, 'pointerup', y, time),
    cancel: type => send(type === 'lostpointercapture' ? header : win, type),
    click: detail => send(handle, 'click', 0, 0, detail),
    reset, setEmpty, closes: () => closes, captured: () => captured,
    height: () => sheet.getBoundingClientRect().height,
    expanded: () => attrs.get('aria-expanded'),
  };
}

test('a held pull closes only beyond one quarter of the actual opening height', () => {
  const s = setup(160);
  s.down(); s.move(40); s.up(40);
  assert.equal(s.closes(), 0);
  assert.equal(s.height(), 160);
  s.down(); s.move(41); s.up(41);
  assert.equal(s.closes(), 1);
  assert.equal(s.height(), 160, 'a refused close has the natural height');
  assert.equal(s.click(1), false, 'no compatibility click after release');
  assert.equal(s.expanded(), 'false');
});

test('a flick uses the last 100 ms at release even when the initial press just expired', () => {
  for (const [time, closes] of [[100, 1], [105, 1], [116, 1], [160, 0], [197, 0]]) {
    const s = setup();
    s.down();
    for (let t = 16; t <= 96; t += 16) s.move(t, t);
    s.up(96, time);
    assert.equal(s.closes(), closes, `release at ${time} ms`);
    assert.equal(s.height(), 480);
  }
});

test('a downward flick dismisses from the lower stop, a drag from tall returns to it', () => {
  const s = setup();
  s.click(0);
  s.down(); s.move(170); s.up(170, 50);
  assert.equal(s.closes(), 0);
  assert.equal(s.height(), 480);
  s.down(); s.move(50); s.up(50, 60);
  assert.equal(s.closes(), 1);
});

test('capture starts at six pixels and cancellations never consume the next keyboard action', () => {
  for (const type of ['blur', 'pointercancel', 'lostpointercapture']) {
    const s = setup();
    s.down(); s.move(5);
    assert.equal(s.captured(), null);
    s.move(6);
    assert.equal(s.captured(), 1);
    s.move(150); s.cancel(type); s.up(150);
    assert.equal(s.captured(), null);
    assert.equal(s.height(), 480);
    assert.equal(s.closes(), 0);
    s.click(0);
    assert.equal(s.expanded(), 'true');
    s.reset();
    assert.equal(s.expanded(), 'false');
    assert.equal(s.height(), 480);
  }
});

test('emptying while tall restores compact height and keeps only pull-down until content returns', () => {
  const s = setup(160);
  s.click(0);
  assert.equal(s.height(), 659);
  s.setEmpty(true);
  assert.equal(s.height(), 160);
  assert.equal(s.expanded(), 'false');
  s.click(0);
  s.down(); s.move(-310);
  assert.equal(s.height(), 160);
  s.up(-310);
  assert.equal(s.height(), 160);
  s.down(); s.move(50); s.up(50);
  assert.equal(s.closes(), 1);
  s.setEmpty(false);
  s.click(0);
  assert.equal(s.height(), 659);
});
