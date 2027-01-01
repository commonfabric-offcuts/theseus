import assert from 'node:assert/strict';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { instrument, samplePage } from '../tools/release_speed_probe.mjs';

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
  card.id = 'link';
  const host = {
    dataset: { topic: 'large' },
    querySelector(selector) {
      if (selector === `#messages .message-card[data-id="${card.id}"]`) return card;
      return selector === '#reply[data-journal=ready] textarea' ? reply : null;
    },
  };
  const document = {
    visibilityState: 'visible', addEventListener() {},
    querySelector(selector) { return selector === '#clew' ? host : null; },
  };
  const window = { location: { pathname } };
  runInNewContext(`(${instrument})({ instance: 'probe', actor: 'reader', delayed: false, cards: { large: 'link', medium: 'destination' } })`, {
    document, window, localStorage: { setItem() {} }, innerHeight: 960, innerWidth: 1280,
    getComputedStyle: () => ({ visibility: 'visible' }),
  });
  return { card, reply, document, host, mark: window[Symbol.for('theseus.dossierMilestone')], trace: window.speedTrace };
}

test('switching the topic label while the previous card remains does not count as first paint', () => {
  const { host, card, mark, trace } = documentProbe();
  host.dataset.topic = 'medium';
  mark('medium', 'first_card', 10, 15);
  assert.equal(trace.marks.length, 0);
  card.id = 'destination';
  mark('medium', 'first_card', 10, 25);
  assert.equal(trace.marks[0].ms, 15);
});

test('Clew uses a separate journal and closes it even on an opening failure', async () => {
  const calls = [];
  const server = { origin: 'https://fixture.invalid', target_topic: 'large', medium_topic: 'small',
    link: 'resident-link', medium: 'destination' };
  const browser = {
    async newContext() {
      return {
        async addInitScript(fn, options) {
          assert.equal(fn, instrument);
          assert.deepEqual(options.cards, { large: 'resident-link', small: 'destination' });
        },
        async newPage() {
          return { setDefaultTimeout() {}, async goto(url) { calls.push(url); throw Error('fixture stopped'); } };
        },
        async close() { calls.push('closed'); },
      };
    },
  };
  const reader = { context: () => ({ browser: () => browser }), async goto() { calls.push('reader'); throw Error('reader stopped'); } };
  await assert.rejects(samplePage(reader, server, false), /fixture stopped/);
  await assert.rejects(samplePage(reader, server, true), /reader stopped/);
  assert.deepEqual(calls, [server.origin + '/clew/?topic=large', 'closed', 'reader']);
});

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
