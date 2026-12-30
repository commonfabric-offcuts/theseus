import assert from 'node:assert/strict';
import test from 'node:test';
import { placeReading, readingDestination, readingLine, savedReading, trackReading } from '../web/reading-place.mjs';

const key = digit => 'm-' + String(digit).repeat(32);
const scope = { instance: 'home', actor: 'reader', topic: 'trail', single: false };
const ref = { ...scope, root: key(1), id: key(2), text: 19, offset: 333.75, followLatest: false,
  after: [key(3), key(4)], before: [key(5), key(6)], adjacent: [key(7), key(8)] };
const item = (id, fields) => ({ id, topic_id: scope.topic, stack_position: { root_id: ref.root }, ...fields });

test('2148 only a bounded reference for this reader, topic and view can return', () => {
  for (const followLatest of [true, false]) {
    const aimReading = { ...ref, followLatest };
    assert.deepEqual(savedReading({ aimReading }, scope), aimReading);
  }
  for (const patch of [{ actor: 'other' }, { instance: 'other' }, { topic: 'other' }, { single: true },
    { text: -1 }, { offset: Infinity }, { id: 'untrusted' }, { after: [key(1), key(2), key(3)] },
    { before: ['*'] }, { adjacent: null }, { followLatest: 1 }])
    assert.equal(savedReading({ aimReading: { ...ref, ...patch } }, scope), null);
});

test('2148 history keeps unrelated state and a late outgoing save cannot overwrite the incoming entry', () => {
  const listeners = new Map(), writes = [];
  const history = { state: { aimPlace: 3, aimTopicClose: 'from' },
    replaceState(state) { this.state = state; writes.push(state); } };
  let pending;
  const win = { history, addEventListener: (type, callback) => listeners.set(type, callback),
    removeEventListener: type => listeners.delete(type), setTimeout: fn => pending = fn, clearTimeout() { pending = null; } };
  const scrolled = trackReading(win, () => ref);
  assert.equal(scrolled(), false);
  listeners.get('scroll')();
  assert.equal(scrolled(), true);
  listeners.get('scroll')();
  listeners.get('pointerdown')();
  assert.deepEqual(writes, [{ aimPlace: 3, aimTopicClose: 'from', aimReading: ref }]);
  listeners.get('scroll')();
  listeners.get('pointerdown')({ target: { closest: () => true } });
  assert.equal(pending, null);
  listeners.get('scroll')();
  history.state = { aimPlace: 4 };
  pending();
  listeners.get('pagehide')();
  assert.equal(writes.length, 1);
  assert.deepEqual(history.state, { aimPlace: 4 });
});

function fixture(rows = [], roots = [ref.root]) {
  const items = new Map(rows.map(row => [row.id, row]));
  const reads = [];
  return { items, reads, current: () => true, section: root => roots.includes(root),
    lookup: id => items.get(id), load: async (root, id) => reads.push({ root, id }) };
}

test('2148 a missing message uses a bounded page, even when its root is resident', async () => {
  for (const resident of [false, true]) {
    const roots = resident ? [ref.root] : [], f = fixture([], roots);
    f.load = async (root, id) => {
      f.reads.push({ root, id });
      if (!id) roots.push(root);
      else f.items.set(id, item(id));
    };
    assert.deepEqual(await readingDestination(ref, f), { root: ref.root, id: ref.id });
    assert.deepEqual(f.reads.map(read => read.id), resident ? [ref.id] : [undefined, ref.id]);
  }
});

test('2148 press, scroll or jump during a read ends the restore before fallback or placement', async () => {
  for (const roots of [[], [ref.root]]) {
    const f = fixture([], roots);
    let current = true;
    f.current = () => current;
    f.load = async (root, id) => {
      f.reads.push({ root, id });
      await Promise.resolve();
      f.items.set(ref.id, item(ref.id));
    };
    const pending = readingDestination(ref, f);
    current = false;
    assert.equal(await pending, null);
    assert.equal(f.reads.length, 1);
  }
});

test('2148 removal follows saved order, never another dossier or an ambiguous waiting identity', async () => {
  const rows = [item(ref.id, { removal: {} }), item(key(3), { withheld: true }),
    item(key(4)), item(key(5)), item(key(6), { topic_id: 'other' })];
  const f = fixture(rows);
  assert.equal((await readingDestination(ref, f)).id, key(4));
  f.items.get(key(4)).stack_position.root_id = key(9);
  assert.equal((await readingDestination(ref, f)).id, key(5));
  f.items.get(key(5)).withdrawal = {};
  assert.deepEqual(await readingDestination(ref, f), { root: ref.root });
  assert.deepEqual(await readingDestination(ref, fixture([], ref.adjacent)), { root: key(7) });
  assert.deepEqual(await readingDestination(ref, fixture([], [key(8)])), { root: key(8) });
  assert.equal(await readingDestination(ref, fixture([], [])), null);
});

test('2148 a folded target uses its heading without reopening the card or focusing it', async () => {
  const f = fixture([item(ref.id), item(key(3))]);
  const target = await readingDestination(ref, f);
  const heading = { getClientRects: () => [{}], getBoundingClientRect: () => ({ height: 32, top: 744 }) };
  const card = { dataset: { id: ref.id }, closest: () => section, getClientRects: () => [] };
  const section = { querySelectorAll: () => [card], querySelector: () => heading };
  assert.deepEqual(readingLine(section, ref, target.id, 48, 900), { anchor: heading, top: ref.offset });
  assert.equal(readingLine(section, { ...ref, offset: -60 }, target.id, 48, 900).top, 48);
  assert.equal(f.reads.length, 0);
});

test('2148 a new scroll in a different tab entry belongs to that entry', () => {
  const listeners = new Map();
  const history = { state: { aimPlace: 1 }, replaceState(next) { this.state = next; } };
  const win = { history, addEventListener: (type, callback) => listeners.set(type, callback),
    removeEventListener: type => listeners.delete(type), setTimeout: () => 1, clearTimeout() {} };
  trackReading(win, () => ref);
  history.state = { aimPlace: 3 };
  listeners.get('scroll')();
  listeners.get('pagehide')();
  assert.deepEqual(history.state, { aimPlace: 3, aimReading: ref });
});

test('2148 a visible folded summary stays closed and yields to the heading', () => {
  const box = { getClientRects: () => [{}], getBoundingClientRect: () => ({ top: 180, height: 48 }) };
  const card = { ...box, dataset: { id: ref.id, folded: 'true' }, closest: () => section };
  const section = { querySelectorAll: () => [card], querySelector: () => box };
  assert.equal(readingLine(section, ref, ref.id, 60, 900).anchor, box);
  assert.equal(card.dataset.folded, 'true');
});

function tab() {
  const win = Object.assign(new EventTarget(), {
    document: Object.assign(new EventTarget(), { visibilityState: 'hidden' }),
  });
  const show = () => {
    win.document.visibilityState = 'visible';
    win.document.dispatchEvent(new Event('visibilitychange'));
  };
  return { win, show };
}

test('2148 a delayed return can land only once in a visible tab, including a second hide during layout', async () => {
  const { win, show } = tab();
  let prepares = 0, lands = 0;
  const pending = placeReading(win, () => true, () => {
    if (++prepares === 1) {
      win.document.visibilityState = 'hidden';
      setImmediate(show);
    }
  }, () => {
    assert.equal(win.document.visibilityState, 'visible');
    lands++;
  });
  assert.equal(prepares, 0);
  show();
  await pending;
  show();
  assert.equal(prepares, 2);
  assert.equal(lands, 1);
});

test('2148 changing entry, new intent and page exit cancel a hidden or not yet measured return', async () => {
  for (const action of ['entry', 'press', 'pagehide', 'layout']) {
    const { win, show } = tab();
    let entry = 3, gesture = 0;
    const pending = placeReading(win, () => entry === 3 && gesture === 0, () => {
      assert.equal(action, 'layout');
      gesture++;
    }, () => assert.fail('obsolete landing'));
    if (action === 'entry') entry++;
    if (action === 'press') gesture++;
    if (action === 'pagehide') win.dispatchEvent(new Event('pagehide'));
    show();
    await pending;
  }
});
