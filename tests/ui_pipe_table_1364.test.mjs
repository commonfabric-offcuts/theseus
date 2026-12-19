import test from 'node:test';
import assert from 'node:assert/strict';
import { parseBlocks } from '../web/message-format.mjs';
import {
  parseTable, serializeTable, setHeader, setCell, setAlignment, sortColumn,
  insertRow, deleteRow, moveRow, insertColumn, deleteColumn, moveColumn,
} from '../web/pipe-table.mjs';

const source = '| Name | Seat |\n| :--- | ---: |\n| Zoe | 10 |\n| Ann | 2 |\n| Bob | 2 |';
const roundTrip = table => assert.deepEqual(parseTable(serializeTable(table)), table);

test('read just the mapped span, keep inline Markdown and escape bars exactly once', () => {
  const long = 'x'.repeat(60);
  const text = '| A | B | C | D | E | F | G | H |\n' +
    '| --- | :--- | ---: | :---: | --- | --- | --- | --- |\n' +
    '| ' + long + ' | **East** | *red* | [Docs](https://example.org) | `a\\|b` | 🌱 | a\\|b\\|c | C:\\path |';
  const body = 'Intro 🌱\r\n\r\n' + text.replaceAll('\n', '\r\n') + '\r\n\r\nTail';
  const span = parseBlocks(body)[1];
  const table = parseTable(body, span);
  assert.equal(serializeTable(table), text);
  assert.deepEqual(parseTable(text + '\r\n'), table);
  assert.deepEqual(table.rows[1], [long, '**East**', '*red*', '[Docs](https://example.org)', '`a|b`', '🌱', 'a|b|c', 'C:\\path']);
  assert.deepEqual(table.aligns, ['', 'left', 'right', 'center', '', '', '', '']);
  const changed = setCell(table, 1, 7, 'a|b\\|c|');
  assert.equal(parseTable(serializeTable(changed)).rows[1][7], 'a|b\\|c|');
  roundTrip(changed);
  roundTrip(table);
});

test('header off adds only an empty heading, header on promotes the same first row', () => {
  const table = parseTable(source), off = setHeader(table, false);
  assert.equal(off.header, false);
  assert.deepEqual(off.rows, table.rows);
  assert.equal(serializeTable(off), '| | |\n| :--- | ---: |\n| Name | Seat |\n| Zoe | 10 |\n| Ann | 2 |\n| Bob | 2 |');
  roundTrip(off);
  assert.equal(serializeTable(setHeader(parseTable(serializeTable(off)), true)), source);
  assert.equal(serializeTable(table), source);
});

test('stable natural sort fixes the header only when enabled, including descending ties', () => {
  const table = parseTable(source), off = setHeader(table, false);
  const names = grid => grid.rows.map(row => row[0]);
  assert.deepEqual(names(sortColumn(table, 1, 'asc')), ['Name', 'Ann', 'Bob', 'Zoe']);
  assert.deepEqual(names(sortColumn(table, 1, 'desc')), ['Name', 'Zoe', 'Ann', 'Bob']);
  assert.deepEqual(names(sortColumn(off, 1, 'asc')), ['Ann', 'Bob', 'Zoe', 'Name']);
  assert.deepEqual(names(sortColumn(off, 1, 'desc')), ['Name', 'Zoe', 'Ann', 'Bob']);
  assert.deepEqual(names(sortColumn(off, 0, 'desc')), ['Zoe', 'Name', 'Bob', 'Ann']);
  assert.equal(serializeTable(table), source);
  roundTrip(sortColumn(off, 0, 'desc'));
});

test('row positions are visible indices, including the heading, and operations preserve the input', () => {
  const table = parseTable(source);
  const grid = moveRow(insertRow(table, 4), 4, 1);
  assert.deepEqual(grid.rows[1], ['', '']);
  assert.deepEqual(deleteRow(grid, 1), table);
  assert.deepEqual(moveRow(table, 1, 3).rows.map(row => row[0]), ['Name', 'Ann', 'Bob', 'Zoe']);
  const promoted = deleteRow(table, 0);
  assert.deepEqual(promoted.rows[0], ['Zoe', '10']);
  assert.ok(promoted.header);
  roundTrip(promoted);
  roundTrip(grid);
  assert.equal(serializeTable(table), source);
});

test('insert, move, align and remove a column together with every cell and heading', () => {
  const table = parseTable(source);
  const grid = setCell(setAlignment(insertColumn(table, 1), 1, 'center'), 1, 1, 'green | blue');
  const moved = moveColumn(grid, 1, 0);
  assert.deepEqual(moved.aligns, ['center', 'left', 'right']);
  assert.deepEqual(moved.rows, [['', 'Name', 'Seat'], ['green | blue', 'Zoe', '10'], ['', 'Ann', '2'], ['', 'Bob', '2']]);
  assert.deepEqual(deleteColumn(moved, 0), table);
  assert.deepEqual(moveColumn(moved, 0, 1), grid);
  assert.deepEqual(setAlignment(setAlignment(table, 0, 'right'), 1, 'left').aligns, ['right', 'left']);
  assert.equal(serializeTable(table), source);
  roundTrip(moved);
  roundTrip(moveColumn(setHeader(grid, false), 0, 2));
});

test('the empty-heading marker never eats a blank data row, even after an edit', () => {
  const table = parseTable('| A |\n|:-:|\n| |');
  for (const grid of [insertRow(table, 0), setCell(table, 0, 0, ''), moveRow(table, 1, 0), deleteRow(table, 0)]) {
    assert.equal(grid.header, false);
    assert.equal(grid.rows[0][0], '');
    roundTrip(grid);
    roundTrip(setHeader(grid, true));
  }
  const empty = deleteRow(deleteRow(table, 1), 0);
  assert.equal(serializeTable(empty), '| |\n| :---: |');
  roundTrip(empty);
});

test('short rows keep implicit blanks and extra cells survive clean Markdown', () => {
  const table = parseTable('A | B\n:- | -:\n| one |\n| two | three | four |');
  assert.deepEqual(table.aligns, ['left', 'right', '']);
  assert.deepEqual(table.rows, [['A', 'B', ''], ['one'], ['two', 'three', 'four']]);
  assert.deepEqual(moveColumn(table, 1, 1), table);
  assert.deepEqual(moveColumn(table, 0, 2).rows[1], ['', '', 'one']);
  assert.deepEqual(setCell(table, 1, 2, 'new').rows[1], ['one', '', 'new']);
  for (const grid of [table, moveColumn(table, 2, 0), deleteColumn(table, 0), insertColumn(table, 2)]) roundTrip(grid);
});

test('reject non-tables and invalid edits before they can change the Markdown structure', () => {
  for (const words of ['words', 'a|b|c\nd|e|f', 'a|b\n---', source + '\n\nAfter', '```\n' + source + '\n```'])
    assert.equal(parseTable(words), null);
  const table = parseTable(source);
  assert.equal(parseTable(source, { start: 0, end: source.length + 1 }), null);
  for (const act of [() => deleteRow(table, -1), () => moveRow(table, 0, 4), () => insertColumn(table, 3),
    () => setAlignment(table, 0, 'diagonal'), () => sortColumn(table, 1, 'other'), () => setCell(table, 1, 0, 'a\nb'),
    () => deleteColumn(deleteColumn(table, 0), 0)]) assert.throws(act, RangeError);
  assert.equal(serializeTable(table), source);
});
