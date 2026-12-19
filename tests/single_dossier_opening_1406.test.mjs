import assert from 'node:assert/strict';
import test from 'node:test';
import { SingleDossierView } from '../web/single-dossier.mjs';
import { OpenDossiers } from '../web/open-dossiers.mjs';
import { OneDossierQueue, OneDossierWorkflow } from '../web/one-dossier-workflow.mjs';

function fixture() {
  const dock = Object.assign(Object.create(OpenDossiers.prototype), { unfiltered: { items: new Map() } });
  const items = ['first', 'second', 'saved'].map(id => ({ id, author_kind: 'human',
    stack_position: { root_id: id, at: { messages: 10 }, aside_revision: 0 } }));
  const page = { items, dossiers: items.map(item => item.stack_position),
    counts: { wait_counts: { questions: 2, to_accept: 0 }, waiting_roots: [{ root_id: 'second' }, { root_id: 'first' }] } };
  const view = new SingleDossierView({ dock, dossierRecord: id => items.find(item => item.id === id) });
  const queue = new OneDossierQueue();
  view.workflow = { next: rows => queue.choose('topic', rows).next?.root_id ?? null };
  return { dock, view, page, queue };
}

test('an unread list differs from a confirmed empty list even with no rows in either', () => {
  const { dock } = fixture();
  assert.equal(dock.hasFullRows, false);
  dock.unfiltered.loading = Promise.resolve();
  assert.equal(dock.hasFullRows, false);
  dock.unfiltered.listCount = 0;
  assert.equal(dock.hasFullRows, true);
});

test('the held opening respects explicit and saved roots before the automatic queue', () => {
  const { view, page } = fixture();
  const saved = { root: 'saved' };
  assert.equal(view.openingRoot(page, { explicit: 'second', saved }), 'second');
  assert.equal(view.openingRoot(page, { saved }), 'saved');
  assert.equal(view.openingRoot(page, { explicit: 'off-page', saved }), null);
  assert.equal(view.openingRoot(page, { saved: { root: 'off-page' } }), null);
  page.items[2].acts = { aside: 10, aside_revision: 1 };
  assert.equal(view.openingRoot(page, { saved }), null);
  page.items[1].stack_position.trashed = true;
  assert.equal(view.openingRoot(page, { explicit: 'second' }), null);
});

test('held questions follow Dock order, pass-over state, and answers already on screen', () => {
  const { view, page, queue, dock } = fixture();
  assert.equal(view.openingRoot(page, {}), 'first');
  queue.putAway('topic', 'first', 10);
  assert.equal(view.openingRoot(page, {}), 'second');
  dock.projectWait = row => row.root_id === 'second' ? { ...row, waits: false } : row;
  assert.equal(view.openingRoot(page, {}), null);
});

test('an ambiguous wait, missing wait map, or possible grouped notice waits for the list', () => {
  const { view, page } = fixture();
  page.unread_dossier_id = 'first';
  page.oldest_unread = { id: 'first', seq: 11 };
  page.counts.wait_counts = { questions: 1, to_accept: 1 };
  assert.equal(view.openingRoot(page, {}), null);
  page.counts.waiting_roots[0].answers = { asks: [['a', 1]] };
  assert.equal(view.openingRoot(page, {}), 'second');
  delete page.counts.waiting_roots;
  assert.equal(view.openingRoot(page, {}), null);
  page.counts.wait_counts.questions = 0;
  assert.equal(view.openingRoot(page, {}), 'first');
  page.items[0].author_kind = 'agent';
  assert.equal(view.openingRoot(page, {}), null);
});

test('a saved or addressed post that may now be grouped under Notices waits for the Dock', () => {
  const { page, view } = fixture();
  page.items[2].author_kind = 'agent';
  assert.equal(view.openingRoot(page, { saved: { root: 'saved' } }), null);
  assert.equal(view.openingRoot(page, { explicit: 'saved' }), null);
  page.items.push({ id: 'reply', stack_position: { root_id: 'saved' } });
  assert.equal(view.openingRoot(page, { explicit: 'saved' }), 'saved');
});

test('a fast empty list does not finish a slower explicit landing', () => {
  const { dock, view } = fixture();
  let current = true;
  view.arriving = () => current;
  dock.unfiltered.listCount = 0;
  assert.ok(view.loading);
  current = false;
  assert.equal(view.loading, false);
  view.starting = Symbol();
  assert.ok(view.loading);
  view.starting = null;
  assert.equal(view.loading, false);
});

for (const action of ['archive', 'swipe', 'close', 'undo', 'leave']) {
  test('two questions, ' + action + ' before the first Dossiers response', async () => {
    const list = Promise.withResolvers(), queue = new OneDossierQueue();
    let serial = 0, undo, requested = false;
    const dock = { hasFullRows: false, setSingleDossierMode() {}, fullRows: () => dock.hasFullRows ? [
      { root_id: 'a', wait_counts: { questions: 1 }, placement: { aside_revision: 0, observed_through: 1 } },
      { root_id: 'b', wait_counts: { questions: 1 } },
    ] : [] };
    const view = new SingleDossierView({
      dock, preference: { enabled: true, revision: 0 }, paint() {}, position() {}, section: () => null,
      open(root, options) {
        if (options.serial === undefined) serial++;
        view.select(root);
        return true;
      }, preload() {},
    });
    view.root = 'a';
    view.arriving = () => serial === 0;
    const workflow = new OneDossierWorkflow({ view, topic: 'trails', queue,
      cancelLanding: () => { serial++; },
      sameSelection: () => { const at = serial; return () => serial === at; },
      clearNew: async () => 1, undo() {}, leaving() {}, onChange() {}, failed: assert.fail,
      archive: (root, departure, restored) => { undo = restored; return { through: 1, aside_revision: 1 }; },
      resumeSelection: async () => {
        requested = true;
        const at = serial;
        await list.promise;
        await view.restore(dock.fullRows(), { still: () => serial === at, serial: at });
      },
    });
    workflow.start();
    const pending = workflow.putAway({ archived: ['archive', 'undo', 'leave'].includes(action), advance: action !== 'close' });
    await Promise.resolve();
    assert.equal(requested, action !== 'close');
    if (action === 'undo') undo();
    if (action === 'leave') view.open('elsewhere', {});
    dock.hasFullRows = true;
    list.resolve();
    assert.equal(await pending, true);
    assert.equal(view.arriving(), false, 'a delayed waiting jump must not reopen the original question');
    assert.equal(view.root, { archive: 'b', swipe: 'b', undo: 'a', leave: 'elsewhere', close: null }[action]);
  });
}
