import { bindingOf } from './freshness.mjs';
import { glyph } from './glyphs.mjs';

const titleOf = row => row?.querySelector?.('.topic-rail-title')?.firstChild?.nodeValue;
const canRead = handles => handles?.current?.() !== false && handles?.readable?.() !== false &&
  handles?.topicReadAllowed?.() !== false && handles?.api?.token && !handles.api.signedOut;
const key = handles => JSON.stringify(bindingOf(handles.bootstrap));
// A fast response can replace “Opening…” before the old tile finishes
// fading. Until it is hidden, both the tile and its panel take up space.
const pinsPending = pins => pins.querySelector(
  '.topic-pin-line[inert]:not([hidden]), .topic-pin-restoring, .topic-pin-loading, .topic-pin-picture[data-loading]');

// Only measurements survive an in-place switch. A different writer, session,
// width or look must not inherit another visit's private pin layout.
export class TopicPanelSpace {
  constructor(doc) {
    this.doc = doc;
    this.sizes = new Map();
  }

  close() {
    this.observer?.disconnect();
    this.observer = null;
    if (this.visit) {
      // A partial paint is not the height to reuse. An empty schedule can
      // settle without another resize, so check its state on departure.
      const { pins, summary, sizes, measured } = this.visit;
      if (measured.pins && !pinsPending(pins)) sizes.pins = measured.pins;
      if (measured.summary && !summary.querySelector('.wh-upcoming[hidden]'))
        sizes.summary = measured.summary;
      pins.style.removeProperty('--restored-pin-height');
      summary.style.removeProperty('--restored-summary-height');
    }
    this.summarySpace?.remove();
    this.pinSpace?.remove();
    this.summarySpace = this.pinSpace = this.visit = null;
  }

  open(bootstrap, topicId, { single, top, session }) {
    this.close();
    const doc = this.doc, win = doc.defaultView;
    if (!win?.ResizeObserver) return;
    const scope = JSON.stringify([bindingOf(bootstrap), bootstrap.outline_session, session]);
    if (scope !== this.scope) this.sizes.clear();
    this.scope = scope;
    const layout = () => JSON.stringify([topicId, win.innerWidth, doc.documentElement.dataset.look,
      doc.documentElement.dataset.type]);
    const id = layout(), sizes = this.sizes.get(id) ?? {};
    this.sizes.delete(id);
    this.sizes.set(id, sizes);
    if (this.sizes.size > 100) this.sizes.delete(this.sizes.keys().next().value);
    const pins = doc.getElementById('topic-pins'), summary = doc.getElementById('feed-wheelhouse');
    const visit = this.visit = { sizes, pins, summary, measured: {} };
    const reserve = (name, height) => {
      const space = doc.createElement('div');
      space.className = name;
      space.setAttribute('aria-hidden', 'true');
      if (height) space.style.height = height + 'px';
      return space;
    };
    // Saved places, unread replies and explicit links have a reading anchor
    // already. Do not add a second hold or change the scroll position here.
    if (top && !single) {
      summary.append(this.summarySpace = reserve('feed-summary-space', sizes.summary));
      if (sizes.summary) summary.style.setProperty('--restored-summary-height', sizes.summary + 'px');
    }
    if (top && sizes.pins) {
      pins.after(this.pinSpace = reserve('topic-pins-space', sizes.pins));
      pins.style.setProperty('--restored-pin-height', sizes.pins + 'px');
    }
    this.observer = new win.ResizeObserver(entries => {
      if (visit !== this.visit || id !== layout()) return;
      for (const { target, borderBoxSize } of entries) {
        const height = borderBoxSize?.[0]?.blockSize;
        if (!(height > 0)) continue;
        // The tile can disappear between this observation and departure.
        // Discard the transient sample even if no further resize arrives.
        if (target === pins) visit.measured.pins = pinsPending(pins) ? null : height;
        else if (summary.firstElementChild?.classList.contains('wheelhouse')) visit.measured.summary = height;
      }
    });
    this.observer.observe(pins);
    this.observer.observe(summary);
  }

  pinsReady(confirmed) {
    if (confirmed && this.visit?.pins.hidden) {
      delete this.visit.sizes.pins;
      delete this.visit.measured.pins;
      this.visit.pins.style.removeProperty('--restored-pin-height');
    }
    this.pinSpace?.remove();
    this.pinSpace = null;
  }
}

// The destination has not been admitted. Keep it out of the route, history,
// read tracking and the current page's controls. Only the outline supplies a
// title. Retiring a page discards the feed. A text copy would lose quote
// context and shift the first dossier when the authorized page arrives.
export class TopicPreview {
  constructor(doc) {
    this.doc = doc;
  }
  clear() {
    const invalidate = this.onInvalidate;
    this.close();
    invalidate?.();
  }
  close() {
    this.onInvalidate = null;
    this.observer?.disconnect();
    this.observer = null;
    if (!this.panel) return;
    for (const row of this.arriving ?? []) row.removeAttribute('data-topic-opening');
    this.arriving = null;
    this.panel.remove();
    this.panel = null;
    this.doc.documentElement.removeAttribute('data-topic-preview');
  }
  show(handles, row, onInvalidate) {
    this.close();
    this.onInvalidate = onInvalidate;
    const doc = this.doc, title = titleOf(row);
    if (!title || !row.isConnected || !canRead(handles)) return;
    const id = row.dataset.topicId, reader = key(handles), token = handles.api.token;
    const make = (name, css, text) => {
      const el = doc.createElement(name);
      el.className = css;
      if (text) el.textContent = text;
      return el;
    };
    const panel = this.panel = make('section', 'topic-preview');
    panel.dataset.previewTopic = id;
    panel.setAttribute('role', 'status');
    const crumb = row.closest('.ol-outcome')?.querySelector('.ol-title')?.textContent;
    const tabs = make('div', 'topic-header-tabs');
    for (const label of ['Feed', 'Agents', 'Knowledge']) {
      const tab = make('span', 'topic-header-tab', label);
      tab.prepend(glyph(label.toLowerCase(), doc, 16));
      tabs.append(tab);
    }
    panel.append(make('p', 'eyebrow', crumb), make('h1', 'preview-title', title), tabs);
    panel.append(make('p', 'muted preview-opening', 'Opening…'));
    const rail = doc.getElementById('rail').getBoundingClientRect();
    const bounds = doc.getElementById('main').getBoundingClientRect();
    const header = doc.querySelector('#main .topic-header')?.getBoundingClientRect();
    const width = header?.width || Math.min(590, bounds.width - 32);
    panel.style.left = Math.max(16, header?.left || Math.max(rail.right, bounds.left) + 16) + 'px';
    panel.style.width = width + 'px';
    doc.documentElement.setAttribute('data-topic-preview', '');
    doc.body.append(panel);
    // A live outline may replace or withdraw this row while admission waits.
    this.observer = new doc.defaultView.MutationObserver(() => {
      if (!row.isConnected || titleOf(row) !== title || !canRead(handles) ||
          reader !== key(handles) || token !== handles.api.token) this.clear();
    });
    this.observer.observe(doc.getElementById('outline'), {subtree:true, childList:true, characterData:true});
  }
  // The admitted page replaces the body before it draws its first card.
  // Keep the same paint until that run is ready, without keeping its source.
  transfer() {
    this.observer?.disconnect();
    if (!this.panel) return;
    this.doc.body.append(this.panel);
    // The URL now belongs to the destination. Keep its highlight until the
    // new outline is ready, including during a separate first read.
    const outline = this.doc.getElementById('outline');
    this.arriving = [...outline.querySelectorAll('a[data-topic-id]')]
      .filter(row => row.dataset.topicId === this.panel.dataset.previewTopic);
    for (const row of outline.querySelectorAll('a[data-topic-id][aria-current="page"]')) row.removeAttribute('aria-current');
    for (const row of this.arriving) row.setAttribute('data-topic-opening', '');
    this.arriving.find(row => !row.hasAttribute('data-folder-alias'))?.setAttribute('aria-current', 'page');
  }
}
