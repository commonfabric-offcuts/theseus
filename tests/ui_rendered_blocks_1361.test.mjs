import assert from 'node:assert/strict';
import test from 'node:test';
import { continueList, indentList, toggleBlock, toggleTask } from '../web/rendered-blocks.mjs';
import { parseBlocks } from '../web/message-format.mjs';

const at = (start, end = start) => ({ start, end });
const edit = (body, start, end = start) => ({ body, caret: at(start, end) });

test('1361 toggles selected line markers and keeps boundaries, indentation and CRLF', () => {
  const body = 'Start\r\nFinish\r\nOutside';
  assert.deepEqual(toggleBlock(body, at(0, 15), 'bullet'), edit('- Start\r\n- Finish\r\nOutside', 2, 19));
  const numbered = toggleBlock(body, at(1, 12), 'numbered');
  assert.deepEqual(numbered, edit('1. Start\r\n2. Finish\r\nOutside', 4, 18));
  assert.deepEqual(toggleBlock(numbered.body, numbered.caret, 'numbered'), edit(body, 1, 12));
  assert.deepEqual(toggleBlock('  - [x] first\n  - second', at(8, 23), 'checklist'),
    edit('  - [x] first\n  - [ ] second', 8, 27));
  assert.deepEqual(toggleBlock('> - one\n> - two', at(4, 15), 'quote'), edit('- one\n- two', 2, 11));
  assert.deepEqual(toggleBlock('> one\ntwo', at(2, 9), 'quote'), edit('> one\n> two', 2, 11));
  assert.deepEqual(toggleBlock('', at(0), 'checklist'), edit('- [ ] ', 6));
  const nested = '- first\n  - child\n- second\n  - child';
  assert.equal(toggleBlock(nested, at(0, nested.length), 'numbered').body, '1. first\n  1. child\n2. second\n  1. child');
});

test('1361 Return continues or exits items at their actual quote and indent depth', () => {
  for (const [body, expected] of [
    ['- First', '- First\n- '], ['>   9) ninth', '>   9) ninth\n>   10) '],
    ['  - [x] Done', '  - [x] Done\n  - [ ] '], ['- First\r\n- Second', '- First\r\n- Second\r\n- '],
    ['- First\n- ', '- First\n'], ['>   - [ ] ', '> '],
    ['- First\n  carried on', '- First\n  carried on\n- '],
  ]) assert.deepEqual(continueList(body, at(body.length)), edit(expected, expected.length));
  assert.deepEqual(continueList('3. Start finish', at(8, 9)), edit('3. Start\n4. finish', 12));
});

test('1361 indents and outdents a list subtree and its continuation lines', () => {
  const body = '- First\n- Second\n  continued\n  - Child\n- Last';
  const caret = at(body.indexOf('Second') + 2);
  const indented = indentList(body, caret, false);
  assert.deepEqual(indented, edit('- First\n  - Second\n    continued\n    - Child\n- Last', caret.start + 2));
  assert.deepEqual(indentList(indented.body, indented.caret, true), { body, caret });
  assert.equal(indentList(body, caret, true), null);
  const quoted = '> Item\n> - list';
  assert.deepEqual(indentList(quoted, at(quoted.length), false), edit('> Item\n>   - list', quoted.length + 2));
});

test('1361 leaves prose, tables and fenced examples outside list keyboard commands', () => {
  for (const source of ['One paragraph', '| Heading |\n| --- |\n| - cell |', '```md\n- sample\n```\n', '- item\n\nPlain']) {
    for (const command of [continueList, indentList]) assert.equal(command(source, at(source.length)), null);
  }
  const table = '| A |\n| - |\n| B |';
  assert.equal(toggleBlock(table, at(0, table.length), 'bullet'), null);
  assert.equal(indentList('- Item\n\nA paragraph', at(2, 17)), null);
});

test('1361 checks and reopens an authored task without changing the selection or marker', () => {
  const body = '>   4) [ ] Check';
  const caret = at(11, 16);
  const checked = toggleTask(body, caret, 2);
  assert.deepEqual(checked, { body: '>   4) [x] Check', caret });
  assert.deepEqual(toggleTask(checked.body, caret, 2), { body, caret });
  assert.equal(toggleTask('- Plain', at(2), 0), null);
});

test('1361 formats an owned continuation once and keeps it attached to its item', () => {
  const body = '- First line\n  continuation line\n- Second item';
  const caret = at(body.indexOf('continuation') + 3);
  assert.deepEqual(toggleBlock(body, caret, 'bullet'), edit(body.slice(2), caret.start - 2));
  assert.deepEqual(toggleBlock(body, at(0, body.length), 'numbered'),
    edit('1. First line\n  continuation line\n2. Second item', 3, body.length + 2));
  assert.equal(toggleBlock(body, caret, 'checklist').body, '- [ ] First line\n  continuation line\n- Second item');
});

test('1361 moves the complete subtree when the selection ends on an earlier child', () => {
  const body = '- Parent\n  - First child\n  - Second child\n- Other';
  const caret = at(body.indexOf('Parent'), body.indexOf('First child') + 3);
  const moved = indentList(body, caret, false);
  assert.equal(moved.body, '  - Parent\n    - First child\n    - Second child\n- Other');
  assert.deepEqual(indentList(moved.body, moved.caret, true), { body, caret });
  assert.equal(indentList(body, caret, true).body, '- Parent\n- First child\n- Second child\n- Other');
  assert.equal(indentList(body, at(caret.start), true), null);
});

test('1361 outdent preserves ownership of continuations with spaces or tabs', () => {
  for (const [detail, expected] of [
    ['  detail', ' detail'],
    ['\tdetail', ' detail'],
    ['    # literal heading', '    # literal heading'],
    ['\t> literal quote', '\t> literal quote'],
  ]) {
    const body = '- Parent\n  - Child\n' + detail + '\n- Last';
    const moved = indentList(body, at(body.indexOf('Child') + 2), true);
    assert.equal(moved.body, '- Parent\n- Child\n' + expected + '\n- Last', detail);
    assert.equal(moved.body.slice(moved.caret.start, moved.caret.end + 3), 'ild');
    const blocks = parseBlocks(moved.body);
    assert.deepEqual(blocks.map(block => block.kind), ['list']);
    assert.deepEqual(blocks[0].items.map(item => [item.depth, item.words.text]),
      [[0, 'Parent'], [0, 'Child\n' + detail.trimStart()], [0, 'Last']]);
  }
});

test('1361 Tab moves quoted subtrees by one depth with or without a quote separator', () => {
  for (const [body, expected, quoteDepth] of [
    ['>- Parent\n>- Child\n>   - Grandchild', '>- Parent\n>   - Child\n>     - Grandchild', 1],
    ['>>- Parent\n> >- Child\n>>\t  - Grandchild', '>>- Parent\n> >   - Child\n>>\t    - Grandchild', 2],
  ]) {
    const moved = indentList(body, at(body.indexOf('Child') + 2), false);
    assert.equal(moved.body, expected);
    const itemsAt = source => {
      let blocks = parseBlocks(source);
      for (let i = 0; i < quoteDepth; i++) {
        assert.deepEqual(blocks.map(block => block.kind), ['quote']);
        blocks = blocks[0].blocks;
      }
      assert.deepEqual(blocks.map(block => block.kind), ['list']);
      return blocks[0].items.map(item => [item.depth, item.words.text]);
    };
    assert.deepEqual(itemsAt(moved.body), [[0, 'Parent'], [1, 'Child'], [2, 'Grandchild']]);
    const returned = indentList(moved.body, moved.caret, true);
    assert.deepEqual(itemsAt(returned.body), itemsAt(body));
  }
});

test('1361 Shift+Tab removes two rendered columns from mixed whitespace', () => {
  const body = '- Parent\n \t- Child\n \t\t- Grandchild\n- Last';
  const moved = indentList(body, at(body.indexOf('Child') + 2), true);
  assert.equal(moved.body, '- Parent\n - Child\n \t- Grandchild\n- Last');
  assert.deepEqual(parseBlocks(moved.body)[0].items.map(item => item.depth), [0, 0, 1, 0]);
  assert.equal(indentList(moved.body, moved.caret, true), null);
});
