// Core pages replies in send order. An edit can move a card in either
// direction without changing its sequence or the span covered by a page.
function pageOrder(messages, root) {
  if (messages[0]?.id === root && messages.every((item, i) => i < 2 || messages[i - 1].seq < item.seq)) return messages;
  return [...messages].sort((a, b) => Number(b.id === root) - Number(a.id === root) || a.seq - b.seq);
}

// The topic's runs are sparse for a dossier. Consecutive sequence numbers
// aren't required, and attention previews can sit inside an unloaded page.
// Record adjacency only when Core supplied a contiguous span of replies.
export function historyGaps() {
  const previous = new Map(), pages = new Map();
  let rootId, revision, head, tail, through, checked;
  function connect(items, prior) {
    for (const item of items) {
      if (prior != null) previous.set(item.seq, prior);
      prior = item.seq;
    }
    return prior;
  }
  return {
    opening(thread, row, membership, copiedThrough = through, topicNewest = thread.newest) {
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
        checked = undefined;
      }
      const [root, ...replies] = pageOrder(thread.messages, rootId);
      head = root.seq;
      // A thread pushed out of the preview can still have new replies.
      // Probe through this opening's topic boundary once. A replacement
      // that didn't copy the result must prove the missing tail again.
      if (!row) {
        tail = topicNewest > thread.newest && !(checked?.end === topicNewest && checked.last === thread.newest)
          ? topicNewest + 1 : null;
        return;
      }
      const cursor = row.message_cursor;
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
      // An upper bound is not a message. Never certify a future reply
      // that happens to receive this sequence number.
      if (cursor === tail) {
        checked = { end: cursor - 1, last };
        tail = null;
      } else if (last != null) {
        previous.set(cursor, last);
        // Keep a numeric boundary per page, never the evicted records.
        // The dossier endpoint reads backwards. These boundaries let a
        // reader walking down fetch the next page beside the lower edge.
        pages.set(cursor, last);
      }
    },
    breaks(messages) {
      const held = new Set(messages.map(item => item.seq));
      for (const seq of previous.keys()) if (!held.has(seq)) previous.delete(seq);
      const ordered = pageOrder(messages, rootId);
      const gaps = [];
      const add = (left, right, end) => {
        if ((previous.get(end) ?? pages.get(end)) === left.seq) return;
        let cursor = end;
        // Only manual paging walks forward from an older edge. Recovery
        // reads backwards, including when an old snapshot needs a replay.
        if (end <= through && end !== tail) {
          for (const [mark, last] of pages) {
            if (mark < cursor && last > left.seq) cursor = mark;
          }
        }
        // Keyboard navigation and bylines follow the visible row.
        if (ordered !== messages) right = messages[messages.indexOf(left) + 1];
        gaps.push({ left: left.id, right: right?.id, cursor, leftSeq: left.seq, rightSeq: end });
      };
      for (let i = 1; i < ordered.length; ++i) add(ordered[i - 1], ordered[i], ordered[i].seq);
      if (tail) add(ordered.at(-1), null, tail);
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
