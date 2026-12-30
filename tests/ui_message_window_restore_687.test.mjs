import assert from 'node:assert/strict';
import test from 'node:test';
import { MessageWindows } from '../web/message-windows.mjs';

const record = (id, dossier = id, fields = {}) => ({ id, dossier, x: 30, y: 80, width: 380, ...fields });

function surface(overrides = {}) {
  const messages = new Map(), opened = [];
  const view = Object.assign(Object.create(MessageWindows.prototype), {
    topicId: 'topic',
    desktop: { matches: true },
    current: () => true,
    earlier: () => null,
    messages: () => messages,
    windows: new Map(),
    moved: new Map(),
    unrestored: new Map(),
    findCover: () => null,
    open(id, { saved, focus, load }) {
      assert.equal(focus, false);
      assert.equal(load, false);
      opened.push(saved);
      this.unrestored.delete(id);
      return {};
    },
  }, overrides);
  const admit = (id, root = id) => messages.set(id, { id, topic_id: 'topic', stack_position: { root_id: root } });
  return { view, messages, opened, admit };
}

test('2091 an open dossier window repaints the withdrawn opening only for its author', () => {
  const { view, messages } = surface({
    viewer: 'owner', messageStarred: () => false, paintDossierNewest() {}, paintWindowReading() {},
    paintHeader() {}, size() {}, scheduleReading() {},
  });
  const item = { id: 'q', body: 'Track open?', intent: 'ask', author_id: 'owner', stack_position: {} };
  messages.set(item.id, item);
  const panel = { dataset: {}, setAttribute(key, value) { this[key] = value; } };
  const index = { panel, id: item.id, first: true, folded: true, coverReplies: [{}], byline: {}, preview: {},
    body: {}, footer: {}, title: { setAttribute() {} }, star: { setAttribute() {} } };
  const title = () => { view.paint(index); return panel['aria-label']; };
  assert.equal(title(), 'Dossier: Track open?');
  item.withdrawal = { by: 'owner' };
  assert.equal(title(), 'Dossier: Dossier');
  view.viewer = 'other';
  assert.equal(title(), 'Dossier: Track open?');
  item.stack_position.name = { text: 'Track schedule' };
  assert.equal(title(), 'Dossier: Track schedule');
  view.viewer = 'owner';
  assert.equal(title(), 'Dossier: Track schedule');
});

test('Three non-resident window histories start together and restore in saved order', async () => {
  const saved = [record('a'), record('b', 'b', { x: 415, folded: true }), record('c', 'c', { y: 200 })];
  const loads = new Map();
  const { view, opened, admit } = surface({
    async load({ id }) {
      const waiting = Promise.withResolvers();
      loads.set(id, waiting);
      await waiting.promise;
      admit(id);
      return true;
    },
  });
  const restoring = view.restoreSaved(saved);
  assert.deepEqual([...loads.keys()], ['a', 'b', 'c']);
  loads.get('b').resolve();
  loads.get('c').resolve();
  await Promise.resolve();
  assert.deepEqual(opened, []);
  loads.get('a').resolve();
  await restoring;
  assert.deepEqual(opened, saved);
});

test('Missing cards from the same dossier use one named history read', async () => {
  const saved = [record('a', 'root'), record('b', 'root')];
  const loads = [];
  const { view, opened, admit } = surface({
    async load({ dossier, named, namedIds }) {
      assert.equal(named, true);
      assert.deepEqual([...this.pins()].sort(), ['a', 'b', 'root']);
      loads.push({ dossier, namedIds });
      for (const id of namedIds) admit(id, dossier);
    },
  });
  await view.restoreSaved(saved);
  assert.deepEqual(loads, [{ dossier: 'root', namedIds: ['a', 'b'] }]);
  assert.deepEqual(opened, saved);
  assert.deepEqual([...view.pins()], []);
});

test('One missing card in a shared read keeps its saved place and lets the other card open', async () => {
  const saved = [record('missing', 'root'), record('available', 'root')];
  const { view, opened, admit } = surface({
    async load({ id, dossier, namedIds }) {
      if (namedIds || id === 'missing') throw Object.assign(Error('Missing message'), { code: 'NOT_FOUND' });
      admit(id, dossier);
    },
  });
  await view.restoreSaved(saved);
  assert.deepEqual([...view.unrestored.values()], [saved[0]]);
  assert.deepEqual(opened, [saved[1]]);
});

test('A whole-dossier history shares its pages with saved cards and keeps covers in order', async () => {
  const saved = [record('cover', 'cover', { cover: true }), record('root', true, { historyCursor: 10 }),
    record('reply', 'root')];
  let cursor = 30;
  const loads = [];
  const { view, opened, admit } = surface({
    earlier: () => cursor,
    findCover: id => id === 'cover' ? {} : null,
    openCover(sheet, { saved }) { opened.push(saved); return {}; },
    openLoadedDossier(root, { saved }) { opened.push(saved); return {}; },
    async load({ dossier, cursor: before, stopAt, keepPage }) {
      assert.equal(dossier, 'root');
      assert.equal(stopAt, 10);
      assert.equal(keepPage, true);
      assert.ok([...this.pins()].includes('cover'), 'a later page cannot retire a saved cover during restore');
      loads.push(before);
      admit('root');
      admit('reply', 'root');
      cursor -= 10;
      return true;
    },
  });
  await view.restoreSaved(saved);
  assert.deepEqual(loads, [30, 20]);
  assert.deepEqual(opened, saved);
});

test('A restore that loses the topic cannot open a window or replace its saved records', async () => {
  let current = true;
  const pending = Promise.withResolvers();
  const { view, opened, admit } = surface({
    current: () => current,
    async load({ id }) { await pending.promise; admit(id); },
  });
  const restoring = view.restoreSaved([record('a'), record('b')]);
  current = false;
  pending.resolve();
  await restoring;
  assert.deepEqual(opened, []);
  assert.equal(view.unrestored.size, 0);
  assert.deepEqual([...view.pins()], []);
});

test('Earlier restore reads cannot come back after leaving desktop and starting a new restore', async () => {
  const begun = new Map();
  const { view, messages, opened, admit } = surface({
    async load({ id, current }) {
      const gate = Promise.withResolvers();
      begun.set(id, gate);
      await gate.promise;
      if (current()) admit(id);
    },
  });
  const old = view.restoreSaved([record('a'), record('old')]);
  view.desktop.matches = false;
  begun.get('a').resolve();
  await old;
  view.desktop.matches = true;
  const next = view.restoreSaved([record('b')]);
  begun.get('old').resolve();
  begun.get('b').resolve();
  await next;
  assert.equal(messages.has('old'), false);
  assert.deepEqual(opened.map(saved => saved.id), ['b']);
});

function sizedWindow(width, rail, clientWidth = 1440) {
  const { view } = surface({
    win: { innerWidth: 1440 },
    doc: {
      documentElement: { clientWidth },
      getElementById: () => ({ getBoundingClientRect: () => rail }),
    },
    pendingScrollLines: new Set(),
  });
  const panel = { style: { removeProperty() {} } };
  view.size({ width, minWidth: view.minimumWidth(), panel });
  return panel.style.width;
}

test('A full-width phone drawer cannot replace a saved width at the desktop breakpoint', () => {
  assert.equal(sizedWindow(400, { left: 0, width: 1440 }), '400px');
  assert.equal(sizedWindow(1800, { left: 0, width: 1440 }), '1424px');
});

test('A phone drawer inset by a classic scrollbar cannot replace a saved width', () => {
  assert.equal(sizedWindow(400, { left: 0, width: 1423 }, 1423), '400px');
});

test('A phone drawer still reporting the narrow viewport cannot replace a saved width', () => {
  assert.equal(sizedWindow(400, { left: 0, width: 740 }), '400px');
});

test('Right rails keep their measured minimum, with the usual fallback when hidden', () => {
  assert.equal(sizedWindow(300, { left: 1116.8125, width: 323.1875 }), '323.1875px');
  assert.equal(sizedWindow(300, { left: 960, width: 352 }), '352px');
  assert.equal(sizedWindow(200, { left: 0, width: 0 }), '240px');
});

test('Sizing restored windows batches scroll-line reads after placement', () => {
  const events = [], frames = [];
  const view = Object.assign(Object.create(MessageWindows.prototype), {
    win: { innerWidth: 1200, requestAnimationFrame: callback => frames.push(callback) },
    current: () => true,
    pendingScrollLines: new Set(),
    read() { events.push('read shown windows'); },
  });
  const makeWindow = (name, scrollTop) => {
    const panel = {
      style: { setProperty() {}, removeProperty() {} },
      toggleAttribute(attr, shown) { events.push(['paint', name, attr, shown]); },
    };
    const body = {
      parentElement: panel,
      get scrollTop() { events.push(['measure', name]); return scrollTop; },
    };
    return { body, panel, minWidth: 240, width: 380, height: 300, folded: false };
  };
  const first = makeWindow('first', 8), second = makeWindow('second', 0);
  view.size(first);
  view.size(second);
  view.size(first);
  assert.deepEqual(events, []);
  view.scheduleReading();
  assert.equal(frames.length, 1);
  frames[0]();
  assert.deepEqual(events, [
    ['measure', 'first'], ['measure', 'second'],
    ['paint', 'first', 'data-window-scrolled', true],
    ['paint', 'second', 'data-window-scrolled', false],
    'read shown windows',
  ]);
});

// Exercise real opening, clamping and placing with observable panel reads and writes.
function placementSurface(overrides = {}) {
  const events = [];
  const { view, admit } = surface({
    open: MessageWindows.prototype.open,
    doc: { createElement: () => ({}) },
    win: { innerWidth: 1000, innerHeight: 600 },
    layer: { hasAttribute: () => false },
    materialize: () => ({ isConnected: true }),
    moreButton() {}, replyActions: () => ({}),
    panel(id, dossier, saved) {
      return {
        id, key: id, folded: saved?.folded, expandedHeight: saved?.expandedHeight,
        actions: { prepend() {} }, footer: { append() {} },
        panel: {
          getBoundingClientRect() { events.push('box ' + id); return { width: 300, height: 200 }; },
          contains: () => false, style: { setProperty(name, top) { events.push('place ' + id + ' ' + top); } },
        },
        header: { getBoundingClientRect() { events.push('bar ' + id); return { height: 32 }; } },
        title: { focus() { events.push('focus ' + id); } },
      };
    },
    add(index) { this.windows.set(index.id, index); },
    move() {}, paint() {}, sync() {}, save() {}, windowsChanged() {}, load() {},
    front(index) { events.push('front ' + index.id); },
    layout() { events.push('layout'); },
    ...overrides,
  });
  return { view, admit, events };
}

test('Ready saved panels measure together, clamp folded and open positions and arrange the feed once', async () => {
  const { view, admit, events } = placementSurface();
  for (const id of ['a', 'b', 'c']) admit(id);
  await view.restoreSaved([record('a', 'a', { x: -100, y: 700 }),
    record('b', 'b', { folded: true, expandedHeight: 220, x: 1200 }), record('c')]);
  assert.deepEqual(events.filter(e => e.startsWith('front')), ['front a', 'front b', 'front c']);
  assert.deepEqual(events.filter(e => !e.startsWith('front')), [
    'box a', 'box b', 'bar b', 'box c', 'place a 392px', 'place b 268px', 'place c 80px', 'layout',
  ]);
  assert.deepEqual([...view.windows.values()].map(w => [w.x, w.y]), [[8, 392], [692, 80], [30, 80]]);
});

test('A long reply cannot move the saved top of an auto-height window on restore', async () => {
  let stored, height = 180;
  const { view, admit, events } = placementSurface({
    win: { innerHeight: 800, innerWidth: 1000, localStorage: {
      getItem: () => stored, setItem(key, value) { stored = value; },
    } },
    save: MessageWindows.prototype.save,
    add(index) {
      this.windows.set(index.id, index);
      if (index.id === 'root') index.panel.getBoundingClientRect = () => ({ width: 300, height });
    },
    sync() { height = 500; }, // Attaching a direct reply grows the panel.
  });
  admit('root');
  admit('other');
  stored = JSON.stringify({ topic: [record('root', 'root', { y: 500 }), record('other')]
    .map(saved => ({ ...saved, seen: Date.now() })) });
  await view.restore();
  assert.equal(height, 500);
  assert.equal(view.windows.get('root').y, 500);
  assert.equal(JSON.parse(stored).topic[0].y, 500);
  assert.ok(events.includes('place root 500px'));
});

test('A later saved reply raises its owning panel instead of opening a second copy', async () => {
  const { view, admit, events } = placementSurface({
    sync() { this.moved.set('reply', { window: this.windows.get('root') }); },
    raise(id, focus) { events.push(['raise', id, focus]); },
  });
  admit('root');
  admit('reply', 'root');
  view.messages().get('reply').reply_to = 'root';
  await view.restoreSaved([record('root'), record('reply', 'root')]);
  assert.deepEqual([...view.windows.keys()], ['root']);
  assert.deepEqual(events.filter(Array.isArray), [['raise', 'reply', false]]);
});

test('Returning to desktop preserves the feed anchor after each replacement during reflow', async () => {
  const { view, admit, events } = placementSurface({
    savedWindows: () => [record('a'), record('b')],
  });
  admit('a');
  admit('b');
  await view.restore({ resizing: true });
  assert.deepEqual(events, [
    'box a', 'place a 80px', 'layout', 'front a',
    'box b', 'place b 80px', 'layout', 'front b',
  ]);
});

test('A pending read cannot hold ready panels or absorb an interactive open', async () => {
  const waiting = Promise.withResolvers(), visible = Promise.withResolvers();
  const { view, admit, events } = placementSurface({
    load({ id }) { if (id === 'late') return waiting.promise; },
    layout() { events.push('layout'); visible.resolve(); },
    beside: () => ({ x: 10, y: 20 }),
  });
  for (const id of ['a', 'b', 'late', 'user']) admit(id);
  const restore = view.restoreSaved([record('a'), record('b'), record('late')]);
  await visible.promise;
  assert.equal(events.at(-1), 'layout');
  assert.deepEqual([...view.windows.keys()], ['a', 'b']);
  const user = view.open('user', { rect: {}, load: false });
  assert.equal(user.x, 10);
  assert.deepEqual(events.slice(-3), ['layout', 'front user', 'focus user']);
  waiting.resolve();
  await restore;
  assert.deepEqual([...view.windows.keys()], ['a', 'b', 'user', 'late']);
  assert.equal(events.filter(e => e === 'layout').length, 3);
  assert.equal(events.filter(e => e.startsWith('focus')).length, 1);
});

test('A cover and a whole dossier each separate saved message placement groups', async () => {
  const { view, admit, events } = placementSurface({
    findCover: id => id === 'cover' ? {} : null,
    openCover() { events.push('cover'); return {}; },
    openLoadedDossier() { events.push('dossier'); return {}; },
  });
  for (const id of ['a', 'b', 'c', 'root']) admit(id);
  await view.restoreSaved([record('a'), record('cover', 'cover', { cover: true }),
    record('b'), record('root', true), record('c')]);
  assert.deepEqual(events.filter(e => ['cover', 'dossier', 'layout'].includes(e)),
    ['layout', 'cover', 'layout', 'dossier', 'layout']);
});

test('Missing saved siblings do not lose their position or interrupt placement of available cards', async () => {
  const { view, admit, events } = placementSurface({
    async load({ id, namedIds }) {
      if (namedIds || id === 'missing') throw Object.assign(Error('Missing message'), { code: 'NOT_FOUND' });
      admit(id, 'root');
    },
  });
  const missing = record('missing', 'root', { folded: true, x: 430 });
  await view.restoreSaved([record('a', 'root'), missing, record('b', 'root')]);
  assert.deepEqual([...view.unrestored.values()], [missing]);
  assert.deepEqual([...view.windows.keys()], ['a', 'b']);
  assert.equal(events.filter(e => e === 'layout').length, 1);
  assert.equal(view.restorePins, null);
});
