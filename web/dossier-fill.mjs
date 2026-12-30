import { staysForReader } from './stack-order.mjs';

// The opening cursor bounds the contiguous tail. Attention rows before that
// boundary (including a pending ask) cannot substitute for recent replies.
export function missingReplies(replies, cursor, count, earlier) {
  if (!Number.isSafeInteger(cursor) || cursor < 1) return 0;
  const recent = replies.reduce((n, item) => n + Number(item.seq >= cursor), 0);
  return Math.max(0, Math.min(earlier ?? count, count - recent));
}

export const CHECK_UNREAD = Symbol('check the closed Chat unread boundary');

// The preview can omit any number of new replies, even all of them.
// Core shares slots across roots and reserves bytes for saved drafts.
// If the topic totals are accounted for, no further lookup is needed.
function missingUnread(page, fresh) {
  const totals = page.counts?.unread_by_author;
  if (!totals) return true;
  const remaining = new Map(Object.entries(totals));
  for (const item of page.items) {
    if (fresh(item) && remaining.has(item.author_id))
      remaining.set(item.author_id, remaining.get(item.author_id) - 1);
  }
  return [...remaining.values()].some(count => count > 0);
}

// Share a lazy count read among the visible, closed Chats on this page.
// The queue starts it after the first card. Keep only IDs, no card bodies.
export function rememberUnreadPreviews(paging, page, fresh, readCounts) {
  const needed = missingUnread(page, fresh);
  let counts;
  const check = async root => readCounts && (await (counts ??= readCounts())).get(root);
  const probes = new Map();
  for (const { root_id: root, message_cursor: cursor } of page.dossiers) {
    if (!cursor || !paging.replies.has(root)) continue;
    if (!needed) {
      paging.unreadFloors?.delete(root);
      continue;
    }
    const oldest = page.unread_dossier_id === root ? page.oldest_unread : null;
    const probe = { check, oldest, ids: new Set() };
    probes.set(root, probe);
    (paging.unreadFloors ??= new Map()).set(root, probe);
  }
  for (const item of page.items) probes.get(item.stack_position.root_id)?.ids.add(item.id);
}

// Once found, keep the opening boundary across pages, even when a
// waiting Ask joins the contiguous tail or a visible reply becomes read.
export function unreadGap(paging, root, cursor) {
  const floor = paging.unreadFloors?.get(root);
  if (floor?.check) return CHECK_UNREAD;
  return floor && cursor > floor ? Math.min(12, cursor - floor) : 0;
}

export async function resolveUnreadFloor(paging, root, current, read, stillNew) {
  const probe = paging.unreadFloors?.get(root);
  const valid = () => current() && paging.unreadFloors?.get(root) === probe;
  if (!probe?.check || !valid()) return false;
  const count = await probe.check(root);
  if (!valid()) return false;
  // A kept dossier may push this root off the list page. Missing is
  // unknown, never zero. A lone old mark already present needs no walk.
  const shown = stillNew ? [...probe.ids].filter(stillNew).length : 0;
  // The reader may settle the preview while the shared count is in flight.
  // A count of one can now refer to an entirely different, omitted reply.
  const hint = probe.oldest;
  const settled = hint && probe.ids.has(hint.id) && stillNew && !stillNew(hint.id);
  const oldest = count != null && count <= shown ? null :
    hint && !settled ? hint : await read(paging.topicId, root, valid);
  if (!valid()) return false;
  if (oldest && !(count === 1 && probe.ids.has(oldest.id))) paging.unreadFloors.set(root, oldest.seq);
  else paging.unreadFloors.delete(root);
  return true;
}

// The opening counts only missing replies. Its sparse cards can turn up
// again in a named read, a Chat fill and the ordinary history walk.
export function rememberAddressed(paging, page) {
  for (const { root_id: root, earlier_to_you: count, message_cursor: before } of page.dossiers) {
    if (!before || !Number.isSafeInteger(count) || count <= 0 || !paging.replies.get(root)) continue;
    const seen = new Set(page.items.filter(item => item.stack_position.root_id === root).map(item => item.id));
    (paging.addressed ??= new Map()).set(root, { count, before, seen });
  }
}

export function remainingAddressed(paging, stack, viewer) {
  // A withdrawn question can promote a reply without changing the dossier.
  const hint = paging.addressed?.get(stack?.dossier);
  if (!hint) return 0;
  for (const item of [stack.head, ...stack.replies]) {
    if (item.seq >= hint.before || hint.seen.has(item.id) || item.author_id === viewer ||
        !staysForReader(item, viewer)) continue;
    hint.seen.add(item.id);
    if (--hint.count === 0) {
      paging.addressed.delete(stack.dossier);
      break;
    }
  }
  return hint.count;
}

// The count can be zero while a full page of sparse addresses still
// precedes the contiguous tail. Take the overlap from the displayed
// dossier on press, independently of the lifetime of the count.
export function addressedOverlap(stack, cursor, viewer) {
  if (!stack) return null;
  const sparse = [stack.head, ...stack.replies].filter(item => item.seq < cursor && item.id !== stack.dossier);
  return sparse.some(item => item.author_id !== viewer && staysForReader(item, viewer))
    ? sparse.map(item => item.id) : null;
}

// An opening can already show two entire pages of older addressed
// replies. Walk past those duplicates on a single press, stopping at the
// first page with new material. Apply all the pages together as usual.
export async function readPastOverlap(cursor, seen, read, current, resident) {
  const pending = new Set(seen), pages = [];
  while (current()) {
    const page = await read(cursor);
    if (!current()) return null;
    pages.push({ page });
    const next = page.next_cursor;
    if (!Number.isSafeInteger(next) || next <= 0 || next >= cursor ||
        !Array.isArray(page.items) || !page.items.length ||
        !page.items.every(({ id }) => pending.delete(id) && resident(id))) break;
    cursor = next;
  }
  return pages;
}

// A count belongs to the cursor in the same snapshot. Arrivals after that
// cursor do not change the number of older replies on the server.
export function rememberEarlier(paging, root, cursor, remaining) {
  const previous = paging.replies.get(root);
  if (previous === null || previous !== undefined && cursor !== null && cursor >= previous) return;
  paging.replies.set(root, cursor);
  if (!cursor) paging.addressed?.delete(root);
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
        if (job.cursor !== next?.cursor || job.limit !== next?.limit || job.probe !== next?.probe) job.stale = true;
      }
      for (const [root, { cursor, limit, probe }] of candidates) {
        if (this.active.size >= 3) break;
        const last = this.attempts.get(root);
        const same = last?.cursor === cursor && last.limit === limit && last.probe === probe;
        if (this.active.has(root) || this.manual.has(root) || same && !last.retry) continue;
        const job = { cursor, limit, probe, retried: same };
        this.active.set(root, job);
        this.attempts.set(root, job);
        job.done = this.fill(root, job);
      }
    });
  }
  pending(root, cursor, limit, probe) {
    const last = this.attempts.get(root);
    return Boolean(limit) && !(last?.exhausted && last.cursor === cursor && last.limit === limit &&
      (limit !== CHECK_UNREAD || last.probe === probe));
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
