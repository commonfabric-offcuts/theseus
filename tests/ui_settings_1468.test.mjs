import assert from 'node:assert/strict';
import test from 'node:test';
import { notificationState, settingsShortcut } from '../web/rail-prefs.mjs';
import * as keys from '../web/pane-keys.mjs';

test('2049 the sidebar shortcut matches the Settings legend and leaves writing and popups alone', () => {
  assert.ok(keys.KEY_WORDS.some(([key, words]) => key === '⌘\\ · Ctrl+\\' && words.includes('left rail')));
  for (const mac of [true, false]) {
    const event = { key: '\\', target: {}, ctrlKey: !mac, metaKey: mac };
    assert.equal(keys.desktopRailShortcut(event, mac), true);
    assert.equal(keys.desktopRailShortcut(event, !mac), false);
    for (const conflict of [{ key: '/' }, { isComposing: true }, { repeat: true }, { defaultPrevented: true },
      { shiftKey: true }, { altKey: true }, { ctrlKey: true, metaKey: true },
      { target: { isContentEditable: true } }, { target: { closest: () => ({}) } }]) {
      assert.equal(keys.desktopRailShortcut({ ...event, ...conflict }, mac), false);
    }
  }
});

test('Settings uses the platform comma shortcut outside typing and dialog conflicts', () => {
  for (const mac of [true, false]) {
    const event = { key: ',', target: {}, ctrlKey: !mac, metaKey: mac };
    assert.equal(settingsShortcut(event, mac), true);
    assert.equal(settingsShortcut(event, !mac), false);
    for (const conflict of [{ key: '.' }, { isComposing: true }, { defaultPrevented: true },
      { shiftKey: true }, { altKey: true }, { ctrlKey: true, metaKey: true },
      { target: { isContentEditable: true } }, { target: { closest: () => ({}) } }]) {
      assert.equal(settingsShortcut({ ...event, ...conflict }, mac), false);
    }
  }
});

test('Notification permission distinguishes a prompt, site settings and unavailable browsers', () => {
  for (const [value, label, help] of [['default', 'Off', /Turn on/], ['granted', 'On', /site settings/],
    ['denied', 'Blocked', /allow notifications/], [undefined, 'Off', /unavailable/]]) {
    const [state, explanation] = notificationState(value);
    assert.equal(state, label);
    assert.match(explanation, help);
  }
});
