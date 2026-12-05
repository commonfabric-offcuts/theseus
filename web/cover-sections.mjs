// Viewer/device preferences only. Core's cover words and revision are untouched.
import { parseBlocks, formatNodes, inlineNodes } from './message-format.mjs';

const documents = new WeakMap();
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
  if (key) {
    section.dataset.coverFoldScope = key; section.dataset.coverFoldSection = sectionId;
    section.addEventListener('toggle', () => {
      const current = kept.get(key);
      if (section.open === (current.get(sectionId) ?? initiallyOpen)) return;
      current.set(sectionId, section.open);
      try {
        doc.defaultView?.localStorage.setItem(key, JSON.stringify([...current].map(([id, open]) => open ? { section: id, open: true } : id)));
      } catch { /* A refused preference write keeps the in-document choice. */ }
      sync(doc, key, current);
    });
  }
  return { section, summary, body };
}

// Decorate the formatter's own nodes so words, links and source positions
// remain available to selection and copy.
function checklistProgress(doc, node, block) {
  if (block?.kind !== 'list' || !block.items.length || !block.items.every(item => item.task)) return null;
  node.dataset.coverShape = 'checks';
  const done = block.items.filter(item => item.task === 'done').length;
  const progress = `${done} of ${block.items.length}`;
  const count = doc.createElement('span');
  count.className = 'cover-check-progress';
  count.textContent = progress;
  count.setAttribute('aria-label', `${progress} checks complete`);
  return count;
}

function drawTrack(node, block) {
  if (block?.kind !== 'table') return;
  const headers = block.head.cells.map(cell => cell.text.trim());
  const step = headers.indexOf('Step'), state = headers.indexOf('State');
  if (step < 0 || state < 0) return;
  node.dataset.coverShape = 'track';
  const current = block.rows.findIndex(row => row.cells[state]?.text.trim() === 'now' && row.cells[step]?.text.trim());
  const rows = node.querySelector('tbody').children;
  for (const [index, row] of Array.from(rows).entries()) {
    const label = row.children[step];
    if (!label) continue;
    label.dataset.coverStep = '';
    if (index === current) row.setAttribute('aria-current', 'step');
  }
}

export function coverShapeNodes(doc, nodes, blocks) {
  for (const [index, block] of blocks.entries()) drawTrack(nodes[index], block);
  return blocks.length === 1 ? checklistProgress(doc, nodes[0], blocks[0]) : null;
}

// Group the existing painter's nodes, keeping their source maps/links/marks.
// A heading owns through the next heading of the same or higher level (14897).
export function coverSectionNodes(text, { doc, viewer, topicId, rootId }) {
  const nodes = formatNodes(text, { doc });
  const blocks = parseBlocks(text);
  const firstHeading = blocks.findIndex(block => block.kind === 'heading');
  if (firstHeading < 0) {
    const progress = coverShapeNodes(doc, nodes, blocks);
    return progress ? [progress, ...nodes] : nodes;
  }
  const output = [], parents = [], occurrences = new Map();
  if (firstHeading === 1) {
    const progress = checklistProgress(doc, nodes[0], blocks[0]);
    if (progress) output.push(progress);
  }
  const append = node => parents.length ? parents.at(-1).body.append(node) : output.push(node);
  for (const [index, node] of nodes.entries()) {
    const heading = blocks[index]?.kind === 'heading' ? blocks[index] : null;
    if (!heading) {
      drawTrack(node, blocks[index]);
      append(node);
      continue;
    }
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
    const nextHeading = blocks[index + 2];
    if (!nextHeading || nextHeading.kind === 'heading') {
      const progress = checklistProgress(doc, nodes[index + 1], blocks[index + 1]);
      if (progress) summary.append(progress);
    }
    append(section); parents.push({ level: heading.level, body });
  }
  return output;
}
