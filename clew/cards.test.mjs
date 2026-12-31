import test from 'node:test';
import assert from 'node:assert/strict';
import { initials, faceTone, separation } from './src/cards.mjs';

test('initials use two graphemes or first and last initials', () => {
  assert.equal(initials('maple'), 'MA');
  assert.equal(initials('  Sam Ng Li  '), 'SL');
  assert.equal(initials('👩🏾‍🔬e\u0301lise'), '👩🏾‍🔬E\u0301');
  assert.equal(initials('x'), 'X');
  assert.equal(initials('  '), '?');
  assert.deepEqual(['maple', 'rowan', 'sol'].map(faceTone), ['t', 'sa', 'th']);
});

test('a day change wins over spacing even when messages are seconds apart', () => {
  const today = new Date(2026, 2, 9).getTime();
  const yesterday = new Date(2026, 2, 8).getTime();
  assert.deepEqual(separation(today, today - 1, today), { day: 'Today', pause: false });
  assert.equal(separation(yesterday, null, today).day, 'Yesterday');
  assert.equal(separation(yesterday - 1, undefined, today).day, 'Mar 7, 2026');
  assert.deepEqual(separation(today + 60000, today, today), { day: '', pause: false });
  assert.deepEqual(separation(today + 600000, today, today), { day: '', pause: true });
});
