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

function setup({ changes, page } = {}) {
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
  const list = topicList({ api, bootstrap, busy() {}, paint: (...args) => paints.push(args),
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
  assert.deepEqual(seen, [[10,10],[10,10]]);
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

test('closing during a held folder read restores the closed row before the late response', async () => {
  const started = Promise.withResolvers(), gate = Promise.withResolvers();
  const { list, paints, errors } = setup({ async page(args) {
    if (args.folder_id) {
      started.resolve();
      await gate.promise;
      return { items: [row('inside')] };
    }
    return { items: [], folders: [{ id: 'garden', name: 'Garden', parent_id: null }] };
  } });
  const folder = () => paints.at(-1)[0][0];
  await list.show('w');
  assert.equal(folder().expanded, false);
  const opening = list.toggle('garden');
  await started.promise;
  assert.equal(folder().loading, true);
  const closing = list.toggle('garden');
  assert.equal(folder().expanded, false);
  gate.resolve();
  await Promise.all([opening, closing]);
  assert.equal(folder().expanded, false);
  assert.equal(paints.at(-1)[0].length, 1);
  assert.deepEqual(errors, []);
});

for (const after of ['wait', 'close', 'retire', 'forbidden']) {
  test('an unfinished opening retains its count and retries only while wanted: ' + after, async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    let reads = 0;
    const { list, paints, errors } = setup({ page(args) {
      if (!args.folder_id) return { items: [], folders: [{ id: 'garden', name: 'Garden', parent_id: null }] };
      if (++reads === 1) return { error: { code: after === 'forbidden' ? 'FORBIDDEN' : 'SERVER_BUSY' } };
      return { items: [row('inside')] };
    } });
    await list.show('w');
    await list.toggle('garden');
    const failed = paints.at(-1)[0][0];
    assert.equal(failed.expanded, true);
    assert.equal(failed.unloaded, true);
    assert(!failed.loading);
    assert.equal(errors.length, after === 'forbidden' ? 1 : 0);
    if (after === 'close') await list.toggle('garden');
    if (after === 'retire') list.clear();
    t.mock.timers.tick(3000);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(reads, after === 'wait' ? 2 : 1);
    if (after === 'wait') {
      assert(!paints.at(-1)[0][0].unloaded);
      assert.equal(paints.at(-1)[0][1].id, 'inside');
    }
  });
}

test('opening and closing a sibling keeps the first folder busy through a queued refresh', async () => {
  const started = Promise.withResolvers(), gate = Promise.withResolvers();
  const second = Promise.withResolvers(), resume = Promise.withResolvers();
  let first = true;
  const { list, paints, errors } = setup({ async page({ folder_id }) {
    if (!folder_id) return { items: [], folders: [
      { id: 'walks', name: 'Walks', parent_id: null },
      { id: 'pier', name: 'West dock', parent_id: null },
    ] };
    if (folder_id === 'walks' && first) {
      first = false;
      started.resolve();
      await gate.promise;
      return { error: { code: 'SERVER_BUSY' } };
    }
    if (folder_id === 'pier') {
      second.resolve();
      await resume.promise;
    }
    return { items: [row(folder_id + '-child')] };
  } });
  const loading = () => paints.at(-1)[0].filter(item => item.loading).map(item => item.folder.id);
  await list.show('w');
  const opening = list.toggle('walks');
  await started.promise;
  list.toggle('pier');
  assert.deepEqual(loading(), ['walks', 'pier']);
  list.toggle('pier');
  assert.deepEqual(loading(), ['walks']);
  list.toggle('pier');
  gate.resolve();
  await second.promise;
  assert.deepEqual(loading(), ['walks', 'pier']);
  resume.resolve();
  await opening;
  assert.deepEqual(loading(), []);
  assert.deepEqual(paints.at(-1)[0].filter(item => item.id).map(item => item.id), ['walks-child', 'pier-child']);
  assert.deepEqual(errors, []);
});

test('a late refusal of a closed folder does not show Retry while the queued pass waits', async () => {
  const started = Promise.withResolvers(), gate = Promise.withResolvers();
  const queued = Promise.withResolvers(), resume = Promise.withResolvers();
  let hold = false;
  const { list, paints, errors } = setup({
    async page({ folder_id }) {
      if (!folder_id) return { items: [], folders: [{ id: 'walks', name: 'Walks', parent_id: null }] };
      started.resolve();
      await gate.promise;
      return { error: { code: 'SERVER_BUSY' } };
    },
    async changes(windows) {
      if (hold) {
        queued.resolve();
        await resume.promise;
      }
      return { windows: windows.map(w => windowPage(w)), topics: [] };
    },
  });
  await list.show('w');
  const opening = list.toggle('walks');
  await started.promise;
  hold = true;
  list.toggle('walks');
  gate.resolve();
  await queued.promise;
  assert.deepEqual(errors, []);
  assert.equal(paints.at(-1)[0][0].expanded, false);
  resume.resolve();
  await opening;
  assert.deepEqual(errors, []);
});
