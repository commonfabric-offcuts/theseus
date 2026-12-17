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
    moveable = true, margin = 8, minimumWidth = 288, minimumHeight = () => 0 }) {
    Object.assign(this, { layer, changed, onClose, margin, minimumWidth, minimumHeight });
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
        const ratio = this.aspect;
        const width = ratio ? initial.width + (x + y / ratio) / (1 + 1 / ratio ** 2) : initial.width + x;
        this.place({ width, height: initial.height + y, resize: true });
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

  place({ width = this.state.width, height = this.state.height, resize = false } = {}) {
    const { state, win, margin, minimumWidth } = this;
    const availableWidth = Math.max(0, win.innerWidth - 2 * margin);
    const availableHeight = Math.max(0, win.innerHeight - 2 * margin);
    this.footerHeight = this.footer.hidden ? 0 : this.footer.offsetHeight || this.footerHeight || 0;
    const chrome = this.header.offsetHeight + this.footerHeight + 2;
    const maxWidth = resize ? availableWidth - state.x : availableWidth;
    const maxHeight = resize ? availableHeight - state.y : availableHeight;
    const minWidth = Math.min(minimumWidth, maxWidth);
    const minHeight = Math.min(Math.max(chrome + 1, this.minimumHeight()), maxHeight);
    const widthFromHeight = this.aspect ? (maxHeight - chrome) * this.aspect : maxWidth;
    // Keep full height even when a wide picture hits the horizontal limit.
    const full = this.aspect && state.beforeFullHeight;
    if (full) width = maxWidth;
    width = clamp(width, minWidth, Math.min(maxWidth, Math.max(minWidth, widthFromHeight)));
    if (this.aspect) height = full ? maxHeight : width / this.aspect + chrome;
    if (full) {
      state.x = full.x + (full.width - width) / 2;
      state.y = 0;
    }
    height = clamp(height, minHeight, maxHeight);
    state.width = width;
    state.height = height;
    // Repositioning from a document mutation observer must settle without writing the same attributes again.
    const folded = String(state.folded);
    if (this.panel.dataset.folded !== folded) this.panel.dataset.folded = folded;
    const expanded = String(!state.folded);
    if (this.title.getAttribute('aria-expanded') !== expanded) this.title.setAttribute('aria-expanded', expanded);
    this.setPlacementStyle('width', width + 'px');
    this.setPlacementStyle('height', state.folded ? '' : height + 'px');
    const shownHeight = state.folded ? this.panel.offsetHeight : height;
    const dock = this.dockedPosition?.(width, shownHeight);
    if (dock) Object.assign(state, dock);
    state.x = clamp(state.x, 0, availableWidth - width);
    state.y = clamp(state.y, 0, availableHeight - shownHeight);
    this.setPlacementStyle('transform', `translate(${state.x + margin}px, ${state.y + margin}px)`);
    this.layout?.();
  }
}
