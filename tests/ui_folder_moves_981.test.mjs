import assert from 'node:assert/strict';
import test from 'node:test';
import { FolderMoves } from '../web/folder-move.mjs';

test('a failed folder refresh keeps keyboard reordering fenced until the committed tree appears', async () => {
  const b = { folder: { id: 'B', name: 'B', parent_id: null, revision: 1 } };
  const a = { folder: { id: 'A', name: 'A', parent_id: null, revision: 1 } };
  const c = { folder: { id: 'C', name: 'C', parent_id: null, revision: 1 } };
  const d = { folder: { id: 'D', name: 'D', parent_id: null, revision: 1 } };
  const rows = (...ordered) => new Map(ordered.map(row => [row.folder.id, row]));
  const outcome = { id: 'w', folders: { rows: rows(b, c, d, a) }, rail: { load: async () => false } };
  const actions = [];
  const moves = new FolderMoves({
    doc: { activeElement: null }, handles: {}, bootstrap: {}, refreshFolders() {},
    tree: { say() {} },
    folderSelection: {
      ready: () => true,
      offerUndo() {},
      envelope: (_handles, kind, target, args, expected) => ({ kind, target, args, expected }),
      submit: action => actions.push(action),
    },
  });

  const written = { ...a.folder, revision: 2 };
  await moves.finish({ outcome, mode: 'move-folder', row: a }, { folder: written, undo: { operation_id: 'move' } }, true);
  moves.move(outcome, b, moves.targets(outcome, b).step(1));
  assert.deepEqual(actions, []);

  a.folder = written;
  outcome.folders.rows = rows(b, a, c, d);
  moves.move(outcome, b, moves.targets(outcome, b).step(1));
  assert.deepEqual(actions.map(action => action.envelope), [{
    kind: 'folder.move', target: { workspace_id: 'w', folder_id: 'B' },
    args: { parent_id: null, before_id: 'C' }, expected: { folder_revision: 1 },
  }]);
});
