import assert from 'node:assert/strict';
import test from 'node:test';
import { ArchiveShelf } from '../web/archive-shelf.mjs';
import { ThingsRail } from '../web/things-rail.mjs';
import { renderer799 } from './fixtures/renderer799.mjs';

function shelfFor(store = new Map(), readTrash = async () => ({ items: [], next_cursor: null })) {
  const doc = renderer799().list.ownerDocument;
  doc.body = doc.createElement('body');
  doc.body.root = true;
  doc.defaultView = { addEventListener() {}, localStorage: {
    getItem: key => store.get(key), setItem: (key, value) => store.set(key, value),
  } };
  const shelf = new ArchiveShelf({ doc, readTrash });
  doc.body.append(shelf.root);
  const paint = n => {
    shelf.paint(Array.from({ length: n }, (_, i) => ({ stack: {
      id: 'd' + i, dossier: 'd' + i, head: { id: 'd' + i, seq: i + 1, body: 'Record ' + i }, replies: [],
    } })));
    shelf.update(false, true);
  };
  paint(0);
  return { doc, shelf, paint };
}

test('1483 both controls survive an empty shelf and only opening Trash reads it', async () => {
  let reads = 0;
  const { shelf } = shelfFor(new Map(), async () => { reads++; return { items: [], next_cursor: null }; });
  assert.equal(shelf.root.hidden, false);
  assert.deepEqual(shelf.head.children.map(el => el.getAttribute('aria-label')), ['Archived', 'Trash', 'Archived view']);
  assert.equal(shelf.count.textContent, '0');
  assert.equal(shelf.trash.count.textContent, '');
  assert.equal(shelf.view.trigger.hidden, true);
  assert.equal(shelf.toggle.getAttribute('aria-expanded'), 'false');
  shelf.toggle.onclick();
  assert.equal(shelf.view.trigger.hidden, false);
  assert.equal(reads, 0);
  await shelf.trash.summary.onclick();
  assert.equal(reads, 1);
  assert.equal(shelf.trash.count.textContent, '0');
  assert.equal(shelf.trash.root.hidden, false);
  shelf.toggle.onclick();
  assert.equal(shelf.panel.hidden, true);
  assert.equal(shelf.trash.root.hidden, false);
  shelf.trash.summary.onclick();
  assert.equal(shelf.root.hidden, false);
  assert.equal(shelf.trash.count.textContent, '0');
});

test('1483 the stored choices survive hiding the rail, tag filters and a fresh page', async () => {
  const store = new Map(), { shelf } = shelfFor(store);
  shelf.toggle.onclick();
  await shelf.trash.summary.onclick();
  shelf.view.buttons[2].onclick();
  shelf.pickedTag = { key: 'trail' };
  shelf.update(false, true);
  assert.equal(shelf.trash.summary.hidden, true);
  shelf.pickedTag = null;
  shelf.update(false, false);
  assert.equal(shelf.root.hidden, true);
  shelf.update(false, true);
  assert.equal(shelf.trash.root.hidden, false);
  const next = shelfFor(store);
  assert.equal(next.shelf.panel.hidden, false);
  assert.equal(next.shelf.trash.root.hidden, false);
  assert.equal(next.shelf.root.dataset.view, 'list');
  next.shelf.toggle.onclick();
  const last = shelfFor(store);
  assert.equal(last.shelf.panel.hidden, true);
  assert.equal(last.shelf.trash.root.hidden, false);
  assert.equal(shelfFor().shelf.trash.root.hidden, true);
});

test('1483 Auto switches after 18, keeps the same replicas, and hides folded rows from rail keys', () => {
  const { shelf, paint, doc } = shelfFor();
  const rows = () => ThingsRail.prototype.treeRows.call({
    drawnOnce: true, host: doc.body, sectionRows: () => [],
  }, false);
  paint(18);
  assert.equal(shelf.root.dataset.view, 'grid');
  assert.deepEqual(rows().map(row => row.key), ['archived', 'trash']);
  shelf.toggle.onclick();
  assert.equal(rows().length, 20);
  const first = shelf.replicas.get('d0');
  paint(19);
  assert.equal(shelf.root.dataset.view, 'list');
  assert.equal(shelf.replicas.get('d0'), first);
  shelf.toggle.onclick();
  assert.deepEqual(rows().map(row => row.key), ['archived', 'trash']);
  paint(18);
  assert.equal(shelf.root.dataset.view, 'grid');
});

test('1483 blocked storage leaves both controls usable in this page', async () => {
  const denied = () => { throw Error('storage unavailable'); };
  const { shelf } = shelfFor({ get: denied, set: denied });
  shelf.toggle.onclick();
  await shelf.trash.summary.onclick();
  assert.equal(shelf.panel.hidden, false);
  assert.equal(shelf.trash.root.hidden, false);
  shelf.trash.show(false);
  await shelf.trash.show(true);
  assert.equal(shelf.trash.root.hidden, false);
});
