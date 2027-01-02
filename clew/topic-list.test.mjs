import test from 'node:test';
import assert from 'node:assert/strict';
import { topicList } from './src/topic-list.mjs';

const bootstrap = { instance_id: 'board', actor: 'reader',
  authority: { authority_id: 'test', authority_epoch: 1 }, limits: { page_max: 20 } };
const row = (id = 'a', unread = 0, workspace_id = 'w') =>
  ({ id, title: id.toUpperCase(), workspace_id, unread, list_position: 5 });
const key = (resource_kind, resource_id, seq) => ({ resource_kind, resource_id, seq, version: 1 });
function windowPage({ scope, cursor }, items = [], through = 10, more = false) {
  const versions = scope.kind === 'actor' ? {} : { workspace: 1, notebook: 0 };
  const end = { v: 1, kind: 'checkpoint', instance_id: 'board', actor_id: 'reader',
    ...bootstrap.authority, scope, after_seq: through };
  return { scope, instance_id: 'board', baseline: !cursor, items, has_more: more,
    checkpoint: more ? null : end, covered_versions: more ? null : versions,
    continuation: more ? { ...end, kind: 'continuation', through_seq: through, covered_versions: versions,
      after_seq: items.at(-1).seq } : null };
}

function setup({ changes, page, selected, busy = () => {} } = {}) {
  const calls = [], paints = [], errors = [];
  const api = { async view(name, args, options) {
    calls.push({ name, args, options });
    const reply = response => ({ instance_id: 'board', ...response });
    if (name === 'workspaces') return reply({ items: [{ id: 'w' }] });
    if (name === 'workspace') return reply({ workspace: { id: args.workspace_id, title: args.workspace_id } });
    if (name === 'workspace_topics') return reply(page ? await page(args) : { items: [row()] });
    assert.equal(name, 'changes');
    if (args.project && changes) return reply(await changes(args.windows));
    return reply({ windows: args.windows.map(w => windowPage(w)), topics: [] });
  } };
  const list = topicList({ api, bootstrap, busy, selected, paint: (...args) => paints.push(args),
    failed(error) { if (error) errors.push(error); } });
  return { list, calls, paints, errors, reads: () => calls.filter(call => call.name === 'workspace_topics').length };
}

test('one bounded read serves repeated visits and a queued update while the first page is outstanding', async () => {
  const started = Promise.withResolvers(), gate = Promise.withResolvers();
  const { list, paints, reads, errors } = setup({
    async page(args) {
      started.resolve(args);
      await gate.promise;
      return { conversation_topic: row('discussion'), items: [row(), row('foreign', 1, 'other')] };
    },
    changes(windows) {
      return { windows: windows.map(w => windowPage(w, w.scope.kind === 'workspace' ? [key('topic','a',11)] : [], 11)),
        topics: [row('a',3)] };
    },
  });
  const first = list.show();
  assert.deepEqual(await started.promise, { workspace_id: 'w', limit: 20, scope: 'root', order_scope: 'level' });
  list.show('w');
  list.refresh();
  gate.resolve();
  await first;
  for (let i = 0; i < 100; ++i) await list.show('w');
  assert.equal(reads(), 1);
  assert.deepEqual(paints.map(([rows]) => rows.map(r => [r.id,r.unread])),
    [[['discussion',0],['a',0]], [['discussion',0],['a',3]]]);
  assert.deepEqual(errors, []);
});

test('late pages cannot cross outcomes, and a different board cannot supply a list', async () => {
  const started = Promise.withResolvers(), gate = Promise.withResolvers();
  const { list, calls, paints, errors } = setup({
    async page({ workspace_id: id }) {
      if (id === 'old') { started.resolve(); await gate.promise; }
      if (id === 'wrong') return { instance_id: 'other', items: [row('wrong',0,id)] };
      return { items: [row(id,0,id)] };
    },
  });
  const old = list.show('old');
  await started.promise;
  await list.show('new');
  gate.resolve();
  await old;
  assert(calls[0].options.signal.aborted);
  assert.equal(paints.at(-1)[1], 'new');
  await list.show('wrong');
  assert.deepEqual(paints.at(-1)[0], []);
  assert.equal(errors[0].code, 'INVALID_FRESHNESS_VIEW');
});

test('an actor continuation keeps the workspace for projections without advancing its finished checkpoint', async () => {
  const seen = [];
  const { list, paints, reads, errors } = setup({ changes(windows) {
    seen.push(windows.map(w => [w.scope.kind,w.cursor?.after_seq]));
    if (seen.length === 1) return { windows: windows.map(w => w.scope.kind === 'actor' ?
      windowPage(w,[key('draft','x',11)],15,true) : windowPage(w,[],15)), topics: [] };
    if (seen.length === 2) return { windows: windows.map(w => w.scope.kind === 'actor' ?
      windowPage(w,[key('delivery','d',14)],15) : windowPage(w,[],19)), topics: [row('a',4)] };
    return { windows: windows.map(w => windowPage(w,[key('memory','note',18)],20)), topics: [] };
  } });
  await list.show('w');
  await list.refresh();
  await list.refresh();
  assert.deepEqual(errors, []);
  assert.deepEqual(seen[1], [['actor',11],['workspace',undefined]]);
  assert.deepEqual(seen[2], [['workspace',15],['actor',15]]);
  assert.equal(paints.length, 2);
  assert.equal(paints.at(-1)[0][0].unread, 4);
  assert.equal(reads(), 1);
});

test('a fresh list size refusal does not reissue the same read', async () => {
  const { list, errors, reads } = setup({ page: () => ({ error: { code: 'VIEW_TOO_LARGE' } }) });
  await list.show('w');
  assert.equal(reads(), 1);
  assert.equal(errors[0].details.error.code, 'VIEW_TOO_LARGE');
});

test('a size refusal on saved change cursors reopens from a fresh baseline', async () => {
  const { list, calls, errors, reads } = setup({ changes: () => ({ error: { code: 'VIEW_TOO_LARGE' } }) });
  await list.show('w');
  await list.refresh();
  assert.deepEqual(calls.filter(call => call.name === 'changes').map(call => Boolean(call.args.project)),
    [false, true, false]);
  assert.equal(reads(), 2);
  assert.deepEqual(errors, []);
});

test('restoring a topic menu re-reads only the pages already shown at its level', async () => {
  const page = ({ cursor }) => cursor ? { items: [row('b')], next_cursor: 'more' } :
    { items: [row('a')], next_cursor: 'next' };
  const previous = setup({ page });
  await previous.list.show('w');
  await previous.list.more();
  const pages = previous.list.loaded();
  assert.equal(pages, 2);
  const { list, paints, reads, errors } = setup({ page });
  await list.show('w', { pages });
  assert.equal(reads(), 2);
  assert.deepEqual(paints, [[[row('a'), row('b')], 'w', true]]);
  assert.deepEqual(errors, []);
  const otherLevel = setup({ page });
  await otherLevel.list.show('w', { pages, parentFolder: 'another' });
  assert.equal(otherLevel.reads(), 1);
});

test('a menu restores its nested level even without tab storage, then respects a collapse', async () => {
  const folders = [{ id: 'outer', parent_id: null, name: 'Outer' },
    { id: 'inner', parent_id: 'outer', name: 'Inner' },
    { id: 'other', parent_id: null, name: 'Other' }];
  const { list, paints, reads, errors } = setup({ page: ({ folder_id }) => folder_id ?
    { items: folder_id === 'inner' ? [row('b')] : [] } : { folders, items: [] } });
  await list.show('w', { topic: 'b', parentFolder: 'inner' });
  assert.equal(reads(), 3);
  assert.deepEqual(paints.at(-1)[0].find(item => item.id === 'b'),
    { ...row('b'), parentFolder: 'inner', depth: 2 });
  await list.toggle('outer');
  assert.equal(paints.at(-1)[0].some(item => item.id === 'b'), false);
  assert.deepEqual(errors, []);
});

test('a failed next page leaves both changes and page cursor available for retry', async () => {
  const seen = [];
  let blocked = true;
  const { list, paints, errors, reads } = setup({
    page({ cursor }) {
      if (!cursor) return { items: [row()], next_cursor: 'older' };
      assert.equal(cursor, 'older');
      if (blocked) { blocked = false; throw Error('busy'); }
      return { items: [row('b')] };
    },
    changes(windows) {
      seen.push(windows.map(w => w.cursor.after_seq));
      return { windows: windows.map(w => windowPage(w,[],11)), topics: [row('a',7)] };
    },
  });
  await list.show('w');
  await list.more();
  assert.equal(errors[0].message, 'busy');
  assert.equal(paints.length, 1);
  await list.refresh();
  assert.deepEqual(seen, [[10,10]], 'the press leaves both change cursors untouched');
  assert.equal(reads(), 3);
  assert.deepEqual(paints.at(-1), [[row('a',7),row('b')], 'w', false]);
});

test('only a membership or saved order change requires a new list, not a draft or changed count', async () => {
  let step = 0;
  const { list, paints, reads, errors } = setup({
    page: () => ({ items: step >= 3 ? [row('c'),row('a')] : [row('a')],
      order: { ids: step === 4 ? ['a','c'] : [], revision: step } }),
    changes(windows) {
      step++;
      const id = ['','x','a','c','w'][step];
      const kind = ['','draft','mark','topic','topic_order'][step];
      const projected = step === 2 ? [row('a',4)] : step === 3 ? [row('c')] : [];
      return { windows: windows.map(w => windowPage(w, w.scope.kind === (step === 3 ? 'workspace' : 'actor')
        ? [key(kind,id,10 + step)] : [],10 + step)), topics: projected };
    },
  });
  await list.show('w');
  for (const count of [1,1,2,3]) { await list.refresh(); assert.equal(reads(), count); }
  assert.deepEqual(errors, []);
  assert.equal(paints.length, 4);
  assert.deepEqual(paints.at(-1)[0].map(item => item.id), ['a','c']);
});

test('returning to an outcome checks both scopes before reusing levels and clearing drops the cache', async () => {
  const blocked = Promise.withResolvers(), resume = Promise.withResolvers();
  const { list, paints, reads, errors } = setup({
    page: ({ workspace_id }) => ({ items: [row(workspace_id, 0, workspace_id)] }),
    async changes(windows) {
      blocked.resolve(windows.map(w => w.scope.kind));
      await resume.promise;
      return { windows: windows.map(w => windowPage(w, [], 11)), topics: [row('w', 2)] };
    },
  });
  await list.show('w');
  await list.show('other');
  const returning = list.show('w');
  assert.deepEqual(await blocked.promise, ['workspace','actor']);
  assert.deepEqual(paints.at(-1)[0], []);
  resume.resolve();
  await returning;
  assert.deepEqual(paints.at(-1)[0], [row('w',2)]);
  assert.equal(reads(), 2);
  list.clear();
  await list.show('w');
  assert.equal(reads(), 3);
  assert.deepEqual(errors, []);
});

test('a truncated tree uses a flat list from the first page through the last cursor', async () => {
  const { list, calls, paints, errors } = setup({
    page(args) {
      if (args.scope) return { items: [row()], folders_truncated: true, folders: [] };
      return args.cursor ? { items: [row('c')] } : { items: [row(),row('b')], next_cursor: 'older' };
    },
  });
  await list.show('w');
  await list.more();
  assert.deepEqual(errors, []);
  assert.deepEqual(calls.filter(call => call.name === 'workspace_topics').map(call => call.args), [
    { workspace_id: 'w', limit: 20, scope: 'root', order_scope: 'level' },
    { workspace_id: 'w', limit: 20 },
    { workspace_id: 'w', limit: 20, cursor: 'older' },
  ]);
  assert.deepEqual(paints.at(-1)[0].map(row => row.id), ['a','b','c']);
});

test('discovery reads one combined baseline and reconciles only on the next refresh', async () => {
  const calls = [], errors = [], rechecks = [];
  const api = { async view(name, args) {
    if (name === 'workspace_topics') return { instance_id: 'board', items: [row('a', 0, args.workspace_id)] };
    assert.equal(name, 'changes');
    calls.push(args.windows.map(w => [w.scope.kind, w.cursor?.after_seq]));
    // A follow committed at 11 is already in the baseline. No key remains.
    return { instance_id: 'board', windows: args.windows.map(w => windowPage(w, [], 11)), topics: [] };
  } };
  const list = topicList({ api, bootstrap, busy() {}, paint() {},
    first() { calls.push('list'); return { id: 'w' }; },
    lookup(id, fromFirst) { assert.equal(fromFirst, id === 'w'); return { id, title: id }; },
    changes(keys, recheckCounts) { assert.deepEqual(keys, []); rechecks.push(recheckCounts); },
    failed(error) { if (error) errors.push(error); },
  });
  await list.show();
  assert.deepEqual(calls, ['list', [['workspace', undefined], ['actor', undefined]]]);
  assert.deepEqual(rechecks, [false]);
  await list.refresh();
  assert.deepEqual(calls[2], [['workspace', 11], ['actor', 11]]);
  await list.refresh();
  await list.show('east');
  await list.refresh();
  assert.deepEqual(errors, []);
  assert.deepEqual(rechecks, [false, true, false, false, false]);
});

test('folder presses supersede quiet retries, close immediately and ignore a late page', async () => {
  const pending = Promise.withResolvers(), opened = Promise.withResolvers();
  const old = Promise.withResolvers(), started = Promise.withResolvers();
  let step = 0, held = true;
  const loads = [];
  const { list, calls, paints, errors } = setup({
    busy(_active, _retryable, actions) { if (actions) loads.push(...actions); },
    changes(windows) {
      if (!step++) { started.resolve(); return old.promise; }
      return { windows: windows.map(w => windowPage(w)), topics: [] };
    },
    page(args) {
      if (!args.folder_id) return { items: [row()], folders: [{ id: 'f', parent_id: null, name: 'Garden' }] };
      if (held) { held = false; opened.resolve(); return pending.promise; }
      return { items: [row('now')] };
    },
  });
  await list.show('w');
  const stale = list.refresh();
  await started.promise;
  list.refresh();
  const refused = calls.at(-1).options;
  assert.equal(refused.readClass, 'background');
  const opening = list.toggle('f');
  const folder = () => paints.at(-1)[0].find(item => item.folder);
  assert.equal(folder().expanded, true);
  assert(refused.signal.aborted);
  await opened.promise;
  const first = calls.at(-1).options;
  assert.equal(first.readClass, 'foreground');
  assert.equal(calls.at(-2).options.readClass, 'background');
  const count = calls.length;
  list.toggle('f');
  assert.equal(folder().expanded, false);
  assert(first.signal.aborted);
  assert.equal(calls.length, count);
  await list.toggle('f');
  assert.equal(folder().expanded, true);
  assert.deepEqual(loads, [{ folder: 'f' }, { folder: 'f' }]);
  assert(paints.at(-1)[0].some(item => item.id === 'now'));
  old.reject(Error('late refusal'));
  pending.resolve({ items: [row('stale')] });
  await Promise.all([stale, opening]);
  assert.deepEqual(errors, []);
  assert.equal(calls.length, count + 2);
  assert.equal(calls.at(-1).options.readClass, 'background', 'resume the interrupted check once');
  assert(!paints.at(-1)[0].some(item => item.id === 'stale'));
  list.toggle('f');
  assert(!paints.at(-1)[0].some(item => item.id === 'now'));
});

test('a failed More press retries the same cursor in the foreground before passive reads resume', async () => {
  let blocked = true;
  const { list, calls, paints, errors } = setup({
    page({ cursor }) {
      if (!cursor) return { items: [row()], next_cursor: 'next' };
      assert.equal(cursor, 'next');
      if (blocked) { blocked = false; throw Error('unavailable'); }
      return { items: [row('next')] };
    },
  });
  await list.show('w');
  const start = calls.length;
  await list.more();
  assert.equal(errors[0].message, 'unavailable');
  await list.retry();
  assert.deepEqual(calls.slice(start).map(c => c.options.readClass), Array(2).fill('foreground'));
  assert.equal(paints.at(-1)[0].at(-1).id, 'next');
  await list.refresh();
  assert.equal(calls.at(-1).options.readClass, 'background');
});

test('opening and closing a folder leaves an overlapping More press intact', async () => {
  const held = Promise.withResolvers(), started = Promise.withResolvers();
  const loads = [];
  const { list, paints, errors } = setup({
    busy(_active, _retryable, actions) { if (actions) loads.push(actions); },
    page({ cursor }) {
      if (!cursor) return { items: [row()], folders: [{ id: 'f', parent_id: null, name: 'Garden' }], next_cursor: 'next' };
      assert.equal(cursor, 'next');
      started.resolve();
      return held.promise;
    },
  });
  await list.show('w');
  const paging = list.more();
  await started.promise;
  const opened = list.toggle('f');
  await list.toggle('f');
  held.resolve({ items: [row('next')] });
  await Promise.all([paging, opened]);
  assert.deepEqual(loads, [[{ more: null }], [{ more: null }, { folder: 'f' }], [{ more: null }]]);
  assert.deepEqual(paints.at(-1)[0].filter(item => !item.folder).map(item => item.id), ['a', 'next']);
  assert.deepEqual(errors, []);
});

test('closing a loading folder preserves arrivals before a passive check can start', async () => {
  const held = Promise.withResolvers(), seen = [];
  const { list, paints, errors } = setup({
    page({ folder_id }) {
      if (folder_id) return held.promise;
      return { items: [row()], folders: [{ id: 'f', parent_id: null, name: 'Garden' }] };
    },
    changes(windows) {
      seen.push(windows.map(w => [w.scope.kind, w.cursor.after_seq]));
      return { windows: windows.map(w => windowPage(w, [], 11)), topics: [row('a', 7)] };
    },
  });
  await list.show('w');
  const opening = list.toggle('f');
  list.refresh();
  list.refresh();
  list.toggle('f');
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(seen, [[['workspace', 10], ['actor', 10]]]);
  assert.equal(paints.at(-1)[0].find(item => item.id === 'a').unread, 7);
  held.resolve({ items: [row('stale')] });
  await opening;
  assert.deepEqual(errors, []);
  assert(!paints.at(-1)[0].some(item => item.id === 'stale'));
});

test('More paints its page while another folder is still waiting and neither overwrites the other', async () => {
  const held = Promise.withResolvers();
  const { list, calls, paints, errors } = setup({
    page({ folder_id, cursor }) {
      if (folder_id) return held.promise;
      if (cursor) return { items: [row('next')] };
      return { items: [row()], folders: [{ id: 'f', parent_id: null, name: 'Garden' }], next_cursor: 'next' };
    },
  });
  await list.show('w');
  const start = calls.length;
  const opening = list.toggle('f');
  const paging = list.more();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(calls.slice(start).map(call => call.args.folder_id ?? call.args.cursor), ['f', 'next']);
  assert(paints.at(-1)[0].some(item => item.id === 'next'));
  held.resolve({ items: [row('child')] });
  await Promise.all([opening, paging]);
  const visible = paints.at(-1)[0].map(item => item.id);
  assert(visible.includes('child') && visible.includes('next'));
  assert.deepEqual(errors, []);
});

test('a receipt during a refused first load does not restart the exhausted read before Retry', async () => {
  const started = Promise.withResolvers(), gate = Promise.withResolvers();
  let blocked = true;
  const { list, paints, errors, reads } = setup({
    async page() {
      if (blocked) {
        started.resolve();
        await gate.promise;
        return { error: { code: 'SERVER_BUSY' } };
      }
      return { items: [row('a', 2)] };
    },
  });
  const first = list.show('w');
  await started.promise;
  list.refresh();
  list.refresh();
  gate.resolve();
  await first;
  assert.equal(reads(), 1);
  assert.equal(errors.length, 1);
  assert.equal(paints.length, 0);
  blocked = false;
  await list.retry();
  assert.equal(reads(), 2);
  assert.equal(paints[0][0][0].unread, 2);
  assert.equal(errors.length, 1);
});

test('closed folders can be found from a deep link or a previously loaded topic without another read', async () => {
  const { list, reads } = setup({
    page({ folder_id }) {
      if (folder_id) return { items: folder_id === 'inner' ? [{ ...row('b'), home: 'inner' }] : [] };
      return { items: [row()], selected_home: { topic_id: 'deep', home: 'inner' },
        folders: [{ id: 'outer', parent_id: null, name: 'Garden' },
          { id: 'inner', parent_id: 'outer', name: 'Notes' }] };
    },
  });
  await list.show('w');
  assert.deepEqual(list.ancestors('deep').map(folder => folder.id), ['inner', 'outer']);
  assert.equal(list.path('deep'), 'w / Garden / Notes');
  assert.deepEqual(list.ancestors('a'), []);
  assert.equal(reads(), 1);
  await list.toggle('outer');
  await list.toggle('inner');
  list.toggle('outer');
  assert.deepEqual(list.ancestors('b').map(folder => folder.id), ['inner', 'outer']);
  assert.equal(reads(), 3);
  list.clear();
  assert.deepEqual(list.ancestors('deep'), []);
});

test('same-outcome Search finds an unopened home without replacing loaded pages or accepting a late selection', async () => {
  let selected = 'harbor';
  const held = Promise.withResolvers();
  const { list, calls, errors, reads, paints } = setup({
    selected: () => selected,
    async page({ selected_topic_id: id, cursor }) {
      if (cursor) return { items: [row('last')] };
      if (id === 'late') await held.promise;
      return { items: [row('harbor')], next_cursor: 'next',
        selected_home: { topic_id: id, home: id === 'harbor' ? null : 'garden' },
        folders: [{ id: 'garden', parent_id: null, name: 'Garden' }] };
    },
  });
  await list.show('w');
  await list.more();
  selected = 'last';
  await list.show('w');
  assert.equal(reads(), 2, 'a loaded row needs no read');
  selected = 'trail';
  await list.show('w');
  assert.equal(list.path('trail'), 'w / Garden');
  assert.equal(reads(), 3);
  const read = calls.at(-1);
  assert.equal(read.options.readClass, 'background');
  assert.deepEqual(read.args, { workspace_id: 'w', limit: 1, scope: 'root',
    order_scope: 'level', selected_topic_id: 'trail' });
  await list.show('w');
  assert.equal(reads(), 3);
  selected = 'late';
  const pending = list.show('w');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(reads(), 4);
  selected = 'trail';
  await list.show('w');
  held.resolve();
  await pending;
  assert.equal(list.path('trail'), 'w / Garden');
  assert.deepEqual(list.ancestors('late'), []);
  assert.deepEqual(paints.at(-1)[0].filter(item => item.id).map(item => item.id), ['harbor', 'last']);
  assert.deepEqual(errors, []);
});
