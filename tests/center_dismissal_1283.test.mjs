import assert from 'node:assert/strict';
import test from 'node:test';
import { StackFeed } from '../web/stack-feed.mjs';
import { OneDossierQueue, OneDossierWorkflow } from '../web/one-dossier-workflow.mjs';

const archived = { aside_revision: 1, through: 12 };
const trashed = { trashed: true, trash_revision: 1 };
const question = root_id => ({ root_id, wait_counts: { questions: 1 },
  placement: { observed_through: 12, aside_revision: 0, trash_revision: 0 } });

function fixture(rows, { archive, load } = {}) {
  const opened = [];
  let serial = 0;
  const view = {
    enabled: true, root: 'a', rows: () => rows, lastMessage: () => 'last', notify() {},
    clear() { this.root = null; },
    async open(root) {
      const intent = ++serial;
      opened.push(root);
      if (load && !await load(root)) return false;
      if (intent !== serial) return false;
      this.root = root;
      return true;
    },
  };
  const flow = new OneDossierWorkflow({ view, queue: new OneDossierQueue(), topic: 'topic', archive,
    sameSelection() { const intent = serial; return () => intent === serial; },
    clearNew: assert.fail, undo: assert.fail, leaving: assert.fail, failed: assert.fail });
  return { view, flow, opened };
}

test('two committed dismissals skip stale Dock rows and give questions priority, then unread', async () => {
  const rows = [question('a'), { root_id: 'unread', unread: 1 }, question('b')];
  const { view, flow, opened } = fixture(rows);
  await flow.dismissal('a').commit(archived);
  await flow.dismissal('b').commit(trashed);
  assert.deepEqual(opened, ['b', 'unread']);
  const last = flow.dismissal('unread');
  await last.commit(archived);
  assert.equal(view.root, null);
  assert.deepEqual(flow.rows(), []);
  assert.deepEqual(flow.choices(), { next: null, passed: [] });
  last.restored();
  assert.equal(view.root, 'unread');
  rows[0].placement.observed_through++;
  assert.equal(flow.choices().next.root_id, 'a');
  rows[2].placement.trash_revision = 2;
  assert.deepEqual(flow.rows(), rows);
});

test('a different selection before confirmation, including away and back, owns the center through Undo', async () => {
  for (const back of [true, false]) {
    const { view, flow, opened } = fixture([question('a'), question('b')]);
    const action = flow.dismissal('a');
    await view.open('c');
    if (back) await view.open('a');
    await action.commit(archived);
    action.restored();
    assert.deepEqual(opened, back ? ['c', 'a'] : ['c']);
  }
});

test('Undo after a deliberate selection preserves it, even when it is the original automatic destination', async () => {
  const { flow, view, opened } = fixture([question('b')]);
  const action = flow.dismissal('a');
  await action.commit(trashed);
  await view.open('c');
  await view.open('b');
  action.restored();
  assert.deepEqual(opened, ['b', 'c', 'b']);
  assert.equal(flow.dismissal('a'), null);
  view.enabled = false;
  assert.equal(flow.dismissal('b'), null);
});

test('Undo during a cold advance wins over its late read', async () => {
  const waiting = Promise.withResolvers();
  const { flow, view } = fixture([question('b')], { load: root => root === 'b' ? waiting.promise : true });
  const action = flow.dismissal('a');
  const opening = action.commit(archived);
  assert.equal(flow.pendingDeparture, true);
  action.restored();
  assert.equal(flow.pendingDeparture, false);
  waiting.resolve(true);
  await opening;
  assert.equal(view.root, 'a');
});

test('Trash advances on its receipt before settling can clear the vanished section, with one Undo', async () => {
  const { flow, view, opened } = fixture([question('a'), question('b')]);
  const item = { id: 'a', acts: {} };
  let undo, notices = 0;
  const feed = Object.assign(Object.create(StackFeed.prototype), {
    trashPending: () => false, messages: () => new Map([['a', item]]),
    remember(fn) { undo = fn; return { discard: assert.fail }; },
    showDossierUndo() { notices++; }, press: { after: (_key, fn) => fn() },
    arrange() {}, say() {}, status: assert.fail,
    async act(kind, _item, args, _also, { recorded, committed }) {
      assert.equal(kind, 'stack.trash');
      const receipt = { changed: true, trashed: args.trashed, trash_revision: args.trashed ? 1 : 2 };
      recorded?.(receipt);
      // The missing-section fallback runs after recording, before committed.
      if (args.trashed && view.root === 'a' && !flow.pendingDeparture) view.clear();
      committed(receipt);
    },
  });
  feed.setTrash(item, true, { dossierTitle: 'North', center: flow.dismissal('a') });
  assert.deepEqual(opened, ['b']);
  assert.equal(notices, 1);
  undo();
  assert.deepEqual(opened, ['b', 'a']);
  assert.equal(notices, 1);
});

test('a final Dock Trash refusal releases the missing-section fallback without advancing or offering Undo', () => {
  const { flow, view, opened } = fixture([question('b')]);
  const item = { id: 'a', acts: {} };
  let notified = 0, discarded = 0;
  view.notify = () => notified++;
  const feed = Object.assign(Object.create(StackFeed.prototype), {
    singleDossierWorkflow: flow, trashPending: () => false, messages: () => new Map([['a', item]]),
    remember: () => ({ discard() { discarded++; } }), showDossierUndo: assert.fail,
    async act(_kind, _item, _args, _also, { refused }) { refused(); },
  });
  feed.setTrash(item, true, { projected: true, dossierTitle: 'North', center: flow.dismissal('a') });
  assert.equal(notified, 1);
  assert.equal(discarded, 1);
  assert.equal(view.root, 'a');
  assert.deepEqual(opened, []);
});

test('Undo recognizes the grouped Notices page, and a failed selection clears a missing section', async () => {
  for (const notices of [true, false]) {
    const { flow, view } = fixture([question(notices ? '@notices' : 'missing')]);
    const open = view.open.bind(view);
    view.open = async root => {
      if (root === 'a') return open(root);
      await open(notices ? null : root);
      return notices;
    };
    const action = flow.dismissal('a');
    await action.commit(archived);
    assert.equal(view.root, null);
    action.restored();
    assert.equal(view.root, 'a');
  }
});

test('Archive through putAway has a single owner for the advance and the restore', async () => {
  let restore;
  const { flow, view, opened } = fixture([question('a'), question('b')], {
    archive(root, departure, undo) { assert.equal(root, 'a'); restore = undo; return archived; },
  });
  assert.equal(await flow.putAway({ archived: true }), true);
  assert.deepEqual(opened, ['b']);
  restore();
  assert.equal(view.root, 'a');
  assert.deepEqual(opened, ['b', 'a']);
});

test('a refused Archive, a retired workflow and an unavailable destination never open another dossier', async () => {
  const { flow, view, opened } = fixture([question('b')], { archive: () => false, load: () => false });
  assert.equal(await flow.putAway({ archived: true }), false);
  assert.equal(view.root, 'a');
  assert.deepEqual(opened, []);
  const action = flow.dismissal('a');
  await action.commit(archived);
  assert.equal(view.root, null);
  flow.dispose();
  action.restored();
  assert.deepEqual(opened, ['b']);
});
