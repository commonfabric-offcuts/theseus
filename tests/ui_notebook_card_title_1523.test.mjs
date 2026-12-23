import assert from 'node:assert/strict';
import test from 'node:test';
import { miniDocument } from './fixtures/mini_dom.mjs';
import { caretPosition, formatNodes } from '../web/message-format.mjs';

test('A card title keeps typed heading marks within its source span', () => {
  for (const title of ['## ', '## Morning walk ##']) {
    const source = '\r\n' + title + '\r\nBring **water**.';
    const [heading, body] = formatNodes(source, {doc: miniDocument(), cardTitle: true});
    assert.equal(heading.className, 'md-block deck-editor-title');
    assert.equal(heading.text, title);
    const text = heading.children[0];
    for (let offset = 0; offset <= title.length; offset++) assert.equal(caretPosition(text, offset), offset + 2);
    assert.equal(body.querySelector('strong').text, 'water');
    assert.equal(caretPosition(body.children[0], 0), source.indexOf('Bring'));
  }
});

test('Other rendered fields still interpret a Markdown heading as a heading', () => {
  const [heading, body] = formatNodes('## Morning walk ##\nBring **water**.', {doc: miniDocument()});
  assert.ok(heading.classList.contains('md-heading'));
  assert.equal(heading.text, 'Morning walk');
  assert.equal(body.querySelector('strong').text, 'water');
});
