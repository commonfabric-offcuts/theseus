import assert from 'node:assert/strict';
import test from 'node:test';
import { miniDocument } from './fixtures/mini_dom.mjs';
import { mountToast } from '../web/toast-tray.mjs';
import { FolderSelection } from '../web/folder-selection.mjs';

function scenario() {
  let saved, refreshes = 0, shown = 0;
  const outcome = { id: 'w', item: { title: 'Work' },
    folders: { rows: new Map(), identify(row, item) { row.folder = item; } } };
  const selection = Object.assign(Object.create(FolderSelection.prototype), {
    outline: { handles: { bootstrap: { authority: {} } }, sessionFenced: () => false, folderCreationActions() {},
      tabStorage: { setItem(_, raw) { saved = JSON.parse(raw); }, getItem() { return JSON.stringify(saved); }, removeItem() { saved = null; } } },
    identity: 'test', moves: { actions: () => [] }, deferredRenames: [], say() {}, placeFolderDraft() {},
    refresh() { refreshes++; },
    presentUndo() { shown++; this.undoNotice.status = { textContent: this.undoNotice.words }; },
  });
  async function create(id, parentId = null) {
    await selection.finishFolderAdd({ outcome, parentId, row: { button: { setAttribute() {} } }, status: {}, check: {} },
      { status: 'committed', result: { folder: { id, revision: 1, name: 'New folder', parent_id: parentId },
        undo: { operation_id: 'create-' + id } } });
    return selection.undoNotice;
  }
  const rename = (id, name, options = {}) => selection.finish({
    outcome, mode: 'rename', creationId: 'create-' + id, settleRename: () => true, ...options,
  }, name ? { status: 'committed', result: { folder: { id, name, revision: 2 }, previous_name: 'New folder' } }
    : { status: 'rejected', error: { code: 'FORBIDDEN' } }, true);
  return { selection, outcome, create, rename, saved: () => saved, counts: () => [shown, refreshes] };
}

test('a committed first name updates the existing creation notice and its tab copy after refusal', async () => {
  const s = scenario(), notice = await s.create('a');
  const { change, expires, status } = notice;
  assert.equal(status.textContent, 'Made folder “New folder”');
  await s.rename('a', null);
  assert.equal(status.textContent, 'Made folder “New folder”');
  assert.equal(s.saved().undo.words, status.textContent);
  await s.rename('a', 'Alder', { envelope: { args: { name: '  Alder  ' } } });
  assert.equal(status.textContent, 'Made folder “Alder”');
  assert.equal(s.selection.undoNotice, notice);
  assert.equal(notice.change, change);
  assert.equal(notice.expires, expires);
  assert.equal(s.saved().undo.words, status.textContent);
  assert.equal(s.saved().undo.expires, expires);
  assert.equal(s.saved().undo.operationId, 'create-a');
  assert.deepEqual(s.counts(), [1, 1]);
});

test('a late initial rename cannot update a later creation, another outcome or an expired notice', async () => {
  const s = scenario(), first = await s.create('a'), second = await s.create('b');
  await s.rename('a', 'Alder');
  await s.rename('b', 'Other', { outcome: { id: 'other' } });
  assert.equal(first.words, 'Made folder “New folder”');
  assert.equal(second.status.textContent, first.words);
  await s.rename('b', 'Birch');
  assert.equal(second.status.textContent, 'Made folder “Birch”');
  const expired = await s.create('c'), oldStatus = expired.status;
  expired.status = null; // The tray removed this notice when its timer ran out.
  expired.expires = Date.now() - 1;
  await s.rename('c', 'Cedar');
  assert.equal(oldStatus.textContent, 'Made folder “New folder”');
  assert.equal(expired.words, oldStatus.textContent);
  assert.equal(s.saved(), null);
  s.selection.undoNotice = null;
  await s.rename('c', 'Cedar');
  assert.equal(s.selection.undoNotice, null);
  assert.deepEqual(s.counts(), [3, 5]);
});

test('a recovered rename keeps the nested location and original creation operation', async () => {
  const s = scenario();
  s.outcome.folders.rows.set('parent', { folder: { name: 'Kitchen' } });
  const before = await s.create('child', 'parent');
  const authority = { authority_id: 'author', authority_epoch: 1 };
  s.selection.outline.handles.bootstrap = { instance_id: 'instance', authority };
  s.selection.pending = { mode: 'rename', outcome: s.outcome, creationId: before.change.operationId,
    envelope: { kind: 'folder.rename', instance_id: 'instance', operation_id: 'rename-child',
      target: { workspace_id: 'w', folder_id: 'child' }, args: { name: 'Herbs' }, expected: { authority, folder_revision: 1 } } };
  assert.ok(s.selection.keep());
  s.selection.restore();
  const { pending, undoNotice: restored } = s.selection;
  assert.notEqual(restored, before);
  assert.ok(pending.restored);
  assert.equal(pending.creationId, before.change.operationId);
  s.selection.pending = null;
  await s.selection.finish(pending, { status: 'committed', result: {
    folder: { id: 'child', name: 'Herbs', revision: 2 }, previous_name: 'New folder' } }, false);
  assert.equal(s.saved().pending, undefined);
  assert.equal(restored.words, 'Made folder “Herbs” inside “Kitchen”');
  assert.equal(restored.expires, before.expires);
  assert.equal(s.saved().undo.operationId, 'create-child');
  assert.deepEqual(s.counts(), [1, 1]);
});

test('naming a folder made from a selection keeps the count and the original Undo target', async () => {
  const s = scenario();
  Object.assign(s.selection, { doc: {}, clear() {} });
  s.selection.outline.outcomes = new Map();
  await s.selection.finish({ mode: 'create', outcome: s.outcome }, { status: 'committed', result: {
    folder: { id: 'group', name: 'New folder' }, changes: [{}, {}], undo: { operation_id: 'create-group' },
  } }, false);
  const original = s.selection.undoNotice;
  assert.equal(original.words, 'Made folder “New folder” with 2 topics');
  await s.rename('group', 'Alder');
  assert.equal(original.status.textContent, 'Made folder “Alder” with 2 topics');
  assert.equal(s.saved().undo.operationId, 'create-group');
  assert.deepEqual(s.counts(), [1, 2]);
});

function trayScenario(t) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 10000 });
  const s = scenario(), doc = miniDocument();
  doc.body = doc.byId('body');
  s.selection.doc = doc;
  delete s.selection.presentUndo; // Use the actual tray and its pausable timer.
  return { ...s, doc, tick: ms => t.mock.timers.tick(ms) };
}

for (const pause of ['pointerenter', 'focusin']) {
  test(`a creation Undo paused by ${pause} takes a late saved name without extending its lifetime`, async t => {
    const { create, rename, selection, doc, saved, tick } = trayScenario(t);
    const notice = await create('a'), { expires, change } = notice;
    const toast = doc.body.querySelector('.kept-dossier-toast'), button = toast.querySelector('button');
    const status = toast.querySelector('[role=status]');
    tick(1000);
    if (pause === 'focusin') button.focus();
    toast.listeners[pause]();
    tick(6000);
    await rename('a', 'Alder');
    assert.equal(status.textContent, 'Made folder “Alder”');
    assert.equal(notice.words, status.textContent);
    assert.equal(selection.undoNotice, notice);
    assert.equal(notice.expires, expires);
    assert.equal(saved(), null, 'tab recovery has expired');
    assert.equal(doc.body.querySelector('button'), button);
    if (pause === 'focusin') {
      assert.equal(doc.activeElement, button);
      let target;
      selection.undo = value => { target = value; };
      button.onclick();
      assert.equal(target, change);
      assert.equal(selection.undoNotice, null);
    } else {
      toast.listeners.pointerleave();
      tick(4999);
      assert.ok(button.isConnected);
      tick(1);
    }
    assert.equal(button.isConnected, false);
    assert.ok(!notice.status);
    assert.equal(saved(), null);
  });
}

test('a late saved name cannot revive a dismissed or timed-out creation Undo', async t => {
  const { create, rename, selection, doc, saved, tick } = trayScenario(t);
  for (const id of ['dismissed', 'expired']) {
    const notice = await create(id), status = doc.body.querySelector('[role=status]');
    if (id === 'dismissed') selection.dismissUndo();
    tick(7000);
    assert.ok(!notice.status);
    await rename(id, 'Alder');
    assert.equal(status.textContent, 'Made folder “New folder”');
    assert.equal(doc.body.querySelector('.kept-dossier-toast'), null);
    assert.equal(saved(), null);
  }
});

test('a creation Undo waiting for room shows the saved name when the tray admits it', async t => {
  const { create, rename, selection, doc, saved, tick } = trayScenario(t);
  const blockers = Array.from({ length: 3 }, () => mountToast(doc, doc.createElement('div'), { persistent: true }));
  const notice = await create('a'), { expires } = notice;
  tick(7000);
  await rename('a', 'Alder');
  assert.equal(doc.body.querySelector('.kept-dossier-toast'), null);
  blockers.shift().dismiss();
  assert.equal(doc.body.querySelector('[role=status]').textContent, 'Made folder “Alder”');
  assert.equal(notice.expires, expires);
  assert.equal(saved(), null);
  selection.dismissUndo();
  for (const blocker of blockers) blocker.dismiss();
});
