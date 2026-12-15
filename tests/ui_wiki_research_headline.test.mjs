import assert from 'node:assert/strict';
import test from 'node:test';
import { headlineOf } from '../web/wiki-research-headline.mjs';

const longDetails = ' The harbor office still needs two independent surveys, and the contractor has asked for another month to finish the pilings before anyone can set a date for the public opening.';

test('a research answer uses the first line or a short complete lead from a long line', () => {
  const cases = [
    ['The pier opens in June.\r\nDetails follow.', 'The pier opens in June.'],
    ['The old pier reopens next summer.' + longDetails, 'The old pier reopens next summer.'],
    ['Dr. Ortiz says the pier is safe to walk on.' + longDetails, 'Dr. Ortiz says the pier is safe to walk on.'],
    ['The survey was led by Dr. Ortiz last spring.' + longDetails, 'The survey was led by Dr. Ortiz last spring.'],
    ['J. R. Vale drew plans for the U.S. Harbor Board.' + longDetails, 'J. R. Vale drew plans for the U.S. Harbor Board.'],
    ['Repairs cost $3.5 million and run 2.4 years.' + longDetails, 'Repairs cost $3.5 million and run 2.4 years.'],
    ['Work begins on Sept. 14 at the north end.' + longDetails, 'Work begins on Sept. 14 at the north end.'],
    ['No. The pier stays closed until spring.' + longDetails, 'No. The pier stays closed until spring.'],
    ['The board said "the pier is safe." Two surveys agree.' + longDetails, 'The board said "the pier is safe."'],
    ['The survey was done by Kiran.' + longDetails, 'The survey was done by Kiran.'],
    ['The new gate is on Harbor St. The old one is locked.' + longDetails, 'The new gate is on Harbor St. The old one is locked.'],
    ['x'.repeat(170) + '.' + longDetails, null],
    ['word '.repeat(50), null],
    ['🦀'.repeat(160), '🦀'.repeat(160)],
    ['🦀'.repeat(161), null],
  ];
  for (const [words, expected] of cases) assert.equal(headlineOf(words)?.headline ?? null, expected, words);
});

test('details start after the headline and include up to two complete sentences', () => {
  const details = 'Dr. Ortiz inspected it. The U.S. Harbor Board agreed.';
  const rest = ' Other surveys may be needed. The harbor office is still waiting for two additional independent surveys before it can set a new date.';
  const headline = 'The old pier reopens next summer.';
  for (const separator of ['\n', ' ']) {
    assert.deepEqual(headlineOf(headline + separator + details + rest), { headline, details });
  }
});
