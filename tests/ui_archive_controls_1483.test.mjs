import assert from 'node:assert/strict';
import test from 'node:test';
import { ArchiveShelf } from '../web/archive-shelf.mjs';
import { ThingsRail } from '../web/things-rail.mjs';
import { renderer799 } from './fixtures/renderer799.mjs';

function shelfFor(store = new Map(), readTrash = async () => ({ items: [], next_cursor: null }), device = store) {
  const doc = renderer799().list.ownerDocument;
  doc.body = doc.createElement('body');
  doc.body.root = true;
  doc.defaultView = { addEventListener() {}, localStorage: {
    getItem: key => device.get(key), setItem: (key, value) => device.set(key, value),
  }, sessionStorage: {
    getItem: key => store.get(key), setItem: (key, value) => store.set(key, value),
  } };
  const shelf = new ArchiveShelf({ doc, readTrash });
  doc.body.append(shelf.root);
  shelf.setDossierCounts({ trashed: 1 });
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
  const { shelf, paint } = shelfFor(new Map(), async () => {
    reads++;
    return { items: [{ message_id: 'old', excerpt: 'Old notes' }], next_cursor: null };
  });
  shelf.beside = () => true;
  const archive = shelf.archived.toggle, trash = shelf.trash.summary;
  shelf.setDossierCounts({ archived: 0, done: 0, trashed: 0 });
  paint(0);
  assert.equal(shelf.root.hidden, true);
  assert.equal(archive.hidden, true);
  assert.equal(trash.hidden, true);
  shelf.setDossierCounts({ archived: 1, done: 0, trashed: 1 });
  paint(1);
  assert.equal(shelf.archived.toggle, archive);
  assert.equal(shelf.trash.summary, trash);
  assert.equal(archive.hidden, false);
  assert.equal(trash.hidden, false);
  assert.equal(shelf.root.hidden, false);
  assert.deepEqual(shelf.head.children.map(el => el.getAttribute('aria-label')), ['Done', 'Archived', 'Trash', 'Archived view']);
  assert.equal(shelf.archived.count.textContent, '1');
  assert.equal(shelf.trash.count.textContent, '1');
  assert.equal(shelf.view.trigger.hidden, true);
  assert.equal(shelf.archived.toggle.getAttribute('aria-expanded'), 'false');
  shelf.archived.toggle.onclick();
  assert.equal(shelf.view.trigger.hidden, false);
  assert.equal(reads, 0);
  await shelf.trash.summary.onclick();
  assert.equal(reads, 1);
  assert.equal(shelf.trash.count.textContent, '1');
  assert.equal(shelf.trash.root.hidden, false);
  shelf.archived.toggle.onclick();
  assert.equal(shelf.archived.panel.hidden, true);
  assert.equal(shelf.trash.root.hidden, false);
  shelf.trash.summary.onclick();
  assert.equal(shelf.root.hidden, false);
  assert.equal(shelf.trash.count.textContent, '1');
});

test('1483 the stored choices survive hiding the rail, tag filters and a fresh page', async () => {
  const store = new Map(), { shelf } = shelfFor(store);
  shelf.archived.toggle.onclick();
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
  assert.equal(next.shelf.archived.panel.hidden, false);
  assert.equal(next.shelf.trash.root.hidden, false);
  assert.equal(next.shelf.root.dataset.view, 'list');
  next.shelf.archived.toggle.onclick();
  const last = shelfFor(store);
  assert.equal(last.shelf.archived.panel.hidden, true);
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
  shelf.archived.toggle.onclick();
  assert.equal(rows().length, 20);
  const first = shelf.replicas.get('d0');
  paint(19);
  assert.equal(shelf.root.dataset.view, 'list');
  assert.equal(shelf.replicas.get('d0'), first);
  shelf.archived.toggle.onclick();
  assert.deepEqual(rows().map(row => row.key), ['archived', 'trash']);
  paint(18);
  assert.equal(shelf.root.dataset.view, 'grid');
});

test('1483 blocked storage leaves both controls usable in this page', async () => {
  const denied = () => { throw Error('storage unavailable'); };
  const { shelf } = shelfFor({ get: denied, set: denied });
  shelf.archived.toggle.onclick();
  await shelf.trash.summary.onclick();
  assert.equal(shelf.archived.panel.hidden, false);
  assert.equal(shelf.trash.root.hidden, false);
  shelf.trash.show(false);
  await shelf.trash.show(true);
  assert.equal(shelf.trash.root.hidden, false);
});

test('1483 archive flies to the folded tray, or the corner when it is out of view', () => {
  const { shelf, doc, paint } = shelfFor();
  paint(1);
  const target = { left: 1100, top: 450, width: 36, height: 30 };
  const replica = shelf.replicas.get('d0');
  shelf.beside = () => true;
  shelf.archived.toggle.getClientRects = () => [target];
  shelf.archived.toggle.getBoundingClientRect = () => target;
  replica.getClientRects = () => shelf.archived.panel.hidden ? [] : [target];
  replica.getBoundingClientRect = () => target;
  assert.equal(shelf.replicaRect('d0'), target);
  Object.assign(doc.defaultView, { innerWidth: 1440, innerHeight: 900 });
  const ghost = doc.createElement('div');
  let last;
  ghost.animate = frames => {
    last = frames.at(-1).transform;
    return { finished: new Promise(() => {}), cancel() {} };
  };
  for (const visible of [true, false]) {
    shelf.visibleReplica = el => el === shelf.archived.toggle && visible ? target : null;
    const rect = { left: 0, top: 0, width: 360, height: 300 };
    assert.equal(shelf.fly({ ghost, rect }, 'd0', null, null, { allowCorner: true }), true);
    const end = visible ? target : shelf.corner();
    assert.ok(last.startsWith(`translate(${end.left}px,${end.top}px)`), last);
    shelf.land('d0');
    assert.equal(ghost.isConnected, false);
    assert.equal(shelf.archived.toggle.classList.contains('shelf-landing'), false);
  }
  assert.equal(shelf.archived.panel.hidden, true);
  shelf.archived.toggle.onclick();
  shelf.visibleReplica = el => el === replica ? target : null;
  assert.equal(shelf.fly({ ghost, rect: target }, 'd0'), true);
  assert.equal(shelf.flights.get('d0').replica, replica);
  shelf.land('d0');
});

test('1483 folding a scrolled shelf reserves space only until it reopens or scrolls home', () => {
  const { doc, shelf } = shelfFor();
  const rail = doc.body;
  rail.id = 'things';
  rail.getBoundingClientRect = () => ({ bottom: 900 });
  shelf.root.getBoundingClientRect = () => ({ top: 200 });
  Object.defineProperty(shelf.root, 'style', { value: { removeProperty() { this.minHeight = ''; } } });
  Object.defineProperty(shelf.root, 'offsetHeight', { get: () => shelf.archived.panel.hidden ? 700 : 900 });
  shelf.watch(rail);
  shelf.archived.toggle.onclick();
  rail.scrollTop = 100;
  shelf.archived.toggle.onclick();
  assert.equal(shelf.root.style.minHeight, '700px');
  shelf.archived.toggle.onclick();
  assert.equal(shelf.root.style.minHeight, '');
  shelf.archived.toggle.onclick();
  assert.equal(shelf.root.style.minHeight, '700px');
  rail.scrollTop = 0;
  rail.listeners.scroll({ target: rail });
  assert.equal(shelf.root.style.minHeight, '');
});

test('2055 shelf disclosures stay with their tab while archive layout follows the device', async () => {
  const device = new Map(), a = new Map(), b = new Map();
  const first = shelfFor(a, undefined, device).shelf;
  first.archived.toggle.onclick();
  await first.trash.summary.onclick();
  first.view.buttons[2].onclick();
  const second = shelfFor(b, undefined, device).shelf;
  assert.equal(second.archived.panel.hidden, true);
  assert.equal(second.trash.root.hidden, true);
  assert.deepEqual([...device], [['theseus-archive-view', 'list']]);
  assert.equal(shelfFor(a, undefined, device).shelf.archived.panel.hidden, false);
});
