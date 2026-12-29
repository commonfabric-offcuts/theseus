// Phone selection offers the Reader's own Quote pill on a dossier message.
// It captures only the selected card; opening, writing and quoting stay with
// replyMessage / Reader.quoteFrom (docs/dossier-selection-quote.md).
import { cardIn } from './fold.mjs';
import { onLayout } from './after-paint.mjs';
import { cardPassageWords } from './feed-passages.mjs';
import { drawnText, drawnRevision, sourcePosition } from './message-format.mjs';

const element = node => node?.nodeType === 1 ? node : node?.parentElement;
const CONTROLS = 'button,input,textarea,select,[contenteditable],[role=button],.struck-words';
const sameRange = (a, b) => a && b && a.startContainer === b.startContainer && a.startOffset === b.startOffset &&
  a.endContainer === b.endContainer && a.endOffset === b.endOffset;

export class DossierSelectionQuote {
  constructor({ host, template, entryOf, selected, eligible, quote, surface = null }) {
    Object.assign(this, { host, entryOf, selected, eligible, quote, surface });
    this.doc = host.ownerDocument; this.win = this.doc.defaultView;
    this.phone = this.win.matchMedia('(pointer: coarse)');
    // Clone the actual current pill, including its glyph, name and theme.
    // The Reader keeps its own node, handlers, focus and selection owners.
    this.pill = template.cloneNode(true);
    this.pill.id = surface?.pillId ?? 'dossier-quote-selection';
    this.pill.classList.add('dossier-quote-pill');
    this.pill.disabled = false;
    this.pill.hidden = true;
    this.doc.body.append(this.pill);
    this.current = null; this.held = null; this.invalid = null;

    // Even an empty Selection can flush style and layout. A repaint needs
    // an immediate validity check only while there is an offer to protect.
    let cancel = null;
    const refresh = () => {
      if (this.current || this.held || this.invalid) { this.update(); return; }
      if (!this.phone.matches) return;
      cancel ??= onLayout(this.win, () => {
        cancel = null;
        const chosen = this.choice();
        if (chosen) return () => this.update();
      });
    };
    this.doc.addEventListener('selectionchange', refresh);
    this.doc.addEventListener('focusin', refresh);
    this.phone.addEventListener('change', () => this.update());
    this.doc.addEventListener('scroll', refresh, { capture: true, passive: true });
    this.win.addEventListener('resize', () => this.update());
    this.win.visualViewport?.addEventListener('resize', () => this.update());
    this.win.visualViewport?.addEventListener('scroll', () => this.update());
    this.win.addEventListener('blur', () => this.clear());
    this.doc.addEventListener('visibilitychange', () => this.clear());
    this.doc.addEventListener('pointerdown', event => {
      if (!this.pill.contains(event.target)) { this.held = null; this.update(); return; }
      // Before focus or native selection collapse, exactly as the Reader does.
      this.held = this.choice();
      if (event.pointerType === 'mouse') event.preventDefault();
    }, true);
    this.doc.addEventListener('pointerup', event => {
      if (!this.held) return;
      const box = this.pill.getBoundingClientRect();
      if (!event.composedPath().includes(this.pill) || event.clientX < box.left || event.clientX > box.right ||
          event.clientY < box.top || event.clientY > box.bottom) { this.release(); return; }
    });
    this.pill.addEventListener('pointercancel', () => this.release());
    this.pill.addEventListener('pointerleave', event => { if (event.buttons) this.release(); });
    this.pill.addEventListener('keydown', event => {
      if (event.key === 'Enter' || event.key === ' ') this.held = this.choice();
      if (event.key === 'Escape') this.clear();
    });
    this.pill.onclick = event => {
      const chosen = this.held ?? (event.detail === 0 ? this.choice() : null);
      // Validate again after a held repaint has landed at pointerup. Never
      // fall back to a hover passage or to the dossier's first message.
      const valid = chosen && this.valid(chosen);
      this.clear();
      if (valid) {
        this.opening = true;
        Promise.resolve(this.quote(chosen.id, chosen.card, chosen.excerpt))
          .finally(() => { this.opening = false; this.update(); });
      }
    };
    // Selection-ending clicks must not open a card. Links and controls keep
    // their owners; nothing cancels pointer/touch selection or its menu.
    // Installed before MessageMenu's tap handler.
    host.addEventListener('click', event => {
      const selection = this.doc.getSelection();
      if (!this.phone.matches || selection?.isCollapsed !== false) return;
      const at = element(event.target), entry = this.entryOf(at), card = entry && (this.surface ? this.surface.cardOf(entry) : cardIn(entry));
      const words = this.surface ? this.surface.wordsOf(card) : cardPassageWords(card, at);
      if (!words || !(this.surface ? this.surface.accepts(card) : card.closest('.reply-stack')) || at.closest('a,input,textarea,select,[contenteditable]')) return;
      if (at.closest('button,[role=button]') !== card) return;
      let touchesWords = false;
      for (let i = 0; i < selection.rangeCount; i++) if (selection.getRangeAt(i).intersectsNode(words)) touchesWords = true;
      if (!touchesWords) return;
      event.preventDefault(); event.stopImmediatePropagation();
    }, true);

    this.changes = new this.win.MutationObserver(records => {
      if (records.every(record => record.target === this.pill || this.pill.contains(record.target))) return;
      if (this.current && !this.valid(this.current)) {
        // A redraw can relocate a native Range onto other words. That range
        // is unusable until the person changes the selection again.
        const selection = this.doc.getSelection();
        this.invalid = selection?.rangeCount === 1 ? selection.getRangeAt(0).cloneRange() : null;
        this.clear();
      }
      refresh();
    });
    this.changes.observe(this.doc.body, { subtree: true, childList: true, characterData: true,
      attributes: true, attributeFilter: ['hidden', 'inert', 'open', 'data-folded', 'data-head-open', 'data-cover-quote-revision', 'class'] });
    this.sizes = new this.win.ResizeObserver(refresh);
    this.sizes.observe(host);
    this.win.addEventListener('pagehide', () => {
      cancel?.(); this.changes.disconnect(); this.sizes.disconnect(); this.clear(); this.pill.remove();
    });
  }

  available() {
    return !this.opening && this.phone.matches && this.host.isConnected && this.doc.visibilityState !== 'hidden' &&
      !this.host.closest('[hidden],[inert]') && (this.surface ? this.surface.uncovered() : !this.doc.querySelector('dialog[open],.message-menu-list'));
  }
  viewport() {
    const view = this.win.visualViewport;
    const left = view?.offsetLeft ?? 0, top = view?.offsetTop ?? 0;
    return { left, top, right: left + (view?.width ?? this.doc.documentElement.clientWidth),
      bottom: top + (view?.height ?? this.win.innerHeight) };
  }
  idOf(node) { return this.surface?.idOf ? this.surface.idOf(node) : node.dataset.id; }
  revisionOf(words) { return this.surface?.revisionOf ? this.surface.revisionOf(words) : drawnRevision(words); }
  choice() {
    // Native Tab can collapse selection as the offered button takes focus.
    // Keep that exact validated capture only while this button owns focus.
    if (this.doc.activeElement === this.pill && this.doc.getSelection()?.isCollapsed !== false &&
        this.current && this.valid(this.current)) return this.current;
    return this.capture();
  }
  capture() {
    if (!this.available()) return null;
    const selection = this.doc.getSelection();
    if (selection?.rangeCount !== 1 || selection.isCollapsed) { this.invalid = null; return null; }
    const range = selection.getRangeAt(0);
    if (sameRange(range, this.invalid)) return null;
    this.invalid = null;
    const entry = this.entryOf(range.startContainer), card = entry && (this.surface ? this.surface.cardOf(entry) : cardIn(entry));
    const words = this.surface ? this.surface.wordsOf(card) : cardPassageWords(card, range.startContainer);
    if (!words || !words.contains(range.startContainer) || !words.contains(range.endContainer) ||
        !(this.surface ? this.surface.accepts(card) : card.closest('.reply-stack'))) return null;
    // Use the same selection mapping as Return on the card, including whole
    // links and formatting marks, and the revision the card actually shows.
    const excerpt = this.selected(entry), revision = this.revisionOf(words);
    if (!excerpt?.text.trim() || !Number.isInteger(revision) || revision < 1) return null;
    const chosen = { id: this.idOf(entry), entry, card, words, body: drawnText(words),
      range: range.cloneRange(), excerpt: { ...excerpt, revision } };
    return this.valid(chosen) ? chosen : null;
  }
  valid(chosen) {
    const { id, entry, card, words, body, range, excerpt } = chosen;
    const selected = !range.collapsed &&
      words.contains(range.startContainer) && words.contains(range.endContainer);
    const target = this.surface?.idOf
      ? this.idOf(entry) === id && this.idOf(card) === id && selected
      : entry.dataset.id === id && card.dataset.id === id && selected;
    const offsets = () => typeof body === 'string' && body.slice(excerpt.start, excerpt.end) === excerpt.text &&
      sourcePosition(range.startContainer, range.startOffset) === excerpt.start &&
      sourcePosition(range.endContainer, range.endOffset, true) === excerpt.end &&
      this.visibleWords(range, words);
    const matchesRevision = () => this.surface?.revisionOf
      ? this.revisionOf(words) === excerpt.revision && offsets()
      : drawnRevision(words) === excerpt.revision && offsets();
    return this.available() && this.eligible(id, entry) && this.host.contains(entry) &&
      (this.surface ? this.surface.cardOf(entry) === card && this.surface.wordsOf(card) === words && this.surface.accepts(card) :
        cardIn(entry) === card && cardPassageWords(card, range.startContainer) === words &&
        Boolean(card.closest('.reply-stack'))) && target &&
      typeof body === 'string' && drawnText(words) === body && matchesRevision();
  }
  // Inspect selected text nodes only, never other messages or loaded history.
  // Range boxes include clipped text, so intersect every clipping ancestor.
  visibleWords(range, words) {
    for (const control of words.querySelectorAll(CONTROLS)) if (range.intersectsNode(control)) return false;
    const walker = this.doc.createTreeWalker(words, 4), view = this.viewport();
    let found = false;
    for (let text = walker.nextNode(); text; text = walker.nextNode()) {
      if (!range.intersectsNode(text)) continue;
      const part = this.doc.createRange(); part.selectNodeContents(text);
      if (text === range.startContainer) part.setStart(text, range.startOffset);
      if (text === range.endContainer) part.setEnd(text, range.endOffset);
      if (!part.toString().trim()) continue;
      const clip = { ...view };
      for (let at = text.parentElement; at; at = at.parentElement) {
        if (at !== words.closest('.message-card') && at.matches(CONTROLS)) return false;
        const style = this.win.getComputedStyle(at);
        if (at.hidden || at.inert || at.getAttribute('aria-hidden') === 'true' || style.display === 'none' ||
            style.visibility !== 'visible' || Number(style.opacity) === 0) return false;
        const box = at.getBoundingClientRect();
        if (style.overflowX !== 'visible') {
          clip.left = Math.max(clip.left, box.left + at.clientLeft);
          clip.right = Math.min(clip.right, box.left + at.clientLeft + at.clientWidth);
        }
        if (style.overflowY !== 'visible') {
          clip.top = Math.max(clip.top, box.top + at.clientTop);
          clip.bottom = Math.min(clip.bottom, box.top + at.clientTop + at.clientHeight);
        }
      }
      const boxes = [...part.getClientRects()].filter(box => box.width > 0 && box.height > 0);
      if (!boxes.length || boxes.some(box => box.left < clip.left - 1 || box.right > clip.right + 1 ||
          box.top < clip.top - 1 || box.bottom > clip.bottom + 1)) return false;
      found = true;
    }
    return found;
  }
  clear() { this.current = this.held = null; if (!this.pill.hidden) this.pill.hidden = true; }
  release() { this.held = null; this.update(); }
  update() {
    const chosen = this.held ?? this.choice();
    if (!chosen || !this.valid(chosen)) { this.clear(); return; }
    this.current = chosen;
    this.surface?.placePill?.(this.pill, chosen);
    if (this.pill.hidden) this.pill.hidden = false;
    // A finger already on the pill keeps its target through its release.
    if (this.held) return;
    const view = this.viewport();
    this.pill.style.maxWidth = `${Math.max(44, view.right - view.left - 16)}px`;
    const width = this.pill.offsetWidth, height = this.pill.offsetHeight;
    const left = Math.max(view.left + 8, view.right - width - 8);
    let top = view.bottom - height - 16;
    const words = chosen.range.getBoundingClientRect();
    if (words.right > left - 16 && words.bottom > top - 16) top = words.top - height - 20;
    top = Math.max(view.top + 8, Math.min(top, view.bottom - height - 8));
    this.pill.style.left = `${left}px`; this.pill.style.top = `${top}px`;
  }
}
