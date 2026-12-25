import { FloatingWindow, clamp, raiseWindowGroup, windowDrag } from './floating-window.mjs';
import { imageDensity, stepZoom, zoomKey } from './image-view.mjs';
import { wheelDeltas } from './window-scroll.mjs';
import { imageKey, imageTabGesture, imageWindowHref, messagePictures, openImageTab, pictureArrowKey, pictureArrows, pictureRun } from './image-window-links.mjs';
import { attachmentMenuItems, imageAddress, verifiedImage } from './image-rail-menu.mjs';
import { paintPictureStar } from './image-stars.mjs';
import { imageUpdate } from './image-update.mjs';
import { glyph } from './glyphs.mjs';
import { waitingDots } from './outcome-conversation.mjs';
import { messageWriter } from './message-attribution.mjs';
import { openMessageMenu } from './message-menu.mjs';
import { timeNode } from './times.mjs';
import { routeHref, topicTarget } from './topic-navigation.mjs';

const desktop = '(min-width: 761px) and (pointer: fine)';
const limit = 6;
const lifetime = 30 * 24 * 60 * 60 * 1000;
const plainClick = event => !event.button && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;
function button(doc, text, action, label) {
  const control = doc.createElement('button');
  control.type = 'button';
  control.textContent = text;
  control.onclick = action;
  if (label) control.setAttribute('aria-label', label);
  return control;
}

const geometry = state => state && [state.x, state.y, state.width, state.height].every(Number.isFinite) &&
  state.width > 0 && state.height > 0;
class ImageWindow {
  constructor(owner, ref, saved, opener) {
    Object.assign(this, { owner, ref, opener, serial: 0, zoom: null, openingKey: imageKey(ref) });
    const { layer, win } = owner, doc = layer.ownerDocument;
    const offset = owner.windows.size * 24;
    const width = Math.min(640, Math.round(win.innerWidth * .65));
    const state = saved ?? {
      x: Math.max(0, (win.innerWidth - width) / 2) + offset, y: 65 + offset, width, height: 320,
    };
    const frame = this.frame = new FloatingWindow({
      layer, label: ref.attachment.name || 'Image', saved: state,
      onClose: () => owner.close(this), onMore: anchor => this.more(anchor),
      changed: persist => owner.changed(persist), minimumHeight: () => 120,
    });
    frame.panel.classList.add('image-window');
    frame.more.setAttribute('aria-label', 'More image actions');
    this.star = button(doc, '', null, 'Star picture');
    this.star.hidden = true;
    this.askOrigin = {}; // Survives live media reloads, never a close and reopen.
    this.ask = button(doc, '', () => this.askForUpdate(), 'Ask for update');
    this.ask.hidden = true;
    this.copy = button(doc, '', () => this.copyImage.act(), 'Copy image');
    this.copy.title = 'Copy image';
    this.copy.append(glyph('copy', doc));
    for (const control of [this.star, this.ask, this.copy]) {
      control.className = 'floating-window-action';
      frame.header.insertBefore(control, frame.more);
    }
    this.star.classList.add('picture-star');
    const current = () => this.current() && Boolean(this.media);
    this.readImage = () => verifiedImage(owner.handles, this.ref, current, this.media);
    [this.copyLink, this.copyImage, this.download] = attachmentMenuItems({
      doc, inline: true, label: 'Image', address: () => imageAddress(this.ref),
      read: this.readImage, current, notice: owner.notice,
    });
    // In the window the picture glyph belongs to Screen size.
    this.download.glyph = 'down';
    this.expand = button(doc, '', () => this.toggleHeight());
    this.expand.className = 'floating-window-action image-window-expand';
    frame.header.insertBefore(this.expand, frame.more);
    let sizeToPicture = !saved;
    frame.undock = () => {
      sizeToPicture = false;
      frame.dockedPosition = null;
      delete frame.state.beforeFullHeight;
      this.paintHeight();
    };
    if (!geometry(frame.state.beforeFullHeight)) delete frame.state.beforeFullHeight;
    this.paintHeight();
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
    this.arrows = pictureArrows(frame.body, direction => this.stepPicture(direction));
    this.link = doc.createElement('a');
    const message = doc.createElement('span');
    message.textContent = ' message';
    this.link.append('Open', message, ' ›');
    this.link.setAttribute('aria-label', 'Open message ›');
    this.link.onclick = event => {
      if (!this.media || !plainClick(event)) return;
      event.preventDefault();
      owner.openMessage(this.destination(), this.link);
    };
    this.dimensions = doc.createElement('span');
    this.dimensions.className = 'image-window-dimensions';
    this.position = doc.createElement('span');
    this.position.className = 'picture-run-position';
    this.position.setAttribute('aria-live', 'polite');
    this.minus = button(doc, '−', () => this.step(-1), 'Zoom out');
    this.percent = doc.createElement('span');
    this.percent.className = 'image-window-percent';
    this.plus = button(doc, '+', () => this.step(1), 'Zoom in');
    this.fit = button(doc, 'Fit', () => this.fitPicture());
    this.screen = button(doc, 'Screen size', () => this.setZoom(1));
    const sizes = doc.createElement('div');
    sizes.className = 'image-window-sizes';
    sizes.append(this.fit, this.screen);
    frame.footer.append(this.link, this.dimensions, this.position, this.minus, this.percent, this.plus, sizes);
    this.setPictureRun(ref);
    this.controls = [this.copy, this.expand, this.minus, this.plus, this.fit, this.screen];
    for (const control of this.controls) control.disabled = true;
    frame.layout = () => this.layout();
    frame.panel.addEventListener('keydown', event => {
      if (frame.state.folded) return;
      const direction = pictureArrowKey(event);
      if (direction && this.run.pictures.length > 1) {
        event.preventDefault();
        event.stopPropagation();
        this.stepPicture(direction);
        return;
      }
      if (this.image.hidden) return;
      const action = zoomKey(event);
      if (!action) return;
      event.preventDefault();
      event.stopPropagation();
      if (action === 'fit') this.fitPicture();
      else if (action === 'screen') this.setZoom(1);
      else this.step(action === 'in' ? 1 : -1);
    });
    // Clicking the picture must keep keyboard zoom local to this window.
    frame.body.tabIndex = -1;
    frame.body.ondblclick = event => {
      if (!plainClick(event) || this.justPanned() || this.image.hidden) return;
      const box = frame.body.getBoundingClientRect();
      this.setZoom(this.zoom === 1 ? null : 1, event.clientX - box.left, event.clientY - box.top, true);
    };
    frame.body.addEventListener('wheel', event => {
      if (this.image.hidden || event.defaultPrevented || event.metaKey) return;
      const { x, y } = wheelDeltas(event, frame.body);
      if (event.ctrlKey) {
        event.preventDefault();
        const box = frame.body.getBoundingClientRect();
        const zoom = this.view.zoom;
        const next = clamp(zoom * Math.exp(-y * .01), Math.min(.25, zoom), Math.max(4, zoom));
        if (next !== zoom) this.setZoom(next, event.clientX - box.left, event.clientY - box.top);
      } else if (this.canPan) {
        event.preventDefault();
        this.layout(this.view.left - x, this.view.top - y);
      }
    }, { passive: false });
    let panX, panY;
    windowDrag(frame.body, event => plainClick(event) && this.canPan && !event.target.closest('.picture-arrow'), {
      start: () => {
        panX = this.view.left;
        panY = this.view.top;
        frame.body.classList.add('image-window-panning');
      },
      move: (x, y) => {
        this.layout(panX + x, panY + y);
      },
      end: () => {
        this.panEnded = win.performance.now();
        frame.body.classList.remove('image-window-panning');
      },
    });
    this.image.onload = () => {
      if (!owner.current() || !this.url) return;
      this.dimensions.textContent = `${this.image.naturalWidth} × ${this.image.naturalHeight}`;
      if (this.density > 1) this.dimensions.textContent += ' · ' + Number(this.density.toFixed(2)) + '×';
      this.status.hidden = true;
      this.image.hidden = false;
      for (const control of this.controls) control.disabled = false;
      this.paintAsk();
      if (sizeToPicture) {
        const ratio = this.image.naturalWidth / this.image.naturalHeight;
        const chrome = frame.chromeHeight();
        const availableBodyHeight = win.innerHeight - 2 * frame.margin - chrome;
        // Size the first view around the picture. Subsequent bounds belong to the window.
        const width = Math.max(frame.minimumWidth, Math.min(frame.state.width, availableBodyHeight * ratio));
        frame.place({ width, height: width / ratio + chrome });
        sizeToPicture = false;
      } else frame.place();
      frame.dockedPosition = null;
      owner.changed();
    };
    this.image.onerror = () => { if (this.url) this.unavailable(); };
  }

  justPanned() { return this.panEnded != null && this.owner.win.performance.now() - this.panEnded < 350; }

  setPictureRun(ref, source = null) {
    const pictures = ref.useMessagePictures && source
      ? messagePictures(source.attachments ?? [], ref.source_ref, source.topic_id)
      : ref.pictures;
    this.run = pictureRun({ ...ref, pictures });
    this.index = this.run.pictures.findIndex(picture => imageKey(picture) === imageKey(ref));
    this.paintPictureRun();
  }

  adoptOpener(ref) {
    this.ref = ref;
    this.setPictureRun(ref, this.media?.source);
    void this.load();
  }

  paintPictureRun() {
    const length = this.run.pictures.length;
    this.arrows.paint(this.index, length, this.sending);
    this.position.hidden = length < 2;
    this.position.textContent = length < 2 ? '' : `${this.index + 1} of ${length}` + (this.run.files ? ' · Files' : '');
  }

  stepPicture(direction) {
    if (!this.current() || this.sending) return;
    const index = this.index + direction, next = this.run.pictures[index];
    if (!next) return;
    this.index = index;
    this.ref = next;
    this.star.hidden = true;
    this.media = this.update = null;
    this.ask.hidden = true;
    this.askOrigin = {};
    this.waiting = this.checking = this.retryCheck = false;
    this.menu?.close(false);
    this.link.removeAttribute('href');
    this.frame.setName('Opening image…');
    this.frame.byline.replaceChildren();
    this.status.textContent = 'Opening image…';
    this.clearImage();
    this.paintPictureRun();
    void this.load();
  }

  async load() {
    const serial = ++this.serial;
    const current = () => serial === this.serial && this.owner.desktop.matches && this.owner.current();
    try {
      const media = await verifiedImage(this.owner.handles, this.ref, current, this.media);
      if (!current()) return;
      const unchanged = this.url && media.attachment.sha256 === this.media?.attachment.sha256;
      const density = unchanged ? this.density : await imageDensity(media.blob);
      if (!current()) return;
      this.media = media;
      const key = imageKey(this.ref), pressed = this.star.getAttribute('aria-pressed');
      paintPictureStar(this.star, this.owner.handles, media,
        () => this.current() && imageKey(this.ref) === key && this.media?.source.topic_id === media.source.topic_id,
        this.owner.notice);
      if (pressed !== this.star.getAttribute('aria-pressed')) this.menu?.close(false);
      this.density = density;
      const { source, attachment } = media;
      if (this.ref.useMessagePictures) this.setPictureRun(this.ref, source);
      this.frame.setName(attachment.name || 'Image');
      const author = this.owner.nameOf(messageWriter(source));
      const byline = this.frame.byline;
      byline.replaceChildren(...(author ? [' · ', author] : []));
      if (Number.isSafeInteger(source.sent_ms))
        byline.append(' · ', timeNode(source.sent_ms, this.frame.panel.ownerDocument));
      this.link.href = routeHref(this.destination());
      this.update = imageUpdate(this.owner.handles, media, this.owner.win, this.askOrigin);
      void this.paintUpdate(this.update);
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
    this.image.removeAttribute('src');
    if (this.url) this.owner.win.URL.revokeObjectURL(this.url);
    this.url = null;
    this.ask.disabled = true;
    this.image.hidden = true;
    this.zoom = this.view = null;
    this.canPan = false;
    this.frame.body.removeAttribute('data-pannable');
    this.percent.textContent = '';
    this.fit.removeAttribute('aria-pressed');
    this.screen.removeAttribute('aria-pressed');
    for (const control of this.controls) control.disabled = true;
    this.dimensions.textContent = '';
    this.status.hidden = false;
  }

  unavailable() {
    this.star.hidden = true;
    this.media = this.update = null;
    this.ask.hidden = true;
    this.menu?.close(false);
    this.clearImage();
    this.link.removeAttribute('href');
    this.frame.setName('Image unavailable');
    this.frame.byline.replaceChildren();
    this.status.textContent = 'This image is no longer available in its message.';
  }

  destination() { return topicTarget(this.media.source.topic_id, this.ref.source_ref.id); }

  current() {
    return this.owner.current() && this.owner.windows.get(this.openingKey) === this;
  }

  async paintUpdate(update) {
    this.ask.hidden = !update;
    if (!update || this.sending) return;
    this.checking = true;
    this.paintAsk();
    try {
      const waiting = await update.waiting();
      if (this.update !== update || !this.current()) return;
      this.waiting = waiting;
      this.retryCheck = false;
      this.checking = false;
      this.paintAsk();
    } catch (error) {
      if (this.update === update && this.current()) {
        this.checking = false;
        this.retryCheck = true;
        this.paintAsk();
        this.owner.notice(error);
      }
    }
  }

  paintAsk() {
    if (!this.update) return;
    const doc = this.ask.ownerDocument;
    const pending = this.sending || (this.waiting && !this.retryCheck);
    const label = this.retryCheck ? 'Retry checking for an image update' : pending ? 'Waiting for an image update' : 'Ask for update';
    this.ask.disabled = Boolean(this.image.hidden || pending || this.checking);
    if (this.ask.title === label) return;
    this.ask.title = label;
    this.ask.setAttribute('aria-label', label);
    this.ask.replaceChildren(pending ? waitingDots(doc, label) : glyph('refresh', doc, 17));
  }

  async askForUpdate() {
    if (!this.current() || !this.update || this.ask.disabled) return;
    if (this.retryCheck) return this.paintUpdate(this.update);
    let failure;
    this.sending = true;
    this.paintPictureRun();
    this.paintAsk();
    try {
      // The picture may have been removed since the last live refresh.
      const media = await this.readImage();
      const update = imageUpdate(this.owner.handles, media, this.owner.win, this.askOrigin);
      if (!update || !this.current()) return;
      await update.send(() => {
        if (this.current()) this.owner.close(this);
      }, () => this.current() && Boolean(this.media));
    } catch (error) {
      failure = error;
    } finally {
      this.sending = false;
      this.paintPictureRun();
      // An interrupted post may already be confirmed by this reread.
      if (this.current()) await this.paintUpdate(this.update);
      if (failure && this.current() && !this.retryCheck) this.owner.notice(failure);
    }
  }

  fitPicture() {
    if (this.zoom == null && !this.frame.state.beforeFullHeight) this.toggleHeight();
    else this.setZoom(null);
  }

  more(anchor) {
    const { frame } = this;
    const item = (control, label, icon, keys) => ({
      label, glyph: icon, keys, disabled: control.disabled || (frame.state.folded && frame.footer.contains(control)),
      act: () => control.click(),
    });
    this.menu = openMessageMenu({ anchor, label: 'Image', selectRow: false, items: [
      ...(this.media ? this.owner.handles.picturePinItems?.({ attachment: this.media.attachment,
        source_ref: this.media.source.source_ref, topic_id: this.media.source.topic_id }) ?? [] : []),
      ...(!this.ask.hidden ? [item(this.ask, this.ask.getAttribute('aria-label'), 'refresh')] : []),
      ...[this.copyImage, this.copyLink, this.download].map(action => ({ ...action, disabled: this.copy.disabled })),
      ...(!this.star.hidden ? [{ label: this.star.title, glyph: 'star', act: this.star.onclick }] : []),
      { label: 'Open in new tab', keys: '⌘-click', glyph: 'openpage', disabled: !this.media,
        act: () => this.owner.win.open(imageWindowHref(this.ref), '_blank', 'noopener') },
      { label: 'Open message ›', glyph: 'chevron', disabled: !this.media,
        act: () => this.media && this.owner.openMessage(this.destination(), anchor) },
      ...(this.run.pictures.length > 1 ? [
        item(this.arrows.previous, 'Previous picture', 'back', '←'),
        item(this.arrows.next, 'Next picture', 'chevron', '→'),
      ] : []),
      { ...item(this.expand, this.expand.getAttribute('aria-label'), 'full'), separator: true },
      item(this.fit, 'Fit', 'layout', '0'),
      item(this.screen, 'Screen size', 'image', '1'),
      item(this.plus, 'Zoom in', 'unfold', '+'),
      item(this.minus, 'Zoom out', 'fold', '−'),
      { label: 'Bring all windows to front', glyph: 'up', separator: true, act: () => this.owner.raiseAll(frame) },
      item(frame.closeButton, 'Close', 'close', 'Esc'),
    ] });
  }

  paintHeight() {
    const full = Boolean(this.frame.state.beforeFullHeight);
    this.frame.maximized = full;
    this.expand.textContent = full ? '⤡' : '⤢';
    this.expand.setAttribute('aria-label', full ? 'Back to its size' : 'Full height');
    this.expand.setAttribute('aria-pressed', String(full));
  }

  toggleHeight() {
    const { state } = this.frame;
    if (state.beforeFullHeight) {
      const { x, y, width, height } = state.beforeFullHeight;
      Object.assign(state, { x, y, width, height });
      delete state.beforeFullHeight;
    } else {
      const { x, y, width, height } = state;
      state.beforeFullHeight = { x, y, width, height };
    }
    state.folded = false;
    this.paintHeight();
    this.frame.place();
    this.owner.changed();
  }

  step(direction) {
    const next = stepZoom(this.view.zoom, direction);
    if (next !== this.view.zoom) this.setZoom(next);
  }

  // Only Fit follows the frame size. Other zooms are multiples of Screen
  // size. Keep the chosen point under the pointer, or centre it on double-click.
  setZoom(zoom, x = this.view.width / 2, y = this.view.height / 2, centre = false) {
    // A step can land exactly on Fit. If Fit lights up it must also resize
    // with the frame. Explicit 100% always means Screen size.
    this.zoom = zoom === this.view.fit && zoom !== 1 ? null : zoom;
    const { left, top, width, height } = this.view;
    const factor = zoom / this.view.zoom;
    this.layout((centre ? width / 2 : x) - (x - left) * factor,
      (centre ? height / 2 : y) - (y - top) * factor);
  }

  layout(left, top) {
    if (this.image.hidden || this.frame.state.folded) return;
    const { naturalWidth, naturalHeight } = this.image;
    const { clientWidth: width, clientHeight: height } = this.frame.body;
    const fit = Math.min(width / naturalWidth, height / naturalHeight) * this.density;
    const zoom = this.zoom ?? fit;
    const w = naturalWidth * zoom / this.density, h = naturalHeight * zoom / this.density;
    // Resizing keeps the centre of a zoomed picture in view.
    left ??= this.view && this.view.left + (width - this.view.width) / 2;
    top ??= this.view && this.view.top + (height - this.view.height) / 2;
    left = this.zoom == null || w <= width ? (width - w) / 2 : clamp(left, width - w, 0);
    top = this.zoom == null || h <= height ? (height - h) / 2 : clamp(top, height - h, 0);
    this.view = { left, top, width, height, zoom, fit };
    this.canPan = this.zoom != null && (w > width || h > height);
    this.frame.body.toggleAttribute('data-pannable', this.canPan);
    Object.assign(this.image.style, { width: w + 'px', height: h + 'px', transform: `translate(${left}px, ${top}px)` });
    this.percent.textContent = Math.round(zoom * 100) + '%';
    this.fit.setAttribute('aria-pressed', String(this.zoom == null));
    this.screen.setAttribute('aria-pressed', String(this.zoom === 1));
    // Disabling a focused button would send the next keystroke to the page.
    const active = this.frame.panel.ownerDocument.activeElement;
    if ((active === this.minus && zoom <= .25) || (active === this.plus && zoom >= 4))
      this.frame.body.focus({ preventScroll: true });
    this.minus.disabled = zoom <= .25;
    this.plus.disabled = zoom >= 4;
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

  open(ref, opener, saved = null, { bottomRight = false } = {}) {
    if (!this.useWindows()) return;
    const key = imageKey(ref);
    let item = [...this.windows.values()].find(window => imageKey(window.ref) === key);
    if (!item) {
      if (this.windows.size >= limit) {
        this.notice('Bring something back before opening another window.');
        return;
      }
      item = new ImageWindow(this, ref, saved, opener);
      if (this.windows.has(key)) item.openingKey = Symbol(key);
      this.windows.set(item.openingKey, item);
      if (bottomRight) {
        item.frame.dockedPosition = (width, height) => ({
          x: this.win.innerWidth - width - 24, y: this.win.innerHeight - height - 24,
        });
      }
      this.layer.append(item.frame.panel);
      item.frame.place();
      void item.load();
    } else if (!saved) item.adoptOpener(ref);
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
    this.windows.delete(item.openingKey);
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
          geometry(state))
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
