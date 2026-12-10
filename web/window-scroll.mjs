// Wheel gestures belong to the surface under them. The browser still scrolls
// its own scrollers, including nested tables and text fields.
const chrome = '.message-window-header, .message-window-footer, .floating-window-header, .floating-window-footer';
const scrollable = /^(auto|scroll|overlay)$/;

export function wheelDeltas(event, box) {
  const mode = event.deltaMode;
  const dx = event.deltaX, dy = event.deltaY;
  const sideways = event.shiftKey && !dx;
  return {
    x: (sideways ? dy : dx) * (mode === 1 ? 16 : mode === 2 ? box.clientWidth : 1),
    y: (sideways ? 0 : dy) * (mode === 1 ? 16 : mode === 2 ? box.clientHeight : 1),
  };
}

function canScroll(target, boundary, x, y) {
  const win = boundary.ownerDocument.defaultView;
  let horizontal = x !== 0, vertical = y !== 0;
  for (let box = target; box && (horizontal || vertical); box = box.parentElement) {
    const width = horizontal ? box.scrollWidth - box.clientWidth : 0;
    const height = vertical ? box.scrollHeight - box.clientHeight : 0;
    const style = width > 1 || height > 1 ? win.getComputedStyle(box) : null;
    if (width > 1 && (box.localName === 'input' || scrollable.test(style.overflowX))) {
      // ScrollLeft starts at zero and becomes negative in a right-to-left box.
      const left = style.direction === 'rtl' ? width + box.scrollLeft : box.scrollLeft;
      if (x < 0 ? left > 0 : left < width - 1) return true;
      horizontal = false;
    }
    if (height > 1 && scrollable.test(style.overflowY)) {
      if (y < 0 ? box.scrollTop > 0 : box.scrollTop < height - 1) return true;
      vertical = false;
    }
    if (box === boundary) break;
  }
  return false;
}

function wheelTarget(event) {
  return event.target?.nodeType === 1 ? event.target : event.target?.parentElement;
}

function keepWithin(event, target, boundary) {
  if (event.defaultPrevented || event.ctrlKey || event.metaKey) return;
  const { x, y } = wheelDeltas(event, boundary);
  if ((x || y) && !canScroll(target, boundary, x, y)) event.preventDefault();
}

function keepOverlay(event) {
  keepWithin(event, wheelTarget(event), event.currentTarget);
}

function keepWindowControl(event) {
  if (event.currentTarget.hasAttribute('data-window-controls')) keepOverlay(event);
}

// These controls are positioned beside their window in the page layer.
// A stable handler also lets their position be updated without rebinding it.
export function keepWindowOverlayScroll(overlay, followsAnchor = false) {
  overlay.addEventListener('wheel', followsAnchor ? keepWindowControl : keepOverlay, { passive: false });
}

export function keepWindowScroll(layer, reader) {
  const keep = event => {
    const target = wheelTarget(event);
    if (!target || (event.currentTarget === reader && reader.hasAttribute('data-card-reply'))) return;
    const surface = event.currentTarget === layer ? target.closest('#message-windows > *') : reader;
    if (!surface || !event.currentTarget.contains(surface)) return;
    if (target === reader) {
      // A native dialog receives the backdrop's events too.
      const box = reader.getBoundingClientRect();
      if (event.clientX < box.left || event.clientX >= box.right || event.clientY < box.top || event.clientY >= box.bottom) return;
    }
    keepWithin(event, target, target.closest(chrome) ?? surface);
  };
  layer?.addEventListener('wheel', keep, { passive: false });
  reader?.addEventListener('wheel', keep, { passive: false });
}
