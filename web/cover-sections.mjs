// Viewer/device preferences only. Core's cover words and revision are untouched.
import { parseBlocks, formatNodes, inlineNodes, inheritSourceSpan, markSourceDecoration, replaceListMarker, sliceFormattedText, sourcePosition } from './message-format.mjs';
import { barsMarker, drawBarTable, shapeCoverTable } from './cover-visuals.mjs';
import { foldCoverEvidence } from './cover-evidence-folds.mjs';
import { coverRowChoiceCount, prepareCoverRowChoices } from './cover-row-choices.mjs';

// One preference per viewer and dossier. The former section choices belong to
// a separate namespace and are never read or changed by this switch.
const documents = new WeakMap();
const PREFIX = 'theseus:cover-deep-dive:1:';
let nextDive = 0;

function show(button, body, open) {
  if (!open && body.contains?.(body.ownerDocument?.activeElement)) button.focus({ preventScroll: true });
  button.setAttribute('aria-expanded', String(open));
  body.hidden = !open;
  if (open) setNews(button, false);
}

function setNews(button, news) {
  button.toggleAttribute('data-news', news);
  if (news) button.setAttribute('aria-description', 'Details updated');
  else button.removeAttribute('aria-description');
}

function sync(doc, key, open) {
  for (const button of doc.querySelectorAll?.('.cover-deep-toggle') ?? []) {
    if (button.dataset.coverDiveScope !== key) continue;
    const body = button.closest('.dossier-cover')?.querySelector('.cover-deep-body');
    if (body) show(button, body, open);
  }
}

function preferences(doc) {
  if (documents.has(doc)) return documents.get(doc);
  const kept = new Map();
  documents.set(doc, kept);
  doc.defaultView?.addEventListener?.('storage', event => {
    if (event.key !== null && !kept.has(event.key)) return;
    for (const key of kept.keys()) if (event.key === null || event.key === key) {
      const open = event.newValue === 'open';
      kept.set(key, open);
      sync(doc, key, open);
    }
  });
  return kept;
}

export function coverDeepDive(doc, { viewer, rootId }) {
  // A dossier keeps its root message when it moves to another topic.
  const key = viewer && rootId ? PREFIX + JSON.stringify([viewer, rootId]) : null;
  const kept = preferences(doc);
  if (key && !kept.has(key)) {
    let open = false;
    try { open = doc.defaultView?.localStorage?.getItem(key) === 'open'; }
    catch { /* Private browsing can deny local storage. */ }
    kept.set(key, open);
  }
  const body = doc.createElement('div');
  body.id = 'cover-deep-' + ++nextDive;
  body.className = 'cover-deep-body';
  const button = doc.createElement('button');
  button.type = 'button';
  const row = doc.createElement('div');
  row.className = 'cover-deep-row';
  row.append(button);
  button.className = 'cover-deep-toggle';
  button.textContent = 'Deep dive';
  button.setAttribute('aria-controls', body.id);
  if (key) button.dataset.coverDiveScope = key;
  show(button, body, kept.get(key) ?? false);
  button.onkeydown = event => {
    if (event.key === 'Enter' || event.key === ' ') event.stopPropagation();
  };
  const setOpen = open => {
    show(button, body, open);
    if (!key) return;
    kept.set(key, open);
    try {
      const storage = doc.defaultView?.localStorage;
      if (open) storage?.setItem(key, 'open');
      else storage?.removeItem(key);
    } catch { /* Keep the in-document choice even when writes are denied. */ }
    sync(doc, key, open);
  };
  button.onclick = event => {
    event.stopPropagation();
    setOpen(body.hidden);
  };
  return { row, button, body, open: () => setOpen(true), news: () => setNews(button, body.hidden && !!body.children.length) };
}

export function coverSection(doc, heading) {
  const section = doc.createElement('div');
  section.className = 'cover-section';
  const summary = doc.createElement('div');
  summary.className = 'cover-section-heading';
  summary.setAttribute('role', 'heading');
  summary.setAttribute('aria-level', '3');
  summary.append(heading);
  const body = doc.createElement('div');
  body.className = 'cover-section-body';
  section.append(summary, body);
  return { section, summary, body };
}

export function coverChoiceSections(sheet) {
  const counts = new Map();
  for (const table of sheet.querySelectorAll('.cover-row-choice-table')) {
    const rows = coverRowChoiceCount(table);
    for (let section = table.closest('.cover-section'); rows && section;
      section = section.parentNode?.closest('.cover-section')) {
      counts.set(section, (counts.get(section) ?? 0) + rows);
    }
  }
  return counts;
}

// Decorate the formatter's own nodes so words, links and source positions
// remain available to selection and copy.
function drawChecklist(doc, node, block) {
  if (block?.kind !== 'list' || !block.items.length || !block.items.every(item => item.task)) return null;
  node.dataset.coverShape = 'checks';
  const markers = Array.from(node.querySelectorAll('.md-marker'));
  for (const [index, item] of block.items.entries()) {
    const marker = markers[index];
    replaceListMarker(doc, marker, item.task === 'done' ? '✓' : '○');
    marker.setAttribute('aria-label', item.task === 'done' ? 'Complete' : 'Open');
  }
}

function drawTrack(doc, node, block) {
  if (block?.kind !== 'table') return;
  const headers = block.head.cells.map(cell => cell.text.trim());
  const step = headers.indexOf('Step'), state = headers.indexOf('State');
  if (step < 0 || state < 0) return;
  const current = block.rows.findIndex(row => /^now$/i.test(row.cells[state]?.text.trim()) && row.cells[step]?.text.trim());
  const list = doc.createElement('ol');
  list.className = 'md-block cover-track';
  list.dataset.coverShape = 'track';
  list.setAttribute('role', 'list');
  const rows = node.querySelector('tbody').children;
  for (const [index, row] of Array.from(rows).entries()) {
    const item = inheritSourceSpan(doc.createElement('li'), row);
    item.className = 'cover-track-step';
    if (/^done$/i.test(block.rows[index].cells[state]?.text.trim())) item.dataset.state = 'done';
    if (index === current) item.setAttribute('aria-current', 'step');
    for (const [column, cell] of block.rows[index].cells.entries()) {
      if (!cell.text.trim()) continue;
      const words = row.children[column].querySelector('.md-cell');
      words.classList.toggle('cover-track-name', column === step);
      item.append(words);
    }
    list.append(item);
  }
  return list;
}

function drawSlotStrip(doc, node, block) {
  if (block.kind !== 'table' || block.head.cells[0]?.text.trim() !== 'Slot') return null;
  const strip = doc.createElement('ol');
  strip.className = 'md-block cover-slot-strip';
  strip.dataset.coverShape = 'strip';
  strip.setAttribute('role', 'list');
  const rows = node.querySelector('tbody').children;
  for (const [index, row] of Array.from(rows).entries()) {
    const box = inheritSourceSpan(doc.createElement('li'), row);
    box.className = 'cover-slot-box';
    if (/^now$/i.test(block.rows[index].cells[0]?.text.trim())) {
      box.dataset.coverNow = '';
      box.setAttribute('aria-current', 'step');
    }
    const slot = row.children[0]?.querySelector('.md-cell');
    if (slot) {
      slot.classList.add('cover-slot-label');
      box.append(slot);
    }
    const detail = doc.createElement('span');
    detail.className = 'cover-slot-detail';
    for (const [column, cell] of block.rows[index].cells.entries()) {
      if (column === 0 || !cell.text.trim()) continue;
      if (detail.children.length) detail.append(' · ');
      detail.append(row.children[column].querySelector('.md-cell'));
    }
    if (detail.children.length) {
      inheritSourceSpan(detail, detail.children[0], detail.children[detail.children.length - 1]);
      box.append(detail);
    }
    strip.append(box);
  }
  return strip;
}

function shapeSection(doc, nodes, blocks, start, end, field) {
  if (end - start === 1) drawChecklist(doc, nodes[start], blocks[start]);
  const heading = blocks[start - 1];
  let bars = heading && barsMarker.exec(heading.words.text);
  for (let index = start; index < end; index++) {
    const chart = bars && drawBarTable(doc, nodes[index], blocks[index], bars[1]);
    if (chart) {
      const label = inheritSourceSpan(doc.createElement('span'), nodes[start - 1]);
      label.className = nodes[start - 1].className;
      label.append(...inlineNodes(heading.words.slice(0, bars.index), { doc }));
      nodes[start - 1] = label;
      nodes[index] = chart;
      bars = null;
      continue;
    }
    const strip = drawSlotStrip(doc, nodes[index], blocks[index]);
    if (strip) {
      nodes[index] = strip;
      continue;
    }
    const track = drawTrack(doc, nodes[index], blocks[index]);
    if (!track) {
      shapeCoverTable(nodes[index], blocks[index], field);
      prepareCoverRowChoices(doc, nodes[index], blocks[index]);
      continue;
    }
    nodes[index] = track;
  }
}

// A heading starts a new shape section in both standing words and fields.
export function coverShapeNodes(doc, nodes, blocks, field) {
  let heading = -1;
  for (let index = 0; index <= blocks.length; index++) {
    if (index < blocks.length && blocks[index].kind !== 'heading') continue;
    shapeSection(doc, nodes, blocks, heading + 1, index, field);
    heading = index;
  }
}

// A token keeps its authored, selectable words. The stage beside it can
// change independently when the cover's reader-filtered item list refreshes.
export function wrapCoverItemReferences(doc, root) {
  for (const child of [...(root.childNodes ?? [])]) {
    if (child.nodeType !== 3) {
      if (!['A', 'BUTTON', 'CODE', 'PRE'].includes(child.tagName)) wrapCoverItemReferences(doc, child);
      continue;
    }
    let at = 0;
    for (const match of child.data.matchAll(/(?<![\p{L}\p{N}_:])item:([1-9][0-9]*)(?![\p{L}\p{N}_])/gu)) {
      const start = match.index, end = start + match[0].length;
      const words = sliceFormattedText(doc, child, start, end);
      if (!words) break;
      const badge = markSourceDecoration(doc.createElement('span'), sourcePosition(child, end, true, false));
      badge.className = 'cover-bound-stage';
      badge.dataset.coverItemNumber = match[1];
      badge.hidden = true;
      if (at < start) root.insertBefore(sliceFormattedText(doc, child, at, start), child);
      root.insertBefore(words, child);
      root.insertBefore(badge, child);
      at = end;
    }
    if (!at) continue;
    if (at < child.data.length) root.insertBefore(sliceFormattedText(doc, child, at, child.data.length), child);
    child.remove();
  }
}

export function refreshCoverItemStages(sheet, items) {
  const states = new Map();
  for (const item of items ?? []) {
    const key = String(item.number);
    states.set(key, states.has(key) ? null : item.state);
  }
  for (const badge of sheet.querySelectorAll('.cover-bound-stage')) {
    const state = states.get(badge.dataset.coverItemNumber);
    const words = state ? `◉ ${state}` : '';
    if (badge.textContent !== words) {
      badge.textContent = words;
      badge.setAttribute('aria-description', state ?? '');
    }
    badge.hidden = !state;
  }
}

// Group the existing painter's nodes, keeping their source maps/links/marks.
// A heading owns through the next heading of the same or higher level (14897).
export function coverSectionNodes(text, { doc }) {
  const nodes = formatNodes(text, { doc, copyFences: true });
  const blocks = parseBlocks(text, { coverFragments: true });
  coverShapeNodes(doc, nodes, blocks);
  const evidence = foldCoverEvidence(doc, nodes, blocks);
  const output = [], parents = [];
  const append = node => parents.length ? parents.at(-1).body.append(node) : output.push(node);
  for (const [index, node] of nodes.entries()) {
    if (evidence.has(index)) continue;
    const heading = blocks[index]?.kind === 'heading' ? blocks[index] : null;
    if (!heading) { append(node); continue; }
    while (parents.length && parents.at(-1).level >= heading.level) parents.pop();
    const marker = /[ \t]+\{folded\}$/.exec(heading.words.text);
    let label = node;
    if (marker && marker.index > 0) {
      // Reuse mapped inline words from the parser. Never shift the remaining
      // source or retain a parent source span that includes the annotation.
      label = doc.createElement('span'); label.className = node.className;
      label.append(...inlineNodes(heading.words.slice(0, marker.index), { doc }));
    }
    const { section, body } = coverSection(doc, label);
    append(section); parents.push({ level: heading.level, body });
  }
  return output;
}
