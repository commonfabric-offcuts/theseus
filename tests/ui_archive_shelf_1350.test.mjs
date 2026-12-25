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
  const shelf = Object.create(ArchiveShelf.prototype);
  const fold = { list: [], remaining: 3, cursor: 'next',
    more: doc.createElement('button'), notice: doc.createElement('p') };
  shelf.paintPaging(fold);
  const label = writes(fold.more, 'textContent'), notice = writes(fold.notice, 'textContent');
  shelf.paintPaging(fold);
  assert.deepEqual([label(), notice()], [0, 0]);
  fold.remaining = 2;
  fold.request = Symbol();
  shelf.paintPaging(fold);
  assert.equal(fold.more.textContent, 'Show 2 more');
  assert.equal(fold.notice.textContent, 'Loading archives…');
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
