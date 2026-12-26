// The destination has not been admitted. Keep it out of the route, history,
// read tracking and the current page's controls. Only the outline supplies a
// title. Retiring a page discards the feed. A text copy would lose quote
// context and shift the first dossier when the authorized page arrives.
import { bindingOf } from './freshness.mjs';
import { glyph } from './glyphs.mjs';

const titleOf = row => row?.querySelector?.('.topic-rail-title')?.firstChild?.nodeValue;
const canRead = handles => handles?.current?.() !== false && handles?.readable?.() !== false &&
  handles?.topicReadAllowed?.() !== false && handles?.api?.token && !handles.api.signedOut;
const key = handles => JSON.stringify(bindingOf(handles.bootstrap));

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
