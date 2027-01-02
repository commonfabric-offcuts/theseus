import test from 'node:test';
import assert from 'node:assert/strict';
import { waitPages, groupWaits } from './src/for-you-list.mjs';

const item = (root, group = 'garden') => ({ root_id: root, workspace_id: group, wait: { message_id: root } });

test('scope the first walk, follow both cursor formats and use one row per thread', async () => {
  const pages = [
    { items: [item('c')], count: 3, elsewhere: 9, next_cursor: 42 },
    { items: [item('b')], count: 3, elsewhere: 9, next_cursor: [23, 11] },
    { items: [item('a')], count: 3, elsewhere: 9, next_cursor: null },
  ];
  const calls = [];
  const page = await waitPages(async (name, args) => {
    assert.equal(name, 'for_you');
    assert.equal(args.workspace_id, 'garden');
    assert.equal(args.window, true);
    calls.push(args.cursor);
    return pages.shift();
  }, 'garden');
  assert.deepEqual(calls, [undefined, 42, [23, 11]]);
  assert.deepEqual(page.items.map(i => i.root_id), ['c', 'b', 'a']);
  assert.equal(page.total, 12);
});

test('an answer during paging restarts once without publishing a partial total', async () => {
  const pages = [
    { items: [item('a')], count: 2, next_cursor: 5 }, { items: [], count: 1 },
    { items: [item('b')], count: 1 },
  ];
  const final = await waitPages(async () => pages.shift());
  assert.deepEqual(final.items, [item('b')]);
  assert.equal(final.total, 1);
  let attempts = 0;
  await assert.rejects(waitPages(async () => {
    attempts++;
    return { items: [item('a'), { ...item('a'), wait: { message_id: 'another' } }], count: 2 };
  }));
  assert.equal(attempts, 2);
});

test('a broken continuation cannot loop or be treated as an empty list', async () => {
  let calls = 0;
  await assert.rejects(waitPages(async () => ({
    items: [item(String(++calls))], count: 8, next_cursor: [23, 11],
  })));
  assert.equal(calls, 2);
  await assert.rejects(waitPages(async () => { throw Error('offline'); }), /offline/);
});

test('open outcome before rail order, earliest Ask or first waiting line', () => {
  const rows = ['garden','harbor','orchard','garden','meadow','garden'].map((outcome, i) =>
    ({ id: String(i), when: 6 - i, outcome, kind: [0, 2, 3].includes(i) ? 'ask' : 'ready' }));
  const rail = ['meadow','orchard','garden','harbor'];
  const { groups, first } = groupWaits(rows, 'garden', rail);
  assert.deepEqual([...groups.keys()], ['garden', 'meadow', 'orchard', 'harbor']);
  assert.deepEqual(groups.get('garden').map(row => row.id), ['5','3','0']);
  assert.equal(first.id, '3');
  assert.equal(groupWaits(rows, 'harbor', rail).first.id, '1');
  assert.equal(groupWaits(rows, 'empty', rail).first.id, '4');
  assert.equal(groupWaits([], 'garden', rail).first, undefined);
});
