// A quiet tab can keep its outline when the feed is still at the last read.
export class OutlineReturn {
  constructor(live, visible) {
    this.live = live;
    this.heard = live.seq;
    this.read = null;
    this.hidden = false;
    this.interrupted = false;
    this.refreshedWhileDown = false;
    if (!visible) this.visibility(false);
  }
  sequence() {
    return this.live.state === 'live' && Number.isSafeInteger(this.heard) ? this.heard : null;
  }
  observe(event) {
    if (Number.isSafeInteger(event.seq)) this.heard = event.seq;
    if (this.hidden && event.kind === 'state' && event.state !== 'live') this.interrupted = true;
    if (event.state !== 'live') return false;
    const refreshed = this.refreshedWhileDown;
    this.refreshedWhileDown = false;
    return refreshed;
  }
  visibility(visible) {
    const seq = this.sequence();
    if (!visible) {
      if (!this.hidden) this.interrupted = seq === null;
      this.hidden = true;
      return null;
    }
    if (!this.hidden) return null;
    this.hidden = false;
    if (!this.interrupted && seq !== null) return seq === this.read ? null : 'changes';
    this.refreshedWhileDown = seq === null;
    return 'full';
  }
}
