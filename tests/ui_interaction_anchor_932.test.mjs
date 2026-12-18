import assert from 'node:assert/strict';
import test from 'node:test';
import { holdAfterPaint } from '../web/after-paint.mjs';
import { captureInteraction, holdInteraction, trackInteractionLayout } from '../web/interaction-anchor.mjs';

function scrollPort({ contentHeight, top, offset }) {
  const padding = new Map();
  const style = {
    getPropertyValue: key => padding.get(key) ?? '',
    getPropertyPriority: () => '',
    setProperty: (key, value) => padding.set(key, value),
    removeProperty: key => padding.delete(key),
  };
  const doc = { defaultView: { getComputedStyle: () => style } };
  const pixels = key => parseFloat(style.getPropertyValue(key)) || 0;
  const port = Object.assign(new EventTarget(), {
    clientHeight: 200, contentHeight, ownerDocument: doc, style,
    contains: node => node === card,
  });
  Object.defineProperties(port, {
    scrollHeight: { get: () => Math.max(port.clientHeight, port.contentHeight + pixels('padding-top') + pixels('padding-bottom')) },
    scrollTop: {
      get: () => Math.min(top, port.scrollHeight - port.clientHeight),
      set: value => { top = Math.max(0, Math.min(value, port.scrollHeight - port.clientHeight)); },
    },
  });
  const card = { ownerDocument: doc, offset, getClientRects: () => [{}],
    getBoundingClientRect: () => ({ top: card.offset + pixels('padding-top') - port.scrollTop }) };
  return { port, card, y: () => card.getBoundingClientRect().top, hold: () => holdInteraction(port, { node: card }) };
}

test('a window at its scroll end can absorb growth above and contraction below the held card', () => {
  const { port, card, y, hold } = scrollPort({ contentHeight: 800, top: 600, offset: 700 });
  const restore = hold();
  card.offset += 160;
  port.contentHeight += 110;
  assert.equal(restore(), true);
  assert.equal(y(), 100);
  assert.equal(port.style.getPropertyValue('padding-bottom'), '50px');

  const restoreAgain = hold();
  port.contentHeight += 50;
  assert.equal(restoreAgain(), true);
  assert.equal(y(), 100);
  assert.equal(port.style.getPropertyValue('padding-bottom'), '');
});

test('a window can keep the held card below the top after earlier rows go away', () => {
  const { port, card, y, hold } = scrollPort({ contentHeight: 600, top: 35, offset: 135 });
  const restore = hold();
  card.offset -= 70;
  port.contentHeight -= 70;
  assert.equal(restore(), true);
  assert.equal(y(), 100);
  assert.equal(port.style.getPropertyValue('padding-top'), '35px');
  port.dispatchEvent(new Event('wheel'));
  assert.equal(port.style.getPropertyValue('padding-top'), '');
});

test('a short list can keep its held card when an arrival leaves it shorter than the viewport', () => {
  const { port, card, y, hold } = scrollPort({ contentHeight: 140, top: 0, offset: 70 });
  const restore = hold();
  card.offset += 30;
  port.contentHeight += 20;
  assert.equal(restore(), true);
  assert.equal(y(), 70);
  assert.equal(port.style.getPropertyValue('padding-bottom'), '70px');
});

test('a later scroll releases reserved space while the compensating scroll keeps it', () => {
  const { port, card, hold } = scrollPort({ contentHeight: 800, top: 600, offset: 700 });
  const restore = hold();
  card.offset += 80;
  restore();
  port.dispatchEvent(new Event('scroll'));
  assert.equal(port.style.getPropertyValue('padding-bottom'), '80px');
  port.scrollTop -= 1;
  port.dispatchEvent(new Event('scroll'));
  assert.equal(port.style.getPropertyValue('padding-bottom'), '');
});

test('falling back to normal reading releases reserved space', () => {
  const { port, card, hold } = scrollPort({ contentHeight: 800, top: 600, offset: 700 });
  const restore = hold();
  card.offset += 80;
  restore();
  assert.equal(port.style.getPropertyValue('padding-bottom'), '80px');
  assert.equal(holdInteraction(port, null), null);
  assert.equal(port.style.getPropertyValue('padding-bottom'), '');
});

function resizePort() {
  const { port, card, y } = scrollPort({ contentHeight: 800, top: 600, offset: 700 });
  const win = Object.assign(new EventTarget(), port.ownerDocument.defaultView, {
    cancelAnimationFrame() {}, clearTimeout() {},
  });
  Object.assign(port, { getBoundingClientRect: () => ({ top: 0 }) });
  port.ownerDocument = Object.assign(new EventTarget(), { defaultView: win });
  card.ownerDocument = port.ownerDocument;
  card.isConnected = true;
  return { port, card, y };
}

test('late layout keeps the place when a temporary shrink clamped the scroll end', () => {
  const { port, card, y } = resizePort();
  const layout = trackInteractionLayout(port, { target: () => ({ node: card }) });
  layout.rebase();
  // Neither intermediate size has been observed yet.
  port.contentHeight -= 6;
  port.scrollTop = port.scrollTop;
  port.contentHeight += 17;
  card.offset += 11;
  assert.equal(y(), 117);
  layout.settle();
  assert.equal(y(), 100);
  port.scrollTop -= 40;
  port.dispatchEvent(new Event('scroll'));
  assert.equal(y(), 140);
  layout.stop();
});

test('an edit and height change in the same layout still keep the focused field', () => {
  const { port, card, y } = resizePort();
  const cardRect = card.getBoundingClientRect;
  card.getBoundingClientRect = () => ({ top: cardRect().top + port.getBoundingClientRect().top });
  Object.assign(card, { tagName: 'INPUT', value: 'Draft', selectionStart: 5, selectionEnd: 5, scrollTop: 0 });
  port.ownerDocument.activeElement = card;
  const layout = trackInteractionLayout(port, { target: () => ({ node: card, writing: true }) });
  layout.rebase();
  card.value += 's';
  card.selectionStart = card.selectionEnd = 6;
  port.contentHeight -= 6;
  port.scrollTop = port.scrollTop;
  port.contentHeight += 17;
  card.offset += 11;
  port.getBoundingClientRect = () => ({ top: 20 });
  layout.settle();
  assert.equal(y(), 120);
  assert.equal(card.value, 'Drafts');
  assert.equal(card.selectionEnd, 6);
  layout.stop();
});

test('a selection ending between elements holds its last visible fragment', () => {
  const { port, card } = resizePort();
  const words = {};
  const selection = { anchorNode: words, anchorOffset: 0, focusNode: words, focusOffset: 2, rangeCount: 1,
    getRangeAt: () => ({
      startContainer: words, startOffset: 0, getClientRects: () => [{ top: 115 }, { top: 140 }],
    }) };
  port.ownerDocument.createRange = () => ({ setStart() {}, collapse() {}, getClientRects: () => [] });
  card.contains = node => node === words;
  assert.equal(captureInteraction({ node: card, selection }).top, 140);
  [selection.anchorOffset, selection.focusOffset] = [2, 0];
  assert.equal(captureInteraction({ node: card, selection }).top, 115);
});

test('scroll and the resting pointer timer measure the next dossier only after its swipe lands', async () => {
  const { port, card } = resizePort();
  const win = port.ownerDocument.defaultView, frames = [], tasks = [];
  let reads = 0, scrollReads = 0;
  // The fake port clamps scrollTop against its client height.
  Object.defineProperty(port, 'clientHeight', { get() { ++scrollReads; return 200; } });
  win.requestAnimationFrame = fn => frames.push(fn);
  win.setTimeout = (fn, ms) => tasks.push({ fn, ms });
  const layout = trackInteractionLayout(port, { target: () => { ++reads; return { node: card }; } });
  const landing = Promise.withResolvers();
  port.ownerDocument.dispatchEvent(new Event('wheel'));
  holdAfterPaint(win, landing.promise);
  port.dispatchEvent(new Event('scroll'));
  const timer = tasks.shift();
  assert.equal(timer.ms, 500);
  timer.fn();
  while (frames.length) frames.shift()();
  while (tasks.length) tasks.shift().fn();
  assert.equal(reads, 0);
  assert.equal(scrollReads, 0);
  landing.resolve();
  await landing.promise;
  assert.equal(reads, 1);
  layout.stop();
});
