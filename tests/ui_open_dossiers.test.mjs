import assert from 'node:assert/strict';
import test from 'node:test';

import { OpenDossiers } from '../web/open-dossiers.mjs';
import { matches, miniDocument } from './fixtures/mini_dom.mjs';

const rows = Array.from({ length: 53 }, (_, index) => ({ root_id: `m-${index + 1}` }));
const firstPage = rows.slice(0, 40);
const remainingPage = rows.slice(40);
const oldCursor = 'old cursor';
const freshCursor = 'fresh cursor';

function retiringDock() {
  const doc = miniDocument(), events = [];
  const record = name => () => events.push(name);
  const view = () => {
    const box = doc.createElement('div'), list = doc.createElement('ul');
    const item = doc.createElement('li'), button = doc.createElement('button');
    const note = doc.createElement('p'), more = doc.createElement('button');
    box.append(list, note, more);
    list.append(item);
    item.append(button);
    return { box, list, note, more, rows: new Map([['old', { item, button }]]),
      cancelSwipe: record('swipe'), cancelMenu: record('menu') };
  };
  const popList = view(), list = view();
  doc.byId('things').append(list.box);
  list.below = { schedule() {}, dispose: record('below') };
  doc.removeEventListener = type => events.push(type);
  const dock = Object.assign(Object.create(OpenDossiers.prototype), {
    doc, popList, popup: { open: false }, button: doc.createElement('button'),
    rail: { list, part: { sum: doc.createElement('span') } },
    win: { clearTimeout() {}, removeEventListener: doc.removeEventListener },
    media: { removeEventListener: doc.removeEventListener },
    unfiltered: { address: { release: record('address') } }, epoch: 0, current: 'old',
    archivedFromRail: new Set(), archiveFolds: new Map(), placements: new Map(),
    pointerListeners: new AbortController(), firstWatch: record('first'),
    observer: { disconnect: record('observer') }, said: { remove: record('said') },
    undoNotices: new Map([['old', { dismiss: record('toast') }]]),
    holdScroll: () => assert.fail('retirement measured the old rail'),
  });
  return { doc, dock, popList, list, events, record };
}

test('dispose empties the retained rail without a scroll measurement and finishes cleanup', () => {
  const { dock, popList, list, events, record } = retiringDock();
  dock.dispose();
  assert.ok(list.box.isConnected);
  for (const copy of [popList, list]) {
    assert.equal(copy.rows.size, 0);
    assert.equal(copy.list.childElementCount, 0);
  }
  assert.equal(dock.pointerListeners.signal.aborted, true);
  assert.deepEqual(events, ['address', 'swipe', 'toast', 'first', 'observer', 'said', 'below', 'menu',
    'pointerdown', 'keydown', 'keydown', 'keydown', 'pointermove', 'scroll', 'focusin', 'visibilitychange', 'resize', 'change']);

  dock.holdScroll = () => ({ restore: record('restore') });
  dock.clear();
  assert.equal(events.at(-1), 'restore', 'clearing an open page still holds scroll');
});

test('1907 disposal batches both 40-row lists without replacing their surroundings', () => {
  const { doc, dock, popList, list } = retiringDock();
  const outside = doc.byId('editor');
  outside.focus();
  for (const view of [popList, list]) {
    for (let i = 1; i < 40; i++) {
      const item = doc.createElement('li'), button = doc.createElement('button');
      item.append(button);
      view.list.append(item);
      view.rows.set('row-' + i, { item, button });
    }
    const heading = doc.createElement('li');
    view.calendarHeadings = new Map([['Today', heading]]);
    view.list.prepend(heading);
    for (const { item } of view.rows.values()) item.remove = () => assert.fail('removed rows individually');
    const replace = view.list.replaceChildren.bind(view.list);
    view.batches = 0;
    view.list.replaceChildren = (...nodes) => { view.batches++; replace(...nodes); };
  }
  dock.dispose();
  for (const view of [popList, list]) {
    assert.equal(view.batches, 1);
    assert.equal(view.rows.size, 0);
    assert.equal(view.calendarHeadings.size, 0);
    assert.equal(view.list.childElementCount, 0);
    assert.deepEqual(view.box.children, [view.list, view.note, view.more]);
  }
  assert.equal(doc.activeElement, outside);
});

test('1907 disposal transfers row focus and an ordinary clear still reconciles both lists', () => {
  const { doc, dock, list } = retiringDock();
  const { item, button } = list.rows.get('old');
  button.ownerDocument = doc;
  button.parentElement = item;
  item.parentElement = list.list;
  list.list.matches = selector => matches(list.list, selector);
  button.focus();
  list.list.replaceChildren = () => assert.fail('bypassed focus transfer');
  dock.dispose();
  assert.equal(doc.activeElement, list.list);
  assert.equal(list.list.childElementCount, 0);
  assert.equal(list.rows.size, 0);

  const live = retiringDock();
  for (const view of [live.list, live.popList])
    view.list.replaceChildren = () => assert.fail('batched a live clear');
  live.dock.clear({ restore: live.record('restore') });
  assert.equal(live.events.at(-1), 'restore');
  assert.equal(live.list.rows.size + live.popList.rows.size, 0);
});

test('Hide quiet starts hidden and only a confirmed Feed reveals it in both Docks', () => {
  const doc = miniDocument(), details = doc.createElement('details');
  const popupControls = doc.createElement('span'), railControls = doc.createElement('span');
  const dock = Object.assign(Object.create(OpenDossiers.prototype), {
    doc, chooseView() {}, popup: doc.createElement('dialog'), popupHead: doc.createElement('div'), popupControls,
    rail: { part: { details }, controls: railControls }, invalidate() {}, paint() {},
  });
  dock.popupHide = dock.hideQuietButton();
  dock.rail.hideQuiet = dock.hideQuietButton();
  popupControls.append(dock.popupHide);
  railControls.append(dock.rail.hideQuiet);
  const check = hidden => {
    assert.equal(dock.popupHide.hidden, hidden);
    assert.equal(dock.rail.hideQuiet.hidden, hidden);
  };
  check(true);
  dock.paintViewMode();
  check(true);
  dock.setSingleDossierMode({ available: false, enabled: false });
  check(true);
  dock.setSingleDossierMode({ available: true, enabled: false });
  for (let i = 0; i < 3; i++) {
    check(false);
    for (const host of [dock.popup, details]) assert.equal(host.getAttribute('data-single-dossier-dock'), null);
    dock.paintViewMode();
  }
});

test('a Feed-only reader can hide quiet dossiers without a view preference', () => {
  const dock = Object.assign(Object.create(OpenDossiers.prototype), { doc: miniDocument(), chooseView: null });
  dock.popupHide = dock.hideQuietButton();
  dock.paintViewMode();
  assert.equal(dock.popupHide.hidden, false);
});

test('a refused kept swipe restores the last current row that was not refused', () => {
  const rail = Object.assign(Object.create(OpenDossiers.prototype), {
    current: 'original',
    doc: { activeElement: {} },
  });
  const first = rail.beginKeptSwipe('first');
  const second = rail.beginKeptSwipe('second');
  assert.equal(first.refused(), false);
  assert.equal(rail.current, 'second');
  assert.equal(second.refused(), true);
  assert.equal(rail.current, 'original');

  const third = rail.beginKeptSwipe('third');
  const fourth = rail.beginKeptSwipe('fourth');
  third.confirmed();
  assert.equal(fourth.refused(), true);
  assert.equal(rail.current, 'third');
});

function roster(read, dirty) {
  return Object.assign(Object.create(OpenDossiers.prototype), {
    read,
    epoch: 0,
    countAt: 1,
    unfiltered: {
      dirty,
      items: new Map(firstPage.map(row => [row.root_id, row])),
      cursor: oldCursor,
      moreRequest: null,
    },
    archiveFolds: new Map(),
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

test('a late unstar corrects the row and toast without focusing a neighbor during a newer swipe', () => {
  const doc = miniDocument();
  const box = doc.createElement('div');
  box.root = true;
  const makeRow = id => {
    const item = doc.createElement('div'), button = doc.createElement('button');
    Object.defineProperty(button, 'parentElement', { get: () => item });
    Object.defineProperty(item, 'parentElement', { get: () => box });
    button.ownerDocument = doc;
    button.getClientRects = () => item.hidden ? [] : [{}];
    button.dataset.openDossier = id;
    item.append(button);
    box.append(item);
    return button;
  };
  const starred = makeRow('starred'), next = makeRow('next');
  const items = new Map([
    ['starred', { root_id: 'starred', title: 'Weather log', starred: true }],
    ['next', { root_id: 'next', title: 'Creek crossing', starred: true }],
  ]);
  let operation;
  const list = Object.assign(Object.create(OpenDossiers.prototype), {
    doc, unfiltered: { items }, epoch: 0, popupEpoch: 0, swipeSerial: 0, archiveFolds: new Map(),
    popList: { rows: new Map([['starred', { button: starred }], ['next', { button: next }]]) },
    readCurrent: () => true, editorsOwnInput: () => false, invalidate() {},
    archiveRow: async (_id, callbacks) => { operation = callbacks; },
    showUndo(words, undo) { return this.toast = { firstElementChild: { textContent: words }, undo }; },
  });
  const undo = () => {};
  starred.focus();
  list.swipeArchive(starred)();
  const reconcile = operation.committed(undo);
  assert.equal(list.toast, undefined, 'Keep shows no toast while the position is checked');
  assert.equal(list.swipeArchive(next) instanceof Function, true, 'a newer swipe has started');
  reconcile(false);
  assert.equal(starred.parentElement.hidden, true);
  assert.equal(list.toast.firstElementChild.textContent, 'Archived “Weather log”');
  assert.equal(list.toast.undo, undo);
  assert.notEqual(doc.activeElement, next, 'the old fold does not focus the newer swipe’s row');
});

test('a rail Archive failure stays visible when the next Archive offers Undo', () => {
  const doc = miniDocument();
  doc.body = doc.byId('body');
  const rail = Object.assign(Object.create(OpenDossiers.prototype), {
    doc, popup: { open: false }, undoNotices: new Map(),
  });
  const failure = rail.showUndo('Could not archive “Survey map”.', null, { tone: 'trouble' });
  const success = rail.showUndo('Archived “Field journal”', () => {});
  try {
    const tray = doc.body.querySelector('.toast-tray');
    assert.ok(tray.children.includes(failure), 'the succeeding Archive retains the failure');
    assert.equal(tray.children.at(-1), success);
    assert.ok(success.querySelector('button'));
  } finally {
    rail.dismissUndo(failure);
    rail.dismissUndo(success);
  }
});

test('the last dossier can hand focus to the count button before counts arrive', () => {
  const doc = miniDocument(), button = doc.createElement('button');
  button.hidden = true;
  const view = Object.assign(Object.create(OpenDossiers.prototype), {
    doc, button, popup: { open: false }, popList: { rows: new Map() }, current: 'm-last',
    rail: { visible: () => false },
  });
  assert.equal(view.focusHeading(), true);
  assert.equal(doc.activeElement, button);
  assert.equal(button.hidden, false);
  assert.equal(button.getAttribute('aria-label'), 'Dossiers');
  assert.equal(button.getAttribute('title'), null);
  assert.equal(view.current, null);
});

test('the count button names the Dock and its rows without changing its visible count', () => {
  const doc = miniDocument(), button = doc.createElement('button');
  const view = Object.assign(Object.create(OpenDossiers.prototype), { button, countAt: -1, paint() {} });
  for (const [count, label] of [[0, 'Dossiers, 0 dossiers'], [1, 'Dossiers, 1 dossier'], [4, 'Dossiers, 4 dossiers']]) {
    view.setCount(count, count);
    assert.equal(button.textContent, `(${count})`);
    assert.equal(button.getAttribute('aria-label'), label);
    assert.equal(button.getAttribute('title'), null);
  }
});

test('the Dock popup heading takes Undo while its editor keeps the key', () => {
  const doc = miniDocument(), popup = doc.createElement('dialog'), heading = doc.createElement('h2');
  const input = doc.createElement('input'), box = doc.createElement('div'), undos = [];
  const row = doc.createElement('button');
  row.dataset.openDossier = 'm-dossier';
  for (const control of [heading, input, row]) control.matches = selector => matches(control, selector);
  popup.root = true;
  popup.open = true;
  popup.contains = node => popup === node || [...popup.descendants()].includes(node);
  box.append(row);
  popup.append(heading, input, box);
  const view = Object.assign(Object.create(OpenDossiers.prototype), {
    doc, popup, heading, button: doc.createElement('button'), popList: { box },
    undo: (atHeading, atDockRow) => { undos.push([atHeading, atDockRow]); return true; },
  });
  const press = target => {
    target.focus();
    const event = { key: 'z', metaKey: true, target, defaultPrevented: false,
      preventDefault() { this.defaultPrevented = true; }, stopImmediatePropagation() {} };
    view.keptKey(event);
    return event.defaultPrevented;
  };
  assert.equal(press(heading), true);
  assert.equal(press(input), false);
  assert.equal(press(row), true);
  assert.deepEqual(undos, [[true, false], [false, true]]);
});

test('Dock counts kept rows without adding them to the feed total', async () => {
  const kept = { ...firstPage[0], starred: true, kept: true };
  const items = [kept, ...firstPage.slice(1)];
  const list = roster(async () => ({
    ...response(items, items.length - 1),
    counts: { open: items.length - 1, archived: 0, open_dossiers: items.length },
  }), true);
  await list.load(list.unfiltered);
  assert.equal(list.count, items.length);
  assert.equal(list.unfiltered.listCount, items.length);
  assert.equal(list.unfiltered.items.get(kept.root_id).kept, true);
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

  const refresh = list.load(list.unfiltered);
  const more = { offset: list.unfiltered.items.size, focus: null };
  list.unfiltered.moreRequest = more;
  const failure = new Error('archive refresh failed');
  pending.reject(failure);
  await refresh;

  assert.deepEqual([...list.unfiltered.items.values()], firstPage);
  assert.equal(list.error, failure);
  assert.equal(list.unfiltered.moreRequest, more);

  await list.load(list.unfiltered);

  assert.deepEqual(calls, [{ limit: 40 }, { limit: 40 }, { limit: 40, cursor: freshCursor }]);
  assert.deepEqual([...list.unfiltered.items.values()], open);
  assert.equal(list.count, 52);
  assert.equal(list.error, null);
  assert.equal(list.unfiltered.moreRequest, null);
});

test('retry of a failed append can continue from the still-current cursor', async () => {
  const calls = [];
  const list = roster(async options => {
    calls.push(options);
    if (calls.length === 1) throw new Error('append failed');
    return response(remainingPage, rows.length);
  }, false);
  list.unfiltered.moreRequest = { offset: list.unfiltered.items.size, focus: null };

  await list.load(list.unfiltered);
  assert.deepEqual([...list.unfiltered.items.values()], firstPage);
  assert.match(list.error.message, /append failed/);

  await list.load(list.unfiltered);

  assert.deepEqual(calls, Array.from({ length: 2 }, () => ({ limit: 40, cursor: oldCursor })));
  assert.deepEqual([...list.unfiltered.items.values()], rows);
  assert.equal(list.error, null);
  assert.equal(list.unfiltered.moreRequest, null);
});

test('1210 an in-flight Dock move holds reply ranks and its Undo restores a shared rank', () => {
  const doc = miniDocument(), list = doc.createElement('ul');
  list.root = true;
  const view = { list, rows: new Map(), note: doc.createElement('p'), more: doc.createElement('button'), pointerOver: true };
  const page = { items: new Map(), cursor: null };
  const dock = Object.assign(Object.create(OpenDossiers.prototype), {
    doc, archiveFolds: new Map(), placements: new Map(), count: 3, pageFor: () => page,
    paintRow() {},
  });
  const row = (root_id, order_key, place_revision = 0) => ({ root_id, placement: { order_key, place_revision } });
  const paint = (rows, moving = false) => {
    dock.moving = moving;
    page.items = new Map(rows.map(item => [item.root_id, item]));
    dock.paintList(view);
    return [...list.children].map(item => item.querySelector('button').dataset.openDossier);
  };
  const a = row('a', 10), b = row('b', 10), c = row('c', 8);
  assert.deepEqual(paint([a, b, c]), ['a', 'b', 'c']);
  const reply = row('c', 15);
  assert.deepEqual(paint([reply, a, b], true), ['a', 'b', 'c']);
  assert.deepEqual(paint([reply, row('b', 12, 1), a]), ['b', 'a', 'c']);
  assert.deepEqual(paint([reply, a, row('b', 10, 2)]), ['a', 'b', 'c']);
  view.pointerOver = false;
  assert.deepEqual(paint([reply, a, row('b', 10, 2)]), ['c', 'a', 'b']);
});

test('the Dock shortcut follows the live center before the swipe updates the row highlight', async () => {
  const calls = [];
  const dock = Object.assign(Object.create(OpenDossiers.prototype), {
    singleDossier: true, current: 'old', centeredDossier: () => 'new',
    readCurrent: () => true, placements: new Map(), close() {},
    rowProjection: row => ({ root_id: row.dataset.openDossier }),
    quietDossier: row => calls.push(['quiet', row.root_id]),
    jump: (id, still, options) => calls.push([options.action, id]),
  });
  for (const id of ['new', 'old']) {
    await dock.dockShortcut({ isConnected: true, dataset: { openDossier: id }, getClientRects: () => [{}] });
  }
  assert.deepEqual(calls, [['close', 'new'], ['quiet', 'old']]);
});

test('an Archive follows a newly selected tag through refill and recovers both copies on refusal', async () => {
  const doc = miniDocument(), page = { items: new Map([['a', { root_id: 'a' }]]) };
  const list = () => {
    const item = doc.createElement('li'), button = doc.createElement('button');
    Object.defineProperty(button, 'parentElement', { value: item });
    button.ownerDocument = doc;
    item.append(button);
    return { rows: new Map([['a', { button }]]), item };
  };
  const popList = list(), railList = list();
  const dock = Object.assign(Object.create(OpenDossiers.prototype), {
    doc, unfiltered: page, popList, popup: { open: false }, archiveFolds: new Map(),
    rail: { list: railList, part: { details: {}, paintDisclosure() {} } },
    readCurrent: () => true, holdScroll: () => ({ unchanged: () => true, restore() {} }),
    shown() {}, paint() {}, holdLoading() {}, read: async () => ({ items: [], counts: { open: 0 }, next_cursor: null }),
  });
  const first = dock.foldArchive('a');
  assert.deepEqual(dock.fullRows(), []);
  for (const view of [popList, railList]) assert.equal(view.item.hidden, true);
  first.restore();
  assert.deepEqual(dock.fullRows(), [{ root_id: 'a' }]);
  for (const view of [popList, railList]) assert.equal(view.item.hidden, false);
  const second = dock.foldArchive('a');
  dock.setTag({ key: 'trail' });
  first.restore();
  assert.equal(railList.item.hidden, true, 'the earlier refusal cannot undo a later Archive');
  second.confirmed();
  await dock.readRows(dock.railPage);
  assert.equal(dock.archiveFolds.size, 0, 'a tagged refill releases the row for Undo');
});

function archiving() {
  const dock = roster(assert.fail, false);
  dock.holdScroll = () => ({ restore() {}, unchanged: () => true });
  const id = 'm-4', page = dock.unfiltered;
  const saved = { root_id: id, unread: 2, unread_through: 10, placement: { observed_through: 10, aside_revision: 2 } };
  page.items.set(id, saved);
  page.listCount = dock.count = page.items.size;
  const receipt = { message_id: id, topic_id: 't', through: 10, changed: true, aside_revision: 3, acts_version: 12 };
  const latest = { root_id: id, through: 10, below: true, aside_revision: 3, at: { messages: 10 } };
  return { dock, id, page, saved, receipt, latest, fold: dock.foldArchive(id) };
}

test('Archive commits just its row and Undo restores its rank once without resurrecting New', async () => {
  const { dock, id, page, receipt, latest, fold } = archiving();
  const before = [...page.items.keys()];
  fold.confirmed(receipt, latest);
  await Promise.resolve();
  assert.equal(page.dirty, false);
  assert.deepEqual([...page.items.keys()], before.filter(key => key !== id));
  assert.equal(dock.count, before.length - 1);
  assert.equal(page.listCount, dock.count);
  assert.equal(dock.archiveFolds.size, 0);
  const event = { resource_id: 't', resource_kind: 'acts', version: 12 };
  assert.ok(dock.archivedChange('t', 12));
  const read = { oldest_unread: null, commit_seq: 7 };
  const changes = (...items) => [{ scope: { kind: 'actor' }, items }];
  assert.ok(dock.archiveReadingCurrent(read, 'commit', changes(event)));
  assert.ok(dock.archiveReadingCurrent(read, 'reading'));
  assert.ok(!dock.archiveReadingCurrent(read, 'commit', changes(event, { ...event, version: 13 })));
  assert.ok(!dock.archiveReadingCurrent(read, 'reading', []));
  assert.ok(!dock.archiveReadingCurrent(read, 'manual'));
  assert.ok(!dock.archiveReadingCurrent({ ...read, oldest_unread: 8 }, 'reading'));
  assert.ok(dock.archiveReadingCurrent(read, 'commit', changes(event, { ...event, resource_kind: 'waiting' })));
  for (const update of [{ resource_id: 'other' }, { version: 13 }, { resource_kind: 'mark' }])
    assert.equal(dock.archiveReadingCurrent(read, 'commit', changes({ ...event, ...update })), false);
  const undo = { ...receipt, through: null, aside_revision: 4 };
  fold.restore(undo);
  fold.restore(undo);
  assert.deepEqual([...page.items.keys()], before);
  assert.equal(page.items.get(id).placement.aside_revision, 4);
  assert.equal(page.items.get(id).unread, 0);
  assert.equal(page.listCount, before.length);
  assert.equal(dock.count, before.length);
  assert.equal(dock.archivedChange('t', 12), false);
  dock.foldArchive(id).restore();
  assert.deepEqual([...page.items.keys()], before);
  assert.equal(dock.count, before.length);
});

test('a superseding position or filtered Dock keeps the server refill on Archive', () => {
  for (const change of [
    ({ latest }) => { latest.starred = ['me']; },
    ({ latest }) => { latest.at.messages++; },
    ({ latest }) => { latest.aside_revision++; },
    ({ latest }) => { latest.through++; },
    ({ dock }) => { dock.narrowed = {}; },
    ({ page }) => { page.busy = true; },
    ({ page }) => { page.items = new Map(page.items); },
    ({ receipt }) => { receipt.message_id = 'elsewhere'; },
  ]) {
    const state = archiving();
    const { page, id, receipt, latest, fold, dock } = state;
    change(state);
    fold.confirmed(receipt, latest);
    assert.equal(page.dirty, true, String(change));
    assert.ok(page.items.has(id));
    assert.equal(dock.count, firstPage.length);
  }
});

test('late Archive and Undo keep a newer count and a replacement row', async () => {
  const { dock, page, id, fold, receipt, latest } = archiving();
  dock.setCount(83, 18);
  fold.confirmed(receipt, latest);
  await Promise.resolve();
  assert.equal(dock.count, 83);
  fold.restore({ ...receipt, through: null, aside_revision: 4 });
  assert.equal(dock.count, 83);
  const other = archiving();
  other.fold.confirmed(receipt, latest);
  other.page.items = new Map(page.items).set(id, { root_id: id, unread: 4 });
  other.fold.restore({ ...receipt, through: null, aside_revision: 4 });
  assert.equal(other.page.items.get(id).unread, 4);
});

test('an early Archive echo waits for its receipt, but a different change still refreshes the Dock', () => {
  const pending = () => {
    const state = archiving();
    state.dock.win = { setTimeout(callback) { state.expire = callback; } };
    const event = { resource_id: 't', resource_kind: 'acts', version: 12 };
    const changes = [{ scope: { kind: 'actor' }, items: [event, { ...event, resource_kind: 'waiting' }] }];
    assert.ok(state.dock.archiveReadingCurrent({}, 'commit', changes));
    assert.ok(state.dock.archivedChange('t', 12));
    assert.ok(!state.dock.archivedChange('t', 13));
    assert.ok(!state.dock.archivedChange('t', undefined));
    assert.ok(!state.dock.archivedChange('other', 12));
    assert.equal(state.page.dirty, false);
    return state;
  };
  const ok = pending();
  ok.fold.confirmed(ok.receipt, ok.latest);
  ok.expire();
  assert.equal(ok.page.dirty, false);
  assert.equal(ok.page.items.has(ok.id), false);
  const newer = pending();
  newer.fold.confirmed({ ...newer.receipt, acts_version: 13 }, newer.latest);
  assert.equal(newer.page.dirty, true);
  const refused = pending();
  refused.fold.restore();
  assert.equal(refused.page.dirty, true);
  const late = pending();
  late.expire();
  assert.equal(late.page.dirty, true);
});
