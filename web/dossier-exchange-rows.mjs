const compare = (left, right) => left.seq - right.seq;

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
  const view = previous ?? { order: [], members: new Map(), open: new Set(), tail: new Set(), summaries: new Map(), newest: 0 };
  const groups = new Map(), ordinary = new Map(), promoted = new Set();
  // Process parents first, even when an incremental page is out of order.
  // An unlabelled follow-up inherits the group just assigned to its parent.
  for (const item of [...replies].sort(compare)) {
    let summary = item.dossier_exchange;
    if (item.author_kind === 'human' && !labelled.has(summary?.id)) {
      summary = answers.get(item.id)?.dossier_exchange ?? summary;
    }
    const previousGroup = view.members.get(item.id);
    const id = previousGroup ?? (summary && labelled.has(summary.id) ? summary.id : view.members.get(item.reply_to) ?? null);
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
  if (!previous) {
    const folded = eligible.filter(row => row.summary.state !== 'open');
    const expanded = eligible.filter(row => row.summary.state === 'open');
    expanded.sort((left, right) => left.newest - right.newest);
    view.order = [...[...ordinary.values(), ...folded].sort(compare).map(row => row.id ?? row.item.id),
      ...expanded.map(row => row.id)];
    for (const row of expanded) { view.open.add(row.id); view.tail.add(row.id); }
  } else {
    if (promoted.size) view.order = view.order.filter(id => !promoted.has(id));
    const known = new Set(view.order);
    const newRows = [...lookup].filter(([id]) => !known.has(id)).sort((left, right) => compare(left[1], right[1]));
    for (const [id, row] of newRows) {
      // A new group opened by a promotion belongs with live rows, even if
      // its first message predates the latest page and its answer settled it.
      if (row.summary?.state === 'open' || view.open.has(id)) {
        view.open.add(id);
        view.tail.add(id);
      }
      // An older page supplies rows the visit had not seen. Keep the occupied
      // slots in place and put those earlier rows before the live exchanges.
      const before = row.seq <= view.newest && !view.tail.has(id)
        ? view.order.findIndex(other => view.tail.has(other) || (lookup.get(other)?.seq ?? 0) > row.seq) : -1;
      if (before < 0) view.order.push(id);
      else view.order.splice(before, 0, id);
    }
  }
  for (const item of replies) view.newest = Math.max(view.newest, item.seq);
  const rows = view.order.filter(id => lookup.has(id)).map(id => {
    const row = lookup.get(id);
    if (row.kind === 'exchange') row.open = view.open.has(id);
    return row;
  });
  return { rows, view };
}
