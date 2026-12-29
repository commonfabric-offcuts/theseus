// Scroll admission only. The page retains the cursor, read and placement owners.
export class OlderFeed {
  constructor({ feed, end = null, ready, load, failed, win = window, doc = document }) {
    Object.assign(this, { feed, end, ready, load, failed, win, doc });
    const direction = end ? 1 : -1;
    const keys = end ? ['End', 'PageDown', 'ArrowDown'] : ['Home', 'PageUp', 'ArrowUp'];
    this.intent = false; this.pending = false; this.disposed = false;
    this.listeners = [];
    const on = (name, fn) => { win.addEventListener(name, fn, { passive: true }); this.listeners.push([name, fn]); };
    on('pointerdown', () => { this.intent = false; });
    on('wheel', event => {
      if (event.deltaY * direction <= 0) { this.intent = false; return; }
      this.towardEdge(event.target, { chainCardEdge: !event.defaultPrevented && !event.ctrlKey && !event.shiftKey });
    });
    on('touchstart', event => { this.touching = true; this.touchY = event.touches.length === 1 ? event.touches[0].clientY : null; this.touchAsked = false; });
    on('touchend', () => { this.touching = false; });
    on('touchcancel', () => { this.touching = false; this.intent = false; });
    on('touchmove', event => {
      const y = event.touches.length === 1 ? event.touches[0].clientY : null;
      if (y !== null && this.touchY !== null) {
        const movement = (this.touchY - y) * direction;
        if (movement > 0 && !this.touchAsked) this.touchAsked = this.towardEdge(event.target);
        if (movement < 0) this.intent = false;
      }
      this.touchY = y;
    });
    on('keydown', event => {
      if (!event.defaultPrevented && !event.altKey && !event.metaKey && !event.ctrlKey && !event.shiftKey &&
          keys.includes(event.key) && !event.target?.closest?.('button,a,[role=button],[role=menuitem]')) this.towardEdge(event.target);
      else this.intent = false;
    });
    on('scroll', () => {
      if (!this.intent) return;
      const y = win.scrollY, movement = (y - this.y) * direction;
      if (movement < 0) this.intent = false;
      this.y = y;
      if (movement > 0 && this.intent && !this.pending && this.nearEdge()) this.request();
    });
  }
  nearEdge() {
    if (this.end) {
      const control = this.end();
      if (!control?.isConnected) return false;
      const box = control.getBoundingClientRect();
      return box.height > 0 && box.bottom >= 0 && box.top <= this.win.innerHeight + 160;
    }
    const box = this.feed.getBoundingClientRect();
    return this.feed.isConnected && !this.feed.hidden && box.height > 0 && box.top >= -1 && box.top < this.win.innerHeight;
  }
  pageOwns(target, { chainCardEdge = false } = {}) {
    const region = this.feed.closest?.('main');
    if (region && target !== this.doc.body && target !== this.doc.documentElement && !region.contains(target)) return false;
    if (target?.closest?.('input,textarea,select,[contenteditable]')) return false;
    for (let node = target; node && node !== this.doc.body && node !== this.doc.documentElement; node = node.parentElement) {
      if (!(node.scrollHeight > node.clientHeight)) continue;
      const style = this.win.getComputedStyle(node);
      if (!/^(auto|scroll)$/.test(style.overflowY)) continue;
      // A wheel can chain out of a card once it reaches the edge in the wheel's direction.
      const atEdge = this.end ? node.scrollTop + node.clientHeight >= node.scrollHeight - 1 : node.scrollTop <= 0;
      if (!(chainCardEdge && node.matches?.('.message-card.scroll-in-place') &&
          this.feed.contains(node) && atEdge && style.overscrollBehaviorY === 'auto')) return false;
    }
    return true;
  }
  towardEdge(target, options) {
    if (this.disposed || this.pending || !this.pageOwns(target, options) || !this.ready()) return false;
    // Only a gesture can admit a page. Opening and resetting a feed need
    // neither a direction nor a synchronous scroll position.
    if (!this.intent) this.y = this.win.scrollY;
    this.intent = true;
    return this.nearEdge() ? this.request() : false;
  }
  request() {
    this.intent = false;
    if (this.disposed || this.pending || !this.ready()) return false;
    if (this.touching) this.touchAsked = true;
    this.pending = true;
    Promise.resolve().then(() => { if (!this.disposed && this.ready()) return this.load(); })
      .catch(error => { if (!this.disposed) this.failed(error); })
      .finally(() => { this.pending = false; this.intent = false; });
    return true;
  }
  dispose() {
    this.disposed = true; this.intent = false;
    for (const [name, fn] of this.listeners) this.win.removeEventListener(name, fn);
    this.listeners = [];
  }
}
