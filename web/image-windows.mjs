import { FloatingWindow, clamp, raiseWindowGroup, windowDrag } from './floating-window.mjs';
import { wheelDeltas } from './window-scroll.mjs';
import { imageTabGesture, imageWindowHref, openImageTab } from './image-window-links.mjs';
import { verifiedImage } from './image-rail-menu.mjs';
import { messageWriter } from './message-attribution.mjs';
import { openMessageMenu } from './message-menu.mjs';
import { timeNode } from './times.mjs';
import { routeHref, topicTarget } from './topic-navigation.mjs';

const desktop = '(min-width: 761px) and (pointer: fine)';
const limit = 6;
const lifetime = 30 * 24 * 60 * 60 * 1000;
const plainClick = event => !event.button && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;
const keyOf = ref => JSON.stringify([ref.source_ref.id, ref.attachment.id]);

class ImageWindow {
  constructor(owner, ref, saved, opener) {
    Object.assign(this, { owner, ref, opener, serial: 0, x: 0, y: 0 });
    const { layer, win } = owner, doc = layer.ownerDocument;
    const offset = owner.windows.size * 24;
    const width = Math.min(640, Math.round(win.innerWidth * .65));
    const state = saved ?? {
      x: Math.max(0, (win.innerWidth - width) / 2) + offset, y: 65 + offset, width, height: 320,
    };
    const frame = this.frame = new FloatingWindow({
      layer, label: ref.attachment.name || 'Image', saved: state,
      onClose: () => owner.close(this), onMore: anchor => this.more(anchor),
      changed: persist => owner.changed(persist),
    });
    frame.panel.classList.add('image-window');
    frame.more.setAttribute('aria-label', 'More image actions');
    this.image = doc.createElement('img');
    this.image.draggable = false;
    this.image.hidden = true;
    let press;
    this.image.addEventListener('pointerdown', event => {
      press = { id: event.pointerId, x: event.clientX, y: event.clientY, panEnded: this.panEnded, down: true };
    });
    const noteMovement = event => {
      if (press?.down && press.id === event.pointerId && Math.hypot(event.clientX - press.x, event.clientY - press.y) >= 6)
        press.moved = true;
    };
    this.image.addEventListener('pointermove', noteMovement);
    for (const type of ['pointerleave', 'pointercancel']) {
      this.image.addEventListener(type, event => {
        if (press?.down && press.id === event.pointerId) press.moved = true;
      });
    }
    const openPicture = () => {
      if (!this.media || this.image.hidden || press?.openedTab || press?.moved ||
          (this.justPanned() && press?.panEnded !== this.panEnded)) return;
      if (press) press.openedTab = true;
      openImageTab(this.ref, this.image);
    };
    this.image.addEventListener('pointerup', event => {
      if (!press?.down || press.id !== event.pointerId) return;
      noteMovement(event);
      press.down = false;
      if (press.contextMenu) openPicture();
    });
    for (const type of ['click', 'auxclick', 'contextmenu']) {
      this.image.addEventListener(type, event => {
        if (!imageTabGesture(event) || !this.media || this.image.hidden) return;
        event.preventDefault();
        event.stopPropagation();
        // Control-click can send a context menu event before release and a
        // click afterward. Treat them as one press and give drags time to move.
        if (type === 'contextmenu' && press?.down) press.contextMenu = true;
        else openPicture();
      });
    }
    this.status = doc.createElement('span');
    this.status.setAttribute('role', 'status');
    this.status.textContent = 'Opening image…';
    frame.body.append(this.image, this.status);
    this.link = doc.createElement('a');
    this.link.textContent = 'Open message ›';
    this.link.onclick = event => {
      if (!this.media || !plainClick(event)) return;
      event.preventDefault();
      owner.openMessage(this.destination(), this.link);
    };
    this.dimensions = doc.createElement('span');
    this.toggle = doc.createElement('button');
    this.toggle.type = 'button';
    this.toggle.textContent = 'Fit';
    this.toggle.title = 'Toggle actual size';
    this.toggle.setAttribute('aria-label', 'Actual size');
    this.toggle.setAttribute('aria-pressed', 'false');
    this.toggle.disabled = true;
    this.toggle.onclick = () => this.zoom();
    frame.footer.append(this.link, this.dimensions, this.toggle);
    frame.layout = () => this.layout();
    frame.body.ondblclick = event => {
      if (!plainClick(event) || this.justPanned()) return;
      const box = frame.body.getBoundingClientRect();
      this.zoom(event.clientX - box.left, event.clientY - box.top);
    };
    frame.body.addEventListener('wheel', event => {
      if (!this.actual || this.image.hidden || event.defaultPrevented || event.ctrlKey || event.metaKey) return;
      const { x, y } = wheelDeltas(event, frame.body);
      this.x -= x;
      this.y -= y;
      this.layout();
    }, { passive: true });
    let panX, panY;
    windowDrag(frame.body, event => plainClick(event) && this.actual && this.image.naturalWidth > 0, {
      start: () => {
        panX = this.x;
        panY = this.y;
        frame.body.classList.add('image-window-panning');
      },
      move: (x, y) => {
        this.x = panX + x;
        this.y = panY + y;
        this.layout();
      },
      end: () => {
        this.panEnded = win.performance.now();
        frame.body.classList.remove('image-window-panning');
      },
    });
    this.image.onload = () => {
      if (!owner.current() || !this.url) return;
      this.frame.aspect = this.image.naturalWidth / this.image.naturalHeight;
      this.dimensions.textContent = `${this.image.naturalWidth} × ${this.image.naturalHeight}`;
      this.status.hidden = true;
      this.image.hidden = false;
      this.toggle.disabled = false;
      this.frame.place();
      owner.changed();
    };
    this.image.onerror = () => { if (this.url) this.unavailable(); };
  }

  justPanned() { return this.panEnded != null && this.owner.win.performance.now() - this.panEnded < 350; }

  async load() {
    const serial = ++this.serial;
    const current = () => serial === this.serial && this.owner.desktop.matches && this.owner.current();
    try {
      const media = await verifiedImage(this.owner.handles, this.ref, current, this.media);
      if (!current()) return;
      const unchanged = this.url && media.attachment.sha256 === this.media?.attachment.sha256;
      this.media = media;
      const { source, attachment } = media;
      this.frame.setName(attachment.name || 'Image');
      const author = this.owner.nameOf(messageWriter(source));
      const byline = this.frame.byline;
      byline.replaceChildren(...(author ? [' · ', author] : []));
      if (Number.isSafeInteger(source.sent_ms))
        byline.append(' · ', timeNode(source.sent_ms, this.frame.panel.ownerDocument));
      this.link.href = routeHref(this.destination());
      if (unchanged) return;
      this.clearImage();
      this.image.alt = attachment.name || 'Image';
      this.url = this.owner.win.URL.createObjectURL(media.blob);
      this.image.src = this.url;
    } catch {
      if (current()) this.unavailable();
    }
  }

  clearImage() {
    if (this.url) this.owner.win.URL.revokeObjectURL(this.url);
    this.url = null;
    this.image.removeAttribute('src');
    this.image.hidden = true;
    this.toggle.disabled = true;
    this.dimensions.textContent = '';
    this.status.hidden = false;
  }

  unavailable() {
    this.media = null;
    this.clearImage();
    this.link.removeAttribute('href');
    this.frame.setName('Image unavailable');
    this.frame.byline.replaceChildren();
    this.status.textContent = 'This image is no longer available in its message.';
  }

  destination() { return topicTarget(this.media.source.topic_id, this.ref.source_ref.id); }

  more(anchor) {
    this.menu = openMessageMenu({ anchor, label: 'Image', selectRow: false, items: [
      { label: 'Open in new tab ↗ (⌘-click)', glyph: 'openpage',
        act: () => this.owner.win.open(imageWindowHref(this.ref), '_blank', 'noopener') },
      { label: 'Open message ›', glyph: 'chevron', disabled: !this.media,
        act: () => this.media && this.owner.openMessage(this.destination(), anchor) },
      { label: 'Bring all windows to front', glyph: 'up', act: () => this.owner.raiseAll(this.frame) },
    ] });
  }

  zoom(x = this.frame.body.clientWidth / 2, y = this.frame.body.clientHeight / 2) {
    if (this.toggle.disabled) return;
    this.actual = !this.actual;
    const { naturalWidth, naturalHeight } = this.image;
    const { clientWidth, clientHeight } = this.frame.body;
    if (this.actual) {
      const scale = Math.min(clientWidth / naturalWidth, clientHeight / naturalHeight);
      const atX = clamp((x - (clientWidth - naturalWidth * scale) / 2) / scale, 0, naturalWidth);
      const atY = clamp((y - (clientHeight - naturalHeight * scale) / 2) / scale, 0, naturalHeight);
      this.x = clientWidth / 2 - atX;
      this.y = clientHeight / 2 - atY;
    }
    this.toggle.textContent = this.actual ? '100%' : 'Fit';
    this.toggle.setAttribute('aria-pressed', String(this.actual));
    this.frame.body.dataset.actualSize = String(this.actual);
    this.layout();
  }

  layout() {
    if (this.image.hidden || this.frame.state.folded) return;
    const { naturalWidth, naturalHeight } = this.image;
    const { clientWidth, clientHeight } = this.frame.body;
    const scale = this.actual ? 1 : Math.min(clientWidth / naturalWidth, clientHeight / naturalHeight);
    const width = naturalWidth * scale, height = naturalHeight * scale;
    const left = width <= clientWidth || !this.actual ? (clientWidth - width) / 2 : clamp(this.x, clientWidth - width, 0);
    const top = height <= clientHeight || !this.actual ? (clientHeight - height) / 2 : clamp(this.y, clientHeight - height, 0);
    if (this.actual) { this.x = left; this.y = top; }
    Object.assign(this.image.style, { width: width + 'px', height: height + 'px', transform: `translate(${left}px, ${top}px)` });
  }

  dispose() {
    ++this.serial;
    this.menu?.close(false);
    this.clearImage();
    this.frame.panel.remove();
  }
}

export class ImageWindows {
  constructor({ layer, handles, scope, current, nameOf, openMessage, changed, notice }) {
    Object.assign(this, { layer, handles, scope, current, nameOf, openMessage, notice, changedReading: changed });
    this.win = layer.ownerDocument.defaultView;
    this.desktop = this.win.matchMedia(desktop);
    this.windows = new Map();
    this.listeners = new AbortController();
    const options = { signal: this.listeners.signal };
    const { instance_id: instance, actor } = handles.bootstrap;
    this.storageKey = 'theseus-image-windows:' + JSON.stringify([instance, actor]);
    this.win.addEventListener('resize', () => {
      for (const { frame } of this.windows.values()) frame.place();
      if (this.windows.size) this.changed();
    }, options);
    this.desktop.addEventListener('change', () => {
      if (this.desktop.matches) this.restore();
      else this.clear();
    }, options);
    this.win.addEventListener('pagehide', () => this.clear(), options);
    this.win.addEventListener('pageshow', event => { if (event.persisted) this.restore(); }, options);
  }

  useWindows() { return this.desktop.matches && this.current(); }

  open(ref, opener, saved = null) {
    if (!this.useWindows()) return;
    const key = keyOf(ref);
    let item = this.windows.get(key);
    if (!item) {
      if (this.windows.size >= limit) {
        this.notice('Bring something back before opening another window.');
        return;
      }
      item = new ImageWindow(this, ref, saved, opener);
      this.windows.set(key, item);
      this.layer.append(item.frame.panel);
      item.frame.place();
      void item.load();
    }
    item.frame.raise();
    if (!saved) {
      if (!item.frame.panel.contains(opener)) item.opener = opener;
      item.frame.title.focus({ preventScroll: true });
      this.changed();
    }
  }

  ordered() {
    return [...this.windows.values()].sort((a, b) => Number(a.frame.panel.style.zIndex) - Number(b.frame.panel.style.zIndex));
  }

  raiseAll(front) {
    raiseWindowGroup(this.layer, front.panel);
    this.changed();
  }

  close(item) {
    this.windows.delete(keyOf(item.ref));
    item.dispose();
    if (item.opener?.isConnected) item.opener.focus({ preventScroll: true });
    this.changed();
  }

  stored() {
    try {
      const saved = JSON.parse(this.win.localStorage.getItem(this.storageKey));
      return saved && typeof saved === 'object' && !Array.isArray(saved) ? saved : {};
    } catch { return {}; }
  }

  changed(save = true) {
    this.changedReading();
    if (!save || this.restoring || !this.useWindows()) return;
    const previous = this.stored(), threshold = Date.now() - lifetime;
    const entries = Object.entries(previous).filter(([, records]) => Array.isArray(records))
      .map(([scope, records]) => [scope, records.filter(record => record?.seen > threshold)]);
    const all = Object.fromEntries(entries.filter(([, records]) => records.length));
    if (this.windows.size) all[this.scope] = this.ordered().map(({ frame, ref }) => ({
      ref: { source_ref: ref.source_ref, attachment: { id: ref.attachment.id }, topic_id: ref.topic_id },
      state: frame.state, seen: Date.now(),
    }));
    else delete all[this.scope];
    try { this.win.localStorage.setItem(this.storageKey, JSON.stringify(all)); } catch { /* Local storage is optional. */ }
  }

  restore() {
    if (!this.useWindows() || this.windows.size) return;
    const records = this.stored()[this.scope];
    if (!Array.isArray(records)) return;
    const threshold = Date.now() - lifetime;
    this.restoring = true;
    for (const record of records.slice(0, limit)) {
      const { ref, state, seen } = record ?? {};
      if (seen > threshold && ref?.source_ref?.kind === 'message' &&
          typeof ref.source_ref.id === 'string' && typeof ref.attachment?.id === 'string' &&
          state && [state.x, state.y, state.width, state.height].every(Number.isFinite))
        this.open(ref, null, state);
    }
    this.restoring = false;
  }

  refresh() {
    if (!this.current()) this.clear();
    else return Promise.all(Array.from(this.windows.values(), item => item.load()));
  }

  clear() {
    if (!this.windows.size) return;
    for (const item of this.windows.values()) item.dispose();
    this.windows.clear();
    this.changed(false);
  }

  dispose() {
    this.listeners.abort();
    this.clear();
  }
}
