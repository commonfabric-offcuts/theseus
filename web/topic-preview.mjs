// The destination has not been admitted. Keep it out of the route, history,
// read tracking and the current page's controls. Only the outline supplies a
// title. A remembered feed is text from this reader's last rendered cards.
import { bindingOf } from './freshness.mjs';
import { glyph } from './glyphs.mjs';

const titleOf = row => row?.querySelector?.('.topic-rail-title')?.firstChild?.nodeValue;
const canRead = handles => handles?.current?.() !== false && handles?.readable?.() !== false &&
  handles?.topicReadAllowed?.() !== false && handles?.api?.token && !handles.api.signedOut;
const key = handles => JSON.stringify(bindingOf(handles.bootstrap));
const words = (node, selector) => node.querySelector(selector)?.innerText?.trim().slice(0, 600) ?? '';

export class TopicPreview {
  constructor(doc) {
    this.doc = doc;
    this.feeds = new Map();
  }
  remember(handles) {
    const id = handles?.topic?.id;
    if (!id || !canRead(handles)) return;
    this.feeds.delete(id);
    const list = this.doc?.getElementById?.('messages');
    if (!list?.getClientRects?.().length) return;
    const cards = [];
    for (const card of list.querySelectorAll('.message-card[data-id]')) {
      if (!card.getClientRects().length || card.closest('[hidden], [inert]') ||
          card.querySelector('textarea, [contenteditable=true]')) continue;
      const body = words(card, '.message-preview');
      if (body) cards.push({ body, author: words(card, '.message-author .author-name'),
        time: words(card, '.message-time time'), own: card.classList.contains('own-message') });
      if (cards.length === 8) break;
    }
    if (!cards.length) return;
    this.feeds.set(id, { cards, title: handles.topic.title, reader: key(handles), token: handles.api.token });
    if (this.feeds.size > 6) this.feeds.delete(this.feeds.keys().next().value);
  }
  clear() {
    const invalidate = this.onInvalidate;
    this.feeds.clear();
    this.close();
    invalidate?.();
  }
  close() {
    this.onInvalidate = null;
    this.observer?.disconnect();
    this.observer = null;
    if (!this.panel) return;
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
    const held = this.feeds.get(id);
    if (held && held.reader === reader && held.token === token && held.title === title) {
      for (const {author, time, body, own} of held.cards) {
        const card = make('div', 'preview-card' + (own ? ' own-message' : ''));
        card.append(make('strong', 'preview-author', author), make('small', '', time), make('div', '', body));
        panel.append(card);
      }
    } else panel.append(make('p', 'muted preview-opening', 'Opening…'));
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
    if (this.panel) this.doc.body.append(this.panel);
  }
}
