import { formatNodes } from './message-format.mjs';

const fieldLabels = {
  stands: 'Where it stands', waiting: 'Waits', payload: 'Payload', nature: 'Kind', done_when: 'Done when',
};

export function coverRevisionFieldLabel(key) {
  return key.startsWith('section.') ? key.charAt(8).toUpperCase() + key.slice(9) : fieldLabels[key];
}

function tables(nodes) {
  return nodes.filter(node => node.matches?.('.md-table-wrap, .md-table'));
}

function omitSharedRows(first, second) {
  const rows = table => [...table.querySelectorAll('tbody > tr')];
  const oldRows = rows(first), newRows = rows(second);
  const shared = oldRows.map((row, index) => row.isEqualNode(newRows[index] ?? null));
  shared.forEach((same, index) => {
    if (same) {
      oldRows[index].remove();
      newRows[index].remove();
    }
  });
  const headsMatch = first.querySelector('thead').isEqualNode(second.querySelector('thead'));
  return headsMatch && shared.length === newRows.length && shared.every(Boolean);
}

function changedWords(doc, before, after) {
  const oldWords = before === null ? [] : formatNodes(before, { doc });
  const newWords = after === null ? [] : formatNodes(after, { doc });
  const oldTables = tables(oldWords), newTables = tables(newWords);
  const unchanged = new Set();
  oldTables.forEach((table, index) => {
    const next = newTables[index];
    if (next && omitSharedRows(table, next)) {
      unchanged.add(table);
      unchanged.add(next);
    }
  });
  return [oldWords, newWords].map(nodes => nodes.filter(node => !unchanged.has(node)));
}

export function drawCoverRevision(doc, changes) {
  return changes.flatMap(({ field, before, after }) => {
    const label = coverRevisionFieldLabel(field);
    if (!label || before !== null && typeof before !== 'string' || after !== null && typeof after !== 'string') return [];
    const group = doc.createElement('section');
    group.className = 'stack-cover-change';
    const heading = doc.createElement('h4');
    heading.textContent = label;
    group.append(heading);
    const [oldWords, newWords] = changedWords(doc, before, after);
    if (oldWords.length) {
      const removed = doc.createElement('del');
      removed.append(...oldWords);
      group.append(removed);
    }
    if (newWords.length) {
      const added = doc.createElement('div');
      added.className = 'stack-cover-change-current';
      added.append(...newWords);
      group.append(added);
    }
    return [group];
  });
}
