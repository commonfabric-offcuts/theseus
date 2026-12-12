const fallTime = 450;
const bounceTime = 120;
const pulseTime = 150;
const limit = 3;

const inTopic = (pending, topic) => [...pending].filter(([, sourceTopic]) => topic === null || sourceTopic === topic);

export class ForYouArrivals {
  constructor(doc, reducedMotion, reader) {
    Object.assign(this, { doc, reducedMotion, reader });
    this.window = doc.defaultView;
    this.pending = new Map();
    this.chipPending = new Map();
    this.newest = -Infinity;
    this.newestRoots = new Set();
    this.started = -Infinity;
  }

  observe(items, knownRows, { baseline, complete, phone }) {
    // Use new waits from the existing ordered view. A page turning over,
    // an edited wait, and a release row do not add to the For you count.
    const previousNewest = this.newest;
    const previousRoots = this.newestRoots;
    if (complete) {
      const currentRoots = new Set(items.map(item => item.root_id));
      for (const pending of [this.pending, this.chipPending]) {
        for (const root of pending.keys()) if (!currentRoots.has(root)) pending.delete(root);
      }
    }
    for (const item of items) {
      const { root_id: root, topic_id: topic, wait } = item;
      if (item.release || !Number.isFinite(wait.sent_ms)) continue;
      const seenAtEdge = previousRoots.has(root);
      if (wait.sent_ms > this.newest) {
        this.newest = wait.sent_ms;
        this.newestRoots = new Set();
      }
      if (wait.sent_ms === this.newest) this.newestRoots.add(root);
      if (baseline || wait.author_id === this.reader || knownRows.has(root) ||
          wait.sent_ms < previousNewest || seenAtEdge) continue;
      this.pending.set(root, topic);
      if (phone) this.chipPending.set(root, topic);
    }
  }

  countFor(topic) { return inTopic(this.pending, topic).length; }

  paint(target, count, { topic = null, chip = false, format = String, folded = false } = {}) {
    if (this.doc.visibilityState !== 'visible' || !target?.isConnected || !Number.isFinite(count)) return;
    const pending = chip ? this.chipPending : this.pending;
    const matching = inTopic(pending, topic);
    const amount = matching.length;
    const activity = this.activity;
    if (activity && activity.target !== target) this.stop();
    if (!amount) {
      if (this.activity && count < this.activity.count) this.stop();
      else if (this.activity && count > this.activity.count && !this.activity.contacted) {
        this.activity.count = count;
        target.dataset.arrivalCount = this.activity.format(Math.max(0, count - this.activity.amount));
      }
      return;
    }
    for (const [root] of matching) {
      pending.delete(root);
      if (!chip) this.chipPending.delete(root);
    }
    if (this.activity && !this.activity.complete) {
      this.activity.count = count;
      this.activity.amount += amount;
      return;
    }
    this.stop();
    const run = this.activity = { target, count, amount, format, folded, chip };
    target.dataset.arrivalCount = format(Math.max(0, count - amount));
    const wait = this.reducedMotion.matches ? 0 : Math.max(0, 1000 - (performance.now() - this.started));
    run.timer = this.window.setTimeout(() => {
      run.frame = this.window.requestAnimationFrame(() => {
        run.frame = this.window.requestAnimationFrame(() => this.play(run));
      });
    }, wait);
  }

  layer() {
    if (this.overlay) return this.overlay;
    const overlay = this.overlay = this.doc.createElement('div');
    overlay.className = 'for-you-arrival';
    overlay.setAttribute('aria-hidden', 'true');
    overlay.inert = true;
    overlay.hidden = true;
    if (typeof overlay.showPopover === 'function') overlay.popover = 'manual';
    for (let index = 0; index < limit; index++) {
      const ball = this.doc.createElement('span');
      ball.hidden = true;
      overlay.append(ball);
    }
    this.doc.body.append(overlay);
    return overlay;
  }

  play(run) {
    const { target } = run;
    if (this.activity !== run || this.doc.visibilityState !== 'visible') return;
    const bounds = target.getBoundingClientRect();
    const y = bounds.top + bounds.height / 2;
    if (!bounds.width || y < 0 || y > this.window.innerHeight) {
      this.stop();
      return;
    }
    run.contacted = 0;
    if (this.reducedMotion.matches) {
      delete target.dataset.arrivalCount;
      this.pulse = target.animate([{ filter: 'brightness(1)' }, { filter: 'brightness(1.45)' },
        { filter: 'brightness(1)' }], pulseTime);
      this.activity = null;
      return;
    }
    this.started = performance.now();
    const overlay = this.layer();
    overlay.dataset.destination = run.folded ? 'folded' : run.chip ? 'chip' : target.closest('dialog') ? 'sheet' : 'window';
    overlay.style.setProperty('--arrival-x', bounds.left + bounds.width / 2 - 5 + 'px');
    overlay.hidden = false;
    overlay.showPopover?.();
    const flights = Math.min(limit, run.amount);
    const land = 'translateY(' + (y - 5) + 'px)';
    const bounce = 'translateY(' + (y - 11) + 'px)';
    run.flights = [];
    for (let index = 0; index < flights; index++) {
      const ball = overlay.children[index];
      ball.hidden = false;
      const fall = ball.animate([
        { transform: 'translateY(-10px)' }, { transform: land },
      ], { duration: fallTime, delay: index * 150, fill: 'both', easing: 'cubic-bezier(.55,0,1,.45)' });
      run.flights.push(fall);
      fall.finished.then(() => {
        if (this.activity !== run) return;
        const contacted = ++run.contacted;
        const last = contacted === flights;
        run.complete = last;
        if (last) delete target.dataset.arrivalCount;
        else target.dataset.arrivalCount = run.format(Math.max(0, run.count - run.amount) + contacted);
        this.pulse?.cancel();
        this.pulse = target.animate([{ transform: 'scale(1)' }, { transform: 'scale(1.2)' },
          { transform: 'scale(1)' }], pulseTime);
        const hop = ball.animate([{ transform: land }, { transform: bounce }, { transform: land }],
          { duration: bounceTime, fill: 'forwards' });
        run.flights.push(hop);
        hop.finished.then(() => {
          if (this.activity !== run) return;
          ball.hidden = true;
          if (last) this.stop(false);
        }, () => {});
      }, () => {});
    }
  }

  stop(cancelPulse = true) {
    if (cancelPulse) this.pulse?.cancel();
    const run = this.activity;
    if (!run) return;
    this.activity = null;
    this.window.clearTimeout(run.timer);
    this.window.cancelAnimationFrame(run.frame);
    delete run.target.dataset.arrivalCount;
    for (const flight of run.flights ?? []) flight.cancel();
    if (this.overlay && !this.overlay.hidden) {
      this.overlay.hidePopover?.();
      this.overlay.hidden = true;
      for (const ball of this.overlay.children) ball.hidden = true;
    }
  }

  reset() {
    this.stop();
    this.pending.clear();
    this.chipPending.clear();
    this.newest = -Infinity;
    this.newestRoots.clear();
  }

  dispose() {
    this.reset();
    this.overlay?.remove();
  }
}
