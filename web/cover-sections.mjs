// Viewer/device preferences only. Core's cover words and revision are untouched.
import { parseBlocks, formatNodes, inlineNodes, inheritSourceSpan, markSourceDecoration, replaceListMarker, sliceFormattedText, sourcePosition } from './message-format.mjs';
import { foldCoverEvidence } from './cover-evidence-folds.mjs';
import { coverRowChoiceCount, prepareCoverRowChoices } from './cover-row-choices.mjs';

const documents = new WeakMap();
const disclosures = new WeakMap();
const PREFIX = 'theseus:cover-sections:1:';
function readChoices(doc, key) {
  try {
    const value = JSON.parse(doc.defaultView?.localStorage.getItem(key) ?? 'null');
    const choices = new Map();
    for (const entry of Array.isArray(value) ? value : []) {
      if (typeof entry === 'string') choices.set(entry, false); // 1006 closed choices.
      else if (entry && typeof entry.section === 'string' && entry.open === true) choices.set(entry.section, true);
    }
    return choices;
  } catch { return new Map(); }
}
function show(section, open) {
  if (!open && section.children[1]?.contains?.(section.ownerDocument?.activeElement)) section.children[0].focus({ preventScroll: true });
  section.open = open;
}
function sync(doc, key, choices) {
  for (const node of doc.querySelectorAll?.('.cover-section') ?? []) {
    if (node.dataset.coverFoldScope === key) show(node, choices.get(node.dataset.coverFoldSection) ?? node.dataset.coverFoldDefault === 'true');
  }
}
function preferences(doc) {
  if (documents.has(doc)) return documents.get(doc);
  const kept = new Map(); documents.set(doc, kept);
  doc.defaultView?.addEventListener?.('storage', event => {
    if (event.key !== null && !event.key.startsWith(PREFIX)) return;
    for (const key of kept.keys()) if (event.key === null || event.key === key) {
      const choices = readChoices(doc, key); kept.set(key, choices); sync(doc, key, choices);
    }
  });
  return kept;
}

// Authored sections and generated items share exactly one preference owner.
export function coverDisclosure(heading, { doc, viewer, topicId, rootId, sectionId, initiallyOpen = true }) {
  const key = viewer && rootId ? PREFIX + JSON.stringify([viewer, topicId ?? null, rootId]) : null;
  const kept = preferences(doc);
  if (key && !kept.has(key)) kept.set(key, readChoices(doc, key));
  const section = doc.createElement('details'); section.className = 'cover-section';
  const summary = doc.createElement('summary'); summary.className = 'cover-section-heading'; summary.append(heading);
  const body = doc.createElement('div'); body.className = 'cover-section-body';
  section.append(summary, body); section.dataset.coverFoldDefault = String(initiallyOpen);
  section.open = (key ? kept.get(key).get(sectionId) : undefined) ?? initiallyOpen;
  const remember = () => {
    if (!key) return;
    const current = kept.get(key);
    if (section.open === (current.get(sectionId) ?? section.dataset.coverFoldDefault === 'true')) return;
    current.set(sectionId, section.open);
    try {
      doc.defaultView?.localStorage.setItem(key, JSON.stringify([...current].map(([id, open]) => open ? { section: id, open: true } : id)));
    } catch { /* A refused preference write keeps the in-document choice. */ }
    sync(doc, key, current);
  };
  if (key) {
    section.dataset.coverFoldScope = key; section.dataset.coverFoldSection = sectionId;
    section.addEventListener('toggle', remember);
  }
  const setDefault = open => {
    if (section.dataset.coverFoldDefault === String(open)) return;
    // A native toggle may precede its event. Save that choice under the old default.
    remember();
    section.dataset.coverFoldDefault = String(open);
    show(section, kept.get(key)?.get(sectionId) ?? open);
  };
  disclosures.set(section, { initiallyOpen, setDefault, count: null });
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

export function refreshCoverChoiceSections(doc, sheet, counts) {
  for (const section of sheet.querySelectorAll('.cover-section')) {
    const disclosure = disclosures.get(section);
    const rows = counts?.get(section);
    if (!disclosure || !rows && !disclosure.count) continue;
    disclosure.setDefault(Boolean(rows) || disclosure.initiallyOpen);
    if (!rows) {
      disclosure.count.remove();
      disclosure.count = null;
      continue;
    }
    if (!disclosure.count) {
      disclosure.count = markSourceDecoration(doc.createElement('span'));
      disclosure.count.className = 'cover-choice-count';
      section.children[0].append(disclosure.count);
    }
    const label = `· ${rows} ${rows === 1 ? 'row' : 'rows'} to choose`;
    if (disclosure.count.textContent !== label) disclosure.count.textContent = label;
  }
}

// Decorate the formatter's own nodes so words, links and source positions
// remain available to selection and copy.
function shapeProgress(doc, progress, label, shape) {
  const count = doc.createElement('span');
  count.className = 'cover-shape-progress';
  count.dataset.shape = shape;
  count.textContent = progress;
  count.setAttribute('aria-label', `${label} ${progress}`);
  return count;
}

function checklistProgress(doc, node, block) {
  if (block?.kind !== 'list' || !block.items.length || !block.items.every(item => item.task)) return null;
  node.dataset.coverShape = 'checks';
  const markers = Array.from(node.querySelectorAll('.md-marker'));
  for (const [index, item] of block.items.entries()) {
    const marker = markers[index];
    replaceListMarker(doc, marker, item.task === 'done' ? '✓' : '○');
    marker.setAttribute('aria-label', item.task === 'done' ? 'Complete' : 'Open');
  }
  const done = block.items.filter(item => item.task === 'done').length;
  return shapeProgress(doc, `${done} of ${block.items.length}`, 'Checks complete', 'checks');
}

function drawTrack(doc, node, block) {
  if (block?.kind !== 'table') return;
  const headers = block.head.cells.map(cell => cell.text.trim());
  const step = headers.indexOf('Step'), state = headers.indexOf('State');
  if (step < 0 || state < 0) return;
  const current = block.rows.findIndex(row => row.cells[state]?.text.trim() === 'now' && row.cells[step]?.text.trim());
  const list = doc.createElement('ol');
  list.className = 'md-block cover-track';
  list.dataset.coverShape = 'track';
  list.setAttribute('role', 'list');
  const rows = node.querySelector('tbody').children;
  for (const [index, row] of Array.from(rows).entries()) {
    const item = inheritSourceSpan(doc.createElement('li'), row);
    item.className = 'cover-track-step';
    if (block.rows[index].cells[state]?.text.trim() === 'done') item.dataset.state = 'done';
    if (index === current) item.setAttribute('aria-current', 'step');
    for (const [column, cell] of block.rows[index].cells.entries()) {
      if (!cell.text.trim()) continue;
      const words = row.children[column].querySelector('.md-cell');
      words.classList.toggle('cover-track-name', column === step);
      item.append(words);
    }
    list.append(item);
  }
  return { list, progress: current >= 0 ? shapeProgress(doc, `${current + 1} of ${rows.length}`, 'Current step', 'track') : null };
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

function drawBarTable(doc, node, block) {
  if (block.kind !== 'table' || block.head.cells.length !== 2 || !block.rows.length) return null;
  const entries = block.rows.map(row => row.cells.map(cell => cell.text.trim()));
  const numbers = [];
  let low = 0, high = 0;
  for (const cells of entries) {
    const [label, raw] = cells;
    if (cells.length !== 2 || !label || !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(raw)) return null;
    const value = Number(raw);
    if (!Number.isFinite(value)) return null;
    numbers.push(value);
    low = Math.min(low, value);
    high = Math.max(high, value);
  }
  const scale = Math.max(-low, high) || 1;
  low /= scale;
  high /= scale;
  const span = high - low || 1;
  const chart = doc.createElement('ol');
  chart.className = 'md-block cover-bars-chart';
  chart.dataset.coverShape = 'bars';
  chart.setAttribute('role', 'list');
  let expanded = null;
  for (const [index, row] of Array.from(node.querySelector('tbody').children).entries()) {
    const column = doc.createElement('li');
    column.className = 'cover-bar-column';
    const button = doc.createElement('button');
    button.type = 'button';
    button.className = 'cover-bar-button';
    button.setAttribute('aria-label', entries[index].join(' · '));
    button.setAttribute('aria-expanded', 'false');
    button.addEventListener('click', () => {
      const show = expanded !== button;
      expanded?.setAttribute('aria-expanded', 'false');
      expanded = show ? button : null;
      expanded?.setAttribute('aria-expanded', 'true');
    });
    const bar = doc.createElement('span');
    bar.className = 'cover-bar-mark';
    bar.setAttribute('aria-hidden', 'true');
    const value = numbers[index] / scale;
    bar.style.setProperty('--bar-start', `${100 * (Math.min(0, value) - low) / span}%`);
    bar.style.setProperty('--bar-size', `${100 * Math.abs(value) / span}%`);
    const readout = inheritSourceSpan(doc.createElement('span'), row);
    readout.className = 'cover-bar-readout';
    readout.append(row.children[0].querySelector('.md-cell'), ' · ', row.children[1].querySelector('.md-cell'));
    button.append(bar);
    column.append(button, readout);
    chart.append(column);
  }
  return chart;
}

function shapeSection(doc, nodes, blocks, start, end) {
  let progress = end - start === 1 ? checklistProgress(doc, nodes[start], blocks[start]) : null;
  const heading = blocks[start - 1];
  let bars = heading && /[ \t]+\{bars\}$/.exec(heading.words.text);
  for (let index = start; index < end; index++) {
    const chart = bars && drawBarTable(doc, nodes[index], blocks[index]);
    if (chart) {
      const label = inheritSourceSpan(doc.createElement('span'), nodes[start - 1]);
      label.className = nodes[start - 1].className;
      label.append(...inlineNodes(heading.words.slice(0, bars.index), { doc }));
      nodes[start - 1] = label;
      nodes[index] = chart;
      progress = shapeProgress(doc, String(chart.children.length), 'Bars', 'bars');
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
      prepareCoverRowChoices(doc, nodes[index], blocks[index]);
      continue;
    }
    nodes[index] = track.list;
    progress ??= track.progress;
  }
  return progress;
}

// A heading starts a new shape section in both standing words and fields.
export function coverShapeNodes(doc, nodes, blocks) {
  const headings = new Map();
  let heading = -1;
  for (let index = 0; index <= blocks.length; index++) {
    if (index < blocks.length && blocks[index].kind !== 'heading') continue;
    const progress = shapeSection(doc, nodes, blocks, heading + 1, index);
    if (progress) headings.set(heading, progress);
    heading = index;
  }
  return headings;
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
export function coverSectionNodes(text, { doc, viewer, topicId, rootId }) {
  const nodes = formatNodes(text, { doc });
  const blocks = parseBlocks(text, { coverFragments: true });
  const progress = coverShapeNodes(doc, nodes, blocks);
  const evidence = foldCoverEvidence(doc, nodes, blocks);
  const output = [], parents = [], occurrences = new Map();
  const prefixProgress = progress.get(-1);
  if (prefixProgress) output.push(prefixProgress);
  const append = node => parents.length ? parents.at(-1).body.append(node) : output.push(node);
  for (const [index, node] of nodes.entries()) {
    if (evidence.has(index)) continue;
    const heading = blocks[index]?.kind === 'heading' ? blocks[index] : null;
    if (!heading) { append(node); continue; }
    while (parents.length && parents.at(-1).level >= heading.level) parents.pop();
    const marker = /[ \t]+\{folded\}$/.exec(heading.words.text);
    let label = node, source = text.slice(heading.start, heading.end);
    if (marker && marker.index > 0) {
      // Reuse mapped inline words from the parser. Never shift the remaining
      // source or retain a parent source span that includes the annotation.
      label = doc.createElement('span'); label.className = node.className;
      label.append(...inlineNodes(heading.words.slice(0, marker.index), { doc }));
      source = text.slice(heading.start, heading.words.at(marker.index)) + text.slice(heading.words.end(), heading.end);
    }
    const name = JSON.stringify([heading.level, source]);
    const occurrence = occurrences.get(name) ?? 0; occurrences.set(name, occurrence + 1);
    const sectionId = JSON.stringify([name, occurrence]);
    const { section, summary, body } = coverDisclosure(label, { doc, viewer, topicId, rootId, sectionId, initiallyOpen: !(marker && marker.index > 0) });
    const position = progress.get(index);
    if (position) summary.append(position);
    append(section); parents.push({ level: heading.level, body });
  }
  return output;
}
