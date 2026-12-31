import { bindingOf } from './freshness.mjs';
import { glyph } from './glyphs.mjs';

const titleOf = row => row?.querySelector?.('.topic-rail-title')?.firstChild?.nodeValue;
const canRead = handles => handles?.current?.() !== false && handles?.readable?.() !== false &&
  handles?.topicReadAllowed?.() !== false && handles?.api?.token && !handles.api.signedOut;
const key = handles => JSON.stringify(bindingOf(handles.bootstrap));
const phoneHeader = doc => doc.defaultView.matchMedia?.('(max-width: 760px), (pointer: coarse)').matches;
function phoneGlyph(doc, name, intent, captureNote) {
  const icon = doc.createElement('span');
  icon.className = 'preview-' + name;
  icon.setAttribute('aria-hidden', 'true');
  icon.append(glyph(name, doc, 22));
  // The opening panel moves between page listener scopes. Keep the handler
  // on the glyph itself and carry just one bit, never a link to the old page.
  icon.onpointerdown = event => event.stopPropagation();
  // Keep Tab from starting after the temporary panel at the end of the
  // document. Cancelling pointerdown itself also cancels taps in WebKit.
  icon.onmousedown = event => event.preventDefault();
  icon.onclick = event => {
    event.preventDefault();
    event.stopPropagation();
    if (intent && icon.isConnected) {
      intent.requested = true;
      intent.current = captureNote?.();
    }
  };
  return icon;
}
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
    this.visit?.ready?.disconnect();
    if (this.visit) {
      // A partial paint is not the height to reuse. An empty schedule can
      // settle without another resize, so check its state on departure.
      const { pins, summary, sizes, measured, fixedSummary } = this.visit;
      if (measured.pins && !pinsPending(pins)) sizes.pins = measured.pins;
      if (!fixedSummary && measured.summary && !summary.querySelector('.wh-upcoming[hidden]'))
        sizes.summary = measured.summary;
      pins.style.removeProperty('--restored-pin-height');
      summary.style.removeProperty('--restored-summary-height');
      if (fixedSummary) delete summary.dataset.fixedFeedSummary;
    }
    this.summarySpace?.remove();
    this.pinSpace?.remove();
    if (this.visit?.noteHost) delete this.visit.noteHost.dataset.noteSlot;
    this.noteSpace?.remove();
    this.noteSpace = this.pendingNote = null;
    this.summarySpace = this.pinSpace = this.visit = null;
  }

  open(bootstrap, topicId, { single, top, unreadFeed, summaryEstimate, session, quietFeed, pendingNote, noteIntent, captureNote }) {
    this.close();
    const doc = this.doc, win = doc.defaultView;
    if (!win?.ResizeObserver) return;
    const scope = JSON.stringify([bindingOf(bootstrap), bootstrap.outline_session, session]);
    if (scope !== this.scope) this.sizes.clear();
    this.scope = scope;
    const layout = () => JSON.stringify([topicId, win.innerWidth, doc.documentElement.dataset.look,
      doc.documentElement.dataset.uiType ?? doc.documentElement.dataset.type]);
    const id = layout(), sizes = this.sizes.get(id) ?? {};
    this.sizes.delete(id);
    this.sizes.set(id, sizes);
    if (this.sizes.size > 100) this.sizes.delete(this.sizes.keys().next().value);
    const pins = doc.getElementById('topic-pins'), summary = doc.getElementById('feed-wheelhouse');
    const fixedSummary = Boolean(summaryEstimate && !single && (top || unreadFeed) &&
      win.matchMedia?.('(max-width: 760px)').matches);
    const visit = this.visit = { sizes, pins, summary, measured: {}, fixedSummary };
    const reserve = (name, height) => {
      const space = doc.createElement('div');
      space.className = name;
      space.setAttribute('aria-hidden', 'true');
      if (height) space.style.height = height + 'px';
      return space;
    };
    if (fixedSummary) {
      // The placeholder and the compact card share one CSS size on every visit.
      summary.dataset.fixedFeedSummary = '';
      summary.append(this.summarySpace = reserve('feed-summary-space'));
    } else if (top && !single) {
      // Saved places and explicit links have their own reading anchors.
      summary.append(this.summarySpace = reserve('feed-summary-space', sizes.summary));
      if (sizes.summary) summary.style.setProperty('--restored-summary-height', sizes.summary + 'px');
      else if (quietFeed) this.summarySpace.dataset.quiet = quietFeed;
    }
    if (top && sizes.pins) {
      pins.after(this.pinSpace = reserve('topic-pins-space', sizes.pins));
      pins.style.setProperty('--restored-pin-height', sizes.pins + 'px');
    }
    // The composer alone can reveal Note. Keep a blank slot after refusal
    // so the chip and menu do not move. A grant can precede editor mount.
    if (pendingNote && (pendingNote.hidden || noteIntent?.requested) && phoneHeader(doc)) {
      this.pendingNote = pendingNote;
      visit.intent = noteIntent || {};
      // A preview tap transfers to this visit. A later gesture or navigation
      // takes priority, including when the user changes tabs on this page.
      if (visit.intent.requested) visit.intent.current = captureNote?.();
      visit.noteHost = pendingNote.closest('.phone-header-right');
      if (visit.noteHost) visit.noteHost.dataset.noteSlot = '';
      if (pendingNote.hidden) pendingNote.after(this.noteSpace = phoneGlyph(doc, 'draft', visit.intent, captureNote));
    }
    this.observer = new win.ResizeObserver(entries => {
      if (visit !== this.visit) return;
      const sameLayout = id === layout();
      for (const { target, borderBoxSize } of entries) {
        if (target === pendingNote) {
          if (!target.hidden && target === this.pendingNote) this.revealNote(target);
          continue;
        }
        if (!sameLayout) continue;
        const height = borderBoxSize?.[0]?.blockSize;
        if (!(height > 0)) continue;
        // The tile can disappear between this observation and departure.
        // Discard the transient sample even if no further resize arrives.
        if (target === pins) visit.measured.pins = pinsPending(pins) ? null : height;
        else if (!fixedSummary && summary.firstElementChild?.classList.contains('wheelhouse')) visit.measured.summary = height;
      }
    });
    this.observer.observe(pins);
    this.observer.observe(summary);
    if (this.pendingNote) this.observer.observe(this.pendingNote);
  }

  allowNoteSpace(button, allowed) {
    if (button && this.pendingNote === button) this.visit.allowed = allowed;
  }

  revealNote(button) {
    const visit = this.visit;
    const requested = visit.intent.requested && visit.intent.current?.() !== false && visit.allowed?.() && button.isConnected &&
      !button.hidden && phoneHeader(this.doc) && button.getAttribute('aria-expanded') !== 'true';
    // Permission reveals the button. Composer readiness can change later
    // without resizing it. Observe only this visit's queued tap.
    if (requested && button.disabled) {
      if (!visit.ready) {
        this.noteSpace?.remove();
        this.noteSpace = null;
        visit.ready = new this.doc.defaultView.MutationObserver(() => {
          if (visit === this.visit && button === this.pendingNote) this.revealNote(button);
        });
        visit.ready.observe(button, { attributeFilter: ['disabled', 'hidden', 'aria-expanded'] });
      }
      return;
    }
    this.clearNoteSpace(button);
    if (requested) button.click();
  }

  clearNoteSpace(button) {
    if (!button || this.pendingNote !== button) return;
    this.observer.unobserve?.(button);
    this.visit.ready?.disconnect();
    this.visit.ready = this.visit.intent = this.visit.allowed = null;
    this.noteSpace?.remove();
    this.noteSpace = this.pendingNote = null;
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
  constructor(doc, listen = (target, ...args) => target.addEventListener?.(...args)) {
    this.doc = doc;
    this.listen = listen;
  }
  clear() {
    const invalidate = this.onInvalidate;
    this.close();
    invalidate?.();
  }
  close() {
    this.onInvalidate = null;
    this.previewInput?.abort();
    this.previewInput = this.note = null;
    this.observer?.disconnect();
    this.observer = null;
    if (!this.panel) return;
    for (const row of this.arriving ?? []) row.removeAttribute('data-topic-opening');
    this.arriving = null;
    this.panel.remove();
    this.panel = null;
    this.doc.documentElement.removeAttribute('data-topic-preview');
  }
  noteFor(bootstrap, id, token) {
    if (this.arriving && this.panel?.dataset.previewTopic === id && this.note?.token === token &&
        this.note?.reader === key({ bootstrap })) return this.note.intent;
    return null;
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
    // The incoming header is rebuilt during transfer. Keep the phone glyphs
    // in the preview itself, with no source actions or destination authority.
    if (phoneHeader(doc)) {
      const controls = make('div', 'preview-phone-controls');
      controls.setAttribute('aria-hidden', 'true');
      // The preview spans both page scopes. Use the shell's listener until
      // close so a gesture during a fallback read also cancels the tap.
      const intent = {};
      this.note = { reader, token, intent };
      this.previewInput = new AbortController();
      const cancel = () => { intent.requested = false; };
      for (const type of ['pointerdown', 'keydown', 'wheel', 'touchstart'])
        this.listen(doc, type, cancel, { capture: true, passive: true, signal: this.previewInput.signal });
      controls.append(phoneGlyph(doc, 'draft', this.note.intent), phoneGlyph(doc, 'right-rail'));
      panel.append(controls);
    }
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
