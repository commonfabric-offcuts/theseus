import assert from 'node:assert/strict';
import test from 'node:test';
import { ForYouWindow } from '../web/for-you-window.mjs';

test('For you replaces its next deadline refresh and requests a new list at the boundary', () => {
  const cleared = [], scheduled = [], refreshes = [];
  const panel = Object.assign(Object.create(ForYouWindow.prototype), {
    win: { clearTimeout: timer => cleared.push(timer), setTimeout: (callback, delay) => scheduled.push({ callback, delay }) },
    refresh: delay => refreshes.push(delay),
  });
  panel.refreshAtDeadline(1500);
  panel.refreshAtDeadline(250);
  assert.equal(cleared.at(-1), 1);
  assert.equal(scheduled.at(-1).delay, 250);
  scheduled.at(-1).callback();
  assert.deepEqual(refreshes, [0]);
  assert.equal(panel.deadlineTimer, null);
});

test('a retained reply uses the returned dossier topic for the scoped tally', () => {
  const draft = { item: { root_id: 'waiting-root', topic_id: 'original' }, superseded: true };
  const scope = {
    topic: { id: 'original' },
    readRows: new Map([['waiting-root', 'destination']]),
    loaded: true,
    cursor: null,
    count: 1,
  };

  assert.deepEqual(ForYouWindow.prototype.scopeCounts.call(scope, [draft]), { here: '0', elsewhere: '1' });
  scope.readRows.clear();
  scope.count = 0;
  assert.deepEqual(ForYouWindow.prototype.scopeCounts.call(scope, [draft]), { here: '0', elsewhere: '0' });
  assert.equal(draft.item.topic_id, 'original', 'the editor keeps its original binding');
});

test('a moved draft stays in its last returned topic when the wait is answered elsewhere', async () => {
  const item = { root_id: 'waiting-root', topic_id: 'original' };
  const row = { item, actions: {}, status: {}, element: { querySelector: () => ({}) } };
  let answer = { count: 1, items: [{ ...item, topic_id: 'destination' }], next_cursor: null };
  const panel = Object.assign(Object.create(ForYouWindow.prototype), {
    topic: { id: 'destination' },
    scope: { everywhere: false },
    rows: new Map([[item.root_id, row]]),
    readRows: new Map(),
    listeners: new AbortController(),
    dismissed: new Map(),
    serial: 0,
    pages: 1,
    actionEpoch: 0,
    thumbAnswers: new Map(),
    available: () => true,
    read: async () => answer,
    paint() {},
  });

  await panel.load();
  assert.ok(panel.showsRow(row));
  assert.deepEqual(panel.scopeCounts([row]), { here: '1', elsewhere: '0' });

  answer = { count: 0, items: [], next_cursor: null };
  await panel.load();
  assert.equal(panel.rows.get(item.root_id), row);
  assert.ok(panel.showsRow(row));
  assert.deepEqual(panel.scopeCounts([row]), { here: '0', elsewhere: '0' });
  assert.equal(row.item.topic_id, 'original');
});

test('switching from an outcome to Everywhere discards the old cursor and late page', async () => {
  const reads = [];
  let finishOldPage;
  const oldCursor = [100, 0, 4];
  const panel = Object.assign(Object.create(ForYouWindow.prototype), {
    workspace: 'design',
    desktop: { matches: true },
    phone: { matches: false },
    rows: new Map(),
    readRows: new Map(),
    thumbAnswers: new Map(),
    listeners: new AbortController(),
    dismissed: new Map(),
    serial: 0,
    pages: 3,
    openedThrough: oldCursor,
    allPagesOpen: true,
    cursor: oldCursor,
    actionEpoch: 0,
    available: () => true,
    refresh() {},
    paint() {},
    read(args) {
      reads.push(args);
      if (args.workspace_id) return new Promise(resolve => { finishOldPage = resolve; });
      return Promise.resolve({ count: 82, items: [], next_cursor: [200, 0, 7] });
    },
  });

  const oldPage = panel.load(oldCursor, true);
  panel.changeOutcomeScope();
  assert.equal(panel.pages, 1);
  assert.equal(panel.openedThrough, null);
  assert.equal(panel.allPagesOpen, false);
  assert.equal(panel.cursor, null);
  await panel.load();
  finishOldPage({ count: 4, items: [], next_cursor: null, elsewhere: 78 });
  assert.equal(await oldPage, undefined);
  const notices = { wiki_deadlines: true,
    deadline_time_zone: new Intl.DateTimeFormat().resolvedOptions().timeZone ?? 'UTC' };
  assert.deepEqual(reads, [
    { window: true, releases: true, ...notices, workspace_id: 'design', cursor: oldCursor },
    { window: true, releases: true, ...notices },
  ]);
  assert.equal(panel.count, 82);
  assert.equal(panel.elsewhere, 0);
  assert.deepEqual(panel.cursor, [200, 0, 7]);
});

test('the phone sheet keeps its retained reply visible when its outcome has no waits', () => {
  const element = { hidden: false, hasAttribute: () => false, querySelector: () => ({}) };
  const draft = { item: { root_id: 'waiting-root' }, element, superseded: true };
  const panel = Object.assign(Object.create(ForYouWindow.prototype), {
    rows: new Map([['waiting-root', draft]]),
    sheet: { open: true },
    scopeBar: {},
    empty: {},
    moreRows: {},
    loaded: true,
    cursor: null,
    doc: { activeElement: null },
    list: { children: [element], firstElementChild: element },
    showsRow: () => true,
    onDesktopOutcome: () => false,
    isPoppedOut: () => false,
  });

  panel.paintRows(null, [], 0);
  assert.equal(panel.empty.hidden, true);
  assert.equal(element.hidden, false);
  draft.element.querySelector = () => null;
  panel.paintRows(null, [], 0);
  assert.equal(panel.empty.hidden, false);
});
