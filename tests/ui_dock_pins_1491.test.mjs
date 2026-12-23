import assert from 'node:assert/strict';
import test from 'node:test';
import { miniDocument } from './fixtures/mini_dom.mjs';
import { makeDossierListRow } from '../web/dossier-list-row.mjs';
import { OpenDossiers } from '../web/open-dossiers.mjs';
import { TopicPins } from '../web/topic-pins.mjs';

const tick = () => new Promise(resolve => setImmediate(resolve));
const record = (kind, id = 'map') => ({ id, kind, root_id: 'map', title: 'Map' });
const summary = (pins, commit_seq = 1) => ({ instance_id: 'i', topic_id: 't', pins, commit_seq });

function fixture(t, fields = {}) {
  const doc = miniDocument();
  const host = doc.byId('topic-pins');
  host.ownerDocument = doc;
  const row = { root_id: 'map', title: 'Map', ...fields };
  function list() {
    const controls = makeDossierListRow(doc, 'button', { folder: true });
    controls.button.dataset.openDossier = 'map';
    controls.mark.ownerDocument = doc;
    Object.defineProperty(controls.mark, 'firstElementChild', { get() {
      const node = this.children[0];
      if (node) node.dataset.glyph = node.getAttribute('data-glyph');
      return node;
    } });
    const box = doc.createElement('div');
    box.append(controls.button);
    return { box, controls, rows: new Map([['map', controls]]) };
  }
  const popup = list(), rail = list();
  const dock = Object.assign(Object.create(OpenDossiers.prototype), {
    doc, unfiltered: { items: new Map([['map', row]]) }, narrowed: { items: new Map([['map', { ...row }]]) },
    popList: popup, rail: { list: rail },
  });
  const paint = () => dock.syncDossierRow('map');
  const expect = (icon, state = 'read') => {
    for (const { controls: { mark, button } } of [popup, rail]) {
      assert.equal(mark.firstElementChild.getAttribute('data-glyph'), icon);
      assert.equal(mark.firstElementChild.getAttribute('width'), '14');
      assert.equal(mark.dataset.state, state);
      const label = button.getAttribute('aria-label');
      assert.equal(label.split(', ').includes('pinned'), icon === 'pin');
      if (icon === 'pin') assert.ok(label.startsWith('pinned, '));
    }
  };
  const pins = new TopicPins({ host, topicId: 't', bootstrap: { instance_id: 'i', actor: 'a' },
    run: fn => fn(), current: () => true, read: async () => summary([]), send: async () => ({ status: 'committed' }) });
  pins.dockChanged = snapshot => dock.syncPins(snapshot);
  t.after(() => pins.dispose());
  paint();
  return { dock, paint, expect, pins, popup, rail };
}

for (const [state, fields] of [['read', {}], ['new', { unread: 2 }], ['waiting', { unread: 3, waits: true }]]) {
  test('1491 both Dock views use the first page pin and retain the ' + state + ' color and label', async t => {
    const { pins, expect, paint, dock } = fixture(t, { pinned: true, ...fields });
    expect('pin', state);
    await pins.start();
    expect('dossier-open', state);
    dock.singleDossier = true;
    paint();
    expect('dossier-closed', state);
    pins.read = async () => summary([record('cover')]);
    await pins.refresh();
    expect('pin', state);
  });
}

test('1491 a snoozed row keeps its wake time and unread state when the pin changes', async t => {
  const { pins, expect, popup, rail } = fixture(t, {
    pinned: true, stage: 'Snoozed', snoozed_until_ms: Date.UTC(2030, 4, 1, 12, 30), unread: 1,
  });
  for (const icon of ['pin', 'dossier-open']) {
    if (icon === 'dossier-open') await pins.start();
    expect(icon, 'new');
    for (const { controls: { mark, button } } of [popup, rail]) {
      assert.equal(mark.getAttribute('data-snoozed'), '');
      assert.match(button.getAttribute('aria-label'), /Snoozed until /);
    }
  }
});

test('1491 an old summary and old Dock page cannot reverse a confirmed pin, unpin or Undo', async t => {
  const { pins, expect, paint } = fixture(t, { kept: true });
  expect('dossier-closed');
  await pins.start();
  const cover = record('cover'), whole = record('dossier');
  let active = [];
  pins.send = async (_, { kind, pinned }) => {
    active = pinned ? [...active, record(kind)] : active.filter(pin => pin.kind !== kind);
    return { status: 'committed' };
  };
  for (const [pin, on, icon] of [[whole, true, 'pin'], [cover, true, 'pin'], [whole, false, 'pin'],
    [cover, false, 'dossier-closed'], [cover, true, 'pin']]) {
    const old = Promise.withResolvers(), fresh = Promise.withResolvers(), previous = active;
    pins.read = () => old.promise;
    const loading = pins.refresh();
    pins.read = () => fresh.promise;
    const command = pins.set(pin, on);
    await tick();
    expect(icon);
    old.resolve(summary(previous));
    await loading;
    paint();
    expect(icon);
    fresh.resolve(summary(active));
    await command;
    expect(icon);
  }
});

test('1491 reply, picture, page and moved pins leave the folder and refused writes leave it unchanged', async t => {
  const { pins, expect } = fixture(t);
  pins.read = async () => summary([record('message'), record('message', 'child'), { ...record('picture'), attachment_id: 'a' },
    record('page'), { ...record('dossier'), moved: true, root_id: undefined }]);
  assert.equal(await pins.start(), true);
  expect('dossier-open');
  pins.send = async () => ({ status: 'refused' });
  await assert.rejects(pins.set(record('cover'), true));
  expect('dossier-open');
});

test('1491 the first summary reconciles divergent Dock pages, then unchanged pins leave both rows alone', async t => {
  const { dock, pins, rail, expect } = fixture(t);
  dock.paintRow(rail.controls, { root_id: 'map', title: 'Map', pinned: true });
  pins.read = async () => summary([record('cover')]);
  await pins.start();
  expect('pin');
  dock.syncDossierRow = () => assert.fail('unchanged summary repainted a Dock row');
  assert.equal(await pins.refresh(), true);
});

test('1491 a pin saved before the first summary preserves unrelated first-page pins', async t => {
  const { pins, expect } = fixture(t, { pinned: true });
  const previous = Promise.withResolvers(), after = Promise.withResolvers();
  pins.read = () => previous.promise;
  const loading = pins.start();
  pins.read = () => after.promise;
  const other = { kind: 'dossier', id: 'lake', root_id: 'lake', title: 'Lake' };
  const saved = pins.set(other, true);
  await tick();
  expect('pin');
  previous.resolve(summary([record('cover')]));
  await loading;
  expect('pin');
  after.resolve(summary([record('cover'), other], 3));
  await saved;
  expect('pin');
});

test('1491 unpin from a late first summary takes effect before the replacement read', async t => {
  const { pins, expect, paint } = fixture(t, { pinned: true });
  const first = Promise.withResolvers(), second = Promise.withResolvers();
  const map = record('cover');
  const lake = { kind: 'dossier', id: 'lake', root_id: 'lake', title: 'Lake' };
  pins.read = () => first.promise;
  const loading = pins.start();
  const pinLake = pins.set(lake, true);
  await tick();
  pins.read = () => second.promise;
  first.resolve(summary([map]));
  await loading;
  await tick();
  expect('pin');
  const unpinMap = pins.set(map, false);
  await tick();
  expect('dossier-open');
  paint();
  expect('dossier-open');
  pins.read = async () => summary([lake]);
  second.resolve(summary([lake, map]));
  await Promise.all([pinLake, unpinMap]);
  expect('dossier-open');
});

test('1491 a restored page wins over the older Trash summary until newer pin data arrives', async t => {
  const { dock, expect, paint, pins } = fixture(t);
  await pins.start();
  Object.assign(dock, {
    read: async () => ({ items: [{ root_id: 'map', title: 'Map', pinned: true }], counts: { open: 1 },
      next_cursor: null, commit_seq: 3 }),
    readCurrent: () => true, archiveFolds: new Map(), shown() {}, setCount() {}, paint,
  });
  for (const page of [dock.unfiltered, dock.narrowed]) {
    await dock.readRows(page, null);
    assert.equal(page.error, null);
    assert.deepEqual([...page.items.values()], (await dock.read()).items);
  }
  expect('pin');
  pins.read = async () => summary([], 2);
  await pins.refresh();
  expect('pin');
  pins.read = async () => summary([], 4);
  await pins.refresh();
  expect('dossier-open');
});

test('1491 Archive Undo keeps a newer page pin and its join cursor while the Pins summary is delayed', async t => {
  const { dock, pins, paint, expect } = fixture(t);
  await pins.start();
  const cursor = [8, 'ridge'];
  const page = dock.unfiltered;
  const saved = { root_id: 'map', title: 'Map', pinned: true, placement: { observed_through: 10, aside_revision: 2 } };
  Object.assign(page, { items: new Map(), cursor, moreRequest: { offset: 1, focus: null } });
  Object.assign(dock, {
    narrowed: null, placements: new Map(), archiveFolds: new Map(), readCurrent: () => true,
    read: async () => ({ items: [saved], counts: { open: 1 }, next_cursor: null, commit_seq: 3 }),
    holdScroll: () => ({ restore() {} }), popup: { open: false }, setCount() {}, shown() {}, paint,
  });
  await dock.readRows(page, null);
  assert.equal(page.error, null);
  expect('pin');
  const { rail, popList } = dock;
  dock.rail = dock.popList = null;
  const fold = dock.foldArchive('map');
  const receipt = { message_id: 'map', topic_id: 't', through: 10, changed: true, aside_revision: 3, acts_version: 12 };
  fold.confirmed(receipt, { root_id: 'map', through: 10, below: true, aside_revision: 3, at: { messages: 10 } });
  assert.equal(page.items.has('map'), false);
  fold.restore({ ...receipt, through: null, aside_revision: 4 });
  Object.assign(dock, { rail, popList });
  paint();
  expect('pin');
  dock.read = async args => {
    assert.deepEqual(args.cursor, cursor);
    return { items: [saved] };
  };
  assert.ok(await dock.checkJoinTitles(page, [page.items.get('map')], () => true));
});
