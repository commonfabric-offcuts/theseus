// A live change only says that a projection may have changed. Keep one
// pending change, even when several commits replace rows at the same count.
// Navigation and explicit actions take priority over the timer and can
// interrupt a background read. Its successor still waits for it to settle.
export function changeDriven(trigger) {
  return trigger === 'commit' || trigger === 'reading' || trigger === 'recorded';
}

export class ChangeRefresh {
  constructor(read, current, { now = () => globalThis.performance?.now() ?? Date.now(), timers = globalThis } = {}) {
    Object.assign(this, { read, current, now, timers });
    this.next = 0;
    this.timer = this.running = this.controller = null;
    this.foreground = this.change = null;
  }

  request(trigger) {
    if (changeDriven(trigger)) this.change = trigger;
    else {
      this.foreground = trigger;
      if (this.timer !== null) this.timers.clearTimeout(this.timer);
      this.timer = null;
      this.controller?.abort();
    }
    if (this.running) return this.running;
    if (this.timer !== null || !this.current()) return Promise.resolve(false);
    this.running = this.drain().finally(() => {
      this.running = null;
      // An invalidation can arrive between drain settling and this callback.
      if (this.timer === null && this.current() && (this.foreground || this.change))
        return this.request(this.foreground ?? this.change);
    });
    return this.running;
  }

  async drain() {
    let ok = false;
    while (this.current() && (this.foreground || this.change)) {
      const background = !this.foreground;
      const delay = this.next - this.now();
      if (background && delay > 0) {
        this.timer = this.timers.setTimeout(() => {
          this.timer = null;
          this.request(this.change);
        }, Math.ceil(delay));
        break;
      }
      const change = this.change, trigger = this.foreground ?? change;
      this.foreground = this.change = null;
      if (background) {
        this.next = this.now() + 1000;
        this.controller = new AbortController();
      }
      try { ok = await this.read(trigger, this.controller?.signal); }
      finally { this.controller = null; }
      // A failed attempt does not consume an invalidation, even when a
      // foreground request took its place. Never spin after a slow failure.
      if (ok === false && change) {
        this.change ??= change;
        this.next = this.now() + 1000;
      }
    }
    return ok;
  }
}
