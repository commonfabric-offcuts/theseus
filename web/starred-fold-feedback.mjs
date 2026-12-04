// The fold guard owns the refusal. This surface only explains it and offers
// the existing Unstar action.
const SHOW_FOR = 4000;
const SPRING_FOR = 320;
const PULSE_FOR = 420;

export const resistedFoldDistance = dx => -24 * Math.expm1(-Math.max(0, dx) / 50);

const reduced = node => node.ownerDocument.defaultView?.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
const springs = new WeakMap();

export function starredFoldDrag(surface, current) {
  if (!surface?.animate || reduced(surface)) return null;
  let distance = 0;
  const stopPreview = () => {
    if (!distance) return;
    const from = distance;
    distance = 0;
    surface.style.translate = '';
    if (!surface.isConnected || reduced(surface)) return;
    springs.set(surface, surface.animate(
      [{ translate: `${from}px` }, { translate: '0px' }],
      { duration: SPRING_FOR, easing: 'cubic-bezier(.2,.8,.3,1)' }));
  };
  return {
    move(dx) {
      if (!current()) { stopPreview(); return; }
      springs.get(surface)?.cancel();
      distance = resistedFoldDistance(dx);
      surface.style.translate = distance ? `${distance}px` : '';
    },
    stopPreview,
    end: stopPreview,
  };
}

export class StarredFoldFeedback {
  constructor(doc) { this.doc = doc; }

  clear({ restoreFocus = false } = {}) {
    const active = this.active;
    if (!active) return;
    this.active = null;
    const { row, outside, timer, pulse, star, current } = active;
    this.doc.defaultView.clearTimeout(timer);
    this.doc.removeEventListener('pointerdown', outside, true);
    pulse?.cancel();
    const focused = restoreFocus && row.contains(this.doc.activeElement);
    row.remove();
    if (focused && current()) star?.focus({ preventScroll: true });
  }

  show({ host, header, star, current, unstar, announcement }) {
    const doc = this.doc, view = doc.defaultView;
    if (!host?.isConnected || !view?.setTimeout || !current()) return false;
    this.clear();
    const row = doc.createElement('div');
    row.className = 'starred-fold-feedback';
    const text = doc.createElement('span');
    text.textContent = '★ Starred, so it stays open';
    // The established announcement carries the same reason without speaking
    // the decoration. A modal Reader needs its live region inside the dialog.
    text.setAttribute('aria-hidden', 'true');
    const button = doc.createElement('button');
    button.type = 'button';
    button.textContent = 'Unstar';
    row.append(text, button);
    let live;
    if (announcement) {
      live = doc.createElement('span');
      live.className = 'sr-only';
      live.setAttribute('role', 'status');
      row.append(live);
    }
    if (header && header !== host) header.after(row);
    else host.prepend(row);
    if (live) view.requestAnimationFrame(() => {
      if (this.active?.row === row) live.textContent = announcement;
    });
    const outside = event => { if (!row.contains(event.target)) this.clear(); };
    doc.addEventListener('pointerdown', outside, true);
    const pulse = star?.animate && !reduced(star) ? star.animate(
      [{ scale: 1, color: 'var(--stack-star)' }, { scale: 1.35, offset: .45, color: 'var(--stack-star)' },
        { scale: 1, color: 'var(--stack-star)' }], { duration: PULSE_FOR, easing: 'ease-in-out' }) : null;
    const timer = view.setTimeout(() => this.clear({ restoreFocus: true }), SHOW_FOR);
    this.active = { row, outside, timer, pulse, star, current };
    button.onclick = () => {
      this.clear({ restoreFocus: true });
      if (current()) unstar();
    };
    return true;
  }
}
