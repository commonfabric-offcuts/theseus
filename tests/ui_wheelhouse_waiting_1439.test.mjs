import test from 'node:test';
import assert from 'node:assert/strict';
import { waitingQuestion } from '../web/wheelhouse.mjs';
import { installDocument } from './targets-dom.mjs';

function render(t) {
  const { document, Node } = installDocument(t);
  Object.defineProperties(Node.prototype, {
    ownerDocument: { value: document },
    classList: { get() { return {
      add: name => { this.className += ' ' + name; },
      contains: name => this.matches('.' + name),
    }; } },
  });
  return (prompt, ask = {}) => waitingQuestion(document, { message_id: 'a1', ...ask }, prompt, 1);
}

test('waiting questions use the visible words for emphasis, code and named links', t => {
  const question = render(t)('**Open** *the* `draft` at [the lake](https://example.test/map)?');
  assert.equal(question.textContent, 'Open the draft at the lake?');
  for (const [tag, label] of [['strong', 'Open'], ['em', 'the'], ['code', 'draft'], ['a', 'the lake']])
    assert.equal(question.querySelector(tag).textContent, label);
  assert.ok(question.querySelector('code').querySelector('.inline-code-copy'));
  const link = question.querySelector('a');
  assert.equal(link.href, 'https://example.test/map');
  assert.equal(link.target, '_blank');
  assert.equal(link.rel, 'noopener noreferrer');
  assert.equal(link.querySelector('a'), null);
});

test('a pulse excerpt or a full-length preview leaves a final bare address as text', t => {
  const show = render(t);
  const url = 'https://example.test/path';
  const links = q => q.querySelectorAll('a').map(a => a.href);
  assert.deepEqual(links(show(undefined, { excerpt: url + ' and ' + url })), [url]);
  assert.deepEqual(links(show(undefined, { excerpt: url + '…' })), []);
  const prefix = n => '🌲'.repeat(n - url.length - 1) + ' ' + url;
  assert.deepEqual(links(show(prefix(279))), [url]);
  assert.deepEqual(links(show(prefix(280))), []);
  assert.deepEqual(links(show(prefix(281))), []);
  assert.deepEqual(links(show(url, { excerpt: url })), [url]);
});

test('withheld questions never expose the prompt or excerpt', t => {
  const show = render(t);
  const q = show('**Private**', { withheld: true, excerpt: 'https://example.test/private' });
  assert.equal(q.textContent, 'Question unavailable');
  assert.equal(q.querySelector('a'), null);
  assert.equal(show(undefined).textContent, 'Question');
});
