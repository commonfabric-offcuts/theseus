// Viewer/device preferences only. Core's cover words and revision are untouched.
import { parseBlocks, formatNodes, inlineNodes, inheritSourceSpan, markSourceDecoration, replaceListMarker, sliceFormattedText, sourcePosition } from './message-format.mjs';
import { barsMarker, drawBarTable, shapeCoverTable } from './cover-visuals.mjs';
import { foldCoverEvidence } from './cover-evidence-folds.mjs';
import { coverRowChoiceCount, prepareCoverRowChoices } from './cover-row-choices.mjs';

// Outer and inner folds use their original, independent preference keys.
const documents = new WeakMap();
const dives = new WeakMap();
const disclosures = new WeakMap();
const PREFIX = 'theseus:cover-deep-dive:1:';
const SECTIONS = 'theseus:cover-sections:1:';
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
      if (key.startsWith(SECTIONS)) {
        const choices = readChoices(doc, key);
        kept.set(key, choices);
        syncSections(doc, key, choices);
        continue;
      }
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
  const setOpen = (open, { save = true } = {}) => {
    show(button, body, open);
    if (!key || !save) return;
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
  const open = options => setOpen(true, options);
  dives.set(body, open);
  return { row, button, body, open, news: () => setNews(button, body.hidden && !!body.children.length) };
}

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

// Jumps reveal only the destination in this copy. A preview already above
// Deep dive must leave the switch and all the sections where they were.
export function revealCoverDetails(target) {
  const body = target?.closest?.('.cover-deep-body');
  if (!body) return;
  if (body.hidden) dives.get(body)?.({ save: false });
  for (let node = target.parentNode; node && node !== body; node = node.parentNode) {
    disclosures.get(node)?.reveal();
  }
}

function syncSections(doc, key, choices, changed) {
  for (const node of doc.querySelectorAll?.('.cover-section') ?? []) {
    const id = node.dataset.coverFoldSection;
    if (node.dataset.coverFoldScope !== key || (changed && changed !== id)) continue;
    disclosures.get(node)?.show(choices.get(id) ?? node.dataset.coverFoldDefault === 'true');
  }
}

// Authored sections and generated items share exactly one preference owner.
export function coverDisclosure(heading, { doc, viewer, topicId, rootId, sectionId, initiallyOpen = true }) {
  const key = viewer && rootId ? SECTIONS + JSON.stringify([viewer, topicId ?? null, rootId]) : null;
  const kept = preferences(doc);
  if (key && !kept.has(key)) kept.set(key, readChoices(doc, key));
  const section = doc.createElement('details'); section.className = 'cover-section';
  const summary = doc.createElement('summary'); summary.className = 'cover-section-heading'; summary.append(heading);
  const body = doc.createElement('div'); body.className = 'cover-section-body';
  section.append(summary, body); section.dataset.coverFoldDefault = String(initiallyOpen);
  section.open = (key ? kept.get(key).get(sectionId) : undefined) ?? initiallyOpen;
  // Native toggle is queued and can coalesce with a second change. Ignore
  // the jump's opening event, but still honor a reader who already reversed it.
  let transient = false, lastOpen = section.open;
  const restoreFocus = () => {
    if (body.contains?.(doc.activeElement)) summary.focus({ preventScroll: true });
  };
  const show = open => {
    if (!open) restoreFocus();
    lastOpen = section.open = open;
  };
  const reveal = () => {
    if (section.open) return;
    transient = true;
    section.open = true;
  };
  const remember = () => {
    if (!key || (transient && section.open) || section.open === lastOpen) return;
    lastOpen = section.open;
    const current = kept.get(key);
    if (section.open === (current.get(sectionId) ?? section.dataset.coverFoldDefault === 'true')) return;
    current.set(sectionId, section.open);
    try {
      doc.defaultView?.localStorage.setItem(key, JSON.stringify([...current].map(([id, open]) => open ? { section: id, open: true } : id)));
    } catch { /* A refused preference write keeps the in-document choice. */ }
    syncSections(doc, key, current, sectionId);
  };
  if (key) {
    section.dataset.coverFoldScope = key; section.dataset.coverFoldSection = sectionId;
  }
  section.addEventListener('toggle', () => {
    if (!section.open) restoreFocus();
    remember();
    lastOpen = section.open;
    transient = false;
  });
  const setDefault = open => {
    if (section.dataset.coverFoldDefault === String(open)) return;
    // A native toggle may precede its event. Save that choice under the old default.
    remember();
    section.dataset.coverFoldDefault = String(open);
    show(kept.get(key)?.get(sectionId) ?? open);
  };
  disclosures.set(section, { initiallyOpen, setDefault, show, reveal, count: null });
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
export function coverSectionNodes(text, { doc, viewer, topicId, rootId }) {
  const nodes = formatNodes(text, { doc, copyFences: true });
  const blocks = parseBlocks(text, { coverFragments: true });
  coverShapeNodes(doc, nodes, blocks);
  const evidence = foldCoverEvidence(doc, nodes, blocks);
  const output = [], parents = [], occurrences = new Map();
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
    const { section, body } = coverDisclosure(label, { doc, viewer, topicId, rootId, sectionId, initiallyOpen: !(marker && marker.index > 0) });
    append(section); parents.push({ level: heading.level, body });
  }
  return output;
}
