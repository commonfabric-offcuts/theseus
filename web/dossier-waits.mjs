export function pendingPayload(payload) {
  return Boolean(payload && payload.kind !== 'release' && !payload.done && !payload.shipment);
}

export function payloadShipment(payload) {
  return payload?.shipment ?? (payload?.done?.how === 'release' ? payload.done : null);
}

export function releasePayloadStage(payload) {
  const shipment = payloadShipment(payload);
  return shipment ? `Live · Release ${shipment.release}` : 'Release';
}

export function validWaitCounts(counts) {
  return Boolean(counts && [counts.questions, counts.to_accept].every(n => Number.isSafeInteger(n) && n >= 0));
}

export function waitTotal(counts) {
  return validWaitCounts(counts) ? counts.questions + counts.to_accept : 0;
}

// Core subtracts the overlap between unread named messages and open Asks.
// A zero is authoritative. Older saved pages only know about waits.
export function needsYou(item, fallback = waitTotal(item?.wait_counts)) {
  return Number.isSafeInteger(item?.needs_you) && item.needs_you >= 0 ? item.needs_you : fallback;
}

export const askTitle = n => n + (n === 1 ? ' Ask' : ' Asks') + ' waiting on you';

export function paintAskBadge(badge, n) {
  const text = n ? n === 1 ? 'Ask' : n + ' Asks' : '';
  if (badge.textContent !== text) badge.textContent = text;
  const title = n ? askTitle(n) : null;
  if (badge.getAttribute('title') === title) return;
  if (title) badge.setAttribute('title', title);
  else badge.removeAttribute('title');
}

export function visibleWaitTotal(counts, roots, dismissed) {
  const total = waitTotal(counts);
  if (!dismissed.size || !Array.isArray(roots)) return total;
  const hidden = roots.filter(root =>
    Number.isSafeInteger(root?.cover_revision) && dismissed.get(root.root_id) === root.cover_revision).length;
  return Math.max(0, total - hidden);
}

export function retainWaitingRoots(previous, incoming, sameCommit) {
  if (sameCommit && !Array.isArray(incoming.waiting_roots) && Array.isArray(previous?.waiting_roots))
    return { ...incoming, waiting_roots: previous.waiting_roots };
  return incoming;
}

export function waitWords(counts) {
  if (!validWaitCounts(counts)) return '';
  const { questions, to_accept: accepts } = counts;
  return [questions && `${questions} question${questions === 1 ? '' : 's'}`,
    accepts && `${accepts} to accept`].filter(Boolean).join(' · ');
}

export function mixedWaitWords(counts) {
  return counts?.questions && counts?.to_accept ? waitWords(counts) : '';
}
