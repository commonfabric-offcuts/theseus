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


const pipeProse = 'Plan | Owner | ETA';
const pastedRows = 'Name\tTeam\tDue\nAna\tBlue\tTue';

test('the toolbar keeps preceding pipe prose separate and focuses the new first cell', () => {
  const edit = insertEmptyTable(pipeProse, caret(pipeProse.length));
  assert.ok(edit, 'toolbar insertion should produce an edit');
  const [prose, block] = parseBlocks(edit.body);
  assert.deepEqual([prose.kind, prose.words.text, block.kind], ['paragraph', pipeProse, 'table']);
  assert.equal(edit.body.slice(0, block.start), pipeProse + '\n\n\n');
  const model = parseTable(edit.body, block);
  assert.equal(model.aligns.length, 3);
  assert.equal(model.rows.length, 3);
  assert.deepEqual(edit.caret, caret(block.rows[0].cells[0].end()));
});

test('Return separates the bordered header from preceding pipe prose and keeps a CRLF caret', () => {
  const body = pipeProse + '\r\n\r\n| Name | Team | Due |';
  const edit = convertPipeHeader(body, caret(body.length));
  assert.ok(edit, 'header conversion should produce an edit');
  const [prose, block] = parseBlocks(edit.body);
  assert.deepEqual([prose.kind, prose.words.text, block.kind], ['paragraph', pipeProse, 'table']);
  assert.equal(edit.body.slice(0, block.start), pipeProse + '\r\n\r\n\r\n');
  assert.equal(edit.body.replaceAll('\r\n', '').includes('\n'), false);
  assert.deepEqual(parseTable(edit.body, block).rows, [['Name', 'Team', 'Due']]);
  assert.deepEqual(edit.caret, caret(block.head.cells[0].end()));
});

test('TSV paste keeps preceding pipe prose and following writing intact and focuses the first cell', () => {
  const before = pipeProse + '\n\n';
  const body = before + 'Replace this\n\nLater | on | Friday';
  const edit = pasteTable(body, { start: before.length, end: before.length + 'Replace this'.length }, pastedRows);
  assert.ok(edit, 'TSV paste should produce an edit');
  const [prose, block, rest] = parseBlocks(edit.body);
  assert.deepEqual([prose.kind, prose.words.text, rest.kind, rest.words.text],
    ['paragraph', pipeProse, 'paragraph', 'Later | on | Friday']);
  assert.equal(edit.body.slice(0, block.start), pipeProse + '\n\n\n');
  assert.deepEqual(parseTable(edit.body, block).rows, [['Name', 'Team', 'Due'], ['Ana', 'Blue', 'Tue']]);
  assert.deepEqual(edit.caret, caret(block.head.cells[0].end()));
});

test('table insertion keeps the ordinary separator and leaves fenced pipe prose literal', () => {
  const ordinary = 'Plan for Friday';
  const edit = pasteTable(ordinary, caret(ordinary.length), pastedRows);
  assert.equal(edit.body.slice(0, tables(edit.body)[0].start), ordinary + '\n\n');
  const fenced = '\u0060\u0060\u0060\n' + pipeProse + '\n\u0060\u0060\u0060';
  const inside = caret(fenced.lastIndexOf('\n'));
  assert.equal(insertEmptyTable(fenced, inside), null);
  assert.equal(pasteTable(fenced, inside, pastedRows), null);
});

test('a new editable grid after a loose table preserves the original table block', () => {
  const before = pipeProse + '\nPrep | Nori | Friday';
  const edit = insertEmptyTable(before, caret(before.length));
  const [loose, grid] = tables(edit.body);
  assert.deepEqual(loose.aligns, []);
  assert.equal(edit.body.slice(loose.start, loose.end), before);
  assert.equal(edit.body.slice(loose.end, grid.start), '\n\n\n');
  assert.deepEqual(edit.caret, caret(grid.rows[0].cells[0].end()));
});
