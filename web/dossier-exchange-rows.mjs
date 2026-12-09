const compare = (left, right) => left.seq - right.seq;
const labelsIn = replies => new Set(replies.filter(item =>
  item.dossier_exchange && (item.dossier_exchange.labelled || item.exchange)).map(item => item.dossier_exchange.id));

// Keep ids and presentation choices for one opening. The reply objects always
// come from the current page, so an edit or a fresh answer can repaint in place.
export function dossierExchangeRows(replies, previous, minLabelled = 2) {
  const labelled = labelsIn(replies);
  if (!previous && labelled.size < minLabelled) return null;
  const view = previous ?? { order: [], members: new Map(), open: new Set(), tail: new Set(), summaries: new Map(), newest: 0 };
  const groups = new Map(), ordinary = new Map();
  for (const item of replies) {
    const summary = item.dossier_exchange;
    if (!view.members.has(item.id)) {
      view.members.set(item.id, summary && labelled.has(summary.id) ? summary.id : null);
    }
    const id = view.members.get(item.id);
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
  // A server update can assign a new label to a reply already on screen.
  // Retain the former heading until the next opening.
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
    const known = new Set(view.order);
    const newRows = [...lookup].filter(([id]) => !known.has(id)).sort((left, right) => compare(left[1], right[1]));
    for (const [id, row] of newRows) {
      if (row.summary?.state === 'open') {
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
    if (row.kind === 'exchange') {
      row.items.sort(compare);
      row.open = view.open.has(id);
    }
    return row;
  });
  return { rows, view };
}
