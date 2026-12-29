import test from 'node:test';
import assert from 'node:assert/strict';
import * as rails from '../web/rails.mjs';
import { outlineSnapshotKey, writeOutlineSnapshot } from '../web/outline-snapshot.mjs';
import { foldFixture } from './fixtures/rail_topic_fold_1161.mjs';

const navigation = ['aim-next.outline-open.user', 'aim-next.folder-open.user', 'aim-next.topic-fold.user:w', 'aim-next.topic-fold.monograms.user:w',
  'aim-next.topic-lists.user.root', 'aim-next.things.user', 'aim-next.outline-snapshot.v1',
  'theseus-shelf-archive', 'theseus-settings-section'];
const retained = ['writing-recovery', 'aim-next.topic-draft', 'theseus-archive-view', 'another-app'];
function tab(type = 'navigate', opener = {}, length = 1) {
  const sessionStorage = Object.fromEntries([...navigation, ...retained].map(key => [key, 'value']));
  Object.defineProperty(sessionStorage, 'removeItem', { value(key) { delete this[key]; } });
  return { opener, history: { length }, performance: { getEntriesByType: () => [{ type }] }, sessionStorage };
}

test('2055 a fresh window with an opener discards only the copied rail navigation', () => {
  const win = tab();
  assert.equal(rails.railTabStorage(win), win.sessionStorage);
  assert.deepEqual(Object.keys(win.sessionStorage), retained);
});

test('2055 normal navigation, reload and history keep tab choices without scanning storage', () => {
  for (const win of [tab('reload'), tab('back_forward'), tab('navigate', null), tab('navigate', {}, 2)]) {
    let scans = 0;
    win.sessionStorage = new Proxy(win.sessionStorage, { ownKeys(target) { scans++; return Reflect.ownKeys(target); } });
    assert.equal(rails.railTabStorage(win), win.sessionStorage);
    assert.equal(scans, 0);
    assert.deepEqual(Object.keys(win.sessionStorage), [...navigation, ...retained]);
  }
  assert.equal(rails.railTabStorage({ get sessionStorage() { throw Error('disabled'); }, localStorage: {} }), null);
});

function store(seed = {}) {
  const values = new Map(Object.entries(seed));
  return { values, get length() { return values.size; }, key: i => [...values.keys()][i],
    getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value),
    removeItem: key => values.delete(key) };
}

test('2055 only one simultaneous fresh arrival inherits this reader’s folds, without touching preferences or another reader', async () => {
  const reader = { instance_id: 'inst', actor: 'me' };
  const scope = JSON.stringify(['inst', 'me']);
  const folds = { ['aim-next.outline-open.' + scope]: '{"every":false,"marks":{"w2":true}}',
    ['aim-next.folder-open.' + scope]: '{"folder":true}', ['aim-next.topic-fold.' + scope + ':w2']: 'open',
    'aim-next.topic-lists.inst.me': '{"archived":true}', 'aim-next.topic-lists.inst.me.folder': '{"done":true}',
    'aim-next.things.inst.me': '{"people":true}', 'theseus-shelf-archive': 'open', 'theseus-shelf-trash': 'open' };
  const others = { 'aim-next.outline-open.["inst","someone"]': '{"all":true}', 'aim-next.topic-lists.inst.merry': '{}',
    'theseus-look': 'paper', 'theseus-settings-section': 'Reading', 'theseus-archive-view': 'list', 'writing-recovery': 'draft' };
  const localStorage = store({ ...folds, ...others }), a = store(), b = store();
  let queue = Promise.resolve(), requests = 0;
  const locks = { request(key, fn) { requests++; return queue = queue.then(fn); } };
  const arrive = sessionStorage => rails.importRailFolds({ localStorage, sessionStorage, navigator: { locks } }, reader);
  await Promise.all([arrive(a), arrive(b)]);
  const mark = { ['aim-next.rail-folds-imported.' + scope]: '1' };
  assert.deepEqual(Object.fromEntries(a.values), { ...folds, ...mark });
  assert.deepEqual(Object.fromEntries(b.values), mark);
  assert.equal(requests, 2);
  for (const [key, value] of Object.entries(others)) assert.equal(localStorage.getItem(key), value);
  const edits = { ...folds, 'theseus-shelf-archive': 'closed' };
  a.setItem('theseus-shelf-archive', 'closed');
  localStorage.key = () => assert.fail('later arrivals should not scan device storage');
  await arrive(a);
  await arrive(b);
  assert.deepEqual(Object.fromEntries(a.values), { ...edits, ...mark });
  assert.deepEqual(Object.fromEntries(b.values), mark);
  assert.equal(requests, 2);
});

test('2055 a failed import can retry without consuming the legacy folds or overwriting current tab choices', async () => {
  const reader = { instance_id: 'inst', actor: 'me' };
  const outline = 'aim-next.outline-open.["inst","me"]', folders = 'aim-next.folder-open.["inst","me"]';
  const localStorage = store({ [outline]: '{"w2":true}', [folders]: '{"f":true}' });
  const full = store(), set = full.setItem;
  full.setItem = (key, value) => { if (key === folders) throw Error('quota'); set(key, value); };
  await rails.importRailFolds({ localStorage, sessionStorage: full }, reader);
  assert.equal(full.length, 0);
  const mark = 'aim-next.rail-folds-imported.["inst","me"]';
  const next = store({ [outline]: '{"w2":false}' });
  const deviceWrite = localStorage.setItem;
  localStorage.setItem = () => { throw Error('device full'); };
  await rails.importRailFolds({ localStorage, sessionStorage: next }, reader);
  assert.deepEqual(Object.fromEntries(next.values), { [outline]: '{"w2":false}' });
  localStorage.setItem = deviceWrite;
  await rails.importRailFolds({ localStorage, sessionStorage: next }, reader);
  assert.equal(next.getItem(outline), '{"w2":false}');
  assert.equal(next.getItem(folders), '{"f":true}');
  const other = store(), tabWrite = other.setItem;
  const reload = () => rails.importRailFolds({ localStorage, sessionStorage: other,
    performance: { getEntriesByType: () => [{ type: 'reload' }] } }, reader);
  other.setItem = (key, value) => { if (key === mark) throw Error('tab full'); tabWrite(key, value); };
  await reload();
  assert.equal(other.length, 0);
  other.setItem = tabWrite;
  await reload();
  assert.equal(other.getItem(folders), '{"f":true}');
  assert.equal(other.getItem(mark), '1');
  await rails.importRailFolds({ get sessionStorage() { throw Error('blocked'); }, localStorage }, reader);
});

test('2055 the first tab keeps opposite topic folds for initials and ordinary layouts but a fresh sibling uses defaults', async () => {
  const bootstrap = { instance_id: 'inst', actor: 'me' };
  const localStorage = store(), first = store(), sibling = store();
  const render = (storage, choose = false) => {
    const f = foldFixture({ bootstrap, storage, workspaceId: 'w', count: 12 });
    const count = () => [...f.host.children].filter(n => n.matches('a[data-topic-id]') && !n.hidden).length;
    try {
      f.flush();
      if (choose) f.emit(f.button, 'click'); // More topics in the ordinary outline.
      const ordinary = count();
      f.outcome.fold.syncInitial(true);
      if (choose) f.emit(f.button, 'click'); // Show fewer with initials.
      return [ordinary, count()];
    } finally { f.close(); }
  };
  const arrive = async sessionStorage => {
    await rails.importRailFolds({ localStorage, sessionStorage }, bootstrap);
    return render(sessionStorage);
  };
  assert.deepEqual(render(localStorage, true), [12, 7]);
  localStorage.setItem('aim-next.topic-fold.monograms.["inst","other"]:w', 'folded');
  assert.deepEqual(await arrive(first), [12, 7]);
  assert.equal(first.getItem('aim-next.topic-fold.monograms.["inst","other"]:w'), null);
  assert.deepEqual(await arrive(first), [12, 7], 'reload');
  assert.deepEqual(await arrive(sibling), [7, 12], 'a sibling uses each layout’s default');
  assert.deepEqual(render(first, true), [7, 12]);
  assert.deepEqual(await arrive(first), [7, 12], 'clearing both exceptions survives a second reload');
});

test('2055 two tabs open before release each import folds once, while a fresh tab stays fresh on reload', async () => {
  const reader = { instance_id: 'inst', actor: 'me' };
  const scope = JSON.stringify(['inst', 'me']);
  const outline = 'aim-next.outline-open.' + scope, folder = 'aim-next.folder-open.' + scope;
  const folds = { [outline]: '{"w1":true,"w2":true}', [folder]: '{"f":true}',
    ['aim-next.topic-fold.' + scope + ':w1']: 'open', ['aim-next.topic-fold.monograms.' + scope + ':w1']: 'folded',
    'aim-next.topic-lists.inst.me.f': '{"done":true}', 'aim-next.things.inst.me': '{"people":true}',
    'theseus-shelf-archive': 'open' };
  for (const kind of ['reload', 'back_forward']) {
    const localStorage = store(folds), a = store(), b = store(), fresh = store();
    const arrive = (sessionStorage, type) => rails.importRailFolds({ localStorage, sessionStorage,
      performance: { getEntriesByType: () => [{ type }] } }, reader);
    await arrive(a, 'reload');
    a.setItem(folder, '{"f":false}');
    await arrive(b, kind);
    for (const [key, value] of Object.entries(folds)) assert.equal(b.getItem(key), value, kind + ' ' + key);
    b.removeItem(outline);
    await arrive(b, 'reload');
    await arrive(a, 'reload');
    assert.equal(b.getItem(outline), null, 'a deliberately cleared outcome must stay cleared');
    assert.equal(a.getItem(folder), '{"f":false}');
    await arrive(fresh, 'navigate');
    await arrive(fresh, 'reload');
    for (const key of Object.keys(folds)) assert.equal(fresh.getItem(key), null, key);
    for (const [key, value] of Object.entries(folds)) assert.equal(localStorage.getItem(key), value);
  }
});

test('2055 an old tab pressing a topic on upgrade keeps its folds from a matching outline only', async () => {
  const reader = { instance_id: 'inst', actor: 'me', person: {}, outline_session: 'me-1',
    authority: { authority_id: 'here', authority_epoch: 'epoch' }, outline_version: 'new-list' };
  const scope = JSON.stringify(['inst', 'me']);
  const outcome = 'aim-next.outline-open.' + scope, folder = 'aim-next.folder-open.' + scope;
  const folds = { [outcome]: '{"w1":true,"w2":true}', [folder]: '{"f":true}' };
  const localStorage = store(folds);
  const navigate = sessionStorage => rails.importRailFolds({ localStorage, sessionStorage,
    performance: { getEntriesByType: () => [{ type: 'navigate' }] } }, reader);
  await navigate(store()); // A different tab upgraded first.
  const snapshot = 'aim-next.outline-snapshot.v1';
  const previous = who => {
    const tab = store();
    writeOutlineSnapshot(tab, outlineSnapshotKey(who, { value: null }), 'old-list',
      { outcomes: { instance_id: who.instance_id, items: [] }, topics: [] });
    return tab;
  };
  const old = previous(reader), saved = old.getItem(snapshot);
  await navigate(old);
  assert.equal(old.getItem(outcome), folds[outcome]);
  assert.equal(old.getItem(folder), folds[folder]);
  assert.equal(old.getItem(snapshot), saved, 'recognition must not restore or remove old rows');
  old.removeItem(folder);
  await navigate(old);
  assert.equal(old.getItem(folder), null, 'import only once');
  for (const other of [store(), previous({ ...reader, actor: 'someone' }),
    previous({ ...reader, instance_id: 'elsewhere' }), previous({ ...reader, outline_session: 'me-2' }),
    store({ [snapshot]: '{' }), store({ [snapshot]: 'null' })]) {
    await navigate(other);
    assert.equal(other.getItem(outcome), null);
    assert.equal(other.getItem(folder), null);
    assert.equal(other.getItem('aim-next.rail-folds-imported.' + scope), '1');
  }
});
