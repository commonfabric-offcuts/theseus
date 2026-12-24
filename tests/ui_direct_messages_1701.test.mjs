import assert from 'node:assert/strict';
import test from 'node:test';
import { bubbleRows, directAddress, parentExcerpt } from '../web/direct-messages.mjs';

test('private rows order by sequence, group locally, and separate days and hour gaps', () => {
  const at = new Date(2026, 11, 21, 23, 58);
  const rows = bubbleRows([0, 1, 2, 12, 16, 27, 28, 88].map((minutes, seq) => ({
    id: 'm' + seq, seq, sent_ms: +at + minutes * 60000, author_id: seq >= 6 ? 'peer' : 'me',
  })).reverse(), 'me', 'm3', new Date(2026, 11, 22, 4));
  assert.deepEqual(rows.map(row => row.item.seq), [0,1,2,3,4,5,6,7]);
  assert.deepEqual(rows.map(row => row.group), ['first','last','first','middle','last','single','single','single']);
  assert.deepEqual(rows.filter(row => row.day).map(row => row.day), ['Yesterday','Today','Today']);
  assert.deepEqual(rows.filter(row => row.unread).map(row => row.item.id), ['m3']);
  assert.deepEqual(rows.filter(row => !row.mine).map(row => row.item.id), ['m6','m7']);
  assert.equal(bubbleRows([], 'me').length, 0);
});

test('private addressing fixes the peer even on an empty successor or a reply to self', () => {
  assert.deepEqual(directAddress('peer', {}), { addressees:['peer'], intent:'tell', whisper:false });
  assert.deepEqual(directAddress('peer', {addressees:['me'], intent:'ask'}), { addressees:['peer'], intent:'ask', whisper:false });
});

test('reply excerpts work across page boundaries, respect removals and count Unicode characters', () => {
  const item = { reply_to_excerpt:'an earlier page' };
  assert.equal(parentExcerpt(item), 'an earlier page');
  assert.equal(parentExcerpt(item, {body:'🙂'.repeat(61)}), '🙂'.repeat(60));
  assert.equal(parentExcerpt(item, {body:'new\nwords'}), 'new words');
  assert.equal(parentExcerpt(item, {removal:{}}), 'Message unavailable');
});
