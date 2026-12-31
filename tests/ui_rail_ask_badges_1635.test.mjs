import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import { retainWaitingRoots, waitTotal, visibleWaitTotal } from '../web/dossier-waits.mjs';
import { TopicPages, hasReaderWait } from '../web/topic-navigation.mjs';
import { OutlineRail } from '../web/outline-rail.mjs';
import { foldFixture } from './fixtures/rail_topic_fold_1161.mjs';

const counts = questions => ({ questions, to_accept: 0 });
const topic = { id: 't', workspace_id: 'w', title: 'Planning', list_position: 1, state: 'active', archived: false };
const page = row => ({ instance_id: 'i', items: [row], next_cursor: null });
const waiting = { wait_counts: counts(1), waiting_roots: [{ root_id: 'one' }], waiting_on: ['fold-reader'],
  asks: [{ actor_id: 'fold-reader', message_id: 'one' }], unread: 2, addressed: 1, needs_you: 2, cover_waiting: 1 };
const clear = { wait_counts: counts(0), waiting_roots: [], waiting_on: [], asks: [],
  unread: 0, addressed: 0, needs_you: 0, cover_waiting: 0 };

test('1635 the list owns ties and newer reader fields while the open title and position win', () => {
  const pages = new TopicPages('i', 'w', { ...topic, ...waiting, wait_counts_at: 12 });
  for (const read_ms of [11, 12, 13]) {
    const item = { ...topic, title: 'Older title', list_position: 2, ...clear };
    pages.accept({ ...page(item), read_ms });
    const [row] = pages.items;
    assert.equal(row.title, topic.title);
    assert.equal(row.list_position, topic.list_position);
    assert.equal(row.read_ms, read_ms);
    assert.equal(item.read_ms, undefined);
    for (const [field, value] of Object.entries(read_ms < 12 ? waiting : clear)) assert.deepEqual(row[field], value, field);
  }
  pages.accept({ ...page({ ...topic, wait_counts: counts(0) }), commit_seq: 14 });
  assert.equal(pages.items[0].asks, undefined, 'a missing list field must not resurrect open-time Asks');
  assert.equal(pages.items[0].needs_you, undefined);
});

test('1635 a later attention update beats a clockless read already in flight and retains named unread', () => {
  const pages = new TopicPages('i', 'w', { ...topic, wait_counts_at: 15 });
  const draft = pages.copy();
  pages.current = { ...topic, wait_counts_at: 16, wait_counts: counts(0) };
  draft.accept(page({ ...topic, ...waiting }));
  pages.loaded = draft.loaded;
  assert.equal(pages.items[0].read_ms, 15);
  assert.equal(pages.items[0].needs_you, 1);
  assert.equal(pages.items[0].unread, 2);
  assert.equal(hasReaderWait(pages.items[0], 'fold-reader'), false);
  pages.accept(page({ ...topic, ...clear }));
  assert.equal(pages.items[0].needs_you, 0);
  assert.equal(pages.items[0].read_ms, 16);
});

test('1635 a partial wait change retains unrelated named messages without double counting an unread Ask', () => {
  const pages = new TopicPages('i', 'w', null);
  pages.accept(page({ ...topic, ...waiting, wait_counts: counts(2), needs_you: 3 }));
  pages.current = { ...topic, wait_counts_at: 17, wait_counts: counts(1) };
  assert.equal(pages.items[0].read_ms, 0);
  assert.equal(pages.items[0].needs_you, 2);
  pages.accept(page({ ...topic, ...waiting, needs_you: 1 }));
  pages.current = { ...topic, wait_counts_at: 18, wait_counts: counts(2) };
  assert.equal(pages.items[0].needs_you, 2);
});

test('1635 valid zeros override stale waiters and legacy waiters still work without counts', () => {
  const row = { ...topic, state: 'waiting', waiting_on: ['fold-reader'] };
  assert.equal(hasReaderWait(row, 'fold-reader'), true);
  assert.equal(hasReaderWait({ ...row, wait_counts: counts(0) }, 'fold-reader'), false);
  assert.equal(hasReaderWait({ ...topic, wait_counts: { questions: 0, to_accept: 1 } }, 'fold-reader'), true);
});

for (const folder of [null, 'plan']) test('1635 live ' + (folder ?? 'root') + ' paint clears the last Ask with zero view reads', t => {
  const row = { ...topic, ...waiting, home: folder, read_ms: 10, unread: 0, addressed: 0, needs_you: 1 };
  const f = foldFixture({ workspaceId: 'w', rows: [row] });
  t.after(f.close);
  f.rail.pages.folderId = folder;
  f.rail.outline = true;
  let current = { ...topic, title: 'Open title', home: folder, wait_counts_at: 10, wait_counts: counts(1) };
  const outcome = { id: 'w', rail: folder ? null : f.rail, folders: { rows: new Map(folder ? [[folder, { rail: f.rail }]] : []) } };
  const outline = { handles: { route: { kind: 'topic' }, currentTopic: () => current },
    currentTopicIn: OutlineRail.prototype.currentTopicIn, outcomes: new Map([['w', outcome]]) };
  const paint = () => { OutlineRail.prototype.updateCurrentRows.call(outline); f.flush(); };
  paint();
  const link = f.rail.links.get('t');
  assert.equal(link.querySelector('.rail-need').textContent, 'Ask');
  assert.equal(link.querySelector('.rail-need').getAttribute('title'), '1 Ask waiting on you');
  current = { ...current, wait_counts_at: 11, wait_counts: counts(0), asks: waiting.asks };
  paint();
  assert.equal(link.querySelector('.rail-need'), null);
  assert.equal(link.hasAttribute('data-cover-waiting'), false);
  assert.equal(link.dataset.href, '?topic=t&at=latest');
  assert.equal(f.rail.question('t', true), null);
  assert.deepEqual(f.reads, []);
});

test('1635 settling one or all unread Asks drops only their contribution to the gold badge', () => {
  for (const [asks, unreadAsks, tells, remaining] of [[1, 1, 0, 0], [2, 2, 0, 1], [1, 1, 1, 0], [1, 0, 1, 0], [2, 1, 0, 1]]) {
    const pages = new TopicPages('i', 'w', { ...topic, wait_counts_at: 10 });
    const addressed = unreadAsks + tells;
    pages.accept(page({ ...topic, wait_counts: counts(asks), unread: addressed, addressed, needs_you: asks + tells }));
    pages.current = { ...topic, wait_counts_at: 11, wait_counts: counts(remaining) };
    assert.equal(pages.items[0].needs_you, remaining + tells, JSON.stringify({ asks, unreadAsks, tells, remaining }));
  }
});

test('1635 a first zero attention result repaints a retained Ask before the list returns', async () => {
  const source = await readFile(new URL('../web/app.mjs', import.meta.url), 'utf8');
  const body = source.slice(source.indexOf('function paintAgentAttention('), source.indexOf('function refreshPendingWaitRoots('));
  const enrich = source.slice(source.indexOf('function topicWithWaitCounts('), source.indexOf('function forYouDismissals('));
  const paging = { topicId: topic.id }, pages = new TopicPages('i', 'w', topic);
  pages.accept(page({ ...topic, ...waiting, unread: 1, addressed: 1, needs_you: 1 }));
  const paints = [];
  const outline = {
    handles: { route: { kind: 'topic' }, currentTopic: () => api.topicWithWaitCounts(topic) },
    currentTopicIn: OutlineRail.prototype.currentTopicIn, updateCurrentRows: OutlineRail.prototype.updateCurrentRows,
    outcomes: new Map([['w', { id: 'w', folders: { rows: new Map() }, rail: {
      updateCurrent(current) { pages.current = current; paints.push(pages.items[0].needs_you); },
    } }]]),
  };
  const api = runInNewContext(enrich + body + '\n({ paintAgentAttention, topicWithWaitCounts })', {
    topic, views: { dossierPaging: paging }, shell: { outline }, retainWaitingRoots, waitTotal, visibleWaitTotal,
    forYouDismissals: () => new Map(), hasLocalWaitCountFeedback: () => false, document: {},
    topicTeamNames: new Map(), desktopTopicBar: null, refreshPendingWaitRoots() {},
  });
  assert.equal(pages.items[0].needs_you, 1);
  const result = { unread_by_author: {}, waiting_by_author: {}, wait_counts: counts(0), waiting_roots: [] };
  api.paintAgentAttention(result, paging, 5, false);
  api.paintAgentAttention(result, paging, 6, false);
  assert.deepEqual(paints, [0], 'first zero clears the stale row and an unchanged response avoids a second paint');
  const other = { ...topic, ...waiting, id: 'other' };
  assert.equal(api.topicWithWaitCounts(other), other, 'the first topic’s zero cannot clear a different topic’s Ask');
});
