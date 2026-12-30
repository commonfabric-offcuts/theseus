import assert from 'node:assert/strict';
import test from 'node:test';
import { continuingWheelSwipe, finishRailWheel, touchSwipe, wheelSwipe } from '../web/message-fold-swipe.mjs';
import { OpenDossiers } from '../web/open-dossiers.mjs';
import { StackFeed } from '../web/stack-feed.mjs';
import { stackState } from '../web/reply-stacks.mjs';

function surfaces() {
  const doc = Object.assign(new EventTarget(), { getSelection: () => null });
  const calls = [], prepared = [];
  const surface = name => {
    const node = Object.assign(new EventTarget(), { ownerDocument: doc });
    const prepare = () => { prepared.push(name); return () => calls.push(name); };
    touchSwipe(node, prepare);
    node.addEventListener('wheel', event => wheelSwipe(node, event, prepare, x => x < 0,
      { strictVertical: true, release: name === 'Dock' }));
    return node;
  };
  function send(node, type, timeStamp, data) {
    const event = Object.assign(new Event(type, { cancelable: true }), data);
    Object.defineProperty(event, 'timeStamp', { value: timeStamp });
    doc.dispatchEvent(event);
    if (node) node.dispatchEvent(event);
    return event.defaultPrevented;
  }
  const wheel = (node, at, deltaX = -90, deltaY = 0, keys = {}) =>
    send(node, 'wheel', at, { deltaX, deltaY, ...keys });
  const touch = (node, type, at, x, y = 0) => {
    const points = [{ identifier: 1, clientX: x, clientY: y }];
    return send(node, type, at, { touches: type === 'touchend' ? [] : points, changedTouches: points });
  };
  return { doc, calls, prepared, send, wheel, touch, feed: surface('Feed'), dock: surface('Dock'), reader: surface('Reader') };
}

test('1334 a committed swipe owns a continuous tail across surfaces, modifiers and input types', () => {
  const { doc, calls, prepared, wheel, touch, feed, reader, dock } = surfaces();
  assert.equal(wheel(feed, 10), true);
  assert.equal(continuingWheelSwipe(doc, { timeStamp: 409, metaKey: true }), true);
  assert.equal(wheel(null, 409, -9, 0, { ctrlKey: true }), true);
  assert.equal(wheel(dock, 808, -120, 0, { metaKey: true }), true);
  assert.equal(wheel(reader, 1207, 0, 50), false, 'vertical scrolling is native and extends the tail');
  touch(dock, 'touchstart', 1606, 0);
  assert.equal(touch(dock, 'touchmove', 2005, 90), true);
  assert.equal(touch(dock, 'touchend', 2404, 100), true);
  assert.equal(wheel(reader, 2803), true);
  assert.deepEqual(prepared, ['Feed']);
  assert.deepEqual(calls, ['Feed']);
  assert.equal(continuingWheelSwipe(doc, { timeStamp: 3203 }), false);
  wheel(dock, 3203);
  assert.equal(finishRailWheel(dock), true);
  wheel(feed, 3602);
  wheel(reader, 4002);
  assert.deepEqual(calls, ['Feed', 'Dock', 'Reader']);
});

test('1334 touch release consumes the document, without blocking taps, scrolling or a fresh gesture', () => {
  const { calls, prepared, wheel, touch, reader, dock, feed } = surfaces();
  touch(reader, 'touchstart', 0, 0);
  assert.equal(touch(reader, 'touchend', 20, 85), true);
  assert.equal(wheel(dock, 419), true);
  touch(feed, 'touchstart', 818, 5);
  assert.equal(touch(feed, 'touchend', 830, 5), false);
  touch(feed, 'touchstart', 1000, 5);
  assert.equal(touch(feed, 'touchmove', 1050, 10, 120), false);
  assert.equal(touch(feed, 'touchend', 1070, 10, 120), false);
  touch(dock, 'touchstart', 1469, 0);
  assert.equal(touch(dock, 'touchend', 2000, 100), true, 'a long hold cannot arm a blocked finger');
  assert.deepEqual(prepared, ['Reader']);
  touch(feed, 'touchstart', 2400, 0);
  touch(feed, 'touchend', 2450, 100);
  assert.deepEqual(calls, ['Reader', 'Feed']);
});

test('1334 an unfinished pull stays refused across surfaces until 250 ms idle', () => {
  const { calls, wheel, feed, dock, reader } = surfaces();
  wheel(feed, 0, -42);
  assert.equal(wheel(feed, 30, 0, 5), false);
  wheel(reader, 279);
  wheel(dock, 528);
  assert.deepEqual(calls, []);
  wheel(feed, 778);
  assert.deepEqual(calls, ['Feed']);
});

for (const input of ['wheel', 'touch']) test(`1334 Dock folder drift respects the pause after a ${input} fold`, () => {
  const { doc, calls, send, touch, wheel, feed } = surfaces();
  const row = {
    isConnected: true, closest: () => row, getAttribute: () => 'false', getClientRects: () => [1],
    getBoundingClientRect: () => ({ left: 0, top: 0 }), setPointerCapture() {}, hasPointerCapture: () => false,
  };
  const box = Object.assign(new EventTarget(), { ownerDocument: doc, closest: () => row });
  doc.elementFromPoint = () => null; // Left of the Dock, no join target.
  const dock = Object.assign(Object.create(OpenDossiers.prototype), {
    doc, win: doc, popup: { contains: () => false }, readCurrent: () => true, editorsOwnInput: () => false,
    prepareJoin() {}, mayMove: () => true, rowProjection: () => ({ kept: true }),
    land: async () => calls.push('restore'), leftSwipe: () => () => calls.push('swipe'),
  });
  dock.listenForSwipe(box);
  doc.addEventListener('pointermove', e => dock.movePointerSwipe(e));
  doc.addEventListener('pointerup', e => dock.endPointerSwipe(e));
  function drift(start) {
    const pointer = (type, dt, x, y) => send(box, type, start + dt, {
      pointerType: 'touch', isPrimary: true, pointerId: 1, button: 0, clientX: x, clientY: y,
    });
    pointer('pointerdown', 0, 100, 0);
    touch(box, 'touchstart', start, 100);
    const armed = Boolean(dock.pointerSwipe);
    pointer('pointermove', 20, 100, 10);
    touch(box, 'touchmove', start + 20, 100, 10);
    pointer('pointermove', 40, 4, 10);
    touch(box, 'touchmove', start + 40, 4, 10);
    pointer('pointerup', 60, 4, 10);
    touch(box, 'touchend', start + 60, 4, 10);
    return armed;
  }
  if (input === 'wheel') wheel(feed, 100);
  else {
    touch(feed, 'touchstart', 10, 0);
    touch(feed, 'touchend', 100, 96);
  }
  const armed = drift(200);
  assert.deepEqual(calls, ['Feed']);
  assert.equal(armed, false);
  assert.equal(drift(660), true, 'fresh folder drag after 400 ms of quiet');
  assert.deepEqual(calls, ['Feed', 'restore']);
  wheel(feed, 1119); // 399 ms after the pointer restore.
  assert.deepEqual(calls, ['Feed', 'restore']);
  wheel(feed, 1519);
  assert.deepEqual(calls, ['Feed', 'restore', 'Feed']);
});

function stack() {
  const list = new EventTarget();
  const element = (name, parentElement, dataset = {}) => ({
    nodeType: 1, dataset, parentElement, classList: { contains: token => token === name },
    closest(selector) {
      return selector.split(',').includes('.' + name) ? this : this.parentElement?.closest?.(selector);
    },
  });
  const section = element('reply-stack', list, { stack: 'root' });
  const replies = element('stack-replies', section);
  const root = element('message-card', section, { id: 'root' });
  const reply = element('message-card', replies, { id: 'reply' });
  const body = element('message-preview', reply);
  const state = stackState(list);
  state.stacks.push({ id: 'root', head: root.dataset, replies: [reply.dataset] });
  state.sections.set('root', section);
  const feed = Object.assign(Object.create(StackFeed.prototype), {
    list, entryFor: () => root, messages: () => new Map([['root', root.dataset], ['reply', reply.dataset]]),
  });
  return { element, section, replies, feed, body };
}

test('1334 reply gaps and fold slots are never dossier handles, while real cards and chrome stay distinct', () => {
  const { element, section, replies, feed, body } = stack();
  assert.equal(feed.gestureTarget(body).item.id, 'reply');
  assert.equal(feed.gestureTarget(body).whole, false);
  section.querySelector = selector => selector === ':scope > .record-fold-space' ? element('record-fold-space', section) : null;
  assert.equal(feed.gestureTarget(section), null, 'an inert head slot hits its parent section');
  for (const name of ['stack-head', 'stack-toggle', 'dossier-cover'])
    assert.equal(feed.gestureTarget(element(name, section)).whole, true);
  for (const target of [replies, element('record-fold-space', replies), element('stack-record-toggle', section),
    element('stack-earlier', replies)]) assert.equal(feed.gestureTarget(target), null);
});

test('2117 an opted-in starred Chat bubble reaches the fold refusal instead of closing its dossier', () => {
  const { feed, body } = stack();
  const actions = [];
  const dataset = { foldOnSwipe: 'on' };
  Object.assign(feed, {
    doc: { documentElement: { dataset } }, keepArchivedStarred: true,
    actsOf: () => ({ starred: true }),
    refuseFold: (reason, item) => actions.push([reason, item.id]),
  });
  feed.state.stacks[0].head.stack_position = { root_id: 'root', below: false };
  const handlesDossier = () => feed.starredDossierSwipe(feed.gestureTarget(body));
  assert.equal(handlesDossier(), true, 'ordinary starred Cards keep their gesture');
  for (const side of ['own', 'peer', 'outline']) {
    body.parentElement.dataset.chatBubble = side;
    dataset.foldOnSwipe = '';
    assert.equal(handlesDossier(), true, 'Off keeps dossier movement');
    dataset.foldOnSwipe = 'on';
    assert.equal(handlesDossier(), false);
    feed.swipeAct(body, true, false, feed.gestureTarget(body));
    assert.deepEqual(actions.splice(0), [['Starred messages stay in view; unstar it to fold.', 'reply']]);
  }
});

test('1334 a message element moved into the header or detached during a pull cannot move the dossier', () => {
  const { element, section, feed, body } = stack();
  const started = feed.gestureTarget(body);
  const calls = [];
  feed.keepDossier = () => calls.push('Dock');
  feed.setFold = () => calls.push('Fold');
  feed.refuseFold = () => calls.push('Notice');
  body.parentElement = element('stack-head', section);
  feed.swipeAct(body, true, false, started);
  body.parentElement = null;
  feed.swipeAct(body, true, false, started);
  assert.deepEqual(calls, []);
});
