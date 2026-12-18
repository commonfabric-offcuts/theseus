// Replacing an identical text node or resetting a hidden attribute still
// invalidates styles, even though the final markup looks unchanged.
import test from 'node:test';
import assert from 'node:assert/strict';
import { ArchiveShelf } from '../web/archive-shelf.mjs';
import { makeDossierListRow, paintDossierListRow } from '../web/dossier-list-row.mjs';
import { miniDocument } from './fixtures/mini_dom.mjs';

function writes(node, property) {
  let value = node[property], count = 0;
  Object.defineProperty(node, property, { get: () => value, set: next => { value = next; count++; } });
  return () => count;
}

test('1350 a repeated archive count keeps its text nodes and a changed count still paints', () => {
  const doc = miniDocument();
  const shelf = Object.assign(Object.create(ArchiveShelf.prototype), { list: [], remaining: 3, cursor: 'next',
    more: doc.createElement('button'), notice: doc.createElement('p') });
  shelf.paintPaging();
  const label = writes(shelf.more, 'textContent'), notice = writes(shelf.notice, 'textContent');
  shelf.paintPaging();
  assert.deepEqual([label(), notice()], [0, 0]);
  shelf.remaining = 2;
  shelf.pending = true;
  shelf.paintPaging();
  assert.equal(shelf.more.textContent, 'Show 2 more');
  assert.equal(shelf.notice.textContent, 'Loading archives…');
});

test('1350 unchanged Dock rows leave Done alone while a changed row updates it once', () => {
  const controls = makeDossierListRow(miniDocument(), 'button');
  const row = { title: 'Station', done: false };
  paintDossierListRow(controls, row);
  const hidden = writes(controls.done, 'hidden');
  paintDossierListRow(controls, row);
  assert.equal(hidden(), 0);
  row.done = true;
  paintDossierListRow(controls, row);
  paintDossierListRow(controls, row);
  assert.equal(hidden(), 1);
  assert.equal(controls.done.hidden, false);
});
