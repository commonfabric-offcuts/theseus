import test from 'node:test';
import assert from 'node:assert/strict';
import { miniDocument } from './fixtures/mini_dom.mjs';
import { paintReplyLine, replyLine } from '../web/replies.mjs';
import { nameTopicsWith } from '../web/links.mjs';

const reply = reply_to_excerpt => ({ reply_to: 'parent', reply_to_author: 'Theseus', reply_to_excerpt });
function line() {
  const doc = miniDocument(), create = doc.createElement;
  doc.createElement = tag => Object.assign(create(tag), { ownerDocument: doc });
  return doc.createElement('span');
}

test('reply lines read the first line as plain words, including code and named link labels', () => {
  const node = line();
  for (const [source, words] of [
    ["**Harbor routes didn't finish.**\nTry again.", "Harbor routes didn't finish."],
    ['  _Name_ is **ready.**\r\nDetails', 'Name is ready.'],
    ['Use `my_**value**` and snake_case here.', 'Use my_**value** and snake_case here.'],
    ['See [**Harbor** _routes_](https://example.test/a_(b)).', 'See Harbor routes.'],
    ['[the log](unavailable) and \\*literal\\*', 'the log and *literal*'],
    ['  \n**Page two**', ''],
  ]) {
    const expected = 'Replying to Theseus' + (words && ': ' + words);
    assert.equal(replyLine(reply(source)), expected);
    assert.equal(paintReplyLine(node, reply(source)).text, expected);
    assert.equal(node.querySelectorAll('strong,em,code').length, 0);
  }
});

test('reply lines count visible words before cutting at 60 and never link a clipped address', () => {
  const node = line(), full = 'x'.repeat(60);
  assert.equal(replyLine(reply('**' + full + '**')), 'Replying to Theseus: ' + full);
  assert.equal(replyLine(reply('**' + full + 'y**')), 'Replying to Theseus: ' + full + '…');
  const emoji = 'x'.repeat(59) + '🌊';
  assert.equal(replyLine(reply('**' + emoji + 'y**')), 'Replying to Theseus: ' + emoji + '…');
  const text = 'See https://example.test/' + 'a'.repeat(50);
  paintReplyLine(node, reply('**See**' + text.slice(3)));
  assert.equal(node.text, 'Replying to Theseus: ' + text.slice(0, 60) + '…');
  assert.equal(node.querySelector('a'), null);
});

test('a named link keeps its destination and a same-label edit updates it without linking code', () => {
  const node = line();
  for (const dest of ['one', 'two']) {
    const href = 'https://example.test/' + dest;
    paintReplyLine(node, reply('[**Routes**](' + href + ') `https://code.test` here'));
    assert.equal(node.text, 'Replying to Theseus: Routes https://code.test here');
    assert.deepEqual(node.querySelectorAll('a').map(a => a.href), [href]);
  }
  paintReplyLine(node, reply('**Routes** https://code.test here'));
  assert.deepEqual(node.querySelectorAll('a').map(a => a.href), ['https://code.test/']);
});

test('the original words decide which topic IDs can resolve after stripping marks', t => {
  const node = line(), id = 't-' + 'a'.repeat(32), seen = [];
  nameTopicsWith(key => { seen.push(key); return 'Routes'; });
  t.after(() => nameTopicsWith(() => null));
  for (const source of ['`' + id + '` here', 'See `' + id + ' here\nmore`.', 'See ' + id.slice(0, 16) + '`' + id.slice(16) + '` here']) {
    paintReplyLine(node, reply(source));
    assert.equal(node.querySelector('a'), null);
  }
  assert.deepEqual(seen, []);
  paintReplyLine(node, reply('**See** `code` ' + id + ' here'));
  assert.equal(node.text, 'Replying to Theseus: See code Routes here');
  assert.deepEqual(seen, [id]);
});

test('a final bare address keeps its Markdown-like path without becoming a partial link', () => {
  const node = line();
  for (const address of ['https://example.test/_docs_/a', 'https://example.test/**docs**/a',
    'https://example.test/~~docs~~/a', 'https://example.test/_docs_/a…']) {
    const item = reply('See ' + address), expected = 'Replying to Theseus: See ' + address;
    assert.equal(replyLine(item), expected);
    assert.equal(paintReplyLine(node, item).text, expected);
    assert.equal(node.querySelector('a'), null);
  }
  const href = 'https://example.test/_docs_/a';
  paintReplyLine(node, reply('**See** ' + href + ' here.'));
  assert.equal(node.text, 'Replying to Theseus: See ' + href + ' here.');
  assert.deepEqual(node.querySelectorAll('a').map(a => a.href), [href]);
});
