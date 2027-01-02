import assert from 'node:assert/strict';
import test, { after } from 'node:test';
import { installDocument } from '../tests/targets-dom.mjs';
import { editWords } from './src/edit-words.mjs';

const { document: doc } = installDocument({ after });
const replace = (body, from, to, words) => {
  const start = body.indexOf(from);
  assert(start >= 0);
  const end = to ? body.indexOf(to, start) : body.length;
  assert(end >= start);
  return { revision: 1, cuts: words ? [{ at: start, words }] : [], added: end > start ? [{ start, end }] : [] };
};
const clean = { revision: 1, cuts: [], added: [] };

test('a change inside a target carries no visible or spoken change, even at a UTF-16 offset', () => {
  const body = '🗺️ [**Trail** \\] map](https://example.org/a_(b)?ref=new#view).';
  for (const edit of [replace(body, 'new', '#', '42825f91…'), replace(body, '?ref=', '#', ''),
    replace(body, '#view', '#view', '&more=1')]) {
    assert.deepEqual(editWords(body, edit, doc), clean);
  }
});

test('a single Core run can start in a label and end in prose or start inside a destination', () => {
  const body = 'Use [map](https://new.co/456) now';
  assert.deepEqual(editWords(body, replace(body, 'map', '', 'guide](https://old.co/123) today'), doc), {
    revision: 1, cuts: [{ at: 4, words: 'guide today' }], added: [{ start: 5, end: body.length }],
  });
  assert.deepEqual(editWords(body, replace(body, 'new.co', '', 'old.co/123) today'), doc),
    replace(body, 'now', '', 'today'));
});

test('whole links keep their words on removal, insertion and conversion to plain text', () => {
  const address = '[**map**](https://example.org/trail)';
  const body = 'See it.';
  assert.deepEqual(editWords(body, replace(body, 'it', '.', address), doc), replace(body, 'it', '.', 'map'));
  assert.deepEqual(editWords('map', replace('map', 'map', '', address), doc), clean);
  assert.deepEqual(editWords(address, replace(address, '[', '', ''), doc),
    { revision: 1, cuts: [], added: [{ start: 3, end: 6 }] });
});

test('the same spelling inside code is literal, and ordinary prose retains the original comparison', () => {
  for (const body of ['The route is new.', '`[map](https://example.org/new)`', '~~~\n[map](https://example.org/new)\n~~~']) {
    const changes = replace(body, 'new', body.includes('](') ? ')' : '.', 'old');
    assert.equal(editWords(body, changes, doc), changes);
  }
});

test('a truncated destination is never a deletion label, even when its original URL cannot resolve', () => {
  const body = 'See [map](https://example.org/)';
  assert.deepEqual(editWords(body, replace(body, 'https', ')', '42825f91…'), doc), clean);
  assert.deepEqual(editWords('See it.', replace('See it.', 'it', '.', '[map](https://example.org/' + 'a'.repeat(980) + '…'), doc),
    replace('See it.', 'it', '.', 'map'));
});

test('a clipped preview, nested or angle-wrapped target never contributes a cut', () => {
  const body = 'a'.repeat(986) + ' [route](https://example.org/new/somet';
  assert.deepEqual(editWords(body, replace(body, 'new', '/somet', 'old'), doc, true), clean);
  for (const target of ['https://example.org/a_(', '<https://example.org/a path (', 'https://example.org/[nested](en)/']) {
    const words = ('[map](' + target + 'x'.repeat(1000)).slice(0, 1000) + '…';
    assert.deepEqual(editWords('See it.', replace('See it.', 'it', '.', words), doc),
      replace('See it.', 'it', '.', 'map'));
  }
});

test('removing the parenthesized target leaves the brackets and nearby prose in the right places', () => {
  const cut = '(https://example.org/old)';
  assert.deepEqual(editWords('[map]', { revision: 1, cuts: [{ at: 5, words: cut }], added: [] }, doc), clean);
  assert.deepEqual(editWords('[map] now', replace('[map] now', 'now', '', cut + ' before'), doc),
    replace('[map] now', 'now', '', 'before'));
});

test('a cut ending mid-format shows the old word without emphasis delimiters', () => {
  const body = '[**new**](https://example.org)';
  assert.deepEqual(editWords(body, replace(body, 'new', '://', 'old**](http'), doc),
    { revision: 1, cuts: [{ at: 0, words: 'old' }], added: [{ start: 3, end: 6 }] });
});

test('a preview clipped in the scheme or just before the closing parenthesis hides the target', () => {
  for (const [body, from, old] of [['[map](https', 'https', 'http'], ['[map](<https://example.org/new>', 'new>', 'old>']]) {
    assert.deepEqual(editWords(body, replace(body, from, '', old), doc, true), clean);
  }
});

test('separate label and prose cuts stay separate when the intervening address is hidden', () => {
  const body = 'See [map](https://example.org/new) today';
  const to = body.indexOf('new');
  assert.deepEqual(editWords(body, {
    cuts: [{ at: 5, words: 'guide' }, { at: to, words: 'old) here' }],
    added: [{ start: 5, end: 8 }, { start: to, end: body.length }],
  }, doc), {
    cuts: [{ at: 4, words: 'guide' }, { at: body.indexOf('today'), words: 'here' }],
    added: [{ start: 5, end: 8 }, { start: body.indexOf('today'), end: body.length }],
  });
});

test('swapping destinations leaves unchanged words alone across separate runs', () => {
  const a = 'https://example.org/one', b = 'https://example.net/two';
  const body = '[map](' + b + ') or [guide](' + a + ')';
  const start = body.indexOf(b), end = body.indexOf(a);
  const changes = { revision: 1, cuts: [{ at: end + a.length, words: ') or [guide](' + b }], added: [{ start, end }] };
  assert.deepEqual(editWords(body, changes, doc), clean);
  const prefix = 'Meet at 9:30 on platform 3. ';
  const time = replace(prefix, '9:30', ' on', '8:15');
  assert.deepEqual(editWords(prefix + body, {
    revision: 1,
    cuts: [...time.cuts, { ...changes.cuts[0], at: changes.cuts[0].at + prefix.length }],
    added: [...time.added, { start: start + prefix.length, end: end + prefix.length }],
  }, doc), time);
});
