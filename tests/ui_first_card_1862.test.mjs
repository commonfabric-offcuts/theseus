import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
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

function opening({ place = null, loaded = true, visible = true, atWaiting = false } = {}) {
  const app = readFileSync(new URL('../web/app.mjs', import.meta.url), 'utf8');
  const source = app.slice(app.indexOf('  const initialLanding ='), app.indexOf('  const firstReading ='));
  const { doc, win, frame, layout, frames } = clock(), calls = [];
  doc.visibilityState = visible ? 'visible' : 'hidden';
  const scope = {
    singleDossier: { enabled: false }, views: { messages: new Map(loaded ? [['root', {}], ['saved', {}]] : []) },
    messageAnswer: { unread_dossier_id: 'root', oldest_unread: { id: 'reply' } },
    place, hasSavedPlace: Boolean(place?.root), document: doc, window: win,
    dossierPaging: {}, route: {}, anchored: null, pageAnchor: null, atUnread: false, atLatest: false, atWaiting,
    notebookReturning: () => false, readingGesture: 0, landingSerial: 0, retired: false, topicUnavailable: false,
    openingBackground: { waiting: Promise.resolve() }, onLayout: paint.onLayout,
    landAtDossierHeader(root, offset, wanted, options) {
      calls.push([root, offset, wanted, Boolean(options.keepSaved), options.beforeRead]);
      return true;
    },
  };
  const done = runInNewContext(source + '\ninitialLanding()', scope);
  return { scope, calls, frame, layout, frames, done };
}

test('1869 a waiting badge without a message skips the saved and unread positions', async () => {
  for (const place of [null, { root: 'saved', offset: -37 }]) {
    const { calls, done, frames } = opening({ atWaiting: true, place });
    assert.equal(frames.size, 0);
    await done;
    assert.deepEqual(calls, []);
  }
});

test('1862 an automatic feed landing measures the incoming header at layout and keeps saved places ahead of unread', async () => {
  for (const place of [null, { root: 'saved', offset: -37 }]) {
    const { calls, frame, layout, scope, done } = opening({ place });
    frame();
    assert.deepEqual(calls, [], 'the outgoing unread banner can still be visible before layout');
    layout();
    await done;
    assert.deepEqual(calls, [[place?.root ?? 'root', place?.offset ?? null, place ? null : 'reply',
      Boolean(place), scope.openingBackground.waiting]]);
  }
});

test('1862 a delayed opening never takes a newer reading position or delays loading a missing dossier', async () => {
  for (const change of ['landingSerial', 'readingGesture', 'retired', 'topicUnavailable', 'single']) {
    const { calls, frame, layout, scope, done } = opening();
    frame();
    if (change === 'single') scope.singleDossier.enabled = true;
    else scope[change] = 1;
    layout();
    await done;
    assert.deepEqual(calls, [], change);
  }
  for (const options of [{ loaded: false }, { visible: false }, { place: { atTop: true } }]) {
    const { calls, done, frames } = opening(options);
    assert.equal(frames.size, 0);
    await done;
    assert.equal(calls.length, options.place ? 0 : 1);
  }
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

test('2113 fenced and linked Copy controls reuse the Chat cut on scroll and refresh on layout', () => {
  const { doc, win, listeners, frame, layout } = clock();
  let top = 100, height = 75, reads = 0, resized;
  const rect = (left, y, width, height) => ({ left, top: y, width, height, right: left + width, bottom: y + height });
  const card = { dataset: { id: 'chat', chatCap: 'closed' }, closest: () => card,
    getBoundingClientRect: () => rect(0, top, 400, 300) };
  const preview = { closest: () => card, getBoundingClientRect() { reads++; return rect(0, top + 20, 160, height); } };
  win.ResizeObserver = class extends win.ResizeObserver {
    observe(node) {
      super.observe(node);
      if (node === preview) resized = () => this.callback([{ target: preview }]);
    }
  };
  doc.createElement = () => ({ append() {}, addEventListener() {}, remove() {} });
  win.getComputedStyle = node => node === preview ? { overflowY: 'clip' } :
    { width: '30px', height: '20px', direction: 'ltr' };
  const anchors = [10, 10, 60].map((left, index) => {
    const linked = index > 0;
    const bounds = () => rect(left, top + 90, 100, 20);
    const anchor = { ownerDocument: doc, classList: { add() {}, contains: () => linked },
      closest: selector => selector === '.message-card' ? card :
        selector === '.message-preview' || selector.includes('.formatted') ? preview : null,
      getClientRects: () => [bounds()], getBoundingClientRect: bounds };
    pairFeedFence(anchor, { dataset: linked ? { linkedCode: '' } : {}, classList: { add() {} }, setAttribute() {}, style: {} });
    return anchor;
  });
  mountFeedFences({ ownerDocument: doc, after() {}, addEventListener() {}, querySelectorAll: () => anchors });
  const [fence, link, atEdge] = anchors.map(feedControl);
  frame(); layout();
  assert.equal(fence.hidden, true);
  assert.equal(link.style.top, '175px');
  assert.equal(atEdge.style.left, '130px', 'a link at the preview edge keeps Copy above it inside the bubble');
  assert.equal(atEdge.style.top, '170px');
  top -= 60;
  listeners.get('scroll')(); frame(); layout();
  assert.equal(reads, 1, 'the three controls share one preview read across both frames');
  assert.equal(fence.hidden, true);
  assert.equal(link.style.top, '115px');
  assert.equal(atEdge.style.left, '130px');
  assert.equal(atEdge.style.top, '110px');
  height = 120;
  resized(); frame(); layout();
  assert.equal(reads, 2);
  assert.equal(fence.hidden, false);
  assert.equal(link.style.top, '130px');
  height = 50;
  resized(); frame(); layout();
  assert.equal(link.hidden, true, 'a link entirely below the cut must not leave a floating Copy button');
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
