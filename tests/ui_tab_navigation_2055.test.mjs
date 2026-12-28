import test from 'node:test';
import assert from 'node:assert/strict';
import * as rails from '../web/rails.mjs';

const navigation = ['aim-next.outline-open.user', 'aim-next.folder-open.user', 'aim-next.topic-fold.user:w',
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

test('2055 only one simultaneous arrival inherits this reader’s folds, without touching preferences or another reader', async () => {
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
  assert.deepEqual(Object.fromEntries(a.values), folds);
  assert.equal(b.length, 0);
  assert.equal(requests, 2);
  for (const [key, value] of Object.entries(others)) assert.equal(localStorage.getItem(key), value);
  const edits = { ...folds, 'theseus-shelf-archive': 'closed' };
  a.setItem('theseus-shelf-archive', 'closed');
  localStorage.key = () => assert.fail('later arrivals should not scan device storage');
  await arrive(a);
  await arrive(b);
  assert.deepEqual(Object.fromEntries(a.values), edits);
  assert.equal(b.length, 0);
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
  const next = store({ [outline]: '{"w2":false}' });
  await rails.importRailFolds({ localStorage, sessionStorage: next }, reader);
  assert.equal(next.getItem(outline), '{"w2":false}');
  assert.equal(next.getItem(folders), '{"f":true}');
  await rails.importRailFolds({ get sessionStorage() { throw Error('blocked'); }, localStorage }, reader);
});
