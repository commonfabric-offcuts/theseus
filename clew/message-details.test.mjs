import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { joinDetails, visibleDetails } from './src/for-you-details.mjs';
import { editMark } from './src/message-details.mjs';

test('every Core message, question and cover key has a checked consumer or a reason', () => {
  execFileSync('python3', ['-IB', fileURLToPath(new URL('./check-message-fields.py', import.meta.url))]);
});

test('a reader without the prior revision gets an edit label with no invented comparison', () => {
  const stamp = { ownerDocument: { createElement: tag => ({ tag }) }, after(node) { this.mark = node; } };
  editMark(stamp, { revision: 1 });
  assert.equal(stamp.mark, undefined);
  editMark(stamp, { revision: 2 });
  assert.deepEqual(stamp.mark, { tag: 'span', className: 'message-edited', textContent: 'Edited' });
});

test('joins require the same readable public message, topic and revision', () => {
  const row = { id: 'm', topic: 't', revision: 2 };
  const item = { id: 'm', topic_id: 't', revision: 2 };
  assert(joinDetails(row, item));
  for (const change of [{ id: 'old' }, { topic_id: 'x' }, { revision: 1 }, { revision: 3 }, { removal: {} },
    { withheld: true }, { withdrawal: {} }, { whisper: true }, { acts: { trashed: true } }]) {
    assert(!joinDetails(row, { ...item, ...change }));
  }
});

const tick = () => new Promise(resolve => setImmediate(resolve));

function panel(t, clock) {
  let notify, active = 0, peak = 0;
  const seen = new Set(), requests = [], life = new AbortController();
  const original = globalThis.IntersectionObserver;
  globalThis.IntersectionObserver = class {
    constructor(callback) { notify = callback; }
    observe(node) { seen.add(node); }
    unobserve(node) { seen.delete(node); }
    disconnect() { seen.clear(); }
  };
  t.after(() => {
    life.abort();
    if (original) globalThis.IntersectionObserver = original;
    else delete globalThis.IntersectionObserver;
  });
  const overlay = { open: true };
  let painted = 0;
  const { observe, invalidate, pause, hold } = visibleDetails({ overlay, clock, signal: life.signal, usable: () => true,
    read: async (name, args, signal) => {
      assert.equal(name, 'topic_messages');
      active++;
      peak = Math.max(peak, active);
      try { return await new Promise(resolve => requests.push({ args, resolve, signal })); }
      finally { active--; }
    } });
  function mount(id, topic) {
    const node = { closest: () => null, querySelector: () => null,
      ownerDocument: { createElement() { painted++; return { remove() {} }; } } };
    const entry = { node, signal: new AbortController().signal };
    observe({ id, topic, revision: 2 }, entry);
    return entry;
  }
  return { observe, invalidate, pause, hold, overlay, mount, requests, life, seen, peak: () => peak, painted: () => painted,
    visible: nodes => notify([...nodes].map(target => ({ target, isIntersecting: true }))) };
}

test('visible rows batch by topic and cap distinct reads and total IDs even when scrolling', async t => {
  const p = panel(t);
  for (let k = 0; k < 60; k++) p.mount('m' + k, 'topic' + Math.floor(k / 2));
  const nodes = [...p.seen];
  assert.equal(p.requests.length, 0);
  p.visible(nodes.slice(0, 4));
  assert.deepEqual(p.requests.map(r => r.args.message_ids), [['m0', 'm1'], ['m2', 'm3']]);
  p.visible(nodes);
  for (const request of p.requests) {
    request.resolve({ items: [] });
    await tick();
  }
  assert.equal(p.peak(), 2);
  assert.equal(p.requests.length, 12);
  assert.equal(new Set(p.requests.map(r => r.args.topic_id)).size, 12);
  const many = panel(t);
  for (let k = 0; k < 50; k++) many.mount('m' + k, 'one');
  many.visible(many.seen);
  assert.equal(many.requests[0].args.message_ids.length, 32);
  many.requests[0].resolve({ items: [] });
  await tick();
  assert.equal(many.requests.length, 1);
});

test('a late response cannot paint a revised row, closed dialog or prior visit', async t => {
  for (const mode of ['close', 'revision', 'navigation']) {
    const p = panel(t);
    const row = p.mount('m', 't');
    p.visible(p.seen);
    if (mode === 'close') p.overlay.open = false;
    if (mode === 'revision') row.retireDetails();
    if (mode === 'navigation') p.life.abort();
    p.requests[0].resolve({ items: [{ id: 'm', topic_id: 't', revision: 2 }] });
    await tick();
    assert.equal(p.painted(), 0);
  }
});

test('conceal revokes an in-flight read and reveal can request the same revision again', async t => {
  const p = panel(t);
  const row = p.mount('m', 't');
  p.visible(p.seen);
  p.overlay.open = false;
  p.invalidate();
  assert(p.requests[0].signal.aborted);
  p.requests[0].resolve({ items: [{ id: 'm', topic_id: 't', revision: 2 }] });
  await tick();
  assert.equal(p.painted(), 0);
  p.overlay.open = true;
  p.observe({ id: 'm', topic: 't', revision: 2 }, row);
  p.visible(p.seen);
  assert.equal(p.requests.length, 2);
  p.requests[1].resolve({ items: [{ id: 'm', topic_id: 't', revision: 2 }] });
  await tick();
  assert(p.painted() > 0);
});

test('a full minute of remote checks renews without closing the panel', async t => {
  let now = 0, wake;
  const p = panel(t, {
    performance: { now: () => now },
    setTimeout(callback, delay) { wake = { callback, delay }; },
    clearTimeout() { wake = null; },
  });
  const entries = Array.from({ length: 4 }, (_, i) => p.mount('m' + i, 't' + i));
  let answered = 0;
  async function settle() {
    while (answered < p.requests.length) {
      const { args, resolve } = p.requests[answered++];
      resolve({ items: [{ id: args.message_ids[0], topic_id: args.topic_id, revision: 2 }] });
      await tick();
    }
  }
  p.visible(p.seen);
  await settle();
  const mounted = p.painted();
  assert(mounted > 0);
  for (let i = 0; i < 5; i++) {
    now += 5000;
    p.pause();
    entries.forEach((entry, i) => p.observe({ id: 'm' + i, topic: 't' + i, revision: 2 }, entry));
    p.visible(p.seen);
    await settle();
    assert.equal(p.painted(), mounted);
  }
  assert.equal(answered, 12);
  assert.equal(wake.delay, 35000);
  now += wake.delay;
  wake.callback();
  await settle();
  assert.equal(answered, 16);
  assert.equal(p.painted(), mounted);
  assert.equal(wake, null);
});

test('a changed detail height preserves the pointed row', t => {
  const p = panel(t);
  let position = 120;
  p.overlay.scrollTop = 80;
  p.overlay.querySelector = selector => selector.includes(':hover') &&
    { isConnected: true, getBoundingClientRect: () => ({ top: position - p.overlay.scrollTop }) };
  p.hold(() => { position += 44; });
  assert.equal(p.overlay.scrollTop, 124);
  p.hold(() => { position -= 91; });
  assert.equal(p.overlay.scrollTop, 33);
});
