const fallTime = 450;
const bounceTime = 120;
const pulseTime = 150;
const limit = 3;

const inTopic = (pending, topic) => [...pending].filter(([, sourceTopic]) => topic === null || sourceTopic === topic);

export class ForYouArrivals {
  constructor(doc, reducedMotion, reader, repaint = () => {}) {
    Object.assign(this, { doc, reducedMotion, reader, repaint });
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
      const activity = this.activity;
      if (activity && !activity.launched) {
        activity.entries = activity.entries.filter(([root]) => currentRoots.has(root));
      }
    }
    for (const item of items) {
      const { root_id: root, topic_id: topic, wait } = item;
      if (item.release || item.wiki_deadline || !Number.isFinite(wait.sent_ms)) continue;
      const arrival = wait.snooze?.woke_ms ?? wait.sent_ms;
      const seenAtEdge = previousRoots.has(root) && arrival === previousNewest;
      if (arrival > this.newest) {
        this.newest = arrival;
        this.newestRoots = new Set();
      }
      if (arrival === this.newest) this.newestRoots.add(root);
      if (baseline || wait.author_id === this.reader || knownRows.has(root) ||
          arrival < previousNewest || seenAtEdge) continue;
      this.pending.set(root, topic);
      if (phone) this.chipPending.set(root, topic);
    }
  }

  rootsFor(topic) { return inTopic(this.pending, topic).map(([root]) => root); }

  paint(target, count, { topic = null, chip = false, format = String, folded = false } = {}) {
    if (this.doc.visibilityState !== 'visible' || !target?.isConnected || !Number.isFinite(count)) return;
    const activity = this.activity;
    if (activity && (activity.target !== target || activity.topic !== topic)) this.stop();
    const pending = chip ? this.chipPending : this.pending;
    const matching = inTopic(pending, topic);
    if (!matching.length) {
      if (this.activity && count < this.activity.count) this.stop();
      else if (this.activity && count > this.activity.count && !this.activity.launched) {
        this.activity.count = count;
        target.dataset.arrivalCount = this.activity.format(Math.max(0, count - this.activity.entries.length));
      }
      return;
    }
    if (this.activity?.launched) {
      // The number of balls is fixed when the fall starts. A later arrival
      // keeps its own place in the next batch and the visible count.
      this.activity.followUp = true;
      if (this.activity.complete) target.dataset.arrivalCount = this.activity.format(this.activity.count);
      return;
    }
    const entries = matching.map(([root, sourceTopic]) => [root, sourceTopic, !chip && this.chipPending.has(root)]);
    for (const [root] of entries) {
      pending.delete(root);
      if (!chip) this.chipPending.delete(root);
    }
    if (this.activity && !this.activity.complete) {
      this.activity.count = count;
      this.activity.entries.push(...entries);
      return;
    }
    this.stop();
    const run = this.activity = { target, count, entries, format, folded, chip, topic };
    target.dataset.arrivalCount = format(Math.max(0, count - entries.length));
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
    if (!run.entries.length) {
      this.stop();
      return;
    }
    const bounds = target.getBoundingClientRect();
    const y = bounds.top + bounds.height / 2;
    if (!bounds.width || y < 0 || y > this.window.innerHeight) {
      this.stop();
      return;
    }
    run.launched = true;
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
    const flights = Math.min(limit, run.entries.length);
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
        if (last && !run.followUp) delete target.dataset.arrivalCount;
        else if (last) target.dataset.arrivalCount = run.format(run.count);
        else target.dataset.arrivalCount = run.format(Math.max(0, run.count - run.entries.length) + contacted);
        this.pulse?.cancel();
        this.pulse = target.animate([{ transform: 'scale(1)' }, { transform: 'scale(1.2)' },
          { transform: 'scale(1)' }], pulseTime);
        const hop = ball.animate([{ transform: land }, { transform: bounce }, { transform: land }],
          { duration: bounceTime, fill: 'forwards' });
        run.flights.push(hop);
        hop.finished.then(() => {
          if (this.activity !== run) return;
          ball.hidden = true;
          if (last) {
            this.stop(false);
            if (run.followUp) this.repaint();
          }
        }, () => {});
      }, () => {});
    }
  }

  stop(cancelPulse = true) {
    if (cancelPulse) this.pulse?.cancel();
    const run = this.activity;
    if (!run) return;
    this.activity = null;
    if (!run.launched) {
      const pending = run.chip ? this.chipPending : this.pending;
      for (const [root, topic, alsoChip] of run.entries) {
        pending.set(root, topic);
        if (alsoChip) this.chipPending.set(root, topic);
      }
    }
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
