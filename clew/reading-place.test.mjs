import test from 'node:test';
import assert from 'node:assert/strict';
import { readingPlace } from './src/reading-place.mjs';

test('scrolling from a draft to the cover keeps the first line still through live replies', () => {
  const win = {
    innerHeight: 880, scrollY: 1000, location: { href: '/clew/' }, history: {}, CSS: { escape: String },
    scrollTo({ top }) { this.scrollY = top; },
    ResizeObserver: class { observe() {} disconnect() {} },
    addEventListener() {}, cancelAnimationFrame() {}, clearTimeout() {},
  };
  const adjust = { style: {} };
  const offset = () => parseFloat(adjust.style.height) || 0;
  function box(y, height) {
    const top = y - win.scrollY;
    return { top, height, bottom: top + height };
  }
  let end = 1700;
  const words = { getClientRects: () => [1], getBoundingClientRect: () => box(494 + offset(), 60) };
  const field = { getClientRects: () => [1], getBoundingClientRect: () => box(end + offset(), 120) };
  const bottom = { style: {}, getBoundingClientRect: () => box(end + offset() + 140, 0) };
  const elements = {
    'reading-adjust': adjust, 'reading-space': bottom,
    'thread-cover': { hidden: false, getBoundingClientRect: () => box(100, 254) },
    'cover-home': { contains: () => true }, 'thread-asks': { childElementCount: 0 },
    held: { hidden: true },
    reply: { closest: () => null, contains: el => el === field, querySelector: () => field },
  };
  const doc = { defaultView: win, activeElement: field, getElementById: id => elements[id],
    querySelector() {}, addEventListener() {} };
  bottom.ownerDocument = doc;
  const first = { dataset: { id: 'first' }, querySelector: () => words };
  const visit = new AbortController();
  const place = readingPlace({ ownerDocument: doc, children: [first], querySelector: () => words },
    { instance_id: 'test', actor: 'writer' }, 'trail', visit.signal);

  // An arrival above the focused draft requires a fractional adjustment.
  place.paint(() => { end += 50.1875; });
  assert.equal(field.getBoundingClientRect().top, 700);
  assert.equal(offset(), .8125);
  assert(parseFloat(bottom.style.height) > 0);

  // As in a wheel scroll, the field keeps focus but leaves the viewport.
  win.scrollTo({ top: 43 });
  const initial = place.visible();
  assert.equal(initial.coverY, 43);
  for (let n = 0; n < 10; n++) {
    place.paint(() => { end += 50.1875; });
    assert.deepEqual(place.visible(), initial);
    assert.equal(bottom.style.height, '');
  }
  // A shortened header can leave extra space above the reader. A
  // repaint while scrolled to Retry must not consume it on the way back.
  adjust.style.height = '44.8125px';
  win.scrollTo({ top: 450 });
  const below = place.visible();
  assert.equal(below.coverY, undefined);
  place.paint(() => { end += 60; });
  assert.deepEqual(place.visible(), below);
  assert.equal(offset(), 44.8125);
  win.scrollTo({ top: 43 });
  assert.equal(place.visible().top, initial.top + 44);
  visit.abort();
  assert.equal(offset(), 0);
});
