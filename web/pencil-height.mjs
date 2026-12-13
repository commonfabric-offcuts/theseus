const heightKey = 'theseus-pencil-height';
const desktop = '(min-width: 761px) and (pointer: fine)';
const heldProperty = '--pencil-held-height';
const resizedProperty = '--pencil-resized-height';

function verticalFrame(style) {
  return parseFloat(style.borderTopWidth) + parseFloat(style.borderBottomWidth) +
    parseFloat(style.paddingTop) + parseFloat(style.paddingBottom);
}

// The device height belongs to the outer sheet. The existing composer
// retains mode growth within each opening and owns the draft's Taller choice.
export class PencilHeight {
  constructor(sheet, composer, resize) {
    this.sheet = sheet;
    this.composer = composer;
    this.resize = resize;
    const doc = sheet.ownerDocument;
    this.win = doc.defaultView;
    this.desktop = this.win.matchMedia(desktop);
    try {
      const saved = Number(this.win.localStorage.getItem(heightKey));
      if (Number.isFinite(saved) && saved > 0) this.saved = saved;
    } catch { /* A height still works for this page without device storage. */ }

    const edge = this.edge = doc.createElement('div');
    edge.className = 'pencil-height-edge';
    edge.tabIndex = 0;
    edge.setAttribute('role', 'separator');
    edge.setAttribute('aria-orientation', 'horizontal');
    edge.setAttribute('aria-label', 'Sheet height');
    edge.setAttribute('aria-controls', composer.id);
    edge.title = 'Drag to resize. Double-click to reset.';
    sheet.append(edge);
    edge.addEventListener('focus', () => { if (this.active()) this.sync(this.measure().minimum); });
    edge.addEventListener('pointerdown', event => this.begin(event));
    edge.addEventListener('pointermove', event => this.move(event));
    for (const name of ['pointerup', 'pointercancel', 'lostpointercapture']) {
      edge.addEventListener(name, event => this.end(event));
    }
    edge.addEventListener('click', event => { event.preventDefault(); event.stopPropagation(); });
    edge.addEventListener('dblclick', event => {
      if (!this.active()) return;
      event.preventDefault(); event.stopPropagation();
      this.remember(null);
      this.resize(null);
    });
    edge.addEventListener('keydown', event => this.key(event));
    this.changed = () => {
      if (this.active() && this.saved !== undefined) this.resize(this.saved);
      else if (sheet.hasAttribute('data-pencil-height')) this.resize(null);
    };
    this.desktop.addEventListener('change', this.changed);
    this.observer = new this.win.ResizeObserver(() => this.sync());
    this.observer.observe(sheet);
  }

  active() {
    return this.desktop.matches && this.sheet.open && !this.sheet.classList.contains('notebook-mode');
  }

  maximum() {
    const top = this.win.visualViewport?.offsetTop ?? 0;
    const rem = parseFloat(this.win.getComputedStyle(this.sheet.ownerDocument.documentElement).fontSize);
    return Math.max(1, Math.floor(this.sheet.getBoundingClientRect().bottom - top - rem));
  }

  sync(minimum) {
    if (!this.active()) return;
    const height = Math.round(this.sheet.getBoundingClientRect().height);
    const max = Math.max(height, this.maximum());
    this.edge.setAttribute('aria-valuemax', String(max));
    this.edge.setAttribute('aria-valuemin', String(Math.min(height, minimum ?? Number(this.edge.getAttribute('aria-valuemin')))));
    this.edge.setAttribute('aria-valuenow', String(height));
    this.edge.setAttribute('aria-valuetext', `${height} pixels`);
  }

  // Measure the current mode without the floor from a previous mode or drag.
  // Keep the manual writing layout in place, since Taller is out of the way.
  measure() {
    const { sheet, composer } = this;
    const maximum = this.maximum();
    const before = sheet.hasAttribute('data-pencil-height');
    const held = composer.style.getPropertyValue(heldProperty);
    const resized = composer.style.getPropertyValue(resizedProperty);
    sheet.toggleAttribute('data-pencil-height', true);
    composer.style.removeProperty(heldProperty);
    composer.style.removeProperty(resizedProperty);
    const minimum = Math.min(maximum, Math.ceil(sheet.getBoundingClientRect().height));
    sheet.toggleAttribute('data-pencil-height', before);
    if (held) composer.style.setProperty(heldProperty, held);
    if (resized) composer.style.setProperty(resizedProperty, resized);
    return { minimum, maximum };
  }

  paint(height) {
    const { sheet, composer } = this;
    sheet.toggleAttribute('data-pencil-height', height !== null);
    if (height === null) {
      composer.style.removeProperty(resizedProperty);
      composer.style.removeProperty('--pencil-sheet-frame');
      return;
    }
    const frame = verticalFrame(this.win.getComputedStyle(sheet));
    composer.style.setProperty('--pencil-sheet-frame', `${frame}px`);
    composer.style.setProperty(resizedProperty, `${Math.max(0, height - frame)}px`);
  }

  open() {
    if (!this.active() || this.saved === undefined) return false;
    this.resize(this.saved);
    return true;
  }

  remember(height) {
    this.saved = height ?? undefined;
    try {
      if (height === null) this.win.localStorage.removeItem(heightKey);
      else this.win.localStorage.setItem(heightKey, String(height));
    } catch { /* Keep the preference in this page. */ }
  }

  begin(event) {
    if (!this.active() || this.drag || event.button !== 0 || event.pointerType === 'touch' || !event.isPrimary) return;
    event.preventDefault(); event.stopPropagation();
    this.edge.focus({ preventScroll: true });
    this.drag = { id: event.pointerId, y: event.clientY, height: Math.round(this.sheet.getBoundingClientRect().height),
      ...this.measure() };
    this.edge.setPointerCapture(event.pointerId);
  }

  move(event) {
    const drag = this.drag;
    if (!this.active() || drag?.id !== event.pointerId || !drag.changed && event.clientY === drag.y) return;
    const height = Math.max(drag.minimum, Math.min(drag.maximum, drag.height + drag.y - event.clientY));
    if (height === drag.changed) return;
    drag.changed = height;
    this.resize(height);
    this.sync(drag.minimum);
  }

  end(event) {
    const drag = this.drag;
    if (drag?.id !== event.pointerId) return;
    this.drag = null;
    if (drag.changed && this.active()) this.remember(Math.round(this.sheet.getBoundingClientRect().height));
    if (this.edge.hasPointerCapture(drag.id)) this.edge.releasePointerCapture(drag.id);
  }

  key(event) {
    if (!this.active() || event.metaKey || event.ctrlKey || event.altKey ||
        !['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault(); event.stopPropagation();
    const { minimum, maximum } = this.measure();
    const height = Math.round(this.sheet.getBoundingClientRect().height);
    const requested = { ArrowUp: height + 24, ArrowDown: height - 24, Home: minimum, End: maximum };
    this.resize(Math.max(minimum, Math.min(maximum, requested[event.key])));
    this.remember(Math.round(this.sheet.getBoundingClientRect().height));
    this.sync(minimum);
  }

  close() {
    const drag = this.drag;
    this.drag = null;
    if (drag && this.edge.hasPointerCapture(drag.id)) this.edge.releasePointerCapture(drag.id);
    this.paint(null);
  }

  dispose() {
    this.close();
    this.observer.disconnect();
    this.desktop.removeEventListener('change', this.changed);
    this.edge.remove();
  }
}
