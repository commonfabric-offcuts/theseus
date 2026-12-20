// The topic's pencil owns these keys, including before a mode button's native
// Return activation. Sending still goes through InlineComposer's normal guards.
import { reach } from './arrow-reach.mjs';

const textField = node => Boolean(node?.closest?.('input, textarea, select, [contenteditable]'));

export function pencilShortcut(event, primary = 'message') {
  if (primary === 'message' && event.code === 'KeyN' && event.metaKey && !event.ctrlKey &&
      !event.shiftKey && !event.altKey && !event.isComposing) return 'message';
  if (!event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return null;
  return { KeyN: 'note-card', KeyD: primary, KeyM: primary, KeyS: 'search', KeyC: 'conversation' }[event.code] ?? null;
}

// Each main pencil field owns a short-lived input-method tail.
// Input capture corrects an exact residue before WritingInput sees its value.
export class PencilInput {
  constructor(composer, { field = composer.field, now = () => performance.now() } = {}) {
    this.composer = composer; this.field = field; this.doc = composer.root.ownerDocument; this.now = now;
    this.listeners = []; this.tail = null; this.resetting = false;
    const on = (node, name, fn) => { node.addEventListener(name, fn, true); this.listeners.push([node, name, fn]); };
    on(this.doc, 'pointerdown', () => this.clear());
    on(this.field, 'keydown', () => this.clear()); // Consumed chords stop at document capture.
    on(this.field, 'blur', () => { if (!this.resetting) this.clear(); });
    on(this.field, 'compositionstart', () => { if (this.eligible()) this.tail.composing = true; else this.clear(); });
    on(this.field, 'compositionend', () => {
      if (this.eligible()) { this.tail.composing = false; this.tail.until = this.now() + 500; } else this.clear();
    });
    on(this.field, 'input', event => this.input(event));
  }
  clear() { this.tail = null; }
  valid(t) {
    const c = this.composer;
    return Boolean(t && !c.disposed && !c.root.hidden && c.root.isConnected && !this.field.readOnly &&
      c.editor === t.editor && c.presentation === t.presentation && c.opening === t.opening);
  }
  current() { return this.valid(this.tail) && (this.resetting || this.doc.activeElement === this.field); }
  eligible() { return this.current() && (this.tail.composing || this.now() <= this.tail.until); }
  take() {
    const c = this.composer, f = this.field;
    if (this.doc.activeElement !== f || f.readOnly || c.disposed || c.root.hidden || !c.root.isConnected) return;
    this.tail = { editor: c.editor, presentation: c.presentation, opening: c.opening, value: f.value,
      start: f.selectionStart, end: f.selectionEnd, direction: f.selectionDirection, until: this.now() + 500, composing: false };
    const saved = this.tail;
    this.resetting = true;
    try {
      f.blur?.();
      if (!this.valid(saved) || ![f, this.doc.body, null].includes(this.doc.activeElement)) { this.clear(); return false; }
      const selection = f.value === saved.value ? saved : { start: f.selectionStart, end: f.selectionEnd, direction: f.selectionDirection };
      f.focus({ preventScroll: true }); f.setSelectionRange(selection.start, selection.end, selection.direction);
      if (!this.valid(saved)) { this.clear(); return false; }
      return true;
    } finally { this.resetting = false; }
  }
  input(event) {
    if (!this.eligible()) { this.clear(); return; }
    const glyph = event.data, f = this.field, t = this.tail;
    if (!['insertCompositionText', 'insertText'].includes(event.inputType) || !['\u02dc', '~', '\u0303', '\u00b5', '\u2202', '\u00df', '\u00e7'].includes(glyph)) { this.clear(); return; }
    const caret = f.selectionStart;
    if (caret !== f.selectionEnd || f.value.slice(caret - 1, caret) !== glyph) { this.clear(); return; }
    const removed = f.value.slice(0, caret - 1) + f.value.slice(caret);
    const replaced = t.value.slice(0, t.start) + glyph + t.value.slice(t.end);
    if (removed !== t.value && !(f.value === replaced && caret === t.start + 1)) { this.clear(); return; }
    f.value = t.value; f.setSelectionRange(t.start, t.end, t.direction);
    if (!t.composing) this.clear();
  }
  dispose() {
    this.clear();
    for (const [node, name, fn] of this.listeners) node.removeEventListener(name, fn, true);
    this.listeners = [];
  }
}

// The main field cycles modes after its own picker has had the key.
export function pencilModeTab(event, composer) {
  if (event.key !== 'Tab' || event.defaultPrevented || event.isComposing || event.keyCode === 229 ||
      event.metaKey || event.ctrlKey || event.altKey || event.target.readOnly || !composer.admits() ||
      composer.$('kind').hidden) return false;
  const kinds = composer.kinds.filter(kind => !composer.$('kind-' + kind).disabled);
  if (kinds.length < 2) return false;
  const mode = composer.mode ?? composer.kind;
  const step = event.shiftKey ? -1 : 1;
  const next = kinds[(kinds.indexOf(mode) + step + kinds.length) % kinds.length];
  if (!event.repeat && !composer.chooseKind(next)) return false;
  event.preventDefault();
  event.stopPropagation();
  return true;
}

export function bindPencilReplyTab(host, composer) {
  // An unselected @everyone closes on Tab without consuming it. Remember
  // the picker before the field handles the key, but only act on bubble.
  const pickerTabs = new WeakSet();
  host.addEventListener('keydown', event => {
    if (event.key === 'Tab' && event.target.getAttribute('aria-expanded') === 'true') pickerTabs.add(event);
  }, true);
  host.addEventListener('keydown', event => {
    if (event.key === 'Tab' && !pickerTabs.has(event) && composer.dossierPencilOpen &&
        composer.mode === 'dossier-reply' && event.target === composer.hostedReplyField)
      pencilModeTab(event, composer);
  });
}

// Called on the main writing field, after its mention and image pickers.
export function pencilWritingKey(event, composer) {
  const { field, mode, kind, root } = composer;
  if (event.target !== field) return false;
  if (event.key === 'Tab') {
    // While the receipt is present, expose its one action before cycling modes.
    const link = composer.routedReceipt?.link;
    if (!link?.isConnected || event.defaultPrevented || event.isComposing || event.keyCode === 229 ||
        event.metaKey || event.ctrlKey || event.altKey) return pencilModeTab(event, composer);
    event.preventDefault();
    event.stopPropagation();
    if (!event.repeat) link.focus({ preventScroll: true });
    return true;
  }
  const up = event.key === 'ArrowUp', down = event.key === 'ArrowDown';
  if (!(up || down) || event.defaultPrevented || event.isComposing || event.keyCode === 229 ||
      event.metaKey || event.ctrlKey || event.altKey || event.shiftKey || field.readOnly || !composer.admits()) return false;
  const caret = field.selectionStart;
  if (caret !== field.selectionEnd) return false;
  if (up && caret === 0) {
    const selected = composer.$('kind-' + (mode ?? kind));
    if (composer.$('kind').hidden || selected.disabled) return false;
    selected.focus();
  } else if (!down || caret !== field.value.length || !reach(field, 'down', { within: root })) {
    return false;
  }
  event.preventDefault();
  event.stopPropagation();
  return true;
}

export function pencilKey(event, composer) {
  const { root, sheet, field } = composer, doc = root.ownerDocument;
  const kind = pencilShortcut(event, composer.outcome ? 'conversation' : 'message');
  const ownedText = node => root.contains(node) && textField(node);
  const consumed = Boolean(kind && (ownedText(event.target) || ownedText(doc.activeElement)));
  const ownsChord = Boolean(kind && (consumed || !(textField(event.target) || textField(doc.activeElement))));
  // Mac Option-N starts as Dead/229; Option-D and Option-M can arrive while
  // that input method is composing. In pencil-owned text, prevent these chords
  // before composition is admitted, including a pop from outside writing.
  // Other editors keep their text input, including ordinary Option chords.
  if (!ownsChord && (kind || event.isComposing || event.keyCode === 229)) return false;
  if (event.defaultPrevented || composer.cardReply ||
      composer.disposed || root.hidden || !root.isConnected) return false;
  let reset, lost = false;
  const cancelInput = () => {
    const input = doc.activeElement === composer.search?.input ? composer.searchInput : composer.pencilInput;
    if (!input || input === reset) return;
    const result = input.take();
    if (result === true) reset = input;
    if (result === false) lost = true;
  };
  const consume = () => { event.preventDefault(); event.stopPropagation(); if (kind) cancelInput(); };
  // A held mode change must not turn a recognized shortcut into typing in
  // this pencil's own fields (including its nested naming dialog).
  if (consumed) consume();
  if (lost) return true;
  if (!composer.admits() ||
      sheet?.classList.contains('notebook-mode') ||
      doc.querySelector('dialog[open]:not(#new-message-sheet):not(.notebook-docked)')) return consumed;
  if (kind) {
    if (composer.pageBusy() || kind === 'note-card' && composer.callbacks.notebook?.mayWrite !== true ||
        kind === 'search' && !composer.search || kind === 'conversation' && !composer.conversation) return consumed;
    if (!consumed) consume();
    if (!event.repeat) {
      // Preserve the existing selection on the ordinary pencil. The single
      // dossier pencil places the caret at the end when it activates a tab.
      const start = field.selectionStart, end = field.selectionEnd, direction = field.selectionDirection, target = composer.noteTarget;
      if (!sheet?.open) { composer.pop(composer.outcome ? kind : undefined); composer.noteTarget = target; }
      if (composer.chooseKind(kind)) {
        if (!composer.pencilOwnsTabFocus) {
          if (kind !== 'search') field.focus({ preventScroll: true });
          field.setSelectionRange(start, end, direction);
        }
        cancelInput();
      }
    }
    return true;
  }
  if (event.target?.closest?.('#inline-post-destination-open')) return false;
  // A floating pencil has one active editor, even with focus on a toolbar
  // control or a tab. Search owns Command-Return for opening a result.
  if (sheet?.open && composer.popped && !composer.agentDay && composer.mode !== 'search' &&
      event.key === 'Enter' && event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey &&
      root.contains(doc.activeElement) && root.contains(event.target)) {
    consume();
    if (!event.repeat) composer.sendFromPencil();
    return true;
  }
  if (composer.mode === 'search' || composer.mode === 'dossier-reply' || event.target === composer.$?.('kind-search')) return false;
  if (composer.dossierPencilOpen && composer.$('kind').contains(event.target)) return false;
  if (composer.$?.('center-dossier-reply')?.contains?.(event.target)) return false;
  if (composer.$?.('conversation-feedback')?.contains?.(event.target) ||
      composer.$?.('sheet-dossier')?.contains?.(event.target)) return false;
  if (event.target?.closest?.('.sheet-close, .taller-field, .pencil-post-destination, .pencil-post-options')) return false;
  if (event.target?.closest?.('.mention-issue button, .agent-send-receipt a[href]') ||
      composer.bar?.mentionMatches && composer.$?.('who-panel')?.contains?.(event.target)) return false;
  const noticeButton = event.target?.closest?.('button');
  if (noticeButton && composer.$?.('notice')?.contains?.(noticeButton)) return false;
  const modePill = node => Boolean(node) && ['message', 'note-card', 'conversation'].some(kind => composer.$?.('kind-' + kind) === node);
  if (event.key !== 'Enter' || event.ctrlKey || event.altKey || event.shiftKey ||
      event.metaKey && !modePill(doc.activeElement) && !modePill(event.target) ||
      !root.contains(doc.activeElement) || !root.contains(event.target) ||
      textField(doc.activeElement) || textField(event.target)) return false;
  consume();
  if (!event.repeat) composer.send();
  return true;
}
