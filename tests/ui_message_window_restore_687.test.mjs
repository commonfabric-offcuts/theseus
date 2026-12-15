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
