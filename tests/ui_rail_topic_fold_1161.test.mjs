import test from 'node:test';
import assert from 'node:assert/strict';
import { foldFixture } from './fixtures/rail_topic_fold_1161.mjs';
import { topicFoldStorageKey } from '../web/rail-topic-fold.mjs';

const fixture = (t, options) => { const f = foldFixture(options); t.after(f.close); return f; };
const shownIds = f => [...f.host.children].filter(node => node.matches('a[data-topic-id]') && !node.hidden).map(node => node.dataset.topicId);

test('828 twelve topics with three below seventh needing reader show seven in list order and ＋ 5 more topics', t => {
  const rows = Array.from({ length: 12 }, (_, i) => ({
    id: 't' + i, title: 'Topic ' + i, workspace_id: 'fold-828', list_position: 100 - i,
    unread: i === 8 ? 2 : 0,
    waiting_on: i === 10 ? ['fold-reader'] : [],
    wait_counts: i === 10 ? { questions: 1, to_accept: 0 } : undefined,
    state: i === 10 ? 'waiting' : 'active',
    archived: false,
  }));
  const f = fixture(t, { workspaceId: 'fold-828', rows });
  f.rail.updateCurrent(rows[11]);
  f.flush();
  assert.deepEqual(shownIds(f), ['t0', 't1', 't2', 't3', 't8', 't10', 't11']);
  assert.equal(f.button.hidden, false);
  assert.equal(f.button.textContent, '＋ 5 more topics');
  assert.equal(f.button.getAttribute('aria-expanded'), 'false');
  assert.equal(f.area.hasAttribute('data-topic-fold'), false);
  assert.equal(f.area.hasAttribute('data-topic-current'), false);
  assert.equal([...f.host.children].some(node => node.dataset.railFold === 'peek'), false);
});

test('828 singular folded count reads ＋ 1 more topic', t => {
  const rows = Array.from({ length: 8 }, (_, i) => ({
    id: 't' + i, title: 'Topic ' + i, workspace_id: 'fold-one', list_position: 100 - i, unread: 0, state: 'active', archived: false,
  }));
  const f = fixture(t, { workspaceId: 'fold-one', rows });
  f.flush();
  assert.deepEqual(shownIds(f), ['t0', 't1', 't2', 't3', 't4', 't5', 't6']);
  assert.equal(f.button.hidden, false);
  assert.equal(f.button.textContent, '＋ 1 more topic');
  assert.equal(f.button.getAttribute('aria-expanded'), 'false');
});

test('828 more than seven topics needing the reader show all of them and fold only quiet ones', t => {
  const rows = Array.from({ length: 11 }, (_, i) => ({
    id: 't' + i, title: 'Topic ' + i, workspace_id: 'fold-many', list_position: 100 - i,
    unread: i % 2 === 0 || i >= 7 ? 1 : 0, state: 'active', archived: false,
  }));
  // Needed: t0, t2, t4, t6, t7, t8, t9, t10 (8 topics); quiet: t1, t3, t5 (3 topics)
  const f = fixture(t, { workspaceId: 'fold-many', rows });
  f.flush();
  assert.deepEqual(shownIds(f), ['t0', 't2', 't4', 't6', 't7', 't8', 't9', 't10']);
  assert.equal(f.button.hidden, false);
  assert.equal(f.button.textContent, '＋ 3 more topics');
});

test('1336 the pencil borrows a quiet slot until cancel, preserving the current and unread rows', t => {
  const f = fixture(t);
  f.rail.updateCurrent(f.rows[9]);
  f.flush();
  const before = shownIds(f), fold = f.outcome.fold;
  assert.equal(before.length, 7);
  fold.editing = { isConnected: true };
  fold.measure(true);
  assert.equal(shownIds(f).length, 6);
  assert.equal(f.button.textContent, '＋ 4 more topics');
  assert.deepEqual(shownIds(f).slice(-2), ['t7', 't9']);
  fold.editing.isConnected = false;
  fold.measure(true);
  assert.deepEqual(shownIds(f), before);
  assert.equal(f.button.textContent, '＋ 3 more topics');
});

test('1336 the confirmed link keeps the editor slot through admission when all seven topics need the reader', t => {
  const rows = Array.from({ length: 9 }, (_, i) => ({
    id: 't' + i, title: 'Topic ' + i, workspace_id: 'fold-full', list_position: 100 - i,
    unread: i > 0 ? 1 : 0, state: 'active', archived: false,
  }));
  const f = fixture(t, { workspaceId: 'fold-full', rows });
  f.flush();
  assert.equal(shownIds(f).includes('t0'), false);
  f.outcome.fold.arriving = 't0';
  f.outcome.fold.measure(true);
  assert.deepEqual(shownIds(f), rows.map(row => row.id));
  f.outcome.fold.arriving = null;
  f.outcome.fold.invalidate();
  f.flush();
  assert.equal(shownIds(f).includes('t0'), false);
});

test('1621 a focused arrival outlives the editor but folds on moving to a sibling under the pointer', t => {
  const rows = Array.from({ length: 9 }, (_, i) => ({
    id: 't' + i, title: 'Topic ' + i, workspace_id: 'fold-focus', list_position: 100 - i,
    unread: i ? 1 : 0, state: 'active', archived: false,
  }));
  const f = fixture(t, { workspaceId: 'fold-focus', rows });
  f.flush();
  const fold = f.outcome.fold;
  fold.arriving = 't0';
  fold.measure(true);
  const [latest, sibling] = [...f.host.children].filter(node => node.matches('a[data-topic-id]'));
  f.emit(f.area, 'pointerenter');
  latest.focus();
  fold.arriving = null;
  fold.measure(true);
  fold.invalidate();
  f.flush();
  assert.deepEqual(shownIds(f), rows.map(row => row.id));
  sibling.focus();
  f.emit(latest, 'focusout', { relatedTarget: sibling });
  f.flush();
  assert.deepEqual(shownIds(f), rows.slice(1).map(row => row.id));
  assert.equal(f.doc.activeElement, sibling);
});

test('828 when every topic in a long list needs the reader nothing folds and no button shows even if previously expanded', t => {
  const rows = Array.from({ length: 9 }, (_, i) => ({
    id: 't' + i, title: 'Topic ' + i, workspace_id: 'fold-all-needed', list_position: 100 - i,
    unread: 1, state: 'active', archived: false,
  }));
  const shared = new Map([[topicFoldStorageKey('fold-all-needed'), 'open']]);
  const storage = { getItem: k => shared.get(k) ?? null, setItem: (k, v) => shared.set(k, v), removeItem: k => shared.delete(k) };
  const f = fixture(t, { workspaceId: 'fold-all-needed', rows, storage });
  f.flush();
  assert.equal(shownIds(f).length, 9);
  assert.equal(f.button.hidden, true);
  assert.equal(f.area.hasAttribute('data-rail-folded'), false);
});

test('828 storage key scopes by reader identity when provided and isolates outcomes', () => {
  assert.equal(topicFoldStorageKey('w1'), 'aim-next.topic-fold.w1');
  assert.equal(topicFoldStorageKey('w1', '["inst","alice"]'), 'aim-next.topic-fold.["inst","alice"]:w1');
  assert.notEqual(topicFoldStorageKey('w1', '["inst","alice"]'), topicFoldStorageKey('w1', '["inst","bob"]'));
});

test('828 seven or fewer topics show all of them and no button', t => {
  for (const count of [0, 3, 7]) {
    const f = fixture(t, { count });
    f.flush();
    assert.equal(shownIds(f).length, count);
    assert.equal(f.button.hidden, true);
  }
});

test('828 pressing button opens all topics in order, keeps focus, and remembers per outcome until Show fewer', t => {
  const shared = new Map();
  const storage = {
    getItem: k => shared.has(k) ? shared.get(k) : null,
    setItem: (k, v) => shared.set(k, String(v)),
    removeItem: k => shared.delete(k),
  };
  const first = fixture(t, { workspaceId: 'w-alpha', count: 12, storage });
  first.flush();
  assert.equal(shownIds(first).length, 7);
  assert.equal(first.button.textContent, '＋ 5 more topics');

  first.button.focus();
  first.emit(first.button, 'click');
  assert.deepEqual(shownIds(first), Array.from({ length: 12 }, (_, i) => 't' + i));
  assert.equal(first.button.textContent, '− Show fewer');
  assert.equal(first.button.getAttribute('aria-expanded'), 'true');
  assert.equal(first.doc.activeElement, first.button);
  assert.equal(storage.getItem(topicFoldStorageKey('w-alpha')), 'open');

  // Reloading w-alpha stays open, while another outcome w-beta remains folded.
  const reloaded = fixture(t, { workspaceId: 'w-alpha', count: 12, storage });
  reloaded.flush();
  assert.equal(shownIds(reloaded).length, 12);
  assert.equal(reloaded.button.textContent, '− Show fewer');
  assert.equal(reloaded.button.getAttribute('aria-expanded'), 'true');

  const other = fixture(t, { workspaceId: 'w-beta', count: 12, storage });
  other.flush();
  assert.equal(shownIds(other).length, 7);
  assert.equal(other.button.textContent, '＋ 5 more topics');
  assert.equal(other.button.getAttribute('aria-expanded'), 'false');

  // Pressing Show fewer folds again, clears storage, and keeps focus on the button.
  reloaded.button.focus();
  reloaded.emit(reloaded.button, 'click');
  assert.equal(shownIds(reloaded).length, 7);
  assert.equal(reloaded.button.textContent, '＋ 5 more topics');
  assert.equal(reloaded.button.getAttribute('aria-expanded'), 'false');
  assert.equal(reloaded.doc.activeElement, reloaded.button);
  assert.equal(storage.getItem(topicFoldStorageKey('w-alpha')), null);
});

test('2057 repaint keeps empty star lists until their topic leaves the rail', t => {
  const f = fixture(t);
  f.flush();
  const parent = f.host.querySelector('a[data-topic-id="t1"]');
  const stars = ['', ' ol-pages', ' ol-pictures'].map(kind => {
    const row = f.doc.createElement('div');
    row.className = 'ol-dossiers' + kind;
    row.dataset.parentTopicId = 't1';
    return row;
  });
  const next = parent.nextElementSibling;
  for (const row of stars) f.host.insertBefore(row, next);
  // The fixture retains focus on detach, so also check for actual removals.
  for (const row of stars) row.remove = () => assert.fail('a settled star list was detached');
  const focused = f.doc.createElement('button');
  stars[1].append(focused);
  focused.focus();
  for (let pass = 0; pass < 2; pass++) {
    f.rail.paint(true);
    f.flush();
    let previous = parent;
    for (const row of stars) {
      assert.equal(previous.nextElementSibling, row);
      previous = row;
    }
    assert.equal(f.doc.activeElement, focused);
  }
  for (const row of stars) delete row.remove;
  f.button.focus();
  f.rail.pages.loaded.delete('t1');
  f.rail.paint(true);
  f.flush();
  for (const row of [parent, ...stars]) assert.equal(row.parentElement, null);
});

test('828 starred dossier rows under a topic fold and unfold with their parent topic', t => {
  const f = fixture(t, { count: 10 });
  const visibleStar = f.doc.createElement('div');
  visibleStar.className = 'ol-dossiers'; visibleStar.dataset.parentTopicId = 't1';
  const foldedStar = f.doc.createElement('div');
  foldedStar.className = 'ol-dossiers'; foldedStar.dataset.parentTopicId = 't8';
  f.host.children[1].after(visibleStar);
  f.host.children[9].after(foldedStar);
  f.flush();
  assert.equal(visibleStar.hidden, false);
  assert.equal(foldedStar.hidden, true);

  f.emit(f.button, 'click');
  assert.equal(visibleStar.hidden, false);
  assert.equal(foldedStar.hidden, false);

  f.emit(f.button, 'click');
  assert.equal(visibleStar.hidden, false);
  assert.equal(foldedStar.hidden, true);
});

for (const name of ['done', 'archived']) test('828 current ' + name + ' topic still opens its Done/Archived disclosure', t => {
  const f = fixture(t), group = f.outcome.parts[name], link = f.doc.createElement('a');
  link.setAttribute('aria-current', 'page');
  group.host.append(link); group.details.open = false; f.flush();
  assert.equal(group.details.open, true);
});

test('828 folded quiet row and its starred children clear fold hiding when moved to Done or Archived', t => {
  const rows = Array.from({ length: 9 }, (_, i) => ({
    id: 't' + i, title: 'Topic ' + i, workspace_id: 'fold-footer-move', list_position: 100 - i,
    unread: 0, state: 'active', archived: false,
  }));
  const f = fixture(t, { workspaceId: 'fold-footer-move', rows });
  f.rail.paint();
  const row8 = [...f.host.children].find(node => node.dataset.topicId === 't8');
  const star8 = f.doc.createElement('div');
  star8.className = 'ol-dossiers';
  star8.dataset.parentTopicId = 't8';
  star8.append(f.doc.createElement('a'));
  row8.after(star8);
  f.flush();

  assert.equal(row8.hidden, true);
  assert.equal(row8.dataset.railFold, 'folded');
  assert.equal(star8.hidden, true);
  assert.equal(star8.dataset.railFold, 'folded');
  assert.equal(f.button.textContent, '＋ 2 more topics');

  // Move previously folded t8 + star8 into open Done group (reusing the same elements).
  const doneList = f.rail.lists[1], archList = f.rail.lists[2];
  f.outcome.parts.done.details.open = true;
  f.rail.lists[0].pages.loaded.delete('t8');
  f.rail.lists[0].pages.readAt = 1;
  doneList.pages.loaded = new Map([['t8', { ...rows[8], state: 'done' }]]);
  doneList.pages.started = true;
  doneList.pages.readAt = 2;
  f.rail.pages.groups = { active: 8, done: 1, archived: 0 };
  f.rail.paint();
  f.flush();

  assert.equal(row8.parent, f.outcome.parts.done.host);
  assert.equal(row8.hidden, false);
  assert.equal(row8.dataset.railFold, undefined);
  // TopicRail detaches star8 when active arranges before done; OutlineDossiers re-places it after row8.
  assert.equal(star8.hidden, false);
  assert.equal(star8.dataset.railFold, undefined);
  row8.after(star8);
  f.outcome.fold.mutations.callback([{ type: 'childList', target: f.outcome.parts.done.host }]);
  f.flush();
  assert.equal(star8.parent, f.outcome.parts.done.host);
  assert.equal(star8.hidden, false);
  assert.equal(star8.dataset.railFold, undefined);
  assert.equal(f.button.textContent, '＋ 1 more topic');

  // Reopen t8 back to folded active (active arranges first while row8+star8 sit in done, moving both together).
  doneList.pages.loaded.clear();
  doneList.pages.readAt = 3;
  f.rail.lists[0].pages.loaded.set('t8', rows[8]);
  f.rail.lists[0].pages.readAt = 4;
  f.rail.pages.groups = { active: 9, done: 0, archived: 0 };
  f.rail.paint();
  f.flush();
  assert.equal(row8.parent, f.host);
  assert.equal(star8.parent, f.host);
  assert.equal(row8.hidden, true);
  assert.equal(row8.dataset.railFold, 'folded');
  assert.equal(star8.hidden, true);
  assert.equal(star8.dataset.railFold, 'folded');

  // Archive t8 into open Archived group (including when star8 is re-placed with stale fold flags).
  f.outcome.parts.archived.details.open = true;
  f.rail.lists[0].pages.loaded.delete('t8');
  f.rail.lists[0].pages.readAt = 5;
  archList.pages.loaded = new Map([['t8', { ...rows[8], archived: true }]]);
  archList.pages.started = true;
  archList.pages.readAt = 6;
  f.rail.pages.groups = { active: 8, done: 0, archived: 1 };
  f.rail.paint();
  f.flush();

  assert.equal(row8.parent, f.outcome.parts.archived.host);
  assert.equal(row8.hidden, false);
  assert.equal(row8.dataset.railFold, undefined);
  assert.equal(star8.hidden, false);
  assert.equal(star8.dataset.railFold, undefined);
  star8.dataset.railFold = 'folded';
  star8.hidden = true;
  row8.after(star8);
  f.outcome.fold.mutations.callback([{ type: 'childList', target: f.outcome.parts.archived.host }]);
  f.flush();
  assert.equal(star8.parent, f.outcome.parts.archived.host);
  assert.equal(star8.hidden, false);
  assert.equal(star8.dataset.railFold, undefined);
});

test('828 visible unread topic and unread badge navigate directly on first press on phone and desktop', t => {
  const f = fixture(t, { phone: true }); f.flush();
  // t7 has unread=3 so it is one of the 7 visible rows in list order.
  const link = [...f.host.children].find(node => node.dataset.topicId === 't7');
  assert.equal(link.hidden, false);
  const badge = link.querySelector('.unread-count'); badge.dataset.lands = 'unread';
  const event = { button: 0, target: badge, preventDefault() {} };
  link.onclick(event);
  assert.equal(f.opens[0][0], 't7');
  assert.equal(f.opens[0][3], 'unread');
});

test('828 observer work coalesces and disposal cancels pending frame and listeners', t => {
  const f = fixture(t);
  for (const observer of f.observers) observer.callback();
  assert.equal(f.frames.size, 1);
  f.outcome.fold.dispose();
  assert.equal(f.frames.size, 0);
  assert.equal(f.observers.every(o => o.stopped), true);
  assert.equal((f.area.listenerMap.get('pointerenter') ?? []).includes(f.outcome.fold.enter), false);
  assert.equal((f.area.listenerMap.get('pointerleave') ?? []).includes(f.outcome.fold.leave), false);
  assert.equal((f.area.listenerMap.get('focusout') ?? []).includes(f.outcome.fold.blur), false);
  assert.equal(f.button.onclick, null);
});

test('828 documents without a browsing view or animation API retain an available topic list with no button', () => {
  for (const view of ['none', 'partial']) {
    const f = foldFixture({ view });
    try {
      f.flush(); f.outcome.fold?.soon();
      assert.equal(shownIds(f).length, 10);
      assert.equal(f.button.hidden, true);
      assert.equal(f.frames.size, 0);
      assert.equal(f.observers.length, 0);
      assert.deepEqual(f.reads, []);
    } finally { f.close(); }
  }
});

test('1505 monogram lists start open and remember Show fewer independently of the ordinary outline', t => {
  const f = fixture(t, { workspaceId: 'w-alpha', count: 12 });
  f.flush();
  const fold = f.outcome.fold;
  assert.equal(shownIds(f).length, 7);
  f.emit(f.button, 'click');
  fold.syncInitial(true);
  assert.equal(shownIds(f).length, 12);
  f.emit(f.button, 'click');
  assert.equal(shownIds(f).length, 7);
  fold.syncInitial(false);
  assert.equal(shownIds(f).length, 12);
  fold.syncInitial(true);
  assert.equal(shownIds(f).length, 7);
  const other = fixture(t, { workspaceId: 'w-beta', count: 12, storage: f.storage });
  other.flush();
  other.outcome.fold.syncInitial(true);
  assert.equal(shownIds(other).length, 12);
  other.outcome.fold.syncInitial(false);
  assert.equal(shownIds(other).length, 7);
});

test('1505 monogram lists can fold with blocked storage and keep their state on redraw', t => {
  const blocked = () => { throw new Error('blocked'); };
  const f = fixture(t, { count: 12, storage: { getItem: blocked, setItem: blocked, removeItem: blocked } });
  f.flush();
  f.outcome.fold.syncInitial(true);
  assert.equal(shownIds(f).length, 12);
  f.emit(f.button, 'click');
  f.outcome.fold.syncInitial(true);
  assert.equal(shownIds(f).length, 7);
  f.emit(f.button, 'click');
  assert.equal(shownIds(f).length, 12);
  f.outcome.fold.syncInitial(false);
  assert.equal(shownIds(f).length, 7);
});
