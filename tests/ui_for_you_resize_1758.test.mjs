import assert from 'node:assert/strict';
import test from 'node:test';
import { FloatingWindow } from '../web/floating-window.mjs';
import { ForYouWindow } from '../web/for-you-window.mjs';
import { miniDocument } from './fixtures/mini_dom.mjs';

function windowAt({ y = 584, height = 300, rowHeight = 126, scoped = false, storage = new Map() } = {}) {
  const doc = miniDocument(), layer = doc.byId('layer');
  layer.ownerDocument = doc;
  const saved = [];
  const win = doc.defaultView = { innerHeight: 900, innerWidth: 1280,
    localStorage: {
      setItem: (name, value) => { saved.push([name, value]); storage.set(name, value); },
      getItem: name => storage.get(name) ?? null,
      removeItem: name => storage.delete(name),
    } };
  const list = doc.createElement('div');
  const row = doc.createElement('div');
  row.className = 'for-you-list-row';
  row.getBoundingClientRect = () => ({ height: rowHeight, bottom: 30 + rowHeight - frame.body.scrollTop });
  list.append(row);
  const window = Object.assign(Object.create(ForYouWindow.prototype), {
    doc, win, list, heightKey: 'device', windowHeight: height,
  });
  const frame = window.frame = new FloatingWindow({
    layer, label: 'For you', saved: { y, height, x: 30, width: 344 },
    margin: 12, topMargin: 4, minimumHeight: () => scoped ? 220 : 0,
    changed: () => frame.place({ height: frame.resizing ? frame.state.height : window.windowHeight }),
  });
  frame.panel.style = {};
  frame.header.offsetHeight = 42;
  frame.footer.hidden = true;
  frame.body.append(list);
  frame.body.scrollTop = 70;
  frame.body.getBoundingClientRect = () => ({ top: 30 });
  window.addTopGrip(frame);
  const grip = frame.topGrip;
  grip.offsetHeight = 12;
  frame.place();
  const key = key => grip.listeners.keydown({ key, preventDefault() {}, stopPropagation() {} });
  return { frame, grip, key, saved, win, window };
}

test('desktop For you exposes the full height range and keeps its bottom fixed through repeated key steps', () => {
  const { frame, grip, key, saved } = windowAt();
  assert.equal(grip.getAttribute('aria-valuemin'), '182');
  assert.equal(grip.getAttribute('aria-valuemax'), '884');
  for (const height of [324, 348]) {
    key('ArrowUp');
    assert.equal(frame.state.height, height);
    assert.equal(frame.state.y + height, 884);
    assert.equal(grip.getAttribute('aria-valuenow'), String(height));
    assert.deepEqual(saved.at(-1), ['device', String(height)]);
  }
  for (let i = 0; i < 10; i++) key('ArrowDown');
  assert.equal(frame.state.height, 182);
  assert.equal(frame.body.scrollTop, 70);
  assert.equal(saved.length, 9, 'bounded steps do not resave');
});

test('a floating For you restores its last height and keeps the scope controls usable', () => {
  const { frame, grip, key } = windowAt({ y: 120, rowHeight: 70, scoped: true });
  for (let i = 0; i < 2; i++) {
    grip.listeners.dblclick();
    assert.equal(frame.state.height, 420);
    assert.equal(frame.state.y, 0);
    grip.listeners.dblclick();
    assert.equal(frame.state.height, 300);
    assert.equal(frame.state.y, 120);
  }
  for (let i = 0; i < 8; i++) key('ArrowDown');
  assert.equal(frame.state.height, 220);
});

test('an oversized first Ask still scrolls and device storage refusal keeps the current height in memory', () => {
  const { frame, key, win } = windowAt({ height: 324, y: 200, rowHeight: 900 });
  win.localStorage.setItem = () => { throw Error('unavailable'); };
  key('ArrowDown');
  key('ArrowDown');
  assert.equal(frame.state.height, 300);
  assert.equal(frame.state.y, 224);
  key('ArrowUp');
  assert.equal(frame.state.height, 324);
});

test('resizing a narrow pinned window keeps its chosen side of the composer', () => {
  const { window, frame, key } = windowAt({ height: 300, y: 584 });
  window.docked = true;
  // A 300 px panel opens below this composer. At 276 px it could fit above it.
  window.dock = { right: 1088, bottom: 888, composerTop: 300, composerBottom: 390 };
  frame.dockedPosition = (width, height) => window.dockPosition(width, height);
  key('ArrowDown');
  assert.equal(frame.state.height, 276);
  assert.equal(frame.state.y + 4 + frame.state.height, 888);
  key('ArrowUp');
  assert.equal(frame.state.y, 584);
});

test('a short height from the corner grip never grows on a downward key step', () => {
  const { frame, key, saved } = windowAt({ height: 64 });
  key('ArrowDown');
  assert.equal(frame.state.height, 64);
  assert.deepEqual(saved, []);
  key('ArrowUp');
  assert.equal(frame.state.height, 88);
});

test('a row taller than the opening body fits at the lower stop without losing a compact restore size', () => {
  const { frame, key, grip } = windowAt({ rowHeight: 255 });
  grip.listeners.dblclick();
  assert.equal(frame.state.height, 884);
  grip.listeners.dblclick();
  assert.equal(frame.state.height, 300);
  key('ArrowUp');
  key('ArrowDown');
  assert.equal(frame.state.height, 311);
  assert.equal(frame.state.y + frame.state.height, 884);
});

test('a reload while full keeps the last chosen height until either grip sets a new one', () => {
  const storage = new Map();
  const original = windowAt({ height: 450, y: 434, storage });
  original.grip.listeners.dblclick();
  const { frame, grip, window } = windowAt({ y: 0, storage });
  window.loadHeight();
  frame.place({ height: window.windowHeight });
  assert.equal(frame.state.height, 884);
  grip.listeners.dblclick();
  assert.equal(frame.state.height, 450);
  assert.equal(frame.state.y, 434);
  assert.equal(storage.has('device:restore'), false);
  grip.listeners.dblclick();
  window.saveHeight(380);
  window.loadHeight();
  assert.equal(window.windowHeight, 380);
  assert.equal(window.restoreHeight, null);
});

test('a floating row fitting exactly against the top edge cannot be clipped by ArrowDown', () => {
  const { frame, grip, key } = windowAt({ y: 0, height: 310, rowHeight: 254 });
  assert.equal(grip.getAttribute('aria-valuemin'), '310');
  key('ArrowDown');
  assert.equal(frame.state.height, 310);
  grip.listeners.dblclick();
  assert.equal(frame.state.height, 310);
  assert.equal(frame.state.y, 0);
});

// The bottom offset includes headings and other content before the row.
// A collapsed section has no layout box, even when its rows stay mounted.
function addSection({ window, frame }, className, bottom) {
  const group = window.doc.createElement('div');
  const row = window.doc.createElement('div');
  row.className = className;
  row.getBoundingClientRect = () => group.hidden ? { height: 0, bottom: 0 } :
    { height: 70, bottom: 30 + bottom - frame.body.scrollTop };
  group.append(row);
  frame.body.append(group);
  return group;
}

test('an answer-only outcome keeps the heading and the complete first answer above the footer', () => {
  const view = windowAt({ height: 420, y: 464 });
  view.window.list.replaceChildren();
  addSection(view, 'for-you-answer', 264);
  addSection(view, 'for-you-answer', 400);
  for (let i = 0; i < 6; i++) view.key('ArrowDown');
  assert.equal(view.frame.state.height, 320);
  assert.equal(view.frame.state.y, 564);
});

test('expanded Coming up counts its first row and ignores folded rows in other groups', () => {
  const view = windowAt();
  view.window.list.replaceChildren();
  addSection(view, 'for-you-answer', 95).hidden = true;
  const timers = addSection(view, 'snoozed-row', 178);
  for (let i = 0; i < 4; i++) view.key('ArrowDown');
  assert.equal(view.frame.state.height, 234);
  timers.hidden = true;
  view.key('ArrowDown');
  assert.equal(view.frame.state.height, 210);
});

test('a folded schedule summary remains visible when every wait is hidden', () => {
  const view = windowAt();
  view.window.list.children[0].setAttribute('hidden', '');
  addSection(view, 'for-you-schedule-summary', 75);
  for (let i = 0; i < 10; i++) view.key('ArrowDown');
  assert.equal(view.frame.state.height, 131);
});
