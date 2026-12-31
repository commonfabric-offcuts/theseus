import test from 'node:test';
import assert from 'node:assert/strict';
import { summaryData, folderUnread } from './src/summary.mjs';

const bootstrap = { actor: 'reader', limits: { page_max: 8 } };
const row = (id, latest_seq, unread = 0) => ({ workspace_id: 'garden', id, title: id, latest_seq,
  latest_message: { id: 'm' + latest_seq, opening: 'Newest in ' + id }, unread });
const collect = (page, extra = {}) => summaryData(async (name, args) => {
  assert.equal(args.workspace_id, 'garden');
  if (name === 'workspace') return { workspace: { id: 'garden', title: 'Island garden', ...extra } };
  assert.equal(name, 'workspace_topics');
  assert.equal(args.limit, args.build === false ? 1 : 8);
  return page(args);
}, 'garden', bootstrap);

test('Summary covers closed folders, Build, Done and Conversation once and sorts by newest public message', async () => {
  const calls = [];
  const data = await collect(args => {
    calls.push(args);
    if (args.build === false) return { conversation_topic: { ...row('notes', 7, 1), kind: 'conversation' } };
    if (args.done) return { items: [row('finished', 8, 2)] };
    if (args.cursor) return { items: [row('path', 2, 3), row('pier', 5)] };
    return { groups: { done: 1 }, next_cursor: 'next', items: [row('path', 2, 3), { ...row('build', 9, 4), build: true }] };
  }, { conversation_id: 'notes' });
  assert.equal(calls.length, 4);
  assert.equal(calls[2].cursor, 'next');
  assert(calls.every(a => !a.scope && !a.folder_id));
  assert.equal(data.unread, 10);
  assert.deepEqual(data.news.map(r => r.id), ['build','finished','notes','path']);
  assert.deepEqual(data.latest.map(r => r.id), ['build','finished','notes','pier','path']);
});

test('Only open asks to this reader appear, including asks on already read topics', async () => {
  const ask = (since_ms, extra) => ({ actor_id: 'reader', message_id: 'a' + since_ms, since_ms, ...extra });
  const data = await collect(() => ({ items: [
    { ...row('garden', 9), asks: [ask(1), ask(4, { actor_id: 'elsewhere' }), ask(6, { checking: true })] },
    { ...row('path', 8), asks: [ask(5), ask(2, { until_ms: 10 })] },
  ] }));
  assert.deepEqual(data.asks.map(({ ask }) => ask.message_id), ['a5', 'a1']);
  assert.equal(data.unread, 0);
  assert.deepEqual(data.news, []);
  const blank = await collect(() => ({ items: [] }));
  assert.deepEqual([blank.latest, blank.asks, blank.news], [[],[],[]]);
});

test('Single unread Ask appears only once without dropping its count or hiding other news', async () => {
  const item = (n, unread, message_id) => ({
    ...row('pier' + n, n, unread), asks: [{ actor_id: 'reader', message_id }],
  });
  const data = await collect(() => ({ items: [item(3, 1, 'm3'), item(4, 2, 'm4'), item(5, 1, 'm1')] }));
  assert.equal(data.unread, 4);
  assert.equal(data.news.length, 3);
  assert.deepEqual(data.other.map(r => r.id), ['pier5', 'pier4']);
});

test('Closed folders count unread descendants once across aliases and skip Done', () => {
  const folders = new Map([['outer', { parent_id: null }], ['inner', { parent_id: 'outer' }]]);
  const counts = folderUnread([
    { home: 'inner', aliases: ['outer'], unread: 2 }, { home: 'outer', unread: 1 },
    { home: 'inner', unread: 5, state: 'done' }, { unread: 3 },
  ], folders);
  assert.deepEqual([...counts], [['inner', 2], ['outer', 3]]);
});

test('Summary refuses stale or malformed rows, invalid conversations and repeated cursors', async () => {
  await assert.rejects(collect(() => ({ items: [{ ...row('path', 2), workspace_id: 'other' }] })), /Invalid topic/);
  await assert.rejects(collect(() => ({ items: [row('path', 2, -1)] })), /Invalid topic/);
  await assert.rejects(collect(() => ({ conversation_topic: { ...row('path', 2), kind: 'conversation' } }),
    { conversation_id: 'notes' }), /Invalid conversation/);
  await assert.rejects(collect(() => ({ items: [row('path', 2)], next_cursor: 'again' })), /continuation/);
  await assert.rejects(collect(() => ({ items: [], next_cursor: 'empty' })), /continuation/);
});
