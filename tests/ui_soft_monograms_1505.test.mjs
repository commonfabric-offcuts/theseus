import test from 'node:test';
import assert from 'node:assert/strict';
import { SoftMonograms, monograms } from '../web/soft-monograms.mjs';
import { OutlineRail, Opened } from '../web/outline-rail.mjs';
import { returnIntent } from '../web/pane-keys.mjs';
import { Element, miniDocument } from './fixtures/mini_dom.mjs';

test('initials use words and graphemes, resolving collisions without adding count badges', () => {
  const names = ['School garden', '  Harbor  cleanup ', 'Hot chocolate', 'Hot chocolate',
    'École', '👩🏽‍🌾 club', 'Camping trip West', 'Camping trip East', '長'.repeat(300)];
  const values = [...monograms(names.map((title, id) => ({ id, title }))).values()];
  assert.equal(values[0], 'SG');
  const mixed = ['Bike', 'Bus', 'Blue igloo'].map((title, id) => ({ title, id }));
  assert.equal(new Set(monograms(mixed).values()).size, 3);
  assert.equal(new Set(values.slice(1, 4)).size, 3);
  for (const duplicate of values.slice(1, 4)) assert.match(duplicate, /^HC[A-Z]$/);
  assert.deepEqual(values.slice(4), ['É', '👩🏽‍🌾C', 'CTW', 'CTE', '長']);
});

function fixture(storage = null) {
  const doc = miniDocument();
  doc.defaultView = { ResizeObserver: class { observe() {} disconnect() {} } };
  class Node extends Element {
    get firstChild() { return this.children[0]; }
    get nextElementSibling() { return this.parent.children[this.parent.children.indexOf(this) + 1]; }
    get previousElementSibling() { return this.parent.children[this.parent.children.indexOf(this) - 1]; }
    before(el) { this.parent.insertBefore(el, this); }
  }
  doc.createElement = tag => new Node(tag, doc);
  const rail = doc.createElement('nav'), host = doc.createElement('section'), list = doc.createElement('ul');
  rail.className = 'rail';
  rail.append(host);
  host.append(list);
  host.style = { removeProperty() {} };
  const items = [{ id: 'a', title: 'School garden' }, { id: 'b', title: 'Blue sky' }, { id: 'c', title: 'Long ' + 'x'.repeat(295) }];
  const outcomes = new Map(items.map(({ id }) => [id, { id, li: doc.createElement('li'),
    topics: Object.assign(doc.createElement('div'), { id: 'topics-' + id }) }]));
  outcomes.get('b').li.dataset.color = 'blue';
  const outline = Object.assign(Object.create(OutlineRail.prototype), {
    doc, list, host, outcomes, storage, bootstrap: { instance_id: 'i', actor: 'tony' }, handles: { workspaceId: 'a' }, opened: new Opened(), filter: null,
    setFilter(filter) { this.filter = filter; this.paint(); },
    paint() { this.single.prepare(items); this.single.paint(items); },
    loadTopics() {}, refreshFolders() {},
  });
  outline.opened.set('a', true);
  outline.opened.set('c', true);
  const strip = outline.single = new SoftMonograms(outline);
  outline.paint();
  return { doc, outline, items, strip, outcomes };
}

test('arrows move focus alone, presses swap the tree and navigation selects the destination without changing Off folds', async () => {
  const { doc, outline, strip } = fixture();
  const [a, b] = strip.strip.children;
  assert.equal(strip.id, 'a');
  const move = (target, key) => strip.strip.onkeydown({ target, key, preventDefault() {}, stopPropagation() {} });
  move(a, 'ArrowDown');
  assert.equal(doc.activeElement, b);
  assert.equal(strip.id, 'a');
  move(b, 'ArrowUp');
  assert.equal(doc.activeElement, a);
  b.onclick();
  await Promise.resolve();
  assert.equal(b.getAttribute('aria-pressed'), 'true');
  assert.equal(a.getAttribute('aria-pressed'), 'false');
  outline.setAll(true);
  outline.setOpen(outline.outcomes.get('b'), false);
  assert.equal(outline.isOpen('b'), true);
  assert.equal(outline.isOpen('c'), false);
  outline.handles.workspaceId = 'c';
  strip.arrive();
  outline.paint();
  assert.equal(strip.id, 'c');
  assert.deepEqual([...strip.open], ['b', 'c']);
  strip.dispose();
  outline.single = null;
  assert.deepEqual([...outline.opened.marks], [['a', true], ['c', true]]);
  assert.equal(outline.host.querySelector('.ol-strip'), null);
});

test('live counts, labels, colour and ordering update in place and do not move the open tree', () => {
  const { doc, outline, items, strip } = fixture();
  const [a, b, c] = strip.strip.children;
  assert.equal(b.dataset.color, 'blue');
  b.focus();
  strip.counts(items[0], 7, 3);
  strip.counts(items[1], 3, 0);
  assert.equal(a.dataset.dot, undefined);
  assert.equal(b.dataset.dot, 'new');
  strip.counts(items[1], 3, 1);
  assert.equal(b.dataset.dot, 'waiting');
  assert.equal(b.getAttribute('aria-label'), 'Blue sky · 3 new · 1 waiting on you');
  assert.equal(b.text, 'BS');
  strip.counts(items[2], 0, 0);
  assert.equal(c.getAttribute('aria-label'), items[2].title);
  items.reverse();
  outline.paint();
  assert.equal(strip.strip.children[0], c);
  assert.equal(doc.activeElement, b);
  assert.equal(strip.id, 'a');
  strip.counts(items[1], 0, 0);
  assert.equal(b.dataset.dot, undefined);
  items.pop();
  outline.paint();
  assert.equal(strip.strip.children.length, 2);
  assert.equal(strip.id, 'c');
});

test('returning to a tree restores its own scroll position, including zero', () => {
  const { outline, outcomes, strip } = fixture();
  const a = outcomes.get('a').topics, b = outcomes.get('b').topics;
  Object.assign(a, { clientHeight: 300, scrollTop: 125 });
  Object.assign(b, { clientHeight: 300, scrollTop: 0 });
  for (const [id, expected] of [['b', 0], ['a', 125], ['b', 0]]) {
    outline.pressMonogram(id, 'only');
    strip.revealTile = false;
    strip.restore();
    assert.equal(outcomes.get(id).topics.scrollTop, expected);
    (id === 'a' ? b : a).scrollTop = 0;
  }
});

test('Return on a visible monogram belongs to its button after a pointer press, even without a focus ring', () => {
  const target = {
    isConnected: true, closest: () => null, matches: query => query.split(', ').includes('.ol-tile'),
    getClientRects: () => [{}], getBoundingClientRect: () => ({ left: 6, top: 30, right: 34, bottom: 58 }),
  };
  const doc = { activeElement: target, querySelector: () => null,
    defaultView: { innerWidth: 390, innerHeight: 844, getComputedStyle: () => ({ opacity: '1' }) } };
  assert.equal(returnIntent({ key: 'Enter', target }, doc, { contains: () => false }, undefined, false), null);
});

test('a direct link wins when its outcome was missing from the restored list', () => {
  const { outline, items, strip } = fixture();
  outline.restored = true;
  outline.handles.workspaceId = 'c';
  strip.arrive();
  strip.prepare(items.slice(0, 2));
  assert.equal(strip.id, 'a');
  outline.listRead = true;
  strip.prepare(items);
  assert.equal(strip.id, 'c');
});

test('press, toggle, reverse range and plain press use outline order and cannot close the last tree', () => {
  const { outline, strip, items } = fixture();
  const [a, b, c] = strip.strip.children;
  const reads = [];
  outline.loadTopics = row => reads.push(row.id);
  a.onclick({ metaKey: true });
  assert.deepEqual([...strip.open], ['a']);
  c.onclick({ metaKey: true });
  assert.deepEqual([...strip.open], ['a', 'c']);
  assert.equal(Object.hasOwn(outline.list.attributes, 'data-stacked'), true);
  strip.counts(items[0], 5, 1);
  assert.equal(a.dataset.dot, undefined);
  a.onclick({ shiftKey: true });
  assert.deepEqual([...strip.open], ['a', 'b', 'c']);
  assert.deepEqual(reads, ['c', 'b']);
  b.onclick({ metaKey: true });
  assert.deepEqual([...strip.open], ['a', 'c']);
  assert.equal(b.getAttribute('aria-pressed'), 'false');
  b.onclick({ shiftKey: true });
  assert.deepEqual([...strip.open], ['a', 'b', 'c']);
  a.onclick();
  assert.deepEqual([...strip.open], ['a']);
  assert.equal(Object.hasOwn(outline.list.attributes, 'data-stacked'), false);
  assert.equal(a.getAttribute('aria-current'), null);
});

test('saved sets survive filtered paints, unavailable storage and external arrivals independently of normal folds', () => {
  const store = new Map();
  const storage = { getItem: key => store.get(key), setItem: (key, value) => store.set(key, value) };
  const { strip, items } = fixture(storage);
  strip.strip.children[2].onclick({ metaKey: true });
  strip.prepare(items.slice(1, 2));
  assert.deepEqual([...strip.open], ['b']);
  strip.prepare(items);
  assert.deepEqual([...strip.open], ['a', 'c']);
  const restored = fixture(storage);
  assert.deepEqual([...restored.strip.open], ['a', 'c']);
  restored.outline.handles.workspaceId = 'b';
  restored.strip.arrive();
  restored.outline.paint();
  assert.deepEqual([...restored.strip.open], ['a', 'b', 'c']);
  assert.deepEqual([...store.keys()], ['aim-next.monograms.["i","tony"]']);
  const fail = () => { throw Error('Storage blocked'); };
  const local = fixture({ getItem: fail, setItem: fail }).strip;
  local.strip.children[1].onclick({ metaKey: true });
  assert.deepEqual([...local.open], ['a', 'b']);
});

test('keyboard reveal clears a filter without replacing the selection or range anchor', () => {
  const { outline, strip, items, outcomes } = fixture();
  strip.strip.children[0].onclick();
  outline.filter = 'waiting';
  strip.prepare(items.slice(0, 1));
  outline.setOpen(outcomes.get('c'), true, { load: false });
  assert.equal(outline.filter, null);
  assert.deepEqual([...strip.open], ['a', 'c']);
  strip.strip.children[2].onclick({ shiftKey: true });
  assert.deepEqual([...strip.open], ['a', 'b', 'c']);
});

test('1505 toggling the only filtered tile neither saves a fallback nor clears the filter', () => {
  const values = new Map();
  const { outline, strip, items } = fixture({ getItem: key => values.get(key), setItem: (key, v) => values.set(key, v) });
  outline.filter = 'new';
  strip.prepare(items.slice(1));
  assert.deepEqual([...strip.open], ['b']);
  outline.pressMonogram('b', 'toggle');
  assert.deepEqual([...strip.chosen], ['a']);
  assert.equal(outline.filter, 'new');
  assert.deepEqual([...strip.open], ['b']);
  assert.deepEqual(JSON.parse(values.get(strip.key)), ['a']);
});

test('1505 the extra letter can come from the longer title when the first is one letter', () => {
  assert.deepEqual([...monograms([{ id: 1, title: 'A' }, { id: 2, title: 'Apple' }]).values()], ['AA', 'AP']);
});

test('1505 release and cancellation remove the touch movement listener', () => {
  const { strip } = fixture();
  const button = strip.strip.children[1];
  for (const end of ['onpointerup', 'onpointercancel']) {
    button.onpointerdown({ pointerType: 'touch', isPrimary: true, clientX: 2, clientY: 10 });
    assert.equal(typeof button.onpointermove, 'function');
    button[end]();
    assert.equal(button.onpointermove, null);
  }
});
