import test from 'node:test';
import assert from 'node:assert/strict';
import { MessageWindows } from '../web/message-windows.mjs';
import { StackFeed } from '../web/stack-feed.mjs';
import { foldInMotion } from '../web/fold-motion.mjs';
import { paintFloatingFolded } from '../web/reply-stacks.mjs';

function makeNode(tag, doc, className = '') {
  const listeners = new Map();
  const classes = new Set(className ? className.split(/\s+/).filter(Boolean) : []);
  const attrs = new Map();
  const node = {
    localName: tag.toLowerCase(),
    tagName: tag.toUpperCase(),
    nodeType: 1,
    ownerDocument: doc,
    dataset: {},
    style: {
      setProperty(k, v) { this[k] = v; },
      removeProperty(k) { delete this[k]; },
    },
    children: [],
    parentElement: null,
    hidden: false,
    scrollWidth: 100,
    clientWidth: 100,
    scrollHeight: 100,
    clientHeight: 100,
    overflowX: 'visible',
    isConnected: true,
    get className() { return [...classes].join(' '); },
    set className(v) {
      classes.clear();
      for (const c of String(v || '').split(/\s+/).filter(Boolean)) classes.add(c);
    },
    classList: {
      add(...cs) { for (const c of cs) if (c) classes.add(c); },
      remove(...cs) { for (const c of cs) classes.delete(c); },
      toggle(c, force) {
        const on = force === undefined ? !classes.has(c) : Boolean(force);
        if (on) classes.add(c); else classes.delete(c);
        return on;
      },
      contains(c) { return classes.has(c); },
    },
    setAttribute(k, v) {
      attrs.set(k, String(v));
      if (k.startsWith('data-')) {
        const prop = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
        node.dataset[prop] = String(v);
      }
    },
    getAttribute(k) { return attrs.get(k) ?? null; },
    hasAttribute(k) {
      if (k.startsWith('data-')) {
        const prop = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
        if (prop in node.dataset) return true;
      }
      return attrs.has(k);
    },
    removeAttribute(k) {
      attrs.delete(k);
      if (k.startsWith('data-')) {
        const prop = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
        delete node.dataset[prop];
      }
    },
    toggleAttribute(k, force) {
      const on = force === undefined ? !node.hasAttribute(k) : Boolean(force);
      if (on) node.setAttribute(k, ''); else node.removeAttribute(k);
      return on;
    },
    append(...items) {
      for (const item of items) {
        if (!item || typeof item === 'string') continue;
        item.parentElement?.children.splice(item.parentElement.children.indexOf(item), 1);
        item.parentElement = node;
        node.children.push(item);
      }
    },
    prepend(...items) {
      for (const item of [...items].reverse()) {
        if (!item || typeof item === 'string') continue;
        item.parentElement?.children.splice(item.parentElement.children.indexOf(item), 1);
        item.parentElement = node;
        node.children.unshift(item);
      }
    },
    insertBefore(item, ref) {
      if (!item) return item;
      item.parentElement?.children.splice(item.parentElement.children.indexOf(item), 1);
      item.parentElement = node;
      const idx = ref ? node.children.indexOf(ref) : -1;
      if (idx >= 0) node.children.splice(idx, 0, item);
      else node.children.push(item);
      return item;
    },
    remove() {
      if (!node.parentElement) return;
      const idx = node.parentElement.children.indexOf(node);
      if (idx >= 0) node.parentElement.children.splice(idx, 1);
      node.parentElement = null;
    },
    get firstElementChild() { return node.children[0] ?? null; },
    get nextElementSibling() {
      if (!node.parentElement) return null;
      const idx = node.parentElement.children.indexOf(node);
      return idx >= 0 ? (node.parentElement.children[idx + 1] ?? null) : null;
    },
    contains(other) {
      for (let cur = other; cur; cur = cur.parentElement) if (cur === node) return true;
      return false;
    },
    matches(selector) {
      return selector.split(',').map(s => s.trim()).some(sel => matchSimple(node, sel));
    },
    closest(selector) {
      for (let cur = node; cur; cur = cur.parentElement) if (cur.matches?.(selector)) return cur;
      return null;
    },
    querySelector(selector) {
      const scoped = selector.startsWith(':scope > ') || selector.startsWith(':scope>');
      if (scoped) {
        const rest = selector.replace(/^:scope\s*>\s*/, '');
        return node.children.find(ch => ch.matches?.(rest)) ?? null;
      }
      for (const ch of node.children) {
        if (ch.matches?.(selector)) return ch;
        const found = ch.querySelector?.(selector);
        if (found) return found;
      }
      return null;
    },
    querySelectorAll(selector) {
      const out = [];
      for (const ch of node.children) {
        if (ch.matches?.(selector)) out.push(ch);
        if (ch.querySelectorAll) out.push(...ch.querySelectorAll(selector));
      }
      return out;
    },
    addEventListener(name, fn) {
      const list = listeners.get(name) ?? [];
      list.push(fn);
      listeners.set(name, list);
    },
    removeEventListener(name, fn) {
      const list = listeners.get(name);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    },
    dispatch(name, init = {}) {
      const { target = node, ...rest } = init;
      const ev = Object.assign(new Event(name, { cancelable: true, bubbles: true }), rest);
      Object.defineProperty(ev, 'target', { value: target });
      for (let cur = target; cur; cur = cur.parentElement) {
        for (const fn of cur._listeners?.get(name) ?? []) fn(ev);
      }
      return ev;
    },
    focus() { doc.activeElement = node; },
    animate: () => ({ finished: Promise.resolve() }),
    getBoundingClientRect: () => ({ left: 0, top: 0, right: 360, bottom: 120, width: 360, height: 120 }),
    getClientRects: () => [{ width: 360, height: 120 }],
    _listeners: listeners,
  };
  return node;
}

function matchSingle(node, token) {
  let rem = token.trim();
  const notMatch = rem.match(/:not\(([^)]+)\)/);
  if (notMatch) {
    if (matchSingle(node, notMatch[1])) return false;
    rem = rem.replace(notMatch[0], '');
  }
  if (!rem) return true;
  const attrMatches = [...rem.matchAll(/\[([^=\]]+)(?:=([^\]]+))?\]/g)];
  for (const [, rawKey, rawVal] of attrMatches) {
    const key = rawKey.trim();
    if (!node.hasAttribute(key)) return false;
    if (rawVal !== undefined) {
      const clean = rawVal.trim().replace(/^['"]|['"]$/g, '');
      const actual = key.startsWith('data-')
        ? node.dataset[key.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase())]
        : node.getAttribute(key);
      if (actual !== clean) return false;
    }
  }
  rem = rem.replace(/\[[^\]]+\]/g, '');
  if (rem.startsWith('#')) return node.id === rem.slice(1);
  const parts = rem.split('.');
  const tag = parts[0];
  if (tag && node.localName !== tag.toLowerCase()) return false;
  for (const cls of parts.slice(1)) if (cls && !node.classList.contains(cls)) return false;
  return true;
}

function matchSimple(node, sel) {
  return matchSingle(node, sel);
}

function setupWindowFixture(t) {
  let collapsed = true;
  const doc = Object.assign(new EventTarget(), {
    activeElement: null,
    getSelection: () => ({ isCollapsed: collapsed, rangeCount: collapsed ? 0 : 1 }),
    createElement: tag => makeNode(tag, doc),
    getElementById: () => null,
    querySelector: () => null,
    defaultView: null,
  });
  const win = {
    innerWidth: 1280,
    innerHeight: 900,
    getSelection: () => doc.getSelection(),
    getComputedStyle: at => ({ overflowX: at.overflowX ?? 'visible', backgroundColor: '#fff', color: '#111', getPropertyValue: () => '' }),
    matchMedia: () => ({ matches: true, addEventListener() {} }),
    addEventListener() {},
    requestAnimationFrame: fn => { fn(); return 1; },
    cancelAnimationFrame() {},
    setTimeout,
    clearTimeout,
    localStorage: { getItem: () => null, setItem() {} },
    CSS: { escape: s => s },
  };
  doc.defaultView = win;
  doc.body = makeNode('body', doc);

  const layer = makeNode('div', doc);
  layer.id = 'message-windows';
  const list = makeNode('div', doc);
  list.id = 'messages';
  doc.body.append(list, layer);

  const messages = new Map([
    ['m1', { id: 'm1', seq: 1, topic_id: 't1', author_id: 'carbon', body: 'Root message words', sent_ms: 1000, stack_position: { root_id: 'm1' } }],
    ['m2', { id: 'm2', seq: 2, topic_id: 't1', author_id: 'tony', reply_to: 'm1', body: 'Reply message words', sent_ms: 2000, stack_position: { root_id: 'm1' } }],
  ]);

  const foldedCalls = [];
  let undoneCount = 0;
  let dragHook = null;

  const mw = new MessageWindows({
    layer,
    list,
    instanceId: 'inst-1',
    viewer: 'tony',
    topicId: 't1',
    current: () => true,
    messages: () => messages,
    entry: () => null,
    materialize: () => null,
    layout: () => {},
    nameOf: id => id,
    unread: () => false,
    more: () => {},
    update: () => null,
    reply: () => {},
    expand: async () => {},
    paintThumb: () => {},
    thumb: () => {},
    placeReply: () => {},
    moving: () => {},
    returned: () => {},
    shown: () => null,
    load: async () => {},
    earlier: () => null,
    read: () => {},
    notice: () => {},
    foldMessage: (id, options) => foldedCalls.push({ id, options }),
    starredFoldDrag: (id, card) => dragHook?.(id, card) ?? null,
    undo: () => { undoneCount++; return true; },
  });
  t.after(() => mw.dispose());

  const index = mw.panel('m1', 'm1', null);
  mw.add(index);

  const makeFloatingCard = (id, root = false) => {
    const card = makeNode('div', doc, 'message-card');
    card.setAttribute('role', 'button');
    card.dataset.id = id;
    card.dataset.floatingEntry = '';
    if (root) card.dataset.floatingRoot = '';
    const header = makeNode('div', doc, root ? 'message-author message-window-header' : 'message-author');
    const pill = makeNode('span', doc, 'author-name');
    pill.setAttribute('role', 'button');
    const star = makeNode('button', doc, 'card-star');
    header.append(pill, star);
    const preview = makeNode('div', doc, 'message-preview');
    const link = makeNode('a', doc);
    const code = makeNode('pre', doc, 'md-pre');
    code.overflowX = 'auto';
    code.scrollWidth = 500;
    code.clientWidth = 180;
    preview.append(link, code);
    card.append(header, preview);
    index.body.append(card);
    mw.moved.set(id, { window: index, entry: card, root, line: makeNode('div', doc), jump: makeNode('button', doc) });
    return { card, header, pill, star, preview, link, code };
  };

  const rootCard = makeFloatingCard('m1', true);
  const replyCard = makeFloatingCard('m2', false);

  let stamp = 0;
  const wheel = (target, deltaX, deltaY = 0, extra = {}) => {
    stamp += extra.dt ?? 20;
    const ev = Object.assign(new Event('wheel', { cancelable: true }), { deltaX, deltaY, deltaMode: 0, ...extra });
    Object.defineProperties(ev, {
      timeStamp: { value: extra.timeStamp ?? stamp },
      target: { value: target },
    });
    doc.dispatchEvent(ev);
    for (const fn of index.body._listeners.get('wheel') ?? []) fn(ev);
    return ev.defaultPrevented;
  };
  const touchTrace = (target, moves, release) => {
    const startEv = Object.assign(new Event('touchstart', { cancelable: true }), {
      touches: [{ identifier: 1, clientX: 20, clientY: 50 }],
    });
    Object.defineProperties(startEv, { target: { value: target }, timeStamp: { value: stamp += 16 } });
    for (const fn of index.body._listeners.get('touchstart') ?? []) fn(startEv);

    for (const [dx, dy] of moves) {
      const moveEv = Object.assign(new Event('touchmove', { cancelable: true }), {
        touches: [{ identifier: 1, clientX: 20 + dx, clientY: 50 + dy }],
      });
      Object.defineProperties(moveEv, { target: { value: target }, timeStamp: { value: stamp += 16 } });
      for (const fn of index.body._listeners.get('touchmove') ?? []) fn(moveEv);
    }

    const [endDx, endDy] = release;
    const endEv = Object.assign(new Event('touchend', { cancelable: true }), {
      touches: [],
      changedTouches: [{ identifier: 1, clientX: 20 + endDx, clientY: 50 + endDy }],
    });
    Object.defineProperties(endEv, { target: { value: target }, timeStamp: { value: stamp += 16 } });
    for (const fn of index.body._listeners.get('touchend') ?? []) fn(endEv);
    return endEv.defaultPrevented;
  };
  const touch = (target, dx, dy = 0) => touchTrace(target, [[dx, dy]], [dx, dy]);

  return {
    doc, layer, index, mw, rootCard, replyCard, foldedCalls,
    getUndone: () => undoneCount,
    setCollapsed: v => { collapsed = v; },
    setDragHook: fn => { dragHook = fn; },
    wheel, touch, touchTrace,
    gap: () => { stamp += 400; },
    waitMs: ms => { stamp += ms; },
  };
}

test('803: trackpad wheel and touch right swipes fold only the message under the pointer once (#95), and swiping again unfolds', t => {
  const f = setupWindowFixture(t);

  // Two-finger right swipe on reply m2 folds m2 once; momentum burst never fires a second time (#95).
  assert.equal(f.wheel(f.replyCard.preview, -45), true);
  assert.equal(f.foldedCalls.length, 0);
  assert.equal(f.wheel(f.replyCard.preview, -40), true);
  assert.equal(f.wheel(f.replyCard.preview, -95), true);
  assert.equal(f.wheel(f.replyCard.preview, -70), true);
  assert.deepEqual(f.foldedCalls, [{ id: 'm2', options: { focus: true } }]);
  assert.equal(f.index.folded, false, 'dossier/thread window itself stays open');

  // After 400 ms gap, swiping right again runs the toggle to unfold m2.
  f.gap();
  assert.equal(f.wheel(f.replyCard.preview, -85), true);
  assert.equal(f.foldedCalls.length, 2);
  assert.deepEqual(f.foldedCalls[1], { id: 'm2', options: { focus: true } });

  // Touch one-finger right swipe on root m1 folds m1 with focus: false (including at 39 px vertical boundary).
  f.gap(); f.foldedCalls.length = 0;
  assert.equal(f.touch(f.rootCard.preview, 95, 39), true);
  assert.deepEqual(f.foldedCalls, [{ id: 'm1', options: { focus: false } }]);

  // Wheel right swipe at 39 px vertical boundary (< 40 px) folds once.
  f.gap();
  assert.equal(f.wheel(f.rootCard.preview, -95, 39), true);
  assert.equal(f.foldedCalls.length, 2);
});

test('803: window header, controls, sideways scrollers, active selection, short/left/vertical gestures, and folded windows do nothing', t => {
  const f = setupWindowFixture(t);

  // Window header, author pill, star button, link, and sideways-scrolling code block
  for (const blocked of [f.rootCard.header, f.rootCard.pill, f.rootCard.star, f.replyCard.pill, f.replyCard.link, f.replyCard.code, f.index.body]) {
    f.wheel(blocked, -120);
    f.gap();
    f.touch(blocked, 110);
  }
  // Short (< 80 px), left (> 0 wheel / < 0 touch), and strict vertical (< 40 px: >= 40 px refused without preventing scroll)
  f.wheel(f.replyCard.preview, -79); f.gap();
  f.wheel(f.replyCard.preview, 120); f.gap();
  assert.equal(f.wheel(f.replyCard.preview, -50, 120), false, 'vertical wheel is not consumed by fold swipe');
  f.gap();
  assert.equal(f.wheel(f.replyCard.preview, -95, 55), false, 'diagonal wheel exceeding 40 px vertical leaves scroll unprevented and folds nothing');
  f.gap();
  assert.equal(f.wheel(f.replyCard.preview, -95, 40), false, 'wheel at exactly +40 px vertical is refused and leaves scroll unprevented');
  f.gap();
  assert.equal(f.wheel(f.replyCard.preview, -95, -40), false, 'wheel at exactly -40 px vertical is refused and leaves scroll unprevented');
  f.gap();
  // Multi-event diagonal wheel crossing 40 px vertical cancels drag, leaves scroll unprevented, and retains refusal across vertical and opposite-direction events in the same burst
  assert.equal(f.wheel(f.replyCard.preview, -45, 22, { dt: 16 }), true);
  assert.equal(f.wheel(f.replyCard.preview, -55, 18, { dt: 16 }), false, 'second event reaching 40 px vertical cancels fold and allows scroll');
  assert.equal(f.wheel(f.replyCard.preview, 0, 3, { dt: 16 }), false, 'intermediate vertical wheel event does not clear refusal');
  assert.equal(f.wheel(f.replyCard.preview, -85, 5, { dt: 16 }), false, 'fourth event after vertical intermediate stays refused and unprevented');
  assert.equal(f.wheel(f.replyCard.preview, 30, -4, { dt: 16 }), false, 'intermediate opposite-direction wheel event does not clear refusal');
  assert.equal(f.wheel(f.replyCard.preview, -95, 5, { dt: 16 }), false, 'subsequent rightwards wheel event in same burst stays refused');
  f.gap();
  // Vertical event mid-burst before 40 px still carries vertical displacement so crossing 40 px refuses fold
  assert.equal(f.wheel(f.replyCard.preview, -45, 22, { dt: 16 }), true);
  assert.equal(f.wheel(f.replyCard.preview, 0, 15, { dt: 16 }), false);
  assert.equal(f.wheel(f.replyCard.preview, -85, 5, { dt: 16 }), false, '22 + 15 + 5 = 42 px vertical across burst refuses fold');
  f.gap();
  f.touch(f.replyCard.preview, 79, 0);
  f.touch(f.replyCard.preview, -100, 0);
  assert.equal(f.touch(f.replyCard.preview, 95, 40), false, 'touch swipe with exactly +40 px vertical is refused');
  assert.equal(f.touch(f.replyCard.preview, 95, -40), false, 'touch swipe with exactly -40 px vertical is refused');
  // Touch reaching >= 40 px vertical during touchmove remembers refusal until finger lifts, even if release drifts back below 40 px
  assert.equal(f.touchTrace(f.replyCard.preview, [[95, 44]], [110, 39]), false, 'touch move to (95,44) then release at (110,39) stays refused');
  assert.equal(f.touchTrace(f.replyCard.preview, [[50, 10], [95, 40], [105, 12]], [110, 12]), false, 'touch move reaching +40 px mid-gesture stays refused until lift');
  assert.equal(f.touchTrace(f.replyCard.preview, [[50, -10], [95, -40], [105, -5]], [110, -5]), false, 'touch move reaching -40 px mid-gesture stays refused until lift');
  f.touch(f.replyCard.preview, 100, 41);

  // Non-collapsed selection
  f.setCollapsed(false);
  f.wheel(f.replyCard.preview, -120); f.gap();
  f.touch(f.replyCard.preview, 110);
  f.setCollapsed(true);

  // Folded window
  f.index.folded = true;
  f.wheel(f.replyCard.preview, -120); f.gap();
  f.touch(f.replyCard.preview, 110);
  f.index.folded = false;

  // Inline message edit (.message-edit-in-card / data-card-edit) blocks swipe and x key
  const editBox = f.doc.createElement('div');
  editBox.className = 'message-edit-in-card';
  f.replyCard.card.append(editBox);
  f.replyCard.card.setAttribute('data-card-edit', '');
  f.wheel(editBox, -120); f.gap();
  f.wheel(f.replyCard.preview, -120); f.gap();
  f.layer.dispatch('keydown', { target: f.replyCard.card, key: 'x' });
  f.replyCard.card.removeAttribute('data-card-edit');

  assert.deepEqual(f.foldedCalls, []);

  // After the normal 250 ms wheel idle gap, a fresh below-limit wheel swipe folds cleanly; and after a refused touch lifts, a fresh below-limit touch folds cleanly
  f.wheel(f.replyCard.preview, -45, 22, { dt: 16 });
  f.wheel(f.replyCard.preview, -55, 18, { dt: 16 });
  f.wheel(f.replyCard.preview, 0, 3, { dt: 16 });
  f.wheel(f.replyCard.preview, -85, 5, { dt: 16 });
  assert.equal(f.foldedCalls.length, 0);
  assert.equal(f.wheel(f.replyCard.preview, -90, 20, { dt: 249 }), false, '249 ms is still inside the refused wheel burst');
  assert.equal(f.foldedCalls.length, 0);
  assert.equal(f.wheel(f.replyCard.preview, -90, 20, { dt: 250 }), true, '250 ms idle gap starts a fresh below-limit wheel swipe that folds');
  assert.deepEqual(f.foldedCalls, [{ id: 'm2', options: { focus: true } }]);

  f.gap();
  assert.equal(f.touchTrace(f.rootCard.preview, [[95, 44]], [110, 39]), false);
  assert.equal(f.foldedCalls.length, 1);
  assert.equal(f.touchTrace(f.rootCard.preview, [[70, 20]], [110, 39]), true, 'new below-limit touch after lift folds cleanly');
  assert.deepEqual(f.foldedCalls, [
    { id: 'm2', options: { focus: true } },
    { id: 'm1', options: { focus: false } },
  ]);
});

test('803: ⌘Z and x inside a floating window invoke feed undo and message fold while leaving text inputs untouched', t => {
  const f = setupWindowFixture(t);

  f.layer.dispatch('keydown', { target: f.replyCard.card, key: 'z', metaKey: true });
  assert.equal(f.getUndone(), 1);

  const input = f.doc.createElement('textarea');
  f.replyCard.card.append(input);
  f.layer.dispatch('keydown', { target: input, key: 'z', metaKey: true });
  assert.equal(f.getUndone(), 1, 'writing field keeps its native ⌘Z');

  f.layer.dispatch('keydown', { target: f.replyCard.card, key: 'x' });
  assert.deepEqual(f.foldedCalls, [{ id: 'm2', options: { focus: true } }]);
});

test('803: StackFeed.toggleFold + paintFolded + foldInMotion animate and focus floating entries without touching background dossiers', () => {
  const sent = [];
  const doc = Object.assign(new EventTarget(), {
    activeElement: null,
    createElement: tag => makeNode(tag, doc),
    getElementById: () => null,
    defaultView: {
      innerHeight: 900,
      matchMedia: () => ({ matches: false }),
    },
  });
  doc.body = makeNode('body', doc);
  const list = makeNode('div', doc);
  list.id = 'messages';
  const bgAfter = makeNode('section', doc, 'reply-stack');
  bgAfter.append(makeNode('div', doc, 'stack-replies'));
  let bgAnimated = 0;
  bgAfter.animate = () => { bgAnimated++; return { finished: Promise.resolve() }; };
  list.append(bgAfter);

  const panel = makeNode('section', doc, 'message-window');
  panel.getBoundingClientRect = () => ({ left: 600, top: 40, width: 400, height: 320, right: 1000, bottom: 360 });
  const body = makeNode('div', doc, 'message-window-body');
  const card1 = makeNode('div', doc, 'message-card');
  card1.dataset.id = 'm1';
  card1.dataset.floatingEntry = '';
  const card2 = makeNode('div', doc, 'message-card');
  card2.dataset.id = 'm2';
  card2.dataset.floatingEntry = '';
  body.append(card1, card2);
  panel.append(body);
  doc.body.append(list, panel);

  let h1 = 180, top2 = 230, slidCard2 = 0;
  card1.getBoundingClientRect = () => ({ left: 610, top: 80, width: 380, height: h1, right: 990, bottom: 80 + h1 });
  card1.getClientRects = () => [{ width: 380, height: h1 }];
  card1.cloneNode = () => makeNode('div', doc, 'message-card');
  card1.animate = () => ({ finished: Promise.resolve() });
  card2.getBoundingClientRect = () => ({ left: 610, top: top2, width: 380, height: 100, right: 990, bottom: top2 + 100 });
  card2.getClientRects = () => [{ width: 380, height: 100 }];
  card2.animate = () => { slidCard2++; return { finished: Promise.resolve() }; };

  const item1 = { id: 'm1', seq: 1, topic_id: 't1', author_id: 'carbon', body: 'First floating message', sent_ms: 1000, acts: { folded: false } };
  const msgs = new Map([['m1', item1]]);

  const feed = new StackFeed({
    list,
    doc,
    viewer: 'tony',
    instanceId: 'inst-1',
    authority: () => ({ authority_id: 'a1', authority_epoch: 1 }),
    messages: () => msgs,
    floatingEntry: id => (id === 'm1' ? card1 : null),
    send: async env => { sent.push(env); return { status: 'committed', result: {} }; },
    arranged: () => {
      const folded = Boolean(feed.actsOf('m1', item1).folded);
      paintFloatingFolded(card1, item1, folded, { nameOf: x => x, doc });
      h1 = folded ? 38 : 180;
      top2 = folded ? 125 : 230;
    },
  });

  feed.toggleFold(item1, { focus: true });
  assert.equal(card1.dataset.folded, 'true');
  assert.equal(card1.dataset.stackContext, undefined);
  assert.equal(doc.activeElement, card1, 'focus stays on the floating card so ⌘Z is ready');
  assert.equal(slidCard2, 1, 'following message inside the window slides up via foldInMotion');
  assert.equal(bgAnimated, 0, 'background feed dossiers never animate on a floating-window fold');

  // Swiping again unfolds
  item1.acts.folded = true;
  feed.toggleFold(item1, { focus: true });
  assert.equal(card1.dataset.folded, 'false');
  assert.equal(slidCard2, 2, 'following message slides down to make room on unfold');

  // ⌘Z undoes the unfold back to folded
  item1.acts.folded = false;
  assert.equal(feed.undo(), true);
  assert.equal(card1.dataset.folded, 'true');
  assert.equal(card1.querySelector('.folded-author')?.classList.contains('sr-only'), false, 'floating folded row never hides sender name');
  feed.deafen();
});
