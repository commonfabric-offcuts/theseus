// A table edit uses the same mapped Markdown as the reader. The empty
// heading is a storage convention, never a row the editor can select.
// Operations take visible, zero-based indices and return a new model.
import { parseBlocks } from './message-format.mjs';

const marks = { '': '---', left: ':---', center: ':---:', right: '---:' };
const order = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });

function checkIndex(index, length) {
  if (!Number.isInteger(index) || index < 0 || index >= length) throw new RangeError('Outside the table');
}

function extend(row, width) {
  while (row.length < width) row.push('');
  return row;
}

// Only the heading must match the separator width. Keep short body rows
// short, even under a very wide heading. An empty top row must remain
// visible after an edit, so it cannot serve as the empty heading marker.
function grid(rows, aligns, header) {
  header = header && Boolean(rows[0]?.some(Boolean));
  if (header && rows[0].length < aligns.length) {
    rows = rows.slice();
    rows[0] = extend(rows[0].slice(), aligns.length);
  }
  return { rows, aligns, header };
}

export function parseTable(source, span = { start: 0, end: source.length }) {
  const { start, end } = span;
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end > source.length || start >= end) return null;
  const text = source.slice(start, end).replace(/\r?\n$/, '');
  const [block, extra] = parseBlocks(text);
  if (extra || block?.kind !== 'table' || !block.aligns.length || block.start !== 0 || block.end !== text.length) return null;
  const values = row => row.cells.map(cell => cell.text);
  const head = values(block.head), rows = block.rows.map(values);
  const header = head.some(Boolean);
  if (header) rows.unshift(head);
  const width = rows.reduce((size, row) => Math.max(size, row.length), head.length);
  return grid(rows, extend(block.aligns, width), header);
}

function line(row) {
  return '|' + row.map(value => value ? ' ' + value.replaceAll('|', '\\|') + ' |' : ' |').join('');
}

export function serializeTable({ rows, aligns, header }) {
  const heading = header ? rows[0] : aligns.map(() => '');
  const lines = [line(heading), line(aligns.map(align => marks[align]))];
  for (let i = header ? 1 : 0; i < rows.length; i++) lines.push(line(rows[i]));
  return lines.join('\n');
}

export function setHeader(table, enabled) {
  return grid(table.rows, table.aligns, enabled);
}

export function setCell({ rows, aligns, header }, row, column, text) {
  checkIndex(row, rows.length);
  checkIndex(column, aligns.length);
  if (/[\r\n]/.test(text)) throw new RangeError('A pipe-table cell occupies one line');
  const next = rows.slice();
  next[row] = extend(rows[row].slice(), column);
  next[row][column] = text.trim();
  return grid(next, aligns, header);
}

export function setAlignment(table, column, alignment) {
  checkIndex(column, table.aligns.length);
  if (!Object.hasOwn(marks, alignment)) throw new RangeError('Unknown alignment');
  const aligns = table.aligns.slice();
  aligns[column] = alignment;
  return { ...table, aligns };
}

export function sortColumn(table, column, direction = 'asc') {
  checkIndex(column, table.aligns.length);
  if (direction !== 'asc' && direction !== 'desc') throw new RangeError('Unknown sort direction');
  const sign = direction === 'asc' ? 1 : -1;
  const rows = table.rows.slice(table.header ? 1 : 0);
  rows.sort((a, b) => sign * order.compare(a[column] ?? '', b[column] ?? ''));
  if (table.header) rows.unshift(table.rows[0]);
  return { ...table, rows };
}

export function insertRow({ rows, aligns, header }, at) {
  checkIndex(at, rows.length + 1);
  const next = rows.slice();
  next.splice(at, 0, aligns.map(() => ''));
  return grid(next, aligns, header);
}

export function deleteRow({ rows, aligns, header }, at) {
  checkIndex(at, rows.length);
  const next = rows.slice();
  next.splice(at, 1);
  return grid(next, aligns, header);
}

function moved(values, from, to) {
  // A short row already has implicit empty cells beyond its last value.
  if (from === to || (from >= values.length && to >= values.length)) return values;
  const next = values.slice();
  const [value = ''] = next.splice(from, 1);
  if (to <= next.length || value) extend(next, to).splice(to, 0, value);
  return next;
}

export function moveRow({ rows, aligns, header }, from, to) {
  checkIndex(from, rows.length);
  checkIndex(to, rows.length);
  return grid(moved(rows, from, to), aligns, header);
}

function columns(table, change) {
  const rows = table.rows.map(row => {
    const next = change(row);
    return next.length ? next : [''];
  });
  return grid(rows, change(table.aligns), table.header);
}

export function insertColumn(table, at) {
  checkIndex(at, table.aligns.length + 1);
  return columns(table, row => {
    const next = row.slice();
    if (at <= next.length) next.splice(at, 0, '');
    return next;
  });
}

export function deleteColumn(table, at) {
  checkIndex(at, table.aligns.length);
  if (table.aligns.length === 1) throw new RangeError('A table needs at least one column');
  return columns(table, row => {
    const next = row.slice();
    next.splice(at, 1);
    return next;
  });
}

export function moveColumn(table, from, to) {
  checkIndex(from, table.aligns.length);
  checkIndex(to, table.aligns.length);
  return columns(table, row => moved(row, from, to));
}
