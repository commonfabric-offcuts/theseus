import { arrange } from './topic-navigation.mjs';

const revisions = new WeakMap();

export function cardFocusRow(row, key, value, control = row, sourceKey = '') {
  row.dataset.agentCardRow = key;
  if (control) {
    control.dataset.agentCardFocus = key;
    if (sourceKey) control.dataset.agentCardSource = sourceKey;
  }
  revisions.set(row, JSON.stringify(value));
  return row;
}

const controlIn = row => row?.dataset.agentCardFocus ? row : row?.querySelector('[data-agent-card-focus]');

const hasCoverId = node => node.dataset.agentCardFocus?.startsWith('output:cover:');

// When an oversized preview omits cover IDs, restore the same link only
// if its source and destination still identify it. Occurrence can change
// if a cover disappears from that source.
export function matchingCardControl(previous, controls) {
  const { agentCardFocus: key, agentCardSource: source } = previous.dataset;
  if (!source || hasCoverId(previous)) {
    const exact = controls.find(node => node.dataset.agentCardFocus === key);
    if (exact || !source) return exact;
  }
  const matching = controls.filter(node => node.dataset.agentCardSource === source
    && (!hasCoverId(previous) || !hasCoverId(node)) && node.href === previous.href);
  if (matching.length === 1) return matching[0];
  const label = previous.getAttribute('aria-label');
  const labeled = matching.filter(node => node.getAttribute('aria-label') === label);
  return labeled.length === 1 ? labeled[0] : null;
}

export function arrangeCardFocusRows(doc, host, fresh, fallback, { preferNeighbor = false } = {}) {
  const previous = [...host.children];
  const active = doc.activeElement;
  const activeRow = active?.closest('[data-agent-card-row]');
  const at = previous.indexOf(activeRow);
  const byKey = new Map(previous.map(row => [row.dataset.agentCardRow, row]));
  const next = fresh.map(row => {
    const old = byKey.get(row.dataset.agentCardRow);
    return row.dataset.agentCardRow && old && revisions.get(row) === revisions.get(old) ? old : row;
  });
  arrange(host, next, next.includes(activeRow) ? activeRow : null);
  if (at < 0 || (active === doc.activeElement && active.isConnected)) return;
  if (doc.activeElement !== doc.body && doc.activeElement !== active && doc.activeElement) return;
  const controls = next.map(controlIn).filter(Boolean);
  const neighbor = preferNeighbor ? controls[at] ?? controls.at(-1) : null;
  const target = matchingCardControl(active, controls) ?? neighbor ?? fallback;
  target?.focus({ preventScroll: true });
}
