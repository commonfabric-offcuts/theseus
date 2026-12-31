// The topic's runs are sparse for a dossier. Consecutive sequence numbers
// aren't required, and attention previews can sit inside an unloaded page.
// Record adjacency only when Core supplied a contiguous span of replies.
export function historyGaps() {
  const previous = new Map(), pages = new Map();
  let scope, head, tail;
  function connect(items, prior) {
    for (const item of items) {
      if (prior != null) previous.set(item.seq, prior);
      prior = item.seq;
    }
    return prior;
  }
  return {
    opening(thread, row, membership) {
      const key = JSON.stringify([thread.id, membership]);
      if (scope !== key) {
        scope = key;
        previous.clear();
        pages.clear();
      }
      const [root, ...replies] = thread.messages;
      head = root.seq;
      const cursor = row ? row.message_cursor : thread.newest + 1;
      // If the ordinary preview didn't fit, Core gives an exclusive
      // cursor above the newest reply. It has no card to attach to yet.
      tail = cursor > thread.newest ? cursor : null;
      connect(replies.filter(item => item.seq >= (cursor ?? 0)), cursor ? null : head);
    },
    loaded(cursor, items, more) {
      const last = connect(items, more ? null : head);
      if (last != null) {
        previous.set(cursor, last);
        // Keep a numeric boundary per page, never the evicted records.
        // The dossier endpoint reads backwards. These boundaries let a
        // reader walking down fetch the next page beside the lower edge.
        pages.set(cursor, last);
      }
      if (cursor === tail) tail = null;
    },
    breaks(messages) {
      const held = new Set(messages.map(item => item.seq));
      for (const seq of previous.keys()) if (!held.has(seq)) previous.delete(seq);
      const gaps = [];
      const add = (left, right, end) => {
        if ((previous.get(end) ?? pages.get(end)) === left.seq) return;
        let cursor = end;
        for (const [mark, last] of pages) {
          if (mark < cursor && last > left.seq) cursor = mark;
        }
        gaps.push({ left: left.id, right: right?.id, cursor });
      };
      for (let i = 1; i < messages.length; ++i) add(messages[i - 1], messages[i], messages[i].seq);
      if (tail) add(messages.at(-1), null, tail);
      return gaps;
    },
  };
}

// A topic badge may include other threads. Only a count for this root
// can replace the lower bound while the New range is incomplete.
export function dividerCount(thread, preview, gaps) {
  const { count, messages, newAt } = thread;
  // The rail tracks live totals. Only the opening snapshot belongs to
  // this divider, even if a new message arrives during the first fill.
  if (thread.boundary && !('total' in thread.boundary)) thread.boundary.total = preview?.unread;
  const total = thread.boundary ? thread.boundary.total : preview?.unread;
  if (Number.isSafeInteger(total) && total >= count &&
      (preview.reply_total == null || total <= preview.reply_total + 1)) return total;
  if (preview?.reply_total === messages.length - 1) return count;
  let started = false;
  for (const item of messages) {
    if (item.id === newAt) started = true;
    if (started && gaps.has(item.id)) return count + '+';
  }
  return count;
}

// Attention previews need not be neighbours. Until the page arrives,
// don't imply that each adjacent pair of unread previews has a hole.
// A single backwards cursor then covers the whole remaining preview run.
// Never connect those items as neighbours without a confirming page.
export function unreadBreaks(rows, messages, reader, status, marked) {
  const fresh = id => {
    const item = messages.get(id);
    // A receipt can clear the server flag before the reader leaves New.
    // Group only the controls. This never changes what was read or loaded.
    return item && !item.removal && item.author_id !== reader && (item.unread || marked?.(id));
  };
  const paired = row => row && fresh(row.left) && fresh(row.right);
  return rows.filter((row, i) => {
    if (!paired(row)) return true;
    if (status === 'pending') return false;
    const next = rows[i + 1];
    return status !== 'loaded' || next?.left !== row.right || !paired(next);
  });
}
