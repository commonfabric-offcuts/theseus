import assert from 'node:assert/strict';
import test from 'node:test';

import { OpenDossiers } from '../web/open-dossiers.mjs';

const rows = Array.from({ length: 53 }, (_, index) => ({ root_id: `m-${index + 1}` }));
const firstPage = rows.slice(0, 40);
const remainingPage = rows.slice(40);
const oldCursor = 'old cursor';
const freshCursor = 'fresh cursor';

function roster(read, dirty) {
  return Object.assign(Object.create(OpenDossiers.prototype), {
    read,
    dirty,
    epoch: 0,
    countAt: 1,
    items: new Map(firstPage.map(row => [row.root_id, row])),
    archiveFolds: new Map(),
    cursor: oldCursor,
    moreRequest: null,
    seen: () => true,
    readCurrent: () => true,
    paint() {},
    shown() {},
    setCount(count, at) {
      this.count = count;
      this.countAt = at;
    },
  });
}

function response(items, open, nextCursor = null) {
  return { items, counts: { open }, next_cursor: nextCursor, commit_seq: 2 };
}

test('Open dossiers counts kept rows without adding them to the feed total', async () => {
  const kept = { ...firstPage[0], starred: true, kept: true };
  const items = [kept, ...firstPage.slice(1)];
  const list = roster(async () => ({
    ...response(items, items.length - 1),
    counts: { open: items.length - 1, archived: 0, open_dossiers: items.length },
  }), true);
  await list.load();
  assert.equal(list.count, items.length);
  assert.equal(list.listCount, items.length);
  assert.equal(list.items.get(kept.root_id).kept, true);
});

test('retry replays a failed archive refresh before serving queued Show more', async () => {
  const archived = rows[8];
  const open = rows.filter(row => row !== archived);
  const pending = Promise.withResolvers();
  const calls = [];
  const list = roster(async options => {
    calls.push(options);
    if (calls.length === 1) return pending.promise;
    if (options.cursor === oldCursor) return response(remainingPage, open.length);
    if (options.cursor === freshCursor) return response(open.slice(40), open.length);
    return response(open.slice(0, 40), open.length, freshCursor);
  }, true);

  const refresh = list.load();
  const more = { offset: list.items.size, focus: null };
  list.moreRequest = more;
  const failure = new Error('archive refresh failed');
  pending.reject(failure);
  await refresh;

  assert.deepEqual([...list.items.values()], firstPage);
  assert.equal(list.error, failure);
  assert.equal(list.moreRequest, more);

  await list.load();

  assert.deepEqual(calls, [{ limit: 40 }, { limit: 40 }, { limit: 40, cursor: freshCursor }]);
  assert.deepEqual([...list.items.values()], open);
  assert.equal(list.count, 52);
  assert.equal(list.error, null);
  assert.equal(list.moreRequest, null);
});

test('retry of a failed append can continue from the still-current cursor', async () => {
  const calls = [];
  const list = roster(async options => {
    calls.push(options);
    if (calls.length === 1) throw new Error('append failed');
    return response(remainingPage, rows.length);
  }, false);
  list.moreRequest = { offset: list.items.size, focus: null };

  await list.load();
  assert.deepEqual([...list.items.values()], firstPage);
  assert.match(list.error.message, /append failed/);

  await list.load();

  assert.deepEqual(calls, Array.from({ length: 2 }, () => ({ limit: 40, cursor: oldCursor })));
  assert.deepEqual([...list.items.values()], rows);
  assert.equal(list.error, null);
  assert.equal(list.moreRequest, null);
});
