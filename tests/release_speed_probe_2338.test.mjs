import assert from 'node:assert/strict';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { instrument } from '../tools/release_speed_probe.mjs';

// Playwright installs the stringified function in each new document.
function documentProbe(pathname = '/clew/') {
  function element() {
    return {
      getBoundingClientRect() { return { width: 90, height: 20, left: 5, right: 95, top: 10, bottom: 30 }; },
      checkVisibility() { return true; },
      closest(selector) { return selector === '[inert]' && this.inert; },
      matches(selector) { return selector === ':disabled' && this.disabled; },
    };
  }
  const card = element(), reply = element();
  const host = {
    dataset: { topic: 'large' },
    querySelectorAll(selector) { return selector === '#messages .message-card[data-id]' ? [card] : []; },
    querySelector(selector) { return selector === '#reply[data-journal=ready] textarea' ? reply : null; },
  };
  const document = {
    visibilityState: 'visible', addEventListener() {},
    querySelector(selector) { return selector === '#clew' ? host : null; },
  };
  const window = { location: { pathname } };
  runInNewContext(`(${instrument})({ instance: 'probe', actor: 'reader', delayed: false })`, {
    document, window, localStorage: { setItem() {} }, innerHeight: 960, innerWidth: 1280,
    getComputedStyle: () => ({ visibility: 'visible' }),
  });
  return { card, reply, document, mark: window[Symbol.for('theseus.dossierMilestone')], trace: window.speedTrace };
}

test('Clew records the visible opening and writable reply at their original marks only', () => {
  const { card, reply, document, mark, trace } = documentProbe();
  mark('other', 'first_card', 50, 51);
  document.visibilityState = 'hidden';
  mark('large', 'first_card', 50, 52);
  document.visibilityState = 'visible';
  card.inert = true;
  mark('large', 'first_card', 50, 53);
  card.inert = false;
  for (const state of ['inert', 'disabled', 'readOnly']) {
    reply[state] = true;
    mark('large', 'ready', 50, 54);
    reply[state] = false;
  }
  assert.equal(trace.marks.length, 0);
  mark('large', 'ready', 50, 70);
  mark('large', 'first_card', 50, 80);
  assert.deepEqual(Array.from(trace.marks, row => [row.topic, row.name, row.ms]),
    [['large', 'ready', 20], ['large', 'first_card', 30]]);
  assert.equal(documentProbe('/').mark, undefined);
});
