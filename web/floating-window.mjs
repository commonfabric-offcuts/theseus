const order = panel => Number(panel.style.zIndex) || 0;
export const clamp = (value, min, max) => Math.min(Math.max(min, value), Math.max(min, max));

export function raiseWindow(layer, panel) {
  const highest = Math.max(0, ...Array.from(layer.children, order));
  if (highest && order(panel) === highest) return false;
  panel.style.zIndex = String(highest + 1);
  return true;
}

export function raiseWindowGroup(layer, front) {
  const panels = [...layer.children].sort((a, b) => order(a) - order(b));
  for (const panel of panels) if (panel !== front && panel.classList.contains('message-window'))
    panel.style.zIndex = String(order(panel) + panels.length);
  raiseWindow(layer, front);
}

function node(doc, tag, className, text = '') {
  const element = doc.createElement(tag);
  element.className = className;
  if (tag === 'button') element.type = 'button';
  element.textContent = text;
  return element;
}

// Pointer capture keeps the drag with its handle when the frame moves.
export function windowDrag(handle, allowed, { start, move, end }) {
  let press;
  handle.addEventListener('pointerdown', event => {
    if (press || event.button !== 0 || !allowed(event)) return;
    press = { id: event.pointerId, x: event.clientX, y: event.clientY };
    if (event.target instanceof handle.ownerDocument.defaultView.Element)
      event.target.setPointerCapture(event.pointerId);
  });
  handle.addEventListener('pointermove', event => {
    if (press?.id !== event.pointerId) return;
    const x = event.clientX - press.x, y = event.clientY - press.y;
    if (!press.dragged && Math.hypot(x, y) < 6) return;
    if (!press.dragged) {
      press.dragged = true;
      start();
    }
    move(x, y);
  });
  const finish = event => {
    if (press?.id !== event.pointerId) return;
    const { dragged } = press;
    press = null;
    if (dragged) end();
  };
  for (const kind of ['pointerup', 'pointercancel', 'lostpointercapture']) handle.addEventListener(kind, finish);
}

export class FloatingWindow {
  constructor({ layer, label, saved, onClose, onMore, onResize, changed, wholeHeader = false, escape = true,
    moveable = true, margin = 8, topMargin = margin, minimumWidth = 288, minimumHeight = () => 0 }) {
    Object.assign(this, { layer, changed, onClose, margin, topMargin, minimumWidth, minimumHeight });
    const doc = layer.ownerDocument;
    this.win = doc.defaultView;
    this.state = { x: 0, y: 0, width: 0, height: 0, folded: false, ...saved };
    this.resizing = false;
    this.placementStyle = { width: '', height: '', transform: '' };
    this.panel = node(doc, 'section', 'message-window floating-window');
    this.panel.setAttribute('role', 'group');
    const header = this.header = node(doc, 'header', 'message-window-header floating-window-header');
    this.title = node(doc, 'button', 'floating-window-title');
    const cue = node(doc, 'span', 'floating-window-cue', '›');
    cue.setAttribute('aria-hidden', 'true');
    this.name = node(doc, 'strong', 'floating-window-name');
    this.byline = node(doc, 'span', 'floating-window-byline');
    this.title.append(cue, this.name, this.byline);
    this.more = node(doc, 'button', 'floating-window-action', '⋯');
    this.more.setAttribute('aria-label', 'Window actions');
    this.more.setAttribute('aria-haspopup', 'menu');
    const close = node(doc, 'button', 'floating-window-action', '✕');
    this.closeButton = close;
    close.setAttribute('aria-label', 'Close window');
    header.append(this.title, this.more, close);
    this.body = node(doc, 'div', 'floating-window-body');
    this.footer = node(doc, 'footer', 'floating-window-footer');
    this.grip = node(doc, 'div', 'floating-window-grip');
    this.grip.setAttribute('aria-hidden', 'true');
    this.panel.append(header, this.body, this.footer, this.grip);
    this.setName(label);
    if (moveable) {
      this.panel.addEventListener('pointerdown', () => this.raise());
      this.panel.addEventListener('focusin', () => this.raise());
    }
    this.panel.addEventListener('keydown', event => {
      if (!escape || event.key !== 'Escape' || event.defaultPrevented || doc.querySelector('.message-menu-list')) return;
      event.preventDefault();
      event.stopPropagation();
      onClose();
    });
    this.more.onclick = () => onMore(this.more);
    close.onclick = onClose;
    if (!moveable) return;
    let moved = false, initial;
    const handle = wholeHeader ? header : this.title;
    const canDrag = event => !wholeHeader || this.title.contains(event.target) ||
      !event.target.closest('a, button, input, textarea, select, [role=button], [contenteditable]');
    handle.addEventListener('pointerdown', event => { if (canDrag(event)) moved = false; });
    handle.addEventListener('click', event => {
      if (!canDrag(event)) return;
      if (moved && event.detail > 0) return;
      this.win.getSelection()?.removeAllRanges();
      this.state.folded = !this.state.folded;
      this.place();
      changed();
    });
    windowDrag(handle, canDrag, {
      start: () => {
        moved = true;
        this.undock?.();
        initial = { ...this.state };
        this.win.getSelection()?.removeAllRanges();
        this.panel.classList.add('message-window-dragging');
      },
      move: (x, y) => {
        this.state.x = initial.x + x;
        this.state.y = initial.y + y;
        this.place();
        changed(false);
      },
      end: () => {
        this.panel.classList.remove('message-window-dragging');
        changed();
      },
    });
    windowDrag(this.grip, () => !this.state.folded, {
      start: () => {
        this.undock?.();
        initial = { ...this.state };
        this.resizing = true;
      },
      move: (x, y) => {
        this.place({ width: initial.width + x, height: initial.height + y, resize: true });
        changed(false);
      },
      end: () => {
        this.resizing = false;
        if (this.state.height !== initial.height) onResize?.(this.state.height);
        changed();
      },
    });
  }

  setName(label) {
    this.name.textContent = label;
    this.panel.setAttribute('aria-label', label);
  }

  raise() {
    if (raiseWindow(this.layer, this.panel)) this.changed(false);
  }

  setPlacementStyle(property, value) {
    // CSSOM serializes fractional lengths differently from the value we requested.
    if (this.placementStyle[property] === value) return;
    this.panel.style[property] = value;
    this.placementStyle[property] = value;
  }

  chromeHeight() {
    this.footerHeight = this.footer.hidden ? 0 : this.footer.offsetHeight || this.footerHeight || 0;
    return (this.topGrip?.offsetHeight || 0) + this.header.offsetHeight + this.footerHeight + 2;
  }

  place({ width = this.state.width, height = this.state.height, resize = false } = {}) {
    const { state, win, margin, minimumWidth } = this;
    const availableWidth = Math.max(0, win.innerWidth - 2 * margin);
    const availableHeight = Math.max(0, win.innerHeight - this.topMargin - margin);
    // Repositioning from a document mutation observer must settle without writing the same attributes again.
    const folded = String(state.folded);
    if (this.panel.dataset.folded !== folded) this.panel.dataset.folded = folded;
    const expanded = String(!state.folded);
    if (this.title.getAttribute('aria-expanded') !== expanded) this.title.setAttribute('aria-expanded', expanded);
    const chrome = this.chromeHeight();
    const maxWidth = resize ? availableWidth - state.x : availableWidth;
    const maxHeight = resize ? availableHeight - state.y : availableHeight;
    const minWidth = Math.min(minimumWidth, maxWidth);
    const minHeight = Math.min(Math.max(chrome + 1, this.minimumHeight()), maxHeight);
    width = this.maximized ? availableWidth : clamp(width, minWidth, maxWidth);
    height = this.maximized ? availableHeight : clamp(height, minHeight, maxHeight);
    state.width = width;
    state.height = height;
    this.setPlacementStyle('width', width + 'px');
    this.setPlacementStyle('height', state.folded ? '' : height + 'px');
    const shownHeight = state.folded ? this.panel.offsetHeight : height;
    const foldOffset = Math.max(0, height - shownHeight);
    const dock = this.dockedPosition?.(width, shownHeight);
    state.x = clamp(dock?.x ?? state.x, 0, availableWidth - width);
    const top = clamp(dock?.y ?? state.y + foldOffset, 0, availableHeight - shownHeight);
    // Store the expanded top so a drag on the bar also moves the full frame.
    state.y = top - foldOffset;
    this.setPlacementStyle('transform', `translate(${state.x + margin}px, ${top + this.topMargin}px)`);
    this.layout?.();
  }
}
