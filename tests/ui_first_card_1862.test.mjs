import assert from 'node:assert/strict';
import test from 'node:test';
import { mountFeedFences, pairFeedFence, feedFence, feedControl } from '../web/feed-fence-copy.mjs';
import { OlderFeed } from '../web/older-feed.mjs';
import * as paint from '../web/after-paint.mjs';

function clock() {
  const frames = new Set(), observers = new Set(), listeners = new Map();
  const doc = { documentElement: {}, addEventListener: (name, callback) => listeners.set(name, callback),
    removeEventListener: name => listeners.delete(name) };
  const win = doc.defaultView = {
    document: doc,
    addEventListener: doc.addEventListener, removeEventListener: doc.removeEventListener,
    requestAnimationFrame(callback) { frames.add(callback); return callback; },
    cancelAnimationFrame(callback) { frames.delete(callback); },
    ResizeObserver: class {
      constructor(callback) { this.callback = callback; }
      observe(node) { if (node === doc.documentElement) observers.add(this); }
      unobserve() {}
      disconnect() { observers.delete(this); }
    },
    MutationObserver: class {
      constructor(callback) { listeners.set('mutation', callback); }
      observe() {}
      disconnect() {}
    },
  };
  const frame = () => {
    const callbacks = [...frames];
    frames.clear();
    for (const run of callbacks) run();
  };
  const layout = () => { for (const observer of [...observers]) observer.callback([]); };
  return { doc, win, frames, observers, listeners, frame, layout };
}

test('1862 native layout precedes measurements, then writes, even with cancellation and re-entry', () => {
  const { win, frame, frames, observers, layout } = clock(), calls = [];
  const cancel = paint.onLayout(win, () => {
    calls.push('one');
    return () => assert.fail('cancelled write');
  });
  paint.onLayout(win, () => {
    cancel();
    calls.push('two');
    paint.onLayout(win, () => { calls.push('next'); });
    return () => calls.push('write');
  });
  assert.equal(frames.size, 1);
  frame();
  assert.deepEqual(calls, []);
  assert.equal(observers.size, 2, 'one read and one write observer for the whole frame');
  layout();
  assert.deepEqual(calls, ['one', 'two', 'write']);
  assert.equal(observers.size, 0);
  frame(); layout();
  assert.deepEqual(calls, ['one', 'two', 'write', 'next']);
  const stop = paint.onLayout(win, () => assert.fail('cancelled read'));
  frame(); stop(); layout();
  assert.equal(observers.size, 0);
});

test('1862 the non-rendering host preserves read, write and cancellation without frames', async () => {
  const calls = [];
  paint.onLayout({}, () => { calls.push('read'); return () => calls.push('write'); });
  const cancel = paint.onLayout({}, () => assert.fail('cancelled read'));
  cancel();
  await Promise.resolve();
  assert.deepEqual(calls, ['read', 'write']);
});

test('1862 repeated inline and fenced Copy controls share clip reads and never measure after a write', () => {
  const { doc, win, listeners, frame, layout } = clock();
  const calls = [], anchors = [];
  let edge = 100, inert = false;
  const rect = (left, top, width, height) => ({ left, top, width, height, right: left + width, bottom: top + height });
  const card = { dataset: { id: 'm' }, getBoundingClientRect() { calls.push('card'); return rect(0, 0, 400, 300); } };
  const preview = { getBoundingClientRect() { calls.push('preview'); return rect(0, 0, 400, edge); } };
  const layer = { append() {}, addEventListener() {}, remove() {} };
  doc.createElement = () => layer;
  win.getComputedStyle = el => {
    calls.push('style');
    return el === preview ? { overflowY: 'hidden' } : { width: '30px', height: '20px', direction: 'ltr' };
  };
  for (let i = 0; i < 12; i++) {
    const bounds = () => { calls.push('anchor'); return rect(12, 10 + i * 10, 100, 20); };
    const anchor = { ownerDocument: doc, classList: { add() {}, contains: cls => cls === 'md-code' && i % 2 },
      closest: selector => selector === '.message-card' ? card : selector === '.message-preview' ? preview : inert ? card : null,
      getClientRects: () => [rect(0, 0, 70, 20), bounds()], getBoundingClientRect: bounds };
    const control = { dataset: {}, classList: { add() {} }, setAttribute(name, value) { this[name] = value; },
      get hidden() { return this.off; }, set hidden(value) { calls.push('write'); this.off = value; },
      style: new Proxy({}, { set(target, key, value) { calls.push('write'); target[key] = value; return true; } }) };
    pairFeedFence(anchor, control);
    assert.equal(feedFence(control), anchor);
    assert.equal(control['aria-controls'], anchor.id);
    assert.equal(control.tabIndex, -1);
    anchors.push(anchor);
  }
  mountFeedFences({ ownerDocument: doc, after() {}, addEventListener() {}, querySelectorAll: () => anchors });
  function check() {
    frame(); layout();
    const firstWrite = calls.indexOf('write');
    assert.ok(firstWrite > 0);
    assert.ok(calls.slice(firstWrite).every(call => call === 'write'), calls.join(' '));
    for (const name of ['card', 'preview']) assert.equal(calls.filter(call => call === name).length, 1);
    for (const [i, anchor] of anchors.entries()) {
      const control = feedControl(anchor);
      assert.equal(control.hidden, 30 + i * 10 > edge + 1);
      if (!control.hidden) {
        assert.equal(control.style.left, '82px');
        assert.equal(control.style.top, (10 + i * 10) + 'px');
      }
    }
    calls.length = 0;
  }
  check();
  edge = 150; listeners.get('scroll')(); check();
  inert = true; listeners.get('mutation')(); frame(); layout();
  assert.ok(anchors.every(anchor => feedControl(anchor).hidden));
  assert.ok(!calls.includes('anchor'));
  inert = false; calls.length = 0; listeners.get('mutation')(); check();
  listeners.get('pagehide')({ persisted: false });
});

test('1862 an idle feed avoids scroll geometry until a gesture can request another page', async () => {
  const { win, doc, listeners } = clock();
  let reads = 0, loads = 0, y = 100, top = -100;
  Object.defineProperty(win, 'scrollY', { get() { reads++; return y; } });
  win.innerHeight = 600;
  const feed = { isConnected: true, getBoundingClientRect: () => ({ top, height: 200 }) };
  const older = new OlderFeed({ feed, win, doc, ready: () => true, load: () => { loads++; } });
  listeners.get('scroll')();
  assert.equal(reads, 0);
  listeners.get('wheel')({ target: doc.body, deltaY: -40 });
  top = 0; y = 0; listeners.get('scroll')();
  await Promise.resolve();
  assert.equal(loads, 1);
  older.dispose();
});
