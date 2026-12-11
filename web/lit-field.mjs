// Hit testing and painting share the line boxes behind a lit passage.
// Background layers live in the words' scrolling box, so they move and clip
// with the text. CSS highlights supply the ink.

// The box a text node's words show in, below stop (the card, which holds
// them): the nearest element holding them that clips what overflows it (a code
// block or a table that scrolls sideways, an excerpt cut off at a height), else
// stop. A field painted on that box's background is clipped where its words
// are and scrolls with them (background-attachment: local), as the Reader's
// inline field is clipped and scrolled with the words it lies behind.
export function clipBox(node, stop, activeOnly = false) {
  if (!stop.contains(node) || node === stop) throw Error('clipBox: the words are not inside the box they are painted on');
  const win = stop.ownerDocument.defaultView;
  for (let box = node.parentElement; box !== stop; box = box.parentElement) {
    const style = win.getComputedStyle(box);
    if (activeOnly && (style.overflowX === 'visible' || box.scrollWidth <= box.clientWidth) &&
        (style.overflowY === 'visible' || box.scrollHeight <= box.clientHeight)) continue;
    if (style.overflowX !== 'visible' || style.overflowY !== 'visible') return box;
  }
  return stop;
}

// The block a text node's words flow in: the nearest element holding them that
// is not laid out inline (a paragraph, a list item, a table's cell, a code
// block). Its words on one line run on from each other, as the Reader's field
// runs on behind them; a table's cells side by side are blocks apart, with no
// words between them.
const blockOf = node => {
  const win = node.ownerDocument.defaultView;
  let block = node.parentElement;
  while (['inline', 'contents'].includes(win.getComputedStyle(block).display)) block = block.parentElement;
  return block;
};

// The lines a range's words are drawn on, each the box of its characters (left,
// right, top and bottom on screen), the boxes on one line of one block joined,
// and the box they show in (clipBox, below stop): what a field is painted
// behind, and on. Elements a range holds whole give boxes of their own (a
// paragraph's spans every line it has), so only characters are read.
export function wordLines(range, stop, activeClips = false, inkTargets) {
  const doc = range.startContainer.ownerDocument, common = range.commonAncestorContainer;
  const walk = doc.createTreeWalker(common.nodeType === 1 ? common : common.parentNode, 4), boxes = [];
  for (let node = walk.nextNode(); node; node = walk.nextNode()) {
    if (!range.intersectsNode(node) || !node.data.trim() || node.parentElement.closest('.md-table thead')) continue;
    const part = doc.createRange(), box = clipBox(node, stop, activeClips), block = blockOf(node);
    part.selectNodeContents(node);
    if (node === range.startContainer) part.setStart(node, range.startOffset);
    if (node === range.endContainer) part.setEnd(node, range.endOffset);
    for (const rect of part.getClientRects()) if (rect.width > 0 && rect.height > 0) {
      inkTargets?.add(node.parentElement);
      boxes.push({ left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom, box, block });
    }
  }
  boxes.sort((a, b) => a.top - b.top);
  const rows = [], active = new Map();
  for (const rect of boxes) {
    // In top order, only rows still overlapping this glyph can be on its line.
    const lines = (active.get(rect.block) ?? []).filter(other => other.bottom > rect.top);
    const line = lines.find(other => other.block === rect.block && Math.min(other.bottom, rect.bottom) - Math.max(other.top, rect.top) > (rect.bottom - rect.top) / 2);
    if (line) {
      Object.assign(line, { left: Math.min(line.left, rect.left), right: Math.max(line.right, rect.right),
        top: Math.min(line.top, rect.top), bottom: Math.max(line.bottom, rect.bottom) });
    } else {
      rows.push(rect);
      lines.push(rect);
    }
    active.set(rect.block, lines);
  }
  return rows;
}

// A visual line includes the empty space across the content box, but never
// the margins between blocks or the room reserved for a scrollbar.
function rowBox(line, scrollWithText = false) {
  const { block } = line, box = block.getBoundingClientRect();
  const style = block.ownerDocument.defaultView.getComputedStyle(block);
  const scrolls = scrollWithText && line.box === block;
  const origin = box.left + block.clientLeft - (scrolls ? block.scrollLeft : 0);
  const width = scrolls ? block.scrollWidth : block.clientWidth;
  const left = origin + parseFloat(style.paddingLeft);
  const right = origin + width - parseFloat(style.paddingRight);
  const middle = (line.top + line.bottom) / 2;
  const half = Math.max(line.bottom - line.top, parseFloat(style.lineHeight) || 0) / 2;
  return { left, right, top: middle - half, bottom: middle + half };
}

// A direct glyph hit wins where several passages share a line. In the empty
// part of a line use the nearest passage on it.
export function lineDistance(range, words, x, y) {
  const surface = fieldBox(words);
  let distance = Infinity;
  for (const line of wordLines(range, surface)) {
    const row = rowBox(line);
    if (x >= row.left && x < row.right && y >= row.top && y < row.bottom) {
      distance = Math.min(distance, Math.max(0, line.left - x, x - line.right));
    }
  }
  return distance;
}

function fieldBox(words) {
  return words.ownerDocument.defaultView.getComputedStyle(words).display === 'inline' ? words.parentElement : words;
}

function surfaceOf(words) {
  if (words.matches('[data-designed-words]')) {
    const parent = words.parentElement, win = words.ownerDocument.defaultView;
    // Paint on the copy if its paper would obscure a band behind it, or
    // if the parent has artwork that the band's background would replace.
    const paper = win.getComputedStyle(words).backgroundColor;
    return paper !== 'rgba(0, 0, 0, 0)' || win.getComputedStyle(parent).backgroundImage !== 'none'
      ? fieldBox(words) : parent;
  }
  return words.closest('.message-card,.dossier-cover,.notebook-reading-words,#source-body') ?? fieldBox(words);
}

// Round the edges of each layer to screen pixels before converting to the
// host's scrolling background coordinates. Layers sharing an edge stay joined.
export function fieldLayers(host, lines, height) {
  const box = host.getBoundingClientRect();
  const left = box.left + host.clientLeft - host.scrollLeft, top = box.top + host.clientTop - host.scrollTop;
  const layers = lines.map(line => {
    const words = line.bottom - line.top, tall = Math.max(height, words);
    const at = Math.round(line.top - (tall - words) / 2);
    const bottom = Math.round(line.bottom + (tall - words) / 2);
    return { x: line.left - left, y: at - top, width: line.right - line.left, height: bottom - at };
  });
  // With Break out paragraphs on, adjacent selected parts of one authored
  // paragraph share their field through the display spacing. Only their
  // horizontal overlap joins; ordinary blocks, different list items and
  // unselected passages keep their existing gaps. These are paint layers on
  // the same clipping/scrolling host, never layout or selection changes.
  const joins = [];
  for (let i = 1; i < lines.length; i++) {
    const previous = lines[i - 1].block, next = lines[i].block;
    if (previous?.dataset.sentenceParagraph !== 'more' || previous.nextSibling !== next || !next?.dataset.sentenceParagraph) continue;
    const a = layers[i - 1], b = layers[i], x = Math.max(a.x, b.x), y = a.y + a.height;
    const width = Math.min(a.x + a.width, b.x + b.width) - x, gap = b.y - y;
    if (width > 0 && gap > 0) joins.push({ x, y, width, height: gap });
  }
  return [...layers, ...joins];
}

// The field can sit behind the neighbouring sentence on the same line.
// Give those glyphs the same ink while leaving the quote range intact.
function neighbouringInk(range, lines, edge) {
  const forward = edge === 'end';
  let boundary = forward ? range.endContainer : range.startContainer;
  let offset = forward ? range.endOffset : range.startOffset;
  if (boundary.nodeType !== 3) {
    // A cover peek selects its authored child as a whole. Generated words
    // beside that child can still share the same painted line.
    const walk = boundary.ownerDocument.createTreeWalker(boundary, 4);
    const within = [];
    for (let text = walk.nextNode(); text; text = walk.nextNode()) {
      if (range.intersectsNode(text)) within.push(text);
    }
    boundary = forward ? within.at(-1) : within[0];
    if (!boundary) return [];
    offset = forward ? boundary.length : 0;
  }
  const block = blockOf(boundary), sameBlock = lines.filter(line => line.block === block);
  const line = forward ? sameBlock.at(-1) : sameBlock[0];
  if (!line) return [];
  const doc = boundary.ownerDocument, walk = doc.createTreeWalker(block, 4), ink = [];
  const onLine = rect => rect.y + rect.height / 2 >= line.top && rect.y + rect.height / 2 < line.bottom;
  const rects = part => [...part.getClientRects()].filter(rect => rect.width > 0 && rect.height > 0);
  walk.currentNode = boundary;
  const next = () => forward ? walk.nextNode() : walk.previousNode();
  for (let text = boundary; text && blockOf(text) === block; text = next()) {
    const part = doc.createRange();
    part.selectNodeContents(text);
    if (text === boundary) {
      if (forward) part.setStart(text, offset);
      else part.setEnd(text, offset);
    }
    if (part.collapsed) continue;
    const boxes = rects(part);
    if (!boxes.length) continue;
    if (!onLine(forward ? boxes[0] : boxes.at(-1))) break;
    if (boxes.every(onLine)) {
      ink.push(part);
      continue;
    }
    // This text node wraps onto other lines. Keep the greatest amount of
    // adjoining text whose visible rectangles stay on the painted line.
    const fixed = forward ? part.startOffset : part.endOffset;
    let low = 0, high = part.endOffset - part.startOffset;
    while (low < high) {
      const count = Math.ceil((low + high) / 2);
      if (forward) part.setEnd(text, fixed + count);
      else part.setStart(text, fixed - count);
      if (rects(part).every(onLine)) low = count;
      else high = count - 1;
    }
    if (forward) part.setEnd(text, fixed + low);
    else part.setStart(text, fixed - low);
    if (!part.collapsed) ink.push(part);
    break;
  }
  return ink;
}

// Join touching lines before adding their four outside corners. A wrapped
// passage then has one uninterrupted fill, with no joins at line boundaries.
function roundedBands(layers, radius) {
  const bands = [];
  for (const layer of layers.sort((a, b) => a.y - b.y)) {
    const previous = bands.at(-1);
    if (previous?.x === layer.x && previous.width === layer.width && layer.y <= previous.y + previous.height) {
      previous.height = Math.max(previous.height, layer.y + layer.height - previous.y);
    } else bands.push(layer);
  }
  return bands.flatMap(({ x, y, width, height }) => {
    const r = Math.min(radius, width / 2, height / 2);
    const right = x + width - r, bottom = y + height - r;
    // Solid layers meet the corners at their tangents. A pixel of overlap
    // avoids a break when the browser rounds fractional background positions.
    const overlap = Math.min(1, r / 2);
    const straightTop = y + r - overlap, straightHeight = height - 2 * r + 2 * overlap;
    return [
      { x: x + r - overlap, y, width: width - 2 * r + 2 * overlap, height },
      { x, y: straightTop, width: r, height: straightHeight },
      { x: right, y: straightTop, width: r, height: straightHeight },
      { x, y, width: r, height: r, corner: 'bottom right' },
      { x: right, y, width: r, height: r, corner: 'bottom left' },
      { x, y: bottom, width: r, height: r, corner: 'top right' },
      { x: right, y: bottom, width: r, height: r, corner: 'top left' },
    ].filter(layer => layer.width > 0 && layer.height > 0);
  });
}

// Table and list rows have their own whole-row fill. Ordinary passages use
// the actual line height on their surface, with touching edges on wraps.
export function litFieldLayers(range, words) {
  const doc = words.ownerDocument, win = doc.defaultView;
  const rem = parseFloat(win.getComputedStyle(doc.documentElement).fontSize);
  const boxes = new Map(), painted = [], edges = new Map(), inkTargets = new Set();
  for (const line of wordLines(range, surfaceOf(words), true, inkTargets)) {
    if (line.block.closest('.light-table-row,.light-list-item,.md-list-passage.hover-quote')) continue;
    const rows = boxes.get(line.box) ?? [];
    const row = { ...rowBox(line, true), block: line.block }, previous = rows.at(-1);
    if (!edges.has(line.box)) {
      const box = line.box, left = box.getBoundingClientRect().left + box.clientLeft - box.scrollLeft;
      edges.set(box, { left, right: left + box.scrollWidth });
    }
    const edge = edges.get(line.box);
    row.left = Math.max(row.left - .3 * rem, edge.left);
    row.right = Math.min(row.right + .3 * rem, edge.right);
    if (row.right <= row.left) continue;
    if (previous?.block === row.block && Math.abs(previous.bottom - row.top) < 2) {
      row.top = previous.bottom;
    }
    rows.push(row);
    boxes.set(line.box, rows);
    painted.push(row);
  }
  const ink = [...neighbouringInk(range, painted, 'start'), ...neighbouringInk(range, painted, 'end')];
  for (const part of ink) inkTargets.add(part.startContainer.parentElement);
  return { layers: [...boxes].map(([box, rows]) => [box, roundedBands(fieldLayers(box, rows, 0), .2 * rem)]), ink, inkTargets };
}

export function clearLitField(field, doc, ...names) {
  const highlights = doc?.defaultView?.CSS?.highlights;
  for (const name of names) {
    highlights?.delete(name + '-ink');
    highlights?.delete(name + '-quote');
  }
  for (const target of field?.inkTargets ?? []) target.removeAttribute('data-pointer-light-ink');
  for (const box of field?.boxes ?? []) for (const name of ['background-image', 'background-position', 'background-size',
    'background-repeat', 'background-attachment']) box.style.removeProperty(name);
}
