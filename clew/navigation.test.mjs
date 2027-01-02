import assert from 'node:assert/strict';
import test from 'node:test';
import { folderState, folderTree, outlineRows } from './src/folders.mjs';
import { byDay, shelfTotals, threadPinCounts } from './src/thread-list.mjs';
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

test('inclusive active list uses its own bounded cursor and carries Keep rows without filing them', async () => {
  const calls = [];
  const read = async (name, args) => {
    calls.push({ name, args });
    return { topic_id: 't', items: [{ root_id: 'm', title: 'Still active', kept: true,
      placement: { observed_through: 7 }, activity_ms: 101, unread: 2 }], next_cursor: [7, 4] };
  };
  const page = await listPage(read, 't', 'Open', [9, 5], null, 24, true);
  assert.deepEqual(calls, [{ name: 'topic_open_dossiers', args: { topic_id: 't', limit: 24, cursor: [9, 5] } }]);
  assert.equal(page.rows[0].newest, 7);
  assert.deepEqual(page.rows[0].menuTarget, { id: 'm', through: 7, aside: undefined, kept: true, blocked: false });
  assert.equal(page.rows[0].title, 'Still active');
  assert.equal(page.rows[0].count, 2);
  assert.deepEqual(page.next, [7, 4]);
  await assert.rejects(listPage(read, 't', 'Open', page.next, null, 24, true));
  await assert.rejects(listPage(read, 'other', 'Open', null, null, 24, true));
});

test('finished topic pages request ten rows per fold and reject overlong responses', async () => {
  for (const group of ['Done', 'Archived']) {
    const read = async (name, args) => {
      assert.equal(name, 'dossier_archive');
      assert.deepEqual(args, { topic_id: 't', limit: 10, fold: group.toLowerCase() });
      return { topic_id: 't', items: Array.from({ length: 11 }, (_, n) =>
        ({ message_id: String(n), aside_done: group === 'Done', activity_ms: n + 1 })), next_cursor: null };
    };
    await assert.rejects(listPage(read, 't', group, null, null, 10), /confirm/);
  }
});

test('thread marks count only live pins with a thread on this page', () => {
  const pins = ['message', 'dossier', 'cover', 'file', 'picture'].map(kind => ({ kind, root_id: 'one' }));
  pins.push({ root_id: 'two', kind: 'message' }, { kind: 'page' }, { root_id: 'one', gone: true },
    { root_id: 'two', moved: true }, { root_id: 'three', trashed: true });
  assert.deepEqual([...threadPinCounts(pins)], [['one', 5], ['two', 1]]);
  assert.equal(threadPinCounts([]).size, 0);
});

test('Done and Archived retain their own action boundaries without reading any extra roots', async () => {
  for (const group of ['Done', 'Archived', 'Trash']) {
    const calls = [];
    const archive = { message_id: 'm', aside_revision: 3, latest: 12, through: 7,
      ...(group === 'Done' && { aside_done: { operation_id: 'd' } }) };
    const read = async (name, args) => {
      calls.push([name, args]);
      if (name === 'topic_messages') return { items: [{ id: 'm', sent_ms: 6 }] };
      return { topic_id: 't', items: [archive] };
    };
    const { rows: [row] } = await listPage(read, 't', group, null, null, 10);
    assert.equal(row.ms, 6);
    assert.deepEqual(calls, [[group === 'Trash' ? 'dossier_trash' : 'dossier_archive',
      { topic_id: 't', limit: 10, ...(group !== 'Trash' && { fold: group.toLowerCase() }) }],
    ['topic_messages', { topic_id: 't', message_ids: ['m'] }]]);
    if (group === 'Trash') assert.equal(row.menuTarget, undefined);
    else assert.deepEqual(row.menuTarget, { id: 'm', through: 12, aside: 3, filed: group });
  }
});
