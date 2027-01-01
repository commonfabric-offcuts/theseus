import test from 'node:test';
import assert from 'node:assert/strict';
import { initials, faceTone, separation, bylineDetail } from './src/cards.mjs';

test('initials use two graphemes or first and last initials', () => {
  assert.equal(initials('maple'), 'MA');
  assert.equal(initials('  Sam Ng Li  '), 'SL');
  assert.equal(initials('👩🏾‍🔬e\u0301lise'), '👩🏾‍🔬E\u0301');
  assert.equal(initials('x'), 'X');
  assert.equal(initials('  '), '?');
  assert.deepEqual(['maple', 'rowan', 'sol'].map(faceTone), ['t', 'sa', 'th']);
});

const now = new Date(2026, 2, 9).getTime();
const message = (sent_ms, author_id = 'maple') => ({ sent_ms, author_id });

test('day boundaries use local dates, even across daylight saving time', () => {
  const yesterday = new Date(2026, 2, 8).getTime();
  assert.deepEqual(separation(message(now), message(now - 1), now),
    { day: 'Today', wait: '', run: false, sameMinute: false, space: 58 });
  assert.equal(separation(message(yesterday), null, now).day, 'Yesterday');
  assert.equal(separation(message(yesterday - 1), undefined, now).day, 'Sat Mar 7');
  assert.equal(separation(message(new Date(2025, 11, 31).getTime()), null, now).day, 'Wed Dec 31 2025');
  assert.equal(separation(message(now), null, now).space, 6);
});

test('all spacing boundaries and the same-minute exception include your own messages', () => {
  const first = message(now, 'reader');
  const gap = (minutes, who = 'reader') => separation(message(now + minutes * 60000, who), first, now);
  assert.deepEqual(gap(0.5), { day: '', wait: '', run: true, sameMinute: true, space: 5 });
  assert.deepEqual(gap(1), { day: '', wait: '', run: true, sameMinute: false, space: 5 });
  for (const [minutes, space] of [[1.99, 12], [2, 22], [9.99, 22], [10, 34],
    [29.99, 34], [30, 48], [59.99, 48], [60, 58]]) {
    assert.equal(gap(minutes, 'sol').space, space);
    if (minutes >= 2) assert.equal(gap(minutes).space, space);
    assert.equal(gap(minutes).run, minutes < 60);
  }
  assert.equal(gap(60).wait, '1 hr later');
  assert.equal(gap(125).wait, '2 hr 5 min later');
});

test('new attribution, privacy or retraction ends a run', () => {
  const first = message(now);
  for (const change of [{ whisper: true }, { writer_id: 'sol' }, { removal: {} }, { outside: true }]) {
    assert.equal(separation({ ...first, ...change }, first, now).run, false);
  }
  const outside = { ...first, outside: true, outside_owner: 'Sam' };
  assert.equal(separation({ ...outside, outside_owner: 'Jo' }, outside, now).run, false);
  assert.equal(bylineDetail(outside), 'outside, Sam’s agent');
  assert.equal(bylineDetail({ outside: true }), 'outside');
  assert.equal(bylineDetail({ author_id: 'reader', writer_id: 'sol', whisper: true }, id => id), 'for reader, whisper');
});

test('display spacing uses the move time without changing the opener time', () => {
  const root = 'opener';
  const opener = { ...message(now), id: root, edit_placement: { root_id: root, at_ms: now + 180000 } };
  const moved = { ...message(now + 1000, 'sol'), id: 'reply',
    edit_placement: { root_id: root, at_ms: now + 180000 } };
  assert.equal(separation(moved, opener, now, root).space, 22);
  assert.equal(separation(message(now + 180500, 'sol'), moved, now, root).sameMinute, true);
  assert.equal(separation(moved, opener, now, 'other').space, 12);
});
