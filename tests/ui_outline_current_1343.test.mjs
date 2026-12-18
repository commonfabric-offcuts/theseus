import assert from 'node:assert/strict';
import test from 'node:test';
import { OutlineFolders } from '../web/outline-folders.mjs';
import { TopicPages, TopicRail } from '../web/topic-navigation.mjs';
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
  const folders = new OutlineFolders({ host: doc.byId('outline'), changed() {}, outcomeTitle: () => 'Outcome',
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

function cachedFolders(t) {
  const { folders, toggle, marked } = outline();
  const doc = folders.host.ownerDocument;
  const previous = globalThis.document;
  globalThis.document = doc;
  t.after(() => { globalThis.document = previous; });
  toggle('parent', true);
  toggle('child', true);
  folders.selectTopicHome(topic, placement);
  const mount = (id, item = { ...topic, home: 'child', aliases: ['other'] }) => {
    const pages = new TopicPages('instance', 'w', topic, 'active', true, 100, id, id ? entry => folders.homeOf(entry) : null);
    pages.accept({ instance_id: 'instance', items: [item], next_cursor: null });
    const rail = new TopicRail({ pages, host: doc.byId(id), more: doc.byId(id + '-more'), outline: true,
      retry: doc.byId(id + '-retry'), message: doc.byId(id + '-message'), aliasOf: id ? entry => folders.aliasOf(entry, id) : null });
    if (id) folders.rows.get(id).rail = rail;
    t.after(() => rail.disposeProjection());
    return rail;
  };
  return { folders, toggle, marked, mount };
}

test('1343 a move to a closed folder clears the old bar even while focus holds the stale row', t => {
  const { folders, marked, mount } = cachedFolders(t);
  const old = mount('child'), link = old.links.get(topic.id);
  assert.equal(link.getAttribute('aria-current'), 'page');
  document.activeElement = link;
  // Only the root read has arrived. The old folder read is still pending.
  folders.selectTopicHome(topic, { topic_id: topic.id, home: 'other' });
  assert.deepEqual(marked(), ['other']);
  assert.equal(link.getAttribute('aria-current'), null);
  assert.deepEqual(old.pages.items, []);
  assert.equal(old.host.children[0], link);
  document.activeElement = null;
  old.paint();
  assert.equal(old.host.children.length, 0);
});

test('1343 a cached alias becomes current immediately when the root confirms it as home', t => {
  const { folders, toggle, mount } = cachedFolders(t);
  const old = mount('child'), alias = mount('other'), link = alias.links.get(topic.id);
  assert.equal(link.getAttribute('data-folder-alias'), '');
  toggle('other', true);
  folders.selectTopicHome(topic, { topic_id: topic.id, home: 'other' });
  assert.equal(link.getAttribute('data-folder-alias'), null);
  assert.equal(link.getAttribute('aria-current'), 'page');
  assert.equal(old.host.children.length, 0);
  // The lists are still cached when the topic moves to the root.
  folders.selectTopicHome(topic, { topic_id: topic.id, home: null });
  assert.equal(alias.host.children[0], link);
  assert.equal(link.getAttribute('data-folder-alias'), '');
  assert.equal(link.getAttribute('aria-current'), null);
});

test('1343 a folder page without placement metadata cannot override a confirmed home', t => {
  const { folders, marked, mount } = cachedFolders(t);
  const old = mount('child', topic);
  assert.equal(old.links.get(topic.id).getAttribute('aria-current'), 'page');
  folders.selectTopicHome(topic, { topic_id: topic.id, home: 'other' });
  assert.deepEqual(marked(), ['other']);
  assert.equal(old.links.get(topic.id).getAttribute('aria-current'), null);
});

test('1343 repainting names cannot restore selection to a held root row after a move', t => {
  const { mount } = cachedFolders(t);
  const root = mount(null, { ...topic, home: null, aliases: [] });
  const link = root.links.get(topic.id);
  assert.equal(link.getAttribute('aria-current'), 'page');
  root.pointed = true;
  root.pages.accept({ instance_id: 'instance', outline_scope: 'root', folders: tree,
    selected_home: placement, items: [], next_cursor: null });
  root.paint();
  assert.equal(link.getAttribute('aria-current'), null);
  root.paintActorNames();
  assert.equal(link.getAttribute('aria-current'), null);
});

test('1343 a later root page cannot override the first page’s confirmed home', () => {
  const pages = new TopicPages('instance', 'w', topic);
  for (const home of ['child', null]) {
    pages.accept({ instance_id: 'instance', outline_scope: 'root', folders: tree, selected_home: { topic_id: topic.id, home },
      items: [{ ...topic, id: 'first', list_position: 2, home: null, aliases: [] }], next_cursor: '0:2:first' });
    // The later row can reflect a move since the first read, or omit its
    // placements entirely if they did not fit in the page budget.
    pages.accept({ instance_id: 'instance', items: [home ? { ...topic, home: null, aliases: [] } : topic],
      next_cursor: null }, pages.next);
    assert.deepEqual(pages.items.map(item => item.id), home ? ['first'] : ['first', 'filed']);
  }
});

test('1343 a rename updates a held root label without reselecting it after a move', t => {
  const { mount } = cachedFolders(t);
  const root = mount(null, { ...topic, version: 1, home: null, aliases: [] });
  const link = root.links.get(topic.id);
  root.pointed = true;
  root.pages.accept({ instance_id: 'instance', outline_scope: 'root', folders: tree,
    selected_home: placement, items: [], next_cursor: null });
  root.paint();
  assert.equal(link.getAttribute('aria-current'), null);
  root.renameTopic({ topic_id: topic.id, version: 2, title: 'Renamed' });
  assert.equal(link.querySelector('.topic-rail-title').textContent, 'Renamed');
  assert.equal(link.getAttribute('aria-current'), null);
});

test('1343 a pending creation keeps its edited label but yields the bar to its confirmed folder', t => {
  const { mount } = cachedFolders(t);
  const root = mount(null, { ...topic, home: null, aliases: [] });
  const link = root.links.get(topic.id);
  root.creating.set(topic.id, { confirmed: true, title: topic.title });
  root.updateCurrent({ ...topic, title: 'Edited' });
  root.pointed = true;
  root.paintActorNames();
  assert.equal(link.querySelector('.topic-rail-title').textContent, 'Edited');
  assert.equal(link.getAttribute('aria-current'), 'page');
  root.pages.accept({ instance_id: 'instance', outline_scope: 'root', folders: tree,
    selected_home: placement, items: [], next_cursor: null });
  for (const asked of [false, true]) {
    root.paint(asked);
    assert.equal(root.host.children[0], link);
    assert.equal(link.querySelector('.topic-rail-title').textContent, 'Edited');
    assert.equal(link.getAttribute('aria-current'), null);
  }
});
