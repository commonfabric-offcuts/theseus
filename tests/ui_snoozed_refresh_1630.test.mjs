import assert from 'node:assert/strict';
import test from 'node:test';
import { configureAskChoices } from '../web/ask-choice-controls.mjs';
import { snoozeTime } from '../web/ask-snooze.mjs';
import { paintSnoozed } from '../web/for-you-snoozed.mjs';
import { dispatch, escapeDocument } from './fixtures/escape_keeps_1172_dom.mjs';

const timer = (id, hour = 9) => ({ message_id: id, asked_by: 'Mia', line: '**When?**',
  topic_title: 'Travel', until_ms: new Date(2026, 11, 23, hour).getTime() });

function setup(t) {
  const doc = escapeDocument(), host = doc.createElement('section');
  doc.body.append(host);
  const storage = new Map();
  doc.defaultView.localStorage = { getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value) };
  const sends = [];
  configureAskChoices(() => ({
    review: (_key, kind, target, args) => new Promise(resolve => sends.push({ kind, target, args, resolve })),
  }));
  t.after(() => configureAskChoices(null));
  const paint = (...items) => paintSnoozed(host, { count: items.length, items }, id => id, 'travel', () => true);
  const button = id => host.querySelector('button[data-wake="' + id + '"]');
  const order = () => host.querySelectorAll('button[data-wake]').map(node => node.dataset.wake);
  return { doc, host, paint, button, order, sends };
}

test('1630 patches the same fold, row, focus and Wake deadline across additions, edits and moves', async t => {
  const { doc, host, paint, button, order, sends } = setup(t);
  paint(timer('a'), timer('b'));
  const toggle = host.querySelector('.for-you-group button'), wake = button('a'), row = wake.parentNode, list = row.parentNode;
  wake.focus();
  const updated = { ...timer('a', 12), line: 'Where?', topic_title: 'Itinerary', asked_by: 'Sam' };
  paint(timer('b'), timer('c'), updated);
  assert.ok(button('a') === wake && wake.parentNode === row && row.parentNode === list);
  assert.ok(host.querySelector('.for-you-group button') === toggle && doc.activeElement === wake);
  assert.equal(toggle.textContent, 'Snoozed · 3');
  assert.equal(row.querySelector('strong').textContent, 'Sam: Where?');
  assert.equal(row.querySelector('span').textContent, 'Itinerary · until ' + snoozeTime(updated.until_ms));
  assert.deepEqual(order(), ['b', 'c', 'a']);
  const done = wake.onclick();
  assert.equal(sends[0].args.if_until_ms, updated.until_ms);
  sends[0].resolve(true);
  await done;
  paint(timer('c'));
  assert.ok(doc.activeElement === toggle);
  toggle.onclick();
  paint();
  assert.equal(host.hidden, true);
  assert.equal(host.firstChild, null);
  paint(timer('a'));
  assert.equal(host.querySelector('.for-you-group button').getAttribute('aria-expanded'), 'false');
});

test('1630 a press and another pending Wake survive refresh until each settles, then use the newest order', async t => {
  const { host, paint, button, order, sends } = setup(t);
  const a = timer('a'), b = timer('b', 10), c = timer('c', 8), d = timer('d', 7);
  paint(a, b);
  const first = button('a'), other = button('b');
  const pending = other.onclick();
  dispatch(first, 'pointerdown', { button: 0, pointerId: 1 });
  paint(c, a, b);
  assert.ok(button('a') === first && button('b') === other && other.disabled);
  assert.equal(order()[0], 'a');
  await other.onclick();
  assert.equal(sends.length, 1);
  dispatch(first, 'pointerup', { pointerId: 1 });
  const clicked = first.onclick();
  paint(d, c);
  assert.ok(host.contains(first) && host.contains(other) && first.disabled && other.disabled);
  assert.deepEqual(sends.map(s => [s.kind, s.target.message_id, s.args]), [
    ['ask.unsnooze', 'b', { if_until_ms: b.until_ms }], ['ask.unsnooze', 'a', { if_until_ms: a.until_ms }]]);
  sends[1].resolve(true);
  await clicked;
  assert.equal(button('a'), null);
  assert.ok(button('b') === other && other.disabled);
  sends[0].resolve(true);
  await pending;
  assert.deepEqual(order(), ['d', 'c']);
});

test('1630 cancelling a press applies the latest order without waking and teardown cannot resurrect a row', async t => {
  const { host, paint, button, order, sends } = setup(t);
  paint(timer('a'));
  const old = button('a');
  dispatch(old, 'pointerdown', { button: 0, pointerId: 1 });
  paint(timer('b', 8), timer('a'));
  assert.equal(order()[0], 'a');
  dispatch(old, 'pointercancel', { pointerId: 1 });
  assert.deepEqual(order(), ['b', 'a']);
  assert.equal(sends.length, 0);
  const done = old.onclick();
  paintSnoozed(host, null);
  paint(timer('x'));
  sends[0].resolve(true);
  await done;
  assert.deepEqual(order(), ['x']);
});

test('1630 releasing outside the button clears the hold and a stale button cannot wake a later timer', async t => {
  const { doc, paint, button, order, sends } = setup(t);
  paint(timer('a'), timer('b'));
  const old = button('a'), target = button('b');
  dispatch(target, 'pointerdown', { button: 0, pointerId: 1 });
  paint(timer('c', 8), timer('b'));
  assert.deepEqual(order(), ['a', 'b', 'c']);
  dispatch(doc.body, 'pointerup', { pointerId: 1 });
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.deepEqual(order(), ['c', 'b']);
  paint(timer('a', 12), timer('b'));
  assert.ok(button('a') !== old);
  await old.onclick();
  assert.equal(sends.length, 0);
});
