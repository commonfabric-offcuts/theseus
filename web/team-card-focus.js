import { arrange } from './topic-navigation.mjs';

const revisions = new WeakMap();

export function cardFocusRow(row, key, value, control = row, fallbackKey = '') {
  row.dataset.agentCardRow = key;
  if (control) {
    control.dataset.agentCardFocus = key;
    if (fallbackKey) control.dataset.agentCardFallback = fallbackKey;
  }
  revisions.set(row, JSON.stringify(value));
  return row;
}

const controlIn = row => row?.dataset.agentCardFocus ? row : row?.querySelector('[data-agent-card-focus]');

// A preview near its response limit can omit cover IDs. Match the source
// position in that case, but never substitute one known cover for another.
export function matchingCardControl(previous, controls) {
  const { agentCardFocus: key, agentCardFallback: fallback } = previous.dataset;
  return controls.find(node => node.dataset.agentCardFocus === key)
    ?? (fallback && controls.find(node => node.dataset.agentCardFallback === fallback &&
      (key === fallback || node.dataset.agentCardFocus === fallback)));
}

export function arrangeCardFocusRows(doc, host, fresh, fallback) {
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
  (matchingCardControl(active, controls) || controls[at] || controls.at(-1) || fallback)?.focus({ preventScroll: true });
}
