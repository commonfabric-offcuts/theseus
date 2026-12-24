const activity = row => row.newest ?? row.seq;
const rowId = row => row.id ?? row.item.id;
const byActivity = (left, right) => activity(left) - activity(right) ||
  (rowId(left) < rowId(right) ? -1 : rowId(left) > rowId(right) ? 1 : 0);

// Only new rows compete for a slot. The occupied rows can be out of order
// after a live answer, so walk them once without sorting them again.
function insertRows(view, lookup) {
  const known = new Set(view.order);
  const added = [...lookup.values()].filter(row => !known.has(rowId(row))).sort(byActivity);
  if (!added.length) return;
  for (const row of added) if (row.summary?.state === 'open') view.open.add(row.id);

  const order = [];
  let next = 0;
  for (const id of view.order) {
    const current = lookup.get(id);
    // A live row belongs after the occupied slots, even when the same
    // update also brought a newer answer into an earlier exchange.
    while (current && next < added.length && activity(added[next]) <= view.newest &&
        byActivity(added[next], current) < 0) {
      order.push(rowId(added[next++]));
    }
    order.push(id);
  }
  while (next < added.length) order.push(rowId(added[next++]));
  view.order = order;
}

// Keep ids and presentation choices for one opening. The reply objects always
// come from the current page, so an edit or a fresh answer can repaint in place.
export function dossierExchangeRows(replies, previous, minLabelled = 2) {
  const labelled = new Set(), answers = new Map();
  for (const item of replies) {
    const summary = item.dossier_exchange;
    if (!summary || !(summary.labelled || item.exchange)) continue;
    labelled.add(summary.id);
    // A live page can contain only the answer, without an updated parent.
    // Like Core, use the first explicitly labelled reply for a human parent.
    if (item.exchange && item.reply_to) {
      const first = answers.get(item.reply_to);
      if (!first || item.seq < first.seq) answers.set(item.reply_to, item);
    }
  }
  if (!previous && labelled.size < minLabelled) return null;
  const view = previous ?? { order: [], members: new Map(), open: new Set(), summaries: new Map(), newest: 0 };
  const groups = new Map(), ordinary = new Map(), promoted = new Set();
  // Process parents first, even when an incremental page is out of order.
  // An unlabelled follow-up inherits the group just assigned to its parent.
  for (const item of [...replies].sort((left, right) => left.seq - right.seq)) {
    let summary = item.dossier_exchange;
    if (item.author_kind === 'human' && !labelled.has(summary?.id)) {
      summary = answers.get(item.id)?.dossier_exchange ?? summary;
    }
    const previousGroup = view.members.get(item.id);
    // A sparse feed preview may have no summary yet. Core uses the first
    // labelled message's id for its group, so it must share that slot.
    const assigned = labelled.has(summary?.id) ? summary.id : labelled.has(item.id) ? item.id : null;
    const id = previousGroup ?? assigned ?? view.members.get(item.reply_to) ?? null;
    if (previousGroup !== id) view.members.set(item.id, id);
    // A labelled answer can give a standalone question its first exchange.
    // Keep the question visible even if the answer already settled the group.
    if (previousGroup === null && id !== null) {
      promoted.add(item.id);
      view.open.add(id);
    }
    if (id === null) {
      ordinary.set(item.id, { kind: 'reply', item, seq: item.seq });
      continue;
    }
    let row = groups.get(id);
    if (!row) {
      row = { kind: 'exchange', id, items: [], seq: item.seq, newest: item.seq };
      groups.set(id, row);
    }
    row.seq = Math.min(row.seq, item.seq);
    row.newest = Math.max(row.newest, item.seq);
    if (summary?.id === id) row.summary = summary;
    row.items.push(item);
  }
  // Keep an existing labelled membership and its heading until the next opening.
  for (const row of groups.values()) {
    const last = view.summaries.get(row.id);
    row.summary = row.summary ?? last;
    view.summaries.set(row.id, row.summary);
    row.seq = row.summary?.first_seq ?? row.seq;
    row.newest = row.summary?.last_seq ?? row.newest;
  }
  const eligible = [...groups.values()].filter(row => row.summary);
  const lookup = new Map([...ordinary, ...eligible.map(row => [row.id, row])]);
  if (promoted.size) view.order = view.order.filter(id => !promoted.has(id));
  insertRows(view, lookup);
  for (const row of lookup.values()) view.newest = Math.max(view.newest, activity(row));
  const rows = view.order.filter(id => lookup.has(id)).map(id => {
    const row = lookup.get(id);
    if (row.kind === 'exchange') row.open = view.open.has(id);
    return row;
  });
  return { rows, view };
}
