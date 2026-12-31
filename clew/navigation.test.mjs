import assert from 'node:assert/strict';
import test from 'node:test';
import { folderState, folderTree, outlineRows } from './src/folders.mjs';
import { byDay, shelfTotals } from './src/thread-list.mjs';
import { listPage } from './src/thread-overview.mjs';

test('folder disclosure shares the existing reader and tab key, including old marks and blocked storage', () => {
  const data = new Map(), tab = () => ({ getItem: key => data.get(key), setItem: (key, value) => data.set(key, value) });
  const bootstrap = { actor: 'me', instance_id: 'here' };
  const key = 'aim-next.folder-open.["here","me"]';
  data.set(key, '{"a":true}');
  const state = folderState(bootstrap, tab);
  assert(state.open('a'));
  assert(!state.open('b'));
  state.set('b', true);
  assert.deepEqual(JSON.parse(data.get(key)), { every: null, marks: { a: true, b: true } });
  assert(!folderState({ ...bootstrap, actor: 'someone' }, tab).open('b'));
  const blocked = folderState(bootstrap, () => { throw Error('denied'); });
  blocked.set('a', true);
  assert.equal(blocked.open('a'), true);
});

test('mixed ranks, identically named folders and topics, nested homes and aliases stay distinct', () => {
  const tree = folderTree([{ id: 'a', name: 'Next', parent_id: null }, { id: 'x', name: 'Seeds', parent_id: 'a' }]);
  const level = (ids, order = [], next = null) => ({
    rows: new Map(ids.map(id => [id, { id }])), order: { ids: order, level: true }, next });
  const levels = new Map([[null, level(['b', 'a'], ['topic:a', 'folder:a', 'topic:b'])],
    ['a', level(['t'])], ['x', level(['a'], [], 'older')]]);
  const shown = open => outlineRows(tree, levels, { open }).map(row =>
    row.folder?.name ?? row.more ?? [row.parentFolder, row.id]);
  assert.deepEqual(shown(() => false), [[undefined, 'a'], 'Next', [undefined, 'b']]);
  assert.deepEqual(shown(() => true), [[undefined, 'a'], 'Next', 'Seeds', ['x','a'], 'x', ['a','t'], [undefined, 'b']]);
  assert.throws(() => folderTree([{ id: 'a', name: 'Loop', parent_id: 'a' }]));
});

test('day headings use local dates, with reader order inside each day and exclusive totals', () => {
  const at = (day, hour = 12) => new Date(2026, 11, day, hour).getTime();
  const days = byDay([23, 29, 30, 28, 30].map((day, id) => ({ id, ms: at(day, id + 1) })), at(30));
  assert.deepEqual(days.map(day => day.group), ['Today', 'Yesterday', 'Monday', 'Last week']);
  assert.deepEqual(days[0].items.map(row => row.id), [2, 4]);
  assert.deepEqual(shelfTotals({ archived: 8, done: 3, trashed: 2 }), { Done: 3, Archived: 5, Trash: 2 });
});

test('folds use bounded, distinct views and reject foreign or misfiled rows and stuck cursors', async () => {
  const queries = [];
  const read = async (name, args) => {
    if (name === 'topic_messages') return { topic_id: 't', items: [{ id: 'm', sent_ms: 4 }] };
    queries.push([name, args.fold]);
    return { topic_id: 't', items: [{ message_id: 'm', name: 'Name', aside_done: name === 'dossier_archive' }],
      next_cursor: null };
  };
  assert.equal((await listPage(read, 't', 'Done')).rows[0].id, 'm');
  await listPage(read, 't', 'Trash');
  await assert.rejects(listPage(read, 't', 'Archived'));
  await assert.rejects(listPage(read, 'foreign', 'Done'));
  await assert.rejects(listPage(async () => ({ topic_id: 't', items: [{ root_id: 'x' }], next_cursor: [2] }),
    't', 'Open', [2]));
  assert.deepEqual(queries.slice(0, 3), [['dossier_archive','done'], ['dossier_trash',undefined], ['dossier_archive','archived']]);
});
