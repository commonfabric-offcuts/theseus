import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as rails from '../web/rails.mjs';
import { MessageWindows } from '../web/message-windows.mjs';

const app = readFileSync(new URL('../web/app.mjs', import.meta.url), 'utf8');
const destinations = app.slice(app.indexOf('function dossierDestinations('), app.indexOf('function openTopicDossierMenu('));

const menuFor = (win, notice) => new Function('window', 'status', 'clearCopiedRailNavigation',
  destinations + ';return dossierDestinations;')(win, notice, rails.clearCopiedRailNavigation);

test('1279 only a successfully opened destination closes its own floating window', () => {
  const target = new URL('https://example.org/?topic=field&message=root&land=dossier');
  const opened = [], closed = [], notices = [];
  let blocked = true;
  const win = { open(url, name, features) {
    if (blocked) return null;
    const tab = { url, name, features, opener: win, location: { replace(href) {
      assert.equal(tab.opener, null);
      tab.url = href;
    } } };
    opened.push(tab);
    return tab;
  } };
  const menu = menuFor(win, text => notices.push(text));
  const owner = { windows: new Map([['first', {}], ['second', {}]]), close: key => closed.push(key) };
  const anchor = { closest: () => ({ dataset: { windowKey: 'first' } }) };
  const close = MessageWindows.prototype.closeForMenu.call(owner, anchor);
  const [tab, popup] = menu(target, close);
  tab.act();
  assert.deepEqual(closed, []);
  assert.match(notices[0], /pop-ups/);
  blocked = false;
  popup.act();
  assert.deepEqual(closed, ['first']);
  assert.equal(opened[0].url, target.href);
  assert.equal(opened[0].features, 'popup');
  owner.windows.set('first', {});
  tab.act();
  assert.deepEqual(closed, ['first'], 'a stale close cannot remove another window reusing the same key');
  assert.equal(opened[1].url, target.href);
  assert.equal(opened[1].features, '');
});

for (const action of ['open-tab', 'open-window']) {
  test('2055 floating dossier ' + action + ' sheds copied navigation before replace even after severing the opener', () => {
    const source = { 'aim-next.outline-open.me': 'folded', 'aim-next.folder-open.me': 'open',
      'theseus-settings-section': 'Reading', 'writing-recovery': 'draft' };
    const win = { sessionStorage: { ...source }, open(url) {
      assert.equal(url, 'about:blank');
      const sessionStorage = { ...win.sessionStorage };
      Object.defineProperty(sessionStorage, 'removeItem', { value(key) { delete this[key]; } });
      const child = { opener: win, sessionStorage, location: { replace(href) {
        assert.equal(child.opener, null);
        assert.equal(href, target.href);
        assert.deepEqual(child.sessionStorage, { 'writing-recovery': 'draft' });
        calls.push('replace');
      } } };
      return child;
    } };
    const target = new URL('https://example.org/?topic=field&message=root&land=dossier');
    const calls = [];
    menuFor(win, assert.fail)(target, () => calls.push('close')).find(item => item.key === action).act();
    assert.deepEqual(calls, ['replace', 'close']);
    assert.deepEqual(win.sessionStorage, source);
  });
}
