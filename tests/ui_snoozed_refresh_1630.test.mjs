import assert from 'node:assert/strict';
import test from 'node:test';
import { configureAskChoices } from '../web/ask-choice-controls.mjs';
import { upcomingTime } from '../web/coming-up.mjs';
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
  assert.equal(toggle.textContent, 'Coming up · 3');
  assert.equal(row.querySelector('strong').textContent, 'Sam: Where?');
  assert.equal(row.querySelector('time').textContent + row.querySelector('span span').textContent, upcomingTime(updated.until_ms, Date.now()) + ' · Itinerary');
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

test('1630 a held Wake cannot clear a timer replaced directly or across two refreshes', async t => {
  const { paint, button, sends } = setup(t);
  const b = timer('b', 10);
  for (const [removed, delayed] of [[false, false], [true, false], [true, true]]) {
    const original = timer('a'), replacement = timer('a', 12);
    paint(original, b);
    const wake = button('a');
    dispatch(wake, 'pointerdown', { button: 0, pointerId: 4 });
    if (removed) paint(b);
    paint(b, replacement);
    dispatch(wake, 'pointerup', { pointerId: 4 });
    if (delayed) await new Promise(resolve => setTimeout(resolve, 0));
    const stale = wake.onclick({ detail: 1 });
    assert.equal(sends.length, 0);
    await stale;
    assert.ok(button('a') === wake && !wake.disabled);
    const done = wake.onclick();
    assert.equal(sends.length, 1);
    const request = sends.shift();
    assert.deepEqual(request.args, { if_until_ms: replacement.until_ms });
    request.resolve(true);
    await done;
  }
});

test('1630 preview trimming keeps the original guarded Wake but a complete removal cancels it', async t => {
  const { host, paint, button, sends } = setup(t);
  const a = timer('a', 15), b = timer('b');
  for (const size of [0, 1, 50]) for (const delayed of [false, true]) {
    paint(a, b);
    const wake = button('a');
    dispatch(wake, 'pointerdown', { button: 0, pointerId: 2 });
    const items = Array.from({ length: size }, (_, i) => timer('other-' + i));
    paintSnoozed(host, { count: 51, items }, id => id, 'travel', () => true);
    dispatch(wake, 'pointerup', { pointerId: 2 });
    if (delayed) await new Promise(resolve => setTimeout(resolve, 0));
    assert.ok(host.contains(wake));
    const done = wake.onclick({ detail: 1 });
    assert.equal(sends.length, 1);
    const request = sends.shift();
    assert.equal(request.target.message_id, 'a');
    assert.deepEqual(request.args, { if_until_ms: a.until_ms });
    request.resolve(true);
    await done;
    assert.equal(button('a'), null);
  }
  paint(a, b);
  const wake = button('a');
  dispatch(wake, 'pointerdown', { button: 0, pointerId: 2 });
  paint(b);
  dispatch(wake, 'pointerup', { pointerId: 2 });
  const stale = wake.onclick();
  assert.equal(sends.length, 0);
  await stale;
  assert.equal(button('a'), null);
});

test('1630 a touch release keeps a trimmed target briefly and drops it if no click follows', async t => {
  const { host, paint, button, sends } = setup(t);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const a = timer('a'), b = timer('b');
  const trim = () => paintSnoozed(host, { count: 2, items: [b] }, id => id, 'travel', () => true);
  for (const action of ['timeout', 'click', 'remove', 'replace', 'outside', 'cancel']) {
    paint(a, b);
    const wake = button('a');
    dispatch(wake, 'pointerdown', { button: 0, pointerType: 'touch', pointerId: 3 });
    if (action !== 'click') trim();
    // Touch may implicitly capture pointerup even if released outside.
    dispatch(wake, action === 'cancel' ? 'pointercancel' : 'pointerup',
      { pointerId: 3, clientX: action === 'outside' ? 110 : 20, clientY: 10 });
    if (action === 'click') trim(); // The preview can shrink after release as well.
    t.mock.timers.tick(350);
    if (action === 'outside' || action === 'cancel') {
      assert.equal(button('a'), null);
    } else {
      assert.ok(button('a') === wake);
      if (action === 'remove') paint(b);
      if (action === 'replace') paint(b, timer('a', 15));
      if (action !== 'timeout') {
        const done = wake.onclick({ detail: 1 });
        if (action === 'click') {
          assert.equal(sends.length, 1);
          const request = sends.shift();
          assert.deepEqual(request.args, { if_until_ms: a.until_ms });
          request.resolve(true);
        }
        assert.equal(sends.length, 0);
        await done;
      }
      t.mock.timers.tick(1000);
      assert.ok(button('a') === (action === 'replace' ? wake : null));
    }
    assert.equal(sends.length, 0);
  }
  // A later press must not allow the old click to act on a replacement.
  paint(a, b);
  const old = button('a');
  dispatch(old, 'pointerdown', { button: 0, pointerId: 4 });
  dispatch(old, 'pointerup', { pointerId: 4 });
  paint(timer('a', 16), b);
  dispatch(button('b'), 'pointerdown', { button: 0, pointerId: 5 });
  const late = old.onclick({ detail: 1 });
  assert.equal(sends.length, 0);
  await late;
  dispatch(button('b'), 'pointercancel', { pointerId: 5 });
});
