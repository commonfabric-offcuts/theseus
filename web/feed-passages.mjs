// A card's passages light under the pointer as the Reader's do
// (docs/interaction.md, "The light"): a sentence of a paragraph, or a heading,
// a list item, a quote, a code block or a table row, read as the Reader reads them
// (message-format.mjs, passageSpans), on a topic's card and a dossier's alike.
// Moving with Shift held, or a Shift-click, lights from the passage lit first
// to the one under the pointer, growing from words dragged over when there are
// some; a Shift-click on a link is the browser's, and opens it. What lights
// is what Return quotes and what ⌘C copies on the lit message
// (message-menu.mjs), so a hover never promises a quote Return would not make:
// it lights only while Return would quote it, and goes out as the focus moves
// where Return does something else, or as the card is drawn again with other
// words. The light is painted as a highlight over the card's own words
// (CSS.highlights), so the card's nodes and what it stores stay as they are.
// The highlight supplies the ink. A background layer spans the visual line
// behind that ink without changing layout or source offsets.
import { copyDrawnPassage, drawnDisplayRules, drawnRevision, drawnText, listItemSourceSpan, passageSpans, rangeOf, sourcePosition } from './message-format.mjs';
import { LightTableRows, rowAnchor, tableRowAt } from './light-table-rows.mjs';
import { cardIn } from './fold.mjs';
import { clearLitField, lineDistance, litFieldLayers } from './lit-field.mjs';
import { pointerLight, observePointerLight } from './pointer-light.mjs';

const NAME = 'lit-passage';
const WORDS = ':scope > .message-preview';
const LIST_ITEMS = ':scope > .md-list > .md-item';

export function cardPassageWords(card, target) {
  const element = target?.nodeType === 1 ? target : target?.parentElement;
  const designWords = element?.closest?.('[data-designed-words]');
  if (designWords && designWords.closest('.message-card') === card && designWords.getClientRects().length) return designWords;
  return card?.querySelector(WORDS);
}

// A top-level list row, including a nested bullet's indentation, takes its
// whole box. The Reader's offsets include the Markdown through the next
// passage. A list inside a block quote belongs to the quote's passage.
function listPassageAt(words, doc, target) {
  const row = target?.closest?.('.md-item');
  if (!row || row.parentElement?.parentElement !== words || !row.parentElement.matches('.md-list')) return null;
  const item = listItemSourceSpan(row), text = drawnText(words);
  if (!item || text === undefined) return null;
  const span = passageSpans(text, doc, drawnDisplayRules(words)).find(({ start, end }) => start <= item.start && end >= item.end);
  if (!span) return null;
  const range = doc.createRange(); range.selectNodeContents(row);
  return { words, span, range };
}

// The caret identifies which passages might be on this line. The geometry
// decides which one owns the pointer, even past the end of the words.
export function passageAt(words, doc, x, y, target = doc.elementFromPoint?.(x, y), spansAt) {
  const text = words && drawnText(words);
  if (text === undefined || !words || !words.contains(target) || !words.getClientRects().length) return null;
  const row = tableRowAt(words, target);
  if (row) {
    const range = doc.createRange(); range.selectNodeContents(row.row);
    return { words, span: row, range };
  }
  if (target?.closest?.('.md-table-wrap')) return null;
  const caret = doc.caretPositionFromPoint?.(x, y), range = caret ? null : doc.caretRangeFromPoint?.(x, y);
  const node = caret ? caret.offsetNode : range?.startContainer, offset = caret ? caret.offset : range?.startOffset;
  if (!node || node.nodeType !== 3 || !words.contains(node)) return null;
  const position = sourcePosition(node, offset);
  if (position === null) return null;
  let hit = null, closest = Infinity;
  for (const span of spansAt?.(node) ?? passageSpans(text, doc, drawnDisplayRules(words))) {
    if (span.start > position || position > span.end) continue;
    const shown = rangeOf(words, span.start, span.end);
    if (!shown) continue;
    const distance = lineDistance(shown, words, x, y);
    if (distance < closest) {
      hit = { words, span, range: shown };
      closest = distance;
    }
  }
  return hit;
}

// Paint the line bands and their corners on the box that holds the words.
// The range itself stays available for quoting.
export function paintLitField(range, words, name) {
  const fill = 'var(--pointer-lit-field,var(--lit-field,var(--light-field,#000)))';
  const boxes = [], { layers: groups, ink, inkTargets } = litFieldLayers(range, words);
  for (const target of inkTargets) target.setAttribute('data-pointer-light-ink', '');
  const win = words.ownerDocument.defaultView;
  if (ink.length && win.CSS?.highlights) {
    win.CSS.highlights.set(name + '-ink', new win.Highlight(...ink));
    win.CSS.highlights.set(name + '-quote', new win.Highlight(range));
  }
  for (const [box, layers] of groups) {
    Object.assign(box.style, {
      backgroundImage: layers.map(({ corner, width }) => corner
        ? `radial-gradient(circle at ${corner},${fill} ${Math.max(0, width - .75)}px,transparent ${width}px)`
        : `linear-gradient(${fill},${fill})`).join(','),
      backgroundPosition: layers.map(layer => `${layer.x}px ${layer.y}px`).join(','),
      backgroundSize: layers.map(layer => `${layer.width}px ${layer.height}px`).join(','),
      backgroundRepeat: 'no-repeat', backgroundAttachment: 'local',
    });
    boxes.push(box);
  }
  return { boxes, inkTargets };
}

export class FeedPassages {
  // host: the list of messages. lights(): whether Return on the lit message
  // would answer it now, so a passage may light (message-menu.mjs, returns).
  // entryOf(target): the entry a target is in.
  constructor({ host, cardLayer = null, lights, entryOf, doc = globalThis.document, wordsOf = (entry, target) => cardPassageWords(cardIn(entry), target), highlight = NAME }) {
    Object.assign(this, { host, lights, entryOf, doc, wordsOf, highlight });
    this.win = doc.defaultView;
    this.lit = null; this.pointer = null; this.shifted = false; this.fielded = []; this.fieldInk = null; this.tableLight = new LightTableRows();
    this.listItems = new Set();
    // An edit puts the light out: its old offsets cannot stand for other
    // words. Loading the rest of the same revision can keep a complete
    // passage already in its unchanged excerpt, rebuilding the highlight on
    // the new word nodes. A passage cut at the excerpt's end needs a fresh
    // pointer choice from the whole sentence. No refresh takes Return from
    // writing or turns Light back on.
    this.redrawn = new this.win.MutationObserver(() => {
      const lit = this.lit, text = lit && drawnText(lit.words);
      // A saved view can switch under a stationary pointer, even when
      // the row's text and children have not changed.
      if (lit && !lit.extended && cardIn(lit.entry)?.dataset?.chatBubble) { this.clear(); return; }
      if (lit && text !== lit.text) {
        if (typeof text !== 'string' || !Number.isSafeInteger(lit.revision) || lit.revision < 1 || drawnRevision(lit.words) !== lit.revision ||
            text.length <= lit.text.length || !text.startsWith(lit.text) || lit.end >= lit.text.length ||
            !pointerLight(this.doc) || !this.lights()) { this.clear(); return; }
        lit.text = text;
      }
      this.paint();
    });
    // The words wrapping anew (the window or the card resized, the card
    // growing to its whole message) move the lines the field lies behind.
    this.sized = new this.win.ResizeObserver(() => this.field());
    this.lightSetting = observePointerLight(doc, () => this.clear());
    // A Shift-click lights, as a Shift-move does, and opens nothing; the
    // browser's own selection is kept from growing beside it, so what lights
    // is what quotes.
    const press = event => {
      this.shifted = false;
      if (!pointerLight(this.doc)) return;
      if (!event.shiftKey || event.button !== 0 || event.pointerType === 'touch') return;
      // A link is only a link, as in the Reader: a Shift-click on one is the
      // browser's, which opens it in a new window, and lights nothing.
      if (event.target.closest?.('a')) return;
      const entry = this.entryOf(event.target), hit = entry && this.lights() && this.at(event.clientX, event.clientY, entry);
      if (!hit) return;
      this.shifted = true;
      this.light(entry, hit, true);
    };
    for (const surface of [host, cardLayer].filter(Boolean)) {
      surface.addEventListener('code-copy', () => this.clear());
      surface.addEventListener('pointerdown', press, true);
      surface.addEventListener('mousedown', event => { if (this.shifted) event.preventDefault(); }, true);
      surface.addEventListener('click', event => {
        if (!this.shifted) return;
        this.shifted = false;
        event.preventDefault(); event.stopPropagation();
      }, true);
    }
    // The focus moving where Return does something else (a control of the
    // message or its bar, writing, a pop-up, the Reader) puts the light out,
    // as it goes out in the Reader: what lights is what Return would quote.
    doc.addEventListener('focusin', () => { if (this.lit && !this.lights()) this.clear(); });
  }
  get supported() { return typeof this.win.Highlight === 'function' && Boolean(this.win.CSS?.highlights); }

  // The pointer moved over a lit entry, with no button held: the passage
  // under it lights, or with Shift held the light grows to it. In the gap
  // between passages or on the author's line, the light stays where it was.
  point(event, entry) {
    if (!pointerLight(this.doc)) { this.clear(); return; }
    if (!this.supported || event.pointerType === 'touch' || event.buttons) return;
    if (!this.lights()) { this.clear(); return; }
    // Chat lights the whole bubble. Do not leave an invisible passage
    // for Return or Copy when a Cards row is reused in Chat.
    if (cardIn(entry)?.dataset?.chatBubble && !event.shiftKey) {
      if (this.lit) this.clear();
      return;
    }
    const now = { x: event.clientX, y: event.clientY };
    if (this.pointer && Math.hypot(now.x - this.pointer.x, now.y - this.pointer.y) < 2) return;
    this.pointer = now;
    const hit = this.at(now.x, now.y, entry);
    if (hit) this.light(entry, hit, event.shiftKey);
  }

  // The card's words and the passage of them under a point, or null when
  // the point is not on them.
  at(x, y, entry) {
    const words = this.wordsOf(entry), target = this.doc.elementFromPoint?.(x, y);
    const hit = this.highlight === NAME && listPassageAt(words, this.doc, target);
    return hit || passageAt(words, this.doc, x, y, target);
  }

  // Lights a passage of an entry's words; extend grows the light from what
  // is lit there, or from the passages words dragged over in it touch.
  light(entry, { words, span }, extend = false) {
    if (!pointerLight(this.doc)) { this.clear(); return; }
    if (extend) this.adopt(entry, words);
    const before = this.lit;
    const anchor = extend && this.lit?.words === words ? this.lit.anchor : span;
    const text = drawnText(words), revision = drawnRevision(words);
    const start = Math.min(anchor.start, span.start), end = Math.max(anchor.end, span.end);
    if (before?.entry === entry && before.words === words && before.text === text && before.revision === revision && before.extended === extend &&
        before.start === start && before.end === end && before.anchor.start === anchor.start && before.anchor.end === anchor.end) return;
    this.lit = { entry, words, text, revision, anchor, start, end, extended: extend };
    this.paint();
  }
  // Words dragged over in the entry become the light's anchor, the passages
  // they touch, and the selection gives way to it.
  adopt(entry, words) {
    const chosen = this.selected(entry);
    if (!chosen) return;
    const touched = passageSpans(drawnText(words), this.doc, drawnDisplayRules(words)).filter(span => span.start < chosen.end && span.end > chosen.start);
    if (!touched.length) return;
    const anchor = rowAnchor(words, chosen, { start: touched[0].start, end: touched.at(-1).end });
    this.lit = { entry, words, anchor, ...anchor };
    this.doc.getSelection()?.removeAllRanges();
  }

  // The lit words' range as they are drawn now, or null.
  range(lit = this.lit) {
    return lit?.words.isConnected && drawnText(lit.words) !== undefined ? rangeOf(lit.words, lit.start, lit.end) : null;
  }
  paint() {
    const lit = this.lit;
    if (!lit) return;
    const range = this.range(lit);
    this.tableLight.paint(lit.words, lit);
    if (!range && !this.tableLight.rows.length) { this.clear(); return; }
    if (this.highlight === NAME) this.paintListItems(lit);
    this.win.CSS.highlights.set(this.highlight, range ? new this.win.Highlight(range) : new this.win.Highlight());
    this.field(range);
    this.redrawn.disconnect();
    this.redrawn.observe(lit.words, { childList: true, subtree: true });
    const card = cardIn(lit.entry);
    if (!lit.extended && card?.classList?.contains('message-card')) {
      this.redrawn.observe(card, { attributeFilter: ['data-chat-bubble'] });
    }
    if (this.sizing !== lit.words) {
      this.sized.disconnect();
      this.sized.observe(lit.words); this.sized.observe(lit.words.parentElement);
      this.sizing = lit.words;
    }
  }
  paintListItems(lit) {
    const next = new Set();
    for (const row of lit.words.querySelectorAll(LIST_ITEMS)) {
      const item = listItemSourceSpan(row);
      if (item && item.start < lit.end && item.end > lit.start) {
        next.add(row);
        row.classList.add('light-list-item');
      }
    }
    for (const row of this.listItems) if (!next.has(row)) row.classList.remove('light-list-item');
    this.listItems = next;
  }
  field(range = this.range()) {
    this.clearField();
    if (!range || this.tableLight.whole) return;
    const words = this.lit.words, height = words.getBoundingClientRect().height;
    if (!height) return;
    const { boxes, inkTargets } = paintLitField(range, words, this.highlight);
    for (const box of boxes) {
      this.fielded.push(box);
    }
    this.fieldInk = inkTargets;
  }
  clearField() {
    clearLitField({ boxes: this.fielded, inkTargets: this.fieldInk }, this.doc, this.highlight);
    this.fielded.length = 0;
    this.fieldInk = null;
  }
  clear() {
    this.lit = null; this.pointer = null;
    this.redrawn.disconnect(); this.sized.disconnect(); this.sizing = null;
    this.clearField();
    this.tableLight.clear();
    for (const row of this.listItems) row.classList.remove('light-list-item');
    this.listItems.clear();
    if (this.supported) this.win.CSS.highlights.delete(this.highlight);
  }
  // The light follows the message's: lighting another message, or none, puts it out.
  follow(entry) { if (this.lit && this.lit.entry !== entry) this.clear(); }

  // Words selected wholly inside the entry's words: {start, end, text}, the
  // author's own words for them (as the Reader quotes a selection), or null.
  selected(entry, { copy = false } = {}) {
    const selection = this.doc.getSelection();
    if (!selection?.rangeCount || selection.isCollapsed) return null;
    const range = selection.getRangeAt(0);
    const words = this.wordsOf(entry, range.startContainer), text = words && drawnText(words);
    if (!words || text === undefined || !words.contains(range.startContainer) || !words.contains(range.endContainer)) return null;
    const start = sourcePosition(range.startContainer, range.startOffset), end = sourcePosition(range.endContainer, range.endOffset, true);
    if (start === null || end === null || end <= start) return null;
    return { start, end, text: copy ? copyDrawnPassage(words, start, end) : text.slice(start, end) };
  }
  // What Return quotes on the lit entry: the words selected in it, else its
  // lit passages; null when neither, and Return replies with nothing quoted.
  // revision: the revision of the message the card's words are, which the
  // quote names, since its words come from the card (docs/message-edit.md).
  chosen(entry) {
    if (!entry) return null;
    const selection = this.doc.getSelection();
    const start = selection?.rangeCount ? selection.getRangeAt(0).startContainer : undefined;
    const words = this.wordsOf(entry, start), revision = words ? drawnRevision(words) : undefined;
    const selected = this.selected(entry);
    if (selected) return { ...selected, revision };
    if (!pointerLight(this.doc)) return null;
    const lit = this.lit;
    if (!lit || lit.entry !== entry || !lit.words.isConnected) return null;
    const text = drawnText(lit.words);
    return text === undefined ? null : { start: lit.start, end: lit.end, text: text.slice(lit.start, lit.end), revision: drawnRevision(lit.words) };
  }
  // What ⌘C copies with no words selected: the lit passages' words, without
  // the whitespace at their end, which is no words (docs/topic-reading.md).
  copied(entry) {
    if (!pointerLight(this.doc)) return null;
    const lit = this.lit;
    if (!entry || !lit || lit.entry !== entry || !lit.words.isConnected) return null;
    if (drawnText(lit.words) === undefined) return null;
    return this.tableLight.copied() ?? copyDrawnPassage(lit.words, lit.start, lit.end).trimEnd();
  }
}
