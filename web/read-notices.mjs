import { attemptOf, isReadCancellation, isBusy, readMessage, readSubject } from './api.mjs';
import { showLine } from './lines.mjs';

// Admission, authorization and cancelled reads already have owners.
export function failedRead(error) {
  const attempt = attemptOf(error);
  if (!attempt || isBusy(error) || isReadCancellation(error) || isReadCancellation(attempt.cause)) return false;
  const code = attempt.details?.error?.code;
  return code === 'REQUEST_UNCONFIRMED' && attempt.status >= 500 ||
    !code && (attempt.status === 0 || attempt.status >= 500 && attempt.status < 600);
}
const cancelled = () => new DOMException('The read was cancelled.', 'AbortError');

export class ReadNotices {
  constructor(host, current, reconnecting = () => false) {
    this.host = host; this.current = current; this.reconnecting = reconnecting;
    this.rows = new Map();
    this.groups = new Map();
  }
  connect(indicator) {
    this.indicator = indicator;
    for (const row of this.rows.values()) if (row.line || row.immediate) this.show(row);
  }
  // The existing foreground deadline owns cancellation. A slow read only
  // changes the indicator, and starting or ending one never makes a request.
  watchForeground() {
    const indicator = this.indicator;
    if (!indicator || !this.current()) return;
    const began = Date.now();
    let shown = false;
    const timer = setTimeout(() => {
      if (this.indicator !== indicator || !this.current()) return;
      shown = true;
      this.slow = (this.slow ?? 0) + 1;
      if (this.slow === 1) indicator.transport(this, 'Waiting for Theseus.', undefined, 'slow', began);
    }, 3000);
    return () => {
      clearTimeout(timer);
      if (shown && --this.slow === 0) indicator.warning(this, null);
    };
  }
  show(row) {
    if (!row.line) {
      const doc = this.host.ownerDocument;
      const line = row.line = doc.createElement('div'), button = row.button = doc.createElement('button');
      line.className = 'notice read-notice';
      line.setAttribute('role', 'status');
      button.type = 'button'; button.textContent = row.label;
      button.onclick = row.run;
    }
    if (this.indicator) {
      row.line.remove();
      // The Reader and the feed can be waiting for different cursors on
      // the same view. One visible retry asks each still-current owner.
      let group = this.groups.get(row.name);
      if (!group) {
        group = { rows: new Set(), button: row.button };
        this.groups.set(row.name, group);
        group.button.onclick = () => Promise.all([...group.rows].map(entry => entry.run()));
        this.indicator.warning(group, row.message, group.button, row.quiet ? 'transport' : 'refresh');
      }
      group.rows.add(row);
      row.group = group;
      this.busy(row);
    } else {
      // An opening read can fail before the page has a connection indicator.
      this.host.append(row.line);
      showLine(row.line, [row.message, row.button]);
    }
  }
  busy(row) {
    if (!row.button) return;
    const button = row.group?.button ?? row.button;
    const waiting = row.group ? [...row.group.rows].every(entry => entry.busy) : row.busy;
    if (waiting) button.setAttribute('aria-disabled', 'true');
    else button.removeAttribute('aria-disabled');
  }
  place(host) {
    if (this.indicator) return;
    if (this.host === host) return;
    this.host = host;
    for (const row of this.rows.values()) if (row.line && !row.line.hidden) host.append(row.line);
  }
  clear(key) {
    const row = this.rows.get(key);
    if (!row) return;
    this.rows.delete(key);
    clearTimeout(row.timer);
    if (!row.line) return;
    if (row.group) {
      row.group.rows.delete(row);
      if (row.group.rows.size) this.busy(row);
      else {
        this.groups.delete(row.name);
        this.indicator.warning(row.group, null);
      }
      return;
    }
    const doc = row.line.ownerDocument, focused = doc.activeElement === row.button;
    row.line.remove();
    if (focused) doc.getElementById(this.host.id === 'reader-updates' ? 'source-body' : 'main')?.focus({ preventScroll: true });
  }
  dispose() {
    if (this.slow) this.indicator?.warning(this, null);
    for (const [key, row] of this.rows) { this.clear(key); row.cancel(); }
    this.indicator = null;
  }
  offer(key, name, retry, cancel, { message = readMessage(name), label = 'Try again', immediate = false, quiet = false } = {}) {
    const row = { name, message, label, cancel, immediate, quiet, failures: 1 }, began = Date.now();
    this.rows.set(key, row);
    // Count failed attempts, not callers sharing one read. Fast live
    // invalidations can exhaust both retries before a short restart ends.
    // Only a fresh failure can show a notice. A timer alone never does.
    row.failed = () => {
      if (++row.failures < 3 || row.line || this.rows.get(key) !== row) return;
      if (Date.now() - began < (this.reconnecting() ? 3000 : 2000)) return;
      this.show(row);
    };
    row.run = async () => {
      if (row.busy || this.rows.get(key) !== row || !this.current()) return;
      row.busy = true;
      this.busy(row);
      try { await retry(); }
      finally { row.busy = false; this.busy(row); }
    };
    // A contact warning can precede both the socket close and the
    // indicator. Let the panel time its grace period without flashing
    // a local line during startup.
    if (immediate && (!quiet || this.indicator)) this.show(row);
    return row;
  }
}

// Opt in only at display reads, outside transport and shell admission. Each
// renderer retains its own cancellation even when the API shared the request.
export function displayView(api, name, args, options) {
  if (options?.singleRead) return api.view(name, args, options);
  // During cold opening there may be no other background reads yet to
  // confirm HTTP recovery. Let the retry itself supply that confirmation.
  return displayRead(api, name, args, (retry, openingRetry) => {
    if (!retry) return api.view(name, args, options);
    return api.view(name, args, {
      ...options,
      ...(api.connectionGate?.() && { readClass: 'background' }),
      openingRetry,
    });
  }, { ...options, foreground: () => options?.readClass !== 'background' });
}

export function displayRead(api, name, args, read, { signal, whileBusy, onRetry, foreground = () => true } = {}) {
  if (!readSubject(name)) return read();
  // The outline may queue a list before the shell has a page. Resolve the
  // page owning that read when it answers, then keep that owner for retries.
  const reader = () => typeof api === 'function' ? api() : api;
  const manager = () => reader()?.readNotices;
  const valid = () => !signal?.aborted && (!whileBusy || whileBusy());
  const key = JSON.stringify([name, args]);
  return read().then(value => {
    const notices = manager();
    if (notices?.current() && valid()) notices.rows.get(key)?.settle(value);
    return value;
  }, error => {
    const notices = manager();
    const current = () => notices?.current() && valid();
    if (!current() || !failedRead(error)) throw error;
    let row = notices.rows.get(key);
    if (!row) {
      const waiting = new Set();
      const settle = (value, failure) => {
        if (notices.rows.get(key) === row) notices.clear(key);
        for (const owner of waiting) owner.finish(value, failure);
      };
      // A serialized list may itself be waiting for this read to finish
      // before it can take another refresh. Give it a fresh turn on recovery.
      const later = () => {
        // After two quiet retries, keep the usual five-second cadence.
        // During a restart, probe once more beyond the connection grace.
        const delay = row.line ? 5000 : row.failures === 1 ? 750 : 1500;
        row.timer = setTimeout(() => {
          if (notices.rows.get(key) !== row) return;
          if (notices.current()) void row.run();
          else later(); // A temporary identity check can fence this turn.
        }, delay);
      };
      const retry = async () => {
        clearTimeout(row.timer);
        for (const owner of waiting) if (!owner.current()) owner.finish(null, cancelled());
        const owners = [...waiting];
        const owner = owners.at(-1);
        if (!owner) return;
        // Keep the existing dispatch owner. Any active foreground reader
        // sharing the result can supply the one wait recorded for that retry.
        const timing = reader()?.openingTiming;
        const retryAt = performance.now();
        let unmeasured = Boolean(timing && !timing.finished && owners.some(each => each.timing === timing));
        // A display callback can repeat a busy read. Only its first request
        // on this opening gets the display pause.
        const openingRetry = unmeasured ? recorder => {
          if (!unmeasured || recorder !== timing || timing.finished) return undefined;
          unmeasured = false;
          const observed = owners.findLast(each => each.timing === timing && waiting.has(each) && each.current());
          return observed ? Math.max(0, retryAt - observed.failedAt) : undefined;
        } : undefined;
        try {
          const value = await owner.read(true, openingRetry);
          if (owner.current()) settle(value);
          else owner.finish(null, cancelled());
        } catch (failure) {
          if (!owner.current()) owner.finish(null, cancelled());
          else if (!failedRead(failure)) settle(null, failure);
          else {
            const failedAt = performance.now();
            for (const subscriber of owners) if (subscriber.timing) subscriber.failedAt = failedAt;
            row.failed();
          }
        }
        if (waiting.size) later();
      };
      row = notices.offer(key, name, retry, () => settle(null, cancelled()));
      Object.assign(row, { waiting, settle });
      later();
    }
    return new Promise((resolve, reject) => {
      const abort = () => owner.finish(null, cancelled());
      const timing = reader()?.openingTiming;
      const observed = timing && !timing.finished && foreground() ? timing : undefined;
      const owner = { read, current, timing: observed, failedAt: observed ? performance.now() : undefined, finish(value, failure) {
        if (!row.waiting.delete(owner)) return;
        signal?.removeEventListener('abort', abort);
        if (!row.waiting.size && notices.rows.get(key) === row) notices.clear(key);
        if (failure || !current()) reject(failure ?? cancelled());
        else resolve(value);
      } };
      row.waiting.add(owner);
      signal?.addEventListener('abort', abort, { once: true });
      // A modal can offer the same retry while the page indicator is covered.
      onRetry?.(row.run);
    });
  });
}

// A live resource can need several reads. Suspend just the failed call,
// leaving its earlier answers in the renderer. Yield the pass to Freshness so
// other resources can run and its normal backoff can retry the exact call too.
export class LiveReads {
  constructor(notices, read, current) {
    this.notices = notices;
    this.read = read;
    this.current = current;
    this.waiting = new Set();
  }
  async view(name, args) {
    if (!this.active()) throw cancelled();
    try {
      const answer = await this.read(name, args);
      if (!this.active()) throw cancelled();
      return answer;
    }
    catch (error) {
      if (!this.active() || !readSubject(name) || !failedRead(error)) throw error;
      return new Promise((resolve, reject) => {
        const finish = (value, failure) => {
          this.waiting.delete(entry);
          this.notices.clear(entry);
          if (failure) reject(failure);
          else resolve(value);
        };
        const entry = { cancel: () => finish(null, cancelled()), retry: async () => {
          if (!this.active()) return entry.cancel();
          try {
            const answer = await this.read(name, args);
            if (this.active()) finish(answer);
            else entry.cancel();
          }
          catch (failure) {
            if (this.active() && failedRead(failure)) {
              entry.row.failed();
              this.failed(failure);
            }
            else finish(null, failure);
          }
        } };
        this.waiting.add(entry);
        entry.row = this.notices.offer(entry, name, entry.retry, entry.cancel);
        this.failed(error);
      });
    }
  }
  active() { return !this.stopped && this.current() && this.notices.current(); }
  async run(refresh) {
    // Keep a single listener on the renderer even through a long outage.
    // A manual retry can complete between passes, so retain its result.
    if (!this.result) {
      await new Promise((resolve, reject) => {
        this.failed = reject;
        this.resume = resolve;
        if (!this.task) {
          const finish = result => {
            this.result = result;
            for (const entry of this.waiting) entry.cancel();
            this.resume();
          };
          this.task = Promise.resolve().then(() => refresh((name, args) => this.view(name, args)))
            .then(value => finish({ value }), error => finish({ error }));
        } else for (const entry of this.waiting) {
          if (this.active()) void entry.row.run();
          else entry.cancel();
        }
      });
    }
    if ('error' in this.result) throw this.result.error;
    return this.result.value;
  }
  stop() {
    this.stopped = true;
    for (const entry of this.waiting) entry.cancel();
  }
}
