// Notebook display is a surface of the message passage owners, not another
// selection implementation. The page supplies its saved source and eligibility.
import { cardTextValue } from './notebook-card-text.mjs';
import { detailRanges } from './card-details.mjs';
import { FeedPassages } from './feed-passages.mjs';
import { DossierSelectionQuote } from './dossier-selection-quote.mjs';
import { drawnText, drawnRevision, formatNodes, rangeOf, sourcePosition, sourceSpan } from './message-format.mjs';
import { copyText } from './message-menu.mjs';
import { copyKey, onMac } from './writing-input.mjs';

const WORDS = '.notebook-reading-words';
const writing = at => at?.closest?.('input,textarea,select,[contenteditable]');
const element = node => node?.nodeType === 1 ? node : node?.parentElement;

// Locate the selected display in its actual card region, not an earlier
// identical phrase elsewhere on the page. Removed image/detail lines can
// make a display selection noncontiguous; then no source highlight is guessed.
function notebookSourcePositions(body, shown, bounds) {
  let next = bounds.start;
  const positions = [];
  for (const [i, line] of shown.split('\n').entries()) {
    if (i) {
      // Empty display lines also need a real source newline. An omitted image
      // or detail line may stand at next; never attribute its first byte as LF.
      const newline=body.indexOf('\n',next);
      if(newline<next || newline>=bounds.end)return null;
      positions.push(newline);next=newline+1;
    }
    const at = body.indexOf(line, next);
    if (at < next || at + line.length > bounds.end) return null;
    for (let k = 0; k < line.length; k++) positions.push(at + k);
    next = at + line.length;
  }
  return positions;
}
export function notebookSourceSpan(body, shown, excerpt, bounds = { start: 0, end: body.length }) {
  const positions = notebookSourcePositions(body, shown, bounds) ?? [];
  const start = positions[excerpt.start], end = positions[excerpt.end - 1] + 1;
  return Number.isInteger(start) && body.slice(start, end) === excerpt.text ? { start, end } : { start: -1, end: -1 };
}
export function notebookSourceParts(body, shown, excerpt, bounds = { start: 0, end: body.length }) {
  const positions = notebookSourcePositions(body, shown, bounds);
  if (!positions || shown.slice(excerpt.start, excerpt.end) !== excerpt.text) return [];
  const parts = []; let start = excerpt.start;
  for (let at = start; at < excerpt.end; at++) {
    if (body[positions[at]] !== shown[at]) return [];
    if (at + 1 === excerpt.end || positions[at + 1] !== positions[at] + 1) {
      parts.push(body.slice(positions[start], positions[at] + 1)); start = at + 1;
    }
  }
  return parts;
}

const lineBreak = /\r\n|[\n\r\v\f\u001c-\u001e\u0085\u2028\u2029]/gu;

// Wiki anchors count inclusive lines in the saved revision (Python splitlines).
// A fact's own words may paraphrase the passage. Never use today's line numbers
// to supply yesterday's text.
export async function notebookCitation(anchor, current, read) {
  const { ref, revision, line_start: first, line_end: last } = anchor;
  if (![revision, first, last].every(n => Number.isSafeInteger(n) && n > 0) || last < first) return null;
  const matches = source => source?.source_ref?.kind === 'memory' &&
    source.source_ref.id === ref && source.source_ref.revision === revision;
  let saved = current;
  if (!matches(saved)) {
    try { saved = await read('source', { kind: 'memory', id: ref, revision }); }
    catch { return null; }
  }
  if (!matches(saved) || saved.withheld || saved.deleted || !saved.body) return null;
  const body = saved.body;
  let line = 1, start = 0, end = body.length;
  for (const br of body.matchAll(lineBreak)) {
    if (line === last) { end = br.index; break; }
    const next = br.index + br[0].length;
    if (next === body.length) return null; // A terminal break adds no line to splitlines().
    if (++line === first) start = next;
  }
  if (line !== last) return null;
  // Project the raw offsets exactly as the Text editor does. A hidden card
  // identity above the quote must not move the flash onto a different copy.
  const hidden = detailRanges(body);
  function projected(from, to) {
    let text = '';
    for (const range of hidden) {
      if (range.start >= to) break;
      if (range.end <= from) continue;
      text += body.slice(from, range.start);
      from = range.end;
    }
    return cardTextValue(text + body.slice(from, to));
  }
  const text = projected(start, end);
  return text.trim() ? { text, revision, start: projected(0, start).length, page: projected(0, body.length) } : null;
}

// A paragraph can hold several authored lines, and inline marks can split a
// line across several text nodes. Group the drawn words by their mapped source
// line, keeping blank lines between blocks and ignoring visual line wrapping.
function renderedLines(doc, text) {
  // Use the same formatter on both revisions. The live editor substitutes
  // checkbox buttons for task marks and adds caret stops on blank lines.
  const lines = [];
  let start = 0;
  for (const br of text.matchAll(lineBreak)) {
    lines.push({ start, end: br.index, words: '' });
    start = br.index + br[0].length;
  }
  lines.push({ start, end: text.length, words: '' });
  let line = 0;
  function lineAt(at) {
    while (line + 1 < lines.length && at >= lines[line + 1].start) line++;
    return lines[line];
  }
  function visit(node) {
    if (node.tagName === 'TR') {
      // Inline marks can split a cell's words. Only the cell boundaries matter,
      // including cells with no text nodes at all.
      lineAt(sourceSpan(node).start).cells = Array.from(node.childNodes, cell => cell.textContent);
      return;
    }
    if (node.classList?.contains('md-marker')) {
      // In a numbered list, "1. 23" must not match a plain "1.23".
      lineAt(sourceSpan(node).start).marker = node.textContent;
      return;
    }
    if (node.nodeType !== 3) {
      for (const child of node.childNodes) visit(child);
      return;
    }
    let offset = 0;
    for (const part of node.data.split(lineBreak)) {
      if (part) {
        const at = sourcePosition(node, offset, false, false);
        if (at !== null) lineAt(at).words += part;
      }
      offset += part.length + 1; // The Text editor has normalized CRLF to LF.
    }
  }
  for (const node of formatNodes(text, { doc })) visit(node);
  return lines;
}

export function citationRange(field, passage, revision) {
  if (!passage?.text?.trim()) return null;
  const { text, start, page = text } = passage;
  const range = (from, to) => rangeOf(field, from, to, { includeDelimiters: false });
  if (revision === passage.revision && Number.isInteger(start) && field.value.startsWith(text, start))
    return range(start, start + text.length);

  // Render in the saved context so a line inside a fence or list keeps its
  // meaning. After edits a raw match and a formatted copy count as two.
  const doc = field.ownerDocument, from = passage.page === undefined ? 0 : start;
  const cited = renderedLines(doc, page).filter(line => line.start >= from && line.end <= from + text.length);
  if (!cited.some(line => line.cells ? line.cells.some(cell => cell.trim()) : line.words.trim())) return null;
  // Keep rows, list items and plain lines distinct even when the line itself
  // contains JSON. Only the separators are unescaped newlines.
  const join = lines => lines.map(({ cells, marker, words }) =>
    JSON.stringify(cells ?? (marker ? { marker, words } : words))).join('\n');
  const words = join(cited);
  const current = renderedLines(doc, field.value);
  const shown = '\n' + join(current) + '\n', needle = '\n' + words + '\n';
  const at = shown.indexOf(needle);
  if (at < 0 || shown.indexOf(needle, at + 1) !== -1) return null;
  const first = shown.slice(0, at).split('\n').length - 1;
  return range(current[first].start, current[first + cited.length - 1].end);
}

export class NotebookPassages {
  constructor({ doc = document, template, quote }) {
    Object.assign(this, { doc, quote });
    const mac = onMac(doc.defaultView.navigator);
    this.records = new WeakMap(); this.current = null;
    this.passages = new FeedPassages({ host: doc.body, doc,
      entryOf: node => this.entryOf(node), wordsOf: entry => entry,
      highlight: 'notebook-lit-passage', lights: () => this.returns(this.current) });
    this.selection = new DossierSelectionQuote({ host: doc.body, template,
      entryOf: node => this.entryOf(node), selected: entry => this.passages.selected(entry),
      eligible: (id, entry) => this.valid(entry) && this.records.get(entry).source.source_ref.id === id,
      quote: (id, entry, excerpt) => this.open(entry, excerpt),
      surface: { cardOf: entry => entry, wordsOf: entry => entry,
        accepts: entry => this.valid(entry), pillId: 'notebook-quote-selection',
        placePill: (pill, chosen) => {
          const parent = chosen.entry.closest('dialog:modal') ?? doc.body;
          if (pill.parentElement !== parent) parent.append(pill);
        },
        uncovered: () => {
          const modal = doc.querySelector('dialog:modal');
          // Native touch/Tab can collapse the selection when the offered
          // pill takes focus. Its existing held capture still names the page.
          const entry = this.entryOf(doc.getSelection()?.anchorNode) ??
            this.selection?.held?.entry ?? this.selection?.current?.entry;
          return !doc.querySelector('.message-menu-list') && (!modal || Boolean(entry && modal.contains(entry)));
        } } });
    let pointer = null;
    doc.addEventListener('pointerdown', event => {
      pointer = event.pointerType === 'touch' ? null : { x: event.screenX, y: event.screenY };
    }, true);
    doc.addEventListener('pointermove', event => {
      if (event.pointerType === 'touch') return;
      const still = pointer && pointer.x === event.screenX && pointer.y === event.screenY;
      pointer = { x: event.screenX, y: event.screenY };
      if (still || event.buttons) return;
      const entry = this.entryOf(event.target);
      if (!entry || !this.valid(entry)) { this.clear(); return; }
      if (writing(doc.activeElement) || doc.activeElement?.closest?.('.composer,[role=menu]')) { this.clear(); return; }
      this.current = entry;
      // Like a message card, the pointer's reading place owns Return only
      // while no writing or actual control has its focus.
      if (doc.getSelection()?.isCollapsed !== false) entry.focus({ preventScroll: true });
      this.passages.follow(entry); this.passages.point(event, entry);
    });
    doc.addEventListener('keydown', event => {
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || writing(event.target)) return;
      const selected = doc.getSelection(), entry = selected?.isCollapsed === false
        ? this.entryOf(selected.anchorNode) : this.current;
      if (!this.returns(entry)) return;
      const chosen = this.passages.chosen(entry);
      if (event.key === 'Enter' && !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey && chosen) {
        event.preventDefault(); this.open(entry, chosen);
      } else if (copyKey(event, mac) && selected?.isCollapsed !== false) {
        const words = this.passages.copied(entry);
        if (words !== null) {
          event.preventDefault();
          if (words) copyText(words);
        }
      }
    }, true);
    doc.addEventListener('focusin', () => { if (!this.returns(this.current)) this.clear(); });
    this.changes = new doc.defaultView.MutationObserver(() => {
      if (this.current && !this.valid(this.current)) this.clear();
    });
    this.changes.observe(doc.body, { subtree: true, childList: true, attributes: true,
      attributeFilter: ['hidden', 'inert', 'open', 'class'] });
    doc.defaultView.addEventListener('pagehide', () => { this.clear(); this.changes.disconnect(); });
  }
  bind(entry, { source, current, bounds }) {
    if (!entry || drawnText(entry) === undefined || !source?.source_ref?.revision) return;
    const previous = this.records.get(entry), ref = source.source_ref;
    if (previous && previous.source.source_ref.revision !== ref.revision && this.current === entry) this.clear();
    entry.classList.add('notebook-reading-words'); entry.tabIndex = -1;
    entry.dataset.id = ref.id;
    this.records.set(entry, { source, current, bounds, text: drawnText(entry), revision: drawnRevision(entry) });
  }
  entryOf(node) {
    const entry = element(node)?.closest?.(WORDS);
    return entry && this.records.has(entry) ? entry : null;
  }
  valid(entry) {
    const record = entry && this.records.get(entry);
    if (!record || !entry.isConnected || !record.current() || entry.closest('[hidden],[inert],.deck-writing,.deck-asking')) return false;
    const modal = this.doc.querySelector('dialog:modal');
    if (modal && !modal.contains(entry) || this.doc.querySelector('.message-menu-list')) return false;
    const style = this.doc.defaultView.getComputedStyle(entry);
    return style.visibility === 'visible' && style.display !== 'none' && Boolean(entry.getClientRects().length) &&
      record.text === drawnText(entry) && record.revision === drawnRevision(entry);
  }
  returns(entry) {
    if (!this.valid(entry)) return false;
    const at = this.doc.activeElement;
    if (writing(at) || at?.closest?.('button,a[href],[role=button]')) return false;
    return at === this.doc.body || at === entry || at?.matches?.('.deck-card') && at.contains(entry);
  }
  async open(entry, excerpt) {
    if (!this.valid(entry) || !excerpt?.text?.trim()) return;
    const { source, text, bounds } = this.records.get(entry);
    const chosen = { source: structuredClone(source.source_ref), owner_scope: { ...source.owner_scope },
      // The selected display can omit a card's hidden details/image lines.
      // Its exact Markdown excerpt is still from this immutable page revision.
      text: excerpt.text, parts: notebookSourceParts(source.body, text, excerpt, bounds),
      ...notebookSourceSpan(source.body, text, excerpt, bounds) };
    this.clear(); this.selection.clear();
    await this.quote(chosen, entry);
  }
  // The card editor already owns native selection and confirmation. Reuse this
  // saved-source projection and the same final quote owner, without binding a
  // writing control as a display passage or changing its selection/focus.
  async openEditor(entry, {source,text,shown=text,excerpt,bounds}) {
    if(!source?.source_ref?.revision || !excerpt?.text?.trim())return false;
    // The ordinary card serializer may trim words outside the selection.
    // Locate its actual visible card back in the captured field, then invert
    // those positions. Every selected code unit must survive at its original
    // place: never search for a replacement occurrence of the selected phrase.
    const positions=notebookSourcePositions(text,shown,{start:0,end:text.length});
    const start=positions?.indexOf(excerpt.start) ?? -1, end=start+excerpt.text.length;
    if(start<0 || excerpt.end-excerpt.start!==excerpt.text.length ||
        text.slice(excerpt.start,excerpt.end)!==excerpt.text || shown.slice(start,end)!==excerpt.text ||
        positions.slice(start,end).some((at,i)=>at!==excerpt.start+i))return false;
    const mapped={start,end,text:excerpt.text}, parts=notebookSourceParts(source.body,shown,mapped,bounds);
    if(!parts.length || parts.join('')!==excerpt.text)return false;
    const chosen={source:structuredClone(source.source_ref),owner_scope:{...source.owner_scope},
      text:excerpt.text,parts,...notebookSourceSpan(source.body,shown,mapped,bounds)};
    this.clear();this.selection.clear();
    await this.quote(chosen,entry);return true;
  }
  clear() { this.current = null; this.passages.clear(); }
}
