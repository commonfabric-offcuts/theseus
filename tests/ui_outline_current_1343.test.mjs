import assert from 'node:assert/strict';
import test from 'node:test';
import { OutlineFolders } from '../web/outline-folders.mjs';
import { TopicPages } from '../web/topic-navigation.mjs';
import { miniDocument } from './fixtures/mini_dom.mjs';

const topic = { id: 'filed', workspace_id: 'w', title: 'Filed', list_position: 1 };
const placement = { topic_id: topic.id, home: 'child' };
const tree = [
  { id: 'parent', name: 'Parent', parent_id: null },
  { id: 'child', name: 'Child', parent_id: 'parent' },
  { id: 'other', name: 'Other', parent_id: null },
];

function outline() {
  const doc = miniDocument(), open = new Set();
  const create = doc.createElement;
  doc.createElement = tag => Object.assign(create(tag), { ownerDocument: doc });
  const folders = new OutlineFolders({ host: doc.byId('outline'), changed() {},
    opened: { isOpen: id => open.has(id), set: (id, value) => value ? open.add(id) : open.delete(id) } });
  folders.project(tree);
  const marked = () => [...folders.rows.values()].filter(row => row.button.getAttribute('data-current-topic') !== null)
    .map(row => row.folder.id);
  return { folders, marked, toggle: (id, value) => folders.setOpen(folders.rows.get(id), value) };
}

test('1343 the outermost closed ancestor carries the current topic without loading a child list', () => {
  const { folders, marked, toggle } = outline();
  folders.selectTopicHome(topic, placement);
  assert.deepEqual(marked(), ['parent']);
  toggle('parent', true);
  assert.deepEqual(marked(), ['child']);
  toggle('child', true);
  assert.deepEqual(marked(), []);
  const pages = new TopicPages('instance', 'w', topic, 'active', true, 100, 'child', item => folders.homeOf(item));
  assert.deepEqual(pages.items.map(item => item.id), ['filed']);
  toggle('child', false);
  toggle('parent', false);
  assert.deepEqual(marked(), ['parent']);
  assert.ok([...folders.rows.values()].every(row => !row.rail));
  folders.project([tree[0], tree[2], { ...tree[1], parent_id: 'other' }]);
  assert.deepEqual(marked(), ['other']);
  folders.selectTopicHome(topic, { topic_id: topic.id, home: 'parent' });
  assert.deepEqual(pages.items, []);
  assert.deepEqual(marked(), ['parent']);
  folders.selectTopicHome({ ...topic, id: 'elsewhere' }, placement);
  assert.deepEqual(marked(), []);
});

test('1343 a known home beats an alias, and a fresh root answer can unfile the selection', () => {
  const { folders, marked } = outline();
  const filed = { ...topic, home: 'child', aliases: ['other'] };
  folders.selectTopicHome(filed);
  assert.deepEqual(marked(), ['parent']);
  folders.selectTopicHome(filed, { topic_id: topic.id, home: null });
  assert.deepEqual(marked(), []);
  for (const item of [null, { ...filed, state: 'done' }, { ...filed, archived: true }, { ...filed, build: true }]) {
    folders.selectTopicHome(item, placement);
    assert.deepEqual(marked(), []);
  }
});

test('1343 paging retains the selected home until a new first page replaces it', () => {
  const pages = new TopicPages('instance', 'w', topic);
  const page = { instance_id: 'instance', items: [], next_cursor: null };
  pages.accept({ ...page, items: [{ ...topic, id: 'other' }], selected_home: placement, next_cursor: '0:1:other' });
  const copy = pages.copy();
  copy.accept(page, copy.next);
  assert.deepEqual(copy.selectedHome, placement);
  copy.accept(page);
  assert.equal(copy.selectedHome, undefined);
});

test('1343 a confirmed unfiled topic beyond the root page appears even with folders', () => {
  const pages = new TopicPages('instance', 'w', topic);
  const page = { instance_id: 'instance', outline_scope: 'root', folders: tree,
    items: [{ ...topic, id: 'other', home: null, aliases: [] }], next_cursor: '0:1:other' };
  pages.accept(page);
  assert.deepEqual(pages.items.map(item => item.id), ['other']);
  pages.accept({ ...page, selected_home: { topic_id: topic.id, home: null } });
  assert.deepEqual(pages.items.map(item => item.id), ['other', 'filed']);
  pages.accept({ ...page, selected_home: placement });
  assert.deepEqual(pages.items.map(item => item.id), ['other']);
});

test('1343 a late home repaints an already open child beyond its first page without another read', () => {
  const { folders, toggle } = outline();
  toggle('parent', true);
  toggle('child', true);
  const pages = new TopicPages('instance', 'w', topic, 'active', true, 100, 'child', item => folders.homeOf(item));
  pages.accept({ instance_id: 'instance', items: [{ ...topic, id: 'other' }], next_cursor: '0:1:other' });
  const draws = [];
  folders.rows.get('child').rail = { pages, paint: () => draws.push(pages.items.map(item => item.id)) };
  folders.selectTopicHome(topic, placement);
  folders.selectTopicHome(topic, placement);
  folders.selectTopicHome(topic, { topic_id: topic.id, home: null });
  assert.deepEqual(draws, [['other', 'filed'], ['other']]);
});
