import test from 'node:test';
import assert from 'node:assert/strict';
import { quoteText } from './src/reply.mjs';
import { visibleQuote } from './src/writer.mjs';

const item = { id: 'm-green', revision: 4 };
function writing() {
  const draft = { body: 'My existing reply.', quotes: [] };
  const editor = { draft, edit: patch => Object.assign(draft, patch) };
  const field = {
    value: draft.body, ownerDocument: { getSelection: () => null },
    hasAttribute(name) { return name === 'data-following' && this.following; },
    focus() { this.focused = true; },
    setRangeText(text, start, end, mode) {
      assert.equal(mode, 'end');
      assert.equal(start, this.value.length);
      assert.equal(end, start);
      this.value += text;
    },
    dispatchEvent(event) {
      assert.equal(event.type, 'input');
      assert.equal(event.bubbles, true);
      draft.body = this.value;
    },
  };
  return { editor, field, target: item };
}

test('repeated quotes preserve the draft, separate source revisions and exact Markdown', () => {
  const writer = writing(), { draft } = writer.editor;
  quoteText(writer, item, 'The **first** line.\nMore.');
  quoteText(writer, { ...item, revision: 5 }, 'The next line.');
  assert.equal(writer.field.focused, true);
  assert.equal(draft.body, 'My existing reply.\n\n> The **first** line.\n> More.\n\n> The next line.\n\n');
  assert.deepEqual(draft.quotes, [
    { source: { kind: 'message', ...item }, excerpt: 'The **first** line.\nMore.' },
    { source: { kind: 'message', ...item, revision: 5 }, excerpt: 'The next line.' },
  ]);
  for (const quote of draft.quotes) assert(visibleQuote(quote, quote.source, draft.body));
});

test('an unavailable target, locked field or unknown revision cannot change the reply', () => {
  const writer = writing();
  quoteText(writer, item, '  ');
  quoteText(writer, { ...item, revision: undefined }, 'Unknown');
  quoteText(writer, { ...item, id: 'm-blue' }, 'Elsewhere');
  writer.field.readOnly = true;
  quoteText(writer, item, 'Locked');
  writer.field.readOnly = false;
  writer.field.following = true;
  quoteText(writer, item, 'Do not attach this to the previous message');
  writer.field.following = false;
  writer.target = null;
  quoteText(writer, item, 'Unavailable');
  assert.deepEqual(writer.editor.draft, { body: 'My existing reply.', quotes: [] });
  assert.equal(writer.field.focused, undefined);
});
