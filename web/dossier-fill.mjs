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
  async fill(root, job) {
    const valid = () => this.current() && !job.stale;
    try {
      const result = await this.read(root, job.cursor, job.limit, valid);
      if (result === EVICTED && !job.retried && valid()) job.retry = true;
    } catch (error) {
      // A failed automatic read leaves the existing Earlier control usable.
      if (valid()) this.failed(error);
    } finally {
      this.active.delete(root);
      if (job.stale) this.attempts.delete(root);
      this.changed();
    }
  }
}
