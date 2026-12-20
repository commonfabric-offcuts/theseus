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
  assert.equal(new Set(values.slice(1, 4)).size, 3);
  for (const duplicate of values.slice(1, 4)) assert.match(duplicate, /^HC[A-Z]$/);
  assert.deepEqual(values.slice(4), ['É', '👩🏽‍🌾C', 'CTW', 'CTE', '長']);
});

function fixture() {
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
    doc, list, host, outcomes, handles: { workspaceId: 'a' }, opened: new Opened(), filter: null,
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
  assert.equal(b.getAttribute('aria-current'), 'true');
  assert.equal(a.getAttribute('aria-current'), null);
  outline.setAll(true);
  outline.setOpen(outline.outcomes.get('b'), false);
  assert.equal(outline.isOpen('b'), true);
  assert.equal(outline.isOpen('c'), false);
  outline.handles.workspaceId = 'c';
  strip.arrive();
  outline.paint();
  assert.equal(strip.id, 'c');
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
    outline.setOpen(outcomes.get(id), true, { load: false });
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
