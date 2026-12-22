import test from 'node:test';
import assert from 'node:assert/strict';
import { miniDocument } from './fixtures/mini_dom.mjs';
import { hotkeyFixture } from './fixtures/rail_hotkeys_1160.mjs';
import { returnIntent, KEY_WORDS, MESSAGE_KEY_WORDS, DOSSIER_RAIL_KEY_WORDS } from '../web/pane-keys.mjs';
import { showShortcuts, settingsPageRows } from '../web/rail-prefs.mjs';
import { showAccountName } from '../web/person-account.mjs';

test('Settings keeps all three shortcut lists in pane order, with a search destination', () => {
  const doc = miniDocument(), group = doc.byId('keyboard-shortcuts');
  showShortcuts(doc, group);
  const pairs = group.querySelectorAll('dl').map(list =>
    list.querySelectorAll('dt').map((term, i) => [term.textContent, list.querySelectorAll('dd')[i].textContent]));
  assert.deepEqual(pairs, [KEY_WORDS, MESSAGE_KEY_WORDS, DOSSIER_RAIL_KEY_WORDS]);
  assert.deepEqual(group.children.filter(child => child.tagName === 'H3').map(h => h.textContent), ['In the messages', 'In Dossiers']);
  const [hit] = settingsPageRows('Keyboard shortcuts', group);
  assert.equal(hit.title, 'Keyboard shortcuts');
  assert.equal(hit.find(), group);
});

test('the live Option-number legend follows assignments into Settings and survives a new page', t => {
  const { doc, hotkeys, rows } = hotkeyFixture(t);
  const lookup = doc.getElementById;
  let group = doc.createElement('section');
  doc.getElementById = id => id === 'keyboard-shortcuts' ? group : lookup(id);
  hotkeys.assign(rows[0], '3');
  const legend = () => group.querySelector('.rail-hotkey-guide').textContent;
  assert.ok(legend().includes('3 — ' + hotkeys.choices.values[0].label));
  group = doc.createElement('section');
  hotkeys.paint();
  showShortcuts(doc, group);
  assert.equal(group.children.at(-1), group.querySelector('.rail-hotkey-guide'));
  assert.match(legend(), /3 — /);
  hotkeys.assign(rows[0], null);
  assert.doesNotMatch(legend(), /3 — /);
  assert.equal(group.querySelectorAll('.rail-hotkey-guide').length, 1);
});

test('a directory update changes the viewer disc, accessible name and menu together', () => {
  const doc = miniDocument(), host = doc.byId('person-account');
  const summary = doc.createElement('summary'), face = doc.createElement('span'), label = doc.createElement('p');
  face.className = 'person-initial';
  label.className = 'person-account-label';
  summary.append(face);
  host.append(summary, label);
  for (const name of ['Riley', 'Éva']) {
    showAccountName(host, name);
    assert.equal(face.textContent, name[0]);
    assert.equal(summary.getAttribute('aria-label'), name);
    assert.equal(summary.dataset.tip, name);
    assert.equal(label.textContent, 'Signed in as ' + name);
  }
});

test('Return on a visible footer tile belongs to its button after a pointer press, even without a focus ring', () => {
  const target = {
    isConnected: true, closest: () => null, matches: query => query.split(', ').includes('.rail-tile'),
    getClientRects: () => [{}], getBoundingClientRect: () => ({ left: 6, top: 30, right: 34, bottom: 58 }),
  };
  const doc = { activeElement: target, querySelector: () => null,
    defaultView: { innerWidth: 390, innerHeight: 844, getComputedStyle: () => ({ opacity: '1' }) } };
  assert.equal(returnIntent({ key: 'Enter', target }, doc, { contains: () => false }, undefined, false), null);
});
