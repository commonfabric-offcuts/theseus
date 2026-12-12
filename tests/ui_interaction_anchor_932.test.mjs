import assert from 'node:assert/strict';
import test from 'node:test';
import { holdInteraction } from '../web/interaction-anchor.mjs';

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
