import { hasBlockMarker, listIndentColumns, listLineParts, parseBlocks, quoteLinePrefix } from './message-format.mjs';

function lineAt(body, offset) {
  const start = offset === 0 ? 0 : body.lastIndexOf('\n', offset - 1) + 1;
  const newline = body.indexOf('\n', start);
  const end = newline < 0 ? body.length : newline - Number(body[newline - 1] === '\r');
  const text = body.slice(start, end);
  let prefix = 0, quotes = 0;
  for (let quote; (quote = quoteLinePrefix(text.slice(prefix)));) {
    prefix += quote;
    quotes++;
  }
  return { start, end, newline, text, quotes, bodyStart: start + prefix };
}

function linesIn(body, start, end) {
  const result = [lineAt(body, start)];
  while (result.at(-1).newline >= 0 && result.at(-1).newline < end) {
    result.push(lineAt(body, result.at(-1).newline + 1));
  }
  return result;
}

function blockLines(body) {
  const lists = new Map(), protectedLines = new Set();
  const visit = block => {
    if (block.kind === 'list') {
      for (const [index, item] of block.items.entries()) {
        const lines = linesIn(body, item.start, item.end);
        const entry = { block, index, item, lines };
        for (const line of lines) lists.set(line.start, entry);
      }
    } else if (block.kind === 'table' || block.kind === 'code' || block.kind === 'rule') {
      for (const line of linesIn(body, block.start, block.end)) protectedLines.add(line.start);
    } else if (block.blocks) {
      block.blocks.forEach(visit);
    }
  };
  parseBlocks(body).forEach(visit);
  return { lists, protectedLines };
}

function changed(body, caret, edits) {
  if (!edits.length) return null;
  const chunks = [];
  let from = 0;
  for (const { start, end, text } of edits) {
    chunks.push(body.slice(from, start), text);
    from = end;
  }
  chunks.push(body.slice(from));
  const position = offset => {
    let delta = 0;
    for (const { start, end, text } of edits) {
      if (offset < start) break;
      if (offset < end) return start + delta + text.length;
      delta += text.length - (end - start);
    }
    return offset + delta;
  };
  return { body: chunks.join(''), caret: { start: position(caret.start), end: position(caret.end) } };
}

const change = (start, end, text) => ({ start, end, text });
const itemKind = item => item.checkAt !== null ? 'checklist' : /^\d/.test(item.marker) ? 'numbered' : 'bullet';

export function toggleBlock(body, caret, kind) {
  const { lists, protectedLines } = blockLines(body);
  const lines = linesIn(body, caret.start, Math.max(caret.start, caret.end - 1))
    .filter(line => !protectedLines.has(line.start) &&
      (kind === 'quote' || line.text.trim() || caret.start === caret.end));
  if (kind === 'quote') {
    const remove = lines.every(line => quoteLinePrefix(line.text));
    return changed(body, caret, lines.flatMap(line => {
      const prefix = quoteLinePrefix(line.text);
      if (remove) return [change(line.start, line.start + prefix, '')];
      return prefix ? [] : [change(line.start, line.start, '> ')];
    }));
  }
  const seen = new Set();
  const entries = lines.flatMap(selected => {
    const owner = lists.get(selected.start);
    const line = owner?.lines[0] ?? selected;
    if (seen.has(line.start)) return [];
    seen.add(line.start);
    const text = body.slice(line.bodyStart, line.end);
    const nextStart = (owner?.lines.at(-1) ?? line).newline + 1;
    return [{ line, nextStart, item: owner ? listLineParts(text) : null, indent: /^[ \t]*/.exec(text)[0] }];
  });
  const remove = entries.every(({ item }) => item && itemKind(item) === kind);
  const numbers = new Map();
  let previous;
  return changed(body, caret, entries.flatMap(({ line, nextStart, item, indent }) => {
    const start = line.bodyStart + indent.length, end = line.bodyStart + (item?.content ?? indent.length);
    if (remove) return [change(start, end, '')];
    const same = item && itemKind(item) === kind;
    let marker = kind === 'checklist' ? '- [ ] ' : '- ';
    if (kind === 'numbered') {
      if (!previous || previous.nextStart !== line.start || previous.quotes !== line.quotes) numbers.clear();
      const depth = listIndentColumns(indent);
      for (const level of numbers.keys()) if (level > depth) numbers.delete(level);
      const n = same ? Number.parseInt(item.marker, 10) : Math.min((numbers.get(depth) ?? 0) + 1, 999999999);
      numbers.set(depth, n);
      previous = { nextStart, quotes: line.quotes };
      marker = n + '. ';
    }
    return same ? [] : [change(start, end, marker)];
  }));
}

function couldBeList(body, line) {
  const text = body.slice(line.bodyStart, line.end);
  return /^[ \t]/.test(text) || Boolean(listLineParts(text));
}

export function continueList(body, caret) {
  const line = lineAt(body, caret.start);
  if (!couldBeList(body, line)) return null;
  const { lists } = blockLines(body);
  const entry = lists.get(line.start);
  if (!entry || lists.get(lineAt(body, caret.end).start) !== entry) return null;
  const first = entry.lines[0], item = listLineParts(body.slice(first.bodyStart, first.end));
  if (!item || caret.start < first.bodyStart + item.content) return null;
  if (!entry.item.words.text.trim()) {
    const at = first.bodyStart;
    return { body: body.slice(0, at) + body.slice(first.end), caret: { start: at, end: at } };
  }
  const number = /^\d/.test(item.marker);
  const marker = number
    ? Math.min(Number.parseInt(item.marker, 10) + 1, 999999999) + item.marker.at(-1)
    : item.marker;
  const after = body.slice(line.start, line.bodyStart) + item.indent + marker + ' ' + (item.checkAt === null ? '' : '[ ] ');
  const newline = line.newline >= 0 ? body.slice(line.end, line.newline + 1)
    : body.slice(0, line.start).endsWith('\r\n') ? '\r\n' : '\n';
  const text = newline + after, at = caret.start + text.length;
  return { body: body.slice(0, caret.start) + text + body.slice(caret.end), caret: { start: at, end: at } };
}

export function indentList(body, caret, outdent) {
  const selection = linesIn(body, caret.start, Math.max(caret.start, caret.end - 1));
  if (!couldBeList(body, selection[0])) return null;
  const { lists } = blockLines(body);
  const first = lists.get(selection[0].start);
  if (!first || selection.some(line => lists.get(line.start)?.block !== first.block)) return null;
  const last = lists.get(selection.at(-1).start);
  const { items } = first.block;
  const selected = items.slice(first.index, last.index + 1);
  // At the outer level Shift+Tab can still leave the field. A mixed
  // selection outdents its indented members without dropping the parent
  // or leaving other children behind.
  if (outdent && !selected.some(item => item.depth > 0)) return null;
  const shallowest = selected.reduce((depth, item) => Math.min(depth, item.depth), Infinity);
  let through = last.index + 1;
  while (through < items.length && items[through].depth > shallowest) through++;
  const edits = [];
  for (const item of items.slice(first.index, through)) {
    if (outdent && item.depth === 0) continue;
    const lines = linesIn(body, item.start, item.end);
    for (const line of lines) {
      const start = line.bodyStart;
      if (!outdent) {
        // The quote parser consumes the first space after an unseparated >.
        const separator = start > line.start && body[start - 1] === '>' ? ' ' : '';
        edits.push(change(start, start, separator + '  '));
        continue;
      }
      const text = body.slice(start, line.end);
      const indent = /^[ \t]*/.exec(text)[0];
      const continued = line !== lines[0];
      // The renderer attaches a continuation only while it keeps some indent.
      const columnsToRemove = Math.min(2, listIndentColumns(indent) - (continued ? 1 : 0));
      if (columnsToRemove <= 0) continue;
      const prefixLength = columnsToRemove === 2 && indent[0] === ' ' ? 2 : 1;
      const padding = ' '.repeat(listIndentColumns(indent.slice(0, prefixLength)) - columnsToRemove);
      if (continued) {
        const next = line.newline < 0 ? null : lineAt(body, line.newline + 1);
        const nextText = next?.quotes === line.quotes ? body.slice(next.bodyStart, next.end) : undefined;
        // A continuation can contain a literal heading, quote, rule or fence.
        if (hasBlockMarker(padding + text.slice(prefixLength), nextText)) continue;
      }
      edits.push(change(start, start + prefixLength, padding));
    }
  }
  return changed(body, caret, edits);
}

export function toggleTask(body, caret, at) {
  const line = lineAt(body, at), item = listLineParts(body.slice(line.bodyStart, line.end));
  if (!item || item.checkAt === null) return null;
  const checkAt = line.bodyStart + item.checkAt;
  return changed(body, caret, [change(checkAt, checkAt + 1, item.checked ? ' ' : 'x')]);
}
