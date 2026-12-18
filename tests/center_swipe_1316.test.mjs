import assert from 'node:assert/strict';
import test from 'node:test';
import { StackFeed } from '../web/stack-feed.mjs';
import { OneDossierQueue, OneDossierWorkflow } from '../web/one-dossier-workflow.mjs';
import { SingleDossierView } from '../web/single-dossier.mjs';

function center() {
  const first = Promise.withResolvers(), clears = [];
  const doc = {
    documentElement: { dataset: {} }, getSelection: () => ({ isCollapsed: true }),
    createElement: () => ({ setAttribute() {}, remove() {} }),
  };
  const field = { closest: selector => selector.includes('textarea') ? field : null,
    matches: selector => selector.includes('#inline-center-dossier-reply textarea'), selectionStart: 2, selectionEnd: 2 };
  const header = { closest: () => null };
  const section = { ownerDocument: doc, isConnected: true, dataset: {},
    style: { removeProperty() {} }, contains: node => node === header || node === field };
  const view = {
    enabled: true, root: 'posted', section: () => section, rows: () => [],
    lastMessage: SingleDossierView.prototype.lastMessage,
    clear() { this.root = null; },
  };
  let serial = 0;
  const sameSelection = () => { const stamp = serial; return () => stamp === serial; };
  const flow = new OneDossierWorkflow({
    view, topic: 'topic', queue: new OneDossierQueue(),
    clearNew(root, through) {
      clears.push([root, through]);
      return clears.length === 1 ? first.promise : Promise.resolve(2);
    },
    sameInteraction: sameSelection, sameSelection, cancelLanding: () => { serial++; },
    undo() {}, leaving() {}, onChange() {}, failed: assert.fail,
  });
  const feed = Object.assign(Object.create(StackFeed.prototype), {
    doc, singleDossierWorkflow: flow, departSingleDossier: () => null,
  });
  const swipe = (target = header) => feed.singleDossierSwipe(target, true);
  const dock = () => {
    const gesture = swipe();
    assert.ok(gesture, 'the centered dossier accepts a swipe on its header');
    gesture();
  };
  const open = root => { serial++; view.root = root; };
  return { doc, field, first, view, flow, section, swipe, dock, open, clears, feed };
}

test('a swipe outside Reply docks a just-posted center before its Dock row arrives', async () => {
  const { doc, field, first, view, swipe, dock, clears } = center();
  doc.activeElement = field;
  assert.equal(swipe(field), null);
  dock();
  assert.deepEqual(clears, [['posted', 'posted']]);
  assert.equal(swipe(), null, 'a second swipe on the departing root cannot send another clear');
  first.resolve(1);
  await first.promise;
  assert.equal(view.root, null);
});

test('a Dock restore during an earlier clear can be swiped at the observed reply boundary', async () => {
  const { view, flow, first, section, dock, open, clears } = center();
  const saving = flow.putAway();
  open('restored');
  section.dataset.fullLatest = 'seen';
  dock();
  section.dataset.fullLatest = 'later';
  assert.deepEqual(clears, [['posted', 'posted']]);
  first.resolve(1);
  await saving;
  assert.deepEqual(clears, [['posted', 'posted'], ['restored', 'seen']]);
  assert.equal(view.root, null);
});

test('a newer selection supersedes a queued Dock swipe even when returning to that root', async () => {
  const { first, flow, dock, open, clears } = center();
  const saving = flow.putAway();
  open('restored');
  dock();
  open('other');
  open('restored');
  first.resolve(1);
  await saving;
  assert.deepEqual(clears, [['posted', 'posted']]);
});

test('selection and a replaced center still cancel a swipe', () => {
  const { doc, field, open, swipe, clears } = center();
  const act = swipe();
  open('other');
  open('posted');
  act();
  doc.activeElement = { ...field, matches: () => false };
  assert.equal(swipe(), null, 'a separate editor or popup keeps the gesture');
  doc.activeElement = { ...field, matches: selector => !selector.includes('#inline-center-dossier-reply') };
  assert.equal(swipe(), null, 'the main Dossier field keeps the gesture');
  doc.activeElement = field;
  field.selectionStart = 0;
  assert.equal(swipe(), null, 'selected reply text keeps the gesture');
  doc.activeElement = null;
  doc.getSelection = () => ({ isCollapsed: false });
  assert.equal(swipe(), null);
  assert.deepEqual(clears, []);
});

test('a manual restore does not queue Archive or Trash behind a different dossier', async () => {
  for (const options of [{ archived: true }, { trash: assert.fail }]) {
    const { first, flow, open, clears } = center();
    const saving = flow.putAway();
    open('restored');
    assert.equal(await flow.putAway(options), false);
    assert.equal(flow.followUp, undefined);
    first.resolve(1);
    await saving;
    assert.deepEqual(clears, [['posted', 'posted']]);
  }
});

test('explicit Close waits for the receipt, skips a warm next dossier and can be undone', async () => {
  const { feed, first, flow, view, clears } = center();
  const events = [];
  view.rows = () => [{ root_id: 'posted', wait_counts: { questions: 1 } }, { root_id: 'other', unread: 1 }];
  view.open = root => { events.push(root); view.root = root; };
  flow.preloaded = () => true;
  flow.leaving = root => events.push('left ' + root);
  let undo;
  flow.undo = restore => { undo = restore; };
  const closing = feed.putDossierAway('posted');
  assert.equal(view.root, 'posted');
  assert.equal(typeof undo, 'function', 'reserve Undo while the close is saving');
  first.resolve(1);
  assert.equal(await closing, true);
  assert.equal(view.root, null);
  assert.deepEqual(clears, [['posted', 'posted']]);
  assert.deepEqual(events, ['left posted']);
  assert.equal(flow.choices().next.root_id, 'other');
  await undo();
  assert.equal(view.root, 'posted');
  assert.deepEqual(flow.choices().passed, []);
});

test('a close queued behind an earlier swipe keeps its stop even with another unread dossier', async () => {
  const { feed, view, first, flow, open, clears } = center();
  const saving = flow.putAway();
  open('restored');
  view.rows = () => [{ root_id: 'other', unread: 1 }];
  await feed.putDossierAway('restored');
  first.resolve(1);
  await saving;
  assert.deepEqual(clears, [['posted', 'posted'], ['restored', 'restored']]);
  assert.equal(view.root, null);
});

test('a late Close receipt cannot close a newer selection of the same dossier', async () => {
  const { feed, view, open, first } = center();
  const closing = feed.putDossierAway('posted');
  open('other');
  open('posted');
  first.resolve(1);
  await closing;
  assert.equal(view.root, 'posted');
});

test('explicit Close supersedes an earlier slow Dock landing', async () => {
  const { feed, flow, view, first } = center();
  const current = flow.sameSelection();
  const read = Promise.withResolvers();
  const opening = read.promise.then(() => { if (current()) view.root = 'other'; });
  const closing = feed.putDossierAway('posted');
  first.resolve(1);
  await closing;
  read.resolve();
  await opening;
  assert.equal(view.root, null);
});

test('closing again after a reopen shares the clear at the same read boundary', async () => {
  const { feed, view, open, first, clears } = center();
  const closing = feed.putDossierAway('posted');
  open('other');
  open('posted');
  await feed.putDossierAway('posted');
  first.resolve(1);
  await closing;
  assert.equal(view.root, null);
  assert.deepEqual(clears, [['posted', 'posted']]);
});

test('closing again with a newer reply queues its own clear', async () => {
  const { feed, view, section, first, clears } = center();
  const closing = feed.putDossierAway('posted');
  section.dataset.fullLatest = 'seen';
  await feed.putDossierAway('posted');
  first.resolve(1);
  await closing;
  assert.equal(view.root, null);
  assert.deepEqual(clears, [['posted', 'posted'], ['posted', 'seen']]);
});

test('a later Close stops an unpreviewed swipe without a second clear', async () => {
  const { feed, view, flow, first, clears, open } = center();
  view.rows = () => [{ root_id: 'next', unread: 1 }];
  view.open = open;
  const saving = flow.putAway();
  await feed.putDossierAway('posted');
  first.resolve(1);
  await saving;
  assert.equal(view.root, null);
  assert.deepEqual(clears, [['posted', 'posted']]);
});

test('Undo during a pending Close keeps the dossier and leaves older actions alone', async () => {
  const { feed, view, flow, first } = center();
  feed.undos = [];
  feed.say = () => {};
  const older = feed.remember(() => assert.fail('must not undo an earlier action'));
  flow.undo = (undo, ready) => feed.remember(undo, { ready });
  const closing = feed.putDossierAway('posted');
  feed.undo();
  first.resolve(1);
  await closing;
  assert.equal(view.root, 'posted');
  assert.equal(flow.queue.putAwayByTopic.size, 0);
  assert.equal(feed.undos.length, 1);
  older.discard();
  assert.equal(feed.undos.length, 0);
});

for (const undoSwipe of [false, true]) test(
  'Close during a cold swipe destination read has one Undo' + (undoSwipe ? ' after undoing the swipe' : ''), async () => {
  const { feed, view, flow, first, clears, open } = center();
  feed.undos = [];
  feed.say = () => {};
  flow.undo = (restore, ready) => feed.remember(restore, { ready });
  view.rows = () => [{ root_id: 'next', unread: 1 }];
  const read = Promise.withResolvers();
  view.open = async root => {
    const current = flow.sameSelection();
    if (root === 'next') await read.promise;
    if (!current()) return false;
    open(root);
  };
  const saving = flow.putAway();
  first.resolve(1);
  await first.promise;
  assert.equal(feed.undos.length, 1);
  if (undoSwipe) {
    feed.undo();
    assert.equal(flow.queue.putAwayByTopic.size, 0);
    assert.equal(feed.undos.length, 0);
  }
  await feed.putDossierAway('posted');
  read.resolve();
  await saving;
  assert.equal(view.root, null);
  assert.deepEqual(clears, [['posted', 'posted']]);
  assert.equal(feed.undos.length, 1);
  assert.equal(flow.queue.putAwayByTopic.get('topic').get('posted'), 1);
  feed.undo();
  assert.equal(view.root, 'posted');
  assert.equal(flow.queue.putAwayByTopic.size, 0);
});

for (const { name, early, selection, motion = true } of [
  { name: 'Undo after the clear restores the previous dossier without motion', motion: false },
  { name: 'Undo after the clear restores the swiped dossier' },
  { name: 'Undo before the clear restores the swiped dossier', early: true },
  { name: 'a later Dock selection wins over early Undo', early: true, selection: 'other' },
  { name: 'reselecting the preview wins over early Undo', early: true, selection: 'next' },
]) {
  test('Undo cancels a queued Close, then ' + name, async () => {
    const { feed, view, flow, first, open, clears, section } = center();
    feed.undos = [];
    feed.say = () => {};
    flow.undo = (restore, ready) => feed.remember(restore, { ready });
    view.rows = () => [{ root_id: 'next', unread: 1 }];
    view.open = open;
    flow.preloaded = () => true;
    flow.leaving = () => Promise.resolve(true);
    const saving = flow.putAway({ departure: motion ? { swipe: section } : null });
    if (motion) await flow.flight;
    assert.equal(view.root, 'next');
    await feed.putDossierAway('next');
    feed.undo();
    assert.equal(feed.undos.length, 1);
    if (early) feed.undo();
    if (selection) open(selection);
    first.resolve(1);
    await saving;
    assert.deepEqual(clears, [['posted', 'posted']]);
    if (!early) {
      assert.equal(view.root, 'next');
      feed.undo();
    }
    if (selection) {
      assert.equal(view.root, selection);
      assert.equal(feed.undos.length, 1);
    } else {
      assert.equal(view.root, 'posted');
      assert.equal(flow.queue.putAwayByTopic.size, 0);
      assert.equal(feed.undos.length, 0);
    }
  });
}

for (const undoClose of [false, true]) test(
  'Close during a cold swipe shares its flight and receipt' + (undoClose ? ' and keeps one early Undo' : ''), async () => {
  const { feed, view, flow, first, section, clears, open } = center();
  const landing = Promise.withResolvers(), flights = [];
  feed.undos = [];
  feed.say = () => {};
  flow.undo = (restore, ready) => feed.remember(restore, { ready });
  flow.leaving = (root, departure) => { flights.push(departure); return landing.promise; };
  view.rows = () => [{ root_id: 'next', unread: 1 }];
  view.open = open;
  const departure = { swipe: section };
  const saving = flow.putAway({ departure });
  assert.equal(section.style.visibility, 'hidden');
  first.resolve(1);
  await first.promise;
  await feed.putDossierAway('posted');
  assert.equal(feed.undos.length, 1);
  if (undoClose) feed.undo();
  assert.equal(view.root, 'posted');
  assert.equal(flow.queue.putAwayByTopic.size, 0, 'the receipt waits for landing');
  landing.resolve(true);
  assert.equal(await saving, true);
  assert.equal(view.root, undoClose ? 'posted' : null);
  assert.deepEqual(clears, [['posted', 'posted']]);
  assert.deepEqual(flights, [departure]);
  assert.equal(section.style.visibility, undefined);
  if (!undoClose) feed.undo();
  assert.equal(view.root, 'posted');
  assert.equal(flow.queue.putAwayByTopic.size, 0);
  assert.equal(feed.undos.length, 0);
});

test('a repeated Close shares the clear but puts Undo ahead of an intervening fold', async () => {
  const { feed, view, flow, first, clears, open } = center();
  feed.undos = [];
  feed.say = () => {};
  flow.undo = (restore, ready) => feed.remember(restore, { ready });
  view.open = open;
  const closing = feed.putDossierAway('posted');
  let folded = true;
  feed.remember(() => { folded = false; });
  await feed.putDossierAway('posted');
  first.resolve(1);
  await closing;
  assert.equal(view.root, null);
  assert.deepEqual(clears, [['posted', 'posted']]);
  feed.undo();
  assert.equal(view.root, 'posted');
  assert.equal(folded, true);
  feed.undo();
  assert.equal(folded, false);
  assert.equal(feed.undos.length, 0);
});
