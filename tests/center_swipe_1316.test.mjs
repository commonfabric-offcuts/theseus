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
    sameInteraction: sameSelection, sameSelection,
    undo() {}, leaving() {}, failed: assert.fail,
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
  return { doc, field, first, view, flow, section, swipe, dock, open, clears };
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
