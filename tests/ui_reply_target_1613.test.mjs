import test from 'node:test';
import assert from 'node:assert/strict';
import { confirmReplyTarget, paintReplyTarget, replyTarget } from '../web/reply-target.mjs';
import { Reader } from '../web/reader.mjs';
import { miniDocument } from './fixtures/mini_dom.mjs';

const sourceRef = { kind: 'message', id: 'm-harbor' };
const editor = { sourceRef, topicId: 'harbor' };
const topic = { title: 'Harbor routes' };

function target(body, attachments = []) {
  const source = Object.freeze({ source_ref: sourceRef, body, attachments });
  return replyTarget({ source }, editor, topic);
}

const examples = [
  ['**Harbor routes is ready.** Ran 5:42–6:58 AM.', 'Harbor routes is ready. Ran 5:42–6:58 AM.'],
  ['# **Harbor**\n> *Today*\n> - [x] Ferry\n> - Pier\n\n1. Return', 'Harbor Today Ferry Pier Return'],
  ['[**Tide** chart](https://example.org/a_(b)) and [details](url)', 'Tide chart and details'],
  ['\\*literal\\* \\_draft\\_ \\[notes\\] and pier_name', '*literal* _draft_ [notes] and pier_name'],
  ['Use `**literal**` or ``a`b``\n\n```txt\n*raw*\n```', 'Use **literal** or a`b *raw*'],
  ['| Port | Boat |\n| --- | --- |\n| **North** | `F1` |', 'Port Boat North F1'],
  ['2 * 3 = 6. Keep **unfinished', '2 * 3 = 6. Keep **unfinished'],
  ['---', 'map_[1].pdf'],
];

test('the reply bar and confirmation show the same plain words without changing the source', async () => {
  const doc = miniDocument();
  const host = Object.assign(doc.createElement('div'), { ownerDocument: doc });
  const line = doc.createElement('p'), cancel = doc.createElement('button');
  const dialog = doc.createElement('dialog'), detail = doc.createElement('p');
  const parts = { h2: doc.createElement('h2'), '[data-reply-confirm-detail]': detail,
    '.reply-target': line, '[value=cancel]': cancel };
  dialog.querySelector = selector => parts[selector];
  dialog.showModal = () => { dialog.open = true; };
  for (const [body, expected] of examples) {
    const reply = target(body, [{ name: 'map_[1].pdf' }]);
    assert.equal(reply.excerpt, expected, body);
    paintReplyTarget(host, reply);
    assert.equal(host.text, 'Reply in Harbor routes · “' + expected + '”');
    const confirmed = confirmReplyTarget(dialog, reply, 'Other topic');
    assert.equal(line.textContent, 'In reply to “' + expected + '”');
    assert.equal(doc.activeElement, cancel);
    dialog.listeners.close();
    assert.equal(await confirmed, false);
  }
});

test('reply excerpts fold whitespace before the 112 code point limit and keep input bounded', () => {
  const label = '⛵'.repeat(110) + '🚢';
  assert.equal(target('**' + label + 'A**').excerpt, label + 'A');
  assert.equal(target('**' + label + 'AB**').excerpt, label + '…');
  assert.equal(target('**Go**' + ' '.repeat(200) + 'now').excerpt, 'Go now');
  assert.equal(target(' '.repeat(512) + 'outside', [{ name: 'first.pdf' }, { name: 'second.pdf' }]).excerpt, 'first.pdf');
  assert.equal(target(undefined).excerpt, '');
  assert.equal(replyTarget({ source: { source_ref: { id: 'other' } } }, editor, topic), null);
});

test('quoting the question keeps its original markup and source revision in the draft', t => {
  const body = '**Read** [the log](https://example.org/log) before `deploy`?';
  const source = { source_ref: sourceRef, body, revision: 4 };
  const field = miniDocument().createElement('textarea');
  const draft = { body: '', quotes: [] };
  const reader = {
    source, field, mode: 'reply', narrow: { matches: true },
    sessions: { reply: { draft, edit: changes => Object.assign(draft, changes) } },
    writes: () => true, reply: ref => ref.id === sourceRef.id,
    quoteInto: Reader.prototype.quoteInto, insertText: text => { field.value = text; },
    disarm() {}, keepAbove() {},
  };
  const previous = globalThis.window;
  t.after(() => { if (previous === undefined) delete globalThis.window; else globalThis.window = previous; });
  globalThis.window = { getSelection: () => null };
  const reply = replyTarget({ source }, editor, topic);
  Reader.prototype.quoteChoiceQuestion.call(reader, sourceRef.id, source.body);
  assert.equal(field.value, '> ' + body + '\n\n');
  assert.deepEqual(draft.quotes, [{ source: { ...sourceRef, revision: 4 }, excerpt: body }]);
  assert.equal(reply.excerpt, 'Read the log before deploy?');
});
