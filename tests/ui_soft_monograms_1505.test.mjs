import test from 'node:test';
import assert from 'node:assert/strict';
import { SoftMonograms, monograms } from '../web/soft-monograms.mjs';
import { OutlineRail, Opened } from '../web/outline-rail.mjs';
import { RailDimming } from '../web/rail-dimming.mjs';
import { DimChoices } from '../web/dim-choices.mjs';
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

function fixture(tabStorage = null, storage = null) {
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
  const outcomes = new Map(items.map(item => [item.id, { id: item.id, item, li: doc.createElement('li'),
    topics: Object.assign(doc.createElement('div'), { id: 'topics-' + item.id }) }]));
  outcomes.get('b').li.dataset.color = 'blue';
  const outline = Object.assign(Object.create(OutlineRail.prototype), {
    doc, list, host, outcomes, storage, tabStorage, bootstrap: { instance_id: 'i', actor: 'tony' }, handles: { workspaceId: 'a', route: { kind: 'workspace', id: 'a' } }, opened: new Opened(), filter: null,
    setFilter(filter) { this.filter = filter; this.paint(); },
    paint() { this.single.prepare(items); this.single.paint(items); },
    open() { return true; }, loadTopics() {}, refreshFolders() {},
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
  await Promise.resolve(); // the guard accepts the move
  await Promise.resolve(); // the newly opened tree paints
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
  assert.equal(a.firstChild.dataset.needs, undefined);
  assert.equal(b.firstChild.dataset.needs, undefined);
  assert.equal(b.dataset.dot, 'new');
  strip.counts(items[1], 3, 1);
  assert.equal(b.dataset.dot, 'waiting');
  assert.equal(b.firstChild.dataset.needs, '1');
  assert.equal(b.getAttribute('aria-label'), 'Blue sky · 3 new · 1 Ask waiting on you');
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
  assert.equal(b.firstChild.dataset.needs, undefined);
  items.pop();
  outline.paint();
  assert.deepEqual([...strip.strip.children], [c, b, strip.plus]);
  assert.equal(strip.id, 'c');
});

test('1733 a folded outcome tile shows replies in gray and gives an Ask precedence', () => {
  const { outline, items, strip } = fixture();
  const item = items[1], tile = strip.tiles.get(item.id), opened = [];
  outline.openRailReply = (...args) => { opened.push(args); return true; };
  strip.counts(item, 2, 0, 2);
  const reply = tile.querySelector('.rail-reply');
  assert.equal(reply.textContent, '2');
  assert.equal(tile.firstChild.dataset.needs, undefined);
  assert.equal(tile.getAttribute('aria-label'), 'Blue sky · 2 new · 2 replies to you');
  tile.onclick({ target: reply });
  assert.deepEqual(opened, [[item, item.title]]);
  strip.counts(item, 2, 1, 2);
  assert.equal(tile.firstChild.dataset.needs, '1');
  assert.equal(tile.querySelector('.rail-reply'), null);
  assert.equal(tile.getAttribute('aria-label'), 'Blue sky · 2 new · 1 Ask waiting on you · 2 replies to you');
  strip.counts(item, 0, 2);
  assert.equal(tile.dataset.tip, 'Blue sky · 2 Asks waiting on you');
  strip.counts(item, 0, 0);
  assert.equal(tile.dataset.tip, 'Blue sky');
  assert.equal(tile.firstChild.dataset.needs, undefined);
});

test('New outcome follows the initials on desktop and phone and stays outside selection and ordering', () => {
  const { strip, outline, items } = fixture();
  let presses = 0;
  outline.newOutcome = { click() { presses++; } };
  const plus = strip.strip.children.at(-1);
  assert.equal(plus.title, 'New outcome');
  assert.equal(plus.getAttribute('aria-label'), 'New outcome');
  assert.equal(plus.getAttribute('aria-pressed'), null);
  assert.equal(plus.dataset.workspaceId, undefined);
  plus.onclick();
  outline.forYou = {};
  items.reverse();
  outline.paint();
  assert.equal(strip.strip.children.at(-1), plus);
  plus.onclick();
  assert.equal(presses, 2);
  assert.deepEqual(strip.order, ['c', 'b', 'a']);
  assert.deepEqual([...strip.open], ['a']);
});

test('the phone drawer takes only the part of a tile reveal the strip cannot scroll', () => {
  const { strip, outline } = fixture();
  outline.forYou = {};
  const rail = strip.rail, tile = strip.tiles.get(strip.id);
  rail.classList.add('open');
  rail.querySelector = selector => {
    assert.equal(selector, '.rail-foot');
    return { getBoundingClientRect: () => ({ top: 691 }) };
  };
  strip.strip.getBoundingClientRect = () => ({ top: 223, bottom: 833 });
  tile.getBoundingClientRect = () => {
    const top = 726 - strip.strip.scrollTop - rail.scrollTop;
    return { top, bottom: top + 44 };
  };
  for (const capacity of [0, 36, 120]) {
    let offset = 0;
    Object.defineProperty(strip.strip, 'scrollTop', {
      configurable: true, get: () => offset, set: value => { offset = Math.min(capacity, value); },
    });
    rail.scrollTop = 0;
    strip.showTile(tile);
    strip.showTile(tile);
    assert.equal(offset, Math.min(capacity, 79));
    assert.equal(rail.scrollTop, 79 - offset);
  }
});

test('returning to a tree restores its own scroll position, including zero', async () => {
  const { outline, outcomes, strip } = fixture();
  const a = outcomes.get('a').topics, b = outcomes.get('b').topics;
  Object.assign(a, { clientHeight: 300, scrollTop: 125 });
  Object.assign(b, { clientHeight: 300, scrollTop: 0 });
  for (const [id, expected] of [['b', 0], ['a', 125], ['b', 0]]) {
    await outline.pressMonogram(id, 'only');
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

test('1505 release and cancellation remove the touch movement listener', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { strip, outline, buttons: [, b] } = interactive();
  strip.rail.root = true;
  const events = strip.strip.listeners, shown = [];
  outline.menus = { open: (...args) => shown.push(args) };
  const down = { target: b.firstChild, pointerType: 'touch', isPrimary: true, clientX: 2, clientY: 10 };
  for (const end of ['pointerup', 'pointercancel', 'pointermove', 'scroll']) {
    events.pointerdown(down);
    events[end]({ ...down, clientY: 22 });
    t.mock.timers.tick(600);
    assert.equal(shown.length, 0);
  }
  // The strip delegates touch movement, so the individual button keeps no listener.
  assert.equal(b.onpointermove == null, true);
});

test('1716 an initial opens one menu on hold or secondary click and ignores the release click', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { strip, outline, buttons: [, b] } = interactive();
  strip.rail.root = true;
  const events = strip.strip.listeners, shown = [];
  outline.menus = { open: (...args) => shown.push(args) };
  const down = { target: b.firstChild, pointerType: 'touch', isPrimary: true, clientX: 2, clientY: 10 };
  events.pointerdown(down);
  t.mock.timers.tick(500);
  assert.deepEqual(shown, [[b, { x: 2, y: 10 }]]);
  let prevented = 0;
  const after = { ...down, preventDefault() { prevented++; }, stopPropagation() {} };
  events.contextmenu(after);
  events.click(after);
  assert.equal(shown.length, 1);
  assert.equal(prevented, 2);
  assert.deepEqual([...strip.open], ['a']);
  events.pointerdown({ ...down, pointerType: 'mouse', button: 2 });
  events.contextmenu({ ...after, type: 'contextmenu' });
  assert.equal(shown.length, 2);
});

test('1716 the menu and Command-click share selection, last-visible guard and Home seed', async () => {
  const { strip, outline, doc, items } = interactive();
  doc.documentElement = { dataset: { oneOutcome: 'on' } };
  const home = { handles: { bootstrap: outline.bootstrap, homeOutcomes: { pages: { items } } } };
  const item = (id, source) => outline.outcomeVisibility(id, source);
  assert.equal(item('a').disabled, true);
  assert.equal(item('a').label, 'Hide from rail');
  assert.equal(item('b').label, 'Show in rail');
  await item('b').act();
  assert.deepEqual([...strip.open], ['a','b']);
  item('b', home).act();
  outline.paint();
  assert.deepEqual([...strip.open], ['a']);
  outline.single = null;
  item('b', home).act();
  item('a', home).act();
  assert.deepEqual(outline.monogramStart.ids, ['b']);
  assert.equal(item('b', home).disabled, true);
  assert.equal(item('unknown', home).disabled, true);
  doc.documentElement.dataset.oneOutcome = '';
  home.opened = outline.opened;
  assert.equal(item('a', home).label, 'Collapse');
  item('a', home).act();
  assert.equal(item('a', home).label, 'Expand');
  assert.deepEqual(outline.monogramStart.ids, ['b']);
});

function interactive() {
  const f = fixture(), { doc, strip, items, outcomes, outline } = f;
  doc.defaultView.matchMedia = () => ({ matches: true });
  strip.tip.style = {};
  strip.tip.offsetHeight = 24;
  strip.rail.clientHeight = 300;
  strip.strip.getBoundingClientRect = () => ({ left: 0, right: 44, top: 0, bottom: 150 });
  items.forEach((item, index) => {
    const tile = strip.tiles.get(item.id), li = outcomes.get(item.id).li;
    outcomes.get(item.id).item = item;
    li.className = 'ol-outcome';
    li.dataset.workspaceId = item.id;
    li.hasAttribute = name => li.getAttribute(name) !== null;
    outline.list.append(li);
    tile.getBoundingClientRect = () => ({ top: index * 40, bottom: index * 40 + 30, right: 34, height: 30 });
    tile.setPointerCapture = id => tile.captured = id;
    tile.hasPointerCapture = id => tile.captured === id;
    tile.releasePointerCapture = () => delete tile.captured;
    strip.counts(item, 3, 1);
  });
  return { ...f, buttons: [...strip.strip.children] };
}

test('1534 title waits 1500 ms, follows renames and retains spoken counts and the wait dot', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { strip, buttons: [, b], items } = interactive();
  b.onmouseenter({});
  t.mock.timers.tick(1499);
  assert.equal(strip.tip.hidden, true);
  t.mock.timers.tick(1);
  assert.equal(strip.tip.hidden, false);
  assert.equal(strip.tip.textContent, 'Blue sky · 1 Ask waiting on you');
  assert.equal(b.dataset.dot, 'waiting');
  assert.equal(b.getAttribute('aria-label'), 'Blue sky · 3 new · 1 Ask waiting on you');
  strip.counts({ ...items[1], title: 'Blue · sky', title_truncated: true }, 4, 1);
  assert.equal(strip.tip.textContent, 'Blue · sky… · 1 Ask waiting on you');
  b.onmouseleave();
  assert.equal(strip.tip.hidden, true);
  b.onfocus();
  assert.equal(strip.tip.hidden, false);
  assert.equal(strip.tip.textContent, 'Blue · sky… · 1 Ask waiting on you');
});

test('1534 a retired hover never opens after cancellation, removal, navigation or disposal', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const cases = {
    leave: (s, b) => b.onmouseleave(), down: (s, b) => b.onpointerdown({ altKey: true }),
    click: (s, b) => b.onclick({ detail: 1 }), escape: s => s.escape({ key: 'Escape' }),
    scroll: s => s.strip.onscroll(), rail: s => s.rail.listeners.scroll(),
    arrive: s => s.arrive(), dispose: s => s.dispose(), remove: (s, b, items) => s.paint(items.slice(0, 1)),
  };
  for (const [name, cancel] of Object.entries(cases)) {
    const { strip, buttons: [, b], items } = interactive();
    b.onmouseenter({});
    t.mock.timers.tick(1499);
    cancel(strip, b, items);
    t.mock.timers.tick(1500);
    assert.equal(strip.tip.hidden, true, name);
  }
});

test('1716 returning focus after a pointer menu leaves the title hidden, keyboard focus shows it', () => {
  const { strip, buttons: [, b] } = interactive();
  b.matches = () => false;
  b.onfocus();
  assert.equal(strip.tip.hidden, true);
  b.matches = selector => selector === ':focus-visible';
  b.onfocus();
  assert.equal(strip.tip.hidden, false);
});

test('1534 an uncaptured press cannot suppress the next keyboard tip', () => {
  for (const [modifiers, end] of [
    [{ button: 2 }, 'oncontextmenu'], [{ altKey: true }, 'onmouseleave'],
    [{ metaKey: true }, 'onblur'], [{ shiftKey: true }, 'oncontextmenu'],
  ]) {
    const { strip, buttons: [, b] } = interactive();
    b.onpointerdown({ button: 0, pointerType: 'mouse', isPrimary: true, ...modifiers });
    assert.equal(b.captured, undefined);
    b[end]({ preventDefault() {} });
    b.onfocus();
    assert.equal(strip.tip.hidden, false, end);
    assert.equal(strip.tip.textContent, 'Blue sky · 1 Ask waiting on you');
  }
});

test('1534 changing modifiers during an Option press uses the final Shift state', () => {
  const { doc, outline: { host }, buttons: [, b] } = interactive();
  const handlers = new Map();
  doc.defaultView.MutationObserver = class { observe() {} };
  doc.defaultView.addEventListener = doc.addEventListener = () => {};
  host.addEventListener = (name, handler) => handlers.set(name, handler);
  host.contains = node => node.closest('section') === host;
  const dim = new RailDimming({ host, doc });
  dim.paint = () => dim.paintRows();
  dim.choices.bind('fixture', 'reader');
  const press = { button: 0, detail: 1, altKey: true, target: b, preventDefault() {}, stopPropagation() {} };
  handlers.get('pointerdown')(press);
  for (const key of ['Alt', 'Shift']) handlers.get('keydown')({ key });
  handlers.get('click')({ ...press, shiftKey: true });
  assert.equal(dim.choices.dimmed('a'), true);
  assert.equal(dim.choices.dimmed('b'), false);
});

test('1534 tiles and headings share Dim views, inverse and temporary waiting filter', () => {
  const { outline, buttons: [a, b], outcomes, strip } = interactive();
  const dim = Object.assign(Object.create(RailDimming.prototype), {
    enabled: () => true, host: outline.host, choices: new DimChoices(null), paint() { this.paintRows(); },
  });
  outline.host.contains = node => node.closest('section') === outline.host;
  dim.choices.bind('fixture', 'reader');
  // Pressing Option after a plain pointerdown is not an Option-click.
  dim.act({ target: b, shiftKey: false, preventDefault() {}, stopPropagation() {} });
  assert.equal(dim.choices.selected, 0);
  const matches = (tile, id, value) => {
    assert.equal(tile.dataset.dimmed, String(value));
    assert.equal(outcomes.get(id).li.dataset.dimmed, String(value));
  };
  assert.equal(dim.toggle(b.firstChild), true);
  matches(b, 'b', true);
  matches(a, 'a', false);
  dim.choices.select(2);
  dim.toggle(a, true);
  matches(a, 'a', false);
  matches(b, 'b', true);
  dim.choices.select(0);
  dim.paint();
  matches(b, 'b', false);
  outline.host.dataset.only = 'waiting';
  outcomes.get('b').li.setAttribute('data-waiting', '');
  dim.paint();
  matches(a, 'a', true);
  matches(b, 'b', false);
  delete outline.host.dataset.only;
  dim.choices.select(1);
  dim.paint();
  matches(b, 'b', true);
  assert.deepEqual([...strip.open], ['a']);
});

test('1538 Space toggles once and cancels the native button click on release', () => {
  const { buttons: [, b], outline } = interactive();
  const modes = [];
  outline.pressMonogram = (_, mode) => modes.push(mode);
  for (const handler of [b.onkeydown, b.onkeyup]) {
    let prevented = false;
    handler({ key: ' ', preventDefault() { prevented = true; }, stopPropagation() {} });
    assert.equal(prevented, true);
  }
  b.onkeyup({ key: 'Enter', preventDefault() { assert.fail('Return still opens the Conversation'); } });
  assert.deepEqual(modes, ['toggle']);
});

test('1538 zero-detail clicks after a hold or drag stay in the strip, and a new Return still works', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const pointerType of ['touch', 'mouse']) for (const next of ['click', 'Enter', 'expiry']) {
    const { buttons: [, b], outline, strip } = interactive();
    strip.rail.root = true;
    outline.menus = { open() {} };
    const modes = [];
    outline.pressMonogram = (_, mode) => modes.push(mode);
    outline.reorderDrop = () => {};
    const down = { pointerType, pointerId: 4, button: 0, isPrimary: true, clientX: 10, clientY: 50 };
    b.onpointerdown(down);
    const events = strip.strip.listeners;
    events.pointerdown({ ...down, target: b });
    if (pointerType === 'touch') t.mock.timers.tick(500);
    else b.onpointermove({ ...down, clientY: 7 });
    b.onpointerup({ ...down, clientY: 7 });
    if (next === 'Enter') b.onkeydown({ key: 'Enter' });
    if (next === 'expiry') {
      events.touchend({ type: 'touchend', target: b, preventDefault() {} });
      t.mock.timers.tick(500);
    }
    let cancelled = false;
    events.click({ target: b, detail: 0, preventDefault() { cancelled = true; }, stopPropagation() {} });
    if (!cancelled) b.onclick({ detail: 0 });
    const expected = [];
    if (next !== 'click') expected.push('only');
    assert.deepEqual(modes, expected, pointerType + ' ' + next);
  }
});

test('1534 dropping uses outcome order, excludes provisional rows and never selects the dragged tile', () => {
  const { buttons: [, b], outline, strip, outcomes } = interactive();
  const calls = [];
  outcomes.get('c').item = { provisional: true };
  outline.reorderDrop = (...args) => calls.push(args);
  const down = { button: 0, isPrimary: true, pointerType: 'mouse', pointerId: 4, clientX: 10, clientY: 50 };
  const up = { ...down, clientY: 7 };
  b.onpointerdown(down);
  b.onpointermove(up);
  assert.equal(strip.tiles.get('a').getAttribute('data-drop'), 'before');
  b.onpointerup(up);
  b.onclick({ detail: 1 });
  assert.deepEqual(calls, [[null, ['a', 'b'], ['b'], 'a', true]]);
  assert.deepEqual([...strip.open], ['a']);
  assert.equal(strip.tiles.get('a').getAttribute('data-drop'), null);
  assert.equal(b.captured, undefined);
});

test('1534 a drop in the original slot shows no marker and submits no move', () => {
  for (const y of [24, 85]) {
    const { buttons: [a, b, c], outline, strip } = interactive();
    outline.reorderDrop = () => assert.fail('unchanged order');
    const e = { pointerId: 4, pointerType: 'mouse', clientX: 10, clientY: y, isPrimary: true, button: 0 };
    b.onpointerdown({ ...e, clientY: 55 });
    b.onpointermove({ ...e, clientY: 8 });
    assert.equal(a.getAttribute('data-drop'), 'before');
    b.onpointermove(e);
    for (const tile of [a, b, c]) assert.equal(tile.getAttribute('data-drop'), null);
    b.onpointerup(e);
    b.onclick({ detail: 1 });
    assert.deepEqual([...strip.open], ['a']);
  }
});

test('1534 leaving the strip, Escape or a changed outline cancels the drop and its trailing click', () => {
  for (const cancel of ['outside', 'esc', 'order', 'arrive', 'lost']) {
    const { buttons: [, b], outline, strip, items } = interactive();
    outline.reorderDrop = () => assert.fail(cancel);
    const e = { pointerId: 1, pointerType: 'mouse', clientX: 10, clientY: 9, isPrimary: true, button: 0 };
    b.onpointerdown({ ...e, clientY: 52 });
    b.onpointermove(e);
    if (cancel === 'outside') e.clientX = 80;
    if (cancel === 'esc') strip.escape({ key: 'Escape', preventDefault() {}, stopPropagation() {} });
    if (cancel === 'order') { items.reverse(); outline.paint(); }
    if (cancel === 'arrive') strip.arrive();
    if (cancel === 'lost') b.onlostpointercapture();
    b.onpointerup(e);
    b.onclick({ detail: 1 });
    assert.deepEqual([...strip.open], ['a'], cancel);
    assert.equal(b.captured, undefined);
  }
});

test('1534 a filtered outcome drop keeps hidden slots and never sends provisional rows', async () => {
  const { outline, outcomes } = interactive();
  const writes = [];
  outline.folderSelection = { admits: () => true };
  outline.save = (scope, ids) => { writes.push({ scope, ids }); return { saved: false }; };
  await outline.reorderDrop(null, ['a', 'c'], ['c'], 'a', true);
  assert.deepEqual(writes, [{ scope: 'outcomes', ids: ['c', 'b', 'a'] }]);
  await outline.reorderDrop(null, ['c', 'a'], ['a'], 'c', true);
  assert.equal(writes.length, 1);
  outcomes.get('c').item = { provisional: true };
  await outline.reorderDrop(null, ['a', 'c'], ['c'], 'a', true);
  assert.equal(writes.length, 1);
});

test('1610 each available store keeps working when the other one refuses writes', () => {
  const blocked = { getItem() { throw Error('blocked'); }, setItem() { throw Error('blocked'); } };
  for (const unavailable of ['tab', 'device']) {
    const values = new Map();
    const available = { getItem: key => values.get(key), setItem: (key, value) => values.set(key, value) };
    const { strip } = unavailable === 'tab' ? fixture(blocked, available) : fixture(available, blocked);
    strip.strip.children[1].onclick({ metaKey: true });
    assert.deepEqual([...strip.open], ['a', 'b']);
    assert.deepEqual(JSON.parse(values.get(strip.key)), ['a', 'b']);
  }
});
