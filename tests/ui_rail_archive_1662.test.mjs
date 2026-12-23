import test from 'node:test';
import assert from 'node:assert/strict';
import { OutlineMenus } from '../web/outline-menus.mjs';
import { KeyTree } from '../web/key-tree.mjs';
import { KEY_WORDS } from '../web/pane-keys.mjs';
import { railDeleteTarget, railFocus, railArchivePlan, deleteRailFolders, restoreRailFolders,
  railArchiveWords, railRestoreWords, refreshRailArchive } from '../web/rail-archive.mjs';

const row = (topicId, folderId) => ({
  dataset: { topicId }, isConnected: true, matches: () => true, getClientRects: () => [1],
  closest: selector => selector === '.ol-outcome' ? { dataset: { workspaceId: 'w' } }
    : selector === '.ol-folder' && folderId ? { dataset: { folderId } } : null,
});
const folder = (id, parent_id = null) => ({ id, parent_id, name: id, revision: 7 });
function setup() {
  const folders = [folder('Trips'), folder('Bookings', 'Trips'), folder('Work')];
  const links = [row(undefined, 'Trips'), row(undefined, 'Bookings'), row('air', 'Bookings'),
    row('other', 'Trips'), row('other'), row('stay'), row(undefined, 'Work')];
  const outcome = { id: 'w', folders: { rows: new Map(folders.map(folder => [folder.id, { folder }])) },
    topics: { querySelectorAll: () => links } };
  const selection = {
    mac: true, ready: () => true, outcome, marked: new Set(links.slice(0, 5)),
    ids: new Set(['air', 'other']), folderIds: new Set(['Trips', 'Bookings']),
    bar: { contains: () => false }, hasRow(link) { return this.marked.has(link); },
    get size() { return this.ids.size + this.folderIds.size; },
    envelope: (_, kind, target, args, expected) => ({ kind, target, args, expected }),
  };
  const outline = { doc: { activeElement: links[0], querySelector: () => null }, list: { contains: el => links.includes(el) },
    outcomes: new Map([['w', outcome]]), folderSelection: selection, handles: { bootstrap: { instance_id: 'i', actor: 'me' } },
    loadedTopic: link => ({ home: link.dataset.topicId === 'air' ? 'Bookings' : null }) };
  return { outline, outcome, links, selection, folders };
}

test('1662 the focused rail owns only the platform shortcut, never editors, cards, menus or phone', () => {
  const { outline, selection, links } = setup();
  const key = (patch = {}) => railDeleteTarget(outline, { target: links[0], metaKey: true, key: 'Backspace', ...patch });
  assert.equal(key(), links[0]);
  for (const patch of [{ ctrlKey: true }, { metaKey: false }, { altKey: true }, { shiftKey: true }, { key: 'Delete' },
    { defaultPrevented: true }, { isComposing: true }, { target: links[1] }]) assert.equal(key(patch), undefined);
  selection.inlineRename = {};
  assert.equal(key(), undefined);
  selection.inlineRename = null;
  outline.phone = true;
  assert.equal(key(), undefined);
  outline.phone = false;
  outline.doc.querySelector = () => ({});
  assert.equal(key(), undefined);
  outline.doc.querySelector = () => null;
  selection.mac = false;
  assert.equal(key(), undefined);
  const ctrl = { ctrlKey: true, metaKey: false };
  assert.equal(key(ctrl), links[0]);
  const outside = outline.doc.activeElement = row('feed');
  assert.equal(key({ ...ctrl, target: outside }), undefined);
  selection.bar.contains = el => el === outside;
  assert.equal(key({ ...ctrl, target: outside }), links[0]);
  selection.surface = {};
  assert.equal(key({ ...ctrl, target: outside }), undefined);
  selection.surface = null;
  for (const kind of ['input', 'textarea', 'select', 'contenteditable', 'role=menu']) {
    outside.closest = selector => selector.includes(kind);
    assert.equal(key({ ...ctrl, target: outside }), undefined);
  }
  assert.ok(KEY_WORDS.some(([keys, words]) => keys.includes('⌘⌫') && keys.includes('Ctrl+Backspace') && /archive/.test(words)));
});

test('1662 a selected tree absorbs descendants and homes, but a selected alias with an outside home stays explicit', () => {
  const { outline, outcome, links, selection, folders } = setup();
  const plan = railArchivePlan(outline, outcome, links[1], true);
  assert.deepEqual(plan.folders, [folders[0]]);
  assert.deepEqual(plan.ids, ['other']);
  assert.deepEqual(plan.next, [['topic', 'stay', undefined], ['folder', 'Work']]);
  assert.equal(plan.matches(), true);
  selection.ids.delete('other');
  selection.ids.add('stay');
  assert.equal(plan.matches(), false);
  const one = railArchivePlan(outline, outcome, links[1], false);
  assert.deepEqual(one.folders, [folders[1]]);
  assert.deepEqual(one.ids, []);
});

test('1662 shortcut preflight keeps Conversation and denied topics, separates unreadable topics and aborts a changed selection', async () => {
  const { outline, links, selection } = setup();
  selection.ids = new Set(['mine', 'conversation', 'denied', 'missing']);
  selection.folderIds.clear();
  const first = row('mine');
  selection.marked = new Set([first]);
  links.push(first);
  outline.handles.view = async (_, { topic_id: id }) => ({
    instance_id: id === 'missing' ? 'wrong' : 'i',
    topic: { id, workspace_id: 'w', reader_manages: id !== 'denied', kind: id === 'conversation' ? id : 'topic' },
  });
  const runs = [];
  const menus = Object.assign(Object.create(OutlineMenus.prototype), { outline, commands: { retained: () => null },
    runTopicBatch: async (handles, selection, outcome, choice) => runs.push(choice) });
  await menus.archiveRail(first);
  assert.equal(runs.length, 1);
  const { field, value, rail, entries } = runs[0];
  assert.deepEqual([field, value, entries.map(entry => entry.topic.id)], ['archived', true, ['mine']]);
  assert.equal(railArchiveWords(rail, entries, 0, 0), 'Archived 1 topic · 2 kept · 1 could not be checked');
  const pending = menus.archiveRail(first);
  selection.ids.delete('denied');
  await pending;
  assert.equal(runs.length, 1);
});

test('1662 folder requests fence each root, count whole trees and undo only confirmed deletes in reverse order', async () => {
  const { outline, outcome, links, selection } = setup();
  selection.folderIds.add('Work');
  const plan = railArchivePlan(outline, outcome, links[0], true);
  const requests = [];
  const commands = { async send(_, request) {
    requests.push(request);
    const { folder_id, workspace_id, operation_id } = request.target;
    if (operation_id) return { result: { workspace_id, folder: { id: operation_id }, undo_of: operation_id } };
    return { operation_id: folder_id, result: { folder_id, workspace_id, folder_name: folder_id, undo: { operation_id: folder_id },
      topics_archived: 1, topics_kept: Number(folder_id === 'Work'), folders_deleted: folder_id === 'Trips' ? 2 : 1 } };
  } };
  await deleteRailFolders(plan, selection, outcome, {}, commands, () => true);
  assert.deepEqual(requests, ['Trips', 'Work'].map(folder_id => ({ kind: 'folder.delete', target: { workspace_id: 'w', folder_id },
    args: { archive_topics: true }, expected: { folder_revision: 7 } })));
  assert.equal(railArchiveWords(plan, [{}], 0, 0), 'Archived 3 topics, deleted 3 folders · 1 kept');
  assert.deepEqual(await restoreRailFolders(plan, selection, {}, commands, () => true),
    { restored: 2, refused: [], unknown: [] });
  assert.deepEqual(requests.slice(2).map(r => [r.kind, r.target.operation_id]), [['folder.edit_undo', 'Work'], ['folder.edit_undo', 'Trips']]);
  const single = railArchivePlan(outline, outcome, links[0], false);
  await deleteRailFolders(single, selection, outcome, {}, commands, () => true);
  assert.equal(railArchiveWords(single, [], 0, 0), 'Deleted “Trips” · archived 1 topic');
});

test('1662 a refused folder, a malformed receipt and a lost reply never offer invented inverses', async () => {
  const { outline, outcome, links, selection } = setup();
  const plan = railArchivePlan(outline, outcome, links[0], false);
  for (const send of [
    async () => { throw Object.assign(Error('refused'), { receipt: { status: 'rejected' } }); },
    async () => ({ operation_id: 'mine', result: { workspace_id: 'w', folder_id: 'Trips', folder_name: 'Trips',
      undo: { operation_id: 'unrelated' }, topics_archived: 5, topics_kept: 1, folders_deleted: 2 } }),
    async () => { throw Error('lost'); },
  ]) await deleteRailFolders(plan, selection, outcome, {}, { send }, () => true);
  assert.equal(railArchiveWords(plan, [], 0, 0), '1 failed · 2 unconfirmed');
  assert.deepEqual(plan.deleted, []);
});

test('1662 a reload cannot take focus back from the reader or a different page', async () => {
  const { outline, outcome, links } = setup();
  const plan = railArchivePlan(outline, outcome, links[0], false);
  const handles = outline.handles;
  const focused = [];
  for (const link of links) link.focus = () => focused.push(link);
  outline.reloadTopicPlacements = async () => { outline.doc.activeElement = {}; };
  await refreshRailArchive(outline, handles, outcome, plan);
  outline.reloadTopicPlacements = async () => { outline.handles = {}; };
  await refreshRailArchive(outline, handles, outcome, plan, railFocus(outline));
  assert.deepEqual(focused, []);
});

test('1662 Undo gives a newly drawn topic the rail tab stop before focusing it', async () => {
  const { outline, outcome, links } = setup();
  const prior = links[5], restored = links[4];
  const plan = railArchivePlan(outline, outcome, restored, false);
  prior.tabIndex = 0;
  outline.doc.activeElement = prior;
  const tree = outline.tree = Object.assign(Object.create(KeyTree.prototype), {
    doc: outline.doc, current: prior, currentKey: 'stay',
    list: () => [prior, restored].map(el => ({ el, key: el.dataset.topicId })),
  });
  for (const el of [prior, restored]) el.getAttribute = () => el.tabIndex == null ? null : String(el.tabIndex);
  outline.reloadTopicPlacements = async () => {
    // A rail link has data-href but no native href or tab stop until the tree visits it.
    restored.dataset.href = '?topic=other';
    restored.focus = () => { if (restored.tabIndex != null) outline.doc.activeElement = restored; };
  };
  await refreshRailArchive(outline, outline.handles, outcome, plan, railFocus(outline));
  assert.equal(outline.doc.activeElement, restored);
  assert.equal(tree.currentKey, 'other');
  assert.equal(restored.tabIndex, 0);
  assert.equal(prior.tabIndex, -1);
});

test('1662 the reading row temporarily holds focus for a deleted folder until the next row is ready', async () => {
  for (const timing of ['before', 'during', 'user']) {
    const { outline, outcome, links } = setup();
    const focused = [];
    const tree = outline.tree = { current: links[0], currentKey: 'Trips',
      rowOf: el => ({ el }), go: (row, { ring }) => focused.push([row.el, ring]) };
    const plan = railArchivePlan(outline, outcome, links[0], false);
    const fallback = () => { tree.current = outline.doc.activeElement = links[5]; };
    if (timing === 'before') fallback();
    outline.reloadTopicPlacements = async () => {
      fallback();
      if (timing === 'user') tree.currentKey = 'stay';
    };
    await refreshRailArchive(outline, outline.handles, outcome, plan);
    assert.deepEqual(focused, timing === 'user' ? [] : [[links[4], true]]);
  }
});

test('1662 Undo honors focus changes during the inverse and still refreshes placements', async () => {
  for (const move of ['none', 'composer', 'another row', 'return to rail', 'fallback']) {
    const { outline, outcome, links } = setup();
    const focused = [];
    const tree = outline.tree = { current: links[0], currentKey: 'Trips',
      rowOf: el => ({ el }), go: row => focused.push(row.el) };
    const plan = railArchivePlan(outline, outcome, links[0], false);
    tree.current = outline.doc.activeElement = links[4];
    tree.currentKey = 'other';
    if (move === 'return to rail') outline.doc.activeElement = {};
    const activation = railFocus(outline);
    if (move === 'return to rail') outline.doc.activeElement = tree.current;
    if (move === 'composer') outline.doc.activeElement = {};
    if (move === 'another row' || move === 'fallback') tree.current = outline.doc.activeElement = links[5];
    if (move === 'another row') tree.currentKey = 'stay';
    let refreshed = 0;
    outline.reloadTopicPlacements = async () => { ++refreshed; };
    await refreshRailArchive(outline, outline.handles, outcome, plan, activation);
    assert.equal(refreshed, 1, move);
    assert.deepEqual(focused, move === 'none' || move === 'fallback' ? [links[0]] : [], move);
  }
});

test('1662 Undo names the tree that conflicted and distinguishes a lost answer', async () => {
  const { selection } = setup();
  const deleted = ['Trips', 'Work', 'Bookings'].map(name => ({ folder_id: name, folder_name: name,
    workspace_id: 'w', undo: { operation_id: name } }));
  const commands = { async send(_, { target }) {
    if (target.operation_id === 'Trips') throw Object.assign(Error('changed'), { receipt: { status: 'rejected' } });
    if (target.operation_id === 'Work') throw Error('lost');
    return { result: { folder: { id: 'Bookings' }, undo_of: 'Bookings', workspace_id: 'w' } };
  } };
  const report = await restoreRailFolders({ deleted }, selection, {}, commands, () => true);
  assert.equal(railRestoreWords(report.restored, 3, report),
    'Restored 1 of 3 changes. Couldn’t restore “Trips”. Couldn’t confirm Undo for “Work”.');
});

test('1662 archived footer rows do not consume a shortcut or become the next archive target', () => {
  const { outline, outcome, links } = setup();
  const active = links[5], old = row('old');
  links.splice(0, links.length, active, old);
  outline.loadedTopic = link => ({ archived: link === old });
  outline.doc.activeElement = old;
  assert.equal(railDeleteTarget(outline, { key: 'Backspace', metaKey: true, target: old }), undefined);
  assert.deepEqual(railArchivePlan(outline, outcome, active, false).next, []);
});

test('1662 menu Archive keeps its standard command when a pending folder edit blocks batching', async () => {
  const { outline, selection, links } = setup();
  selection.ready = () => false;
  outline.handles.bootstrap.authority = { authority_id: 'a', authority_epoch: 1 };
  const writes = [];
  outline.reload = () => {};
  const menus = Object.assign(Object.create(OutlineMenus.prototype), { outline, notice() {},
    commands: { send: async (_, request) => writes.push(request) } });
  await menus.topicAction({ id: 'stay', archived: false }, 'archive', outline.handles, links[5]);
  assert.deepEqual(writes.map(({ target, args }) => [target, args]), [[{ topic_id: 'stay' }, { archived: true }]]);
});

test('1662 a tree closes only a confirmed archived home, and never hijacks a later navigation', async () => {
  for (const mode of ['archived', 'alias', 'kept', 'changed', 'wrong-reader', 'unavailable']) {
    const { outline, outcome, selection, links } = setup();
    const { handles } = outline;
    outline.run = 1;
    outcome.item = { title: 'Outcome' };
    outcome.folders.selectedHome = { id: 'air', home: mode === 'alias' ? 'Work' : 'Bookings' };
    outline.currentTopicIn = () => ({ id: 'air', archived: false });
    const rail = railArchivePlan(outline, outcome, links[0], false);
    handles.route = { kind: 'topic', id: 'air' };
    handles.navigationCurrent = () => () => mode !== 'changed';
    handles.view = async () => ({ instance_id: mode === 'wrong-reader' ? 'elsewhere' : 'i',
      topic: { id: 'air', workspace_id: 'w', archived: mode !== 'kept' } });
    const failure = new Error('The topic could not be read.');
    if (mode === 'unavailable') handles.view = async () => { throw failure; };
    const destinations = [], reports = [], notices = [];
    handles.open = async target => {
      destinations.push(target);
      ++outline.run;
      outline.handles = { ...handles, route: target };
    };
    const menus = Object.assign(Object.create(OutlineMenus.prototype), { outline,
      notice: error => notices.push(error),
      showTopicBatchResult: (_, report) => reports.push(report),
      commands: { send: async () => ({ operation_id: 'op', result: { workspace_id: 'w', folder_id: 'Trips',
        folder_name: 'Trips', undo: { operation_id: 'op' }, topics_archived: 1, topics_kept: 1, folders_deleted: 2 } }) } });
    await menus.runTopicBatch(handles, selection, outcome, { rail, entries: [], field: 'archived', value: true }, () => true);
    assert.deepEqual(destinations, mode === 'archived' ? [{ kind: 'workspace', id: 'w' }] : [], mode);
    assert.equal(notices.length, mode === 'unavailable' ? 1 : 0, mode);
    if (mode === 'unavailable') assert.equal(notices[0].cause, failure);
    assert.equal(reports.length, 1, mode);
    assert.equal(reports[0].choice.rail.deleted.length, 1, mode);
  }
});
