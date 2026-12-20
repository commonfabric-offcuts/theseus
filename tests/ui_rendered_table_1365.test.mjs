import test from 'node:test';
import assert from 'node:assert/strict';
import { parseBlocks } from '../web/message-format.mjs';
import { parseTable } from '../web/pipe-table.mjs';
import { insertTableEdge, editCell } from '../web/rendered-table.mjs';

const table = '| Place | Miles |\r\n| :--- | ---: |\r\n| **A\\|B** | 12 |';
const prefix = 'Intro 🏕️\r\n\r\n', suffix = '\r\n\r\nOther words';
const body = prefix + table + suffix;
const block = parseBlocks(body)[1];

test('edge additions keep the surrounding Markdown, escaped bars, alignment and a caret inside the new cell', () => {
  for (const axis of ['row', 'column']) {
    const change = insertTableEdge(body, block, axis, 1);
    assert.ok(change.body.startsWith(prefix) && change.body.endsWith(suffix));
    assert.doesNotMatch(change.body, /(?<!\r)\n/);
    const next = parseBlocks(change.body)[1];
    const result = parseTable(change.body, next);
    assert.deepEqual(result.rows, axis === 'row' ?
      [['Place', 'Miles'], ['**A|B**', '12'], ['', '']] :
      [['Place', 'Miles', ''], ['**A|B**', '12', '']]);
    assert.deepEqual(result.aligns, axis === 'row' ? ['left', 'right'] : ['left', 'right', '']);
    const point = next.rows.at(-1).cells[axis === 'row' ? 0 : 2].left;
    assert.deepEqual(change.caret, {start: point, end: point});
  }
});

test('an empty storage heading stays hidden, including when the first visible row is added', () => {
  const source = '| | |\n| --- | --- |';
  const added = insertTableEdge(source, parseBlocks(source)[0], 'row');
  assert.deepEqual(parseTable(added.body).rows, [['', '']]);
  assert.equal(added.caret.start, added.body.lastIndexOf('\n') + 3);
  const wider = insertTableEdge(added.body, parseBlocks(added.body)[0], 'column');
  assert.equal(parseTable(wider.body).header, false);
  assert.equal(wider.caret.start, wider.body.lastIndexOf('|'));
});

test('pasting into an inline run escapes literal bars once and keeps a single cell on one line', () => {
  const at = body.indexOf('A\\|B');
  const edit = editCell(body, block, 1, 0, {start:at,end:at+4,text:'X|Y\r\nZ',caret:at+6});
  const result = body.slice(0,edit.start) + edit.text + body.slice(edit.end);
  assert.equal(result,body.replace('A\\|B','X\\|Y Z'));
  assert.equal(edit.caret,result.indexOf('Z**')+1);
});

test('deleting the last header value keeps an editable first row and leaves the next row intact', () => {
  const value = '| A | |\n| --- | --- |\n| B | C |';
  const edit = editCell(value, parseBlocks(value)[0], 0, 0, {start:2,end:3,text:'',caret:2});
  const result = value.slice(0,edit.start) + edit.text + value.slice(edit.end);
  assert.deepEqual(parseTable(result).rows,[['',''],['B','C']]);
  assert.equal(edit.caret,parseBlocks(result)[0].rows[0].cells[0].left);
});

test('a column has a real destination on a ragged row and even on a grid with no visible rows', () => {
  for (const [source, row] of [
    ['| | |\n| --- | --- |', 0],
    ['A | B | C | D\n--- | --- | --- | ---\nX | Y\nQ | R', 1]
  ]) {
    const added = insertTableEdge(source, parseBlocks(source)[0], 'column', row);
    const table = parseTable(added.body);
    assert.equal(table.rows[row].length, table.aligns.length);
    assert.equal(added.caret.start, parseBlocks(added.body)[0].rows[0].cells.at(-1).left);
    if (row) assert.deepEqual(table.rows[2], ['Q', 'R']);
  }
});

test('implicit header, implicit body cell and Markdown-like headings keep the grid intact', () => {
  for (const [source, row, col, text, initial] of [
    ['A | B\n--- | ---\nX | Y | Z', 0, 2, 'C', 'A | B'],
    ['A | B | C\n--- | --- | ---\nX | Y', 1, 2, 'Z', 'X | Y'],
    ['A | B\n--- | ---\nX | Y', 0, 0, '# A', 'A'],
    ['| A | |\n| --- | --- |\n| X | Y |', 0, 0, ' ', 'A']
  ]) {
    const end = source.indexOf(initial) + initial.length;
    const start = col === 2 ? end : end - 1;
    const edit = editCell(source, parseBlocks(source)[0], row, col, {start, end, text, caret: start + text.length});
    const result = source.slice(0, edit.start) + edit.text + source.slice(edit.end);
    const model = parseTable(result);
    assert.equal(model.rows[row][col], text.trim());
    assert.equal(model.rows.length, 2);
    assert.equal(result[edit.caret - 1], text.trim().at(-1) ?? ' ');
  }
});

test('replacing or deleting the only literal pipe keeps a short row and every row below it', () => {
  for (const [head, row] of [['Name | Count', 1], ['| | |', 0]]) {
    for (const [original, from, to, text, expected, caret] of [
      ['A\\|B', 0, 4, 'New', 'New', 3], ['A\\|B', 1, 3, '', 'AB', 1],
      ['A\\|B', 1, 3, ' + ', 'A + B', 4], ['\\| B', 0, 2, '', 'B', 0],
      ['A\\|  B', 0, 3, '', 'B', 0],
    ]) {
      const source = prefix + [head, '--- | ---', '  ' + original + '  ', 'Keep | 2'].join('\r\n') + suffix;
      const at = source.indexOf(original);
      const start = at + from, end = at + to;
      const edit = editCell(source, parseBlocks(source)[1], row, 0, {start, end, text, caret: start + text.length});
      const result = source.slice(0, edit.start) + edit.text + source.slice(edit.end);
      const next = parseBlocks(result)[1];
      assert.deepEqual(next.rows.map(line => line.cells.map(cell => cell.text)), [[expected], ['Keep', '2']]);
      assert.equal(edit.caret, next.rows[0].cells[0].left + caret);
      assert.equal(result.slice(0, next.rows[0].start), source.slice(0, at - 2));
      assert.equal(result.slice(next.rows[0].end), source.slice(at + original.length + 2));
    }
  }
});

test('a surviving delimiter or literal pipe needs no additional border', () => {
  for (const [line, text, expected] of [
    ['A | B', 'New', 'New | B'], ['A\\|B', 'New', 'New\\|B'], ['A\\|B', 'C|D', 'C\\|D'],
  ]) {
    const source = 'Name | Count\n--- | ---\n' + line;
    const start = source.indexOf('A'), end = text.includes('|') ? source.length : start + 1;
    const edit = editCell(source, parseBlocks(source)[0], 1, 0, {start, end, text, caret: start + text.length});
    assert.equal(source.slice(0, edit.start) + edit.text + source.slice(edit.end), source.replace(line, expected));
  }
});
