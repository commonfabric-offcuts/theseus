import { pairFeedFence } from './feed-fence-copy.mjs';
import { refreshChatWords } from './chat-disclosure.mjs';
import { onLayout } from './after-paint.mjs';
import { detailParts, detailRanges, stripDetails } from './card-details.mjs';
import { applyTextDisplayRules } from './text-display-rules.mjs';
import { replyBasisPresentation, replyBasisMark, replyWords } from './reply-basis.mjs';
// A message's words as they were written to be read: headings, lists and task
// lists, tables (with a dash row, as an agent types them without one, or drawn
// in box lines), quotes holding blocks, code and rules, with bold, italics,
// struck words, inline code and links in the lines (docs/topic-reading.md,
// "Formatted words"). A message body is plain text in Core; this reads its
// Markdown on the page and builds nodes, never markup, so nothing in a message
// can become application HTML. Notebook HTML fences alone opt into a separate
// opaque document (interactive-html.mjs). Web addresses become links as everywhere else (links.mjs).
//
// Every node drawn knows which characters of the message it shows, so the
// Reader quotes the author's own words for whatever is selected
// (sourcePosition). Reading is linear in the message's length: each pass
// moves forward, and every search for where a mark or code closes remembers
// where it stopped.
import { addressAt, addressStarts, bareIds, lastWords, cardLinkNode, linkNode, wordNodes, writtenLink } from './links.mjs';
import { deferFencePaint, fenceCopyButton, placeLinkedCopy, wireInlineCode } from './fence-copy.mjs';
import { fenceEnd, fenceOpen } from './fences.mjs';
import { charAt, charBefore, isEscapable, isPunctuation, isSpace } from './characters.mjs';
import { interactiveHTML } from './interactive-html.mjs';
import { broadcastTokens } from './at-names.mjs';

// ---- Words and where each of their characters is in the message

// Text read from a message, with the place in the message of each character.
// Characters the reading drops (a quote's "> ", a CR before a line end, an
// escaping backslash, a list's carried-on indent) belong to the character
// after them, so a boundary before a character is just after the one before.
// runs: [textIndex, messageIndex] where a run of verbatim characters starts.
class Mapped {
  constructor(text, runs, left) { this.text = text; this.runs = runs; this.left = left; }

  // A message's body as lines without the CR of a CR LF.
  static of(body, notebook = false) {
    if(notebook){
      const parts=[];let at=0;
      const keep=end=>{if(end<=at)return;const part=Mapped.of(body.slice(at,end));part.runs=part.runs.map(([t,s])=>[t,s+at]);part.left=at;parts.push(part);};
      for(const range of detailRanges(body)){keep(range.start);at=range.end;}
      keep(body.length);
      return parts.length?Mapped.join(parts):new Mapped('',[[0,body.length]],body.length);
    }
    const runs = [[0, 0]];
    let text = '', from = 0;
    for (let cr = body.indexOf('\r\n'); cr >= 0; cr = body.indexOf('\r\n', from)) {
      text += body.slice(from, cr); from = cr + 1;
      if (runs.at(-1)[0] === text.length) runs.pop();
      runs.push([text.length, from]);
    }
    return new Mapped(text + body.slice(from), runs, 0);
  }

  static join(parts) {
    let text = '';
    const runs = [];
    for (const part of parts) {
      for (const [t, s] of part.runs) {
        if (t >= part.text.length) break;
        const at = text.length + t, prev = runs.at(-1);
        if (prev && prev[0] === at) runs.pop();
        else if (prev && prev[1] + at - prev[0] === s) continue;
        runs.push([at, s]);
      }
      text += part.text;
    }
    return new Mapped(text, runs.length ? runs : [[0, parts[0].left]], parts[0].left);
  }

  // The run holding character k.
  run(k) {
    const runs = this.runs;
    let lo = 0, hi = runs.length - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (runs[mid][0] <= k) lo = mid; else hi = mid - 1; }
    return lo;
  }
  pos(k) { const [t, s] = this.runs[this.run(k)]; return s + k - t; }
  // Where the boundary before character k falls in the message.
  at(k) { return k <= 0 ? this.left : this.pos(Math.min(k, this.text.length) - 1) + 1; }
  end() { return this.at(this.text.length); }

  // The first character at or beyond a position in the original message.
  indexAt(position) {
    let lo = 0, hi = this.text.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.pos(mid) < position) lo = mid + 1; else hi = mid;
    }
    return lo;
  }

  slice(a, b = this.text.length) {
    a = Math.max(0, Math.min(a, this.text.length)); b = Math.max(a, Math.min(b, this.text.length));
    const left = this.at(a);
    if (a === b) return new Mapped('', [[0, left]], left);
    const runs = [[0, this.pos(a)]];
    for (let r = this.run(a) + 1; r < this.runs.length && this.runs[r][0] < b; r++) runs.push([this.runs[r][0] - a, this.runs[r][1]]);
    return new Mapped(this.text.slice(a, b), runs, left);
  }

  trim() {
    let a = 0, b = this.text.length;
    while (a < b && /\s/.test(this.text[a])) a++;
    while (b > a && /\s/.test(this.text[b - 1])) b--;
    return this.slice(a, b);
  }
}

// What each drawn node shows of the message: {words} for a text node,
// {start, end} for an element or a glyph (a list's bullet, a passage's line
// break), with link: true on an anchor and atomic: true where its words are
// not the message's (a [named](link)).
const SOURCE = new WeakMap();
const placed = (node, span) => { SOURCE.set(node, span); return node; };
const tick = (meter, steps = 1) => { if (meter) meter.steps += steps; };

// A boundary at the edge of a node's words is at the edge of every element
// it starts or ends, so a selection of a whole bold word, list item or table
// quotes its marks too.
function outerEdge(node, side) {
  let at = node, found = null;
  for (;;) {
    const parent = at.parentNode, span = parent ? SOURCE.get(parent) : null;
    if (!span || span.link) break;
    const kids = [...parent.childNodes].filter(child => {
      const childSpan = SOURCE.get(child);
      return !childSpan?.speech && !childSpan?.changeDecoration &&
        !(childSpan && !childSpan.words && childSpan.start === childSpan.end);
    });
    if (kids[side === 'start' ? 0 : kids.length - 1] !== at) break;
    at = parent; if (!span.change) found = span;
  }
  return found ? found[side] : null;
}

function linkPosition(a, span, offset, length, end) {
  if (offset <= 0) return outerEdge(a, 'start') ?? span.start;
  if (offset >= length) return outerEdge(a, 'end') ?? span.end;
  // A link that shows other words than the message's (a topic's name, a
  // [named](link)) is taken whole; an address shows its own.
  if (span.atomic || a.dataset?.words !== undefined) return end ? span.end : span.start;
  return span.start + offset;
}

// The text nodes under node, in order.
function textsIn(node, found = []) {
  for (const child of node.childNodes ?? []) { if (SOURCE.get(child)?.speech) continue; if (child.nodeType === 3) found.push(child); else textsIn(child, found); }
  return found;
}

const startOf = node => (node.nodeType === 3 ? sourcePosition(node, 0) : SOURCE.get(node)?.start ?? sourcePosition(node, 0));
const endOf = node => (node.nodeType === 3 ? sourcePosition(node, node.data.length, true) : SOURCE.get(node)?.end ?? sourcePosition(node, node.childNodes.length, true));

// Where a selection boundary (a node and an offset in it, as a Range gives
// them) falls in the message's text, or null for a node this did not draw.
// end: the boundary ends the selection, so a link it falls inside is taken
// to its end.
export function sourcePosition(node, offset, end = false, includeDelimiters = true) {
  const span = SOURCE.get(node);
  if (span?.decoration) return span.start;
  if (node.nodeType === 3) {
    if (!span) {
      // Words drawn inside a link (a [named](link)'s marks among them) are the link's.
      let a = node.parentNode;
      while (a && (!SOURCE.has(a) || SOURCE.get(a).change)) a = a.parentNode;
      const link = a ? SOURCE.get(a) : null;
      if (!link?.link) return null;
      let before = 0;
      for (const words of textsIn(a)) { if (words === node) break; before += words.data.length; }
      return linkPosition(a, link, before + offset, textsIn(a).reduce((n, text) => n + text.data.length, 0), end);
    }
    const length = node.data.length;
    if (includeDelimiters && (offset <= 0 || offset >= length)) {
      const edge = outerEdge(node, offset <= 0 ? 'start' : 'end');
      if (edge !== null) return edge;
    }
    if (span.words) return span.words.at(offset);
    return offset <= 0 ? span.start : offset >= length || end ? span.end : span.start;
  }
  if (span?.link) return linkPosition(node, span, offset, node.childNodes.length, end);
  const kids = node.childNodes ?? [];
  if (offset < kids.length) return startOf(kids[offset]);
  if (kids.length) return endOf(kids[kids.length - 1]);
  return span ? (end ? span.end : span.start) : null;
}

// ---- Blocks

const HEADING = /^ {0,3}(#{1,6})[ \t]+/;
const RULE = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
const ITEM = /^([ \t]*)([-*+]|\d{1,9}[.)])[ \t]+(.*)$/;
const TASK = /^\[([ xX])\][ \t]+/;
const QUOTE = /^ {0,3}>[ \t]?(.*)$/;

export const listIndentColumns = indent => indent.replace(/\t/g, '  ').length;

export function listLineParts(text) {
  const item = ITEM.exec(text);
  if (!item) return null;
  const [, indent, marker, words] = item, task = TASK.exec(words);
  const afterMarker = text.length - words.length;
  return { indent, marker, content: afterMarker + (task?.[0].length ?? 0),
    checkAt: task ? afterMarker + 1 : null, checked: task ? task[1] !== ' ' : null };
}

export function quoteLinePrefix(text) {
  const quote = QUOTE.exec(text);
  return quote ? text.length - quote[1].length : 0;
}

const BOX = /^[ \t]*[─-╿]/;
const DASHES = /^:?-+:?$/;
// A quote in a quote nests this deep; deeper, its words are a paragraph.
const MAX_QUOTE_DEPTH = 8;

// A table row's cells, without the outer bars; an escaped bar stays in its cell.
function cellsOf(row) {
  const text = row.text;
  let a = 0, b = text.length;
  while (a < b && /\s/.test(text[a])) a++;
  while (b > a && /\s/.test(text[b - 1])) b--;
  if (text[a] === '|') a++;
  if (b > a && text[b - 1] === '|' && text[b - 2] !== '\\') b--;
  const found = [];
  let parts = [], from = a;
  for (let i = a; i < b; i++) {
    if (text[i] === '\\' && text[i + 1] === '|') { parts.push(row.slice(from, i)); from = i + 1; i++; }
    else if (text[i] === '|') { parts.push(row.slice(from, i)); found.push(Mapped.join(parts).trim()); parts = []; from = i + 1; }
  }
  parts.push(row.slice(from, b));
  found.push(Mapped.join(parts).trim());
  return found;
}
export const cells = line => cellsOf(Mapped.of(String(line))).map(cell => cell.text);
const isDelimiter = text => text.includes('-') && cells(text).every(cell => DASHES.test(cell));
const alignOf = cell => (cell.startsWith(':') && cell.endsWith(':') ? 'center' : cell.endsWith(':') ? 'right' : cell.startsWith(':') ? 'left' : '');

// The lines of m, each with its text, where it is in m and in the message.
function linesOf(m, meter) {
  const lines = [], text = m.text;
  tick(meter, text.length + 1);
  for (let s = 0; ;) {
    const e = text.indexOf('\n', s), end = e < 0 ? text.length : e;
    lines.push({ text: text.slice(s, end), s, e: end, start: m.at(s), end: m.at(end) });
    if (e < 0) return lines;
    s = e + 1;
  }
}

const blank = line => !line.text.trim();
const tableStart = (lines, i) => lines[i].text.includes('|') && i + 1 < lines.length && isDelimiter(lines[i + 1].text) &&
  cells(lines[i + 1].text).length === cells(lines[i].text).length;
const boxStart = (lines, i) => i + 2 < lines.length && BOX.test(lines[i].text) && BOX.test(lines[i + 1].text) && BOX.test(lines[i + 2].text);
// How many cells a row of an agent's table without a dash row has: three or
// more, split by bars; anything else is 0, a sentence with a bar in it.
function looseWidth(line) {
  if (blank(line) || !line.text.includes('|') || isDelimiter(line.text)) return 0;
  const found = cells(line.text);
  return found.length >= 3 && !found.every(cell => DASHES.test(cell)) ? found.length : 0;
}
// The row after row i in the same table: the next line, or the one after a single blank line.
const nextRow = (lines, i, width) => {
  const k = i + 1 < lines.length && blank(lines[i + 1]) ? i + 2 : i + 1;
  return k < lines.length && looseWidth(lines[k]) === width ? k : -1;
};
const looseStart = (lines, i) => { const width = looseWidth(lines[i]); return width > 0 && nextRow(lines, i, width) >= 0; };
export function hasBlockMarker(text, next) {
  return Boolean(fenceOpen(text, next) || HEADING.test(text) || RULE.test(text) || ITEM.test(text) || QUOTE.test(text));
}
const startsBlock = (lines, i, images = null) => hasBlockMarker(lines[i].text, lines[i + 1]?.text) ||
  tableStart(lines, i) || boxStart(lines, i) || looseStart(lines, i) || Boolean(images?.of(lines[i].text, lines[i].start));

// A heading's words, without its marks or a closing run of #s.
function headingWords(line, opening) {
  const text = line.text;
  let b = text.length;
  while (b > opening && /[ \t]/.test(text[b - 1])) b--;
  let k = b;
  while (k > opening && text[k - 1] === '#') k--;
  if (k < b && (k === opening || /[ \t]/.test(text[k - 1]))) { b = k; while (b > opening && /[ \t]/.test(text[b - 1])) b--; }
  return { a: opening, b };
}

// The blocks of m, in order, each with the span of the message it was read
// from ({kind, start, end, ...}). Blank lines only separate. partial: the
// text is an excerpt cut short, so a table's last row may be cut and is left
// as words. depth: how many quotes hold m. images, for a Notebook page's words: images.of(line) names the image a
// line outside a fenced block puts there ({name, id}, docs/decks.md "Images in a card"), or null; such a line is a
// block of its own ({kind: 'image', image}), at the top only, never inside a quote.
function blocksOf(m, partial, depth, meter, images = null, quotePrefixes = null) {
  const lines = linesOf(m, meter), blocks = [], n = lines.length;
  const words = (a, b) => (a <= b ? m.slice(lines[a].s, lines[b].e) : m.slice(lines[a - 1].e, lines[a - 1].e));
  const newline = k => m.slice(lines[k].e, lines[k].e + 1);
  const span = (a, b) => ({ start: lines[a].start, end: lines[b].end });
  let i = 0;
  while (i < n) {
    const line = lines[i];
    tick(meter, line.text.length + 1);
    if (blank(line)) { i++; continue; }
    const fence = fenceOpen(line.text, lines[i + 1]?.text);
    if (fence) {
      if (fence.end >= 0) {
        blocks.push({ kind: 'code', fenced: true, complete: !partial || i < n - 1, lang: '', ...span(i, i), words: m.slice(line.s + fence.after, line.s + fence.end) });
        i++; continue;
      }
      let j = i + 1;
      let end = -1;
      while (j < n) {
        tick(meter, lines[j].text.length + 1);
        end = fenceEnd(lines[j].text, fence);
        if (end >= 0) break;
        j++;
      }
      const ownLine = end >= 0 && !lines[j].text.slice(0, end).trim();
      // With no payload line, opening text is the payload: ```words\n```.
      // A blank payload line still keeps conventional info: ```py\n\n```.
      const payloadAt = fence.payloadAt ?? (ownLine && j === i + 1 && fence.info ? fence.after : null);
      const from = payloadAt !== null ? line.s + payloadAt : (lines[i + 1]?.s ?? line.e);
      const to = end < 0 ? m.text.length : ownLine ? lines[j - 1].e : lines[j].s + end;
      blocks.push({ kind: 'code', fenced: true, html: end >= 0 && fence.lang.toLowerCase() === 'html', complete: !partial || j < n - 1, lang: payloadAt !== null ? '' : fence.lang, ...span(i, Math.min(j, n - 1)), words: m.slice(from, to) });
      i = j + 1; continue;
    }
    const image = images?.of(line.text, line.start);
    if (image) { blocks.push({ kind: 'image', image, ...span(i, i) }); i++; continue; }
    if (boxStart(lines, i)) {
      // A table a terminal drew, kept as drawn: monospace, without the indent it was pasted with.
      let j = i;
      while (j < n && BOX.test(lines[j].text)) tick(meter, lines[j++].text.length + 1);
      let pad = Infinity;
      for (let k = i; k < j; k++) pad = Math.min(pad, /^[ \t]*/.exec(lines[k].text)[0].length);
      const parts = [];
      for (let k = i; k < j; k++) {
        if (k > i) parts.push(newline(k - 1));
        parts.push(m.slice(lines[k].s + pad, lines[k].s + lines[k].text.trimEnd().length));
      }
      blocks.push({ kind: 'code', box: true, ...span(i, j - 1), words: Mapped.join(parts) });
      i = j; continue;
    }
    const heading = HEADING.exec(line.text);
    if (heading) {
      const { a, b } = headingWords(line, heading[0].length);
      blocks.push({ kind: 'heading', level: heading[1].length, words: m.slice(line.s + a, line.s + b), ...span(i, i) });
      i++; continue;
    }
    if (RULE.test(line.text)) { blocks.push({ kind: 'rule', ...span(i, i) }); i++; continue; }
    if (tableStart(lines, i)) {
      const aligns = cells(lines[i + 1].text).map(alignOf), rows = [];
      let j = i + 2;
      while (j < n && !blank(lines[j]) && lines[j].text.includes('|')) tick(meter, lines[j++].text.length + 1);
      let end = j;
      // An excerpt's last row may be cut: it stays as words after the table.
      if (partial && end === n && end > i + 2) end--;
      for (let k = i + 2; k < end; k++) rows.push({ cells: cellsOf(words(k, k)), ...span(k, k) });
      blocks.push({ kind: 'table', head: { cells: cellsOf(words(i, i)), ...span(i, i) }, aligns, rows, ...span(i, end - 1) });
      if (end < j) blocks.push({ kind: 'paragraph', words: words(end, end), ...span(end, end) });
      i = j; continue;
    }
    if (ITEM.test(line.text)) {
      const items = [];
      let j = i;
      while (j < n && !blank(lines[j])) {
        const text = lines[j].text, item = ITEM.exec(text);
        tick(meter, text.length + 1);
        if (item) {
          const task = TASK.exec(item[3]), at = lines[j].s + text.length - item[3].length + (task ? task[0].length : 0);
          items.push({ depth: Math.floor(listIndentColumns(item[1]) / 2), marker: item[2], task: task ? (task[1] === ' ' ? 'open' : 'done') : null,
            parts: [m.slice(at, lines[j].e)], ...span(j, j) });
        } else if (/^[ \t]/.test(text) && !startsBlock(lines, j, images)) {
          // A line carried on under an item joins it, without its indent.
          const last = items.at(-1), lead = /^[ \t]*/.exec(text)[0].length;
          last.parts.push(newline(j - 1), m.slice(lines[j].s + lead, lines[j].s + text.trimEnd().length));
          last.end = lines[j].end;
        } else break;
        j++;
      }
      for (const item of items) { item.words = Mapped.join(item.parts); delete item.parts; }
      blocks.push({ kind: 'list', ordered: /\d/.test(items[0].marker), items, ...span(i, j - 1) });
      i = j; continue;
    }
    if (QUOTE.test(line.text)) {
      const parts = [];
      let j = i;
      for (let quote; j < n && (quote = QUOTE.exec(lines[j].text)); j++) {
        tick(meter, lines[j].text.length + 1);
        if (j > i) parts.push(newline(j - 1));
        const content = lines[j].e - quote[1].length;
        quotePrefixes?.push({ start: m.pos(lines[j].s), end: m.at(content) });
        parts.push(m.slice(content, lines[j].e));
      }
      const inner = Mapped.join(parts);
      blocks.push({ kind: 'quote', words: inner, blocks: depth < MAX_QUOTE_DEPTH ? blocksOf(inner, partial && j === n, depth + 1, meter, null, quotePrefixes) : null, ...span(i, j - 1) });
      i = j; continue;
    }
    if (looseStart(lines, i)) {
      // An agent's table: rows of bars of one width, at most one blank line between them.
      const width = looseWidth(lines[i]), at = [i];
      for (let k = nextRow(lines, i, width); k >= 0; k = nextRow(lines, k, width)) { tick(meter, lines[k].text.length + 1); at.push(k); }
      // An excerpt's last row may be cut: it stays as words.
      const cut = partial && at.at(-1) === n - 1 ? at.pop() : -1;
      if (at.length >= 2) {
        const [head, ...rows] = at.map(k => ({ cells: cellsOf(words(k, k)), ...span(k, k) }));
        blocks.push({ kind: 'table', head, aligns: [], rows, ...span(i, at.at(-1)) });
        if (cut >= 0) blocks.push({ kind: 'paragraph', words: words(cut, cut), ...span(cut, cut) });
        i = (cut >= 0 ? cut : at.at(-1)) + 1; continue;
      }
    }
    let j = i + 1;
    while (j < n && !blank(lines[j]) && !startsBlock(lines, j, images)) tick(meter, lines[j++].text.length + 1);
    blocks.push({ kind: 'paragraph', words: words(i, j - 1), ...span(i, j - 1) });
    i = j;
  }
  return blocks;
}

// The blocks of text, in order, each with the span of the text it was read from.
export function parseBlocks(text, { partial = false, meter, images = null, coverFragments = false } = {}) {
  const blocks = blocksOf(Mapped.of(String(text ?? '')), partial, 0, meter, images);
  if (coverFragments) {
    for (const block of blocks) {
      if (block.kind !== 'table') continue;
      for (const row of block.rows) {
        row.fragmentLinks = row.cells.map(cell => {
          if (!cell.text.includes('#')) return [];
          return readInlineSpans(cell, { meter, coverFragments }).flatMap(span => {
            if (span.link?.fragment === undefined) return [];
            return [{ fragment: span.link.fragment, label: cell.text.slice(...span.inner),
              start: cell.at(span.start), end: cell.at(span.end) }];
          });
        });
      }
    }
  }
  return blocks;
}

// Copy projects the selected range onto the authored text, omitting only the
// source markers read as quotes. Parse the source, since a clipped range can
// begin inside prose, a fence or a nested quote.
export function copyPassageText(body, start, end, { replyBasis, agentReply, notebook = false, partial = false } = {}) {
  const headingEnd = notebook ? 0 : replyBasisPresentation(body, { replyBasis, agentReply })?.headingEnd ?? 0;
  const omitted = headingEnd ? [{ start: 0, end: headingEnd }] : [];
  if (body.slice(start, end).includes('>')) {
    const source = Mapped.of(body, notebook).slice(headingEnd);
    blocksOf(source, partial, 0, undefined, null, omitted);
    omitted.sort((a, b) => a.start - b.start);
  }
  const project = (from, to) => {
    const parts = [];
    let at = from;
    for (const { start, end } of omitted) {
      if (start >= to) break;
      if (end <= at) continue;
      if (start > at) parts.push(body.slice(at, start));
      at = Math.min(end, to);
    }
    return parts.join('') + body.slice(at, to);
  };
  return notebook ? detailParts(body, start, end, project).join('') : project(start, end);
}

// ---- Inline: `code`, **bold** and __bold__, *italics* and _italics_,
// ~~struck~~, \-escaped marks, [words](https://…), bare addresses and topics'
// ids (links.mjs). Anything else is words.
//
// A line's words (a paragraph, a heading, a list item, a table cell) are read
// once, from the left, as CommonMark reads inlines: an escape is read first,
// then `code`, then [words](https://…), a bare address (GFM's autolinks) or a
// topic's id, and the runs of *, _ and ~~ that may open or close marks.
// Whether a [ opens a link is known before anything after it is read: one
// pass before the reading matches brackets as CommonMark finds a link's
// words, past escapes and code, which bind tighter, and finds the ] that
// closes each [ and whether (target) follows it. A [ that opens a link is
// read with its words; any other [ and every ] are words. The line's own
// syntax, not the address, says where an address ends: at an escape or code.
// It holds marks and brackets, inside a [ that is words as anywhere else.
// Which runs pair is CommonMark's
// delimiter algorithm ("process emphasis"), with its rules for where a run may
// open and close: left- and right-flanking by Unicode whitespace and
// punctuation (characters.mjs), _ opening or closing nothing inside a word,
// and the rule of three. ~~ is GFM's strikethrough, of exactly two tildes. A
// [named](link)'s words are read again as words of their own, with no link in
// them; links never hold links.
//
// What the reading finds is a set of spans that nest, each a thing that is
// words whole (an escape, code, a link) or a pair of marks around words. Each
// pass moves forward and every search remembers where it stopped, so reading
// is linear in the words' length. What the line holds at its top ({start,
// end, node}, in order) is what a passage may not cut.

// A link's target with its escapes read: \) is ).
const unescaped = target => target.replace(/\\([!-/:-@[-`{-~])/g, '$1');

function readInlineSpans(m, { partial = false, meter, coverFragments = false, coverFragmentControls, keepRejectedLinks = false, labelsOnly = false } = {}) {
  const text = m.text, n = text.length;
  const escapes = k => text[k] === '\\' && isEscapable(text[k + 1]);
  // Each run of backticks, by its length: where code that opens with a run of
  // that length may close.
  const runs = new Map();
  for (let k = 0; k < n; k++) {
    if (text[k] !== '`') continue;
    let len = 1;
    while (text[k + len] === '`') len++;
    if (!runs.has(len)) runs.set(len, []);
    runs.get(len).push(k);
    k += len - 1;
  }
  tick(meter, n);
  // A reader of code's closing runs that remembers where it stopped, for a
  // reading that moves forward: closing(k, len, to) is the first run of
  // exactly len backticks at or after k that ends by to, or -1.
  const closer = () => {
    const seen = new Map();
    return (k, len, to) => {
      const at = runs.get(len);
      if (!at) return -1;
      let r = seen.get(len);
      if (r === undefined) { let lo = 0, hi = at.length; while (lo < hi) { const mid = (lo + hi) >> 1; if (at[mid] < k) lo = mid + 1; else hi = mid; } r = lo; }
      while (r < at.length && at[r] < k) { tick(meter); r++; }
      seen.set(len, r);
      return r < at.length && at[r] + len <= to ? at[r] : -1;
    };
  };
  // closes[q]: where the bracket opened at q closes, with no space between, so
  // a [named](target) keeps the brackets its target holds; -1 when it does not.
  // An escaped bracket is the bracket as written, neither opening nor closing:
  // escapes are read from the left here as the line reads them. The line asks
  // only at a ( straight after a ], which no escape here can hold, so from
  // there on both readings agree.
  // A plain excerpt can end inside a destination. In that mode alone,
  // n means it runs to the cut. Keep the label without inventing a link.
  const cut = partial && labelsOnly ? n : -1;
  const closes = new Int32Array(n + 1).fill(-1);
  const escaped = new Uint8Array(n);
  {
    const open = [];
    for (let k = 0; k < n; k++) {
      if (escapes(k)) { escaped[k + 1] = 1; k++; }
      else if (isSpace(text[k])) open.length = 0;
      else if (text[k] === '(') open.push(k);
      else if (text[k] === ')' && open.length) closes[open.pop()] = k;
    }
    if (cut === n) for (const at of open) closes[at] = cut;
    tick(meter, n);
  }
  // An angle destination may hold spaces and unmatched parentheses. Find its
  // nearest unescaped >, followed immediately by ), without rescanning a long
  // failed destination for every bracket. Line endings and unescaped < or >
  // inside it are boundaries. Ordinary destinations keep the pass above.
  const angleCloses = new Int32Array(n + 1).fill(-1);
  {
    let to = cut;
    for (let k = n - 1; k >= 0; k--) {
      if (escaped[k]) continue;
      if (text[k] === '\n' || text[k] === '\r') to = -1;
      else if (text[k] === '>') to = text[k + 1] === ')' ? k + 1 : k === n - 1 ? cut : -1;
      else if (text[k] === '<') {
        if (k > 0 && text[k - 1] === '(' && !escaped[k - 1]) angleCloses[k - 1] = to;
        to = -1;
      }
    }
    tick(meter, n);
  }
  // named[q]: the [named](link) the [ at q opens, {words: where its words end,
  // end, link}; undefined for a [ that is words. One pass matches brackets as
  // CommonMark does, reading escapes and code: each ] closes the latest open
  // [, which opens a link when (target) follows with an eligible written
  // destination and no link is among its words. Links never hold links, so every [ open
  // around a link is words. A target is read once: what a link's target holds
  // is passed over, and a ] inside a target that is no address closes no [.
  const named = new Array(n);
  // A partial read can stop in the middle of code, a label or its target.
  // Keep earlier IDs eligible, but wait for the rest before linking inside it.
  let certainUntil = n;
  // Spans are indexed by their start in the normalized text.
  const spans = new Array(n);
  {
    const open = [], closing = closer();
    let failedUntil = -1;
    for (let k = 0; k < n; k++) {
      const c = text[k];
      if (escapes(k)) k++;
      else if (c === '`') {
        let len = 1;
        while (text[k + len] === '`') len++;
        const close = closing(k + len, len, n);
        if (partial && close < 0) certainUntil = Math.min(certainUntil, k);
        k = (close >= 0 ? close + len : k + len) - 1;
      } else if (k < failedUntil) continue;
      else if (c === '[') open.push({ at: k, holdsLink: false });
      else if (c === ']' && open.length) {
        const opener = open.pop(), angled = text[k + 2] === '<';
        const u = k > opener.at + 1 && text[k + 1] === '(' ? (angled ? angleCloses[k + 1] : closes[k + 1]) : -1;
        if (u === n && !opener.holdsLink) {
          named[opener.at] = { words: k, end: n, link: null };
          break;
        }
        const target = u > 0 && !opener.holdsLink ? unescaped(text.slice(k + (angled ? 3 : 2), u - (angled ? 1 : 0))) : '';
        // A cover can ask the parser for a heading target. It receives the
        // fragment as data, without giving the ordinary link renderer a URL.
        const fragment = (coverFragments || coverFragmentControls?.has(m.at(opener.at))) && /^#[^\s#\x00-\x1f\x7f]+$/u.test(target);
        const link = fragment ? { fragment: target.slice(1) } : target && writtenLink(target, { meter, localReference: angled });
        // Plain excerpts need the label even for a destination this page cannot open.
        if (link || (labelsOnly && target)) {
          named[opener.at] = { words: k, end: u + 1, link };
          // Those open around it hold it; the ones below the first that already did, too.
          for (let o = open.length - 1; o >= 0 && !open[o].holdsLink; o--) { tick(meter); open[o].holdsLink = true; }
          k = u;
        } else if (u > 0) {
          // A literal field can reserve the whole rejected spelling so that
          // neither a bare URL nor a page name inside it becomes an action.
          if (keepRejectedLinks && !opener.holdsLink) spans[opener.at] = { kind: 'rejected', start: opener.at, end: u + 1 };
          failedUntil = u;
        } else if (partial && (k + 1 === n || text[k + 1] === '(')) {
          certainUntil = Math.min(certainUntil, opener.at);
        }
      }
    }
    if (partial && open.length) certainUntil = Math.min(certainUntil, open[0].at);
    tick(meter, n);
  }
  const addresses = addressStarts(text), last = lastWords(text), ids = bareIds(text, { partial, last });

  // spans[start]: what starts there, {start, end, kind, inner, link}; inner is
  // the part of it drawn as words of their own: a mark's words, a link's.
  const record = span => { spans[span.start] = span; };

  // CommonMark's "process emphasis" over the runs one reading found, in order.
  // A run that finds no opener sets a floor for its kind, so no search reads
  // the same runs twice.
  const pairMarks = list => {
    list.forEach((run, k) => { run.prev = list[k - 1] ?? null; run.next = list[k + 1] ?? null; });
    const unlink = run => { if (run.prev) run.prev.next = run.next; if (run.next) run.next.prev = run.prev; };
    const floors = new Map();
    for (let closer = list[0] ?? null; closer;) {
      tick(meter);
      if (!closer.canClose) { closer = closer.next; continue; }
      const kind = closer.char === '~' ? '~' : `${closer.char}${closer.canOpen ? 1 : 0}${closer.len % 3}`, floor = floors.get(kind) ?? -1;
      let opener = closer.prev;
      // The rule of three: where either run may both open and close, runs
      // whose lengths add to a multiple of three pair only when both lengths are.
      const pairs = run => run.char === closer.char && run.canOpen &&
        !(closer.char !== '~' && (run.canClose || closer.canOpen) && (run.len + closer.len) % 3 === 0 && (run.len % 3 || closer.len % 3));
      while (opener && opener.pos > floor && !pairs(opener)) { tick(meter); opener = opener.prev; }
      if (opener && opener.pos > floor) {
        const width = closer.char === '~' || (opener.count >= 2 && closer.count >= 2) ? 2 : 1;
        opener.count -= width;
        // An opener gives the characters at the end of what is left of its run;
        // a closer, those at the start.
        const start = opener.from + opener.count, end = closer.from + width;
        closer.from = end; closer.count -= width;
        record({ start, end, kind: closer.char === '~' ? 's' : width === 2 ? 'strong' : 'em', inner: [start + width, end - width] });
        // The runs between them pair with nothing now.
        opener.next = closer; closer.prev = opener;
        if (!opener.count) unlink(opener);
        if (!closer.count) { unlink(closer); closer = closer.next; }
      } else {
        floors.set(kind, closer.prev ? closer.prev.pos : -1);
        const next = closer.next;
        if (!closer.canOpen) unlink(closer);
        closer = next;
      }
    }
  };

  // Reads from..to, recording what it finds. links: addresses, ids and
  // [named](link)s are read too, as they are but in a link's own words.
  const read = (from, to, links) => {
    const marks = [], closing = closer();
    let address = 0, nextId = 0, noAddressBefore = 0;
    // What the line reads at k other than words: an escape, code, a run of
    // marks or a [ that opens a link; null for words.
    const syntaxAt = k => {
      const c = text[k];
      if (c === '\\') return escapes(k) ? 'escape' : null;
      if (c === '`') return 'code';
      if (c === '*' || c === '_' || c === '~') return 'mark';
      return c === '[' && named[k] ? 'link' : null;
    };
    // An address runs over what it holds and ends at anything else the line
    // reads: it holds marks, as GFM's addresses do (its end leaves trailing
    // ones out), and brackets, a [ that opens a link among them, as GFM's do.
    const endsAddress = k => {
      const kind = syntaxAt(k);
      return kind === 'escape' || kind === 'code';
    };
    for (let i = from; i < to;) {
      tick(meter);
      const c = text[i], kind = syntaxAt(i);
      if (kind === 'escape') { record({ start: i, end: i + 2, kind: 'escape' }); i += 2; continue; }
      if (kind === 'code') {
        let len = 1;
        while (i + len < to && text[i + len] === '`') len++;
        // A run that no run of its length closes is words.
        const close = closing(i + len, len, to);
        if (close >= 0) { record({ start: i, end: close + len, kind: 'code', inner: [i + len, close] }); i = close + len; } else i += len;
        continue;
      }
      if (kind === 'mark') {
        let len = 1;
        while (i + len < to && text[i + len] === c) len++;
        if (c !== '~' || len === 2) {
          const before = charBefore(text, i), after = charAt(text, i + len);
          const left = !isSpace(after) && (!isPunctuation(after) || isSpace(before) || isPunctuation(before));
          const right = !isSpace(before) && (!isPunctuation(before) || isSpace(after) || isPunctuation(after));
          const canOpen = c === '_' ? left && (!right || isPunctuation(before)) : left;
          const canClose = c === '_' ? right && (!left || isPunctuation(after)) : right;
          if (canOpen || canClose) marks.push({ char: c, pos: i, len, count: len, from: i, canOpen, canClose });
        }
        i += len;
        continue;
      }
      if (kind === 'link') {
        // Its words are read as words of their own, with no link in them.
        const { words, end, link } = named[i];
        read(i + 1, words, false);
        record({ start: i, end, kind: 'link', link, inner: [i + 1, words] });
        i = end;
        continue;
      }
      if (links) {
        while (address < addresses.length && addresses[address] < i) address++;
        if (addresses[address] === i && i >= noAddressBefore) {
          const found = addressAt(text, i, { ends: endsAddress, partial, last, meter });
          if (found) noAddressBefore = found.run;
          if (found?.link) { record({ start: i, end: found.link.end, kind: 'link', link: found.link }); i = found.link.end; continue; }
        }
        while (nextId < ids.length && ids[nextId].start < i) nextId++;
        const id = ids[nextId];
        if (id?.start === i && i >= noAddressBefore && i < certainUntil) { record({ start: i, end: id.end, kind: 'link', link: id }); i = id.end; continue; }
      }
      i++;
    }
    pairMarks(marks);
  };
  read(0, n, true);
  return spans;
}

// Automatically named destinations in prose, excluding code and the words
// and destinations of links the author explicitly named.
export function automaticLinks(text, { partial = false } = {}) {
  return readInlineSpans(Mapped.of(text), { partial })
    .filter(span => span?.link && !span.inner).map(span => span.link);
}

// A literal excerpt (for example the original message above a reply)
// keeps its marks. Only link IDs that the formatted card would read.
export function proseIdOffsets(text, { partial = false } = {}) {
  const offsets = new Map(), cut = partial ? text.trimEnd().length : Infinity;
  const take = words => {
    for (const span of readInlineSpans(words, { partial: words.end() >= cut })) {
      if (span?.link?.bare) offsets.set(words.pos(span.start), words.at(span.end));
    }
  };
  const visit = blocks => {
    for (const block of blocks) {
      if (block.kind === 'code') continue;
      if (block.blocks) visit(block.blocks);
      else if (block.kind === 'list') block.items.forEach(item => take(item.words));
      else if (block.kind === 'table') {
        for (const row of [block.head, ...block.rows]) row.cells.forEach(take);
      } else if (block.words) take(block.words);
    }
  };
  visit(parseBlocks(text, { partial }));
  return offsets;
}

// Let the editor verify a proposed delimiter or find the exact end of a
// named label using the same escape, nesting and destination rules as readLine.
export function inlineSpanAt(text, offset) {
  return readInlineSpans(Mapped.of(text))[offset];
}

function readLine(m, { doc = globalThis.document, partial = false, meter, spans = null, linkLabelRanges = false,
  coverFragmentControls, renderLink = linkNode } = {}) {
  const text = m.text, n = text.length;
  spans ??= readInlineSpans(m, { partial, meter, coverFragmentControls });
  const element = (tag, className, start, end) => { const node = doc.createElement(tag); if (className) node.className = className; return placed(node, { start: m.at(start), end: m.at(end) }); };
  const textNode = words => placed(doc.createTextNode(words.text), { words });
  const unplaced = node => { SOURCE.delete(node); for (const child of node.childNodes ?? []) unplaced(child); return node; };
  // Code's words as CommonMark gives them: line ends as spaces, and one space
  // off each end when both have one and it is not all spaces.
  const codeWords = ([a, b]) => {
    const words = text.slice(a, b).replace(/\n/g, ' ');
    if (words.length >= 2 && words[0] === ' ' && words.at(-1) === ' ' && /[^ ]/.test(words)) { a++; b--; }
    const kept = m.slice(a, b);
    return new Mapped(kept.text.replace(/\n/g, ' '), kept.runs, kept.left);
  };
  // What from..to holds at its top, in order, each with its node.
  const held = (from, to) => {
    const items = [];
    for (let i = from; i < to;) {
      tick(meter);
      const span = spans[i];
      if (span && span.end <= to) { items.push({ start: i, end: span.end, node: nodeOf(span) }); i = span.end; } else i++;
    }
    return items;
  };
  // The nodes for from..to, given what it holds at its top.
  const draw = (items, from, to) => {
    const nodes = [];
    let at = from;
    for (const { start, end, node } of items) { if (start > at) nodes.push(textNode(m.slice(at, start))); nodes.push(node); at = end; }
    if (to > at) nodes.push(textNode(m.slice(at, to)));
    return nodes;
  };
  const words = ([a, b]) => draw(held(a, b), a, b);
  const TAGS = { em: 'em', strong: 'strong', s: 's' };
  function nodeOf({ start, end, kind, inner, link }) {
    if (kind === 'escape') return placed(doc.createTextNode(text[start + 1]), { words: new Mapped(text[start + 1], [[0, m.pos(start + 1)]], m.at(start)) });
    if (kind === 'code') { const node = element('code', 'md-code', start, end); node.append(textNode(codeWords(inner))); return node; }
    if (kind in TAGS) { const node = element(TAGS[kind], '', start, end); for (const child of words(inner)) node.append(child); return node; }
    if (!inner) return renderLink(doc, text.slice(start, end), link, (node, previous) => {
      // A card can acquire a heading offset between drawing and resolution.
      const old = SOURCE.get(previous);
      if (node.nodeType === 3) {
        const words = old?.link ? new Mapped(node.data, [[0, old.start]], old.start) : m.slice(start, end);
        return placed(node, { words, bareId: link.bare });
      }
      return placed(node, { start: old?.words?.left ?? old?.start ?? m.at(start), end: old?.words?.end() ?? old?.end ?? m.at(end), link: true,
        ...(link.href && link.route?.kind !== 'topic' && { splitLink: link }) });
    });
    // A [named](link) shows other words than the message's, so it is quoted
    // whole (atomic), and what is drawn inside it maps to it.
    const placeLink = node => placed(node, { start: m.at(start), end: m.at(end), link: true, atomic: true,
      ...(link.fragment === undefined && { splitLink: link }) });
    const a = link.fragment === undefined ? renderLink(doc, text.slice(...inner), link, placeLink)
      : placeLink(coverFragmentControls.get(m.at(start)));
    a.textContent = '';
    const mappedLabel = typeof linkLabelRanges === 'function'
      ? linkLabelRanges(m.pos(inner[0]), m.at(inner[1])) : linkLabelRanges;
    for (const child of words(inner)) a.append(mappedLabel ? child : unplaced(child));
    return a;
  }
  return { items: held(0, n), draw };
}

export function inlineNodes(input, options = {}) {
  const m = input instanceof Mapped ? input : Mapped.of(String(input ?? ''));
  const line = readLine(m, options);
  return line.draw(line.items, 0, m.text.length);
}

// Parse normalized lines, then map both the container and the displayed
// payload back to the original source. Literal titles keep the marks.
function askFence(doc, words, block, showMarkers = false) {
  const shown = showMarkers ? words.slice(block.start, block.end) : words.slice(block.words.left, block.words.end());
  return blockNode({ ...block, start: words.at(block.start), end: words.at(block.end), words: shown },
    doc, false, undefined, () => block);
}

// Compact questions keep their inline presentation (including For you link
// pills). Only fences use the block renderer. Parse normalized offsets so
// the surrounding prose can be sliced without losing the original CRLF map.
export function askNodes(text, options) {
  if (!/^ {0,3}(?:`{3}|~{3})/m.test(text)) return inlineNodes(text, options);
  const words = Mapped.of(text), nodes = [];
  let at = 0;
  for (const block of parseBlocks(words.text, { partial: options.partialFences ?? options.partial })) {
    // A projected question can be just the opener of the full message.
    if (!block.fenced || !block.words.text) continue;
    let end = block.start;
    // The block already supplies line breaks. Keep one before it for
    // sentence splitting, without doubling the vertical space in previews.
    while (end > at + 1 && words.text.slice(end - 2, end) === '\n\n') end--;
    if (at < end) nodes.push(...inlineNodes(words.slice(at, end), { ...options, partial: false }));
    nodes.push(askFence(options.doc, words, block));
    at = block.end;
    while (words.text[at] === '\n') at++;
  }
  if (at < words.text.length) nodes.push(...inlineNodes(words.slice(at), options));
  return nodes;
}

// Draw only the distinct navigable links a compact list can show. Parsing
// the full body finds links after an excerpt without ever drawing its prose.
export function inlineLinkNodes(input, { limit, ...options }) {
  const words = Mapped.of(String(input ?? ''));
  const seen = new Set(), nodes = [];
  for (const span of readInlineSpans(words)) {
    const link = span?.link;
    if (!link?.href || link.bare || seen.has(link.href)) continue;
    for (const node of inlineNodes(words.slice(span.start, span.end), options)) nodes.push(node);
    seen.add(link.href);
    if (seen.size >= limit) break;
  }
  return nodes;
}

// Code displays each newline as one space. Preserve all other whitespace
// and literal @names there before a caller processes individual prose lines.
function joinInlineCodeLines(text) {
  if (!text.includes('\n') || !text.includes('`')) return text;
  const source = Mapped.of(text);
  const chars = source.text.split('');
  for (const span of readInlineSpans(source)) if (span?.kind === 'code') {
    for (let i = span.start; i < span.end; i++) if (chars[i] === '\n') chars[i] = ' ';
  }
  return chars.join('');
}

// Use the same complete source block for the card's emphasis and its
// decision to omit a redundant choice heading. Offsets include reply context.
const leadingAddresses = /^\s*(?:@[\p{L}\p{N}_.-]+[,:]?(?:\s+|$))+/u;
export function matchingAskBlock(ask, row) {
  if (!row?.text || !ask?.body) return null;
  const body = replyWords(ask.body, ask.reply_basis, ask.author_kind === 'agent' && Boolean(ask.reply_to));
  const offset = ask.body.length - body.length;
  const range = block => ({ start: offset + block.start, end: offset + block.end });
  const prompt = row.text.trim();
  const partial = ask.preview === true;
  if (!partial && body.trim() === prompt) return { start: offset, end: ask.body.length };
  // Never discard a destination only the heading supplies, even when
  // the label matches the body's words.
  const question = withoutInlineEmphasis(prompt);
  const matches = words => withoutInlineEmphasis(words) === question ||
    words.includes('](') && withoutInlineEmphasis(words, { linkLabels: true }) === question;
  // aim_next.cli._ask_wait_text joins adjacent lines, even a heading
  // and its details. Only the first block needs emphasis in that case.
  const lines = [];
  let first, from, to, end = 0;
  const finishParagraph = () => {
    let match = null;
    if (lines.length && matches(lines.join(' '))) {
      match = first.kind === 'heading' ? range(first)
        : { start: offset + first.words.at(from), end: offset + first.words.at(to) };
    }
    lines.length = 0;
    return match;
  };
  for (const block of parseBlocks(body, { partial })) {
    if (block.kind !== 'paragraph' && block.kind !== 'heading') continue;
    if (!/^\r?\n$/.test(body.slice(end, block.start))) {
      const match = finishParagraph();
      if (match) return match;
    }
    // The last line can be cut even when the visible prefix matches.
    if (partial && block.end === body.length) return null;
    end = block.end;
    const raw = body.slice(block.start, end).trim();
    if (matches(block.words.text.trim()) || block.kind === 'heading' && matches(raw)) return range(block);
    // An address-only line splits CLI paragraphs inside one Markdown
    // paragraph. Save the bounds in the same CRLF-normalized words that
    // we draw. Joining a code newline replaces one character with one space.
    let at = 0;
    const source = block.kind === 'heading' ? raw : block.words.text;
    for (const line of joinInlineCodeLines(source).split('\n')) {
      const trimmed = line.trimEnd();
      const words = trimmed.trimStart().replace(leadingAddresses, '');
      if (words && !words.startsWith('>')) {
        if (!lines.length) {
          first = block;
          from = at + trimmed.length - words.length;
        }
        if (block === first) to = at + trimmed.length;
        lines.push(words);
      } else {
        const match = finishParagraph();
        if (match) return match;
      }
      at += line.length + 1;
    }
  }
  return finishParagraph();
}

// The reply classifier keeps links verbatim. A card's accessible question
// can use the labels of accepted links. Code stays literal in either case.
export function withoutInlineEmphasis(text, { linkLabels = false } = {}) {
  if (!/[*_]/u.test(text) && !(linkLabels && text?.includes(']('))) return text;
  const source = Mapped.of(text);
  if (!/^ {0,3}(?:`{3}|~{3})/m.test(text)) return stripInlineMarks(source, true, linkLabels);
  // Tilde fences may contain literal emphasis delimiters. Leave the entire
  // fenced region intact so the title and its Copy control agree.
  let at = 0, result = '';
  for (const block of parseBlocks(source.text)) if (block.fenced) {
    result += stripInlineMarks(source.slice(at, block.start), true, linkLabels) + source.text.slice(block.start, block.end);
    at = block.end;
  }
  return result + stripInlineMarks(source.slice(at), true, linkLabels);
}

// Drop paired delimiters, never the literal marks inside code or bare URLs.
// Work from the same spans as the renderer without building interactive nodes.
export function inlineWords(input, { partial = false } = {}) {
  return stripInlineMarks(input instanceof Mapped ? input : Mapped.of(String(input ?? '')), false, false, partial);
}

function inlineMarks(source, spans, emphasisOnly, linkLabels = false) {
  const marks = new Uint8Array(source.text.length);
  for (const span of spans) {
    if (!span || (emphasisOnly && span.kind !== 'em' && span.kind !== 'strong' && !(linkLabels && span.inner && span.link?.href))) continue;
    if (span.kind === 'escape') marks[span.start] = 1;
    if (!span.inner) continue;
    marks.fill(1, span.start, span.inner[0]);
    marks.fill(1, span.inner[1], span.end);
  }
  return marks;
}

function stripInlineMarks(source, emphasisOnly, linkLabels = false, partial = false) {
  const marks = inlineMarks(source, readInlineSpans(source, { labelsOnly: !emphasisOnly, partial }), emphasisOnly, linkLabels);
  return source.text.split('').filter((_, index) => !marks[index]).join('');
}

// Map a phrase in inlineWords (trimmed, with whitespace folded) back to
// the Markdown. Keep surrounding marks and take fully selected pairs with
// their contents, including a marked first or last word of the phrase.
export function inlineWordRange(text, from, to) {
  const source = Mapped.of(text);
  const spans = readInlineSpans(source, { labelsOnly: true });
  const marks = inlineMarks(source, spans, false);
  let start, end, length = 0, space = false;
  for (let i = 0; i < source.text.length; i++) {
    if (marks[i]) continue;
    if (/\s/u.test(source.text[i])) {
      space = length > 0;
      continue;
    }
    if (space) length++;
    space = false;
    if (length === from) start = i;
    if (++length === to) { end = i + 1; break; }
  }
  if (start === undefined || end === undefined) return null;
  for (let i = end - 1; i >= 0; i--) {
    const span = spans[i];
    if (span?.kind === 'escape' && start === i + 1) start = i;
    if (!span?.inner || span.inner[0] < start || span.inner[1] > end) continue;
    start = Math.min(start, span.start);
    end = Math.max(end, span.end);
  }
  return [source.at(start), source.at(end)];
}

export function firstSentenceEnd(text) {
  const ending = /[.!?]["'”’»›)\]}]*(?=\s|$)/u.exec(text);
  return ending ? ending.index + ending[0].length : null;
}

// Keep the source maps on either side of a sentence boundary.
export function splitInlineSentence(doc, nodes, options) {
  const boundary = firstSentenceEnd(nodes.map(displayedInline).join(''));
  return boundary === null ? [nodes, []] : splitInlineAt(doc, nodes, boundary, options);
}

const displayedInline = node => node.textContent || node.text || '';

export function splitInlineAt(doc, nodes, boundary, options = {}) {
  const { keepLinkInTail = false, splitLinks = false } = options;
  const before = [], after = [];
  for (const node of nodes) {
    const length = displayedInline(node).length;
    const span = SOURCE.get(node);
    const link = splitLinks && span?.splitLink;
    if (boundary <= 0) after.push(node);
    else if (boundary >= length) before.push(node);
    // A sentence boundary within code must not split its clipboard payload.
    else if (node.tagName === 'CODE' || node.classList?.contains?.('md-fence') ||
        !link && (node.tagName === 'A' || keepLinkInTail && span?.link))
      (keepLinkInTail ? after : before).push(node);
    else if (node.nodeType === 3) {
      const slice = (start, end) => sliceFormattedText(doc, node, start, end) ??
        doc.createTextNode(node.data.slice(start, end));
      before.push(slice(0, boundary));
      after.push(slice(boundary, length));
    } else {
      const [lead, rest] = splitInlineAt(doc, [...(node.childNodes ?? node.children)], boundary, options);
      if (!rest.length) before.push(node);
      else if (!lead.length) after.push(node);
      else {
        const continuation = link ? linkNode(doc, '', link) : doc.createElement(node.tagName.toLowerCase());
        continuation.className = node.className;
        node.replaceChildren(...lead);
        continuation.append(...rest);
        if (link && span.atomic) {
          // Both drawn parts still quote the author's one Markdown link.
          before.push(node);
          after.push(placed(continuation, span));
        } else if (span) {
          const end = link ? span.start + boundary : endOf(lead.at(-1));
          before.push(placed(node, { ...span, end }));
          after.push(placed(continuation, { ...span, start: end }));
        } else {
          before.push(node);
          after.push(continuation);
        }
      }
    }
    boundary -= length;
  }
  return [before, after];
}

// Literal fields keep every character outside the links they accept (by
// default, authored links). Reuse the same bracket/code/escape reader without
// enabling unrelated formatting.
export function literalLinkNodes(input, { includeLink = link => link.written, rejectedLink, ...options } = {}) {
  const text = String(input ?? ''), m = Mapped.of(text), doc = options.doc ?? globalThis.document;
  const spans = readInlineSpans(m, { ...options, keepRejectedLinks: Boolean(rejectedLink) }), nodes = [];
  // Span offsets refer to normalized text. Keep the original CRLFs in literal
  // gaps, the tail and any rejected destination that the caller keeps intact.
  let at = 0;
  for (const span of spans) {
    if (!span || span.start < at) continue;
    const show = span.kind === 'link' && includeLink(span.link);
    const rejected = rejectedLink && (span.kind === 'rejected' || span.link?.written);
    if (!show && !rejected) continue;
    if (span.start > at) nodes.push(doc.createTextNode(text.slice(m.at(at), m.at(span.start))));
    if (show) nodes.push(...inlineNodes(m.slice(span.start, span.end), options));
    else nodes.push(rejectedLink(text.slice(m.at(span.start), m.at(span.end))));
    at = span.end;
  }
  if (at < m.text.length || !nodes.length) nodes.push(doc.createTextNode(text.slice(m.at(at))));
  return nodes;
}

// Sentence reading shared by the light and display rules. No nodes or source
// characters are changed here. Inline spans at the top protect all nested marks.
function paragraphReading(block, { partial = false, meter } = {}) {
  const text = block.words.text, spans = readInlineSpans(block.words, { partial, meter });
  const items = [];
  for (let i = 0; i < text.length;) {
    const span = spans[i];
    if (span) { items.push(span); i = span.end; } else i++;
  }
  const segments = typeof Intl.Segmenter === 'function'
    ? new Intl.Segmenter(undefined, { granularity: 'sentence' }).segment(text)
    : [...text.matchAll(/[^\n]+(?:\n+|$)|\n+/g)].map(match => ({ segment: match[0], index: match.index }));
  const passages = [];
  let item = 0;
  for (const { segment, index } of segments) {
    tick(meter, segment.length);
    while (item < items.length && items[item].end <= index) item++;
    const last = passages.at(-1), to = index + segment.length;
    if (last && item < items.length && items[item].start < index) last.to = to;
    else passages.push({ from: index, to });
  }
  return { ...block, passages, inlineSpans: spans, protectedSpans: items };
}

function displayBlocks(blocks, enabled, options = {}) {
  if (!enabled?.length) return blocks;
  return applyTextDisplayRules(blocks.map((block, index) => {
    const partial = options.partial && index === blocks.length - 1;
    if (block.kind === 'paragraph') return paragraphReading(block, { ...options, partial });
    if (block.kind === 'list') return { ...block, items: block.items.map((item, k) =>
      paragraphReading(item, { ...options, partial: partial && k === block.items.length - 1 })) };
    return block;
  }), enabled);
}

// ---- Nodes

function el(doc, tag, className, children = [], span = null) {
  const node = doc.createElement(tag);
  if (className) node.className = className;
  for (const child of children) node.append(child);
  return span ? placed(node, span) : node;
}

// A box that scrolls sideways fades at each edge with more beyond it, so a
// phone, which hides scrollbars, shows that a table goes on. It is repainted
// when the box scrolls and when it or what it holds changes size.
let sizes = null;
const firstEdges = new WeakSet();
export function paintEdges(box) {
  measureEdges(box)();
}
function measureEdges(box) {
  const more = box.scrollWidth - box.clientWidth;
  const left = box.scrollLeft;
  return () => {
    box.classList.toggle('md-more-left', more > 1 && left > 1);
    box.classList.toggle('md-more-right', more > 1 && left < more - 1);
  };
}
export function edgeFades(box, held) {
  box.addEventListener('scroll', () => paintEdges(box), { passive: true });
  if (typeof globalThis.ResizeObserver !== 'function') return;
  sizes ??= new globalThis.ResizeObserver(entries => {
    const boxes = new Set();
    for (const { target } of entries) {
      if (!target.isConnected) { sizes.unobserve(target); continue; }
      const wrap = target.classList.contains('md-scrolls') ? target : target.parentNode;
      if (!firstEdges.has(wrap)) boxes.add(wrap);
    }
    for (const paint of Array.from(boxes, measureEdges)) paint();
  });
  box.classList.add('md-scrolls');
  // Read new tables alongside Copy and card clips, before other observers
  // write their styles. The persistent observer owns subsequent resizes.
  const win = box.ownerDocument?.defaultView;
  if (win?.requestAnimationFrame) {
    firstEdges.add(box);
    onLayout(win, () => {
      const paint = box.isConnected && measureEdges(box);
      return () => { firstEdges.delete(box); if (paint) paint(); };
    });
  }
  sizes.observe(box);
  if (held) sizes.observe(held);
}

const MARKS = { open: '☐', done: '☑' };

// Paint may join display-only paragraph breaks, but never an authored break.
// This marker changes no words, source positions, layout or passage boundary.
function sentencePart(node, block) {
  if (block.sentenceParagraph) node.dataset.sentenceParagraph = block.paragraphEnd === false ? 'more' : 'end';
  return node;
}

// One block as nodes. Inside a card (a button), every block is a span shown
// as a block, but for a table, which needs its own elements. cut: the block
// ends an excerpt, so its last words may be cut.
function blockNode(block, doc, cut, meter, copyFences = false, html = false, linkLabelRanges = false) {
  const renderLink = copyFences === 'feed' ? cardLinkNode : linkNode;
  const inline = (words, last = cut) => inlineNodes(words, { doc, partial: last, meter, linkLabelRanges, renderLink });
  const span = { start: block.start, end: block.end };
  if (block.kind === 'heading') return el(doc, 'span', `md-block md-heading md-h${Math.min(block.level, 4)}`, inline(block.words), span);
  if (block.kind === 'rule') return el(doc, 'span', 'md-block md-rule', [], span);
  if (block.kind === 'code') {
    if (html && block.html) {
      const start = html.source.lastIndexOf('\n', block.start - 1) + 1;
      return placed(interactiveHTML(block.lang ? block.words.text : '', doc, html.source.slice(start, block.end)), span);
    }
    const code = el(doc, 'span', block.box ? 'md-block md-pre md-box' : 'md-block md-pre', [], span);
    if (block.lang) code.dataset.lang = block.lang;
    if (block.words.text) code.append(placed(doc.createTextNode(block.words.text), { words: block.words }));
    if (block.box) edgeFades(code);
    if (!copyFences || !block.fenced) return code;
    const wrap = el(doc, 'span', 'md-block md-fence', [code], span);
    // A folded preview can supply the original fence at this source offset.
    // Only the displayed words participate in selection and quote mapping.
    const source = typeof copyFences === 'function' ? copyFences(block) : block;
    if (!source?.complete) {
      const cue = el(doc, 'span', 'fence-copy-unavailable');
      cue.setAttribute('role', 'note');
      cue.setAttribute('aria-label', 'Open message to copy');
      wrap.append(placed(cue, { start: span.end, end: span.end }));
    } else if (copyFences !== 'designed') addFenceCopy(doc, wrap, source.words.text, copyFences === 'feed');
    return wrap;
  }
  if (block.kind === 'quote') {
    const inner = block.blocks ? block.blocks.map((b, k) => blockNode(b, doc, cut && k === block.blocks.length - 1, meter, copyFences, html, linkLabelRanges)) : inline(block.words);
    return el(doc, 'span', 'md-block md-quote', inner, span);
  }
  if (block.kind === 'list') {
    return el(doc, 'span', 'md-block md-list', block.items.map((item, n) => {
      const glyph = item.task ? MARKS[item.task] : /\d/.test(item.marker) ? item.marker : '•';
      const marker = el(doc, 'span', 'md-marker', [placed(doc.createTextNode(glyph), { start: item.start, end: item.words.left })], { start: item.start, end: item.words.left });
      const last = cut && n === block.items.length - 1;
      const content = item.paragraphs ? item.paragraphs.map((part, k) =>
        sentencePart(el(doc, 'span', 'sentence-paragraph', inline(part.words, last && k === item.paragraphs.length - 1), { start: part.start, end: part.end }), part))
        : inline(item.words, last);
      const words = el(doc, 'span', 'md-item-words', content, { start: item.words.left, end: item.words.end() });
      const row = el(doc, 'span', `md-item${item.task ? ' md-task' : ''}${item.task === 'done' ? ' md-done' : ''}`, [marker, words], { start: item.start, end: item.end });
      // A task mark hides its number in the page, but rich copy still uses it.
      if (item.task && /\d/.test(item.marker)) row.dataset.mdNumber = item.marker;
      row.style.setProperty('--md-depth', String(Math.min(item.depth, 6)));
      return row;
    }), span);
  }
  if (block.kind === 'table') return tableNode(block, doc, meter, true, linkLabelRanges, renderLink);
  let children;
  if (block.askQuestion) {
    // Split the mapped source before formatting so links and code keep
    // their original offsets. The address stays at normal body weight.
    // Display rules can split the paragraph into several mapped sentences.
    // Intersect the source range with this fragment before reading its links.
    const { start, end } = block.askQuestion;
    const to = end < block.end ? block.words.indexAt(end) : block.words.text.length;
    // An @name on a continuation belongs to the question.
    const address = start === block.start ? leadingAddresses.exec(block.words.text)?.[0].length ?? 0 : 0;
    const prefix = Math.min(to, start > block.start ? block.words.indexAt(start) : address);
    const question = block.words.slice(prefix, to);
    children = prefix ? inline(block.words.slice(0, prefix), false) : [];
    const words = inline(question, cut && to === block.words.text.length);
    if (words.length === 1 && words[0].tagName === 'STRONG') children.push(words[0]);
    else if (words.length) children.push(el(doc, 'strong', 'ask-body-question', words, { start: question.left, end: question.end() }));
    if (to < block.words.text.length) children.push(...inline(block.words.slice(to)));
  } else children = inline(block.words);
  return sentencePart(el(doc, 'span', 'md-block md-p', children, span), block);
}

export function tableSourceSpan(node) { return SOURCE.get(node); }
export function listItemSourceSpan(node) { return SOURCE.get(node); }

export function inheritSourceSpan(node, source, through = source) {
  const span = SOURCE.get(source);
  return placed(node, source === through ? span : { start: span.start, end: SOURCE.get(through).end });
}

export function replaceListMarker(doc, marker, glyph) {
  marker.replaceChildren(placed(doc.createTextNode(glyph), SOURCE.get(marker)));
}

// A table scrolls inside its own box, so a wide one never widens the card or the page.
// A row draws the cells it was written with, and a row with fewer than the
// widest one cell more, empty, across the rest: what a table draws grows with
// what was written, never with its rows times its columns.
function tableNode(block, doc, meter, scrolling = true, linkLabelRanges = false, renderLink = linkNode) {
  const width = block.rows.reduce((most, row) => Math.max(most, row.cells.length), block.head.cells.length);
  const cell = (tag, line, n) => {
    const words = line.cells[n];
    // Each cell's words keep their width up to a measure, so a wide table scrolls rather than crushing to a word a line.
    const cellSpan = words ? { start: words.left, end: words.end() } : { start: line.end, end: line.end };
    const node = el(doc, tag, '', [el(doc, 'span', 'md-cell', words ? inlineNodes(words, { doc, meter, linkLabelRanges, renderLink }) : [], cellSpan)], cellSpan);
    if (block.aligns[n]) node.style.textAlign = block.aligns[n];
    return node;
  };
  const tr = (tag, line) => {
    const cells = line.cells.map((_, n) => cell(tag, line, n)), written = cells.length;
    if (written < width) { const rest = cell(tag, line, written); rest.colSpan = width - written; cells.push(rest); }
    tick(meter, cells.length);
    return el(doc, 'tr', '', cells, { start: line.start, end: line.end });
  };
  // An all-empty heading carries the column count without a visible band.
  const bands = [];
  if (block.head.cells.some(cell => cell.text)) {
    bands.push(el(doc, 'thead', '', [tr('th', block.head)], { start: block.head.start, end: block.head.end }));
  }
  bands.push(el(doc, 'tbody', '', block.rows.map(line => tr('td', line)),
    block.rows.length ? { start: block.rows[0].start, end: block.rows.at(-1).end } : null));
  const table = el(doc, 'table', 'md-table', bands, { start: block.start, end: block.end });
  if (!scrolling) return table;
  const wrap = el(doc, 'span', 'md-block md-table-wrap', [table], { start: block.start, end: block.end });
  edgeFades(wrap, table);
  return wrap;
}

export function clipboardList(items, doc) {
  const root = doc.createDocumentFragment(), entered = [];
  const firstDepth = items.reduce((depth, item) => Math.min(depth, item.depth), items[0]?.depth ?? 0);
  for (const { depth, marker, contents, task } of items) {
    const level = Math.min(depth - firstDepth, entered.length);
    entered.length = Math.min(entered.length, level + 1);
    const number = /^(\d+)/.exec(marker);
    const tag = number ? 'ol' : 'ul';
    let parent = entered[level];
    if (parent?.localName !== tag) {
      parent = entered[level] = doc.createElement(tag);
      if (number && Number(number[1]) !== 1) parent.start = Number(number[1]);
      (entered[level - 1]?.lastElementChild ?? root).append(parent);
    }
    const row = doc.createElement('li');
    if (task) row.append(task + ' ');
    if (number && parent.lastElementChild) row.value = Number(number[1]);
    row.append(...contents);
    parent.append(row);
  }
  return root;
}

// Card blocks use spans so they can live inside the card's button. A paste
// needs semantic elements because the destination does not have card CSS.
export function clipboardNodes(text, { doc = globalThis.document, displayRules = [] } = {}) {
  const inline = words => inlineNodes(words, { doc });
  const node = (tag, ...contents) => {
    const element = doc.createElement(tag);
    element.append(...contents);
    return element;
  };
  const render = block => {
    if (block.kind === 'heading') return node(`h${block.level}`, ...inline(block.words));
    if (block.kind === 'rule') return node('hr');
    if (block.kind === 'code') return node('pre', node('code', block.words.text));
    if (block.kind === 'quote') return node('blockquote', ...(block.blocks ? block.blocks.map(render) : inline(block.words)));
    if (block.kind === 'list') return clipboardList(block.items.map(item => ({
      depth: item.depth,
      marker: item.marker,
      contents: item.paragraphs ? item.paragraphs.map(part => node('p', ...inline(part.words))) : inline(item.words),
      task: MARKS[item.task],
    })), doc);
    if (block.kind === 'table') return tableNode(block, doc, undefined, false);
    return node('p', ...inline(block.words));
  };
  const blocks = displayBlocks(parseBlocks(text), displayRules, {});
  return blocks.length ? blocks.map(render) : wordNodes(text, { doc });
}

// text as nodes for a card or any other place that shows a message's words.
export function markSourceDecoration(node, offset = 0) {
  return placed(node, { start: offset, end: offset, decoration: true });
}

function basisMark(presentation, doc) {
  const mark = replyBasisMark(presentation, doc);
  const decorate = node => { markSourceDecoration(node); for (const child of node.childNodes ?? []) decorate(child); };
  decorate(mark); return mark;
}

export function formatNodes(text, { doc = globalThis.document, partial = false, meter, copyFences = false, displayRules = [], interactiveHTML: html = false, replyBasis, agentReply = false, linkLabelRanges = false, askBlock, notebook = false, images = null } = {}) {
  const basis = notebook ? null : replyBasisPresentation(text, { replyBasis, agentReply });
  const words = Mapped.of(String(text ?? ''), notebook);
  const parsed = blocksOf(basis?.headingEnd ? words.slice(basis.headingEnd) : words, partial, 0, meter, images);
  const blocks = displayBlocks(parsed, displayRules, { partial, meter });
  if (!blocks.length) return notebook ? [] : wordNodes(String(text ?? ''), { doc, partial });
  const nodes = blocks.map((block, n) => {
    if (block.kind === 'image')
      return el(doc, 'span', 'md-block md-image', [images.node(block.image, doc)], { start: block.start, end: block.end });
    if (askBlock && block.kind === 'paragraph' && block.start < askBlock.end && block.end > askBlock.start)
      block = { ...block, askQuestion: askBlock };
    return blockNode(block, doc, partial && n === blocks.length - 1, meter, copyFences, html ? { source: String(text ?? '') } : false, linkLabelRanges);
  });
  return basis ? [basisMark(basis, doc), ...nodes] : nodes;
}

function designedRanges(ranges) {
  const first = start => {
    let lo = 0, hi = ranges.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (ranges[mid][1] <= start) lo = mid + 1; else hi = mid;
    }
    return lo;
  };
  const overlaps = (start, end) => start < end && (ranges[first(start)]?.[0] ?? Infinity) < end;
  return { first, overlaps };
}

function designWords(doc, ranges) {
  const { first, overlaps } = designedRanges(ranges);
  const edge = (node, end) => {
    const span = SOURCE.get(node);
    return span?.words
      ? end ? span.words.end() : span.words.left
      : end ? span?.end : span?.start;
  };
  const trim = node => {
    if (!ranges.length) return [node];
    const span = SOURCE.get(node), words = span?.words;
    if (node.nodeType === 3 && words) {
      if (!overlaps(words.pos(0), words.end())) return [node];
      const parts = [];
      const keep = (from, to) => {
        if (to <= from) return;
        const part = words.slice(from, to);
        part.left = words.pos(from);
        parts.push(placed(doc.createTextNode(part.text), { words: part }));
      };
      let from = 0;
      for (let i = first(words.pos(0)); i < ranges.length && ranges[i][0] < words.end(); i++) {
        const [start, end] = ranges[i];
        keep(from, words.indexAt(start));
        from = words.indexAt(end);
      }
      keep(from, words.text.length);
      return parts;
    }
    const children = [...node.childNodes];
    if (!children.length) return [node];
    const kept = children.flatMap(trim);
    if (!kept.length) return [];
    if (kept.length !== children.length || kept.some((child, i) => child !== children[i])) node.replaceChildren(...kept);
    const start = edge(kept[0], false), end = edge(kept.at(-1), true);
    // Keep paired delimiters only when their edges can reach the visible text.
    if (span && start !== undefined && end !== undefined &&
        (overlaps(span.start, start) || overlaps(end, span.end))) placed(node, { ...span, start, end });
    return [node];
  };
  return { trim, edge, overlaps };
}

// Formatting marks are not words. Find punctuation stranded at the start of
// the rendered line after a name was concealed, using the remaining source map.
function designLeadingPunctuation(nodes, source, concealed) {
  const ranges = [];
  let line = -1, lineEnd = -1, leading = true, removed = false;
  const beginLine = position => {
    if (line >= 0 && position <= lineEnd) return;
    line = position > 0 ? source.lastIndexOf('\n', position - 1) + 1 : 0;
    const next = source.indexOf('\n', position);
    lineEnd = next === -1 ? source.length : next;
    leading = true;
    removed = false;
  };
  const keepOut = position => {
    const last = ranges.at(-1);
    if (last?.[1] === position) last[1]++;
    else ranges.push([position, position + 1]);
  };
  for (const host of nodes) {
    const texts = host.nodeType === 3 ? [host] : textsIn(host);
    for (const text of texts) {
      const span = SOURCE.get(text), words = span?.words;
      if (!words) {
        // Unmapped link labels still count as visible words before a name.
        const position = !span && text.data.trim() ? sourcePosition(text, 0, false, false) : null;
        if (position !== null) {
          beginLine(position);
          leading = false;
        }
        continue;
      }
      for (let i = 0; i < words.text.length; i++) {
        const position = words.pos(i), char = words.text[i];
        beginLine(position);
        if (!leading || char === '\n' || char === '\r') continue;
        if (/\s/u.test(char)) {
          if (removed) keepOut(position);
        } else if ((char === ',' || char === ':') && concealed(line, position)) {
          keepOut(position);
          removed = true;
        } else leading = false;
      }
    }
  }
  return ranges;
}

// Only a standalone top-level link in authored prose moves into a designed card's
// link slot. Slice the original mapping so words on either side keep their
// source positions. A quoted or fenced URL stays in its original block.
export function formatDesignedWords(text, { doc, partial = false, concealed = [], copyFences = false }) {
  const raw = String(text ?? ''), source = Mapped.of(raw);
  const blocks = blocksOf(source, partial, 0);
  const hidden = designWords(doc, concealed.map(([start, end]) => [source.pos(start), source.at(end)]));
  const clean = nodes => {
    if (!concealed.length) return nodes;
    const visible = nodes.flatMap(hidden.trim);
    const punctuation = designLeadingPunctuation(visible, raw, hidden.overlaps);
    return punctuation.length ? visible.flatMap(designWords(doc, punctuation).trim) : visible;
  };
  const draw = (block, cut) => clean([blockNode(block, doc, cut, undefined, copyFences && 'designed', false, hidden.overlaps)]);
  const prose = [], links = [];
  for (const [index, block] of blocks.entries()) {
    const cut = partial && index === blocks.length - 1;
    if (block.kind !== 'paragraph') {
      prose.push(...draw(block, cut));
      continue;
    }
    const { words } = block;
    let spans, at = 0;
    let from = 0;
    const show = (to, excerpt = false) => {
      if (to <= from) return;
      const part = words.slice(from, to);
      prose.push(...draw({ ...block, words: part, start: part.left, end: part.end() }, excerpt));
    };
    for (const { text, s, e } of linesOf(words)) {
      const trimmed = text.trimStart();
      if (!/^(?:https?:\/\/|\[)/i.test(trimmed)) continue;
      const start = e - trimmed.length;
      const end = start + trimmed.trimEnd().length;
      spans ??= readInlineSpans(words, { partial: cut });
      // Skip whole spans so a line nested in code or emphasis stays in prose.
      while (at < start) at = spans[at]?.end ?? at + 1;
      const span = spans[start];
      if (at !== start || span?.kind !== 'link' || span.end !== end || !/^https?:\/\//i.test(span.link.href)) continue;
      const line = words.slice(start, end);
      const titleWords = span.inner ? clean(inlineNodes(words.slice(...span.inner), { doc })) : [];
      const title = titleWords.map(node => node.textContent).join('').trim();
      let titleStart = line.left, titleEnd = line.end();
      if (span.inner && hidden.overlaps(words.pos(span.inner[0]), words.at(span.inner[1]))) {
        if (title) {
          titleStart = hidden.edge(titleWords[0], false) ?? words.pos(span.inner[0]);
          titleEnd = hidden.edge(titleWords.at(-1), true) ?? words.at(span.inner[1]);
        } else {
          titleStart = words.at(span.inner[1]);
        }
      }
      const render = label => linkNode(doc, label, span.link,
        node => placed(node, { start: titleStart, end: titleEnd, link: true, atomic: true }));
      links.push({ href: span.link.href, title, render });
      show(s - 1);
      from = e + 1;
    }
    show(words.text.length, cut);
  }
  return { prose, links };
}

function addFenceCopy(doc, wrap, text, external) {
  const control = fenceCopyButton(doc, text);
  if (external && wrap.style?.setProperty) pairFeedFence(wrap, control);
  else {
    const end = SOURCE.get(wrap).end;
    wrap.append(placed(control, { start: end, end }));
  }
}

export function wireCodeWords(host, { doc = host.ownerDocument, editable = false, external = false, designed = false } = {}) {
  const visit = (node, linked = null) => {
    for (const child of [...(node.childNodes ?? [])]) {
      if (child.nodeType !== 1) continue;
      const span = SOURCE.get(child);
      if ((span || linked) && child.tagName === 'CODE' && child.classList.contains('md-code')) {
        const button = wireInlineCode(doc, child, { editable, external, linked: Boolean(linked) });
        if (button && linked) linked.push({ code: child, button });
        else if (button) child.append(placed(button, { start: span.end, end: span.end }));
      } else if (span?.link && child.tagName === 'A') {
        // Named labels borrow the link's source range. Keep their controls
        // outside the anchor so selection and link activation stay separate.
        const buttons = [];
        visit(child, buttons);
        if (buttons.length) {
          const controls = doc.createElement('span');
          controls.className = 'linked-code-controls';
          const edge = { start: span.end, end: span.end };
          for (const { code, button } of buttons) {
            controls.append(placed(button, edge));
            placeLinkedCopy(controls, code, button);
          }
          child.after(placed(controls, edge));
        }
      } else {
        // A designed fence can copy the visible text after mentions are filtered.
        if (designed && span && child.classList.contains('md-fence') && child.childNodes.length === 1 &&
            child.childNodes[0].classList?.contains('md-pre')) {
          addFenceCopy(doc, child, child.childNodes[0].textContent, external);
        }
        visit(child, linked);
      }
    }
  };
  visit(host);
}

// A Notebook revision opened in place shows its source verbatim, with links.
// Replace only fence lines, and, given images ({of, node}, as for drawPassages), each image line, by
// images.node(image), the line break after it with it. Raw gaps keep even quote prefixes and CRLFs.
export function linkedFenceNodes(text, doc, images = null) {
  text=stripDetails(text);
  const nodes = [];
  let at = 0;
  const emit = blocks => {
    for (const block of blocks) {
      if (block.fenced) {
        // A quoted block may start after its opening line's quote prefix.
        const start = text.lastIndexOf('\n', block.start - 1) + 1;
        if (at < start) nodes.push(...wordNodes(text.slice(at, start), { doc }));
        nodes.push(blockNode(block, doc, false, undefined, true, { source: text }));
        at = block.end;
      } else if (block.kind === 'image') {
        if (at < block.start) nodes.push(...wordNodes(text.slice(at, block.start), { doc }));
        nodes.push(el(doc, 'span', 'md-image', [images.node(block.image, doc)], { start: block.start, end: block.end }));
        at = block.end + (text[block.end] === '\n' ? 1 : 0);
      } else if (block.blocks) emit(block.blocks);
    }
  };
  emit(parseBlocks(text, { images }));
  if (at < text.length || !nodes.length) nodes.push(...wordNodes(text.slice(at), { doc }));
  return nodes;
}

// Puts text, formatted, in host in place of what host held. struck: words the
// reader had read that the text no longer holds, struck through where they stood (strike).
// An identical local submission can acquire its real revision without
// replacing the words or a focused link. Call only after body/options match.
export function adoptWordsRevision(host, revision) {
  if (revision === undefined) REVISIONS.delete(host); else REVISIONS.set(host, revision);
  const options = MESSAGE_DRAWINGS.get(host);
  if (options) MESSAGE_DRAWINGS.set(host, { ...options, revision });
}

export function placeInlineReplyMarker(preview, marker) {
  const quote = preview.querySelector(':scope > .md-quote');
  const line = quote?.querySelector(':scope > .md-p') ?? quote ?? preview.querySelector(':scope > .md-p') ?? preview;
  if (line.firstChild !== marker) line.prepend(marker);
}

// Separate a card's plain title only where the first line already ends in
// literal text. Never cut across a link, emphasis or another Markdown span.
// Keep the body's mapped text and inline nodes at their original offsets.
function separateCardTitle(doc, nodes, text) {
  const first = nodes[0], span = SOURCE.get(first);
  const newline = text.indexOf('\n');
  if (newline <= 0 || span?.start !== 0 || !first.classList?.contains('md-p')) return false;
  const end = text[newline - 1] === '\r' ? newline - 1 : newline;
  if (!end || span.end < end) return false;
  if (span.end === end) return true;
  const [lead, ...tail] = first.childNodes;
  const words = SOURCE.get(lead)?.words;
  if (!words || words.text.indexOf('\n') !== end || words.text.slice(0, end) !== text.slice(0, end)) return false;
  if (words.text.length > end + 1) tail.unshift(sliceFormattedText(doc, lead, end + 1));
  nodes.splice(0, 1,
    el(doc, 'span', 'md-block md-p', [sliceFormattedText(doc, lead, 0, end)], {start: 0, end}),
    el(doc, 'span', 'md-block md-p', tail, {start: newline + 1, end: span.end}));
  return true;
}

// Inline Chat paragraphs need a selectable space. Map its two edges to
// the original break so a quote still points into the authored words.
export function spaceChatParagraphs(host, active) {
  let previous;
  for (const node of Array.from(host.childNodes)) {
    const span = SOURCE.get(node);
    if (!active) {
      if (span?.chatGap) node.remove();
      continue;
    }
    const paragraph = node.classList?.contains('md-p') && span;
    if (previous && paragraph && previous.end < span.start) {
      node.before(placed(host.ownerDocument.createTextNode(' '),
        { start: previous.end, end: span.start, chatGap: true }));
    }
    previous = paragraph;
  }
}

export function formatWords(host, text, options = {}) {
  if (deferFencePaint(host, () => formatWords(host, text, options))) return host;
  // The card's leading context button is outside the message's source words.
  const marker = host.classList.contains('message-preview') && host.querySelector?.('.reply-echo-marker');
  const doc = host.ownerDocument ?? globalThis.document;
  const nodes = formatNodes(text, { doc, ...options });
  if (options.cardTitleLine) host.classList.toggle('deck-title-line', separateCardTitle(doc, nodes, text));
  // A textarea preserves literal blank lines. Use those same breaks for a
  // message's unformatted own paragraphs, retaining their source offsets.
  const plainFlow = options.editablePlain === true && !options.displayRules?.length && nodes.length > 0 &&
    (nodes.length > 1 || nodes[0].textContent !== text) && nodes.every(node => {
    if (!node.classList?.contains('md-p') || node.children.length) return false;
    // A plain ID can still turn into a link. Preserve its original text node.
    for (const child of node.childNodes) if (SOURCE.get(child)?.bareId) return false;
    const { start, end } = SOURCE.get(node);
    return node.textContent === text.slice(start, end);
  });
  host.classList.toggle('edit-plain-flow', plainFlow);
  const keepParagraphBreaks = options.preservePlainBreaks === true;
  if (keepParagraphBreaks) {
    // The two block lines already provide the first newline. Give the
    // remaining blank rows actual line boxes, like the editable blank rows.
    for (let index = 1; index < nodes.length; index++) {
      const previous = nodes[index - 1], next = nodes[index];
      if (!previous.classList?.contains('md-p') || !next.classList?.contains('md-p')) continue;
      const between = text.slice(SOURCE.get(previous).end, SOURCE.get(next).start);
      const blankRows = between.split('\n').length - 2;
      if (blankRows > 0 && !between.trim()) {
        const blankLines = ' ' + '\\A  '.repeat(blankRows - 1);
        next.style.setProperty('--deck-blank-lines', '"' + blankLines + '"');
        next.style.setProperty('--deck-blank-margin', blankRows + 'lh');
      }
    }
  }
  const chat = host.parentElement?.dataset?.chatBubble && host.classList.contains('message-preview');
  host.replaceChildren(...(plainFlow && !chat ? [literalTextAt(doc, text, 0)] : nodes));
  if (chat) {
    spaceChatParagraphs(host, true);
    refreshChatWords(host);
  }
  if (options.copyFences) wireCodeWords(host, { doc, editable: options.editableCode ?? options.editablePlain, external: options.copyFences === 'feed' });
  if (options.broadcastWords) paintBroadcastWords(host, text, doc);
  if (marker) placeInlineReplyMarker(host, marker);
  if (options.showChanges !== false) { strike(host, options.struck); mark(host, options.struck?.added); }
  host.classList.add('formatted');
  const drawing = { ...options };
  DRAWN.set(host, { text: String(text ?? ''), options: drawing });
  if (options.displayRules !== undefined) MESSAGE_DRAWINGS.set(host, drawing);
  else MESSAGE_DRAWINGS.delete(host);
  DISPLAY_RULES.set(host, options.displayRules ?? []);
  if (options.revision === undefined) REVISIONS.delete(host); else REVISIONS.set(host, options.revision);
  return host;
}

// The text a host's words were drawn from (formatWords, drawPassages), which
// the positions its nodes know are positions in; undefined for a host neither drew.
const DRAWN = new WeakMap();
const MESSAGE_DRAWINGS = new WeakMap();
// The rules of the actual drawing, updated only when a deferred paint applies.
// Copy must follow the words on screen, rather than a preference changed while
// a held fence press still defers their redraw.
const DISPLAY_RULES = new WeakMap();
export const hasTextDisplayRules = host => Boolean(DISPLAY_RULES.get(host)?.length);
// Any part of an automatically substituted name stands for its whole
// source. Leave authored links and unrelated native selections alone.
export function selectsSourceLabel(host, range) {
  for (const link of host.querySelectorAll?.('[data-source-label]') ?? []) {
    if (range.intersectsNode(link)) return true;
  }
  return false;
}
export const needsSourceCopy = (host, range) => hasTextDisplayRules(host) || selectsSourceLabel(host, range);
export const drawnDisplayRules = host => DISPLAY_RULES.get(host) ?? [];
// Redraw an opted-in message only, retaining its exact revision, strike and
// excerpt options. No fetch, read mark or writing lifecycle is involved.
export function redrawMessageWords(host, displayRules, changes = {}) {
  const options = MESSAGE_DRAWINGS.get(host);
  if (options) formatWords(host, drawnText(host), { ...options, displayRules, ...changes });
}
export const drawnText = host => DRAWN.get(host)?.text;
export function copyDrawnPassage(host, start, end) {
  const drawing = DRAWN.get(host);
  if (!drawing) return null;
  return drawing.literal ? drawing.text.slice(start, end) : copyPassageText(drawing.text, start, end, drawing.options);
}
// The revision of a message those words are (formatWords' revision), when the
// one who drew them said: a quote of them names it (docs/message-edit.md).
const REVISIONS = new WeakMap();
export const drawnRevision = host => REVISIONS.get(host);

// Split words drawn by the formatter without losing their original offsets.
export function sliceFormattedText(doc, node, start, end) {
  const words = SOURCE.get(node)?.words?.slice(start, end);
  return words ? placed(doc.createTextNode(words.text), { words }) : null;
}

// An alternate label still has the exact source extent of the text it shows.
export function labelFormattedText(doc, original, label) {
  const words = SOURCE.get(original)?.words;
  return words && placed(doc.createTextNode(label), { start: words.at(0), end: words.end() });
}

export function literalTextAt(doc, text, offset) {
  return placed(doc.createTextNode(text), { words: new Mapped(text, [[0, offset]], offset) });
}

// Literal labels keep their marks and links by default. Ask titles opt into
// inline code and, on message cards, explicitly named links.
export function literalWords(host, text, revision, {
  doc = host.ownerDocument ?? globalThis.document, fences = false, copyCode = false, inlineCode = copyCode, partial = false,
  showFenceMarkers = true, namedLinks = false,
} = {}) {
  const source = String(text), words = Mapped.of(source);
  const literal=(from,to)=>placed(doc.createTextNode(words.text.slice(from,to)),{words:words.slice(from,to)});
  const nodes=[];
  const showCode = fences || inlineCode && (words.text.includes('`') || copyCode && words.text.includes('~~~'));
  if (showCode || namedLinks && words.text.includes('](')) {
    const blocks = fences || /^ {0,3}(?:`{3}|~{3})/m.test(words.text) ? parseBlocks(words.text, { partial }) : [];
    if (fences && blocks.length === 1 && blocks[0].fenced && blocks[0].complete && fenceOpen(words.text)?.end >= 0) {
      nodes.push(blockNode(blocks[0],doc,false,undefined,false,false));
    } else {
      let at = 0;
      const drawInline = (from, to) => {
        for (const span of readInlineSpans(words.slice(from, to))) {
          // Only explicitly named destinations use the link renderer here.
          // A bare ID must never initiate a lookup from a choice label.
          if (!span || from + span.start < at) continue;
          if (!(showCode && span.kind === 'code') && !(namedLinks && span.inner && span.link?.href)) continue;
          const start = from + span.start, end = from + span.end;
          if (start > at) nodes.push(literal(at, start));
          nodes.push(...inlineNodes(words.slice(start, end), { doc }));
          at = end;
        }
      };
      // Ask titles keep fences verbatim. Backticks inside a fence must not
      // open or close a code span in the prose on either side.
      let from = 0;
      if (!fences) for (const block of blocks) if (block.fenced) {
        drawInline(from, block.start);
        if (copyCode && block.words.text) {
          if (at < block.start) nodes.push(literal(at, block.start));
          nodes.push(askFence(doc, words, block, showFenceMarkers));
          at = block.end;
        }
        from = block.end;
      }
      drawInline(from, words.text.length);
      if (at < words.text.length || !nodes.length) nodes.push(literal(at, words.text.length));
    }
    if(fences) host.classList.add('formatted');
  } else nodes.push(literal(0,words.text.length));
  host.replaceChildren(...nodes);
  if (copyCode) wireCodeWords(host, { doc });
  // Child offsets refer to the original input, even when CRLF displays as LF.
  SOURCE.set(host, { start: 0, end: source.length });
  DRAWN.set(host, { text: source, literal: true }); REVISIONS.set(host, revision); DISPLAY_RULES.set(host, []);
  return host;
}

// A display card can keep its title, controls and body in their existing
// elements while sharing one passage/selection source. Parts were drawn by
// this formatter; only their source coordinates move, never their nodes.
const PART_OFFSETS = new WeakMap();
export function composeFormattedWords(host, text, revision, parts) {
  for (const { node, offset, start = offset, end = offset + drawnText(node).length } of parts) {
    const before = PART_OFFSETS.get(node), same = before?.first === node.firstChild && before?.last === node.lastChild &&
      before?.text === drawnText(node) && before?.revision === revision;
    const delta = offset - (same ? before.offset : 0);
    const shift = at => {
      const span = SOURCE.get(at);
      if (span && delta) {
        const shifted = { ...span };
        if (span.words) shifted.words = new Mapped(span.words.text, span.words.runs.map(([t, s]) => [t, s + delta]), span.words.left + delta);
        if (span.start !== undefined) shifted.start += delta;
        if (span.end !== undefined) shifted.end += delta;
        SOURCE.set(at, shifted);
      }
      for (const child of at.childNodes) shift(child);
    };
    if (delta) shift(node);
    SOURCE.set(node, { start, end });
    PART_OFFSETS.set(node, { offset, first: node.firstChild, last: node.lastChild, text: drawnText(node), revision });
  }
  DRAWN.set(host, { text }); REVISIONS.set(host, revision); DISPLAY_RULES.set(host, []);
  return host;
}

// The Reader's source as passages (reader.mjs): every child of host is one
// passage with the span of the text it shows (data-start, data-end), and the
// passages cover the whole text, so what lights is what Return quotes, from
// the message's own words. A paragraph's passages are its sentences, as
// before; a heading, a list item, a quote, a code block and a table are each
// one passage, shown as a block. A passage never cuts a link, code or a
// mark: the sentences one spans join, as the line's own reading says. images, for a Notebook page: images.of(line)
// names the image a line puts there, and that line is a passage of its own holding images.node(image, doc).
export function drawPassages(host, body, doc = globalThis.document, { meter, copyFences = false, images = null, struck = null, showChanges = true, displayRules = [], notebook = false, replyBasis, agentReply = false, editablePlain = false, broadcastWords = false, afterDraw } = {}) {
  if (deferFencePaint(host, () => drawPassages(host, body, doc, { meter, copyFences, images, struck, showChanges, displayRules, notebook, replyBasis, agentReply, editablePlain, broadcastWords, afterDraw }))) return;
  body = String(body ?? '');
  host.replaceChildren();
  const basis = notebook ? null : replyBasisPresentation(body, { replyBasis, agentReply });
  let mapped = Mapped.of(body, notebook);
  if (basis?.headingEnd) mapped = mapped.slice(basis.headingEnd);
  if (basis) host.append(basisMark(basis, doc));
  const blocks = displayBlocks(blocksOf(mapped, false, 0, meter, images), displayRules, { meter }), drawn = [];
  const keepSpacing = editablePlain && !basis && !displayRules.length && blocks.every(block => block.kind === 'paragraph');
  blocks.forEach((block, n) => {
    const next = blocks[n + 1];
    if (block.kind === 'paragraph') {
      const words = block.words, reading = block.passages ? block : paragraphReading(block, { meter });
      // Split blocks must read their own inline offsets; untouched paragraphs
      // reuse the pure reading instead of parsing it a second time.
      const line = readLine(words, { doc, meter, spans: block.sentenceParagraph ? null : reading.inlineSpans });
      const items = line.items, parts = reading.passages;
      let item = 0;
      parts.forEach((part, k) => {
        const final = k === parts.length - 1 && block.paragraphEnd !== false, from = part.from,
          to = final ? from + words.text.slice(from, part.to).trimEnd().length : part.to;
        const held = [];
        while (item < items.length && items[item].end <= to) held.push(items[item++]);
        const span = doc.createElement('span');
        if (block.sentenceParagraph) span.classList.add('sentence-paragraph');
        const start = words.at(from), end = words.at(to);
        if (keepSpacing && !drawn.length && start) span.append(literalTextAt(doc, body.slice(0, start), 0));
        for (const node of line.draw(held, from, to)) span.append(node);
        // The editor's own paragraph breaks are literal source whitespace.
        const tail = final ? (keepSpacing ? body.slice(end, next?.start ?? body.length)
          : next?.kind === 'paragraph' ? '\n\n' : next ? '\n' : '') : '';
        drawn.push({ node: span, start, tail: tail ? doc.createTextNode(tail) : null, from: end });
      });
      return;
    }
    if (block.kind === 'image') {
      drawn.push({ node: el(doc, 'span', 'md-block md-image', [images.node(block.image, doc)], { start: block.start, end: block.end }), start: block.start });
      return;
    }
    if (block.kind === 'list') {
      block.items.forEach((item, k) => {
        const node = blockNode({ kind: 'list', items: [item], start: item.start, end: item.end }, doc, false, meter);
        node.classList.add('md-list-passage');
        if (k < block.items.length - 1) node.classList.add('md-list-more');
        drawn.push({ node, start: item.start });
      });
      return;
    }
    drawn.push({ node: blockNode(block, doc, false, meter, copyFences, notebook ? { source: body } : false), start: block.start });
  });
  drawn.forEach(({ node, start, tail, from }, k) => {
    const end = k + 1 < drawn.length ? drawn[k + 1].start : body.length;
    node.dataset.start = String(k ? start : 0); node.dataset.end = String(end);
    // A sentence's span runs on to the next passage, over its line break.
    if (tail) node.append(placed(tail, { start: from, end }));
    if (!SOURCE.has(node)) placed(node, { start, end });
    host.append(node);
  });
  if (copyFences) wireCodeWords(host, { doc, editable: editablePlain });
  if (broadcastWords) paintBroadcastWords(host, body, doc);
  if (showChanges) { strike(host, struck); mark(host, struck?.added); }
  DRAWN.set(host, { text: body, options: { replyBasis, agentReply, notebook } });
  DISPLAY_RULES.set(host, displayRules);
  afterDraw?.();
}

function paintBroadcastWords(host, body, doc) {
  if (!body?.includes('@')) return;
  const tokens = new Map(broadcastTokens(body));
  if (!tokens.size) return;
  for (const node of textsIn(host)) {
    const mapped = SOURCE.get(node)?.words;
    if (!mapped?.text.includes('@') || node.parentElement?.closest('code, pre, blockquote, .md-quote, .md-pre, strong')) continue;
    const parts = [];
    const text = (start, end) => placed(doc.createTextNode(mapped.text.slice(start, end)), { words: mapped.slice(start, end) });
    let at = 0;
    for (const [from, to] of broadcastTokens(mapped.text)) {
      if (tokens.get(mapped.pos(from)) !== mapped.at(to)) continue;
      if (at < from) parts.push(text(at, from));
      const bold = placed(doc.createElement('strong'), { start: mapped.pos(from), end: mapped.at(to) });
      bold.append(text(from, to));
      parts.push(bold);
      at = to;
    }
    if (parts.length) {
      if (at < mapped.text.length) parts.push(text(at, mapped.text.length));
      node.replaceWith(...parts);
    }
  }
}

// Words a person had read that its agent author's edit took away (item 614,
// docs/message-edit.md), struck through where they stood among the words host
// drew: cuts [{at, words}], at a place in the drawn text (as Core counts it, in
// UTF-16 units, which a string's indices are). Each is a <del> whose words map to that
// one place, with a space either side where a word would touch it, so a
// selection or a quote over it takes none of its words and every position the
// drawn words know stays as it was. A place no drawn words reach (inside a
// link's marks, past the end) takes the first drawn words after it, else the end.
export function strike(host, changes) {
  const cuts = Array.isArray(changes) ? changes : changes?.cuts;
  if (!Array.isArray(cuts) || !cuts.length) return host;
  const doc = host.ownerDocument;
  // From the last place back, so each split leaves the places before it where they were.
  for (const { at, words } of [...cuts].sort((a, b) => b.at - a.at)) {
    const texts = textsIn(host), i = texts.findIndex(node => SOURCE.get(node)?.words && SOURCE.get(node).words.end() >= at);
    const found = texts[i];
    // Where the struck words go: after anchor, before it, or at the end of host; and the words either side of them.
    let anchor = texts.at(-1) ?? null, side = anchor ? 'after' : 'append', before = anchor, after = null;
    if (found) {
      const mapped = SOURCE.get(found).words, length = mapped.text.length;
      let k = 0;
      while (k < length && mapped.at(k) < at) k++;
      if (k > 0 && k < length) {
        found.after(placed(doc.createTextNode(mapped.text.slice(k)), { words: mapped.slice(k) }));
        found.data = mapped.text.slice(0, k);
        SOURCE.set(found, { words: mapped.slice(0, k) });
      }
      if (k > 0) { anchor = found; side = 'after'; before = found; after = k < length ? found.nextSibling : texts[i + 1] ?? null; }
      else { anchor = found; side = 'before'; before = texts[i - 1] ?? null; after = found; }
    }
    const del = doc.createElement('del');
    placed(del, { start: at, end: at, changeDecoration: true });
    del.className = 'struck-words';
    del.setAttribute('aria-description', 'Words you read before the author changed them');
    if (!Array.isArray(changes)) del.append(changeLabel(doc, 'removed: ', at));
    del.append(placed(doc.createTextNode(words), { start: at, end: at }));
    const gap = () => placed(doc.createTextNode(' '), { start: at, end: at });
    const touches = (node, last) => { const text = node?.data ?? ''; return Boolean(text) && !/\s/.test(last ? text.at(-1) : text[0]); };
    const nodes = [...(touches(before, true) ? [gap()] : []), del, ...(touches(after, false) ? [gap()] : [])];
    if (side === 'after') anchor.after(...nodes);
    else if (side === 'before') anchor.before(...nodes);
    else host.append(...nodes);
  }
  return host;
}

// Spoken labels have no source width and are excluded from link offsets.
function changeLabel(doc, text, at) {
  const label = doc.createElement('span'); label.className = 'sr-only';
  label.append(placed(doc.createTextNode(text), { start: at, end: at }));
  return placed(label, { start: at, end: at, speech: true });
}

// Split each mapped text independently: an added phrase can cross a link,
// bold word or list boundary without moving any of its original positions.
export function mark(host, added) {
  if (!Array.isArray(added) || !added.length) return host;
  const doc = host.ownerDocument;
  for (const { start, end } of [...added].reverse()) {
    for (const text of textsIn(host)) {
      const span = SOURCE.get(text), mapped = span?.words;
      let from = 0, to = text.data.length;
      if (mapped) {
        while (from < to && mapped.pos(from) < start) from++;
        while (to > from && mapped.pos(to - 1) >= end) to--;
      } else {
        // A named link is atomic for quoting. Its displayed label is marked
        // whole when its source overlaps this addition, with its map intact.
        let link = text.parentNode;
        while (link && !SOURCE.get(link)?.link) link = link.parentNode;
        const range = link && SOURCE.get(link);
        if (!range || range.end <= start || range.start >= end || span) continue;
      }
      if (from >= to) continue;
      const ins = doc.createElement('ins'); ins.className = 'added-words';
      const a = mapped ? mapped.at(from) : sourcePosition(text, 0),
        b = mapped ? mapped.at(to) : sourcePosition(text, text.data.length, true);
      placed(ins, { start: a, end: b, change: true });
      ins.append(changeLabel(doc, 'added: ', a), placed(doc.createTextNode(text.data.slice(from, to)),
        mapped ? { words: mapped.slice(from, to) } : { start: a, end: b }));
      text.parentNode.replaceChild(ins, text);
      if (from) ins.before(placed(doc.createTextNode(text.data.slice(0, from)), { words: mapped.slice(0, from) }));
      if (to < text.data.length) ins.after(placed(doc.createTextNode(text.data.slice(to)), { words: mapped.slice(to) }));
    }
  }
  return host;
}

// The passages of a text, as the Reader draws them (drawPassages): each
// {start, end}, in order, covering the whole text. A card shows a message's
// words as blocks, not passages, so what lights on it is read from here.
// Drawn once into a node no page holds, and kept for the few texts read last.
const SPANS = new Map();
export function passageSpans(text, doc = globalThis.document, displayRules = []) {
  text = String(text ?? '');
  const key = JSON.stringify([displayRules, text]);
  let spans = SPANS.get(key);
  if (!spans) {
    const host = doc.createElement('div');
    drawPassages(host, text, doc, { displayRules });
    spans = [...host.childNodes].map(part => ({ start: Number(part.dataset.start), end: Number(part.dataset.end) }));
    if (SPANS.size >= 32) SPANS.delete(SPANS.keys().next().value);
  }
  SPANS.delete(key); SPANS.set(key, spans);
  return spans;
}

// Source intervals for the editor's blocks and inline delimiters.
export function sourceSpan(node) { return SOURCE.get(node); }

// A displayed label is one editing unit, even when it contains nested marks.
export function atomicLinkSpan(node) {
  const span = SOURCE.get(node);
  return span?.link && (span.atomic || node.dataset?.words !== undefined) ? span : null;
}

// At the beginning of a continuation line the rendered caret follows
// the hidden quote prefix or list indentation. Quotes use the earlier
// boundary so that a copied line includes its original prefix.
export function caretPosition(node, offset, end = false) {
  const words = SOURCE.get(node)?.words;
  if (words && offset > 0 && offset < words.text.length && words.text[offset - 1] === '\n' &&
      words.text[offset] !== '\n') return words.pos(offset);
  return sourcePosition(node, offset, end, false);
}

// Unlike a quotation, a caret can sit just inside the opening or closing
// marks. Prefer the actual text boundary there. For hidden source (a marker
// or a gap between blocks), use the nearest enclosing element boundary.
export function caretRangeOf(host, at) {
  function point(parent) {
    const kids = parent.childNodes;
    for (let i = 0; i < kids.length; i++) {
      const child = kids[i], span = SOURCE.get(child);
      if (child.nodeType === 3) {
        const start = caretPosition(child, 0), end = caretPosition(child, child.data.length);
        if (start === null || at > end) continue;
        if (at < start) return [parent, i];
        return [child, offsetAt(child, at, false, caretPosition)];
      }
      if (span && at < span.start) return [parent, i];
      if (span && at > span.end) continue;
      if (span?.decoration) return [parent, i];
      if (atomicLinkSpan(child)) return [parent, i + Number(at === span.end)];
      const inside = point(child);
      if (inside) return inside;
      if (span) return [parent, i + Number(at === span.end)];
    }
    return null;
  }
  const range = host.ownerDocument.createRange();
  const here = point(host) ?? [host, at > 0 ? host.childNodes.length : 0];
  range.setStart(...here);
  range.setEnd(...here);
  return range;
}

// The drawn words that show the characters from to `to` of the text a host
// drew, as a Range: from the first drawn character at or after from, to the
// end of the last before to; null when none of them is drawn. sourcePosition
// read backwards, so a range made here selects back to the same characters.
export function rangeOf(host, from, to, { includeDelimiters = true } = {}) {
  const position = (node, offset, end) => sourcePosition(node, offset, end, includeDelimiters);
  const doc = host.ownerDocument, walker = doc.createTreeWalker(host, 4);
  let start = null, end = null;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const a = position(node, 0), b = position(node, node.data.length, true);
    if (a === null || b === null || b <= a) continue;
    if (!start && b > from) start = [node, offsetAt(node, from, false, position)];
    if (a < to) end = [node, offsetAt(node, to, true, position)];
  }
  if (!start || !end) return null;
  const range = doc.createRange();
  range.setStart(...start); range.setEnd(...end);
  return range.collapsed ? null : range;
}
// In a text node: the first offset at or after the character at (a start),
// or the last offset whose boundary is at or before it (an end).
function offsetAt(node, at, end, position) {
  let lo = 0, hi = node.data.length;
  if (!end) {
    while (lo < hi) { const mid = (lo + hi) >> 1; if (position(node, mid) >= at) hi = mid; else lo = mid + 1; }
    return lo;
  }
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (position(node, mid, true) <= at) lo = mid; else hi = mid - 1; }
  return lo;
}
