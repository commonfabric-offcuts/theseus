import assert from 'node:assert/strict';
import test from 'node:test';
import { ForYouWindow } from '../web/for-you-window.mjs';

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
  assert.deepEqual(reads, [
    { window: true, releases: true, workspace_id: 'design', cursor: oldCursor },
    { window: true, releases: true },
  ]);
  assert.equal(panel.count, 82);
  assert.equal(panel.elsewhere, 0);
  assert.deepEqual(panel.cursor, [200, 0, 7]);
});

test('the phone sheet keeps its retained reply visible when its outcome has no waits', () => {
  const element = { hidden: false, querySelector: () => ({}) };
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
    list: { children: [element] },
    showsRow: () => true,
    onDesktopOutcome: () => false,
  });

  panel.paintRows(null, [], 0);
  assert.equal(panel.empty.hidden, true);
  assert.equal(element.hidden, false);
  draft.element.querySelector = () => null;
  panel.paintRows(null, [], 0);
  assert.equal(panel.empty.hidden, false);
});

test('the quiet phone fallback still reaches an outside release when the advertised Ask has settled', async () => {
  const reads = [], destinations = [];
  const release = (workspace, root) => ({
    workspace_id: workspace, topic_id: workspace + '-topic', root_id: root,
    title: 'Released work', wait: { message_id: root }, release: { item: 2, number: 7 },
  });
  const local = release('local', 'local-root'), outside = release('elsewhere', 'outside-root');
  let outsideAvailable = true;
  const panel = Object.assign(Object.create(ForYouWindow.prototype), {
    workspace: 'local',
    dismissed: new Map([['dismissed-root', 2]]),
    listeners: new AbortController(),
    async read(args, signal, foreground) {
      reads.push(args);
      assert.equal(foreground, true);
      assert.equal(signal, this.listeners.signal);
      const rows = args.releases ? [local, ...(outsideAvailable ? [outside] : [])] : [];
      return { items: rows.filter(row => row.workspace_id !== args.exclude_workspace_id) };
    },
    navigate: (...args) => destinations.push(args),
    notice: text => assert.fail(text),
  });

  const opener = {};
  const current = () => true;
  await panel.openQuietWork(opener, { elsewhere: 1 }, current);
  await panel.openQuietWork(opener, { elsewhereReleases: 1 }, current);
  outsideAvailable = false;
  await panel.openQuietWork(opener, { elsewhere: 1 }, current);
  const saved = { window: true, exclude_workspace_id: 'local', dismissed: { 'dismissed-root': 2 } };
  assert.deepEqual(reads, [
    { ...saved, releases: false }, { ...saved, releases: true }, { ...saved, releases: true, release_only: true },
    { ...saved, releases: false }, { ...saved, releases: true },
    { window: true, releases: true, dismissed: { 'dismissed-root': 2 } },
  ]);
  const reached = (topic, message) => [{ kind: 'topic', id: topic, message, land: 'dossier' }, 'Released work', opener];
  assert.deepEqual(destinations, [
    reached('elsewhere-topic', 'outside-root'), reached('elsewhere-topic', 'outside-root'), reached('local-topic', 'local-root'),
  ]);
});
