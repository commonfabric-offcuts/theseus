import assert from 'node:assert/strict';
import test from 'node:test';
import { StackFeed } from '../web/stack-feed.mjs';
import { touchSwipe } from '../web/message-fold-swipe.mjs';

function feedSwipe({ starred = false, dock = true, below = false, whole = true } = {}) {
  const actions = [];
  const doc = Object.assign(new EventTarget(), {
    defaultView: { innerHeight: 800, matchMedia: () => ({ matches: true }) },
    getSelection: () => null,
    getElementById: () => ({ querySelector: () => ({ cloneNode: () => doc.createElementNS() }) }),
    createElementNS: () => ({ setAttribute() {}, append() {} }),
    createElement: () => ({
      style: {}, setAttribute() {}, toggleAttribute() {},
      remove() { this.isConnected = false; },
      append(icon, label) { this.label = label; },
      replaceChildren(icon, label) { this.label = label; },
    }),
  });
  let band;
  const list = Object.assign(new EventTarget(), { ownerDocument: doc });
  const section = {
    ownerDocument: doc, parentElement: list, isConnected: true, dataset: {},
    closest: () => null, style: { setProperty() {}, removeProperty() {} },
    getBoundingClientRect: () => ({ left: 0, top: 10, bottom: 65 }),
    querySelector: () => section,
    prepend(node) { band = node; node.isConnected = true; },
  };
  const position = { root_id: 'a', at: { acts: 1, messages: 2 }, below, aside_revision: 1, trash_revision: 0 };
  const item = { id: 'a', stack_position: position };
  const stack = { id: 'a', head: item, replies: [] };
  const gesture = { found: { stack, section }, item, whole };
  const feed = Object.assign(Object.create(StackFeed.prototype), {
    doc, list, pending: new Map(), keepArchivedStarred: dock, dockShortcuts: dock,
    gestureTarget: () => gesture, hold: act => act(), actsOf: () => ({ starred }),
    starredDragAt: () => null, setFold: (_, folded) => actions.push(folded ? 'Fold' : 'Unfold'),
    setAside: (target, hide, options) => {
      assert.equal(target, stack);
      options?.phoneSwipe?.release();
      actions.push(!hide ? 'Restore' : options?.keep ? 'Dock' : 'Archive');
    },
    trashStack: target => { assert.equal(target, stack); actions.push('Trash'); },
  });
  Object.defineProperty(feed, 'state', { value: {
    stacks: [stack], sections: new Map([['a', section]]), starred: new Set(starred ? ['a'] : []), recordRows: new Set(),
  } });
  let stamp = 0;
  const wheel = (deltaX, metaKey = false, shiftKey = false) => feed.wheeled({
    target: section, timeStamp: (stamp += 16), deltaX, deltaY: 0, metaKey, shiftKey, preventDefault() {},
  });
  touchSwipe(list, () => feed.prepareDossierSwipe(gesture));
  const touch = (type, x, metaKey = false, shiftKey = false) => {
    const points = [{ identifier: 1, clientX: x, clientY: 40 }];
    stamp += type === 'touchstart' ? 400 : 16;
    const event = new Event(type, { cancelable: true });
    Object.defineProperty(event, 'timeStamp', { value: stamp });
    list.dispatchEvent(Object.assign(event, {
      touches: type === 'touchend' ? [] : points, changedTouches: points, metaKey, shiftKey,
    }));
  };
  return { feed, gesture, section, position, doc, actions, wheel, touch, label: () => band?.isConnected ? band.label : null };
}

for (const [meta, shift, expected] of [[false, false, 'Dock'], [false, true, 'Dock'],
  [true, false, 'Archive'], [true, true, 'Trash']]) {
  test(`1305 Feed previews and commits ${expected} once (Command ${meta}, Shift ${shift})`, () => {
    for (const options of [{}, { starred: true }, { starred: true, whole: false }]) {
      const f = feedSwipe(options);
      f.wheel(-50, meta, shift);
      assert.equal(f.label(), expected === 'Dock' ? 'Close' : expected);
      f.wheel(-31, meta, shift);
      f.wheel(-100, !meta, !shift);
      assert.deepEqual(f.actions, [expected]);
      assert.equal(f.label(), null);
    }
  });
}

test('1305 Feed uses the chord at threshold and at lift, even with reduced motion', () => {
  const f = feedSwipe();
  f.wheel(-50);
  f.doc.dispatchEvent(Object.assign(new Event('keydown'), { metaKey: true, shiftKey: true }));
  assert.equal(f.label(), 'Trash');
  f.wheel(-35, true);
  assert.deepEqual(f.actions, ['Archive']);
  f.touch('touchstart', 10);
  f.touch('touchmove', 98, true);
  assert.equal(f.label(), 'Archive');
  f.touch('touchend', 98);
  assert.deepEqual(f.actions, ['Archive', 'Dock']);
  f.touch('touchstart', 10);
  f.touch('touchmove', 98, true, true);
  f.touch('touchcancel', 98);
  assert.equal(f.label(), null);
  assert.deepEqual(f.actions, ['Archive', 'Dock']);
});

test('1305 a missing Dock, pending write or stale gesture never falls back to Archive', () => {
  for (const reason of ['missing', 'pending', 'trashed']) {
    const f = feedSwipe({ dock: reason !== 'missing' });
    if (reason === 'pending') f.feed.pending.set('a', [{ aside: 9 }]);
    if (reason === 'trashed') f.position.trashed = true;
    f.wheel(-60);
    assert.equal(f.label(), "Can't close this one");
    f.wheel(-28);
    f.feed.swipeAct(f.section, true);
    assert.equal(f.label(), null);
    assert.deepEqual(f.actions, []);
  }
  for (const reason of ['replaced', 'mode', 'pending']) {
    const f = feedSwipe();
    f.wheel(-60);
    if (reason === 'replaced') f.feed.state.sections.clear();
    if (reason === 'mode') f.feed.singleDossierWorkflow = { view: { enabled: true } };
    if (reason === 'pending') f.feed.pending.set('a', [{ aside: 9 }]);
    f.wheel(-28);
    assert.equal(f.label(), null);
    assert.deepEqual(f.actions, []);
  }
});

test('1305 ordinary message swipes still fold and unfold, and left on a saved dossier restores it', () => {
  for (const [x, expected] of [[-90, 'Fold'], [90, 'Unfold']]) {
    const f = feedSwipe({ whole: false });
    f.wheel(x);
    assert.deepEqual(f.actions, [expected]);
  }
  const modified = feedSwipe({ whole: false });
  modified.wheel(-90, true);
  assert.deepEqual(modified.actions, []);
  for (const [options, dx] of [[{ whole: false }, -50], [{ below: true }, 50]]) {
    const partial = feedSwipe(options);
    partial.wheel(dx);
    partial.wheel(dx, true);
    assert.deepEqual(partial.actions, []);
  }
  const saved = feedSwipe({ below: true });
  saved.wheel(90);
  assert.deepEqual(saved.actions, ['Restore']);
});

test('1305 a starred reply split away during the pull cannot trash the old dossier', () => {
  const f = feedSwipe({ whole: false, starred: true });
  const source = f.gesture.item = { id: 'reply', reply_to: 'a', stack_position: f.position };
  const [stack] = f.feed.state.stacks;
  stack.replies.push(source);
  f.wheel(-52, true, true);
  assert.equal(f.label(), 'Trash');
  f.feed.state.stacks = [{ ...stack, replies: [] }];
  f.wheel(-34, true, true);
  assert.deepEqual(f.actions, []);
  assert.equal(f.label(), null);
});
