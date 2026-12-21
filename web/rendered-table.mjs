// A grid is part of the one Markdown field. The mapped cells still own their
// inline content. Only a structural edit serializes the table as a whole.
import { caretRangeOf, cells, inheritSourceSpan, markSourceDecoration, paintEdges, parseBlocks, sourceSpan } from './message-format.mjs';
import { insertColumn, insertRow, parseTable, serializeTable, setCell } from './pipe-table.mjs';

function rewrite(body, span, table, row, col, newline = body.slice(span.start, span.end).includes('\r\n') ? '\r\n' : '\n') {
  const { start, end } = span;
  let text = serializeTable(table);
  if (newline === '\r\n') text = text.replaceAll('\n', newline);
  const [block] = parseBlocks(text);
  const line = table.header && !row ? block.head : block.rows[row - Number(table.header)];
  const caret = start + (line?.cells[col]?.end() ?? line?.end ?? text.length);
  return { start, end, text, caret };
}

// Isolate the new block so a neighbouring pipe line stays in its own block.
function createTable(body, range, rows, width, header) {
  const { start, end } = range;
  const before = body.slice(0, start), after = body.slice(end);
  const newline = body.includes('\r\n') ? '\r\n' : '\n';
  const left = before && !/\n[ \t]*\r?\n$/.test(before)
    ? newline.repeat(before.endsWith('\n') ? 1 : 2) : '';
  const right = after && !/^\r?\n(?:[ \t]*\r?\n|$)/.test(after)
    ? newline.repeat(/^\r?\n/.test(after) ? 1 : 2) : '';
  const table = { rows, aligns: Array(width).fill(''), header };
  const edit = rewrite(body, range, table, 0, 0, newline);
  const tail = edit.text + right + after;
  let text = before + left + tail;
  let blockStart = start + left.length;
  const blockAt = () => parseBlocks(text).find(block => block.start <= blockStart && blockStart < block.end);
  let block = blockAt();
  // Equal-width loose rows bridge one blank line. Give the heading one
  // more blank line only when the preceding loose table absorbed it.
  if (block?.kind === 'table' && !block.aligns.length && block.start < blockStart) {
    blockStart += newline.length;
    text = before + left + newline + tail;
    block = blockAt();
  }
  // Inside fenced code, the ordinary edit keeps the input literal.
  if (block?.kind !== 'table' || !block.aligns.length ||
    block.start !== blockStart || block.end !== blockStart + edit.text.length) return null;
  const at = blockStart + (edit.caret - start);
  return { body: text, caret: { start: at, end: at } };
}

export function insertEmptyTable(body, range) {
  return createTable(body, range, Array.from({ length: 3 }, () => ['', '', '']), 3, false);
}

export function convertPipeHeader(body, range) {
  const { start, end } = range;
  if (start !== end) return null;
  const from = body.slice(0, start).lastIndexOf('\n') + 1;
  const newline = body.indexOf('\n', end);
  const to = newline < 0 ? body.length : newline - Number(body[newline - 1] === '\r');
  const line = body.slice(from, start).trim();
  if (!line.startsWith('|') || !line.endsWith('|') || line.endsWith('\\|') ||
    body.slice(start, to).trim()) return null;
  const row = cells(line);
  if (row.length < 2 || !row.some(Boolean)) return null;
  return createTable(body, { start: from, end: to }, [row], row.length, true);
}

export function pasteTable(body, range, text) {
  if (!text.includes('\t')) return null;
  const rows = text.replace(/(?:\r\n?|\n)$/, '').split(/\r\n?|\n/)
    .map(line => line.split('\t').map(cell => cell.trim()));
  if (rows.some(row => row.length < 2) || !rows.some(row => row.some(Boolean))) return null;
  const width = rows.reduce((count, row) => Math.max(count, row.length), 0);
  const first = rows[0];
  while (first.length < width) first.push('');
  return createTable(body, range, rows, width, first.some(Boolean));
}

export function insertTableEdge(body, span, axis, row = 0) {
  const table = parseTable(body, span);
  const column = axis === 'column';
  const width = table.aligns.length;
  let next = column ? insertColumn(table, width) : insertRow(table, table.rows.length);
  // Only materialize the cell receiving the caret. Other short rows stay
  // sparse, even for a table whose widest row has thousands of columns.
  if (!next.rows.length) next = insertRow(next, 0);
  if (column && next.rows[row].length <= width) next = setCell(next, row, width, '');
  const edit = rewrite(body, span, next, column ? row : table.rows.length, column ? width : 0);
  return { body: body.slice(0, edit.start) + edit.text + body.slice(edit.end),
    caret: { start: edit.caret, end: edit.caret } };
}

// Keep source whitespace while typing (including the space before the next
// word). A pasted bar is data, and a line break cannot split a pipe row.
export function editCell(body, block, row, col, edit) {
  const header = block.head.cells.some(words => words.text);
  const line = header && !row ? block.head : block.rows[row - Number(header)];
  const cell = line.cells[col];
  const clean = text => text.replace(/\r\n?|\n/g, ' ');
  const escape = text => clean(text).replaceAll('|', '\\|');
  const { start, end, insertedLength } = edit;
  if (cell && (start < cell.left || end > cell.end() && body.slice(cell.end(), end).trim())) return null;
  // Preserve a now-empty heading as visible data and keep empty edge
  // cells when a row has no outer pipes. A short row's spanning cell
  // becomes an explicit cell only on the first insertion into it.
  if (!cell || !edit.text.trim() && start === cell.left && end >= cell.end()) {
    if (!cell && !edit.text) return null;
    const table = setCell(parseTable(body, block), row, col, clean(edit.text));
    return rewrite(body, block, table, row, col);
  }
  // Protect an unbordered first heading from becoming a list, heading
  // or fence when its first word is changed.
  const bareHeading = line === block.head && !col && !body.slice(line.start, cell.left).includes('|');
  // A short row can contain just one cell whose only pipe is escaped.
  // Without a pipe the reader ends the table before this row.
  const losesPipe = line.cells.length === 1 && end > start && !edit.text.includes('|') &&
    !body.slice(line.start, start).includes('|') && !body.slice(end, line.end).includes('|');
  const edge = bareHeading || losesPipe;
  const prefix = edge ? '| ' + body.slice(line.start, start) : '';
  // Inline mark edits can carry existing Markdown around the typed text.
  // The logical caret is just after that input, before copied closing marks.
  const offset = edit.caret - start;
  const inputStart = insertedLength === undefined ? 0 : offset - insertedLength;
  const inputEnd = insertedLength === undefined ? edit.text.length : offset;
  const before = edit.text.slice(0, inputStart);
  const after = edit.text.slice(inputEnd);
  let caret = start + (edge ? 2 : 0) + before.length + escape(edit.text.slice(inputStart, offset)).length;
  // Deleting the first word can expose padding that the reader trims.
  // Keep the source intact and move to the first remaining character.
  if (start === cell.left && !edit.text.trim()) {
    const rest = body.slice(end, cell.end());
    caret += rest.length - rest.trimStart().length;
  }
  let text = prefix + before + escape(edit.text.slice(inputStart, inputEnd)) + after;
  if (body[end] === '|' && (text.endsWith('\\') || !text && body[start - 1] === '\\')) text += ' ';
  return { start: edge ? line.start : start, end, text, caret };
}

export function renderedTables(field, locked, signal) {
  const doc = field.ownerDocument;
  let grids = [], active, destination;

  function mark(next) {
    if (active === next) return;
    active?.node.removeAttribute('data-editing');
    active = next;
    if (!next) return;
    next.node.setAttribute('data-editing', '');
    const { port } = next.grid;
    const bounds = port.getBoundingClientRect(), box = next.node.getBoundingClientRect();
    // Leave room for the fade without scrolling either edge of a wide
    // cell out of view. The browser's scroll event can follow the key paint.
    const inset = Math.max(0, Math.min(56, (bounds.width - box.width) / 2));
    if (box.left < bounds.left + inset) port.scrollLeft -= bounds.left + inset - box.left;
    else if (box.right > bounds.right - inset) port.scrollLeft += box.right - bounds.right + inset;
    paintEdges(port);
  }

  function locate({ start, end, implicit }) {
    for (const grid of grids) {
      if (start < grid.start || end > grid.end) continue;
      // An unbordered short row can share an offset between the end
      // of its final word and the empty cell spanning the remaining columns.
      const contains = cell => cell.start <= start && end <= cell.end;
      if (destination?.grid === grid && contains(destination)) return destination;
      const cell = grid.cells.find(contains);
      const next = cell && grid.cells[cell.index + 1];
      return next && contains(next) && (implicit || next.node.contains(doc.getSelection()?.focusNode)) ? next : cell;
    }
  }

  // A menu edit starts at the end of the source. Map a hidden outer
  // pipe to the words it borders. The single extra bit on a shared
  // boundary lets Undo and IME redraws return to the implicit cell.
  function caret(range) {
    if (range.start !== range.end || !grids.length) return range;
    const cell = locate(range);
    if (cell) {
      if (cell.grid.cells[cell.index - 1]?.end === cell.start) return { ...range, implicit: true };
      return range;
    }
    for (const grid of grids) {
      if (range.start < grid.start || range.start > grid.end) continue;
      const edge = grid.edges.get(range.start);
      if (edge !== undefined) return {start: edge, end: edge};
    }
    return range;
  }

  function add(grid, axis) {
    if (locked() || !grid.port.isConnected) return;
    const row = active?.grid === grid ? active.row : 0;
    const edit = insertTableEdge(field.value, grid, axis, row);
    field.focus({ preventScroll: true });
    field.applySourceEdit(edit);
  }

  function control(grid, axis) {
    const button = doc.createElement('button');
    button.type = 'button';
    button.className = 'edit-add-' + axis;
    button.setAttribute('aria-label', 'Add ' + axis);
    button.contentEditable = 'false';
    button.onmousedown = event => event.preventDefault();
    button.onclick = event => {
      event.preventDefault();
      event.stopPropagation();
      add(grid, axis);
    };
    return markSourceDecoration(button, grid.end);
  }

  function draw(offsets) {
    grids = [];
    active = null;
    const ports = field.querySelectorAll(':scope > .md-table-wrap');
    if (!ports.length) return;
    const blocks = new Map(parseBlocks(field.value).map(block => [block.start, block]));
    for (const port of ports) {
      const span = sourceSpan(port);
      const block = blocks.get(span.start);
      if (!block?.aligns?.length) continue; // Loose tables have no separator row.
      const grid = { ...span, block, port, cells: [], edges: new Map() };
      const shell = inheritSourceSpan(doc.createElement('span'), port);
      shell.className = 'md-block edit-grid';
      port.replaceWith(shell);
      const hint = doc.createElement('span');
      hint.className = 'edit-grid-hint';
      hint.contentEditable = 'false';
      hint.textContent = 'Tab moves cell to cell · Return adds a row';
      shell.append(port, control(grid, 'column'), control(grid, 'row'), markSourceDecoration(hint, grid.end));
      for (const [row, tr] of port.querySelectorAll('tr').entries()) {
        const line = sourceSpan(tr);
        grid.edges.set(line.start, sourceSpan(tr.cells[0]).start);
        grid.edges.set(line.end, sourceSpan(tr.lastElementChild).end);
        for (const node of tr.cells) {
          const { start, end } = sourceSpan(node);
          const col = node.cellIndex;
          const words = node.firstElementChild;
          if (!words.hasChildNodes()) words.append(markSourceDecoration(doc.createElement('br'), start));
          if (!node.style.textAlign && /^[-+]?\d[\d,.]*%?$/.test(words.textContent)) node.style.textAlign = 'right';
          // Cell text is trimmed for reading. An editor caret may also be
          // in the whitespace it just inserted before a closing delimiter.
          let last = end;
          while (/[ \t]/.test(field.value[last])) last++;
          grid.cells.push({ grid, node, words, start, end: last, row, col, index: grid.cells.length });
        }
      }
      // A table with a heading and no data ends on the hidden dash row.
      if (!block.rows.length && grid.cells.length) grid.edges.set(grid.end, sourceSpan(grid.cells.at(-1).node).end);
      port.scrollLeft = offsets[grids.length] ?? 0;
      grids.push(grid);
    }
  }

  function move(range, key, shift = false) {
    const cell = locate(range);
    if (!cell || locked()) return false;
    const { grid, row, col } = cell;
    let next;
    if (key === 'Tab') {
      next = grid.cells[cell.index + (shift ? -1 : 1)];
      if (!next) return false; // Let Tab leave at either end.
    } else {
      const cells = grid.port.querySelector('table').rows[row + 1]?.cells;
      if (!cells) {
        add(grid, 'row');
        return true;
      }
      const target = cells[Math.min(col, cells.length - 1)];
      next = grid.cells.find(item => item.node === target);
    }
    const at = sourceSpan(next.node).end;
    destination = next;
    field.setSelectionRange(at, at);
    destination = null;
    return true;
  }

  field.addEventListener('blur', () => mark(null), { signal });
  return {
    draw, move, caret,
    offsets: () => grids.map(grid => grid.port.scrollLeft),
    select: range => mark(locate(range)),
    containsCell: range => Boolean(locate(range)),
    touches: ({start, end}) => grids.some(grid => start <= grid.end && end >= grid.start),
    canCreate: ({start, end}) => !grids.some(grid => start === end
      ? start >= grid.start && start <= grid.end
      : start < grid.end && end > grid.start && (start > grid.start || end < grid.end)),
    inPadding(range) {
      const cell = locate(range);
      return cell && range.start > sourceSpan(cell.node).end;
    },
    range(at, implicit) {
      const cell = locate({start: at, end: at, implicit});
      return cell && caretRangeOf(cell.words, at);
    },
    edit(range, edit) {
      const cell = locate(range);
      if (cell) return editCell(field.value, cell.grid.block, cell.row, cell.col, edit);
      // A range spanning part of a grid would remove its separators.
      // Whole-table and whole-draft operations remain ordinary source edits.
      for (const grid of grids) {
        if (!grid.cells.length && edit.start === edit.end && (edit.start === grid.end || edit.start === grid.start)) {
          if (!edit.text) return null;
          const table = insertRow(parseTable(field.value, grid), 0);
          return rewrite(field.value, grid, setCell(table, 0, 0, edit.text.replace(/\r\n?|\n/g, ' ')), 0, 0);
        }
        if (edit.start < grid.end && edit.end > grid.start &&
            (edit.start > grid.start || edit.end < grid.end)) return null;
      }
      return edit;
    },
  };
}
