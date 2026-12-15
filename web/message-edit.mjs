// The Reader's edit mode (docs/message-edit.md): in place of the message's
// words, a field holding them, with Save (⌘Return) and Cancel under it. The
// reply beside it is left as it is. What the field says and which controls
// it offers follow the writing's state (message-edit-writing.mjs):
// - editing: the words, saved in Core as the edit's draft as they are written
//   ("Kept"), and on this device until Core confirms them ("Kept on this
//   device");
// - elsewhere: another device took the edit, "Open on your other device", and
//   Edit here takes it back; Save still saves;
// - saving: the field reads only, "Saving…";
// - conflict: "This message was edited elsewhere", the saved words, and
//   Save mine or Use saved;
// - uncertain: "Not known whether this was saved: Theseus did not confirm
//   it.", and Try again;
// - busy: "Not saved: Theseus was busy.", and Try again;
// - refused: what Core said, the words kept; Save is off when Core will not
//   take an edit of this message from this person now;
// - empty: Save is off while a message with no images is blank.
// Saved, Cancel, Use saved and words saved unchanged end it (done).
import { ENDED } from './message-edit-writing.mjs';
import { listenForFileDrop } from './file-picker.mjs';
import { paintImageRows } from './image-rows.mjs';
import { imageChoices, pasteImages } from './writing-helpers.mjs';
import { drawnText, sourcePosition } from './message-format.mjs';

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

export function focusMessageEdit(field, point = null) {
  const normalized = text => text.replace(/\r\n?/g, '\n');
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

export class MessageEdit {
  // host: the element the mode is drawn in. done(state): it ended, as saved,
  // unchanged, cancelled or discarded.
  constructor({ host, writing, words, nameOf = id => id, cancel = () => writing.cancel(), beforeSave = () => {}, done = () => {}, doc = globalThis.document }) {
    Object.assign(this, { host, writing, nameOf, done, doc });
    const node = (tag, className, text) => { const el = doc.createElement(tag); if (className) el.className = className; if (text !== undefined) el.textContent = text; return el; };
    const control = (text, act, className = '') => { const el = node('button', className, text); el.type = 'button'; el.dataset.act = act; return el; };
    this.field = node('textarea', 'message-edit-field');
    this.field.id = 'message-edit-field';
    this.field.rows = 1;
    this.field.setAttribute('aria-label', 'Your message');
    this.field.value = writing.value;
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
    this.mine.title = 'Save your words over the newer revision'; this.useSaved.title = 'Let your words go and keep the saved message';
    this.mine.onclick = () => { beforeSave(this.field); return writing.resolve(true); };
    this.useSaved.onclick = () => writing.resolve(false);
    this.conflictBox.append(this.savedWords, this.mine, this.useSaved);
    this.status = node('span', 'message-edit-status');
    this.status.setAttribute('role', 'status');
    this.draftDetail = node('span', 'message-edit-draft-detail', '· kept as a draft');
    this.retry = control('Try again', 'retry');
    this.retry.onclick = () => { beforeSave(this.field); return writing.retry(); };
    this.here = control('Edit here', 'here', 'quiet');
    this.here.title = 'Take the edit back to this device';
    this.here.onclick = () => writing.retake();
    this.cancel = control('Esc Cancel', 'cancel');
    this.cancel.setAttribute('aria-label', 'Cancel');
    this.cancel.title = 'Cancel the edit: the message stays as it was';
    this.cancel.onclick = cancel;
    this.save = control('⌘↵ Save', 'save');
    this.save.setAttribute('aria-label', 'Save the edit');
    this.save.title = 'Save the edit (⌘ Return)';
    this.save.onclick = () => { beforeSave(this.field); return writing.save(); };
    const feedback = node('div', 'message-edit-feedback');
    feedback.append(this.status, this.here, this.retry);
    const actions = node('div', 'message-edit-actions');
    actions.append(this.cancel, this.save);
    this.bar = node('div', 'message-edit-bar');
    this.bar.append(feedback, actions);
    if (writing.images) {
      this.chips = node('div', 'attachments image-strip message-edit-attachments');
      this.field.addEventListener('paste', event => pasteImages(event, files => writing.images.add(files)));
      listenForFileDrop(this.field, () => writing.images.current, files => writing.images.add(files));
    }
    host.replaceChildren(this.field, ...(this.chips ? [this.chips] : []), this.askLine, this.conflictBox, this.bar);
    this.ended = false;
    writing.changed = () => this.paint();
    this.paint();
  }
  paint() {
    const w = this.writing, state = w.state;
    if (ENDED.has(state)) { if (!this.ended) { this.ended = true; this.done(state); } return; }
    // The field follows the writing when the writing changed without it:
    // words kept from an earlier Edit, read after the cursor was put in the
    // field. While the person types the two are the same, so the caret stays.
    if (this.field.value !== w.value) {
      this.field.value = w.value;
      if (this.doc.activeElement === this.field) this.field.setSelectionRange?.(w.value.length, w.value.length);
    }
    this.field.readOnly = state === 'saving' || w.readOnly || Boolean(w.pending);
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
    if (showDraft) {
      if (this.status.textContent !== SAY.draft) {
        this.status.textContent = '';
        this.status.replaceChildren('Editing ', this.draftDetail);
      }
      this.status.title = SAY.draft;
    } else {
      if (this.status.textContent !== status) this.status.textContent = status;
      this.status.removeAttribute('title');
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
