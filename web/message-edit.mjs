// The card edits rendered words and the Reader edits their Markdown.
// Both fields use one message session and save path (docs/message-edit.md). The
// reply beside it is left as it is. What the field says and which controls
// it offers follow the writing's state (message-edit-writing.mjs):
// - editing: the words, saved in Core as the edit's draft as they are written
//   ("Kept"), and on this device until Core confirms them ("Kept on this
//   device");
// - elsewhere: another device took the edit, "Open on your other device", and
//   Edit here takes it back; Save still saves;
// - saving: the typed words are shown in place while Core confirms the edit;
// - conflict: "This message was edited elsewhere", the saved words, and
//   Save mine or Use saved;
// - uncertain: "Not known whether this was saved: Theseus did not confirm
//   it.", and Try again;
// - busy: "Not saved: Theseus was busy.", and Try again;
// - refused: what Core said, the words kept; Save is off when Core will not
//   take an edit of this message from this person now;
// - empty: Save is off while a message with no images is blank.
// Saved, Cancel, Use saved and words saved unchanged end it (done).
import { afterPaint } from './after-paint.mjs';
import { revealSelection } from './reveal.mjs';
import { RenderedTools, paintRenderedTools } from './message-edit-marks.mjs';
import { renderedInput } from './rendered-input.mjs';
import { WritingInput } from './writing-input.mjs';
import { MentionPick } from './mention-pick.mjs';
import { ENDED } from './message-edit-writing.mjs';
import { listenForFileDrop } from './file-picker.mjs';
import { paintImageRows } from './image-rows.mjs';
import { imageChoices, pasteImages } from './writing-helpers.mjs';
import { drawnText, formatWords, sourcePosition } from './message-format.mjs';

function messageCaret(words, x, y) {
  const doc = words.ownerDocument;
  const caret = doc.caretPositionFromPoint?.(x, y);
  const range = caret ? null : doc.caretRangeFromPoint?.(x, y);
  const node = caret?.offsetNode ?? range?.startContainer;
  const offset = caret?.offset ?? range?.startOffset;
  return node?.nodeType === 3 && words.contains(node) ? { node, offset } : null;
}

export function messageEditPoint(words, x, y) {
  const caret = messageCaret(words, x, y);
  if (!caret) return null;
  const { node, offset } = caret, doc = words.ownerDocument;
  const line = doc.createRange();
  line.selectNodeContents(node);
  if (![...line.getClientRects()].some(rect => rect.width && x >= rect.left - 1 && x <= rect.right + 1 &&
      y >= rect.top && y <= rect.bottom)) return null;
  return { text: drawnText(words), offset: sourcePosition(node, offset, false, false) };
}

// Only the active card owns the gesture. The Reader's reply pane and
// divider are independent of the message being edited.
export function messageEditSurface(field, target) {
  if (!field || field.contains(target)) return false;
  const card = field.closest('.message-card, #reader');
  if (!card || target.closest('.message-card, #reader') !== card) return false;
  if (card.id === 'reader' && !target.closest('.reader-header, #message-edit') &&
      !target.classList.contains('reading-pane')) return false;
  const control = target.closest('a, button, input, select, textarea, label, summary, img, [contenteditable], [tabindex], ' +
    '[role=button], [role=link], [role=menu], [role=listbox], .chip, .card-image, .image-choice, .card-reply-composer');
  // The card itself is a keyboard stop with role=button.
  return !control || control === card;
}

export function focusMessageEdit(field, point = null) {
  const normalized = text => field.applySourceEdit ? text : text.replace(/\r\n?/g, '\n');
  const text = typeof point?.text === 'string' ? normalized(point.text) : null;
  const at = text !== null && Number.isSafeInteger(point.offset) && field.value.startsWith(text)
    ? normalized(point.text.slice(0, point.offset)).length : field.value.length;
  field.focus({ preventScroll: true });
  if (point?.selectWord && text !== null && field.value.startsWith(text)) {
    const words = new Intl.Segmenter(undefined, { granularity: 'word' }).segment(field.value);
    const atCaret = words.containing(at);
    const word = atCaret?.isWordLike ? atCaret : words.containing(at - 1);
    if (word?.isWordLike) {
      field.setSelectionRange(word.index, word.index + word.segment.length);
      return;
    }
  }
  field.setSelectionRange(at, at);
}

export const SAY = {
  draft: 'Editing · kept as a draft',
  saving: 'Saving…',
  conflict: 'This message was edited elsewhere',
  uncertain: 'Not known whether this was saved: Theseus did not confirm it.',
  busy: 'Not saved: Theseus was busy.',
  kept: 'Kept on this device',
  confirmed: 'Kept',
  elsewhere: 'Open on your other device',
};

const recoveryBars = new WeakMap();
export function paintEditRecovery(host, edit, retry, mount = bar => host.append(bar)) {
  const old = recoveryBars.get(host);
  const showingWords = edit?.state === 'saving' || edit?.state === 'saved';
  if (old && edit && old.operationId === edit.operationId && old.state === edit.state && old.bar.isConnected) {
    old.retry = retry;
    return;
  }
  if (!old && !edit) return;
  old?.bar.remove();
  recoveryBars.delete(host);
  host.toggleAttribute('data-edit-recovery-saving', showingWords);
  if (!edit) return;
  const doc = host.ownerDocument ?? globalThis.document;
  const bar = doc.createElement('div');
  const drawing = { bar, operationId: edit.operationId, state: edit.state, retry };
  bar.className = 'message-edit-recovery';
  if (showingWords) {
    const words = doc.createElement('div');
    words.className = 'message-edit-saving-words';
    formatWords(words, edit.body);
    bar.append(words);
  }
  const controls = doc.createElement('div');
  controls.className = 'message-edit-bar';
  const feedback = doc.createElement('div');
  feedback.className = 'message-edit-feedback';
  const status = doc.createElement('span');
  status.className = 'message-edit-status';
  status.dataset.state = showingWords ? 'saving' : 'uncertain';
  status.setAttribute('role', 'status');
  status.textContent = showingWords ? SAY.saving : SAY.uncertain;
  feedback.append(status);
  if (!showingWords) {
    const button = doc.createElement('button');
    button.type = 'button';
    button.className = 'message-edit-retry';
    button.dataset.act = 'retry';
    button.textContent = 'Try again';
    button.addEventListener('click', async event => {
      event.stopPropagation();
      if (button.disabled) return;
      button.disabled = true;
      try { await drawing.retry(button); }
      finally { button.disabled = false; }
    });
    feedback.append(button);
  }
  controls.append(feedback);
  bar.append(controls);
  recoveryBars.set(host, drawing);
  mount(bar);
}



export class MessageEdit {
  // host: the element the mode is drawn in. done(state): it ended, as saved,
  // unchanged, cancelled or discarded.
  constructor({ host, writing, words, cardMembers, nameOf = id => id, cancel = () => writing.cancel(), submit = action => action(), beforeSave = () => {}, previewDrawn, done = () => {}, doc = globalThis.document }) {
    Object.assign(this, { host, writing, nameOf, previewDrawn, done, doc });
    const node = (tag, className, text) => { const el = doc.createElement(tag); if (className) el.className = className; if (text !== undefined) el.textContent = text; return el; };
    const control = (text, act, className = '') => { const el = node('button', className, text); el.type = 'button'; el.dataset.act = act; return el; };
    // Only the card supplies a live roster. Its WritingInput handles keys,
    // while MessageEditWriting remains the sole draft and session owner.
    if (cardMembers) {
      const field = this.field = renderedInput(node('div', 'message-edit-field'), { body: writing.value });
      field.id = 'card-edit-field';
      this.body = node('div', 'message-edit-body');
      this.body.append(field);
      Object.assign(this, new RenderedTools({field, node, control, doc}));
      const input = new WritingInput({ field });
      this.mentions = new MentionPick({ field, members: cardMembers,
        admits: () => !input.readOnly(), insert: text => input.insertText(text) });
      field.addEventListener('keydown', event => {
        if (!event.defaultPrevented && !field.composing) input.writingKey(event);
      });
      // A rendered replacement can leave the caret offscreen. Wait for
      // the feed's resize observers to settle before scrolling the range.
      const reveal = () => {
        if (!doc.defaultView) return;
        this.cancelReveal ??= afterPaint(doc.defaultView, () => {
          this.cancelReveal = null;
          const selection = doc.getSelection();
          if (doc.activeElement !== field || field.composing || !selection?.isCollapsed ||
              !field.contains(selection.focusNode)) return;
          const range = selection.getRangeAt(0);
          let rect = range.getBoundingClientRect();
          if (!rect.height) {
            // A boundary after the last link, rule or fence has no next
            // child. Reveal just the adjacent edge, even for a tall block.
            const { startContainer: parent, startOffset: at } = range;
            const next = parent.childNodes[at];
            const edge = (next ?? parent.lastChild ?? parent).getBoundingClientRect?.();
            if (!edge?.height) return;
            const height = Math.min(edge.height, parseFloat(doc.defaultView.getComputedStyle(field).lineHeight) || 1);
            rect = new doc.defaultView.DOMRect(edge.left, next ? edge.top : edge.bottom - height, edge.width, height);
          }
          return () => revealSelection(field, { selectionRect: rect, margin: 0,
            bottomGap: 8, viewport: doc.defaultView.visualViewport });
        });
      };
      field.addEventListener('input', () => { this.mentions.update(); reveal(); });
      field.addEventListener('select', () => { if (this.mentions.open) this.mentions.update(); reveal(); });
    } else {
      this.field = node('textarea', 'message-edit-field');
      this.field.id = 'message-edit-field';
      this.field.rows = 1;
      this.field.value = writing.value;
    }
    this.field.setAttribute('aria-label', 'Your message');
    if (words && doc.defaultView) {
      const style = doc.defaultView.getComputedStyle(words);
      for (const key of ['fontFamily', 'fontSize', 'fontStyle', 'fontWeight', 'fontStretch', 'fontFeatureSettings',
        'fontKerning', 'lineHeight', 'letterSpacing', 'wordSpacing', 'tabSize', 'textIndent', 'direction']) {
        this.field.style[key] = style[key];
      }
    }
    this.field.addEventListener('input', () => { writing.edit(this.field.value); writing.touch(); });
    // A touch of the field renews Core's hold on the message (message-edit-writing.mjs, touch).
    for (const name of ['keydown', 'focus', 'pointerdown']) this.field.addEventListener(name, () => writing.touch());
    this.askLine = node('div', 'message-edit-asks');
    this.askWords = node('span');
    this.askWords.setAttribute('role', 'status');
    this.askChoice = control("Don't ask", 'toggle-ask');
    this.askChoice.onclick = () => writing.toggleAsk();
    this.askLine.append(this.askWords, this.askChoice);
    this.conflictBox = node('div', 'message-edit-conflict');
    this.conflictBox.setAttribute('role', 'group');
    this.conflictBox.setAttribute('aria-label', SAY.conflict);
    this.savedWords = node('pre', 'message-edit-saved');
    this.mine = control('Save mine', 'mine'); this.useSaved = control('Use saved', 'saved');

    this.mine.onclick = () => submit(timing => { beforeSave(this.field); return writing.resolve(true, timing); });
    this.useSaved.onclick = () => writing.resolve(false);
    this.conflictBox.append(this.savedWords, this.mine, this.useSaved);
    this.status = node('span', 'message-edit-status');
    this.status.setAttribute('role', 'status');
    this.draftDetail = node('span', 'message-edit-draft-detail', '· kept as a draft');
    this.retry = control('Try again', 'retry');
    this.retry.onclick = () => submit(timing => { beforeSave(this.field); return writing.retry(timing); });
    this.here = control('Edit here', 'here', 'quiet');
    this.here.onclick = () => writing.retake();
    this.cancel = control(cardMembers ? 'Cancel' : 'Esc Cancel', 'cancel');
    this.cancel.setAttribute('aria-label', 'Cancel');
    this.cancel.onclick = cancel;
    this.save = control(cardMembers ? 'Done' : '⌘↵ Save', 'save');
    if (cardMembers) this.save.append(node('span', 'message-edit-shortcut', ' ⌘↵'));
    this.save.setAttribute('aria-label', cardMembers ? 'Done' : 'Save the edit');
    if (cardMembers) this.save.setAttribute('aria-keyshortcuts', 'Meta+Enter Control+Enter');
    this.save.onclick = () => submit(timing => { beforeSave(this.field); return writing.save(timing); });
    const feedback = node('div', 'message-edit-feedback');
    feedback.append(this.status, this.here, this.retry);
    const actions = node('div', 'message-edit-actions');
    if (cardMembers) {
      const hint = node('span', 'message-edit-hint');
      hint.append(node('kbd', '', 'esc'), ' cancel');
      actions.append(hint);
    }
    actions.append(this.cancel, this.save);
    this.bar = node('div', 'message-edit-bar');
    this.bar.append(feedback, actions);
    this.savingWords = node('div', cardMembers ? 'message-preview message-edit-saving-words' : 'message-edit-saving-words', '');
    // The pending words are local. They cannot be used as a quote or link.
    this.savingWords.inert = true;
    this.savingWords.hidden = true;
    for (const key of ['fontFamily', 'fontSize', 'lineHeight', 'letterSpacing', 'textIndent', 'direction'])
      this.savingWords.style[key] = this.field.style[key];
    if (writing.images) {
      this.chips = node('div', 'attachments image-strip message-edit-attachments');
      this.field.addEventListener('paste', event => pasteImages(event, files => writing.images.add(files)), true);
      listenForFileDrop(this.field, () => writing.images.current, files => writing.images.add(files));
    }
    host.replaceChildren(this.savingWords, ...(this.tools ? [this.toolbar, this.body] : [this.field]),
      ...(this.chips ? [this.chips] : []), this.askLine, this.conflictBox, this.bar);
    this.ended = false;
    writing.changed = () => this.paint();
    this.paint();
  }
  dispose() {
    this.cancelReveal?.();
    this.marks?.dispose();
    this.mentions?.dispose();
    this.field.dispose?.();
  }
  paint() {
    const w = this.writing, state = w.state;
    if (ENDED.has(state)) { if (!this.ended) { this.ended = true; this.done(state); } return; }
    const preview = state === 'saving' ? w.pending?.args.body ?? w.result?.body : undefined;
    const showingPreview = typeof preview === 'string';
    const resuming = !showingPreview && !this.savingWords.hidden;
    if (showingPreview && this.savingWords.hidden) {
      const focus = this.doc.activeElement;
      this.restoreSaveFocus = focus === this.doc.body || this.host.contains(focus);
    }
    if (showingPreview && drawnText(this.savingWords) !== preview)
      formatWords(this.savingWords, preview, { editablePlain: Boolean(this.tools) });
    this.savingWords.hidden = !showingPreview;
    this.host.toggleAttribute('data-showing-save', showingPreview);
    if (this.chips) this.chips.inert = showingPreview;
    // The field follows the writing when the writing changed without it:
    // words kept from an earlier Edit, read after the cursor was put in the
    // field. While the person types the two are the same, so the caret stays.
    if (this.field.value !== w.value) {
      this.field.value = w.value;
      if (this.doc.activeElement === this.field) this.field.setSelectionRange?.(w.value.length, w.value.length);
    }
    this.field.readOnly = state === 'saving' || w.readOnly || Boolean(w.pending);
    if (this.tools) {
      if (this.field.readOnly) this.mentions.close();
      paintRenderedTools(this.field, this);
    }
    this.paintAsks();
    this.conflictBox.hidden = state !== 'conflict';
    if (state === 'conflict') {
      this.savedWords.textContent = w.conflict?.body ?? 'The saved words could not be read. Use saved shows them.';
      this.useSaved.disabled = !Number.isSafeInteger(w.conflict?.revision);
      this.mine.disabled = this.useSaved.disabled || Boolean(w.images?.block ||
        w.images?.hasImages && !Array.isArray(w.conflict?.attachments));
    }
    const pendingAgain = state === 'uncertain' || state === 'busy' || state === 'failed';
    this.retry.hidden = !pendingAgain;
    this.here.hidden = !w.elsewhere || w.readOnly;
    this.status.classList.toggle('message-edit-conflict-title', state === 'conflict');
    const status = state === 'conflict' ? SAY.conflict : state === 'saving' ? SAY.saving
      : state === 'uncertain' ? SAY.uncertain : state === 'busy' ? SAY.busy
      : state === 'failed' ? `Not saved: ${w.error}` : state === 'refused' ? w.error
      : w.journalError ? `This device could not keep the edit: ${w.journalError}` : w.elsewhere ? SAY.elsewhere
      : w.images?.notice || w.images?.block || (state === 'editing' && w.dirty ? (w.confirmed ? SAY.confirmed : SAY.kept) : SAY.draft);
    const showDraft = status === SAY.draft;
    this.bar.toggleAttribute('data-draft-label', showDraft);
    if (this.tools && (showDraft || status === SAY.confirmed)) {
      const label = 'Editing in place · saved as you type';
      if (this.status.textContent !== label) this.status.textContent = label;
    } else if (showDraft) {
      if (this.status.textContent !== SAY.draft) {
        this.status.textContent = '';
        this.status.replaceChildren('Editing ', this.draftDetail);
      }
    } else {
      if (this.status.textContent !== status) this.status.textContent = status;
    }
    this.status.dataset.state = w.elsewhere && state === 'editing' ? 'elsewhere' : state;
    // Save is the one way to send: off while sending, while the words are
    // blank, in a conflict (its own choices stand in), after a refusal that
    // will not change, and while a send waits for Try again.
    this.save.disabled = state === 'saving' || state === 'conflict' || pendingAgain || w.readOnly || w.empty || w.over;
    if (w.images?.block) this.save.disabled = true;
    if (this.chips && w.images.uploads) this.paintImages();
    this.cancel.disabled = state === 'saving' || w.over;
    this.host.dataset.state = this.status.dataset.state;
    if (showingPreview) this.previewDrawn?.(this.savingWords, preview);
    if (resuming && this.restoreSaveFocus && this.doc.activeElement === this.doc.body) {
      const control = !this.retry.hidden ? this.retry : state === 'conflict' && !this.mine.disabled ? this.mine : this.field;
      control.focus({ preventScroll: true });
    }
  }

  paintAsks() {
    const w = this.writing, agents = w.newAgents;
    this.askLine.hidden = !agents.length;
    if (this.askLine.hidden) return;
    const { whisper, private_to } = w.message;
    this.askChoice.hidden = Boolean(whisper);
    this.askChoice.disabled = this.field.readOnly || w.over;
    const label = w.doNotAsk ? 'Ask' : "Don't ask";
    if (this.askChoice.textContent !== label) this.askChoice.textContent = label;
    const names = agents.map(({ id, name }) => name || this.nameOf(id));
    const shown = names.length > 3 ? names.slice(0, 2) : names;
    const recipient = whisper ? this.nameOf(private_to) : null;
    const key = JSON.stringify([names, recipient, w.doNotAsk]);
    if (key === this.askWords.dataset.paint) return;
    this.askWords.dataset.paint = key;
    const bold = name => { const el = this.doc.createElement('strong'); el.textContent = name; return el; };
    const words = shown.flatMap((name, i) => i === 0 ? [bold(name)]
      : [i === shown.length - 1 && names.length <= 3 ? ' and ' : ', ', bold(name)]);
    if (names.length > 3) words.push(` and ${names.length - 2} more`);
    if (whisper) {
      this.askWords.replaceChildren(...words, " won't see this. A whisper stays between you and ", bold(recipient), '.');
    } else {
      this.askWords.replaceChildren(w.doNotAsk ? "Saving won't ask " : 'Saving also asks ', ...words, '.');
    }
  }

  paintImages() {
    const images = this.writing.images;
    const uploads = images.uploads;
    const choices = imageChoices(uploads, images.current).map(choice => {
      const { name, size } = uploads.find(choice.id).file;
      return { ...choice, file: { name, size }, actions: choice.actions.filter(action => action.method !== 'asDownload') };
    });
    paintImageRows(this.chips, choices, images.current, async (action, choice, control) => {
      if (!images.current) return;
      images.notice = '';
      try {
        await uploads[action.method](choice.id);
        if (action.method === 'remove' && images.current && [this.doc.body, control].includes(this.doc.activeElement))
          this.field.focus({ preventScroll: true });
      } catch (error) { images.notice = error.message; }
      finally {
        if (control.isConnected) control.disabled = !images.current;
        this.paint();
      }
    });
  }
}
