import assert from 'node:assert/strict';
import test from 'node:test';
import { bubbleRows, directAddress, parentExcerpt } from '../web/direct-messages.mjs';

test('private rows order by sequence, group locally, and separate days and hour gaps', () => {
  const at = new Date(2026, 11, 21, 23, 58);
  const rows = bubbleRows([0, 1, 2, 12, 16, 27, 28, 88].map((minutes, seq) => ({
    id: 'm' + seq, seq, sent_ms: +at + minutes * 60000, author_id: seq >= 6 ? 'peer' : 'me',
  })).reverse(), 'me', 'm3', new Date(2026, 11, 22, 4));
  assert.deepEqual(rows.map(row => row.item.seq), [0,1,2,3,4,5,6,7]);
  assert.deepEqual(rows.map(row => row.group), ['first','last','single','first','last','single','single','single']);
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
  for (const flag of ['reply_to_removal','reply_to_withheld','reply_to_withdrawn']) {
    const terminal = {...item, [flag]:true};
    assert.equal(parentExcerpt(terminal), 'Message unavailable');
    assert.equal(parentExcerpt(terminal, {body:'old words'}), 'Message unavailable');
  }
});

test('unread, parent and missing history lines each break the adjacent corners', () => {
  const messages = Array.from({length:6}, (_, seq) => ({
    id:'m'+seq, seq, sent_ms:seq*60000, author_id:'me', reply_to:seq === 3 ? 'm0' : null,
  }));
  const rows = bubbleRows(messages, 'me', 'm1', new Date(), new Map([[4, {}]]));
  assert.deepEqual(rows.map(row => row.group), ['single','first','last','single','first','last']);
});

test('retractions and withdrawals end groups and hidden asks preserve the history boundary', () => {
  const message = seq => ({id:'m'+seq, seq, sent_ms:1000*seq, author_id:'peer'});
  const hidden = {...message(4), author_id:'me', intent:'ask', withdrawal:{by:'me'}};
  const boundary = {before:4};
  const rows = bubbleRows([
    {...message(1), removal:{kind:'retracted',at_ms:9000}},
    {...message(2), intent:'ask', withdrawal:{by:'peer',note:'No longer needed'}},
    message(3), hidden, message(5), message(6),
  ],'me',null,new Date(),new Map([[4,boundary]]));
  assert.deepEqual(rows.map(row => row.item.seq),[1,2,3,5,6]);
  assert.deepEqual(rows.map(row => row.group),['single','single','single','first','last']);
  assert.match(rows[0].status,/^Retracted · /);
  assert.equal(rows[1].status,'No longer needed');
  assert.equal(rows[3].interval,boundary);
  assert.equal(bubbleRows([hidden],'peer')[0].status,'Question withdrawn');
});
