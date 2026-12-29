import test from 'node:test';
import assert from 'node:assert/strict';
import { OutlineRail } from '../web/outline-rail.mjs';
import { OutlineFolders } from '../web/outline-folders.mjs';
import { sidebarInvalidation } from '../web/sidebar-refresh.mjs';
import { TopicPages, TopicRail, WorkspacePages } from '../web/topic-navigation.mjs';
import { miniDocument } from './fixtures/mini_dom.mjs';

const page = items => ({ instance_id: 'fixture', items, next_cursor: null });
const tick = () => new Promise(resolve => setTimeout(resolve, 0));
function invalidation(kind, id = 'filed') {
  const items = [{ resource_kind: kind, resource_id: id }];
  return sidebarInvalidation([{ scope: { kind: 'actor' }, items }], {
    topics: new Map([['filed', 'a'], ['root', 'a']]), starredTopics: new Set(), pages: new Map(),
  });
}

function fixture(t) {
  const doc = miniDocument(), previous = globalThis.document;
  const create = doc.createElement;
  doc.createElement = tag => Object.assign(create(tag), { ownerDocument: doc });
  globalThis.document = doc;
  t.after(() => { globalThis.document = previous; });
  const item = { id: 'a', title: 'Survey', owner_id: 'u', title_truncated: false, version: 1 };
  const calls = [], state = { unread: 2 };
  const mount = (id, folderId) => {
    const topic = () => ({
      id, workspace_id: 'a', title: id, list_position: 1, home: folderId, aliases: [],
      unread: state.unread, needs_you: state.unread, wait_counts: { questions: state.unread, to_accept: 0 },
    });
    const pages = new TopicPages('fixture', 'a', null, 'active', true, 100, folderId);
    pages.accept(page([topic()]));
    const rail = new TopicRail({ pages, host: doc.byId(id), outline: true, more: doc.byId(id + '-more'),
      retry: doc.byId(id + '-retry'), message: doc.byId(id + '-status'),
      read: async () => { calls.push(id); return page([topic()]); } });
    t.after(() => rail.disposeProjection());
    return rail;
  };
  const root = mount('root', null), child = mount('filed', 'home');
  const folders = Object.assign(Object.create(OutlineFolders.prototype), {
    rows: new Map([['home', { folder: { id: 'home' }, body: {}, box: doc.byId('home'), rail: child }]]),
    projected: true, paint() {},
  });
  const outcome = { id: 'a', li: {}, folders, rail: root };
  const other = { id: 'b', li: {}, folders: { projected: true, rows: new Map() } };
  const stars = { states: new Map(), refresh: async () => [] };
  const handles = { bootstrap: { instance_id: 'fixture' }, route: { kind: 'topic' },
    view: async (name, args) => {
      if (name === 'workspaces') return page([item]);
      assert.equal(name, 'workspace_counts');
      assert.deepEqual(args, { workspace_ids: ['a'], folder_counts: true });
      calls.push('totals');
      return { instance_id: 'fixture', folder_counts: { a: {} } };
    } };
  const outline = Object.assign(Object.create(OutlineRail.prototype), {
    handles, run: 1, doc: { defaultView: { requestAnimationFrame: fn => fn() } },
    dossiers: stars, notebookStars: stars, imageStars: stars, paint() {}, loadCounts() {},
    pages: new WorkspacePages('fixture'), outcomes: new Map([['a', outcome], ['b', other]]),
    isOpen: () => true, outcome: row => outline.outcomes.get(row.id),
  });
  outline.pages.accept(page([item]));
  return { outline, outcome, root, child, calls, state };
}

test('a full navigation refresh rereads an already projected open folder and reuses its topic row', async t => {
  const { outline, child, state } = fixture(t);
  const link = child.links.get('filed');
  assert.equal(link.querySelector('.rail-need').textContent, '2 Asks');
  for (state.unread of [1, 0]) {
    ++outline.run;
    assert.equal(await outline.load(null), true);
    await tick();
    assert.equal(child.links.get('filed'), link);
    assert.equal(link.querySelector('.rail-need')?.textContent, state.unread ? 'Ask' : undefined);
  }
});

for (const kind of ['acts', 'dossier_move', 'delivery']) {
  test(kind + ' refreshes the known workspace’s root and open folder, once each', async t => {
    const { outline, child, root, state, calls } = fixture(t);
    const dirty = invalidation(kind);
    state.unread = 0;
    assert.equal(await outline.load(dirty), true);
    await tick();
    assert.deepEqual(calls.sort(), ['filed', 'root', 'totals']);
    assert.deepEqual([...dirty.topicWorkspaces], ['a']);
    for (const [rail, id] of [[root, 'root'], [child, 'filed']])
      assert.equal(rail.links.get(id).querySelector('.rail-need'), null);
    if (kind !== 'acts') assert.equal(invalidation(kind, 'unknown').topicWorkspaces, null);
  });
}

test('cover writes outside the outline keep counts current without widening root topic reads', async t => {
  const { outline, calls } = fixture(t);
  const dirty = invalidation('acts', 'unknown');
  assert.deepEqual([...dirty].sort(), ['counts', 'stars']);
  assert.deepEqual([...dirty.topicWorkspaces], []);
  assert.equal(await outline.load(dirty), true);
  await tick();
  assert.ok(calls.includes('totals'));
  assert.ok(!calls.includes('root'));
});

test('the current folder starts first, without waiting for a sibling or aggregate counts', async t => {
  const { outline, outcome, calls, state, child } = fixture(t);
  const { folders } = outcome;
  let release;
  const blocked = new Promise(resolve => { release = resolve; });
  folders.selectedHome = { id: 'filed', home: 'home' };
  const sibling = { folder: { id: 'sibling' }, body: {}, box: document.byId('sibling'),
    rail: { load() { calls.push('sibling'); return blocked; } } };
  folders.rows = new Map([['sibling', sibling], ...folders.rows,
    ['closed', { ...sibling, folder: { id: 'closed' }, body: { hidden: true } }]]);
  const view = outline.handles.view;
  outline.handles.view = async (...args) => {
    const answer = await view(...args);
    await blocked;
    return answer;
  };
  state.unread = 0;
  outline.refreshFolders(outcome);
  await tick();
  try {
    assert.deepEqual(calls.filter(id => id !== 'totals'), ['filed', 'sibling']);
    assert.equal(child.links.get('filed').querySelector('.rail-need'), null);
    assert.ok(outline.folderRefreshReading);
  } finally { release(false); await tick(); }
  assert.equal(folders.projected, false);
  assert.equal(outline.folderRefreshReading, null);
});

test('the active outcome enters the queue before an earlier open outcome', async t => {
  const { outline, outcome, calls } = fixture(t);
  const other = outline.outcomes.get('b');
  other.folders.rows.set('remote', {});
  other.folders.load = async () => { calls.push('remote'); return true; };
  outline.handles.workspaceId = 'a';
  outline.refreshFolders(other);
  outline.refreshFolders(outcome);
  await tick();
  assert.deepEqual(calls.filter(id => id !== 'totals'), ['filed', 'remote']);
});

test('a retired folder read cannot paint its old badge while the next navigation is loading', async t => {
  const { outline, outcome, child, state } = fixture(t);
  const link = child.links.get('filed'), read = child.read;
  let releaseOld, releaseNew;
  child.read = async () => {
    const answer = await read();
    return new Promise(resolve => { releaseOld = () => resolve(answer); });
  };
  state.unread = 1;
  outline.refreshFolders(outcome);
  await tick();
  ++outline.run;
  outcome.folders.invalidate();
  state.unread = 0;
  child.read = () => new Promise(resolve => { releaseNew = () => resolve(read()); });
  await outline.load(null);
  await tick();
  releaseOld();
  await tick();
  assert.equal(link.querySelector('.rail-need').textContent, '2 Asks');
  releaseNew();
  await tick();
  assert.equal(child.links.get('filed'), link);
  assert.equal(link.querySelector('.rail-need'), null);
});

test('a superseded totals response cannot overwrite a newer folder projection', async t => {
  const { outline, outcome } = fixture(t);
  let release;
  outline.handles.view = () => new Promise(resolve => { release = resolve; });
  outline.refreshFolders(outcome);
  await tick();
  outline.handles.view = async () => ({ instance_id: 'fixture', folder_counts: { a: {} } });
  outline.refreshFolders(outcome);
  await tick();
  const fresh = outcome.folders.counts;
  assert.ok(fresh instanceof Map);
  release({ instance_id: 'fixture', folder_counts: {} });
  await tick();
  assert.equal(outcome.folders.counts, fresh);
  assert.equal(outcome.folders.projected, true);
});
