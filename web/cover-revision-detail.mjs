import { formatNodes } from './message-format.mjs';
import { script } from './page-changes.mjs';

const fieldLabels = {
  stands: 'Where it stands', waiting: 'Waits', payload: 'Payload', hero: 'Hero picture', nature: 'Kind', done_when: 'Done when',
};

export function coverRevisionFieldLabel(key) {
  return key.startsWith('section.') ? key.charAt(8).toUpperCase() + key.slice(9) : fieldLabels[key];
}

export function coverRevisionLabels(item) {
  const changed = item.changed_fields.map(coverRevisionFieldLabel).filter(Boolean);
  const restated = (item.restated_fields ?? []).map(coverRevisionFieldLabel).filter(Boolean);
  return [...changed, ...restated.map(label => `${label} restated`)];
}

function tables(nodes) {
  return nodes.filter(node => node.matches?.('.md-table-wrap, .md-table'));
}

function omitSharedRows(first, second) {
  const rows = table => [...table.querySelectorAll('tbody > tr')];
  const oldRows = rows(first), newRows = rows(second);
  const key = row => row.outerHTML;
  const edits = script(oldRows.map(key), newRows.map(key));
  if (edits) {
    let oldIndex = 0, newIndex = 0;
    for (const [kind] of edits) {
      if (kind === 'same') {
        oldRows[oldIndex].remove();
        newRows[newIndex].remove();
      }
      if (kind !== 'ins') oldIndex++;
      if (kind !== 'del') newIndex++;
    }
  } else {
    // Above the edit limit, still omit matching occurrences without a
    // longer search for their order. Each duplicate is matched once.
    const available = new Map();
    for (const row of newRows) {
      const words = key(row);
      if (!available.has(words)) available.set(words, []);
      available.get(words).push(row);
    }
    for (const row of oldRows) {
      const same = available.get(key(row))?.pop();
      if (same) {
        row.remove();
        same.remove();
      }
    }
  }
}

function changedWords(doc, before, after) {
  const oldWords = before === null ? [] : formatNodes(before, { doc });
  const newWords = after === null ? [] : formatNodes(after, { doc });
  const oldTables = tables(oldWords), newTables = tables(newWords);
  const unchanged = new Set();
  oldTables.forEach((table, index) => {
    const next = newTables[index];
    if (!next) return;
    omitSharedRows(table, next);
    const head = table.querySelector('thead'), nextHead = next.querySelector('thead');
    if (head ? head.isEqualNode(nextHead) : !nextHead) {
      if (!table.querySelector('tbody > tr')) unchanged.add(table);
      if (!next.querySelector('tbody > tr')) unchanged.add(next);
    }
  });
  return [oldWords, newWords].map(nodes => nodes.filter(node => !unchanged.has(node)));
}

export function drawCoverRevision(doc, changes) {
  return changes.flatMap(({ field, before, after }) => {
    const label = coverRevisionFieldLabel(field);
    if (!label || before !== null && typeof before !== 'string' || after !== null && typeof after !== 'string') return [];
    const [oldWords, newWords] = changedWords(doc, before, after);
    if (!oldWords.length && !newWords.length) return [];
    const group = doc.createElement('section');
    group.className = 'stack-cover-change';
    const heading = doc.createElement('h4');
    heading.textContent = label;
    group.append(heading);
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
