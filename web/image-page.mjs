import { imageDensity } from './image-view.mjs';
import { verifiedImage } from './image-rail-menu.mjs';
import { messageLink } from './links.mjs';

// A stable authenticated address for one image. Source access is checked on
// refresh; unchanged authorized bytes are retained, not downloaded each commit.
export class ImagePage {
  constructor({ host, handles, route, current = () => true }) {
    Object.assign(this, { host, handles, route, current }); this.serial = 0;
  }
  dispose() { ++this.serial; this.resize?.disconnect(); if (this.url) URL.revokeObjectURL(this.url); this.url = null; this.cached = null; this.host.replaceChildren(); }
  async load() {
    const serial = ++this.serial, current = () => serial === this.serial && this.current();
    try {
      const media = await verifiedImage(this.handles, { source_ref: { kind: 'message', id: this.route.message }, attachment: { id: this.route.id } }, current, this.cached);
      if (!current()) return;
      if (this.cached && this.url && this.cached.attachment.sha256 === media.attachment.sha256) return true;
      const density = await imageDensity(media.blob);
      if (!current()) return;
      this.resize?.disconnect();
      if (this.url) URL.revokeObjectURL(this.url);
      this.url = URL.createObjectURL(media.blob); this.cached = media;
      const doc = this.host.ownerDocument, image = doc.createElement('img');
      image.alt = media.attachment.name;
      const view = doc.createElement('div'); view.className = 'image-page-view';
      view.append(image);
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
          Math.abs(width / density - Math.min(width, view.clientWidth)) < .5);
      };
      this.resize = new doc.defaultView.ResizeObserver(updateZoom);
      this.resize.observe(view);
      image.onload = updateZoom;
      image.src = this.url;
      const download = doc.createElement('a'); download.href = this.url; download.download = media.attachment.name; download.textContent = 'Download ' + media.attachment.name;
      const source = doc.createElement('a'); source.href = messageLink(media.source.topic_id, this.route.message); source.textContent = 'Open its message';
      const actions = doc.createElement('p'); actions.append(source, ' · ', download, zoom);
      this.host.replaceChildren(actions, view); return true;
    } catch (error) {
      if (!current()) return;
      this.dispose(); this.host.textContent = 'Image unavailable. ' + error.message; return false;
    }
  }
}
