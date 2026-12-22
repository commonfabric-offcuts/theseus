import test from 'node:test';
import assert from 'node:assert/strict';
import { miniDocument } from './fixtures/mini_dom.mjs';
import { hotkeyFixture } from './fixtures/rail_hotkeys_1160.mjs';
import { returnIntent, KEY_WORDS, MESSAGE_KEY_WORDS, DOSSIER_RAIL_KEY_WORDS } from '../web/pane-keys.mjs';
import { showShortcuts, settingsPageRows } from '../web/rail-prefs.mjs';
import { asksForGuide, InteractionGuide, RULES, showGuide, TITLE } from '../web/interaction-guide.mjs';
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

test('a directory update changes the monogram, Settings label, tooltip and account name together', () => {
  const doc = miniDocument(), start = doc.byId('settings-open'), panel = doc.byId('settings-dialog');
  const face = doc.createElement('span'), badge = doc.createElement('span'), label = doc.createElement('strong');
  face.className = badge.className = 'person-initial';
  label.className = 'account-name';
  start.append(face);
  panel.append(badge, label);
  for (const name of ['Riley', 'Éva']) {
    showAccountName(start, panel, name, 'Ctrl+,');
    assert.equal(face.textContent, name[0]);
    assert.equal(badge.textContent, name[0]);
    assert.equal(start.getAttribute('aria-label'), name + ', Settings');
    assert.equal(start.dataset.tip, name + ' · Settings Ctrl+,');
    assert.equal(label.textContent, name);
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

test('the question mark opens Help outside writing and leaves other key handlers alone', () => {
  const key = { key: '?', shiftKey: true };
  const doc = { activeElement: null, querySelector: () => null };
  assert.equal(asksForGuide(key, doc), true);
  for (const modifier of ['defaultPrevented', 'metaKey', 'ctrlKey', 'altKey', 'isComposing']) {
    assert.equal(asksForGuide({ ...key, [modifier]: true }, doc), false, modifier);
  }
  assert.equal(asksForGuide(key, { ...doc, activeElement: { matches: selector => selector.includes('textarea') } }), false);
  assert.equal(asksForGuide(key, { ...doc, querySelector: selector => selector === 'dialog[open]' }), false);
});

test('Settings can find Help before mounting its rules and renders each rule just once', () => {
  const doc = miniDocument(), group = doc.createElement('section'), list = doc.createElement('dl');
  list.ownerDocument = doc;
  group.append(list);
  const [hit] = settingsPageRows('Help', group);
  assert.equal(hit.title, TITLE);
  assert.equal(hit.help, 'Help');
  assert.equal(hit.find(), group);
  showGuide(list);
  showGuide(list);
  assert.equal(list.children.length, 2 * RULES.length);
  assert.equal(list.children.at(-1).textContent, 'The ? key opens this page, and so does Help in Settings.');
});

test('a repeated guide offer wires the existing Settings Help row without adding a rail tile', () => {
  const doc = miniDocument(), panel = doc.byId('settings-dialog'), start = doc.byId('settings-open');
  const label = doc.byId('instance-label'), help = doc.createElement('button');
  label.parentElement = start;
  label.ownerDocument = doc;
  start.setAttribute('aria-controls', 'settings-dialog');
  doc.getElementById = id => doc.byId(id);
  start.append(label);
  help.dataset.section = 'Help';
  panel.append(help);
  const open = () => {};
  const guide = new InteractionGuide(open);
  guide.offer(label);
  guide.offer(label);
  assert.equal(help.onclick, open);
  assert.equal(help.getAttribute('aria-keyshortcuts'), '?');
  assert.deepEqual(start.children, [label]);
  assert.deepEqual(panel.children, [help]);
});
