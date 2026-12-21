import assert from 'node:assert/strict';
import test from 'node:test';
import { notificationState, settingsShortcut } from '../web/rail-prefs.mjs';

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
