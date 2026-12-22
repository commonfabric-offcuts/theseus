import assert from 'node:assert/strict';
import test from 'node:test';
import { FolderDrag } from '../web/folder-drag.mjs';
import { OutlineRail } from '../web/outline-rail.mjs';
import { FolderSelection } from '../web/folder-selection.mjs';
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
  const li = add(null, 'ol-outcome'), root = add(li, 'ol-row'), topics = add(li, 'ol-topics');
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
  drag.outline = { orderGroup: () => level };
  drag.held = { outcome, ids: ['held'], source };
  const over = (target, altKey = false, clientY = 12) => drag.destination({ target, altKey, clientY });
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
  drag.tag = { firstChild: {}, style: {}, getBoundingClientRect: () => ({ width: 180, height: 30 }) };
  drag.alias = {};
  drag.paintTag({ clientX: 795, clientY: 599 }, over(across));
  assert.equal(drag.tag.firstChild.textContent, '2 topics → Other');
  assert.deepEqual(drag.tag.style, { left: '612px', top: '562px' });
  assert(drag.alias.hidden);
  const calls = [];
  drag.outline.folderSelection = { admits: () => true, place: (...args) => calls.push(args) };
  drag.tag = null;
  drag.drop({ target: across, preventDefault() {},
    dataTransfer: { types: ['application/x-theseus-folder-topics'], getData: () => 'topics' } });
  assert.deepEqual(calls, [['move', other.folder.id, other.folder.name, held]]);
});

test('a mixed selection can be dragged from either occurrence into either list', () => {
  const { drag, over, root, host, top, home, sibling, other, across } = rail();
  const { outcome, source } = drag.held;
  const selection = Object.assign(Object.create(FolderSelection.prototype), {
    outcome, outline: {}, folderIds: new Set(), admits: () => true,
  });
  for (const [row, list, extra] of [[root, host, top], [other.button, other.children, across]]) {
    selection.ids = new Set([source.dataset.topicId, extra.dataset.topicId]);
    selection.marked = new Set([source, extra]);
    for (const link of [source, extra]) {
      const item = { id: link.dataset.topicId, home: null, aliases: [] };
      drag.held = { ...selection.selectForDrag(outcome, item, link), source: link };
      assert.equal(over(list)?.row, row);
      assert.equal(over(home.children)?.row, home.button);
      assert.equal(over(sibling, false, 1)?.style, 'inside');
      assert.equal(over(sibling, true), null);
    }
  }
});

test('an alias in another list does not prevent local reordering of a selection', () => {
  const { drag, home, sibling, across } = rail();
  const { outcome, source } = drag.held;
  across.dataset.topicId = source.dataset.topicId;
  const selection = Object.assign(Object.create(FolderSelection.prototype), {
    outcome, outline: {}, folderIds: new Set(), admits: () => true,
    ids: new Set([source.dataset.topicId, sibling.dataset.topicId]), marked: new Set([source, sibling, across]),
  });
  const item = { id: source.dataset.topicId, home: home.folder.id, aliases: ['Other'] };
  assert.equal(selection.selectForDrag(outcome, item, source).mixed, false);
  assert.equal(selection.selectForDrag(outcome, item, across).mixed, true);
});

test('only a folder name takes Option, even beside an insertion edge', () => {
  const { over, root, top, host, other, across, sibling } = rail();
  for (const node of [root, top, host, other.children, across, sibling]) assert.equal(over(node, true, 1), null);
  assert.equal(over(other.button, true).mode, 'alias');
  assert.equal(over(other.button).mode, 'move');
});

test('a same-folder edge still reorders and its middle does not file', () => {
  const { over, sibling } = rail();
  assert.equal(over(sibling), null);
  assert.equal(over(sibling, false, 1).style, 'before');
  assert.equal(over(sibling, false, 23).style, 'after');
});

test('a removed destination, inert list or foreign outcome cannot accept a drop', () => {
  const { over, add, rows, other, across, host, top } = rail();
  rows.delete(other.folder.id);
  assert.equal(over(across), null);
  host.setAttribute('inert', '');
  assert.equal(over(top), null);
  assert.equal(over(add(add(null, 'ol-outcome'), 'topic-list')), null);
});

test('folder drags do not pick up the new topic targets', () => {
  const { drag, over, home, top, across } = rail();
  drag.held.folder = home;
  assert.equal(over(top), null);
  assert.equal(over(across), null);
});

test('Done blocks keyboard moves and insertion edges while preserving folder and root moves', () => {
  const { drag, home, sibling, root, other, over } = rail();
  home.children.dataset.topicGroup = 'done';
  const announcements = [];
  OutlineRail.prototype.reorder.call({ tree: { say: words => announcements.push(words) } }, { el: sibling }, -1);
  assert.deepEqual(announcements, ['Done topics are sorted by completion time.']);
  for (const level of [drag.outline.orderGroup(), null]) {
    drag.outline.orderGroup = () => level;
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
