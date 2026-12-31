// The topic's runs are sparse for a dossier. Consecutive sequence numbers
// aren't required, and attention previews can sit inside an unloaded page.
// Record adjacency only when Core supplied a contiguous span of replies.
export function historyGaps() {
  const previous = new Map(), pages = new Map();
  let rootId, revision, head, tail, through;
  function connect(items, prior) {
    for (const item of items) {
      if (prior != null) previous.set(item.seq, prior);
      prior = item.seq;
    }
    return prior;
  }
  return {
    opening(thread, row, membership, copiedThrough = through) {
      // A concurrent page may have closed a gap only in the old view.
      if (thread.id === rootId) through = Math.min(through, copiedThrough);
      if (thread.id !== rootId || membership !== revision) {
        // A move in another thread invalidates the pages, but it cannot
        // certify a sparse preview. Keep the confirmed upper edge when
        // re-reading this thread under the new membership.
        through = thread.id === rootId ? Math.min(through, thread.newest) : thread.newest;
        rootId = thread.id;
        revision = membership;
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
    // Keep the old upper edge through every overlapping refresh until a
    // contiguous page covers it. Older history stays under manual control.
    get through() { return through; },
    arrivals(thread, breaks) {
      if (thread.newest <= through && !(tail > through + 1)) return [];
      const rows = breaks.filter(gap => gap.cursor > through);
      if (!rows.length) through = thread.newest;
      return rows;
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
export function dividerCount(thread, preview, gaps, arriving = false) {
  const { count, messages, newAt, boundary } = thread;
  // Keep a proven count while a further update invalidates only our
  // knowledge of the new tail. Never subtract messages on read receipts.
  function label(value, partial = false) {
    if (boundary) {
      boundary.high = Math.max(boundary.high ?? 0, value);
      value = boundary.high;
    }
    return partial ? value + '+' : value;
  }
  // The opening count covers only the initial range. Add later replies
  // independently, including any revealed by a subsequent history page.
  if (thread.boundary && !('total' in thread.boundary)) thread.boundary.total = preview?.unread;
  const opening = thread.boundary ? thread.boundary.total : preview?.unread;
  const later = boundary?.later?.size ?? 0;
  const total = Number.isSafeInteger(opening) ? opening + later : null;
  const valid = total != null && total >= count && (preview?.reply_total == null || total <= preview.reply_total + 1);
  // A live gap may start just before the first visible new reply. It can
  // straddle the divider even when every gap after that card is closed.
  if (arriving) return label(count, true);
  if (valid && (!later || !gaps.size)) return label(total);
  if (preview?.reply_total === messages.length - 1) return label(count);
  let started = false;
  for (const item of messages) {
    if (item.id === newAt) started = true;
    if (started && gaps.has(item.id)) return label(count, true);
  }
  return label(count);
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
