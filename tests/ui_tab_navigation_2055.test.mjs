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
