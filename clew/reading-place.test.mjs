import test from 'node:test';
import assert from 'node:assert/strict';
import { readingPlace } from './src/reading-place.mjs';
import { showPicture } from './src/picture.mjs';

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

function sparseVisit(top = 220) {
  let resize, scroll, extra = 0;
  const win = {
    innerHeight: 800, scrollY: 0, location: { href: '/clew/' }, CSS: { escape: String },
    history: { replaceState(next) { this.state = next; } },
    scrollTo({ top }) { this.scrollY = top; },
    scrollBy({ top }) { this.scrollY += top; },
    ResizeObserver: class { constructor(fn) { resize = fn; } observe() {} disconnect() {} },
    addEventListener(name, fn) { if (name === 'scroll') scroll = fn; },
    requestAnimationFrame() { return 1; }, cancelAnimationFrame() {}, clearTimeout() {},
  };
  const words = y => ({
    getClientRects: () => [1],
    getBoundingClientRect() {
      const top = y() - win.scrollY;
      return { top, bottom: top + 120, height: 120 };
    },
  });
  const earlier = words(() => 340), saved = words(() => 500 + extra);
  const card = (id, node) => ({ dataset: { id }, querySelector: () => node });
  const bottom = { style: {}, getBoundingClientRect: () => ({ top: doc.scrollingElement.scrollHeight - win.scrollY, height: 0 }) };
  const elements = {
    'reading-space': bottom, 'reading-adjust': { style: {} }, 'cover-home': { contains: () => false },
    reply: { closest: () => null, contains: () => false },
  };
  const doc = { defaultView: win, getElementById: id => elements[id], querySelector() {}, addEventListener() {},
    scrollingElement: { clientHeight: win.innerHeight, scrollHeight: 2000 },
    createElement: () => ({ style: {} }), getSelection() {} };
  bottom.ownerDocument = doc;
  const visit = new AbortController();
  const place = readingPlace({ ownerDocument: doc, isConnected: true, childElementCount: 2,
    children: [card('earlier', earlier), card('saved', saved)],
    querySelector: selector => selector.includes('"saved"') ? saved : earlier },
  { instance_id: 'test', actor: 'reader' }, 'harbor', visit.signal, { id: 'saved', top });
  const y = () => saved.getBoundingClientRect().top;
  place.paint(() => {}, true);
  assert.equal(y(), top);
  return { win, doc, place, y, resize, scroll, visit, saved, grow: height => { extra += height; } };
}

test('a sparse refill keeps the saved line until the reader moves, even before the scroll event', () => {
  const { win, place, y, resize, visit, grow } = sparseVisit();
  place.paint(() => grow(222));
  assert.equal(y(), 220);
  grow(157);
  resize();
  assert.equal(y(), 220);
  place.remember();
  assert.equal(win.history.state.clew.id, 'saved');
  win.scrollTo({ top: win.scrollY + 60 });
  resize();
  assert.equal(y(), 160);
  place.paint(() => grow(31));
  assert.equal(y(), 160);
  visit.abort();
});

test('a shorter page can clamp the offset before the resize observer runs', () => {
  const { win, doc, resize, scroll, y, visit } = sparseVisit();
  doc.scrollingElement.scrollHeight = 1020;
  win.scrollY = 220;
  assert.equal(y(), 280);
  scroll();
  resize();
  assert.equal(y(), 220);
  assert.equal(doc.getElementById('reading-space').style.height, '61px');
  visit.abort();
});

test('a one-pixel scroll up from the end releases the saved line', () => {
  const { win, doc, scroll, resize, y, visit } = sparseVisit();
  doc.scrollingElement.scrollHeight = win.innerHeight + win.scrollY;
  win.scrollBy({ top: -1 });
  scroll();
  resize();
  assert.equal(y(), 221);
  visit.abort();
});

test('a picture above the saved line keeps that line through the next refill', () => {
  const { doc, place, y, visit, grow, saved } = sparseVisit();
  saved.contains = () => false;
  let height = 40;
  const frame = {
    ownerDocument: doc, style: {}, closest: () => null,
    getBoundingClientRect: () => ({ top: 60, height, bottom: 60 + height }),
    replaceChildren() { height += 90; grow(90); },
  };
  showPicture(frame, { name: 'Pier' }, { url: 'blob:picture', width: 100, height: 130 }, place);
  assert.equal(y(), 220);
  place.paint(() => grow(222));
  assert.equal(y(), 220);
  visit.abort();
});

test('a picture inside the saved message holds the sentence below it', () => {
  const { doc, place, y, resize, visit, grow, saved } = sparseVisit(-40);
  let height = 40;
  const sentence = () => y() + 112 + height;
  const frame = {
    ownerDocument: doc, style: {}, closest: () => null,
    getBoundingClientRect: () => ({ top: y() + 112, height, bottom: sentence() }),
    replaceChildren() { height += 90; },
  };
  saved.contains = node => node === frame;
  showPicture(frame, { name: 'Pier' }, { url: 'blob:picture', width: 100, height: 130 }, place);
  resize();
  assert.equal(sentence(), 112);
  place.paint(() => grow(222));
  assert.equal(sentence(), 112);
  assert.equal(place.handoff().top, -130);
  visit.abort();
});
