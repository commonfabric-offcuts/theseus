// Messages that arrived during this document's visit, not a second read state.
// Shared modules survive in-place topic navigation; a reload gets a new document.
const visits = new WeakMap();
export function visitNewFor(doc, { instanceId, actor, authority, human = false }) {
  const key = JSON.stringify([instanceId, actor, authority?.authority_id, authority?.authority_epoch]);
  let visit = visits.get(doc);
  if (visit?.key !== key) { visit = { key, marks: new VisitNew(actor, { human }) }; visits.set(doc, visit); }
  return visit.marks;
}

export class VisitNew {
  constructor(reader, { human = false } = {}) {
    this.reader = reader;
    this.human = human;
    this.arrivals = new Set();
    this.handled = new Set();
  }
  has(id) { return this.arrivals.has(id); }
  // Only accepted live pages call this; startup, older history and moved dossiers
  // are not arrivals. A repeated answer never restores a mark the person cleared.
  arrive(items) {
    for (const item of items) {
      if (item.author_id !== this.reader && !this.handled.has(item.id) && (!this.human || item.unread === true)) {
        this.arrivals.add(item.id);
      }
    }
  }
  clear(id) {
    this.handled.add(id);
    return this.arrivals.delete(id);
  }
  // These are presentation marks of admitted cards, never Core read facts.
  // Retiring a window retires its visit marks too. An authorized cold read
  // restores stored unread truth without pretending it was a live arrival.
  retain(ids) {
    for (const set of [this.arrivals, this.handled]) for (const id of set) if (!ids.has(id)) set.delete(id);
  }
}

export function paintVisitNew(entry, host, marked) {
  const [previous, ...duplicates] = entry.querySelectorAll('.message-visit-new');
  for (const duplicate of duplicates) duplicate.remove();
  if (!marked || !host) { previous?.remove(); return; }
  const label = previous ?? host.ownerDocument.createElement('span');
  if (!previous) { label.className = 'message-visit-new'; label.textContent = 'new'; }
  const update = host.querySelector?.(':scope > .message-update') ?? null;
  if (update ? (label.parentElement !== host || label.nextSibling !== update) : label.parentElement !== host) {
    if (update && host.insertBefore) host.insertBefore(label, update);
    else host.append(label);
  }
}
