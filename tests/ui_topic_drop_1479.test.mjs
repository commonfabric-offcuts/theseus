import assert from 'node:assert/strict';
import test from 'node:test';
import { FolderDrag, slot } from '../web/folder-drag.mjs';
import { OutlineRail } from '../web/outline-rail.mjs';
import { FolderSelection } from '../web/folder-selection.mjs';
import { book, levelScope } from '../web/outline-order.mjs';
import { miniDocument, matches } from './fixtures/mini_dom.mjs';

function rail() {
  const doc = miniDocument();
  const add = (parent, className, tag = 'div') => {
    const node = doc.createElement(tag);
    Object.defineProperty(node, 'parentElement', { get: () => node.parent });
    node.className = className;
    node.matches = selector => matches(node, selector);
    node.getClientRects = () => [{}];
    node.getBoundingClientRect = () => ({ top: 0, height: 24, bottom: 24 });
    parent?.append(node);
    return node;
  };
  const pane = add(null, 'rail'), li = add(pane, 'ol-outcome'), root = add(li, 'ol-row'), topics = add(li, 'ol-topics');
  const own = add(topics, 'ol-own'), host = add(own, 'topic-list ol-folder-list');
  const rows = new Map();
  const outcome = { li, row: root, item: { title: 'Trails' }, topics, own, parts: { host }, folders: { rows } };
  const folder = (parent, id) => {
    const box = add(parent, 'ol-folder'), button = add(box, 'ol-folder-name', 'button');
    const body = add(box, 'ol-folder-body'), children = add(body, 'topic-list ol-folder-children');
    box.dataset.folderId = id;
    const entry = { box, button, body, children, folder: { id, name: id } };
    rows.set(id, entry);
    return entry;
  };
  const topic = (parent, id) => {
    const a = add(parent, 'nav-item', 'a');
    a.dataset.topicId = id;
    return a;
  };
  const parent = folder(host, 'Parent'), home = folder(parent.children, 'Home'), other = folder(parent.children, 'Other');
  const source = topic(home.children, 'held'), sibling = topic(home.children, 'second');
  const top = topic(host, 'root'), nested = topic(parent.children, 'parent'), across = topic(other.children, 'other');
  const stars = add(host, 'ol-dossiers');
  stars.dataset.parentTopicId = 'root';
  const level = { key: 'topic:held', host: home.children, rows: new Map([['topic:held', source], ['topic:second', sibling]]) };
  const drag = Object.create(FolderDrag.prototype);
  const rect = (node, top, bottom) => {
    node.getBoundingClientRect = () => ({ left: 0, right: 240, width: 240, top, bottom, height: bottom - top });
  };
  for (const node of [pane, li, topics]) rect(node, 0, 350);
  rect(host, 25, 340);
  for (const [entry, start, end] of [[parent, 30, 270], [home, 60, 150], [other, 160, 220]]) {
    rect(entry.box, start, end);
    rect(entry.button, start, start + 24);
    rect(entry.body, start + 24, end);
    rect(entry.children, start + 24, end);
  }
  for (const [row, start] of [[source, 90], [sibling, 120], [across, 190], [nested, 230], [top, 280], [stars, 306]]) {
    rect(row, start, start + 24);
  }
  drag.rail = drag.scroller = pane;
  drag.outline = { orderGroup: () => level, folderSelection: { marked: new Set(), bar: { hidden: true } },
    loadedTopic: row => ({ id: row.dataset.topicId, home: null, aliases: [] }) };
  drag.held = { outcome, ids: ['held'], source };
  drag.measure();
  const over = (target, altKey = false, offset = 12) => {
    const row = target.closest('a.nav-item, .ol-dossiers') ?? target;
    return drag.destination({ target, altKey, clientX: 50, clientY: row.getBoundingClientRect().top + offset });
  };
  return { drag, add, over, root, top, host, stars, parent, nested, home, other, across, sibling, rows };
}

test('topic drops use the containing level of a row, its children and empty list space', () => {
  const { drag, over, add, root, top, host, stars, parent, nested, other, across } = rail();
  drag.outline.orderGroup = () => assert.fail('moving between containers should not enumerate siblings');
  for (const [row, nodes] of [[root, [top, add(top, 'title'), add(stars, 'star', 'a'), host]],
    [parent.button, [nested, parent.children, parent.body]], [other.button, [add(across, 'title'), other.children]]]) {
    for (const node of nodes) {
      const target = over(node, false, 1);
      assert.equal(target?.mode, 'move');
      assert.equal(target.style, 'inside');
      assert.equal(target.row, row);
      assert.equal(target.folder?.button ?? root, row);
    }
  }
});

test('a multi-topic move names the destination and files the entire selection once', () => {
  const { drag, over, across, other } = rail();
  const held = drag.held;
  held.ids = ['held', 'second'];
  drag.doc = { defaultView: { innerWidth: 800, innerHeight: 600 } };
  const coords = {};
  drag.tag = { firstChild: {}, style: { setProperty: (key, value) => { coords[key] = value; } } };
  drag.alias = {};
  drag.paintTag({ clientX: 795, clientY: 599 }, over(across));
  assert.equal(drag.tag.firstChild.textContent, '2 topics → Other');
  assert.deepEqual(coords, { '--drag-x': '807px', '--drag-y': '613px' });
  assert(drag.alias.hidden);
  const calls = [];
  Object.assign(drag.outline.folderSelection, { admits: () => true, place: (...args) => calls.push(args) });
  drag.tag = null;
  drag.drop({ target: across, clientX: 50, clientY: 202, preventDefault() {},
    dataTransfer: { types: ['application/x-theseus-folder-topics'], getData: () => 'topics' } });
  assert.deepEqual(calls, [['move', other.folder.id, other.folder.name, held]]);
});

test('a mixed selection can be dragged from either occurrence into either list', () => {
  const { drag, over, root, host, top, home, sibling, other, across, stars, add } = rail();
  Object.defineProperty(top, 'nextElementSibling', { value: stars });
  add(stars, 'ol-dossier');
  const { outcome, source } = drag.held;
  const selection = Object.assign(Object.create(FolderSelection.prototype), {
    outcome, outline: drag.outline, folderIds: new Set(), admits: () => true,
  });
  for (const [row, list, extra] of [[root, host, top], [other.button, other.children, across]]) {
    selection.ids = new Set([source.dataset.topicId, extra.dataset.topicId]);
    selection.marked = new Set([source, extra]);
    drag.outline.folderSelection.marked = selection.marked;
    for (const link of [source, extra]) {
      const item = { id: link.dataset.topicId, home: null, aliases: [] };
      drag.held = { ...selection.selectForDrag(outcome, item, link), source: link };
      const key = 'topic:' + item.id;
      drag.outline.orderGroup = () => ({ key, host: link.parentElement, rows: new Map([[key, link]]) });
      drag.measure();
      assert.deepEqual(drag.layout.group, [key]);
      for (const selected of [source, extra]) {
        const hit = over(selected);
        assert.equal(hit.mode, 'noop');
        assert.equal(hit.row, selected);
        assert.equal(hit.style, 'before');
      }
      if (extra === top) assert.equal(over(stars).mode, 'noop');
      assert.equal(over(list, false, 1)?.row, row);
      assert.equal(over(home.children, false, 1)?.row, home.button);
      assert.equal(over(sibling, false, 1)?.style, 'inside');
      assert.equal(over(sibling, true), null);
    }
  }
});

test('an alias in another list does not prevent local reordering of a selection', () => {
  const { drag, home, sibling, across, over } = rail();
  const { outcome, source } = drag.held;
  across.dataset.topicId = source.dataset.topicId;
  const selection = Object.assign(Object.create(FolderSelection.prototype), {
    outcome, outline: drag.outline, folderIds: new Set(), admits: () => true,
    ids: new Set([source.dataset.topicId, sibling.dataset.topicId]), marked: new Set([source, sibling, across]),
  });
  const item = { id: source.dataset.topicId, home: home.folder.id, aliases: ['Other'] };
  drag.held = { ...selection.selectForDrag(outcome, item, source), source };
  assert.equal(drag.held.mixed, false);
  drag.outline.folderSelection.marked = selection.marked;
  drag.measure();
  assert.equal(drag.layout.local, true);
  assert.deepEqual(drag.layout.group, ['topic:held', 'topic:second']);
  assert.equal(over(across).mode, 'noop');
  across.getClientRects = () => [];
  drag.measure();
  assert.equal(over(across).mode, 'move');
  assert.equal(selection.selectForDrag(outcome, item, across).mixed, true);
});

test('only a folder name takes Option, even beside an insertion edge', () => {
  const { over, root, top, host, other, across, sibling } = rail();
  for (const node of [root, top, host, other.children, across, sibling]) assert.equal(over(node, true, 1), null);
  assert.equal(over(other.button, true).mode, 'alias');
  assert.equal(over(other.button).mode, 'move');
});

test('a same-folder row splits at its midpoint and never files in its middle', () => {
  const { over, sibling } = rail();
  assert.equal(over(sibling).mode, 'order');
  assert.equal(over(sibling).style, 'after');
  assert.equal(over(sibling, false, 11.99).style, 'before');
  assert.equal(over(sibling, false, 1).style, 'before');
  assert.equal(over(sibling, false, 23).style, 'after');
});

function enablePositionedDrops(drag, folder, row) {
  const scope = 'test:positioned:' + folder.folder.id;
  book.scopes.delete(scope);
  folder.rail = { scope, pages: { order: { level: true } } };
  drag.outline.orderRows = (_outcome, host) => new Map(
    [...host.children].filter(child => child.dataset.topicId).map(child => ['topic:' + child.dataset.topicId, child]));
  drag.held.homes = new Map([['held', 'Home']]);
  drag.measure();
  return { scope, key: 'topic:' + row.dataset.topicId };
}

test('Option drag never offers an alias in the selection home, including its header and held row', () => {
  const { drag, over, home, other, across, sibling } = rail();
  enablePositionedDrops(drag, home, sibling);
  enablePositionedDrops(drag, other, across);
  for (const row of [sibling, home.button, drag.held.source]) assert.equal(over(row, true), null);
  assert.equal(over(across, true)?.mode, 'alias');
});

test('a positioned target waits for its order to settle and uses the confirmed revision', async t => {
  const { drag, over, other, across } = rail();
  const { scope, key } = enablePositionedDrops(drag, other, across);
  t.after(() => book.scopes.delete(scope));
  const answer = Promise.withResolvers();
  const sent = book.place(scope, [key], () => answer.promise);
  assert.equal(over(across, false, 1), null);
  answer.resolve({ status: 'committed', result: { ids: [key], order_revision: 1 } });
  await sent;
  drag.measure();
  assert.deepEqual(over(across, false, 1).position, { args: { before: key }, revision: 1 });
});

test('a positioned write or Undo owns the destination order until its receipt is learned', async t => {
  const outcome = { id: 'positioned-receipt-test' }, dest = 'folder';
  const scope = levelScope(outcome.id, dest), unrelated = levelScope(outcome.id, 'elsewhere');
  const messages = [];
  t.after(() => {
    book.scopes.delete(scope);
    book.forgetScope(scope);
    book.forgetScope(unrelated);
  });
  const outline = { sender: {}, handles: {}, tree: { say: words => messages.push(words) } };
  const selection = outline.folderSelection = Object.assign(Object.create(FolderSelection.prototype), {
    outcome, outline, doc: { activeElement: null }, admits: () => true, say: () => {}, keep: () => {}, refresh: async () => {},
    deferredRenames: [],
    envelope: (_handles, kind, target, args, expected) => ({ kind, target, args, expected }),
    submit(action) { this.pending = action; },
  });
  selection.place('move', dest, 'Folder', { ids: ['held'] }, { args: { before: 'topic:anchor' }, revision: 0 });
  assert.equal(selection.pending.orderScope, scope);
  book.rememberUndo({ scope, ids: [] }, ['topic:anchor']);
  book.rememberUndo({ scope: unrelated, ids: [] }, ['topic:other']);
  assert.equal(OutlineRail.prototype.save.call(outline, scope, [], null), false);
  assert.deepEqual(messages, ['Wait for the folder placement to finish.']);

  const order = { entries: [{ kind: 'topic', id: 'anchor' }], revision: 2 };
  selection.pending = null;
  // The same receipt path runs after a placement and after its Undo.
  await selection.finish({ outcome, mode: 'undo' }, {
    status: 'committed', result: { dest, changes: [], order },
  }, false);
  assert.deepEqual(book.ids(scope), ['topic:anchor']);
  assert.equal(book.entry(scope).revision, 2);
  assert.equal(book.lastUndoFor(scope), undefined);
  assert(book.lastUndoFor(unrelated));

  selection.undo({ outcome, operationId: 'move-previous', orderScope: scope });
  assert.equal(selection.pending.envelope.kind, 'folder.place_undo');
  assert.equal(selection.pending.orderScope, scope);
});

test('a removed destination, inert list or foreign outcome cannot accept a drop', () => {
  const { over, add, rows, other, across, host, top } = rail();
  rows.delete(other.folder.id);
  assert.equal(over(across), null);
  host.setAttribute('inert', '');
  assert.equal(over(top), null);
  assert.equal(over(add(add(null, 'ol-outcome'), 'topic-list')), null);
});

test('folder drags use folder plans for other levels, never topic placement', () => {
  const { drag, over, home, top, across, other } = rail();
  Object.assign(drag.held, { folder: home, source: home.button, targets: { place: parent => ({ parent }) } });
  drag.outline.orderGroup = () => null;
  drag.measure();
  assert.equal(over(top).mode, 'folder-move');
  assert.equal(over(top).plan.parent, null);
  assert.equal(over(across).plan.parent, other.folder.id);
});

test('Done blocks keyboard moves and insertion edges while preserving folder and root moves', () => {
  const { drag, home, sibling, root, other, over } = rail();
  home.children.dataset.topicGroup = 'done';
  const announcements = [];
  OutlineRail.prototype.reorder.call({ tree: { say: words => announcements.push(words) } }, { el: sibling }, -1);
  assert.deepEqual(announcements, ['Done topics are sorted by completion time.']);
  for (const level of [drag.outline.orderGroup(), null]) {
    drag.outline.orderGroup = () => level;
    drag.measure();
    assert.equal(over(sibling, false, 1), null);
    assert.equal(over(sibling, false, 23), null);
    assert.equal(over(home.children, false, 23), null);
    assert.equal(over(other.button)?.mode, 'move');
    assert.equal(over(other.button, true)?.mode, 'alias');
    assert.equal(over(root)?.mode, 'move');
  }
});

test('a flat keyboard move does not save the displayed Done order as personal ranks', () => {
  const { drag, home, top, nested, sibling } = rail();
  home.children.dataset.topicGroup = 'done';
  const active = { children: [top, nested] };
  const links = [top, nested, sibling, drag.held.source];
  const el = { dataset: top.dataset, parentElement: active, cloneNode: () => ({ querySelectorAll: () => [], textContent: 'Root' }) };
  const outcome = { id: 'work', own: { querySelectorAll: () => links } };
  const saved = [];
  OutlineRail.prototype.reorder.call({
    tree: { say() {} }, orderGroup: () => null,
    save: (_scope, ids) => saved.push(ids),
  }, { level: 2, el, outcome }, 1);
  assert.deepEqual(saved, [['parent', 'root']]);
});


test('slots ignore held boxes, split at the exact midpoint, and cover both ends', () => {
  const a = { top: 20, bottom: 66 }, b = { top: 115, bottom: 139 };
  const boxes = [a, { top: 68, bottom: 100, held: true }, b];
  for (let y = -10; y < 200; y++) {
    const box = y < 43 ? a : b;
    assert.deepEqual(slot(y, boxes), { box, style: y < 127 ? 'before' : 'after' });
  }
  assert.equal(slot(0, [boxes[1]]), null);
  assert.equal(slot(0, []), null);
});

test('mixed and flat lists resolve every two pixels, even at rail padding, without measuring during over', () => {
  const { drag, home, sibling } = rail();
  const { source } = drag.held;
  for (const level of [drag.outline.orderGroup(), null]) {
    drag.outline.orderGroup = () => level;
    drag.measure();
    const target = drag.rail;
    const previous = sibling.getBoundingClientRect;
    sibling.getBoundingClientRect = () => assert.fail('layout read');
    drag.outline.folderSelection.admits = () => true;
    drag.tag = { firstChild: {}, style: { setProperty() {} } };
    drag.alias = {};
    drag.line = { style: {} };
    for (const clientX of [1, 239]) for (let clientY = 84; clientY < 150; clientY += 2) {
      let accepted = false;
      drag.over({ target, clientX, clientY, dataTransfer: { types: ['application/x-theseus-folder-topics'] },
        preventDefault() { accepted = true; } });
      assert(accepted, String(clientY));
      assert.equal(drag.line.hidden, false);
      assert.equal(drag.hover.row, clientY >= 90 && clientY < 114 ? source : sibling);
    }
    sibling.getBoundingClientRect = previous;
    assert.equal(drag.destination({ target: home.children, clientX: 240, clientY: 127 }), null);
  }
});
