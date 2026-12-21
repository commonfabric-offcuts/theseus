import assert from 'node:assert/strict';
import test from 'node:test';
import { parseBlocks } from '../web/message-format.mjs';
import { parseTable } from '../web/pipe-table.mjs';
import { convertPipeHeader, insertEmptyTable, pasteTable } from '../web/rendered-table.mjs';

const caret = at => ({ start: at, end: at });
const tables = body => parseBlocks(body).filter(block => block.kind === 'table');

test('toolbar inserts three visible rows and columns at the selection', () => {
  const body = 'Before replace me after';
  const edit = insertEmptyTable(body, { start: 7, end: 17 });
  const [block] = tables(edit.body);
  const table = parseTable(edit.body, block);
  assert.deepEqual(table.rows, Array.from({ length: 3 }, () => ['', '', '']));
  assert.equal(table.aligns.length, 3);
  assert.equal(table.header, false);
  assert.equal(edit.body.slice(0, block.start), 'Before \n\n');
  assert.equal(edit.body.slice(block.end), '\n\n after');
  assert.deepEqual(edit.caret, caret(block.rows[0].cells[0].end()));
});

test('Return keeps Markdown in the header and isolates the following pipe line', () => {
  const header = '| **A** | p\\|q |';
  const body = 'Intro\r\n' + header + '\r\nKeep | this';
  const edit = convertPipeHeader(body, caret(body.indexOf('\r\nKeep')));
  const [block] = tables(edit.body);
  assert.deepEqual(parseTable(edit.body, block).rows, [['**A**', 'p|q']]);
  assert.equal(edit.body.slice(0, block.start), 'Intro\r\n\r\n');
  assert.equal(edit.body.slice(block.end), '\r\n\r\nKeep | this');
  assert.equal(edit.body.replaceAll('\r\n', '').includes('\n'), false);
});

test('Return leaves prose, non-final carets, empty borders and fenced headers alone', () => {
  for (const [body, at] of [
    ['A | B', 5], ['| A | B |', 5], ['| | |', 5], ['\u0060\u0060\u0060\n| A | B |', 13],
  ]) assert.equal(convertPipeHeader(body, caret(at)), null, body);
});

test('TSV paste escapes literal pipes and keeps trailing empty cells and row boundaries', () => {
  const source = 'Prefix\n\nSuffix';
  const edit = pasteTable(source, caret(7), 'Name\tGroup\r\nA|B\tBlue\t\r\nC\\|D\tRed\tReady\r\n');
  const [block] = tables(edit.body);
  assert.deepEqual(parseTable(edit.body, block).rows,
    [['Name', 'Group', ''], ['A|B', 'Blue', ''], ['C\\|D', 'Red', 'Ready']]);
  assert.equal(edit.body.slice(0, block.start), 'Prefix\n\n');
  assert.equal(edit.body.slice(block.end), '\n\nSuffix');
  assert.deepEqual(edit.caret, caret(block.head.cells[0].end()));
});

test('ordinary plain text and a pasted TSV within a code block keep the original editing path', () => {
  assert.equal(pasteTable('', caret(0), 'First line\nSecond line'), null);
  assert.equal(pasteTable('', caret(0), 'First line\n\tIndented line'), null);
  assert.equal(pasteTable('\u0060\u0060\u0060\ncode\n\u0060\u0060\u0060', caret(5), 'A\tB'), null);
});
