import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { MessageWindows } from '../web/message-windows.mjs';

const app = readFileSync(new URL('../web/app.mjs', import.meta.url), 'utf8');
const destinations = app.slice(app.indexOf('function dossierDestinations('), app.indexOf('function openTopicDossierMenu('));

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
  const menu = new Function('window', 'status', destinations + ';return dossierDestinations;')(win, text => notices.push(text));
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
