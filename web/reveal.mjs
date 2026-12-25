// What the keys moved to, brought fully into view (item 379).
// scrollIntoView({ block: 'nearest' }) leaves the selection touching the edge,
// or, for something taller than the window, shows only the part it reached;
// this brings the whole of it into view with a buffer of MARGIN of the
// scrolling area's height on the side it comes in from, and puts the top of
// something too tall to fit that buffer below the area's top.
//
// Only where the keys move the selection: a pointer's click selects what it
// can already see, and the page stays where it is.
export const MARGIN = 0.1;

// The nearest box between el and the document that scrolls up and down; null
// for the document itself. A box that stays put on the screen (a fixed one,
// such as a drawer, or a sticky one that scrolls, such as a side rail) is
// where its rows scroll even while they all fit in it: scrolling the page
// under it would move nothing of it.
function scrollerOf(el) {
  const doc = el.ownerDocument, view = doc.defaultView;
  for (let at = el.parentElement; at && at !== doc.body && at !== doc.documentElement; at = at.parentElement) {
    const style = view.getComputedStyle(at);
    if (style.position === 'fixed') return at;
    if (/^(auto|scroll|overlay)$/.test(style.overflowY) && (at.scrollHeight > at.clientHeight || style.position === 'sticky')) return at;
  }
  return null;
}

// Keep the top of an in-place control fixed through a layout change.
export function keepTop(el, change) {
  const top = el.getBoundingClientRect().top;
  change();
  const by = el.getBoundingClientRect().top - top;
  if (Math.abs(by) >= 1) (scrollerOf(el) ?? el.ownerDocument.defaultView).scrollBy({ top: by, behavior: 'instant' });
}

// How far to scroll (positive: down) to bring a selection from top to bottom
// into the area from area.top to area.bottom, room being MARGIN of its height:
// - one that fits: the least scroll that shows all of it with room beyond the
//   edge it was nearest to or past (less room where only less is left over);
//   none when it already stands that far inside, or already shows whole
//   inside the room at both edges;
// - one taller than the area: its top one room below the area's top.
export function revealBy(selection, area, margin = MARGIN) {
  const height = area.bottom - area.top, size = selection.bottom - selection.top;
  if (height <= 0) return 0;
  if (size > height) return selection.top - (area.top + height * margin);
  const room = Math.min(height * margin, height - size);
  const low = selection.bottom > area.bottom - room, high = selection.top < area.top + room;
  // Inside the room at both edges, it already shows whole with what room is left over.
  if (low && high) return 0;
  if (low) return selection.bottom - (area.bottom - room);
  if (high) return selection.top - (area.top + room);
  return 0;
}

// A box's scroll-padding on one side, in pixels: how much of its edge a bar
// that stays put there (sticky or fixed) covers, as the page declares it.
export function scrollPadding(style, side) {
  const value = parseFloat(style[`scrollPadding${side}`]);
  return Number.isFinite(value) ? value : 0;
}

// Scrolls el's nearest scrolling box by revealBy. The area is what of that
// box shows in the window, less its scroll-padding. A rendered editor can
// supply its caret rectangle while keeping the field's scrolling parent.
export function revealSelection(el, { margin = MARGIN, viewport = null, onlyOffscreen = false,
  scroller, bottomGap = 0, scrollerBehavior = 'instant', selectionRect } = {}) {
  if (!el?.getBoundingClientRect || !el.isConnected) return;
  const doc = el.ownerDocument, view = doc.defaultView, box = scroller ?? scrollerOf(el);
  const shown = box ? box.getBoundingClientRect() : { top: 0, bottom: view.innerHeight };
  const style = view.getComputedStyle(box ?? doc.documentElement);
  const top = viewport?.offsetTop ?? 0;
  const bottom = top + (viewport?.height ?? view.innerHeight);
  const area = { top: Math.max(shown.top, top) + scrollPadding(style, 'Top'), bottom: Math.min(shown.bottom, bottom) - scrollPadding(style, 'Bottom') };
  const selection = selectionRect ?? el.getBoundingClientRect();
  // Sticky controls and the bottom shelf declare what they cover.
  for (const cover of box?.querySelectorAll?.('[data-selection-occluder]') ?? []) {
    if (cover.contains(el)) continue;
    const rect = cover.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0 || rect.right <= selection.left || rect.left >= selection.right ||
        rect.bottom <= area.top || rect.top >= area.bottom) continue;
    if (cover.dataset.selectionOccluder === 'top') area.top = Math.min(area.bottom, rect.bottom);
    if (cover.dataset.selectionOccluder === 'bottom') area.bottom = Math.max(area.top, rect.top);
  }
  if (onlyOffscreen && selection.bottom > area.top && selection.top < area.bottom) return;
  if (bottomGap && selection.bottom > area.bottom) {
    const spare = area.bottom - area.top - (selection.bottom - selection.top);
    area.bottom -= Math.max(0, Math.min(bottomGap, spare));
  }
  const by = Math.round(revealBy(selection, area, margin));
  if (!by) return;
  if (box) box.scrollBy({ top: by, behavior: scrollerBehavior });
  else view.scrollBy({ top: by, behavior: 'instant' });
}

export function flashAttention(element, id, duration) {
  const accent = 'color-mix(in srgb, var(--accent) 18%, transparent)';
  for (const animation of element.getAnimations()) {
    if (animation.id === id) animation.cancel();
  }
  const flash = element.animate([
    { backgroundColor: accent, boxShadow: 'inset 0 0 0 2px var(--accent)' },
    { backgroundColor: getComputedStyle(element).backgroundColor, boxShadow: 'inset 0 0 0 2px transparent' },
  ], { duration, easing: 'ease-out' });
  flash.id = id;
}
