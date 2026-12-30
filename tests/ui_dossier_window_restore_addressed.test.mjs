import assert from 'node:assert/strict';
import test from 'node:test';
import { MessageWindows } from '../web/message-windows.mjs';
import { escapeDocument } from './fixtures/escape_keeps_1172_dom.mjs';

// Exercise real placement decisions, Record, storage and restore with a
// lightweight panel and a named read that can return changed or denied IDs.
const item = (id, seq, fields = {}) => ({
  id, seq, sent_ms: seq, author_id: 'agent', topic_id: 'topic',
  stack_position: { root_id: 'root' }, unread: false, reply_to: 'root', ...fields,
});
const root = item('root', 1, { reply_to: null });
const tell = item('tell', 2, { addressees: ['person'], intent: 'tell' });
const live = { ...tell, id: 'live', seq: 3 };
const later = [item('update1', 4), item('update2', 5)];
function tab(items, storage, read = () => [tell, live]) {
  const doc = escapeDocument(), el = () => doc.createElement('div');
  const feed = el(), sheet = el(), cards = new Map(), messages = new Map(), loads = [];
  doc.body.append(feed, sheet);
  function admit(msg) {
    messages.set(msg.id, msg);
    const card = doc.createElement('article');
    card.className = 'message-card';
    card.setAttribute('data-floating-entry', '');
    card.dataset.id = msg.id;
    cards.set(msg.id, card);
    feed.append(card);
  }
  items.forEach(admit);
  const view = Object.assign(Object.create(MessageWindows.prototype), {
    doc, viewer: 'person', topicId: 'topic', storageKey: 'key', win: { localStorage: storage },
    windows: new Map(), unrestored: new Map(), moved: new Map(), coverTearouts: new Map(),
    desktop: { matches: true }, current: () => true, messages: () => messages,
    entry: id => cards.get(id), materialize: msg => cards.get(msg.id),
    unread: msg => msg.unread, writing: () => false, nameOf: id => id,
    paintThumb() {}, scheduleReading() {}, findCover: () => sheet,
    pendingScrollLines: new Set(), layout() {}, placeReply() {}, returned() {}, windowsChanged() {},
    earlier: () => messages.has(tell.id) ? null : 3,
    async load(args) {
      loads.push(args.namedIds);
      const result = await read(args.namedIds);
      if (!args.current()) return false;
      for (const msg of result) if (args.namedIds.includes(msg.id) && args.windowReply(msg)) admit(msg);
      this.sync();
      return true;
    },
    openCover(sheet, { saved } = {}) {
      const index = { id: 'root', key: 'cover:root', x: 10, y: 10, width: 500, seen: Date.now(),
        controls: el(), panel: el(), line: el(),
        cover: { section: feed, sheet }, body: el(), footer: el(), fresh: el(), title: el() };
      doc.body.append(index.body);
      this.setupDossierRecord(index, saved);
      this.windows.set(index.key, index);
      this.sync();
      return index;
    },
    move(window, msg, entry) {
      this.moved.set(msg.id, { window, entry, line: el(), jump: {}, newLabel: el() });
      window.stream.append(entry);
    },
    paint(index) { this.paintWindowReading(index); },
  });
  const shown = () => view.windows.get('cover:root').stream.children.map(card => card.dataset.id);
  const restore = async () => {
    await view.restore();
    await view.windows.get('cover:root').recovery;
  };
  return { view, admit, loads, sheet, shown, restore };
}
function savedWindow() {
  let data;
  const storage = { getItem: () => data, setItem: (_, value) => { data = value; } };
  const old = tab([root, tell, item('ordinary', 2, { unread: true })], storage);
  old.view.openCover(old.sheet);
  for (const update of [live, ...later]) {
    old.admit(update);
    old.view.sync(new Set([update.id]));
    assert.ok(old.shown().includes('tell'));
  }
  // No manual save, resize or drag after the live Tell.
  return storage;
}

test('two later broadcasts displace both Tells from the preview but not from the restored window', async () => {
  const next = tab([root, ...later], savedWindow());
  await next.restore();
  assert.deepEqual(next.loads, [['tell', 'live']]);
  assert.deepEqual(next.shown(), ['tell', 'live', 'update1', 'update2']);
  assert.ok([...next.view.pins()].includes('live'));
  assert.deepEqual(next.view.savedWindows()[0].addressed, ['tell', 'live']);
});

test('resident replies need no named read', async () => {
  for (const present of [[tell], [tell, live]]) {
    const next = tab([root, ...present, ...later], savedWindow());
    await next.restore();
    assert.deepEqual(next.loads, present.length === 1 ? [['live']] : []);
    assert.ok(next.shown().includes('live'));
  }
});

test('only the still-eligible sibling is shown and remembered after a mixed read', async () => {
  for (const change of [{ addressees: ['someone'] }, { acts: { folded: true } }, { acts: { trashed: true } },
    { withheld: true }, { withdrawal: {} }, { removal: {} }, { stack_position: { root_id: 'elsewhere' } },
    { author_id: 'person' }, { topic_id: 'other' }]) {
    const next = tab([root, ...later], savedWindow(), () => [tell, { ...live, ...change }]);
    await next.restore();
    assert.deepEqual(next.loads, [['tell', 'live']]);
    assert.deepEqual(next.shown(), ['tell', 'update1', 'update2']);
    assert.deepEqual(next.view.savedWindows()[0].addressed, ['tell']);
  }
});

test('a refused ID cannot hide the other Tell or trigger a history read', async () => {
  const next = tab([root, ...later], savedWindow(), ids => {
    if (ids.includes('tell')) throw Object.assign(new Error(), { code: 'NOT_FOUND' });
    return [live];
  });
  await next.restore();
  assert.deepEqual(next.loads, [['tell', 'live'], ['tell'], ['live']]);
  assert.deepEqual(next.shown(), ['live', 'update1', 'update2']);
  assert.deepEqual(next.view.savedWindows()[0].addressed, ['live']);
});

test('the restored panel is usable before recovery and closing it cancels admission', async () => {
  let finish;
  const waiting = new Promise(resolve => { finish = resolve; });
  const next = tab([root, ...later], savedWindow(), () => waiting);
  await next.view.restore();
  const recovery = next.view.windows.get('cover:root').recovery;
  assert.deepEqual(next.shown(), ['update1', 'update2']);
  assert.equal(next.loads.length, 1);
  next.view.close('cover:root');
  assert.equal(next.view.savedWindows().length, 0);
  finish([tell, live]);
  await recovery;
  assert.equal(next.view.messages().has('live'), false);
  assert.equal(next.view.savedWindows().length, 0);
});

test('a transient read failure keeps the IDs but never retries on redraw', async () => {
  const storage = savedWindow();
  const next = tab([root, ...later], storage, () => { throw new Error('offline'); });
  await next.restore();
  next.view.sync();
  assert.deepEqual(next.loads, [['tell', 'live']]);
  const again = tab([root, ...later], storage);
  await again.restore();
  assert.ok(again.shown().includes('live'));
});

test('large saved lists are deduplicated and chunked within the named view limit', async () => {
  const storage = savedWindow(), data = JSON.parse(storage.getItem());
  const ids = Array.from({ length: 205 }, (_, i) => 'reply-' + i);
  data.topic[0].addressed = [null, '', 'root', ...ids, ...ids];
  storage.setItem('key', JSON.stringify(data));
  const next = tab([root, ...later], storage, () => []);
  await next.restore();
  assert.deepEqual(next.loads.flat(), ids);
  assert.equal(next.loads.length, 3);
  assert.ok(next.loads.every(group => group.length <= 100));
});
