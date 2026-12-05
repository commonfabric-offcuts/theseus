import { inlineNodes } from './message-format.mjs';

let nextEvidenceId = 0;

function fragmentOfHeading(heading, node) {
  const label = node.classList.contains('md-heading') ? node : node.querySelector('.md-heading') ?? node;
  return (label.textContent || heading.words.text).replace(/[ \t]+\{(?:bars|folded)\}$/, '')
    .trim().normalize('NFC').toLowerCase().replace(/[^\p{L}\p{M}\p{N}\s_-]/gu, '').replace(/\s+/g, '-');
}

function fragmentKey(fragment) {
  try { return decodeURIComponent(fragment).normalize('NFC'); } catch { return null; }
}

function evidenceHeadings(nodes, blocks) {
  const headings = new Map(), parents = [];
  for (const [index, block] of blocks.entries()) {
    if (block.kind !== 'heading') continue;
    while (parents.length && parents.at(-1).level >= block.level) parents.pop().end = index;
    const heading = { index, level: block.level, end: blocks.length };
    const key = fragmentOfHeading(block, nodes[index]);
    if (key) headings.set(key, headings.has(key) ? null : heading);
    parents.push(heading);
  }
  return headings;
}

// One heading can be mounted once. Repeated references, overlapping evidence,
// or evidence containing a referencing table keep their ordinary cover words.
export function foldCoverEvidence(doc, nodes, blocks) {
  if (!blocks.some(block => block.kind === 'table' && block.rows.some(row => row.fragmentLinks?.some(links => links.length)))) return new Set();
  const headings = evidenceHeadings(nodes, blocks);
  const candidates = new Map(), referringTables = new Set();
  for (const [tableIndex, block] of blocks.entries()) {
    if (block.kind !== 'table' || !nodes[tableIndex].classList.contains('md-table-wrap')) continue;
    const rows = nodes[tableIndex].querySelector('tbody').children;
    for (const [rowIndex, row] of block.rows.entries()) {
      for (const [column, links] of (row.fragmentLinks ?? []).entries()) {
        const cell = rows[rowIndex]?.children[column];
        if (!cell || cell.querySelector('.cover-row-choice-group')) continue;
        for (const link of links) {
          const heading = headings.get(fragmentKey(link.fragment));
          if (!heading || (heading.index <= tableIndex && tableIndex < heading.end)) continue;
          const match = { tableIndex, rowIndex, column, heading, link };
          candidates.set(heading, candidates.has(heading) ? null : match);
          referringTables.add(tableIndex);
        }
      }
    }
  }
  const matches = [...candidates.values()].filter(match => match &&
    ![...referringTables].some(index => match.heading.index < index && index < match.heading.end))
    .sort((a, b) => a.heading.index - b.heading.index);
  const consumed = new Set(), tables = new Map();
  let endOfOverlap = -1;
  for (const [index, match] of matches.entries()) {
    const { heading, link, tableIndex, rowIndex, column } = match;
    if (heading.index < endOfOverlap) continue;
    if (matches[index + 1]?.heading.index < heading.end) {
      endOfOverlap = heading.end;
      continue;
    }
    if (!tables.has(tableIndex)) {
      const body = nodes[tableIndex].querySelector('tbody');
      tables.set(tableIndex, { body, rows: [...body.children], cells: new Map() });
    }
    const { body, rows, cells } = tables.get(tableIndex);
    const row = rows[rowIndex], cell = row.children[column].querySelector('.md-cell');
    const detail = doc.createElement('tr'), region = doc.createElement('td'), toggle = doc.createElement('button');
    const id = 'cover-evidence-' + ++nextEvidenceId;
    region.id = id;
    region.colSpan = [...row.children].reduce((width, current) => width + (current.colSpan || 1), 0);
    detail.className = 'cover-evidence-row';
    detail.hidden = true;
    toggle.type = 'button';
    toggle.className = 'cover-evidence-toggle';
    toggle.setAttribute('aria-controls', id);
    toggle.setAttribute('aria-expanded', 'false');
    toggle.onclick = event => {
      event.stopPropagation();
      detail.hidden = !detail.hidden;
      toggle.setAttribute('aria-expanded', String(!detail.hidden));
    };
    toggle.onkeydown = event => event.stopPropagation();
    detail.append(region);
    body.insertBefore(detail, rows[rowIndex + 1] ?? null);
    for (let i = heading.index; i < heading.end; i++) {
      region.append(nodes[i]);
      consumed.add(i);
    }
    if (!cells.has(cell)) cells.set(cell, { words: blocks[tableIndex].rows[rowIndex].cells[column], controls: new Map() });
    cells.get(cell).controls.set(link.start, toggle);
  }
  for (const { cells } of tables.values()) {
    for (const [node, { words, controls }] of cells) {
      node.replaceChildren(...inlineNodes(words, { doc, coverFragmentControls: controls }));
    }
  }
  return consumed;
}
