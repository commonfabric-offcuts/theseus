import test from 'node:test';
import assert from 'node:assert/strict';
import { readyToFinish, canFinish } from './src/threads.mjs';
import { doneToday, retainDone } from './src/done-today.mjs';
import { recap } from './src/thread-finish.mjs';
import { threadKey } from './src/keys.mjs';
import { listPage } from './src/thread-overview.mjs';

const payload = { text: 'The light works.', message_id: 'proof', kind: 'preview' };
const cover = { payload, owner: 'reader', waiting: [], birth: { done_when: 'Test the new fitting.' } };
const root = { id: 'root', author_id: 'reader', stack_position: { root_id: 'root' }, body: 'Can you fix the light?', sent_ms: 1000 };
const thread = { id: 'root', title: 'Ramp light', messages: [root] };

test('Done only belongs to the selected open thread with an available root', () => {
  assert.equal(canFinish(thread, {}), true);
  assert.equal(canFinish(thread, { kind: 'conversation' }), false);
  assert.equal(canFinish(null, {}), false);
  for (const change of [{ id: 'other' }, { withheld: true }, { removal: {} }, { withdrawal: {} },
    { stack_position: { root_id: root.id, below: true, aside_done: {} } }, { acts: { trashed: true } }])
    assert.equal(canFinish({ ...thread, messages: [{ ...root, ...change }] }, {}), false);
});

test('only a proposed result, a goal and no pending owner question suggest Done', () => {
  const ready = (diff, q, size = 1) => readyToFinish({ ...cover, ...diff }, [{ ...root, question: q }], size);
  assert.equal(ready({}), true);
  for (const change of [{ payload: null }, { birth: {} }, { birth: { done_when: '  ' } }, { owner: null },
    { waiting: [{}] }, { waiting: [{ actor_id: 'reader' }] }, { payload: { ...payload, done_by: 'answer' } },
    { payload: { ...payload, done: { how: 'reply' } } }, { payload: { ...payload, shipment: { release: 3 } } }])
    assert.equal(ready(change), false);
  const q = { state: 'waiting', waiting_on: ['reader'] };
  assert.equal(ready({}, q), false);
  assert.equal(ready({ waiting: [{ text: 'Finish the other item', met: true }] }), true);
  assert.equal(ready({}, { ...q, archived: true }), true);
  assert.equal(ready({ waiting: [{ actor_id: 'other' }] }, { ...q, waiting_on: ['helper'] }), true);
  assert.equal(ready({}, null, 2), false);
});

test('the pending phone release in test_source_item_covers stays outlined without a shipment or wait', () => {
  const notice = { kind: 'release', text: 'Release 9 shipped the desktop scope. The phone work is still pending.',
    message_id: 'notice', link: 'https://example.test/phone-draft' };
  assert.equal(readyToFinish({ ...cover, payload: notice }, [root], 1), false);
});

test('Done today dates only confirmed operations, using the local day, never activity or the latest acknowledgement', async () => {
  const now = new Date(2026, 11, 31, 0, 1).getTime(), old = now - 120000;
  const row = (message_id, operation_id, aside_done_ms) => ({ message_id, aside_done: { operation_id },
    aside_done_ms, activity_ms: now, at_ms: now });
  const items = [row('root', 'new', now), row('prior', 'then', old), row('unknown', 'legacy')];
  let calls = 0;
  const page = await listPage(async name => {
    assert.equal(name, 'dossier_archive');
    calls++;
    return { items, topic_id: 't', next_cursor: [5] };
  }, 't', 'Done');
  assert.equal(calls, 1);
  const receipt = { message_id: 'root', done: { operation_id: 'superseded' }, done_ms: now };
  assert.deepEqual(doneToday(page, 3, receipt, now), { dots: ['new'], partial: true });
  assert.deepEqual(doneToday({ rows: page.rows.slice(0, 2) }, 2, null, now), { dots: ['new'], partial: false });
  assert.deepEqual(doneToday(page, 3, receipt, now + 86400000).dots, []);
  assert.deepEqual(doneToday(undefined, 1, receipt, now), { dots: ['superseded'], partial: false });
  assert.deepEqual(doneToday(undefined, 0, receipt, now).dots, []);
  const pos = { root_id: 'root', below: true, aside_done: { operation_id: 'latest' }, aside_done_ms: now };
  const loaded = [{ stack_position: pos }, { stack_position: pos }];
  assert.deepEqual(doneToday(undefined, 2, receipt, now, loaded), { dots: ['latest'], partial: true });
  pos.trashed = true;
  assert.deepEqual(doneToday(undefined, 2, null, now, loaded).dots, []);
  assert.deepEqual(doneToday(undefined, 1, { ...receipt, done_ms: undefined }, now).dots, []);
});

test('an unrelated post preserves the dot, a reopen, Trash or replacement mark invalidates it', () => {
  const receipt = { message_id: 'root', done: { operation_id: 'op' }, done_ms: 1000,
    loadedDone: [{ id: 'sibling' }] };
  const update = (open, done, pos) => retainDone(receipt, 2, done, open, [{ stack_position: pos }]);
  assert.deepEqual(update([{ id: 'other' }], 2), receipt);
  assert.deepEqual(update([{ id: 'sibling' }], 2).loadedDone, []);
  assert.equal(update([{ id: 'root' }], 2), undefined);
  assert.equal(update([], 1), undefined);
  assert.equal(update([], 2, { root_id: 'root', trashed: true }), undefined);
  assert.equal(update([], 2, { root_id: 'root', below: true, aside_done: { operation_id: 'again' } }), undefined);
});

test('recap gives credit once, uses the result verbatim and reports sparse counts as lower bounds', () => {
  const input = { thread: { ...thread, messages: [root, { author_id: 'jon' }, { author_id: 'jon' },
    { author_id: 'private', withheld: true }] }, cover, reader: 'reader', nameOf: id => id.toUpperCase(), size: 7 };
  assert.deepEqual(recap(input, 3601000), { title: thread.title, asked: root.body, finished: payload.text,
    took: '1 hour, 4+ messages', thanks: ['JON'] });
  assert.equal(recap({ ...input, cover: null }).finished, 'Marked done');
});

test('thread shortcuts have distinct intents and exclude editing variants', () => {
  const key = (key, extra) => threadKey({ key, metaKey: true, ...extra });
  assert.equal(key('ArrowRight'), 'close-thread');
  assert.equal(key('ArrowRight', { shiftKey: true }), 'mark-done');
  assert.equal(key('ArrowRight', { ctrlKey: true }), 'aside');
  assert.equal(key('Backspace'), 'trash');
  assert.equal(key('z'), 'undo');
  for (const extra of [{ metaKey: false }, { shiftKey: true }, { altKey: true }, { ctrlKey: true }]) {
    assert.equal(key('Backspace', extra), undefined);
    assert.equal(key('z', extra), undefined);
  }
});
