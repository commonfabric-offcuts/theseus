// Older history is independent of a single message's manual fold.
// Counts refer to the reader's membership, including the opener.
export function protectedMessage(item, reader) {
  return !!(item.acts?.starred || item.question?.waiting_on?.includes(reader) ||
    item.unread && item.author_id !== reader);
}

export function historyGroup(items, reader, total, pinned = new Set(), { newAt, gaps, arriving } = {}) {
  // Keep New at the visit's boundary while any unread or missing rows
  // remain. A fully read, contiguous run may fold offscreen on idle.
  const fresh = item => item.unread && item.author_id !== reader && !item.removal;
  const keepBoundary = total !== items.length || gaps?.size || items.some(fresh);
  const firstNew = keepBoundary ? items.findIndex(item => item.id === newAt || fresh(item)) : -1;
  const keepFrom = Math.max(0, (firstNew < 0 ? items.length : firstNew) - 3);
  const hidden = new Set();
  for (const item of items.slice(0, keepFrom)) {
    if (!protectedMessage(item, reader) && !pinned.has(item.id)) hidden.add(item.id);
  }
  // The total covers the entire thread. If breaks straddle New, the
  // opening cannot tell how many of the missing records precede it.
  const afterNew = new Set();
  let earlierGap = false;
  if (gaps) for (let i = 0; i < items.length; ++i) {
    const { id } = items[i];
    if (!gaps.has(id)) continue;
    if (arriving?.has(id) || firstNew >= 0 && i >= firstNew) afterNew.add(id);
    else earlierGap = true;
  }
  let count = total == null ? null : Math.max(total - items.length, 0) + hidden.size;
  if (total == null || total > items.length) {
    if (firstNew >= 0 && !gaps) count = null;
    else if (afterNew.size) count = earlierGap ? null : hidden.size;
  }
  if (count !== null && count < 4) return { count: 0, hidden: new Set(), afterNew };
  return { count, hidden, afterNew };
}

export function foldLabel(count, expanded) {
  if (count == null) return expanded ? 'Fold earlier messages' : 'Earlier messages';
  return (expanded ? 'Fold ' : '') + count.toLocaleString('en-US') + ' earlier messages';
}

export function knownTotal(thread, row, gaps) {
  const position = thread.messages[0]?.stack_position;
  if (Number.isSafeInteger(row?.reply_total)) return row.reply_total + 1;
  if (position?.root_id === thread.id && Number.isSafeInteger(position.member_count)) return position.member_count;
  // A cursor describes the latest preview, not every card we retained.
  if (gaps) return gaps.size ? null : thread.messages.length;
  return row?.message_cursor === null ? thread.messages.length : null;
}

// One count read in flight. A new sparse tail invalidates the estimate,
// even when every visible card was counted on the last opening.
export function watchTotal({ api, bootstrap, signal, topicId, root, update }) {
  let requested = false, pending = false, total = null, through = 0, confirmed = -1;
  let floor, version;
  const arrivals = [];
  return {
    observe(thread, row, commit, { gaps, edge } = {}) {
      floor = edge;
      version = thread.version;
      const known = knownTotal(thread, row, gaps);
      if (known != null) {
        total = known;
        confirmed = commit;
      } else if (gaps?.size && thread.newest > through) {
        // A sparse refresh reveals only some of the arrivals. Neither the
        // old total plus those cards nor an older pending read is proof.
        total = null;
        confirmed = commit - 1;
        requested = false;
        arrivals.length = 0;
      } else if (through) {
        const arrived = thread.messages.filter(m => m.seq > through).length;
        if (arrived && total != null) total += arrived;
        else if (arrived && pending) arrivals.push({ arrived, commit });
      }
      through = Math.max(through, thread.newest);
      return total;
    },
    async nearby() {
      if (pending || requested || total != null || signal.aborted) return;
      requested = pending = true;
      const start = floor;
      try {
        const page = await api.view('topic_messages', {
          topic_id: topicId, dossier_id: root, exchange_layout: true, limit: 1,
          ...(start != null && { cursor: start + 1 }),
        }, { readClass: 'background', signal });
        if (signal.aborted || start !== floor || page.instance_id !== bootstrap.instance_id ||
            start != null && version != null && page.relevant_versions?.topic !== version ||
            page.items?.some(item => item.topic_id !== topicId || item.stack_position?.root_id !== root) ||
            !Number.isSafeInteger(page.reply_total) || page.reply_total < 0 ||
            !Number.isSafeInteger(page.commit_seq) || page.commit_seq <= confirmed) return;
        total = page.reply_total + 1;
        for (const event of arrivals) if (event.commit > page.commit_seq) total += event.arrived;
        // A bounded count before the last confirmed reply separates new
        // omissions from old, intentionally unpaged history.
        const added = start != null && Number.isSafeInteger(page.earlier_count) && page.items
          ? page.reply_total - page.earlier_count - page.items.length : null;
        update(total, added);
      } catch {
        // History can still be opened and paged after an optional read fails.
      } finally {
        pending = false;
        arrivals.length = 0;
        if (!requested && total == null) void this.nearby();
      }
    },
  };
}
