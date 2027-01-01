// Only direct evidence about the root retires its Undo. A shrinking
// total alone can mean a different thread has reopened.
export function obsoleteMarks(receipt, rows, messages, group = 'Open') {
  const obsolete = new Set();
  for (const row of rows) {
    if (group !== 'Done' || row.id === receipt.message_id && row.operation && row.operation !== receipt.done.operation_id)
      obsolete.add(row.id);
  }
  if (!messages) return obsolete;
  for (const { stack_position: pos } of messages.values()) {
    if (!pos) continue;
    if (!pos.below || pos.aside_keep || pos.trashed || !pos.aside_done ||
        pos.root_id === receipt.message_id && pos.aside_done.operation_id && pos.aside_done.operation_id !== receipt.done.operation_id)
      obsolete.add(pos.root_id);
  }
  return obsolete;
}

export function retainDone(receipt, previous, total, obsolete) {
  if (!receipt?.done || total < previous || !total || obsolete.has(receipt.message_id)) return;
  if (!receipt.loadedDone) return receipt;
  return { ...receipt, loadedDone: receipt.loadedDone.filter(row => !obsolete.has(row.id)) };
}

// The Done shelf is paged. Only a confirmed completion date can give
// a thread a dot. An activity date may be weeks earlier or later.
export function doneToday(shelf, total, receipt, now = Date.now(), messages, retiredOperation) {
  if (!total) return { dots: [], partial: false };
  const day = new Date(now).toDateString();
  // Ignore the retired mark before deduplicating. The other source
  // may already have the same thread with a new operation.
  const rows = new Map();
  for (const row of shelf?.rows ?? []) {
    if (!retiredOperation || row.operation !== retiredOperation) rows.set(row.id, row);
  }
  const pending = shelf?.loading || shelf?.error || shelf?.next != null;
  // The opening can include an already finished thread, for instance
  // after a direct link. Its position carries the same mark as the shelf.
  if (messages && rows.size < total) for (const { stack_position: pos } of messages.values()) {
    if (!pos?.below || pos.aside_keep || pos.trashed || !pos.aside_done?.operation_id || rows.has(pos.root_id)) continue;
    if (pos.aside_done.operation_id === retiredOperation) continue;
    rows.set(pos.root_id, { operation: pos.aside_done.operation_id, doneMs: pos.aside_done_ms });
  }
  if (receipt?.done && receipt.done.operation_id !== retiredOperation && receipt.done_ms &&
      (pending || rows.size < total) && !rows.has(receipt.message_id)) {
    rows.set(receipt.message_id, { operation: receipt.done.operation_id, doneMs: receipt.done_ms });
  }
  const dots = [];
  let partial = !!pending || rows.size !== total;
  for (const row of rows.values()) {
    if (!row.operation || !Number.isSafeInteger(row.doneMs) || row.doneMs <= 0) partial = true;
    else if (new Date(row.doneMs).toDateString() === day) dots.push(row.operation);
  }
  return { dots, partial };
}

export function paintToday(host, { dots, partial }) {
  const doc = host.ownerDocument;
  if (!host.firstChild) {
    host.className = 'done-today';
    host.append('Done today', doc.createElement('div'), doc.createElement('div'));
    host.firstElementChild.setAttribute('aria-hidden', 'true');
  }
  const row = host.firstElementChild, count = dots.length;
  host.hidden = !count;
  const label = count ? (partial ? 'At least ' : '') + count + (count === 1 ? ' thread' : ' threads') + ' finished today' : '';
  if (host.lastElementChild.textContent !== label) host.lastElementChild.textContent = label;
  const same = row.childElementCount === count && dots.every((op, i) => row.children[i].dataset.operation === op);
  if (!same) row.replaceChildren(...dots.map(operation => {
    const dot = doc.createElement('i');
    dot.dataset.operation = operation;
    return dot;
  }));
}
