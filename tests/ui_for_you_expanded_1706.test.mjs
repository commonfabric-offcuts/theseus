import assert from 'node:assert/strict';
import test from 'node:test';
import { ForYouWindow } from '../web/for-you-window.mjs';

const rail = (...ids) => ids.map(id => ({ id, title: id.toUpperCase() }));

function setup() {
  const timers = new Map(), reads = [];
  const panel = Object.assign(Object.create(ForYouWindow.prototype), {
    workspace: 'w', phone: { matches: false }, desktop: { matches: true },
    serial: 0, actionEpoch: 0, dismissed: new Map(), listeners: new AbortController(),
    list: { parentElement: { scrollTop: 410 } },
    win: {
      clearTimeout: id => timers.delete(id),
      setTimeout: (callback, delay) => { timers.set(callback, delay); return callback; },
    },
    cancelEmptyTimer() {}, available: () => true,
    refreshNow: () => { reads.push(panel.readArgs()); },
    paint() {}, holdReadingRow() {},
  });
  return { panel, timers, reads };
}

test('a rail burst reads the settled set once, preserving the scroll position and invalidating every cursor', () => {
  const { panel, timers, reads } = setup();
  panel.cursor = panel.answerCursor = panel.checkingCursor = 'old';
  panel.wantsMore = panel.wantsCheckingMore = panel.refreshPending = true;
  panel.setOutcomes(rail('a'));
  panel.setOutcomes(rail('z', 'w', 'a'));
  panel.setOutcomes(rail('z', 'w', 'b'));
  assert.equal(panel.list.parentElement.scrollTop, 410);
  assert.equal(timers.size, 1);
  for (const [callback, delay] of timers) {
    assert.ok(delay > 0);
    callback();
  }
  assert.equal(reads.length, 1);
  assert.deepEqual(reads[0].workspace_ids, ['b', 'w', 'z']);
  assert.ok(!('workspace_id' in reads[0]));
  assert.equal(panel.cursor, null);
  assert.equal(panel.answerCursor, null);
  assert.equal(panel.checkingCursor, null);
  assert.ok(!panel.wantsMore && !panel.wantsCheckingMore && !panel.refreshPending);
  assert.deepEqual([...panel.outcomes.keys()], ['w', 'z', 'b']);
  const key = panel.readWorkspace();
  timers.clear();
  panel.setOutcomes(rail('b', 'z', 'w'));
  assert.equal(panel.readWorkspace(), key);
  assert.deepEqual([...panel.outcomes.keys()], ['w', 'b', 'z']);
  assert.equal(timers.size, 0);
  assert.deepEqual(panel.readArgs('page').workspace_ids, key);
  panel.setOutcomes([]);
  assert.equal(panel.readArgs().workspace_id, 'w');
  assert.ok(!('workspace_ids' in panel.readArgs()));
});

test('phone and Everywhere retain their scopes without requesting a rail refresh', () => {
  const { panel, timers } = setup();
  panel.phone.matches = true;
  panel.setOutcomes(rail('a', 'b'));
  assert.equal(panel.readArgs().workspace_id, 'w');
  panel.phone.matches = false;
  assert.deepEqual(panel.readArgs().workspace_ids, ['a', 'b', 'w']);
  panel.everywhere = true;
  panel.setOutcomes(rail('b'));
  assert.ok(!('workspace_id' in panel.readArgs()) && !('workspace_ids' in panel.readArgs()));
  assert.equal(timers.size, 0);
});

test('a stale first page or More response cannot replace a newer selection, even after switching back', async () => {
  const { panel } = setup();
  panel.setOutcomes(rail('a'));
  for (const cursor of [null, 'page']) {
    let release;
    panel.read = () => new Promise(resolve => { release = resolve; });
    const stale = panel.load(cursor);
    panel.setOutcomes(rail('b'));
    panel.setOutcomes(rail('a'));
    release({ count: 99, counts: { w: 99, a: 0 }, items: [], next_cursor: null });
    await stale;
    assert.equal(panel.loaded, false);
    assert.equal(panel.count, undefined);
    assert.equal(panel.outcomeCounts, undefined);
  }
});

test('the Core limit never sends an invalid selection or silently drops an outcome', () => {
  const { panel } = setup(), notices = [];
  panel.notice = text => notices.push(text);
  const open = rail(...Array.from({ length: 64 }, (_, i) => 'x' + i));
  panel.setOutcomes(open.slice(1));
  assert.equal(panel.readArgs().workspace_ids.length, 64);
  panel.setOutcomes(open);
  panel.setOutcomes(open);
  assert.equal(panel.readArgs().workspace_id, 'w');
  assert.equal(notices.length, 1);
  assert.match(notices[0], /64/);
  panel.setOutcomes(open.slice(1));
  assert.equal(panel.readArgs().workspace_ids.length, 64);
});

test('empty groups stay hidden while independent notices, receipts and later rows survive regrouping', () => {
  const { panel } = setup();
  panel.setOutcomes(rail('z', 'w', 'a', 'q'));
  panel.outcomeCounts = { w: 7, a: 0, z: 12, q: 1 };
  panel.doc = { createElement: () => ({}) };
  const cells = [
    { listWorkspace: 'q', element: 'q1', item: {} },
    { listWorkspace: 'a', element: 'receipt', item: {}, result: true },
    { listWorkspace: 'z', element: 'z1', item: {} },
    { listWorkspace: panel.readWorkspace(), element: 'release', item: { release: {}, workspace_id: 'outside' } },
    { listWorkspace: 'z', element: 'z2', item: {} },
  ];
  const words = () => panel.groupOutcomes(cells, [], 20).map(e => e.textContent ?? e);
  assert.deepEqual(words(), ['release', 'W · 7', 'Z · 12', 'z1', 'z2', 'receipt', 'Q · 1', 'q1']);
  const heading = panel.outcomeHeadings.get('z');
  cells.push({ listWorkspace: 'w', element: 'w1', item: {} });
  panel.setOutcomes(rail('q', 'a', 'z', 'w'));
  assert.deepEqual(words(), ['release', 'W · 7', 'w1', 'Q · 1', 'q1', 'receipt', 'Z · 12', 'z1', 'z2']);
  assert.equal(panel.outcomeHeadings.get('z'), heading);
  assert.equal(panel.inWorkspace(cells[3], panel.readWorkspace()), true);
});
