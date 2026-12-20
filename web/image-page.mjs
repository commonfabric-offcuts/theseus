import { imageDensity } from './image-view.mjs';
import { attachmentMenuItems, verifiedImage } from './image-rail-menu.mjs';
import { paintPictureStar } from './image-stars.mjs';
import { menuDoor } from './menu-door.mjs';
import { openMessageMenu } from './message-menu.mjs';
import { imageUpdate } from './image-update.mjs';
import { messageLink } from './links.mjs';
import { messageWriter } from './message-attribution.mjs';
import { timeNode } from './times.mjs';
import { imageKey, imageWindowHref, messagePictures, pictureArrowKey, pictureArrows, pictureRun } from './image-window-links.mjs';

// A stable authenticated address for one image. Source access is checked on
// refresh; unchanged authorized bytes are retained, not downloaded each commit.
export class ImagePage {
  constructor({ host, handles, route, ref = { source_ref: { kind: 'message', id: route.message }, attachment: { id: route.id } },
    title, byline, nameOf, current = () => true }) {
    Object.assign(this, { host, handles, ref, title, byline, nameOf, current }); this.serial = 0;
    this.setRun(ref);
    this.title?.classList.add('image-page-title');
    host.addEventListener('keydown', event => {
      const direction = pictureArrowKey(event);
      if (!direction || this.run.pictures.length < 2) return;
      event.preventDefault();
      this.stepPicture(direction);
    });
  }
  setRun(ref) {
    this.run = pictureRun(ref);
    this.index = this.run.pictures.findIndex(picture => imageKey(picture) === imageKey(ref));
  }
  paintTitle(name) {
    if (!this.title) return;
    this.title.textContent = name;
    this.title.title = name;
  }
  addArrows(view) {
    const frame = view.ownerDocument.createElement('div');
    frame.className = 'image-page-frame';
    frame.toggleAttribute('data-picture-run', this.run.pictures.length > 1);
    frame.tabIndex = -1;
    frame.append(view);
    pictureArrows(frame, direction => this.stepPicture(direction)).paint(this.index, this.run.pictures.length);
    return frame;
  }
  stepPicture(direction) {
    const next = this.run.pictures[this.index + direction];
    if (!next || !this.current()) return;
    this.dispose();
    this.index += direction;
    this.ref = next;
    this.cached = null;
    this.paintTitle('Opening image…');
    this.byline?.replaceChildren();
    const { history } = this.host.ownerDocument.defaultView;
    history.replaceState(history.state, '', imageWindowHref(next));
    void this.load({ focus: true });
  }
  dispose() {
    ++this.serial;
    this.closePictureMenu();
    this.resize?.disconnect();
    this.host.querySelector('.image-page-view img')?.removeAttribute('src');
    this.host.replaceChildren();
    if (this.url) URL.revokeObjectURL(this.url);
    this.url = this.cached = null;
  }
  async load({ focus = false } = {}) {
    const serial = ++this.serial, current = () => serial === this.serial && this.current();
    try {
      const media = await verifiedImage(this.handles, this.ref, current, this.cached);
      if (!current()) return;
      if (this.cached && this.url && this.cached.source.topic_id === media.source.topic_id &&
          this.cached.attachment.sha256 === media.attachment.sha256) {
        this.cached = media;
        this.refreshStar?.(media);
        void this.refreshAsk?.();
        return true;
      }
      const density = await imageDensity(media.blob);
      if (!current()) return;
      this.resize?.disconnect();
      const previousUrl = this.url;
      this.host.querySelector('.image-page-view img')?.removeAttribute('src');
      this.url = URL.createObjectURL(media.blob); this.cached = media;
      if (this.ref.useMessagePictures) this.setRun({ ...this.ref,
        pictures: messagePictures(media.source.attachments ?? [], this.ref.source_ref, media.source.topic_id) });
      const doc = this.host.ownerDocument, image = doc.createElement('img');
      this.paintTitle(media.attachment.name || 'Image');
      if (this.byline) {
        const author = this.nameOf?.(messageWriter(media.source));
        this.byline.replaceChildren(...(author ? [author] : []));
        if (Number.isSafeInteger(media.source.sent_ms))
          this.byline.append(...(author ? [' · '] : []), timeNode(media.source.sent_ms, doc));
      }
      image.alt = media.attachment.name;
      const view = doc.createElement('div'); view.className = 'image-page-view';
      view.append(image);
      const frame = this.addArrows(view);
      const zoom = doc.createElement('button'); zoom.className = 'image-page-zoom'; zoom.type = 'button';
      zoom.textContent = 'Screen size'; zoom.setAttribute('aria-pressed', 'false'); zoom.hidden = true;
      zoom.onclick = () => {
        const actual = view.toggleAttribute('data-actual-size');
        zoom.setAttribute('aria-pressed', String(actual));
        zoom.textContent = actual ? 'Fit' : 'Screen size';
        image.style.width = actual ? image.naturalWidth / density + 'px' : '';
        if (!actual) view.scrollLeft = view.scrollTop = 0;
        updateZoom();
      };
      const updateZoom = () => {
        const width = image.naturalWidth;
        zoom.hidden = !width || (!view.hasAttribute('data-actual-size') &&
          Math.abs(width / density - image.getBoundingClientRect().width) < .5);
      };
      this.resize = new doc.defaultView.ResizeObserver(updateZoom);
      this.resize.observe(view);
      image.onload = updateZoom;
      const download = doc.createElement('a'); download.href = this.url; download.download = media.attachment.name;
      download.textContent = 'Download';
      download.setAttribute('aria-label', 'Download ' + media.attachment.name);
      const source = doc.createElement('a'); source.href = messageLink(media.source.topic_id, this.ref.source_ref.id); source.textContent = 'Open message ›';
      const actions = doc.createElement('p');
      actions.className = 'image-page-actions';
      actions.append(source, download, zoom);
      const notice = doc.createElement('span');
      notice.className = 'image-page-notice';
      notice.setAttribute('role', 'status');
      this.closePictureMenu();
      this.addActions(actions, notice, media, frame);
      frame.append(notice);
      this.host.replaceChildren(actions, frame);
      if (previousUrl) URL.revokeObjectURL(previousUrl);
      if (this.run.pictures.length > 1) {
        const counter = doc.createElement('span'); counter.className = 'picture-run-position';
        counter.setAttribute('aria-live', 'polite');
        const size = () => { counter.textContent = `${image.naturalWidth} × ${image.naturalHeight} · ${this.index + 1} of ${this.run.pictures.length}` +
          (this.run.files ? ' · Files' : ''); };
        image.addEventListener('load', size, { once: true });
        frame.after(counter);
      }
      image.src = this.url;
      if (focus) frame.focus({ preventScroll: true });
      return true;
    } catch (error) {
      if (!current()) return;
      this.dispose();
      this.paintTitle('Image unavailable');
      this.byline?.replaceChildren();
      const view = this.host.ownerDocument.createElement('div');
      view.className = 'image-page-view';
      view.textContent = 'Image unavailable. ' + error.message;
      const frame = this.addArrows(view);
      this.host.append(frame);
      if (focus) frame.focus({ preventScroll: true });
      return false;
    }
  }

  closePictureMenu() {
    clearTimeout(this.noticeTimer);
    this.menuRequest?.abort();
    this.cancelHold?.();
    this.menu?.close(false);
  }

  addActions(actions, status, media, frame) {
    const doc = actions.ownerDocument, win = doc.defaultView;
    const ref = this.ref, url = this.url;
    const active = () => this.current() && this.ref === ref && this.url === url;
    const report = message => {
      if (!active()) return;
      clearTimeout(this.noticeTimer);
      status.textContent = message?.message ?? message ?? '';
      this.noticeTimer = setTimeout(() => { status.textContent = ''; }, message?.message ? 8000 : 3000);
    };
    const read = () => verifiedImage(this.handles, ref, active, media);
    const [copy] = attachmentMenuItems({ doc, inline: true, label: 'Image', read, current: active, notice: report });
    const button = label => {
      const element = doc.createElement('button');
      element.type = 'button';
      element.textContent = label;
      actions.append(element);
      return element;
    };
    if (this.handles.pagePin) {
      const more = button('⋯');
      more.setAttribute('aria-label', 'Picture actions');
      more.setAttribute('aria-haspopup', 'menu');
      const show = async at => {
        this.menuRequest?.abort();
        const request = this.menuRequest = new AbortController();
        const cancel = event => {
          if (event.type === 'pointerdown' || event.key === 'Escape') request.abort();
        };
        for (const type of ['pointerdown', 'keydown'])
          doc.addEventListener(type, cancel, { capture: true, signal: request.signal });
        const pin = await this.handles.pagePin(media, active).catch(() => null);
        if (request.signal.aborted || !active()) return;
        request.abort();
        const items = attachmentMenuItems({ doc, inline: true, label: 'Image', read, address: () => win.location.href,
          current: active, notice: report });
        if (pin) items.unshift({ ...pin, act: async () => {
          if (this.changingPin || !active()) return;
          this.changingPin = true;
          try { await pin.act(); report(pin.glyph === 'pin' ? 'Pinned to top.' : 'Unpinned.'); }
          catch (error) { report(error); }
          finally { this.changingPin = false; }
        } });
        this.menu = openMessageMenu({ anchor: more, at, label: 'Image', items, sheet: true,
          requirePress: Boolean(at), doc, win });
      };
      more.onclick = () => show(null);
      this.cancelHold = menuDoor(frame, () => active() ? frame : null, (_, at) => show(at));
    }
    button('Copy image').onclick = () => copy.act();
    const star = button('☆ Star');
    star.className = 'picture-star';
    this.refreshStar = latest => paintPictureStar(star, this.handles, latest, active, report, true);
    this.refreshStar(media);
    const origin = {}, update = imageUpdate(this.handles, media, win, origin);
    this.refreshAsk = null;
    if (!update) return;
    const ask = button('Ask for update');
    let checking = false, sending = false, retry = false;
    this.refreshAsk = async () => {
      if (!active() || checking || sending) return;
      checking = ask.disabled = true;
      try {
        const waiting = await update.waiting();
        if (!active()) return;
        retry = false;
        ask.disabled = waiting;
        ask.textContent = waiting ? 'Waiting for an image update' : 'Ask for update';
      } catch (error) {
        if (!active()) return;
        retry = true;
        ask.disabled = false;
        ask.textContent = 'Retry checking for an image update';
        report(error);
      } finally { checking = false; }
    };
    ask.onclick = async () => {
      if (!active()) return;
      if (retry) return this.refreshAsk();
      sending = ask.disabled = true;
      try {
        const latest = imageUpdate(this.handles, await read(), win, origin);
        await latest?.send(() => {}, active);
      } catch (error) { report(error); }
      finally {
        sending = false;
        if (active()) void this.refreshAsk();
      }
    };
    void this.refreshAsk();
  }
}
