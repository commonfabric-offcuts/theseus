// The opening cursor bounds the contiguous tail. Attention rows before that
// boundary (including a pending ask) cannot substitute for recent replies.
export function missingReplies(replies, cursor, count, earlier) {
  if (!Number.isSafeInteger(cursor) || cursor < 1) return 0;
  const recent = replies.reduce((n, item) => n + Number(item.seq >= cursor), 0);
  return Math.max(0, Math.min(earlier ?? count, count - recent));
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
  constructor(current, candidates, read, failed) {
    Object.assign(this, { current, candidates, read, failed });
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
        globalThis[Symbol.for('theseus.chatTrace1907')]?.('job', root, job.cursor, job.limit, next?.cursor, next?.limit, Boolean(job.stale));
      }
      for (const [root, { cursor, limit }] of candidates) {
        if (this.active.size >= 3) break;
        const last = this.attempts.get(root);
        const same = last?.cursor === cursor && last.limit === limit;
        if (this.active.has(root) || this.manual.has(root) || same && !last.retry) continue;
        const job = { cursor, limit, retried: same };
        this.active.set(root, job);
        globalThis[Symbol.for('theseus.chatTrace1907')]?.('queued', root, cursor, limit);
        this.attempts.set(root, job);
        job.done = this.fill(root, job);
      }
    });
  }
  async fill(root, job) {
    const valid = () => this.current() && !job.stale;
    try {
      const result = await this.read(root, job.cursor, job.limit, valid);
      globalThis[Symbol.for('theseus.chatTrace1907')]?.('done', root, result === EVICTED ? 'evicted' : result, Boolean(job.stale));
      if (result === EVICTED && !job.retried && valid()) job.retry = true;
    } catch (error) {
      // A failed automatic read leaves the existing Earlier control usable.
      globalThis[Symbol.for('theseus.chatTrace1907')]?.('failed', root, Boolean(job.stale));
      if (valid()) this.failed(error);
    } finally {
      this.active.delete(root);
      if (!this.active.size) this.place = null;
      if (job.stale) this.attempts.delete(root);
      this.changed();
    }
  }
}
