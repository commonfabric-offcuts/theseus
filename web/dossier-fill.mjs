// The opening cursor bounds the contiguous tail. Attention rows before that
// boundary (including a pending ask) cannot substitute for recent replies.
export function missingReplies(replies, cursor, count, earlier) {
  if (!Number.isSafeInteger(cursor) || cursor < 1) return 0;
  const recent = replies.reduce((n, item) => n + Number(item.seq >= cursor), 0);
  return Math.max(0, Math.min(earlier ?? count, count - recent));
}

export const CHECK_UNREAD = Symbol('all preview slots taken by Asks');

// Core can send just the first and newest unread replies after a send.
// The six extra preview slots go to waiting Asks, then oldest unread rows.
// Fill only toward that gap, in ordinary earlier-page increments. A lone
// older star or marked reply must not trigger a walk through the archive.
function unreadFloor(replies, cursor, snapshot, fresh, waiting = []) {
  const asks = new Set(waiting.map(([id]) => id));
  const sparse = replies.filter(item => item.seq < cursor && (fresh(item) || asks.has(item.id)));
  const oldestNew = sparse.filter(item => fresh(item) && !asks.has(item.id));
  if (sparse.length >= 6 && !oldestNew.length) return CHECK_UNREAD;
  let floor = sparse.length >= 6 && oldestNew.length ? Math.max(...oldestNew.map(item => item.seq)) : cursor;
  if (snapshot) {
    const first = replies.find(item => item.id === snapshot.first_id);
    if (first && first.seq < cursor && replies.filter(item =>
        item.seq >= first.seq && item.seq <= snapshot.through && fresh(item)).length < snapshot.count)
      floor = Math.min(floor, first.seq);
  }
  return floor;
}

// A waiting Ask may move inside the contiguous tail on the next page.
// Remember the opening boundary until the cursor reaches it, even if
// reading or paging changes which of the six preview rows still look new.
export function rememberUnreadPreviews(paging, page, fresh) {
  const groups = new Map();
  for (const row of page.dossiers) {
    if (row.message_cursor && paging.replies.has(row.root_id)) groups.set(row.root_id, []);
  }
  for (const item of page.items) {
    const root = item.stack_position.root_id;
    if (item.id !== root) groups.get(root)?.push(item);
  }
  for (const row of page.dossiers) {
    const replies = groups.get(row.root_id);
    if (!replies) continue;
    const floor = unreadFloor(replies, row.message_cursor, row.new_after_sent, fresh, paging.waitingAsks?.get(row.root_id));
    if (floor === CHECK_UNREAD || floor < row.message_cursor) (paging.unreadFloors ??= new Map()).set(row.root_id, floor);
    else paging.unreadFloors?.delete(row.root_id);
  }
}

export function unreadGap(paging, root, cursor) {
  const floor = paging.unreadFloors?.get(root);
  if (floor === CHECK_UNREAD) return floor;
  return floor && cursor > floor ? Math.min(12, cursor - floor) : 0;
}

// Ask the same reader-scoped view as the unread badge only when the
// preview gives us no unread boundary. Ignore late results after a switch.
export async function resolveUnreadFloor(paging, root, current, read) {
  const oldest = await read(paging.topicId, root, current);
  if (!current() || paging.unreadFloors?.get(root) !== CHECK_UNREAD) return false;
  if (oldest) paging.unreadFloors.set(root, oldest.seq);
  else paging.unreadFloors.delete(root);
  return true;
}

// A count belongs to the cursor in the same snapshot. Arrivals after that
// cursor do not change the number of older replies on the server.
export function rememberEarlier(paging, root, cursor, remaining) {
  const previous = paging.replies.get(root);
  if (previous === null || previous !== undefined && cursor !== null && cursor >= previous) return;
  paging.replies.set(root, cursor);
  if (cursor && Number.isSafeInteger(remaining)) paging.earlierCounts.set(root, remaining);
  else paging.earlierCounts.delete(root);
}

export const EVICTED = Symbol('another page changed the resident window');

// A header or panel can finish opening between dispatch and the first
// reply page. Keep the original coordinate only for the same reading place.
export function chatPlace(node, current, scroll) {
  if (!node) return null;
  const top = node.getBoundingClientRect().top;
  let y = scroll();
  return {
    node, top,
    valid: () => current() && node.isConnected && y === scroll() && node.getClientRects().length > 0,
    restored() { y = scroll(); },
  };
}

// One queue per topic visit. No scroll listener. A redraw replaces the list
// of eligible roots, including when the reader switches back to Cards.
export class DossierFill {
  constructor(current, candidates, read, failed, fallback) {
    Object.assign(this, { current, candidates, read, failed, fallback });
    this.active = new Map();
    this.attempts = new Map();
    this.manual = new Set();
  }
  async ready(firstCard) {
    await firstCard;
    this.enabled = true;
    this.changed();
  }
  // Release decoded siblings together. A slow or failed sibling costs at
  // most two 60 Hz frames. Each page still checks its own cursor and epoch
  // after waiting for the group and any outstanding press.
  group() {
    if (!this.grouping) {
      const group = this.grouping = { count: 0 };
      group.ready = new Promise(resolve => {
        group.release = () => {
          clearTimeout(group.timer);
          this.grouping = null;
          resolve();
        };
        group.timer = setTimeout(group.release, 32);
      });
    }
    const group = this.grouping;
    if (++group.count >= this.active.size) group.release();
    return group.ready;
  }
  // Admissions are synchronous. All accepted pages in this turn share one
  // paint, keeping their targets pinned until it finishes.
  repaint(draw) {
    return this.painting ??= Promise.resolve().then(() => {
      this.painting = null;
      if (this.current()) draw();
    });
  }
  async earlier(root, read) {
    if (this.manual.has(root)) return;
    this.manual.add(root);
    try {
      // Continue at the newly accepted cursor, even if the automatic fill
      // finished between the press and the foreground slot becoming free.
      await this.active.get(root)?.done;
      if (this.current()) return await read();
    } finally {
      this.manual.delete(root);
      this.changed();
    }
  }
  changed() {
    if (!this.enabled || this.scheduled || !this.current()) return;
    this.scheduled = true;
    queueMicrotask(() => {
      this.scheduled = false;
      if (!this.current()) return;
      const candidates = this.candidates();
      for (const root of this.attempts.keys()) if (!candidates.has(root)) this.attempts.delete(root);
      for (const [root, job] of this.active) {
        const next = candidates.get(root);
        if (job.cursor !== next?.cursor || job.limit !== next?.limit) job.stale = true;
      }
      for (const [root, { cursor, limit }] of candidates) {
        if (this.active.size >= 3) break;
        const last = this.attempts.get(root);
        const same = last?.cursor === cursor && last.limit === limit;
        if (this.active.has(root) || this.manual.has(root) || same && !last.retry) continue;
        const job = { cursor, limit, retried: same };
        this.active.set(root, job);
        this.attempts.set(root, job);
        job.done = this.fill(root, job);
      }
    });
  }
  pending(root, cursor, limit) {
    const last = this.attempts.get(root);
    return Boolean(limit) && !(last?.exhausted && last.cursor === cursor && last.limit === limit);
  }
  async fill(root, job) {
    const valid = () => this.current() && !job.stale;
    let result;
    try {
      result = await this.read(root, job.cursor, job.limit, valid);
      if (result === EVICTED && !job.retried && valid()) job.retry = true;
    } catch (error) {
      // A failed automatic read leaves the existing Earlier control usable.
      if (valid()) this.failed(error);
    } finally {
      this.active.delete(root);
      if (!this.active.size) this.place = null;
      if (job.stale) this.attempts.delete(root);
      else if (result !== true && !job.retry && valid()) {
        // A failed read or a second eviction leaves this particular
        // window available to open manually. A new size gets a fresh try.
        job.exhausted = true;
        this.fallback?.(root);
      }
      this.changed();
    }
  }
}
