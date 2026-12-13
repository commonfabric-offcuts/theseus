import assert from 'node:assert/strict';
import test from 'node:test';
import { ForYouArrivals } from '../web/for-you-arrivals.mjs';

const wait = (root, at, author = 'agent') => ({
  root_id: root, topic_id: 'topic', wait: { author_id: author, sent_ms: at },
});

test('955 a scheduled arrival follows the title when the folded badge goes away', () => {
  let nextTimer = 0;
  const timers = new Map();
  const doc = {
    visibilityState: 'visible',
    defaultView: {
      setTimeout: fn => { timers.set(++nextTimer, fn); return nextTimer; },
      clearTimeout: id => timers.delete(id),
      cancelAnimationFrame() {},
    },
  };
  const arrivals = new ForYouArrivals(doc, { matches: false }, 'reader');
  const folded = { dataset: {}, isConnected: true };
  const title = { dataset: {}, isConnected: true };
  arrivals.observe([wait('next', 5)], new Map(), { complete: true });
  arrivals.paint(folded, 1, { folded: true });
  arrivals.paint(title, 2);
  assert.equal(folded.dataset.arrivalCount, undefined);
  assert.equal(title.dataset.arrivalCount, '1');
  assert.equal(arrivals.activity.target, title);
  assert.equal(timers.size, 1);
});

test('955 a second arrival during a fall waits for the next launch', () => {
  let nextTimer = 0;
  const doc = { visibilityState: 'visible', defaultView: {
    setTimeout: () => ++nextTimer, clearTimeout() {}, cancelAnimationFrame() {},
  } };
  const arrivals = new ForYouArrivals(doc, { matches: false }, 'reader');
  const title = { dataset: {}, isConnected: true };
  const first = wait('first', 5);
  arrivals.observe([first], new Map(), {});
  arrivals.paint(title, 2);
  const flight = arrivals.activity;
  flight.launched = true;

  arrivals.observe([first, wait('second', 6)], new Map([['first', 'topic']]), {});
  arrivals.paint(title, 3);
  assert.equal(arrivals.activity, flight);
  assert.equal(flight.count, 2);
  assert.deepEqual(arrivals.rootsFor('topic'), ['second']);
});

test('955 matching timestamp arrivals are distinct, while old waits and the reader’s acts stay quiet', () => {
  const arrivals = new ForYouArrivals({ defaultView: {} }, { matches: false }, 'reader');
  const first = wait('first', 20);
  const second = wait('second', 20);
  arrivals.observe([first], new Map(), { baseline: true });
  const items = [first, second, wait('own', 20, 'reader'), wait('historical', 19)];
  arrivals.observe(items, new Map(), {});
  arrivals.observe(items, new Map(), {});
  assert.deepEqual(arrivals.rootsFor('topic'), ['second']);
  arrivals.observe([first], new Map(), { complete: true });
  assert.deepEqual(arrivals.rootsFor('topic'), []);
});
