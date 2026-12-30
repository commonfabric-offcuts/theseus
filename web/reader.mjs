import { sendFailureDetail, sendFailureReason } from './send-failure.mjs';
import { actorName } from './actor-names.mjs';
import { delegatePill, delegationLabel, messageWriter } from './message-attribution.mjs';
import { editChangeMark } from './message-changes.mjs';
import { hasDismissOnlyChat, questionOf, questionPill } from './question-state.mjs';
import { paintChoiceRows } from './ask-choice-controls.mjs';
import { detailParts } from './card-details.mjs';
import { paintAnswerLinks } from './message-card-content.mjs';
import { messageUpdateActivity, refreshLine } from './cover-refresh.mjs';
import { messageFoldSwipe } from './message-fold-swipe.mjs';
import { keyAction, holdsWriting, written } from './editor.mjs';
import { showLine } from './lines.mjs';
import { ReaderLayout } from './layout.mjs';
import { composerWidth } from './composer-width.mjs';
import { imageBarrier, currentImages } from './upload-state.mjs';
import { paintAddress, visitingAddressTip } from './people.mjs';
import { appendOutside, paintOutsideWriting } from './outside-agent.mjs';
import { retiredName } from './retired-actors.mjs';
import { timeNode } from './times.mjs';
import { recipientChoices, writingState, pasteImageError, pasteImages, imagesReadyForSend, namedPastedImage, imageChoices, sourceChange, paintSaveTime } from './writing-helpers.mjs';
import { paintImageRows, openImage } from './image-rows.mjs';
import { listenForFileDrop, showFilePickerHint } from './file-picker.mjs';
import { WritingInput, onMac, selectAllKey, copyKey } from './writing-input.mjs';
import { paintChanges } from './page-changes.mjs';
import { closeOnOutsideClick } from './dismiss.mjs';
import { copyDrawnPassage, drawPassages, drawnDisplayRules, drawnText, passageSpans, sourcePosition, rangeOf, needsSourceCopy, inlineNodes } from './message-format.mjs';
import { paintLitField, passageAt } from './feed-passages.mjs';
import { focusMessageEdit } from './message-edit.mjs';
import { pageImages } from './page-image.mjs';
import { replyChoiceContext, paintChoice, clearChoice, chosen, naming, unnamed, sending, choiceOf, canWhisper,
  CHECKING_WHISPER_RECIPIENT, list, whisperDraft } from './whisper-choice.mjs';
import { addressedTo, broadcasts, excludeMention, pickedMention, proseNames } from './at-names.mjs';
import { broadcastChoice, broadcastWriting, wakeAudience, wakeScope } from './dossier-wake.mjs';
import { ImagePick, clipboardHoldsImage, clipboardImage, readInTurn } from './image-pick.mjs';
import { ComposeBar, revealCardReply } from './compose-bar.mjs';
import { revealFieldCaret } from './notebook-caret.mjs';
import { copyText, copySelectedText, COPY_REFUSED, SELECTION_COPY_REFUSED } from './message-menu.mjs';
import { paintWithdrawal } from './question-withdrawal.mjs';
import { paintRemoval } from './message-removal.mjs';
import { revisionOf, wasEdited } from './message-edit-writing.mjs';
import { LightTableRows, rowAnchor } from './light-table-rows.mjs';
import { clearLitField } from './lit-field.mjs';
import { coverSheet, coverKey, coverPreview, coverStatus, coverSummary, payloadPill, structuredCover } from './dossier-cover.mjs';
import { paintReleaseCard, disposeReleaseCard } from './release-card.mjs';
import { pointerLight, observePointerLight } from './pointer-light.mjs';

const STEP_WAITS = 'Another message is still opening. Your writing is kept; images and sending wait until it opens.';
const CLOSING = 'This reply is closing, so the image was not added.';
function waitingImageSend(reader) {
  const send = reader.imageSend;
  return Boolean(send && reader.mode === 'reply' && reader.editor === send.editor &&
    reader.presentation === send.presentation && reader.viewToken === send.token && reader.dialog.open &&
    send.work.unchanged?.() !== false && send.version === writingVersion(send.editor));
}
// Each image association makes one edit. Count all other edits, including
// changing and then restoring the recipients, to invalidate a pending Send.
function writingVersion(editor) { return editor.localVersion - editor.draft.attachments.length; }
const QUOTE_STOPS = 'button,a,input,select,summary,[role="separator"]';
const DESIGNED_PASSAGE = 'reader-designed-passage';
const READER_PASSAGE = 'reader-lit-passage';
const WHOLE_PASSAGE = ':is(.md-list-passage,.md-image,.md-rule,.md-fence,.md-pre,.html-source,.html-block)[data-start]';
// What offers Quote selection: the pill, the ⋯ and +. A press on one moves
// the focus and can let the selection go, so what it would quote is taken as
// it is pressed (Reader.hold); what the ⋯ or + then opens is where it is used.
const QUOTE_OFFERS = '#quote-selection,#reader-menu,#plus-button';
const KEPT = 'Your reply to the last one is kept.';
// A blocked image named where the save status sits, short enough for its one
// line: "Finish IMG_3307.heic first". Send says the whole sentence when pressed.
const BLOCKED = /^Finish or remove the (?:image|file) (.+) before sending\.$/;
const shortBarrier = barrier => { const named = BLOCKED.exec(barrier); return named ? `Finish ${named[1]} first` : barrier; };

const node = (tag, text, className) => {
  const el = document.createElement(tag);
  if (text !== undefined) el.textContent = text;
  if (className) el.className = className;
  return el;
};
const visible = el => el.getClientRects().length && !el.disabled && !el.hidden;
// The design moves standalone links out of the prose. Its visible prose can
// span an omitted source interval even when both selection ends are in it.
function crossesRelocatedLink(words, start, end) {
  const frame = words.closest('.designed-card');
  if (!frame) return false;
  for (const link of frame.querySelectorAll('a.design-story-link')) {
    if (words.contains(link)) continue;
    const from = sourcePosition(link, 0), to = sourcePosition(link, link.childNodes.length, true);
    if (from !== null && to !== null && start < to && from < end) return true;
  }
  return false;
}

// The same message, shown again: its reply sent elsewhere (In), a saved
// version adopted, its access checked. Your place holds through it.
const sameSource = (a, b) => Boolean(a && b && a.kind === b.kind && a.id === b.id);
// What a quote names as its source: a message's quote says which revision of
// its words it was taken from (docs/message-edit.md), 1 for one never edited;
// a Notebook page's source names its revision already.
// Where words a Range covers are on screen, top and bottom: the boxes of the
// characters it holds. A range let go at the very start of the next passage
// holds none of it, and the empty box it gives there is no words.
const wordsBox = range => {
  let top = Infinity, bottom = -Infinity;
  for (const box of range.getClientRects()) if (box.width > 0) { top = Math.min(top, box.top); bottom = Math.max(bottom, box.bottom); }
  if (top <= bottom) return { top, bottom };
  const whole = range.getBoundingClientRect();
  return { top: whole.top, bottom: whole.bottom };
};
// revision: the revision the words quoted come from, when they were taken
// elsewhere than the Reader (a card on the topic page); else the one it shows.
const quoteSource = (source, revision = revisionOf(source)) => (source.source_ref.kind === 'message' ? { ...structuredClone(source.source_ref), revision } : structuredClone(source.source_ref));

// The Reader steps as the eye goes down the topic page (docs/reply-stacks.md):
// ↑ is the message above the one open, Previous, and ↓ the one below, Next,
// down a stack to its newer replies and on to the stack below. The page says
// which those are (its next and previous, in the page's own order); the up and
// down buttons, their words and the ⌘↑/⌘↓ keys all read this one rule.
const NEWEST_ON_TOP = true;
const neighborAt = where => (where === 'above') === NEWEST_ON_TOP ? 'next' : 'previous';
const STEPPING = { above: { glyph: '↑', key: 'ArrowUp' }, below: { glyph: '↓', key: 'ArrowDown' } };

export class Reader {
  constructor(callbacks) {
    this.callbacks = callbacks;
    this.dialog = document.querySelector('#reader');
    this.home = { parent: this.dialog.parentNode, next: this.dialog.nextSibling };
    this.card = null;
    this.field = document.querySelector('#writing-body');
    this.sourceBody = document.querySelector('#source-body');
    this.passageField = null;
    this.sourcePictures = node('div', undefined, 'reader-pictures');
    this.askChoicesHost = document.querySelector('#reader-ask-choices');
    this.mac = onMac();
    this.mode = 'reply';
    this.positions = new Map();
    this.hover = null;
    this.held = null;
    this.pointer = null;
    this.source = null;
    this.sessions = null;
    this.viewToken = 0;
    this.narrow = window.matchMedia('(max-width: 760px)');
    this.narrow.addEventListener('change', () => { this.placeEnd(); if (this.dialog.open) this.applyLayout(); });
    this.bind();
    this.lightSetting = observePointerLight(document, () => this.disarm());
    this.syncWidthPlacement = composerWidth(this.dialog, () => this.layout);
  }
  // Capture the source where the gesture began. A step, close or access change
  // during the gesture cannot fold another source or touch private writing.
  bindSwipe() {
    messageFoldSwipe(this.sourceBody, () => {
      const source = this.source;
      const available = () => this.dialog.open && this.source === source
        && !this.pendingSource && !this.presentation?.sourceUnavailable && !this.presentation?.availabilityUnconfirmed;
      if (!available()) return null;
      const act = () => { if (available()) this.callbacks.foldMessage?.(source); };
      act.drag = this.callbacks.starredFoldDrag?.(source);
      return act;
    }, { strictVertical: false });
  }
  $(id) { return this.dialog.querySelector(`#${id}`); }
  get editor() { return this.sessions?.[this.mode]; }
  admits(editor = this.editor, presentation = this.presentation) { return !this.pendingSource && (this.callbacks.admits?.(presentation, editor) ?? true); }
  // Typing, quoting and naming recipients: these go on while a step waits.
  writes(editor = this.editor, presentation = this.presentation) {
    return !this.dismissOnlyChat && !this.pendingSource && (this.callbacks.writes?.(presentation, editor) ?? this.admits(editor, presentation));
  }

  bind() {
    // Naming someone on a phone: the who panel's named chips and + Someone,
    // then the naming sheet (docs/reader.md).
    this.naming = { opener: this.$('recipient-open'), sheet: this.$('recipient-sheet'), field: this.$('recipient-input'),
      back: [this.$('recipient-back'), this.$('recipient-done')], named: this.$('recipient-named'), add: name => this.addName(name), names: () => this.names() };
    this.$('recipient-everyone').onclick = () => this.addressEveryone();
    this.compose = new ComposeBar({ root: this.$('reader-composer'), field: this.field, notice: this.$('reader-notice'),
      panels: { who: this.$('who-panel'), plus: this.$('plus-panel') }, openers: { who: this.$('who-chip'), plus: this.$('plus-button') },
      // + asks the clipboard as it opens, so its first tile says Paste image when it can.
      taller: this.$('taller-field'), editor: () => this.editor, naming: this.naming, changed: (_state, panel) => {
        if (panel === 'plus') this.checkClipboard();
        if (panel === 'who' && this.sessions?.reply) this.paintRecipients();
        this.paintLine();
      },
      // The reply measuring itself as it is typed in leaves the message where it was (ComposeBar.fit).
      holds: () => { const top = this.sourceBody.scrollTop; return () => this.moveTo(top); } });
    this.$('note-chip').onclick = () => this.switchMode('reply');
    // A mouse's press on Quote keeps the selection; a finger's is not held
    // back, since WebKit then sends no click (what + was pressed on is held).
    this.$('plus-quote').onpointerdown = event => { if (event.pointerType === 'mouse') event.preventDefault(); };
    this.$('plus-quote').onclick = () => { this.compose.close(); this.quote(); };
    // A quote pill shows while words are selected or a passage is pressed lit.
    document.addEventListener('selectionchange', () => {
      if (!this.dialog.open) return;
      this.paintQuote();
      this.callbacks.paintPendingDesign?.(this.source);
    });
    document.addEventListener('copy', event => this.copySelection(event));
    // A tap on the message on a phone puts the keyboard away and folds the
    // reply to its line, its writing kept. A press that selects words, a
    // long-press, a link or a control is not such a tap.
    this.sourceBody.addEventListener('pointerdown', event => { this.pressedBy = event.pointerType; }, true);
    this.sourceBody.addEventListener('click', event => {
      if (this.pressedBy !== 'touch' || event.target.closest?.('a,button') || window.getSelection()?.isCollapsed === false) return;
      this.compose?.fold();
    });
    // The words just quoted keep showing while the message's room
    // changes: the reply growing with the quote, the keyboard coming up, the
    // lines wrapping anew. A scroll of the message the Reader did not make is
    // the person's, however made (a wheel, a finger, the keys, a drag of its
    // scrollbar), and from then the message is theirs to place (scrolled).
    new ResizeObserver(() => {
      if (!this.dialog.open) return;
      this.alignKept();
      this.paintPassageField();
    }).observe(this.sourceBody);
    for (const forget of ['wheel', 'touchmove', 'keydown']) this.sourceBody.addEventListener(forget, () => { this.kept = null; }, { passive: true });
    this.sourceBody.addEventListener('scroll', () => this.scrolled(), { passive: true });
    // ↑ Previous · ↓ Next at the end of the message, where a thumb reaches on a
    // phone (placeEnd); they are the header's arrows, by another way. Their words are
    // drawn by aim.css, so the message's text stays the message's alone.
    this.endLine = node('p', undefined, 'reader-end');
    this.endLine.setAttribute('aria-label', 'Other messages');
    for (const where of ['above', 'below']) {
      const header = this.$(`${neighborAt(where)}-message`), above = where === 'above';
      const end = node('button', undefined, 'end-step'); end.type = 'button';
      end.dataset.words = `${STEPPING[where].glyph} ${above ? 'Previous' : 'Next'}`;
      end.setAttribute('aria-label', above ? 'Previous message' : 'Next message');
      end.onclick = () => header.click();
      new MutationObserver(() => { end.disabled = header.disabled; }).observe(header, { attributes: true, attributeFilter: ['disabled'] });
      this.endLine.append(end);
    }
    this.$('reader-close').onclick = () => this.close();
    this.dialog.addEventListener('cancel', event => { event.preventDefault(); this.escape(); });
    // A click outside closes as × does: the writing, quotes and images are kept.
    closeOnOutsideClick(this.dialog, () => this.close(), window);
    this.$('reader-parent').onclick = () => this.close('parent');
    this.bindDivider();
    this.bindSwipe();
    this.$('toggle-note').onclick = () => this.switchMode();
    // What a press on the pill, the ⋯ or + would quote is taken as it
    // presses (hold), or as its key is pressed: each press takes it afresh.
    this.dialog.addEventListener('pointerdown', event => {
      const offer = event.target.closest?.(QUOTE_OFFERS);
      if (offer) this.hold(offer.id);
    }, true);
    this.dialog.addEventListener('keydown', event => {
      if ((event.key === 'Enter' || event.key === ' ') && event.target.matches?.(QUOTE_OFFERS)) this.hold(event.target.id);
    }, true);
    // A mouse's press on the pill is kept from taking the selection and focus.
    // A finger's cannot be, since WebKit then sends no click, and in Chrome it
    // lets go of the selection before the click: the pill quotes what was held
    // as it was pressed, and stays until the click or the finger slides off.
    const pill = this.$('quote-selection');
    pill.onpointerdown = event => { if (event.pointerType === 'mouse') event.preventDefault(); };
    const letGo = () => { if (this.held?.by === 'quote-selection') this.held = null; this.paintQuote(); };
    pill.addEventListener('pointercancel', letGo);
    pill.addEventListener('pointerleave', event => { if (event.buttons) letGo(); });
    pill.onclick = () => this.quote();
    this.$('send-reply').onclick = () => this.mode === 'note' ? this.saveNote() : this.send(false);
    const acceptsFiles = () => this.mode === 'reply' && this.admits() && !this.writingReadOnly() && !this.editor.imageReservation;
    listenForFileDrop(this.field, acceptsFiles, async files => {
      const editor = this.editor, presentation = this.presentation;
      const uploads = this.callbacks.uploads?.(editor);
      if (!uploads) return;
      try { await uploads.chooseFiles(uploads.reserve(presentation), files); }
      catch (error) { if (this.admits(editor, presentation)) this.notice(error); }
      finally { this.paintStatus(); }
    });
    showFilePickerHint(this.$('plus-panel')?.querySelector('.plus-path-hint'));
    this.$('choose-image').onclick = () => { if (acceptsFiles()) this.chooseFile(); };
    this.$('add-image').onclick = async () => {
      const editor = this.editor, presentation = this.presentation;
      if (!this.admits()) return;
      if (this.pasteReady) {
        const file = await clipboardImage();
        if (!this.admits(editor, presentation) || this.mode !== 'reply') return;
        if (file) await this.addImages([namedPastedImage(file)]);
        else { this.pasteReady = false; this.paintStatus(); }
      }
    };
    this.field.addEventListener('focus', () => this.checkClipboard());
    window.addEventListener('focus', () => { if (this.dialog.open) this.checkClipboard(); });
    this.$('cancel-image').onclick = () => { this.cancelImagePicker(); this.$('choose-image').focus(); };
    this.$('image-file').addEventListener('cancel', () => this.cancelImagePicker());
    this.$('image-file').onchange = async event => {
      const picker = this.imagePicker, files = [...(event.target.files ?? [])]; this.imagePicker = null;
      if (!picker) { if (files.length) this.notice('That file selection expired. Choose it again.'); return; }
      try { await picker.uploads.chooseFiles(picker.token, files); }
      catch (error) { this.notice(error); }
      finally { this.paintStatus(); }
    };
    for (const where of ['above', 'below']) {
      const neighbor = neighborAt(where), button = this.$(`${neighbor}-message`);
      const words = `${where === 'above' ? 'Previous' : 'Next'} message (${where})`;
      button.textContent = STEPPING[where].glyph; button.setAttribute('aria-label', words);
      button.onclick = () => this.stepTo(where);
      this.$('reader-stepping').append(button);
    }
    // A tap on the other destination's chip moves the reply there; the chips
    // then show where it went, or stay put if it could not move.
    this.$('reply-destination').onclick = event => {
      const chip = event.target.closest?.('button[data-destination]');
      if (!chip || chip.getAttribute('aria-pressed') === 'true') return;
      Promise.resolve(this.callbacks.destination(chip.dataset.destination)).finally(() => this.paintDestination());
    };
    // Writing can take the author a reply is offered to, so the choice is redrawn with it.
    // A notice says what last happened; writing on is the next thing, so it goes.
    this.input=new WritingInput({field:this.field,editor:()=>this.editor,admits:()=>this.writes(),
      members:()=>this.members(),mentions:()=>this.mode==='reply',
      broadcast:()=>broadcastChoice(this),
      beforeEdit: () => {
        this.imageSend = null;
        if (!this.hoverWhileWriting() || !this.pointer) this.disarm();
      }, changed: editor => {
        if (!this.quoting) this.notice('');
        this.callbacks.edit(editor); this.paintStatus();
        if (this.mode === 'reply' && this.compose.panel === 'who') this.paintRecipients();
        this.paintChoice(); this.images?.update();
      }});
    this.field.addEventListener('paste', event => this.paste(event));
    // #img lists the topic's recent images under the writing (image-pick.mjs).
    this.images = new ImagePick({ field: this.field, host: this.field,
      admits: () => this.mode === 'reply' && this.writes() && !this.writingReadOnly() && Boolean(this.callbacks.images),
      load: () => this.callbacks.images(this.editor), thumb: item => this.callbacks.imageBytes(item),
      choose: item => this.pickImage(item) });
    this.field.addEventListener('keydown', event => this.images.key(event));
    // Clicking a passage lights it for Return, as moving over it does while
    // Return would quote. Shift-click extends the light, from a dragged
    // selection when there is one, and the browser's own selection is kept
    // from growing beside it, so what lights is what quotes.
    this.sourceBody.addEventListener('pointerdown', event => {
      // A link is only a link: pressing it lights no passage to quote.
      if (event.target.closest?.('a,button,.reader-end')) return;
      if (!event.shiftKey && event.button === 0 && event.target.closest?.('.inline-code-click')) return;
      this.sourceBody.focus({ preventScroll: true });
      if (event.pointerType !== 'touch' && event.button === 0 && this.source) this.light(event.target, event.shiftKey, true, event);
    });
    this.sourceBody.addEventListener('code-copy', () => {
      this.disarm({ keepPointer: true });
    });
    this.sourceBody.addEventListener('mousedown', event => { if (event.shiftKey && event.button === 0 && this.hover) event.preventDefault(); });
    // The message wears its focus ring only when a keyboard user Tabs onto it,
    // not when the Reader puts focus there itself (see aim.css).
    // WebKit can drop the Reader's selected words when Tab moves focus from
    // the article to a control. Keep the range for this one keyboard move.
    let tabSelection = null;
    this.dialog.addEventListener('keydown', event => {
      if (event.key !== 'Tab') return;
      this.tabbing = true;
      const selection = window.getSelection();
      tabSelection = null;
      if (!selection?.rangeCount || selection.isCollapsed) return;
      const range = selection.getRangeAt(0);
      if (this.sourceBody.contains(range.commonAncestorContainer)) {
        const backwards = selection.focusNode === range.startContainer && selection.focusOffset === range.startOffset;
        tabSelection = { range: range.cloneRange(), backwards };
      }
    }, true);
    this.dialog.addEventListener('pointerdown', () => { this.tabbing = false; tabSelection = null; }, true);
    this.sourceBody.addEventListener('focusout', () => this.sourceBody.removeAttribute('data-tabbed'));
    this.dialog.addEventListener('focusin', event => {
      const saved = tabSelection, selection = window.getSelection();
      tabSelection = null;
      if (this.tabbing && saved && !saved.range.collapsed && this.sourceBody.contains(saved.range.commonAncestorContainer) &&
          !event.target.closest('textarea,input,select,[contenteditable]') && selection?.isCollapsed) {
        const range = saved.range;
        if (saved.backwards) selection.setBaseAndExtent(range.endContainer, range.endOffset, range.startContainer, range.startOffset);
        else selection.setBaseAndExtent(range.startContainer, range.startOffset, range.endContainer, range.endOffset);
      }
      if (event.target === this.sourceBody) this.sourceBody.toggleAttribute('data-tabbed', Boolean(this.tabbing));
      this.tabbing = false;
      if (!this.returnQuotes()) this.disarm();
    });
    this.sourceBody.addEventListener('pointermove', event => this.point(event));
    this.sourceBody.addEventListener('pointerleave', () => {
      this.pointer = null;
      if (document.activeElement === this.field && this.hover) this.disarm();
    });
    this.dialog.addEventListener('keydown', event => {
      if (this.card && event.target.closest('dialog') === this.dialog && event.key === 'Escape' && !event.isComposing) {
        // A nonmodal inline reply gets no native dialog cancel event. Let
        // ComposeBar put away its panel first, as in the phone composer.
        this.compose.heard(event);
        if (!event.defaultPrevented) { event.preventDefault(); this.escape(); }
        return;
      }
      this.key(event);
    });
  }

  async paste(event) {
    return pasteImages(event, files => this.addImages(files));
  }

  // An image picked from the #img list: the #img words, which the list has
  // selected, come out as one edit, and the image's verified bytes go in as a
  // pasted image does, a copy of its own in this reply.
  async pickImage(item) {
    const editor = this.editor, presentation = this.presentation;
    this.input.deleteSelection();
    let file = null;
    try {
      const blob = await readInTurn(() => this.callbacks.imageBytes(item), { first: true });
      file = new File([blob], item.attachment.name, { type: blob.type });
    } catch (error) { if (this.editor === editor && this.presentation === presentation) this.notice([`${item.attachment.name}:`, error]); return; }
    if (this.editor === editor && this.presentation === presentation) return this.addImages([file]);
  }

  // Images pasted, picked or read from the clipboard, each through the same
  // admission and byte owner as Add image.
  async addImages(files) {
    this.imageSend = null;
    try {
      const editor = this.editor, presentation = this.presentation;
      const refusal = pasteImageError(editor, this.mode, this.writingReadOnly());
      if (refusal) throw Error(refusal);
      if (!this.admits(editor, presentation)) throw Error(this.callbacks.closing?.(presentation) ? CLOSING : STEP_WAITS);
      const uploads = this.callbacks.uploads?.(editor);
      if (!uploads) throw Error('Images are not available in this reply yet.');
      const choices = files.map(file => {
        try {
          return uploads.choose(uploads.reserve(presentation), file && namedPastedImage(file), { pasted: true });
        } catch (error) { return Promise.reject(error); }
      });
      const errors = (await Promise.allSettled(choices)).filter(result => result.status === 'rejected');
      if (errors.length && this.editor === editor && this.presentation === presentation && this.mode === 'reply' && this.admits(editor, presentation)) {
        this.notice(errors.map(result => result.reason));
      }
    } catch (error) { this.notice(error); }
    finally { this.paintStatus(); }
  }

  // Open the reading pane on the admitted source as its composer loads.
  // The real editor sessions and their controls are installed by show().
  showAdmittedSource(source, { opener, topics, token }) {
    if (this.dialog.open || this.card) return null;
    ++this.viewToken;
    const pending = this.pendingSource = { source, token };
    this.dialog.dataset.editorPending = '';
    this.$('reader-composer').inert = true;
    this.field.readOnly = true;
    this.sessions = null;
    this.presentation = null;
    this.source = source;
    this.opener = opener ?? document.activeElement;
    this.openerRinged = Boolean(this.opener?.matches?.(':focus-visible'));
    if (this.layoutInstance !== source.instance_id) {
      this.layoutInstance = source.instance_id;
      this.layout = new ReaderLayout(this.layoutInstance);
    }
    this.dialog.dataset.layout = this.layoutShape;
    this.$('reader-title').textContent = this.callbacks.dossierName?.(source) || topics[0]?.title || 'Message';
    this.sourceBody.classList.add('message-source');
    this.sourceBody.classList.remove('notebook-reading-source', 'retracted-message');
    this.sourceBody.classList.toggle('whispering', Boolean(source.whisper));
    this.paintTone(source);
    this.callbacks.paintReceipt?.(this.sourceBody, source);
    this.sourcePictures.replaceChildren();
    this.drawSource(source.body ?? '');
    this.dialog.showModal();
    this.callbacks.noticeSurface?.(this.dialog);
    this.moveTo(this.positions.get(this.placeKey()) ?? 0);
    this.sourceBody.focus({ preventScroll: true });
    return () => { if (this.pendingSource === pending) this.finishClose(); };
  }

  clearPendingSource() {
    if (!this.pendingSource) return;
    this.pendingSource = null;
    this.$('reader-composer').inert = false;
    delete this.dialog.dataset.editorPending;
  }

  show(source, sessions, { opener, topics = [], canPrevious = false, canNext = false, presentation, mode = 'reply' } = {}) {
    const page = { left: window.scrollX, top: window.scrollY };
    ++this.viewToken;
    this.presentation = presentation;
    // Moving on to another message from one whose reply holds writing says it
    // is kept. The same message shown again is no move: the composer, its
    // panel, the focus and the place in the message stay as they are.
    const drawn = this.dialog.open && this.pendingSource?.source === source && this.pendingSource.token === presentation?.token;
    const same = this.dialog.open && !this.pendingSource && sameSource(this.source?.source_ref, source.source_ref);
    if (!same) this.callbacks.clearStarredFold?.();
    if (!same || this.layoutInstance !== sessions.reply.context.instanceId) {
      this.temporaryWide = false;
      this.keeperlessReply = null;
      this.compose?.root?.removeAttribute('data-choice-quote');
    }
    const left = this.dialog.open && this.sessions && !same && holdsWriting(this.sessions.reply.draft);
    if (this.source) this.rememberPlace();
    this.source = source;
    this.sessions = sessions;
    // A name typed in To stays with the reply to the message it was typed for.
    this.compose?.writes(this.placeKey());
    if (this.layoutInstance !== sessions.reply.context.instanceId) {
      this.layoutInstance = sessions.reply.context.instanceId;
      this.layout = new ReaderLayout(this.layoutInstance);
    }
    this.mode = mode;
    this.notice('');
    this.$('source-update').hidden = true;
    this.$('source-changes').hidden = true;
    // Whether the opener wore the keys' ring as the Reader opened, to wear it
    // again when the focus goes back (a row of the outline a press or the keys
    // chose, item 462), however the Reader is closed: read at each opening, so
    // the same message opened by the keys and then by the mouse wears none the
    // second time; kept while the Reader steps from message to message.
    const next = opener ?? this.opener ?? document.activeElement;
    if (next !== this.opener || !this.dialog.open) this.openerRinged = Boolean(next?.matches?.(':focus-visible'));
    this.opener = next;
    if (!drawn) this.disarm();
    this.topics = topics;
    // Only a confirmed source can dock in its own visible card. This is the
    // same Reader and DOM, not another editor or a copied phone bar.
    const card = presentation?.replyCard;
    const dock = !presentation?.sourceUnavailable && source.source_ref.kind === 'message' &&
      card?.dataset.id === source.source_ref.id && card.isConnected && card.getClientRects().length ? card : null;
    if (same && this.card && !dock) this.widenInlineReply();
    this.placeReply(dock);
    // The cover's sheet is opened by a press, for the message it was pressed on: any other message, or this one
    // opened again, starts at the cover's one line (paintCover).
    if (!same) this.$('reader-cover').open = false;
    this.paintTitle(source, topics);
    this.paintOrigin(source);
    // Where the reply goes: the topic's name, or, for a message in an ordinary
    // topic, a choice of this topic or the outcome's conversation
    // (outcome-conversation.mjs), whose chips stay, so the one pressed keeps the focus.
    const destination = this.$('reply-destination');
    const here = topics.find(topic => topic.id === sessions.reply.context.topicId) ?? topics[0];
    this.offered = Boolean(this.callbacks.destinations?.(destination, source, sessions.reply.context.topicId));
    if (!this.offered) destination.replaceChildren(node('span', here?.title ?? '', 'destination-title'));
    this.$('reader-parent').disabled = !source.topic_id;
    this.$('reader-stepping').hidden = source.source_ref.kind !== 'message';
    this.$('previous-message').disabled = !canPrevious;
    this.$('next-message').disabled = !canNext;
    this.sourcePictures.replaceChildren();
    if (!drawn) this.drawSource(source.body ?? '');
    this.drawAttachments(this.$('source-attachments'), source.attachments);
    this.clearPendingSource();
    if (drawn) this.placeEnd();
    this.drawEditor();
    this.paintPending();
    const opening = !this.dialog.open;
    if (opening) { if (this.card) this.dialog.show(); else this.dialog.showModal(); }
    if (opening) this.callbacks.noticeSurface?.(this.dialog);
    if (!this.card) void this.callbacks.readDesign?.(this.sourceBody, source, presentation);
    // A message opens to be read: the reply is its one line until written in.
    if (!same) { this.kept = null; this.held = null; this.compose?.fold(); }
    if (left) this.notice(KEPT);
    this.applyLayout({ opening });
    if (!drawn) this.moveTo(this.positions.get(this.placeKey()) ?? 0);
    if (mode === 'note') this.field.focus({ preventScroll: true });
    else if (!same && !drawn && !this.card) this.sourceBody.focus({ preventScroll: true });
    if (this.card) window.scrollTo({ ...page, behavior: 'instant' });
  }

  // Move the one reply surface without changing its sessions, writing,
  // uploads or destination. A nonmodal dialog keeps the existing event and
  // control ownership while its writing sits in the card's face.
  placeReply(card) {
    if (card === this.card) return;
    if (this.naming?.sheet.open) this.naming.sheet.close();
    if (this.dialog.open) this.dialog.close();
    if (this.card) {
      const preview = this.card.querySelector?.(':scope > .message-preview');
      const scroll = preview?.scrollTop ?? 0;
      this.card.removeAttribute('data-card-reply'); this.card.setAttribute('role', 'button');
      this.dialog.removeAttribute('data-card-reply'); this.dialog.removeAttribute('role');
      this.home.parent.insertBefore(this.dialog, this.home.next);
      this.card.style?.removeProperty('--reply-message-height');
      this.card.style?.removeProperty('--reply-card-height');
      if (preview && this.card.dataset.full !== 'shown') { preview.scrollTop = 0; this.card.scrollTop = scroll; }
    }
    this.card = card;
    if (card) {
      const preview = card.querySelector(':scope > .message-preview'), scroll = card.scrollTop;
      if (preview && card.dataset.full !== 'shown') {
        // The outer card must grow to hold the reply, so only its words take
        // the old scrolling room. Measure before docking, excluding the
        // header, padding and cue, and retain the old height for a late read.
        const height = Math.max(1, Math.min(preview.clientHeight, card.clientHeight - (card.scrollHeight - preview.clientHeight)));
        card.style.setProperty('--reply-message-height', `${height}px`);
        card.style.setProperty('--reply-card-height', `${card.getBoundingClientRect().height}px`);
      }
      card.dataset.cardReply = ''; card.setAttribute('role', 'group');
      this.dialog.dataset.cardReply = ''; this.dialog.setAttribute('role', 'region');
      card.append(this.dialog);
      if (preview && card.dataset.full !== 'shown') { card.scrollTop = 0; preview.scrollTop = scroll; }
    }
    this.syncWidthPlacement?.();
  }

  // A feed/access change must never hide the active writing with its card.
  // Keep the same presentation in the full Reader if the card ceases to show.
  keepReplyVisible() {
    if (!this.card || this.card.isConnected && this.dialog.getClientRects().length) return;
    this.expandReply();
  }

  expandReply() {
    if (!this.card) return;
    this.widenInlineReply();
    this.presentation.replyCard = null;
    this.placeReply(null);
    this.dialog.showModal(); this.applyLayout({ opening: true }); this.field.focus({ preventScroll: true });
    this.callbacks.noticeSurface?.(this.dialog);
    void this.callbacks.readDesign?.(this.sourceBody, this.source, this.presentation);
  }

  // Only expanding an inline reply uses its writing to choose temporary room.
  // Measure wrapping at the inline field's width, even while its quiet line is folded.
  widenInlineReply() {
    if (!this.layout || this.narrow.matches || this.layout.mode === 'wide') return;
    if (this.sessions.reply.draft.quotes?.length) { this.temporaryWide = true; return; }
    if (!this.sessions.reply.draft.body) return;
    const field = this.field, style = getComputedStyle(field), line = parseFloat(style.lineHeight);
    const padding = parseFloat(style.paddingTop) + parseFloat(style.paddingBottom);
    if (!(line > 0) || !Number.isFinite(padding)) return;
    const height = field.style.height, whiteSpace = field.style.whiteSpace, scroll = field.scrollTop;
    try {
      field.style.height = '0px'; field.style.whiteSpace = 'pre-wrap';
      if (field.scrollHeight > 4 * line + padding + 1) this.temporaryWide = true;
    } finally { field.style.height = height; field.style.whiteSpace = whiteSpace; field.scrollTop = scroll; }
  }

  // What changed in the Notebook page shown since the revision the reader
  // last read (since), above the page as it now stands.
  showChanges(since, before, after) {
    this.$('source-changes-title').textContent = `What changed since you read revision ${since}`;
    paintChanges(this.$('source-changes-body'), before, after);
    this.$('source-changes').open = false; this.$('source-changes').hidden = false;
  }

  get layoutShape() { return this.card || this.narrow.matches ? 'stacked' : this.temporaryWide ? 'wide' : this.layout.mode; }
  // Wide or Stacked, from the ⋯ menu; a phone is always stacked, so it has no choice.
  get layoutChoice() { return this.narrow.matches || !this.layout ? null : this.layoutShape === 'wide' ? 'Stacked layout' : 'Wide layout'; }
  toggleLayout() {
    this.layout.setMode(this.layoutShape === 'wide' ? 'stacked' : 'wide');
    this.temporaryWide = false;
    this.applyLayout();
  }

  applyLayout({ opening = false } = {}) {
    const place = this.captureVisiblePlace();
    const shape = this.layoutShape, share = this.layout.share('wide');
    this.dialog.dataset.layout = shape;
    this.syncWidthPlacement?.({ opening });
    // In hundredths of the room, so when one pane keeps a floor (aim.css) the other
    // still takes all that is left: shares that sum to under 1fr would leave a gap.
    this.dialog.style.setProperty('--reading-share', `${(1 - share) * 100}fr`);
    this.dialog.style.setProperty('--writing-share', `${share * 100}fr`);
    this.$('reader-divider').setAttribute('aria-valuenow', String(Math.round(share * 100)));
    this.$('reader-divider').setAttribute('aria-valuetext', `${Math.round(share * 100)} percent writing space`);
    this.restoreVisiblePlace(place);
    this.compose?.fit();
  }

  captureVisiblePlace(parts = this.sourceBody.children) {
    const top = this.sourceBody.getBoundingClientRect().top;
    const span = [...parts].find(part => part.getBoundingClientRect().bottom > top);
    return span ? { span, offset: span.getBoundingClientRect().top - top } : null;
  }

  restoreVisiblePlace(place) {
    if (place?.span.isConnected) this.moveTo(this.sourceBody.scrollTop + place.span.getBoundingClientRect().top - this.sourceBody.getBoundingClientRect().top - place.offset);
  }

  bindDivider() {
    const divider = this.$('reader-divider');
    divider.addEventListener('pointerdown', event => {
      if (event.button !== 0 || !this.layout) return;
      event.preventDefault(); divider.focus({ preventScroll: true });
      const main = this.dialog.querySelector('.reader-main').getBoundingClientRect();
      const grip = divider.getBoundingClientRect();
      this.drag = { id: event.pointerId, x: event.clientX, share: this.layout.share('wide'), extent: main.width - grip.width };
      divider.setPointerCapture(event.pointerId);
    });
    divider.addEventListener('pointermove', event => {
      const drag = this.drag;
      if (!drag || drag.id !== event.pointerId || drag.extent <= 0) return;
      const delta = drag.x - event.clientX;
      if (!drag.moved && Math.abs(delta) < 4) return;
      drag.moved = true;
      this.layout.setShare(drag.share + delta / drag.extent, 'wide');
      this.applyLayout();
    });
    const end = event => { if (this.drag?.id === event.pointerId) this.drag = null; };
    divider.addEventListener('pointerup', end);
    divider.addEventListener('pointercancel', end);
    divider.addEventListener('lostpointercapture', end);
    divider.addEventListener('dblclick', () => { this.layout.resetShare('wide'); this.applyLayout(); });
    divider.addEventListener('keydown', event => {
      const arrows = ['ArrowLeft', 'ArrowRight'];
      if (!arrows.includes(event.key) || event.metaKey || event.ctrlKey || event.altKey) return;
      event.preventDefault(); event.stopPropagation();
      const direction = event.key === arrows[0] ? 1 : -1;
      this.layout.setShare(this.layout.share('wide') + direction * (event.shiftKey ? .1 : .02), 'wide');
      this.applyLayout();
    });
  }

  // The source as passages, its Markdown shown as written to be read (message-format.mjs). A Notebook page's image
  // lines show their images, read through the page (page-image.mjs, docs/decks.md "Images in a card"). A message's
  // words its agent author changed after this person read them show struck through where they stood (item 614).
  drawSource(body) {
    if (this.hover) this.disarm();
    const source = this.source, page = source?.source_ref?.kind === 'memory' && this.callbacks.pageImage;
    const editablePlain = Boolean(this.callbacks.editableSource?.(source));
    const drawnEdit = source?.source_ref?.kind === 'message' ? revisionOf(source) : null;
    this.sourceBody.classList.toggle('edit-own-source', editablePlain);
    drawPassages(this.sourceBody, body, document, { editablePlain, replyBasis: source?.source_ref?.kind === 'message' ? source.reply_basis : undefined, agentReply: source?.author_kind === 'agent' && Boolean(source?.reply_to), copyFences: true, struck: source?.source_ref?.kind === 'message' ? source.struck : null,
      showChanges: source?.source_ref?.kind !== 'message' || (this.callbacks.messageChanges?.()?.shown(source.source_ref.id, revisionOf(source)) ?? true),
      notebook: source?.source_ref?.kind === 'memory',
      broadcastWords: source?.source_ref?.kind === 'message' && !source.whisper && !source.outside,
      displayRules: source?.source_ref?.kind === 'message' ? this.callbacks.displayRules?.() ?? [] : [],
      images: page ? pageImages(source, attachment => this.callbacks.pageImage(attachment, source.source_ref),
        (figure, attachment) => this.callbacks.notebookPictureMenu?.(figure, attachment, source,
          () => figure.isConnected && this.source === source && this.dialog.open &&
            !this.presentation?.sourceUnavailable && !this.presentation?.availabilityUnconfirmed,
          failure => this.notice(failure))) : null,
      afterDraw: () => {
        this.callbacks.paintDesign?.(this.sourceBody, source);
        this.placeEnd();
        if (drawnEdit) this.callbacks.editDrawn?.(source, drawnEdit);
      } });
    paintReleaseCard(this.sourceBody, source, { mount: node => {
      const parent = this.sourceBody.parentElement ?? this.sourceBody.parentNode;
      if (parent) parent.insertBefore(node, this.sourceBody);
    } });
  }

  // The end line is there only on a phone, where the header's arrows are out
  // of a thumb's reach; elsewhere the message's passages are all it holds.
  placeEnd() {
    const pictures = this.sourcePictures;
    if (pictures?.childElementCount) {
      const host = this.editing ? this.$('message-edit') : this.sourceBody;
      if (pictures.parentElement !== host) {
        host.insertBefore(pictures, host.querySelector(':scope > .message-edit-bar'));
      }
    } else pictures?.remove();
    if (!this.editing && !this.pendingSource && this.narrow.matches && this.source?.source_ref?.kind === 'message') this.sourceBody.append(this.endLine);
    else this.endLine?.remove();
  }

  point(event) {
    if (event.pointerType === 'touch' || event.buttons || !this.source) return;
    const writing = this.hoverWhileWriting();
    if (event.target.closest?.('a,button')) {
      if (writing && this.hover) this.disarm();
      return;
    }
    // Nothing lights to promise a quote that Return would not make.
    if (!writing && !this.returnQuotes()) return;
    const current = { x: event.clientX, y: event.clientY };
    if (this.pointer && Math.hypot(current.x - this.pointer.x, current.y - this.pointer.y) < 2) return;
    this.pointer = current;
    this.light(event.target, event.shiftKey, false, event);
  }

  hoverWhileWriting(at = document.activeElement) {
    return at === this.field && !this.card && this.mode === 'reply' && !this.editing &&
      !this.presentation?.sourceUnavailable && !this.presentation?.availabilityUnconfirmed && !this.writingReadOnly();
  }

  // Outside the writing, Return quotes except on controls. Inside the
  // writing, only a fresh hover arms Return.
  returnQuotes(at = document.activeElement) {
    return !!at && this.dialog.contains(at) && at !== this.field && !at.closest(QUOTE_STOPS);
  }

  light(target, extend, pressed = false, point = null) {
    if (!pointerLight(this.sourceBody?.ownerDocument ?? globalThis.document)) { this.disarm(); return; }
    const designWords = target.closest('[data-designed-words]');
    const words = designWords ?? this.sourceBody;
    const whole = !designWords && target.closest(point ? WHOLE_PASSAGE : '[data-start]');
    // The Reader draws its passages as direct children, including all their
    // source boundaries. Check the caret's passage and its neighbours.
    const spansAt = designWords ? undefined : node => {
      let part = node.parentElement;
      while (part && part.parentElement !== words) part = part.parentElement;
      return [part?.previousElementSibling, part, part?.nextElementSibling]
        .filter(part => part?.hasAttribute('data-start'))
        .map(part => ({ start: Number(part.dataset.start), end: Number(part.dataset.end) }));
    };
    const hit = !whole && point && passageAt(words, words.ownerDocument, point.clientX, point.clientY, target, spansAt);
    const bounds = whole && words.contains(whole)
      ? { start: Number(whole.dataset.start), end: Number(whole.dataset.end) } : hit?.span;
    if (!bounds) {
      if (this.hover && this.hoverWhileWriting()) this.disarm();
      return;
    }
    if (extend) this.adoptSelection(designWords);
    const before = this.hover, previous = extend && before?.designWords === designWords ? before : null;
    const anchor = previous?.anchor ?? bounds;
    const start = Math.min(anchor.start, bounds.start), end = Math.max(anchor.end, bounds.end);
    pressed ||= Boolean(previous?.pressed);
    if (before?.range && before.designWords === designWords && before.start === start && before.end === end &&
        before.anchor.start === anchor.start && before.anchor.end === anchor.end && before.pressed === pressed) return;
    if (designWords && crossesRelocatedLink(designWords, start, end)) {
      this.disarm();
      return;
    }
    const win = words.ownerDocument?.defaultView, highlights = win?.CSS?.highlights;
    const lineField = Boolean(highlights && typeof win.Highlight === 'function');
    let range = null;
    if (lineField) range = hit && start === bounds.start && end === bounds.end ? hit.range : rangeOf(words, start, end);
    this.hover = { anchor, designWords, start, end, pressed, range };
    this.tableLight ??= new LightTableRows();
    this.tableLight.paint(words, this.hover);
    for (const part of this.sourceBody.children) {
      const within = Number(part.dataset.start) < end && Number(part.dataset.end) > start;
      part.classList.toggle('hover-quote', within && !part.matches('.md-table-wrap') && !this.tableLight.whole);
    }
    this.sourceBody.classList?.toggle('reader-line-field', lineField);
    const name = designWords ? DESIGNED_PASSAGE : READER_PASSAGE;
    highlights?.delete(designWords ? READER_PASSAGE : DESIGNED_PASSAGE);
    if (range) highlights.set(name, new win.Highlight(range));
    else highlights?.delete(name);
    this.paintPassageField();
    this.paintQuote();
  }

  paintPassageField() {
    clearLitField(this.passageField, this.sourceBody.ownerDocument, READER_PASSAGE, DESIGNED_PASSAGE);
    this.passageField = null;
    const lit = this.hover;
    if (!lit?.range || this.tableLight?.whole || !this.sourceBody.classList.contains('reader-line-field')) return;
    const words = lit.designWords ?? this.sourceBody, name = lit.designWords ? DESIGNED_PASSAGE : READER_PASSAGE;
    this.passageField = paintLitField(lit.range, words, name);
  }

  // Something to quote: words selected in the message, or a passage pressed
  // lit. A passage lit only by the pointer passing over it shows no pill;
  // Return still quotes it.
  get chosen() {
    const p = this.presentation;
    if (!this.source || p?.sourceUnavailable || p?.availabilityUnconfirmed) return false;
    if (this.card) return Boolean(this.callbacks.cardSelection?.(this.card));
    const selection = window.getSelection();
    if (selection?.rangeCount && !selection.isCollapsed &&
        this.sourceBody.contains(selection.getRangeAt(0).commonAncestorContainer)) return Boolean(this.selectedRange());
    return Boolean(this.hover?.pressed);
  }
  // Quote selection, in the ⋯ and in +: what is chosen now, or what was
  // chosen as the ⋯ or + was pressed.
  get quotable() { return !this.dismissOnlyChat && (this.chosen || Boolean(this.held && this.source)); }
  // Takes what a press on an offer of Quote (by: its id) would quote, before
  // the press moves the focus or lets the selection go; nothing when nothing is chosen.
  hold(by) {
    const cardWords = this.card && this.chosen ? this.callbacks.cardSelection?.(this.card) : null;
    this.held = cardWords ? { excerpt: cardWords.text, revision: cardWords.revision, by }
      : this.chosen ? { excerpt: this.selectedPassage(), range:this.selectedRange(), place: this.quotedPlace(), by } : null;
    this.paintQuote();
  }
  paintQuote() {
    if (!this.compose) return;
    this.$('quote-selection').hidden = this.dismissOnlyChat || (!this.chosen && this.held?.by !== 'quote-selection');
    this.$('plus-quote').disabled = !this.quotable;
  }

  // A light extended after a drag grows from what was dragged: the passages
  // the browser's selection touches become its anchor, and the selection gives
  // way to it, since Return would otherwise quote the selection instead.
  adoptSelection(designWords) {
    const selection = window.getSelection();
    if (!selection?.rangeCount || selection.isCollapsed) return;
    const range = selection.getRangeAt(0);
    const from = this.sourceOffset(range.startContainer, range.startOffset), to = this.sourceOffset(range.endContainer, range.endOffset, true);
    if (from === null || to === null) return;
    const words = designWords ?? this.sourceBody;
    if (!words.contains(range.startContainer) || !words.contains(range.endContainer)) return;
    const spans = designWords ? passageSpans(drawnText(words), words.ownerDocument, drawnDisplayRules(words)) :
      [...words.children].map(part => ({ start: Number(part.dataset.start), end: Number(part.dataset.end) }));
    const parts = spans.filter(part => part.start < to && part.end > from);
    if (!parts.length) return;
    const anchor = rowAnchor(words, { start: from, end: to }, { start: parts[0].start, end: parts.at(-1).end });
    this.hover = { anchor, designWords, ...anchor };
    selection.removeAllRanges();
  }

  // Where a selection boundary falls in the source text; null outside the
  // source. Each node the passages drew knows the characters of the source it
  // shows (message-format.mjs, sourcePosition), so a selection over formatted
  // words, a list or a table quotes the author's own Markdown for it, a mark
  // it covers whole among it. A link showing other words than the source's
  // (a topic's name, a [named](link)) is taken whole: from its start, or to
  // its end when end is set.
  sourceOffset(container, offset, end = false) {
    if (container === this.sourceBody) return Number(this.sourceBody.children[offset]?.dataset.start ?? this.source.body.length);
    let span = container.nodeType === Node.ELEMENT_NODE ? container : container.parentElement;
    while (span && span.parentElement !== this.sourceBody) span = span.parentElement;
    if (!span) return null;
    const mapped = sourcePosition(container, offset, end);
    if (span.classList?.contains('designed-card')) return mapped;
    return mapped ?? Number(end ? span.dataset.end : span.dataset.start);
  }

  disarm({ keepPointer = false } = {}) {
    this.hover = null;
    if (!keepPointer) this.pointer = null;
    clearLitField(this.passageField, this.sourceBody.ownerDocument, READER_PASSAGE, DESIGNED_PASSAGE);
    this.passageField = null;
    globalThis.CSS?.highlights?.delete(READER_PASSAGE);
    globalThis.CSS?.highlights?.delete(DESIGNED_PASSAGE);
    for (const span of this.sourceBody.querySelectorAll('.hover-quote')) span.classList.remove('hover-quote');
    this.tableLight?.clear();
    this.paintQuote();
  }

  // Quoting keeps your place: what showed of the words quoted stays where it
  // was on screen, so what is answered shows while it is answered. Only where
  // the reply or the keyboard comes to cover it does the message move, the
  // least that shows it just above them (as much of it as the room holds);
  // words quoted from out of sight come into sight the same least way. Kept
  // so as the message's room changes, until the person scrolls the message.
  keepAbove(place) { this.kept = place ?? null; this.alignKept(); }
  // The message moved by the Reader itself; what it was moved to is known, so
  // the scroll it makes is not taken for the person's (scrolled).
  moveTo(top) { this.sourceBody.scrollTop = top; this.lastTop = this.sourceBody.scrollTop; }
  // A scroll the Reader did not make is the person's, and lets go of the
  // words kept in sight. The browser's own pull of a message scrolled to its
  // end, as its room grows there (the reply growing shorter), is not one.
  scrolled() {
    const body = this.sourceBody, now = body.scrollTop, before = this.lastTop;
    this.lastTop = now;
    if (now === before || now < before && now >= body.scrollHeight - body.clientHeight - 1) return;
    this.kept = null;
    if (this.hover && this.hoverWhileWriting()) this.disarm({ keepPointer: true });
  }
  room() {
    const box = this.sourceBody.getBoundingClientRect(), style = getComputedStyle(this.sourceBody);
    return { top: box.top + parseFloat(style.paddingTop), bottom: box.bottom - parseFloat(style.paddingBottom) };
  }
  alignKept() {
    if (!this.kept?.passage.isConnected) { this.kept = null; return; }
    // Lines wrapped anew (a phone turned, Wide and Stacked changed) put the
    // words elsewhere in their passage: they are measured again, whole.
    const width = this.sourceBody.clientWidth;
    if (width !== this.kept.width) {
      const words = this.kept.words(), at = this.kept.passage.getBoundingClientRect().top;
      Object.assign(this.kept, { top: words.top - at, bottom: words.bottom - at, width });
    }
    const room = this.room(), at = this.kept.passage.getBoundingClientRect().top, top = at + this.kept.top, bottom = at + this.kept.bottom;
    if (bottom > room.bottom && top > room.top) this.moveTo(this.sourceBody.scrollTop + Math.min(bottom - room.bottom, top - room.top));
    else if (top < room.top && bottom < room.bottom) this.moveTo(this.sourceBody.scrollTop + Math.max(top - room.top, bottom - room.bottom));
  }

  // This feature's selected Copy uses Return's existing endpoint projection.
  copySelection(event) {
    if (event.defaultPrevented || !this.dialog.open || this.source?.source_ref?.kind !== 'message' ||
        this.editing || this.presentation?.sourceUnavailable || this.presentation?.availabilityUnconfirmed ||
        document.activeElement?.closest('input,textarea,select,[contenteditable]')) return;
    const selection = window.getSelection();
    if (!selection?.rangeCount || selection.isCollapsed) return;
    const range = selection.getRangeAt(0);
    if (!this.sourceBody.contains(range.startContainer) || !this.sourceBody.contains(range.endContainer)) return;
    if (!this.sourceBody.dataset?.designed && !needsSourceCopy(this.sourceBody, range)) return;
    // Use the selected source range without trimming. Native Copy keeps its selection.
    const excerpt = this.copiedPassage();
    if (excerpt !== null) {
      if (!copySelectedText(event, excerpt)) this.notice(SELECTION_COPY_REFUSED);
    } else if (this.designFrameIn(range)) {
      event.preventDefault();
    }
  }

  designFrameIn(range) {
    if (!this.sourceBody.dataset?.designed) return null;
    const frame = this.sourceBody.querySelector(':scope > .designed-card');
    return frame && range.intersectsNode(frame) ? frame : null;
  }

  copiedPassage() {
    if (!this.source) return null;
    if (this.card) return this.callbacks.cardCopySelection?.(this.card) ?? null;
    const range = this.selectedRange();
    return range ? copyDrawnPassage(this.sourceBody, range.start, range.end) : null;
  }

  // The source's own words a selection covers, never what the page shows for
  // them: a link showing a topic's name is quoted as the words it stands for.
  selectedPassage(hoverOnly = false) {
    if (this.card) return this.callbacks.cardSelection?.(this.card)?.text ?? '';
    const range=this.selectedRange(hoverOnly);return range?this.source.body.slice(range.start,range.end):'';
  }
  selectedRange(hoverOnly = false) {
    const selection = hoverOnly ? null : window.getSelection();
    if (selection?.rangeCount && !selection.isCollapsed) {
      const range = selection.getRangeAt(0);
      if (this.sourceBody.contains(range.startContainer) && this.sourceBody.contains(range.endContainer)) {
        const frame = this.designFrameIn(range);
        let words;
        if (frame) {
          // A relocated link can be displayed after prose that follows it in
          // the source. Map one authored surface at a time, as the feed does.
          const start = range.startContainer;
          words = (start.nodeType === Node.ELEMENT_NODE ? start : start.parentElement)?.closest('[data-designed-words]');
          if (!words || !frame.contains(words) || !words.contains(range.endContainer)) return null;
        }
        const from = this.sourceOffset(range.startContainer, range.startOffset), to = this.sourceOffset(range.endContainer, range.endOffset, true);
        if (!Number.isInteger(from) || !Number.isInteger(to) || to <= from ||
            (words && crossesRelocatedLink(words, from, to))) return null;
        return { start: from, end: to };
      }
    }
    if (!pointerLight(this.sourceBody?.ownerDocument ?? globalThis.document) || !this.hover) return null;
    const { designWords, start, end } = this.hover;
    return !designWords || (this.sourceBody.contains(designWords) && designWords.getClientRects().length) ? { start, end } : null;
  }
  passageParts(excerpt, range=this.selectedRange()) {
    if(this.source?.source_ref.kind!=='memory')return [excerpt];
    const body=this.source.body;
    const start=range&&body.slice(range.start,range.end)===excerpt?range.start:body.indexOf(excerpt);
    return start<0?[]:detailParts(body,start,start+excerpt.length);
  }

  // given: words chosen on the message's card (quoteFrom), quoted as they are,
  // and named as of revision, the revision of the message the card shows.
  quote(given = '', revision = undefined, { atCaret = false } = {}) {
    if (this.dismissOnlyChat) return;
    if (this.presentation?.sourceUnavailable || this.presentation?.availabilityUnconfirmed) { this.notice('Source availability needs to be checked before quoting.'); return; }
    const held = this.held; this.held = null;
    const cardWords = this.card ? this.callbacks.cardSelection?.(this.card) : null;
    const excerpt = given || this.selectedPassage(atCaret) || (!atCaret && held?.excerpt);
    if (!excerpt || !this.sessions) return;
    const place = this.quotedPlace(atCaret) ?? held?.place;
    // A quote is writing on, so the last notice goes as it starts; what the
    // quote itself does (leaving a note cancels a step that waits) is said
    // after, and its own writing does not take that away.
    this.notice('');
    this.quoting = true;
    try {
      const range = given ? null : this.selectedRange(atCaret) ?? held?.range;
      this.quoteInto(this.passageParts(excerpt, range), place, given ? revision : cardWords?.revision ?? held?.revision, { atCaret });
    } finally { this.quoting = false; }
  }

  quoteInto(excerpt, place, revision = undefined, { cite = true, question = false, atCaret = false } = {}) {
    if (this.mode === 'note') this.switchMode('reply');
    const editor = this.sessions.reply;
    if (!this.writes(editor)) return;
    if (editor.adopting) { this.notice('Review saved image copies before changing this reply.'); return; }
    const start = atCaret ? this.field.selectionStart : this.field.value.length;
    const replacedEnd = atCaret ? this.field.selectionEnd : start;
    const before = atCaret ? this.field.value.slice(0, start) : editor.draft.body;
    const after = this.field.value.slice(replacedEnd);
    // Quoting on a laptop opens room to reply; a phone has only its stacked layout.
    if (!this.card && !this.narrow.matches && this.layout.mode !== 'wide' && !this.temporaryWide) {
      this.temporaryWide = true; this.applyLayout();
    }
    const prefix = !before || before.endsWith('\n\n') ? '' : before.endsWith('\n') ? '\n' : '\n\n';
    const suffix = after.startsWith('\n\n') ? '' : after.startsWith('\n') ? '\n' : '\n\n';
    const excerpts = Array.isArray(excerpt) ? excerpt : [excerpt];
    if (!excerpts.length) return;
    const quoted = excerpts.join('').split('\n').map(line => `> ${line}`).join('\n');
    // The quote is writing like any other, so it goes through the editor's
    // edit, which brings in the author a reply is offered to.
    const showQuestion = question && this.narrow.matches && !editor.draft.body;
    if (cite) editor.edit({ quotes: [...editor.draft.quotes, ...excerpts.map(excerpt => ({ source: quoteSource(this.source, revision), excerpt }))] });
    // The message's selection is let go before the field takes focus: once
    // the field is focused the document's selection is its caret, and
    // clearing it then leaves no caret drawn until the window is refocused.
    window.getSelection()?.removeAllRanges();
    this.field.focus({ preventScroll: true });
    this.field.setSelectionRange(start, replacedEnd);
    this.insertText(prefix + quoted + suffix);
    if (question) this.compose?.root?.setAttribute('data-choice-quote', '');
    // The cursor sits after the quote and its blank line, ready to type, and
    // the field shows it however tall the writing has grown: an engine may
    // leave the caret drawn before a trailing newline, or short of the
    // field's bottom padding.
    const end = Math.min(start + prefix.length + quoted.length + 2, this.field.value.length);
    this.compose?.fit();
    this.field.setSelectionRange(end, end);
    if (atCaret && after) {
      editor.draft.caret = this.caret();
      revealFieldCaret(this.field);
    } else {
      this.field.scrollTop = this.field.scrollHeight;
    }
    if (showQuestion) this.field.scrollTop = 0;
    // The browser can report the same pointer again as the reply lays out.
    this.disarm({ keepPointer: atCaret });
    this.keepAbove(place);
  }

  // Words chosen on the message's card in the topic (message-menu.mjs): a
  // passage lit there, or words selected, {start, end, text, revision}. Return
  // there quotes them as Return here would, the same words, kept in sight as
  // any quote is; false when the Reader shows another message. The quote names
  // the revision the card shows, whose words they are, though the Reader may
  // have read a newer one; there, the words at those places are others, and
  // nothing is selected for them.
  quoteFrom(ref, { start, end, text, revision }) {
    const at = this.source?.source_ref;
    if (!this.sessions || at?.kind !== ref.kind || at.id !== ref.id || !text) return false;
    const same = this.source.body?.slice(start, end) === text;
    const range = same ? rangeOf(this.sourceBody, start, end) : null, selection = window.getSelection();
    selection?.removeAllRanges();
    if (range) selection?.addRange(range);
    this.quote(text, revision);
    return true;
  }

  quoteChoiceQuestion(id, text, keeper) {
    if (this.presentation?.sourceUnavailable || this.presentation?.availabilityUnconfirmed) return;
    if (!this.reply({ kind: 'message', id })) return;
    // A Wiki may change keepers while its previous Ask is still open.
    // Offer the current keeper on an empty reply. Preserve saved recipients.
    const editor = this.sessions.reply;
    const offer = keeper !== undefined && !holdsWriting(editor.draft);
    if (offer) editor.offerAddressees(keeper ? [keeper] : []);
    // Question metadata can use different words from the Ask's message body.
    // Keep those exact words in the anchored reply without claiming a passage
    // that the message never contained.
    this.quoteInto(text, null, undefined, { cite: Boolean(this.source.body?.includes(text)), question: true });
    if (offer && !keeper) {
      this.keeperlessReply = editor.draft;
      this.paintChoice();
    }
  }

  async sendCoverChoices(ref, body, submission) {
    if (!this.reply(ref)) return;
    const editor = this.sessions.reply;
    if (!this.admits(editor) || editor.context.topicId !== this.source.topic_id) return;
    if (submission) {
      const item = editor.submissions.find(each => each.id === submission && !each.detached);
      if (!item) return;
      if (['preparing', 'prepared'].includes(item.status)) await this.callbacks.reconcile(editor, item);
      return item;
    }
    if (editor.submissions.some(item => !item.detached && ['preparing', 'prepared'].includes(item.status))) {
      this.notice('A reply is still sending.');
      return;
    }
    if (holdsWriting(editor.draft) || editor.draft.intent != null || editor.draft.whisper != null) {
      this.notice('A reply is already saved here. Your table choices are still on the cover.');
      return;
    }
    editor.edit({ ...chosen('tell'), body, caret: { start: body.length, end: body.length, direction: 'none' } });
    this.drawEditor();
    return this.send(false);
  }

  // Where the words a quote takes are, as it takes them: the words selected,
  // or the passages lit, and of them what shows (all of them when none
  // does), held as heights from the top of the passage they end in, which
  // scrolls with them. A passage can be taller than the screen: a log in a
  // code block, a long table.
  quotedPlace(hoverOnly = false) {
    if (!this.compose) return null;
    const selection = hoverOnly ? null : window.getSelection();
    const lit = [...this.sourceBody.querySelectorAll('.hover-quote,.light-table-row')];
    let passage = null, words = null;
    let measure = null;
    if (selection?.rangeCount && !selection.isCollapsed) {
      const range = selection.getRangeAt(0).cloneRange();
      // The passage holding the last word selected: a drag let go at the
      // very start of the next passage holds none of that one.
      const to = this.sourceOffset(range.endContainer, range.endOffset, true);
      const end = range.endContainer;
      const designed = (end.nodeType === Node.ELEMENT_NODE ? end : end.parentElement)?.closest('[data-designed-words]');
      passage = designed ?? (to === null ? null : [...this.sourceBody.children].find(part =>
        Number(part.dataset.start) < to && to <= Number(part.dataset.end)) ?? null);
      measure = () => wordsBox(range);
    }
    if (!passage && lit.length) {
      const first = lit[0], last = lit.at(-1);
      passage = last;
      measure = () => ({ top: first.getBoundingClientRect().top, bottom: last.getBoundingClientRect().bottom });
    }
    const designWords = this.hover?.designWords;
    if (!passage && designWords?.isConnected) {
      const marked = rangeOf(designWords, this.hover.start, this.hover.end);
      if (marked) {
        passage = designWords;
        measure = () => wordsBox(marked);
      }
    }
    if (!passage) return null;
    words = measure();
    const room = this.room(), at = passage.getBoundingClientRect().top;
    const top = Math.max(words.top, room.top), bottom = Math.min(words.bottom, room.bottom), shows = top < bottom;
    // The words themselves are kept too, to be measured again once the lines wrap anew (alignKept).
    return { passage, top: (shows ? top : words.top) - at, bottom: (shows ? bottom : words.bottom) - at, words: measure, width: this.sourceBody.clientWidth };
  }

  // The reply, with the cursor after what is already written: Reply, or Return,
  // on a lit message on the topic page (message-menu.mjs). Nothing is quoted.
  reply(ref) {
    if (this.dismissOnlyChat) return false;
    const at = this.source?.source_ref;
    if (!this.sessions || at?.kind !== ref.kind || at.id !== ref.id) return false;
    if (this.mode === 'note') this.switchMode('reply');
    this.field.focus({ preventScroll: Boolean(this.card) });
    this.field.setSelectionRange(this.field.value.length, this.field.value.length);
    if (this.card) revealCardReply(this.field);
    return true;
  }

  caret() { return this.input.caret(); }
  placeKey() { return JSON.stringify(this.source?.source_ref); }
  rememberPlace() { this.positions.set(this.placeKey(), this.sourceBody.scrollTop); }

  switchMode(next = this.mode === 'reply' ? 'note' : 'reply') {
    if (!this.sessions) return;
    this.cancelImagePicker();
    if (this.editor && !this.editor.adopting) { this.editor.draft.caret = this.caret(); this.callbacks.edit(this.editor); }
    this.mode = next;
    ++this.viewToken;
    this.callbacks.mode?.(next);
    this.disarm();
    this.drawEditor();
    this.field.focus();
    const caret = this.editor.draft.caret ?? { start: this.field.value.length, end: this.field.value.length };
    this.field.setSelectionRange(caret.start, caret.end);
  }

  paintDestination() {
    const at = this.sessions?.reply?.context?.topicId;
    for (const chip of this.$('reply-destination').querySelectorAll('button[data-destination]')) chip.setAttribute('aria-pressed', String(chip.dataset.destination === at));
  }

  paintReplyTarget() {
    this.callbacks.paintReplyTarget?.(this.$('reply-target'), this.mode === 'note' ? null : this.sessions?.reply, this.presentation);
  }

  drawEditor() {
    this.input?.mentions?.close();
    const note = this.mode === 'note';
    this.images?.close();
    this.paintReplyTarget();
    this.$('writing-label').textContent = note ? 'Private note' : 'Reply';
    this.paintNoteToggle();
    this.$('destination-label').hidden = note || (this.source.source_ref.kind === 'message' && !this.offered);
    this.callbacks.audiencePainted?.(note ? null : this.sessions?.reply?.context?.topicId ?? null);
    this.$('reply-audience').hidden = note;
    this.$('pending-submissions').hidden = note;
    this.$('writing-hint').textContent = note ? 'Only you · saved as you write · ⌘ Return when done' : 'Return for a new line · ⌘ Return to send';
    this.$('who-chip').hidden = note; this.$('note-chip').hidden = !note;
    this.field.classList.toggle('noting', note);
    // The note saves as it is written; Done only finishes, so it is not a second save.
    if (note) this.$('send-reply').textContent = 'Done';
    else { const word = node('span', 'Send', 'send-word'), keys = node('span', '⌘↵'); keys.setAttribute('aria-hidden', 'true'); this.$('send-reply').replaceChildren(word, ' ', keys); }
    this.$('send-reply').classList.toggle('primary', !note);
    // Setting value resets the browser's selection even for unchanged words.
    // Keep a live selection on repaint; a newly opened editor uses its saved one.
    const caret = document.activeElement === this.field && this.field.value === this.editor.draft.body
      ? { start: this.field.selectionStart, end: this.field.selectionEnd, direction: this.field.selectionDirection }
      : this.editor.draft.caret;
    this.field.value = this.editor.draft.body;
    if (caret) this.field.setSelectionRange(caret.start, caret.end, caret.direction ?? 'none');
    this.paintImages();
    this.paintRecipients();
    this.paintChoice();
    this.paintStatus();
    this.compose?.fit();
  }

  // The reply's one line while reading: who it answers, in the words Send
  // will act on ("Reply to fable…", or "Whisper to fable…" answering a whisper), or "Draft" with the
  // writing's start when there is some; 👍 sits at its end while there is none.
  paintLine() {
    const editor = this.sessions?.reply, root = this.$('reader-composer');
    if (!editor || !this.editor || !root) return;
    const note = this.mode === 'note', names = this.names(editor);
    const { choice } = choiceOf(editor.draft, names, this.kindOf, this.answering());
    const who = list(names.map(id => this.callbacks.actorLabel?.(id) ?? id)), place = this.place(editor), at = place ? ` in ${place.name}` : '';
    this.field.placeholder = note ? 'Write a private note only you can see…' : !who ? `Reply${at}…`
      : choice === 'whisper' ? `Whisper to ${who}${at}…` : choice === 'ask' ? `Ask ${who}${at}…` : `Reply to ${who}${at}…`;
    const writing = written(this.editor.draft);
    if (writing) root.dataset.hasWriting = '';
    else {
      delete root.dataset.hasWriting;
      if (!note) {
        this.keeperlessReply = null;
        root.removeAttribute('data-choice-quote');
      }
    }
    this.$('draft-tag').hidden = !writing || this.compose?.state !== 'line';
  }

  // The note's button says what a press does: write one, see the one you
  // have, or go back to the reply. Beside the reply it wears the note's
  // yellow while the message has a note, and its plain look once it has none.
  paintNoteToggle() {
    const toggle = this.$('toggle-note'), writing = this.mode === 'note';
    const has = !writing && Boolean(this.sessions?.note?.draft.body.trim());
    toggle.textContent = writing ? 'Back to reply' : has ? 'Show note' : 'Add note';
    toggle.setAttribute('aria-description', writing ? 'Back to your reply' : has ? 'Your private note on this message, which only you can see' : 'A private note on this message that only you can see');
    toggle.toggleAttribute('data-has-note', has);
  }

  paintRecipients() {
    const editor = this.sessions.reply, presentation = this.presentation;
    const mentionMatches = this.compose?.mentionMatches ?? [];
    // The author a reply answers is offered first, lit with whoever the
    // writing names. Taking someone off declines any offer of them, and writes
    // only when the writing already names them: typing takes the offer without
    // redrawing these chips, so the press, not the drawing, decides which.
    const named = recipientChoices(this.names(editor)).map(({ name }) => name);
    const off = name => this.removeName(name, editor, presentation);
    const offered = this.callbacks.addressable?.() ?? [];
    const people = mentionMatches.length ? [...mentionMatches, ...offered] : offered;
    paintAddress(this.$('recipient-chips'), this.$('recipient-input'), { people, named: [...new Set(named)],
      nameOf: this.callbacks.actorLabel, seatEnded: this.callbacks.seatEnded, outsidePerson: this.callbacks.outsidePerson,
      reach: this.callbacks.reach, topicId: editor.context?.topicId, remove: off, toggle: (name, on) => mentionMatches.includes(name) ? this.addName(name, true) : on ? this.addName(name) : off(name),
      summary: this.naming && { host: this.naming.named, opener: this.naming.opener } });
    this.callbacks.recipientsPainted?.(named, editor.context.topicId);
    // Who is named may have changed: what Send said goes if no longer true.
    this.compose?.settle();
  }

  // Names someone in the reply (a name typed in the name field, compose-bar.mjs
  // takeName, or tapped once); false when the reply cannot change now.
  addName(name, fromMention = false) {
    const editor = this.sessions?.reply;
    if (!editor || !this.writes(editor) || editor.adopting) return false;
    if (fromMention) {
      if (!this.input.chooseMention(name)) return false;
      const patch = pickedMention(editor.draft, name);
      if (Object.hasOwn(patch, 'mention_exclusions')) editor.edit(patch);
    } else if (!editor.draft.addressees.includes(name) && !(editor.offeredAddressees ?? []).includes(name)) {
      editor.edit({ addressees: [...editor.draft.addressees, name], ...naming(editor.draft, this.names(editor), this.kindOf, this.answering()) });
    } else return true;
    this.callbacks.edit(editor); this.paintRecipients(); this.paintStatus();
    return true;
  }

  // Takes someone off the reply. Removing someone declines any offer of them,
  // and writes only when the writing already names them.
  removeName(name, editor = this.sessions?.reply, presentation = this.presentation) {
    if (!editor || !this.writes(editor, presentation) || editor.adopting) return;
    const stillNamed = this.names(editor).some(id => id !== name);
    const mentioned = proseNames(editor.draft.body, this.members(editor)).includes(name);
    editor.declineAddressee(name);
    if (mentioned || editor.draft.addressees.includes(name)) {
      const rest = editor.draft.addressees.filter(item => item !== name);
      const privateDraft = whisperDraft(editor.draft, Boolean(this.source?.whisper));
      const choice = privateDraft ? { mention_exclusions: editor.draft.mention_exclusions ?? [] } : stillNamed ? {} : unnamed;
      editor.edit({ addressees: rest, ...choice,
        ...(mentioned ? { mention_exclusions: excludeMention(editor.draft.mention_exclusions, name) } : {}) });
      this.callbacks.edit(editor);
    }
    this.paintRecipients(); this.paintStatus();
  }

  addressEveryone() {
    const editor = this.sessions?.reply;
    if (!editor || !this.writes(editor) || editor.adopting) return;
    editor.offerAddressees([]);
    this.naming.field.value = '';
    const excluded = excludeMention(editor.draft.mention_exclusions, ...proseNames(editor.draft.body, this.members(editor)));
    const broadcast = wakeScope(this, editor)?.enabled ? broadcastWriting(editor.draft) : {};
    editor.edit({ addressees: [], mention_exclusions: excluded.length ? excluded : null, ...unnamed, ...broadcast });
    if (broadcast.body !== undefined) this.drawEditor();
    this.callbacks.edit(editor); this.paintRecipients(); this.paintChoice();
    this.$('who-done').focus({ preventScroll: true });
  }

  // Start with the reply's offered author and the names chosen in To.
  own(editor = this.sessions?.reply) { return editor ? [...(editor.offeredAddressees ?? []), ...editor.draft.addressees] : []; }
  names(editor = this.sessions?.reply, report) {
    const exclusions = editor?.draft.mention_exclusions;
    if (editor && whisperDraft(editor.draft, Boolean(this.source?.whisper))) {
      report?.(null);
      const names = this.own(editor);
      return [...new Set(names)];
    }
    if (editor && (report || exclusions || broadcasts(editor.draft.body))) {
      return addressedTo(editor.draft.body, this.members(editor), this.own(editor), report, undefined, exclusions ?? [], true);
    }
    return editor ? addressedTo(editor.draft.body, this.members(editor), this.own(editor)) : [];
  }
  // Who the writing's destination can be sent to by name (app.mjs whisperPeople).
  members(editor = this.sessions?.reply) { return this.callbacks.people?.().members?.(editor?.context?.topicId) ?? []; }
  get kindOf() { return name => this.callbacks.people?.().kindOf(name); }
  answering() {
    const topicId = this.sessions?.reply?.context?.topicId;
    return replyChoiceContext(this.source, topicId, this.callbacks.directTopic?.(topicId));
  }
  // Where the reply is posted when that is not the message's own topic, or
  // null: { name: "the conversation", note: what going there means }. The who
  // chip, its sentence, the field and the line under the chip say it.
  place(editor = this.sessions?.reply) {
    const to = editor?.context?.topicId, from = this.source?.topic_id;
    return to && from && to !== from ? this.callbacks.place?.(to) ?? { name: 'another topic', note: '' } : null;
  }

  // Whisper, Tell or Ask (whisper-choice.mjs), and who will see it, above Send.
  // A reply starts as a Tell, and a reply to a whisper as a whisper; a private note has no choice.
  // Writing posted elsewhere says where under the chip, and what that means.
  paintChoice() {
    const editor = this.sessions?.reply, row = this.$('intent-row'), place = this.mode === 'note' ? null : this.place(editor), note = this.$('destination-note');
    note.textContent = place?.note ?? ''; note.hidden = !place?.note;
    if (!editor || this.mode === 'note') {
      paintOutsideWriting(this.field, []);
      this.input?.paintMentionProblem(null);
      clearChoice(row, this.field, this.$('send-reply'), this.$('who-sentence'), this.$('writing-to'));
      this.paintLine();
      return;
    }
    const names = this.names(editor, (problem, start) => this.input?.paintMentionProblem(this.field?.readOnly ? null : problem,
      matches => this.compose.openMentionChoices(matches, () => { if (this.sessions?.reply) this.paintRecipients(); }), start));
    const privateMessage = whisperDraft(editor.draft, Boolean(this.source?.whisper));
    const wake = privateMessage ? null : wakeAudience(this, editor, this.source, editor.draft, names);
    const outside = this.callbacks.outsideAudience?.(editor.context?.topicId) ?? [];
    paintOutsideWriting(this.field, privateMessage ? outside.filter(person => names.length === 1 && names[0] === person.actor_id) : outside);
    const everyone = this.$('recipient-everyone');
    if (everyone) {
      everyone.hidden = privateMessage || (wake ? Boolean(wake.broadcast) && !names.length : !names.length);
      everyone.textContent = wake ? '@everyone' : 'Everyone here';
      everyone.disabled = Boolean(this.field?.readOnly);
    }
    paintChoice(row, { draft: editor.draft, names, kindOf: this.kindOf, everyone: this.callbacks.people?.().everyone ?? [], wake,
      nameOf: this.callbacks.actorLabel,
      send: this.$('send-reply'), field: this.field, chip: this.$('who-chip'), lineHost: this.$('who-sentence'), readOnly: Boolean(this.field?.readOnly), ...this.answering(),
      place: place?.name ?? null, to: this.$('writing-to'),
      recipientPrompt: this.keeperlessReply === editor.draft ? 'No keeper; choose who to tell' : null,
      recipientTip: id => visitingAddressTip(id, this.callbacks.reach?.(id, editor.context.topicId), this.callbacks.actorLabel),
      onChoose: choice => this.choose(choice) });
    this.paintLine();
  }

  choose(choice) {
    const editor = this.sessions?.reply;
    if (!editor || !this.writes(editor) || editor.adopting) { this.paintChoice(); return; }
    editor.edit({ ...chosen(choice), ...(choice === 'whisper' ? { addressees: this.names(editor) } : {}) });
    this.callbacks.edit(editor); this.paintStatus();
  }

  drawAttachments(host, attachments = []) {
    host.replaceChildren();
    for (const attachment of attachments ?? []) host.append(node('span', attachment.name ?? attachment.id ?? 'Attached image', 'attachment-label'));
  }

  chooseFile() {
    try {
      const uploads = this.callbacks.uploads?.(this.editor);
      if (!uploads) return;
      const token = uploads.reserve(this.presentation);
      this.imagePicker = { uploads, token }; this.$('image-file').value = '';
      this.paintStatus(); this.$('image-file').click();
    } catch (error) { this.notice(error); }
  }

  // Whether the image button can say Paste image: asked when the writing or
  // the window takes focus, or + opens, never by prompting (image-pick.mjs).
  async checkClipboard() {
    const ready = await clipboardHoldsImage();
    if (ready !== Boolean(this.pasteReady)) { this.pasteReady = ready; this.paintStatus(); }
  }

  cancelImagePicker() {
    const picker = this.imagePicker; this.imagePicker = null;
    picker?.uploads.cancel(picker.token); this.$('image-file').value = '';
    this.paintStatus();
  }

  paintImages() {
    const host = this.$('writing-attachments'), editor = this.editor;
    const uploads = editor?.context.kind === 'reply' ? this.callbacks.uploads?.(editor) : null;
    if (!uploads) { this.drawAttachments(host, editor?.draft.attachments); return; }
    const presentation = this.presentation, active = this.admits(editor, presentation);
    paintImageRows(host, imageChoices(uploads, active), active, async (item, e, b) => {
      try {
        if (!this.admits(editor, presentation)) return;
        await uploads[item.method](e.id);
        // Remove takes its own button away; focus lands in the field only if
        // it was still there. Where the person has since put it, it stays.
        if (item.method === 'remove' && this.admits(editor, presentation) && [null, document.body, b].includes(document.activeElement)) this.field.focus();
      } catch (error) { if (this.admits(editor, presentation)) this.notice(error); }
      finally { if (b.isConnected) b.disabled = !this.admits(editor, presentation); this.paintStatus(); }
    }, id => uploads.preview(id));
  }

  paintStatus() {
    if (!this.editor) return;
    if (this.editor.restoredVersion === this.editor.localVersion && this.field?.value !== this.editor.draft.body) this.drawEditor();
    const editor = this.editor;
    const waiting = waitingImageSend(this);
    const uploading = this.mode === 'reply' && this.callbacks.uploads?.(editor)?.selectionWork?.();
    const state = writingState(editor, { active: this.admits(editor), writable: this.writes(editor), note: this.mode === 'note',
      imageWork: Boolean(uploading), status: this.callbacks.status, sign: uploading || waiting ? null : this.callbacks.sign });
    const barrier = this.mode === 'note' || uploading || waiting ? null : imageBarrier(editor), send = this.$('send-reply');
    this.$('save-state').textContent = waiting ? 'Sending…' : uploading ? 'Uploading images…' : barrier ? shortBarrier(barrier) : state.message;
    this.$('save-state').dataset.save = state.sign;
    this.$('save-state').dataset.retrySend = editor.retryNotice && !barrier ? 'yes' : '';
    if (barrier) this.$('save-state').dataset.blocked = ''; else delete this.$('save-state').dataset.blocked;
    if (this.callbacks.savedAt) paintSaveTime(this.$('save-state'), state.sign ? this.callbacks.savedAt(editor) : null);
    // A blocked image dims Send rather than disabling it: a press says why
    // and opens that image's choices (send).
    send.disabled = waiting || editor.peopleSignedOut === true || state.sendDisabled && !barrier;
    send.ariaDisabled = barrier || editor.peopleSignedOut ? 'true' : null;
    const change = sourceChange(editor, this.source.source_ref);
    this.$('source-update').textContent = change;
    this.$('source-update').hidden = !change;
    const note = this.mode === 'note';
    this.$('choose-image').hidden = note || Boolean(editor.imageReservation);
    this.$('add-image').hidden = this.$('choose-image').hidden || !this.pasteReady;
    this.$('add-image').disabled = state.addDisabled;
    this.$('add-image').textContent = this.pasteReady ? 'Paste image' : 'Add image';
    this.$('choose-image').disabled = state.addDisabled;
    this.$('cancel-image').hidden = note || !editor.imageReservation;
    this.field.readOnly = state.readOnly;
    if(state.readOnly)this.input?.mentions?.close();
    this.$('recipient-input').disabled = this.field.readOnly;
    this.paintChoice();
    this.$('quote-selection').disabled = Boolean(this.presentation?.sourceUnavailable || this.presentation?.availabilityUnconfirmed || this.sessions.reply.adopting);
    this.paintQuote();
    this.paintImages();
    this.paintOffer();
    this.paintAccess();
    if (editor.peopleSignedOut) send.textContent = 'Sign in to send';
  }

  paintAccess() {
    const status = this.$('source-access-status'), retry = this.$('retry-source'), p = this.presentation;
    if (!status || !retry) return;
    const blocked = p?.sourceUnavailable || p?.availabilityUnconfirmed;
    retry.hidden = !blocked;
    retry.disabled = Boolean(p?.availabilityChecking || this.sessions.reply.authorityRecovery);
    retry.onclick = () => this.callbacks.retrySource?.();
    status.textContent = p?.accessMessage || (p?.sourceUnavailable ? 'The source is unavailable. Your private writing is kept.'
      : p?.availabilityUnconfirmed ? 'Source access is unconfirmed. Your private writing is kept.' : '');
    if (p?.topicUpdatesPaused) status.textContent = [status.textContent, blocked ? 'Topic updates are paused. Retry access checks only this source.' : 'This source is available. Topic updates remain paused.'].filter(Boolean).join(' ');
    status.hidden = !status.textContent;
  }

  paintOffer() {
    const host = this.$('revision-offer'), control = this.$('open-revision');
    if (!host || !control) return; // renderer-only fixtures may omit this increment
    const offer = this.callbacks.revisionOffer?.(this.presentation);
    host.hidden = !offer;
    if (offer) { control.textContent = `Open revision ${offer.revision}`; control.onclick = () => offer.open(); }
    else control.onclick = null;
  }

  // A message's heading names the dossier a reply there goes into (item 561),
  // as its tab does (callbacks.dossierName), or else its topic; a press on it
  // goes back to that dossier, as the arrow beside it does. Painted again when
  // the name changes, it keeps its button, so a focus on it stays.
  paintTitle(source, topics = this.topics ?? []) {
    this.paintCover(source);
    const title = this.$('reader-title');
    const topic = source.source_ref.kind === 'message' && source.topic_id ? topics.find(item => item.id === source.topic_id) : null;
    if (!topic?.title) { title.textContent = source.title || (source.source_ref.kind === 'memory' ? 'Notebook' : 'Message'); return; }
    const dossier = this.callbacks.dossierName?.(source), words = dossier || topic.title;
    let open = title.firstElementChild;
    if (!open?.matches('.reader-topic') || title.childNodes.length !== 1) {
      open = node('button', words, 'reader-topic'); open.type = 'button';
      title.replaceChildren(open);
    } else if (open.textContent !== words) open.textContent = words;
    open.onclick = () => this.close('parent');
  }

  // The cover of the dossier the message is in (item 624, dossier-cover.mjs),
  // as the page's stacks hold it (callbacks.dossierCover): one quiet line at the
  // top of the message, where it stands and its payload's pill, that opens to
  // the whole sheet. None for a message no dossier with a cover holds. On a
  // phone it gives way while the reply is written (aim.css), so the message
  // keeps its lines. Painted with the title, so it follows the cover while the
  // Reader is open; a sheet opened stays open as its cover changes, and closes
  // when the message's dossier is another or its cover goes (show() closes it
  // for each message opened).
  paintCover(source) {
    const found = source?.source_ref?.kind === 'message' ? this.callbacks.dossierCover?.(source) ?? null : null;
    const host = this.$('reader-cover'), line = this.$('reader-cover-line');
    const dossier = found?.rootId ?? null;
    if (dossier !== (this.coverDossier ?? null)) { host.open = false; this.coverDossier = dossier; }
    const context = found ? { viewer: this.callbacks.actor?.() ?? null, nameOf: id => this.callbacks.actorName?.(id) ?? id, topicId: found.topicId, rootId: dossier,
      namer: found.namer, dossierName: found.dossierName || this.callbacks.dossierName?.(source),
      privateRoot: found.privateRoot || source.source_ref.id === dossier && source.whisper === true,
      // An unchanged cover can keep its buttons when Reader moves within the
      // dossier. Capture the presentation at the press, not at this paint.
      answering: () => this.callbacks.answerCompletion?.(this.presentation) } : null;
    // Drawn again only when what it says changes; a Reader that never showed one has nothing to take away.
    const key = found ? coverKey(found.cover, context) : '';
    if ((this.coverShown ?? '') === key) return;
    this.coverShown = key;
    host.hidden = !found;
    const previous = host.querySelector('.dossier-cover');
    if (!found) { previous?.remove(); line.replaceChildren(); return; }
    const { cover } = found, shown = { ...context, owner: cover.owner, ownerName: cover.owner_name, acceptedByName: cover.accepted_by_name };
    const summary = structuredCover(cover) ? coverStatus(document, cover) : null;
    const lead = coverPreview(document, cover, shown, { leadOnly: true });
    const words = lead ?? document.createElement('span');
    words.classList.add('reader-cover-words');
    const criterion = cover.birth?.done_when;
    const criterionWords = criterion?.trim() ? inlineNodes(criterion, { doc: document }).map(node => node.textContent).join('') : null;
    const waiting = cover.waiting.filter(wait => !wait.snoozed?.length);
    const waitingOn = [...new Set(waiting.map(wait => wait.actor_id ?? cover.owner))]
      .map(id => id === shown.viewer ? 'you' : shown.nameOf(id)).join(', ');
    const waitSummary = waiting.length
      ? `${waiting.length === 1 ? 'Something waits' : `${waiting.length} things wait`} on ${waitingOn}`
      : null;
    if (!lead) words.textContent = coverSummary(cover, document, shown) ?? criterionWords ?? waitSummary ?? 'View cover';
    const label = document.createElement('span'); label.className = 'cover-label'; label.textContent = summary ? summary.label ?? '' : 'Cover';
    const status = document.createElement('span'); status.className = 'reader-cover-status'; status.textContent = summary?.status ?? '';
    line.replaceChildren(...(label.textContent ? [label, ' '] : []), words, ...(cover.payload ? [' ', payloadPill(document, cover.payload, shown)]
      : summary?.status ? [' ', status] : []));
    const sheet = coverSheet(document, cover, context, previous);
    if (sheet !== previous) {
      previous?.remove();
      host.append(sheet);
    }
  }

  paintOrigin(source) {
    const recipient = source.private_to;
    const recipientName = actorName({ id: recipient, name: this.callbacks.actorName?.(recipient) });
    const provenance = source.source_ref.kind === 'memory' ? `Notebook · revision ${source.source_ref.revision}${source.draft === true ? ' · draft' : ''}`
      : source.whisper ? `Whisper to ${recipient === this.callbacks.actor?.() ? 'you' : recipientName}` : '';
    this.sourceBody.classList.toggle('whispering', Boolean(source.whisper));
    const sent = Number.isSafeInteger(source.sent_ms) ? [' · ', timeNode(source.sent_ms, document)] : [];
    // A message whose words were changed after it was sent says so (docs/message-edit.md).
    const message = source.source_ref.kind === 'message';
    this.sourceBody.classList.toggle('message-source', message);
    const edit = editChangeMark(document, message && wasEdited(source), { struck: source.struck,
      shown: () => this.callbacks.messageChanges?.()?.shown(source.source_ref.id, revisionOf(source)) ?? true,
      toggle: () => this.callbacks.toggleMessageChanges?.(source.source_ref.id, revisionOf(source)) });
    const edited = edit ? ['\u00a0·', edit] : [];
    this.callbacks.observeActorHistory?.(source);
    const historical = source.author_history;
    const nameOf = id => this.callbacks?.actorName?.(id) ?? (historical?.retired && historical.actor_id === id
      ? retiredName(historical) : id);
    const author = nameOf(messageWriter(source));
    const principal = delegationLabel(source, nameOf);
    const originText = node('span', undefined, 'reader-origin-text');
    const outside = source.outside === true ? source : this.callbacks.outsidePerson?.(source.author_id ?? source.author);
    if (outside) {
      const button = node('button', principal || author, 'outside-reader-author');
      button.type = 'button';
      button.setAttribute('aria-haspopup', 'dialog');
      appendOutside(button, outside);
      button.onclick = () => this.callbacks.openOutside?.(source, button);
      if (principal) originText.append(author, ' ');
      originText.append(button);
    } else {
      if (author) originText.append(author);
      if (principal) originText.append(' ', delegatePill(document, principal));
    }
    if (provenance) originText.append(author ? ' · ' : '', provenance);
    originText.append(...sent, ...edited);
    paintWithdrawal(originText, source, document, true);
    paintRemoval(originText, source, document, true);
    this.sourceBody.classList.toggle('retracted-message', source.removal?.kind === 'retracted');
    this.$('reader-origin').replaceChildren(originText);
    const question = questionPill(document, source, { viewer: this.callbacks.actor?.(), nameOf: id => this.callbacks.actorName?.(id) ?? id,
      resolve: this.callbacks.resolveQuestion, busy: this.callbacks.resolvingQuestion?.(source.source_ref.id) });
    if (question) this.$('reader-origin').append(' ', question);
    paintAnswerLinks(this.$('reader-origin'), source);
    this.paintAskChoices?.(source);
    this.callbacks.paintReceipt?.(this.sourceBody, source);
    if (source.source_ref.kind === 'message') {
      const context = { viewer: this.callbacks.actor?.(), nameOf: id => this.callbacks.actorName?.(id) ?? id, topicId: source.topic_id };
      const update = messageUpdateActivity(document, source, context);
      if (update) this.$('reader-origin').append(update);
      // A first-cover request has no sheet yet. Its source still carries the
      // same timed line; once a cover exists its shared sheet owns that line.
      if (!source.acts?.cover && source.acts?.cover_refresh?.request_id) {
        const line = refreshLine(document, { type: 'cover', id: source.source_ref.id,
          revision: source.acts.cover_revision ?? 0, refresh: source.acts.cover_refresh,
          refresh_revision: source.acts.cover_refresh_revision ?? 0 }, context);
        if (line) this.$('reader-origin').append(line);
      }
    }
    this.paintTone(source);
  }
  paintAskChoices(source) {
    const host = this.askChoicesHost;
    if (!host) return;
    const question = source && !source.withheld && !source.removal ? questionOf(source) : null;
    const rows = question?.choice_rows ?? [], checks = question?.checks ?? [];
    const viewer = this.callbacks.actor?.();
    this.dismissOnlyChat = Boolean(hasDismissOnlyChat(rows, viewer));
    this.dialog.toggleAttribute('data-dismiss-only-chat', this.dismissOnlyChat);
    paintChoiceRows(host, rows, { viewer, nameOf: id => this.callbacks.actorName?.(id) ?? id,
      answering: () => this.callbacks.answerCompletion?.(this.presentation),
      reviewReply: ask => this.reply({ kind: 'message', id: ask.id }) },
    { showQuestion: !(source?.wiki_done?.scheduled && rows.length === 1 && rows[0].text === source.body),
      ask: source && { ...source, id: source.source_ref.id, question }, checks });
  }
  // The page the source is read on: an agent's message wears its color, as
  // its card does under the pointer (callbacks.paneClass); anything else is
  // the neutral page.
  paintTone(source) {
    const pane = this.sourceBody?.closest?.('.reading-pane');
    if (pane) pane.className = (source && this.callbacks.paneClass?.(source)) || 'reading-pane';
  }
  hideUnavailableSource() {
    disposeReleaseCard(this.sourceBody);
    this.callbacks.paintDesign?.(this.sourceBody, null);
    this.expandReply();
    this.disarm(); this.sourcePictures?.replaceChildren(); this.sourceBody.replaceChildren(); this.$('source-attachments').replaceChildren();
    this.paintAskChoices(null);
    this.callbacks.paintReceipt?.(this.sourceBody, null);
    this.$('reader-title').textContent = 'Source unavailable';
    this.$('reader-origin').textContent = 'Source unavailable'; this.paintTone(null); this.sourceBody.classList.remove('whispering');
    this.paintStatus();
  }

  paintPending() {
    const host = this.$('pending-submissions');
    if (this.callbacks.renderPending) this.callbacks.renderPending(host, this.sessions.reply);
    else {
      host.replaceChildren();
      for (const item of this.sessions.reply.submissions) {
        if (item.status !== 'refused' || item.detached || item.restoredWriting || !item.receipt?.error) continue;
        const reason = sendFailureReason(item.receipt.error, { body: item.snapshot.body });
        host.append(node('pre', item.snapshot.body), node('p', reason, 'muted'));
        const detail = sendFailureDetail(item.receipt.error, reason);
        if (detail) host.append(node('p', detail, 'muted'));
      }
    }
    this.paintStatus();
  }

  // The message shown, edited elsewhere (docs/message-edit.md): its new words
  // drawn where it is read, the place in it held, the reply left as it is.
  redrawSource() {
    if (!this.source) return;
    const place = this.captureVisiblePlace();
    this.disarm(); this.kept = null;
    this.drawSource(this.source.body ?? '');
    if (!this.card) void this.callbacks.readDesign?.(this.sourceBody, this.source, this.presentation);
    this.paintOrigin(this.source);
    this.paintReplyTarget();
    this.restoreVisiblePlace(place);
    this.callbacks.sourceRedrawn?.();
  }

  // The edit mode (docs/message-edit.md, message-edit.mjs): the message's
  // words give way to a field holding them, with Save and Cancel; the reply
  // beside it stays as it is. editing: { field, save(), leave() }. While it
  // is on the Reader does not step to another message.
  startEdit(editing) {
    this.editing = editing;
    this.disarm();
    const scrollTop = this.sourceBody.scrollTop;
    this.sourceBody.hidden = true;
    this.endLine?.remove();
    const host = this.$('message-edit');
    host.hidden = false;
    this.dialog.dataset.editing = 'true';
    this.placeEnd();
    this.stepsBefore = ['previous-message', 'next-message'].map(id => this.$(id).disabled);
    for (const id of ['previous-message', 'next-message']) this.$(id).disabled = true;
    focusMessageEdit(editing.field, editing.point);
    host.scrollTop = scrollTop;
  }
  stopEdit() {
    if (!this.editing) return;
    this.editing = null;
    this.sourceBody.hidden = false;
    this.$('message-edit').hidden = true; this.$('message-edit').replaceChildren();
    delete this.dialog.dataset.editing;
    ['previous-message', 'next-message'].forEach((id, n) => { this.$(id).disabled = this.stepsBefore?.[n] ?? this.$(id).disabled; });
    this.placeEnd();
  }

  // A failure goes to the notice as the error itself (lines.mjs).
  notice(what) { this.noticeVersion = (this.noticeVersion ?? 0) + 1; showLine(this.$('reader-notice'), what); }

  // Done, by its button or ⌘ Return, waits for a step as sending does. The
  // note saves as it is written; Done confirms the save. A saved note leaves
  // the Reader open and goes back to the reply as it was, where the note's
  // button shows the note is there. A note not saved stays in front, its
  // writing kept, and says so; a step or close that began meanwhile goes on
  // undisturbed.
  async saveNote() {
    if (!this.admits()) { if (this.writes()) this.notice(STEP_WAITS); return; }
    const editor = this.editor, presentation = this.presentation;
    const saved = await this.callbacks.saveNote(editor);
    // true saved, false not saved; null leaves nothing to say: the note is
    // no longer in front, or why it failed has already been said.
    if (typeof saved !== 'boolean' || this.mode !== 'note' || this.editor !== editor || this.presentation !== presentation || !this.dialog.open || !this.admits(editor, presentation)) return;
    if (saved) { this.notice(''); this.switchMode('reply'); }
    else this.notice('Not saved yet. Your note is kept here; press Done to try again.');
  }

  async send(stay) {
    if (this.dismissOnlyChat) return;
    if (this.callbacks.sendPaused?.(this.$('reader-notice'))) return;
    this.input?.mentions?.close();
    if (this.sessions?.reply?.peopleSignedOut || waitingImageSend(this)) return;
    if (!this.admits(this.sessions?.reply)) { if (this.writes(this.sessions?.reply)) this.notice(STEP_WAITS); return; }
    this.disarm();
    const editor = this.sessions.reply;
    const work = this.callbacks.uploads?.(editor)?.selectionWork?.();
    if (work) {
      const send = this.imageSend = { editor, work, version: writingVersion(editor), presentation: this.presentation, token: this.viewToken };
      this.paintStatus();
      try {
        if (!await imagesReadyForSend(editor, work) || this.imageSend !== send || !waitingImageSend(this) ||
            !this.admits(editor, send.presentation) || editor.peopleSignedOut || editor.unavailable) return;
      } finally {
        if (this.imageSend === send) {
          this.imageSend = null;
          if (this.editor === editor && this.dialog.open) this.paintStatus();
        }
      }
    }
    // A blocked image: the whole sentence, and that image's choices open.
    const barrier = imageBarrier(editor);
    if (barrier) {
      this.notice(barrier);
      const name = BLOCKED.exec(barrier)?.[1];
      const row = name && [...this.$('writing-attachments').children].find(item => item.querySelector('.image-open span')?.textContent.startsWith(`${name} · `));
      if (row) { openImage(row); row.querySelector('.image-open').focus({ preventScroll: true }); }
      return;
    }
    if (editor.submissions.some(item => item.status === 'preparing' && !item.detached)) {
      this.notice('The earlier reply is still being prepared. Your next reply is kept separately.'); return;
    }
    const conflict = editor.sendConflict ?? editor.conflict;
    if (editor.authorityRecovery || conflict || (!editor.draft.body.trim() && !editor.draft.attachments.length)) {
      this.notice(editor.authorityRecovery || conflict ? 'Review the saved versions before sending.' : 'Write a reply before sending.'); return;
    }
    // A name typed in To and not named: Send waits, and says so (compose-bar.mjs).
    if (this.compose.holdSend()) return;
    // The writing goes as the choice shows: a whisper, or a tell or ask that says so, to
    // whom the line said; Core resolves prose @names during preparation (addressing.py).
    const presentation = this.presentation, token = this.viewToken;
    const returnToCard = Boolean(presentation?.fromCardReply && !stay);
    try {
      const archive = editor.sourceRef?.kind === 'message' && this.callbacks.checkReplyTarget
        ? await this.callbacks.checkReplyTarget(editor, presentation, this.$('reply-target')) : undefined;
      if (archive === null || this.viewToken !== token || this.mode === 'note' || !this.admits(editor, presentation)) return;
      const names = this.names(editor), choice = sending(editor.draft, names, this.kindOf, this.answering());
      if (choice.whisper && !canWhisper(names, this.kindOf)) {
        this.notice(CHECKING_WHISPER_RECIPIENT);
        return;
      }
      editor.edit(choice);
      const draft = editor.draft;
      // The controller freezes A synchronously. Reflect that deliberate act
      // before awaiting its journal or network; later receipts only paint status.
      const early = !stay && Boolean(this.callbacks.pending);
      const publication = this.callbacks.send(editor, {
        stay: early || returnToCard || stay,
        ...(choice.whisper ? { whisperAddressee: names[0] } : {}),
        ...(typeof archive === 'boolean' ? { replyArchiveConfirmed: archive } : {}),
      });
      if (this.editor === editor && editor.draft !== draft) { this.drawEditor(); this.field.focus({ preventScroll: true }); this.callbacks.settled?.(editor, editor.submissions?.find(item => item.status === 'preparing' && !item.detached)); }
      const version = editor.localVersion, cycle = editor.clientCycleId, notice = this.noticeVersion;
      // An ordinary send can hand off to its retained pending card after
      // local keeping. Explicit stay and surfaces without that owner keep
      // their existing confirmed-publication/recovery path.
      const owns = (shown = true) => (!shown || this.presentation === presentation && this.viewToken === token) &&
        this.mode === 'reply' && editor.localVersion === version &&
        editor.clientCycleId === cycle && !holdsWriting(editor.draft) && !currentImages(editor).length && !imageBarrier(editor) &&
        !this.imagePicker && !this.images?.open && !this.compose.panel && !this.naming.sheet.open &&
        this.noticeVersion === notice;
      const current = () => owns() && this.admits(editor, presentation);
      const doc = this.dialog?.ownerDocument, focused = doc?.activeElement;
      const returning = (shown = true) => owns(shown) && (!shown || !doc ||
        doc.activeElement === focused && doc.getSelection?.()?.isCollapsed !== false);
      const item = editor.submissions.find(item => item.status === 'preparing' && !item.detached);
      let handed = false;
      try { handed = early && item && await this.callbacks.pending(presentation, editor, item, current, returning, this.card ? null : this.dialog); }
      catch (error) { this.callbacks.error?.(error); }
      const result = await publication;
      if (!handed && returnToCard && result?.status === 'confirmed' && !result.detached &&
          this.admits(editor, presentation) && returning()) await this.callbacks.sent?.(presentation, result, returning);
      return result;
    } catch (error) { this.callbacks.error?.(error); }
  }

  async close(reason = 'close', answer) {
    this.imageSend = null;
    if (this.pendingSource) { this.callbacks.cancelOpen?.(); this.finishClose(); return; }
    const token = this.viewToken;
    this.rememberPlace();
    if (this.editor) this.editor.draft.caret = this.caret();
    if (await this.callbacks.close(this.sessions, reason, answer) === false) return;
    if (this.viewToken !== token || !this.dialog.open) return;
    this.finishClose();
  }

  finishClose() {
    this.callbacks.paintDesign?.(this.sourceBody, null);
    if (this.pendingSource) {
      this.clearPendingSource();
      disposeReleaseCard(this.sourceBody);
      this.sourceBody.replaceChildren();
      this.source = null;
    }
    this.callbacks.clearStarredFold?.();
    this.input?.mentions?.close();
    // An edit under way is left as Escape leaves it: its writing stays on the device.
    this.editing?.leave({ closing: true });
    ++this.viewToken;
    this.temporaryWide = false;
    this.held = null;
    // The naming sheet is a modal of its own: it goes with the Reader.
    if (this.naming?.sheet.open) this.naming.sheet.close();
    this.dialog.close();
    this.sourcePictures?.replaceChildren();
    this.sourcePictures?.remove();
    this.callbacks.paintReceipt?.(this.sourceBody, null);
    this.placeReply(null);
    this.disarm();
    // An opener the open itself hid (Read it, once the last mark clears)
    // hands focus to the page rather than dropping it to the body.
    const back = this.opener?.isConnected && this.opener.checkVisibility?.() !== false ? this.opener : document.getElementById('main');
    // The dialog closing has already given the opener the focus, with no
    // ring after a press, and a browser rings no element that has it already.
    if (back === this.opener && this.openerRinged) {
      if (document.activeElement === back) back.blur();
      back.focus({ preventScroll: true, focusVisible: true });
    } else back?.focus({ preventScroll: true });
    this.callbacks.noticeSurface?.(this.dialog);
  }

  async step(direction) { this.imageSend = null; this.rememberPlace(); await this.callbacks.step(direction); }
  // Steps to the message above or below the open one, as the page shows them.
  stepTo(where) { if (this.editing) return; return this.step(neighborAt(where) === 'next' ? 1 : -1); }
  // Escape with no panel of the reply open (compose-bar.mjs heard takes it
  // while one is).
  escape() {
    // Escape leaves the edit mode and keeps its writing (docs/message-edit.md).
    if (this.editing) { this.editing.leave(); return; }
    if (this.hover || !window.getSelection()?.isCollapsed) { this.disarm(); window.getSelection()?.removeAllRanges(); return; }
    this.close();
  }

  writingReadOnly() { return this.input.readOnly(); }

  insertText(text) {
    this.input.insertText(text);
  }

  terminalKey(event) {
    return this.input.writingKey(event);
  }

  key(event) {
    if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
    const target = event.target;
    if (event.key === 'Tab') {
      if (this.card) return; // An inline reply is part of the page's tab order.
      // WebKit can leave native Tab on an expanded cover's summary even
      // though its controls are visible and the event was not cancelled.
      // Keep this boundary in the Reader's keyboard order in either engine;
      // use actual eligible stops so a disabled or removed stop is skipped.
      const coverStops = [...this.dialog.querySelectorAll('summary,button,textarea,select,input,a[href],[tabindex]')]
        .filter(el => visible(el) && (el.tabIndex >= 0 || el.matches('summary:not([tabindex])')));
      // A source tap focuses the article after the cover. Backward Tab must
      // enter its preceding stop too, before the inside-cover order can help.
      if (event.shiftKey && target === this.sourceBody) {
        const previous = coverStops[coverStops.indexOf(target) - 1];
        if (previous?.closest('#reader-cover')) {
          event.preventDefault();
          previous.focus();
          return;
        }
      }
      if (target.closest?.('#reader-cover')) {
        const index = coverStops.indexOf(target);
        if (index >= 0) {
          event.preventDefault();
          coverStops[(index + (event.shiftKey ? -1 : 1) + coverStops.length) % coverStops.length]?.focus();
          return;
        }
      }
      const stops = [...this.dialog.querySelectorAll('button,textarea,select,input,a[href],[tabindex="0"]')].filter(visible);
      if (event.shiftKey && target === stops[0]) { event.preventDefault(); stops.at(-1)?.focus(); }
      else if (!event.shiftKey && target === stops.at(-1)) { event.preventDefault(); stops[0]?.focus(); }
      return;
    }
    // While a message is edited, ⌘↑ and ⌘↓ step nowhere, and in its field
    // ⌘ Return saves the edit; every other key there is the field's own.
    if (this.editing) {
      if (event.metaKey && Object.values(STEPPING).some(step => step.key === event.key)) { event.preventDefault(); return; }
      if (target === this.editing.field) {
        if (keyAction(event, { context: 'edit' }) === 'save-edit') { event.preventDefault(); this.editing.save(); }
        return;
      }
    }
    // Select All outside a text field takes the message's text, never the
    // Reader's buttons and labels; in a field the browser selects its own text.
    if (selectAllKey(event, this.mac) && !target.closest('input,textarea,select')) {
      event.preventDefault();
      const range = document.createRange(), selection = window.getSelection();
      range.selectNodeContents(this.sourceBody);
      if (this.sourcePictures?.parentElement === this.sourceBody) range.setEndBefore(this.sourcePictures);
      if (this.sourceBody.dataset?.designed) {
        const passages = Array.from(this.sourceBody.querySelectorAll(':scope > [data-start]'));
        if (!passages.length) return;
        this.sourceBody.querySelector(':scope > .designed-card-toggle[aria-expanded=false]')?.click();
        range.setStartBefore(passages[0]);
        range.setEndAfter(passages.at(-1));
      }
      selection.removeAllRanges(); selection.addRange(range);
      return;
    }
    if (this.pendingSource || target === this.field && this.writingReadOnly()) return;
    if (target === this.field && this.terminalKey(event)) return;
    if (event.key === 'Escape' && this.hover && this.hoverWhileWriting(target)) {
      // Keep the writing's selection. The dialog's cancel path clears the
      // window selection, which can also clear the textarea caret in WebKit.
      event.preventDefault();
      this.disarm({ keepPointer: true });
      return;
    }
    if (target !== this.field && target.closest(QUOTE_STOPS)) {
      if (event.key === 'Enter' && event.repeat) event.preventDefault();
      return;
    }
    const inEditor = target === this.field;
    // ⌘C with a passage lit and no words selected copies the passage's words,
    // as on the topic page (message-menu.mjs).
    if (!inEditor && copyKey(event, this.mac) && this.hover && window.getSelection()?.isCollapsed !== false && this.source) {
      event.preventDefault();
      const words = this.tableLight?.copied() ?? this.copiedPassage()?.trimEnd();
      if (words) copyText(words).then(copied => {
        if (!copied) this.notice(COPY_REFUSED);
      });
      return;
    }
    if (!inEditor && event.metaKey && event.shiftKey && event.code === 'KeyC' && this.source?.source_ref.kind === 'message') {
      event.preventDefault(); copyText(this.source.body).then(copied => { if (!copied) this.notice(COPY_REFUSED); }); return;
    }
    const where = Object.keys(STEPPING).find(at => STEPPING[at].key === event.key);
    if (!inEditor && event.metaKey && !event.shiftKey && where) {
      event.preventDefault(); if (this.source.source_ref.kind === 'message') this.stepTo(where); return;
    }
    const reply = this.sessions.reply.draft;
    const quoteArmed = (!inEditor || (this.hoverWhileWriting(target) && this.pointer && this.hover)) &&
      Boolean(this.selectedPassage(inEditor));
    const action = keyAction(event, { context: this.mode === 'note' && event.metaKey ? 'note' : inEditor ? this.mode : 'reader',
      quoteArmed, writingEmpty: !written(reply) });
    if (action === 'quote') { event.preventDefault(); this.quote('', undefined, { atCaret: inEditor }); }
    else if (action === 'send-return' || action === 'send-stay') { event.preventDefault(); this.send(action === 'send-stay'); }
    else if (action === 'save-note') { event.preventDefault(); this.saveNote(); }
    else if (action === 'return-gallery') { event.preventDefault(); this.close('gallery'); }
  }
}
