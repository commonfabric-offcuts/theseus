import { afterPaint } from './after-paint.mjs';
import { paintAttribute, paintValue } from './repaint.mjs';
import { NotebookStart, notebookWriting } from './quick-create.mjs';
import { paintAddress, visitingAddressTip } from './people.mjs';
import { paintOutsideWriting } from './outside-agent.mjs';
import { recipientChoices, writingState, imagesReadyForSend, pasteImageError, pasteImages, namedPastedImage, imageChoices, paintSaveTime } from './writing-helpers.mjs';
import { paintImageRows } from './image-rows.mjs';
import { knowledgeLinks, writingWords, withLinks, changeLinks } from './knowledge-draft.mjs';
import { WritingInput } from './writing-input.mjs';
import { HistoryField } from './send-history.mjs';
import { replyChoiceContext, paintChoice, sendWord, chosen, choiceOf, canWhisper, unnamed, sending, naming, whisperDraft } from './whisper-choice.mjs';
import { addressedTo, broadcasts, excludeMention, pickedMention, proseNames } from './at-names.mjs';
import { broadcastChoice, broadcastWriting, wakeAudience, wakeScope } from './dossier-wake.mjs';
import { ImagePick, clipboardHoldsImage, clipboardImage, readInTurn } from './image-pick.mjs';
import { showLine } from './lines.mjs';
import { showAgentSendReceipt } from './agent-send-receipt.mjs';
import { ComposeBar } from './compose-bar.mjs';
import { holdPlace } from './sheet-holder.mjs';
import { topicBehindPencil } from './topic-navigation.mjs';
import { currentImages, imageBarrier, openingCheck } from './upload-state.mjs';
import { composerWidth } from './composer-width.mjs';
import { PencilHeight } from './pencil-height.mjs';
import { ReaderLayout } from './layout.mjs';
import { reach } from './arrow-reach.mjs';
import { departing, landingIn, land, rowAppears, settle } from './paper-flight.mjs';
import { bindPencilReplyTab, pencilKey, pencilModeTab, pencilWritingKey, PencilInput } from './pencil-keys.mjs';
import { PencilSearch } from './pencil-search.mjs';
import { PencilConversation } from './pencil-conversation.mjs';
import { destinationName, PencilDestination } from './pencil-destination.mjs';
import { destinationPeople, moveNames, needsReview, offerMove, planMove, replyBody, undoMove } from './draft-move.mjs';
import { dossierOccupied, dossierImage } from './dossier-writing.mjs';
import { holdsWriting, noWriting, written } from './editor.mjs';
import { listenForFileDrop, showFilePickerHint } from './file-picker.mjs';
import { CardDesignPicker } from './card-design-picker.mjs';
import { isPictureAttachment } from './api.mjs';
import { dossierPreview } from './message-preview.mjs';

const containsPoint = ({ left, right, top, bottom }, { clientX, clientY }) =>
  clientX >= left && clientX < right && clientY >= top && clientY < bottom;

function draftNames(editor, firstOfferEditor) {
  if (!editor) return [];
  return firstOfferEditor === editor
    ? [...editor.offeredAddressees, ...editor.draft.addressees] : editor.draft.addressees;
}

function replyContext({ cardReply, presentation }, editor) {
  return replyChoiceContext(cardReply ? presentation?.source : null, editor.context.topicId,
    presentation?.topic?.workspace_id === 'w-people');
}

function draftWithAddressing(editor, firstOfferEditor) {
  const intent = firstOfferEditor === editor && editor.offeredAddressees.length && editor.addressingOffer?.intent;
  return intent ? { ...editor.draft, ...chosen(intent) } : editor.draft;
}

function addressedToAgentDay(draft, id) {
  return draft.addressees[0] === id && draft.intent === 'tell' && !draft.whisper;
}

function agentDayWritingIsEmpty(editor, draft = editor.draft) {
  return !(holdsWriting(draft) || currentImages(editor).length || imageBarrier(editor));
}

function wikiMessageHasContent(editor) {
  return written(editor.draft) || editor.draft.quotes.length > 0 ||
    currentImages(editor).length > 0 || imageBarrier(editor);
}

function clearOpeningCheck(node) {
  if (node.dataset.openingCheck === undefined) return;
  delete node.dataset.openingCheck;
  node.removeAttribute('title');
}

// A pencil save can lose its second clause, then its first, as the row
// narrows. Keep the whole announcement on the same live region throughout.
function paintSaveStatus(node, message, sign) {
  const compact = (sign === 'saving' || sign === 'saved') && node.closest?.('#new-message-sheet');
  paintValue(node.dataset, 'save', sign);
  paintValue(node.dataset, 'saveMessage', message ? 'yes' : '');
  paintValue(node, 'ariaLabel', compact ? message : null);
  // Only this transient check may share the normal docked status slot.
  // Keep the full live announcement and leave retry and device warnings
  // in their own rows, even when they also have no save sign.
  if (message === openingCheck && node.id === 'inline-save-state' &&
      node.closest?.('#messages:not([data-direct]) > #new-message-sheet:not([open], .notebook-mode) > ' +
        '#inline-composer:not([data-agent-day-composer], [data-kind=dossier-reply])')) {
    paintValue(node.dataset, 'openingCheck', '');
    paintValue(node, 'title', message);
    if (node.childNodes?.length === 2 && node.firstChild.className === 'sr-only' &&
        node.firstChild.textContent === message && node.lastChild.getAttribute?.('aria-hidden') === 'true' &&
        node.lastChild.textContent === 'Checking…') return;
    const full = node.ownerDocument.createElement('span'), short = node.ownerDocument.createElement('span');
    full.className = 'sr-only';
    full.textContent = message;
    short.setAttribute('aria-hidden', 'true');
    short.textContent = 'Checking…';
    node.replaceChildren(full, short);
    return;
  }
  clearOpeningCheck(node);
  const split = compact && sign === 'saving' ? message.indexOf(' — ') : -1;
  if (split < 0) {
    // The same words can move between a split save, a receipt and plain text.
    if (node.firstElementChild || node.textContent !== message) node.textContent = message;
    return;
  }
  if (node.childNodes?.length === 2 && node.firstChild.nodeType === 3 &&
      node.firstChild.data === message.slice(0, split) && node.lastChild.tagName === 'SPAN' &&
      node.lastChild.textContent === message.slice(split)) return;
  const detail = node.ownerDocument.createElement('span');
  detail.textContent = message.slice(split);
  node.replaceChildren(message.slice(0, split), detail);
}

// The docked pencil can grow above the writing when a tab reveals recovery,
// people or attachments. Watch the whole grid, including the hosted Reply.
function watchDockedGrowth(root) {
  const doc = root.ownerDocument, win = doc.defaultView;
  const docked = () => root.matches('#messages > #new-message-sheet:not([open]) > #inline-composer');
  let height = 0, frame, pressed;
  // File drops can leave focus elsewhere, as can WebKit buttons and file pickers.
  const gestures = ['click', 'change', 'drop'];
  const activate = event => {
    if (!docked() || event.type === 'drop' && !event.dataTransfer?.files.length) return;
    // A fast file selection can replace the taller + panel in one layout.
    // Compare with the folded composer just before the new files arrive.
    if (event.type === 'change' && event.target.type === 'file') height = root.getBoundingClientRect().height;
    pressed?.();
    pressed = afterPaint(win, () => { pressed = null; });
  };
  for (const type of gestures) root.addEventListener(type, activate, true);
  const observer = new win.ResizeObserver(([entry]) => {
    const previous = height;
    height = docked() ? entry.borderBoxSize?.[0]?.blockSize ?? entry.contentRect.height : 0;
    if (!previous || height <= previous || !(root.contains(doc.activeElement) || pressed)) return;
    // Measure after the hosted Reply has anchored its own image strip.
    if (frame != null) win.cancelAnimationFrame(frame);
    frame = win.requestAnimationFrame(() => {
      if (!docked() || root.inert || !root.getClientRects().length || doc.querySelector('dialog:modal')) return;
      const box = root.getBoundingClientRect(), viewport = win.visualViewport;
      const top = viewport?.offsetTop ?? 0, bottom = top + (viewport?.height ?? win.innerHeight);
      if (box.top >= bottom || box.top + previous <= top) return;
      // Leave space below the controls without losing the top of a box that fits.
      const spare = bottom - top - box.height;
      const gap = spare < 0 ? 24 : Math.min(24, spare);
      const by = Math.ceil(box.bottom + gap - bottom);
      if (by > 0) win.scrollBy({ top: by, behavior: 'instant' });
    });
  });
  observer.observe(root);
  return () => {
    observer.disconnect();
    for (const type of gestures) root.removeEventListener(type, activate, true);
    pressed?.();
    if (frame != null) win.cancelAnimationFrame(frame);
  };
}

// The inline DOM adapter shares the existing registry/session/upload owners.
// It has no source body, note editor or retry scheduler of its own.
export class InlineComposer {
  constructor(callbacks, { root = document.querySelector('#inline-composer'), prefix = 'inline-', cardReply = false, outcome = false } = {}) {
    this.callbacks = callbacks; this.root = root; this.prefix = prefix; this.cardReply = cardReply; this.outcome = outcome;
    this.field = this.$('writing-body');
    if (cardReply) {
      this.coverQuoteLabel = root.ownerDocument.createElement('div');
      this.coverQuoteLabel.className = 'cover-quote-attribution';
      this.coverQuoteLabel.hidden = true;
      this.field.before(this.coverQuoteLabel);
    }
    const chip = !cardReply && !outcome ? this.$('wiki-subject') : null;
    if (chip) {
      this.wikiSubjectChip = chip;
      chip.onclick = () => {
        const editor = this.editor;
        if (!this.admits() || this.state().readOnly || !editor?.draft.wiki_subject) return;
        if (this.discardEmptyWikiMessage()) this.paintRecipients();
        else {
          editor.edit({ wiki_subject: null });
          this.callbacks.edit(editor, this.presentation);
        }
        this.paintStatus();
        this.field.focus();
      };
    }
    this.kind = this.defaultKind(); this.notebookJobs = new WeakMap();
    this.noteTarget = ''; this.notePages = [];
    this.$('note-page')?.addEventListener('change', () => {
      const value = this.$('note-page').value;
      if (!this.admits() || this.pageBusy() || value && !this.notePages.some(page => page.id === value)) return;
      this.noteTarget = value;
      this.noteChoiceOpening = this.opening;
      const key = this.notePageKey();
      if (key) try {
        const storage = this.root.ownerDocument.defaultView.localStorage;
        if (value) storage.setItem(key, value);
        else storage.removeItem(key);
      } catch {}
      this.clearPageReadNotice();
      this.paintStatus();
    });
    this.kinds = outcome ? ['message'] : ['message', 'note-card'];
    if (outcome) this.$('kind-note-card').hidden = true;
    if (!cardReply && callbacks.search) {
      this.kinds.push('search');
      this.search = new PencilSearch({
        panel: this.$('search-panel'), input: this.$('search-query'), list: this.$('search-results'), status: this.$('search-status'),
        scope: this.$('search-scope'),
        tab: this.$('kind-search'), read: callbacks.search.read, scopeName: callbacks.search.scopeName,
        outcomes: callbacks.search.outcomes, factCard: callbacks.search.factCard, watchFacts: callbacks.search.watchFacts,
        research: callbacks.search.research,
        modeTab: event => pencilModeTab(event, this),
        actorName: callbacks.search.actorName, outcomeColor: callbacks.search.outcomeColor,
        current: () => this.mode === 'search' && !this.root.hidden && this.root.isConnected && this.admits(),
        open: (row, options) => {
          if (!options.newTab) {
            this.mode = this.kind;
            // An in-place destination owns focus after activation.
            this.popped = false;
            this.sheet?.close();
            this.paintKind();
          }
          return callbacks.search.open(row, options);
        },
      });
      this.searchInput = new PencilInput(this, { field: this.search.input });
    }
    if (!cardReply && callbacks.conversation) {
      this.conversation = new PencilConversation({ ...callbacks.conversation, changed: () => {
        if (!this.disposed) this.paintStatus();
      } });
      const earlier = this.$('earlier-post');
      earlier.hidden = true;
      this.conversation.earlierPost.then(href => {
        if (!href || this.disposed) return;
        earlier.querySelector('a').href = href;
        earlier.hidden = false;
      });
    }
    for (const kind of this.kinds) this.bindKindTab(kind);
    // The Reader's composer, with no message above it (docs/reader.md).
    // Naming someone on a phone: the who panel's named chips and + Someone,
    // then the naming sheet (docs/reader.md).
    this.naming = { opener: this.$('recipient-open'), sheet: this.$('recipient-sheet'), field: this.$('recipient-input'),
      back: [this.$('recipient-back'), this.$('recipient-done')], named: this.$('recipient-named'), add: name => this.addName(name),
      names: () => this.names() };
    this.$('recipient-everyone').onclick = () => this.addressEveryone();
    this.bar = new ComposeBar({ root: this.root, field: this.field, notice: this.$('notice'), panels: { who: this.$('who-panel'), plus: this.$('plus-panel') },
      openers: { who: this.$('who-chip'), plus: this.$('plus-button') }, taller: this.$('taller-field'), editor: () => this.editor, naming: this.naming,
      changed: (_state, panel) => { if (panel === 'who' && this.editor) this.paintRecipients(); } });
    // New dossier in the Dossiers heading pops this composer up on its
    // own, ready to type; Escape, ✕ or a press outside puts it back in its
    // place in the feed, just above More (reply-stacks.mjs), its writing kept. Shown only where the composer is
    // (aim.css), so it is never one more row of buttons.
    this.sheet = cardReply ? null : document.querySelector('#new-message-sheet');
    if (!cardReply && !outcome) this.stopDockedGrowth = watchDockedGrowth(root);
    if (callbacks.designAuthor) {
      this.designPicker = new CardDesignPicker({
        toggle: this.$('design'), panel: this.$('design-options'), mobile: this.$('design-mobile'),
        preview: document.querySelector('#inline-design-preview'),
        sheet: this.sheet,
      });
    }
    this.useLayout(callbacks.instanceId);
    this.syncWidthPlacement = this.sheet ? composerWidth(this.sheet, () => this.layout) : null;
    if (this.sheet) this.sheetHeight = new PencilHeight(this.sheet, this.root, height => {
      this.resetSheetHeight();
      this.sheetHeight.paint(height);
      if (height === null) this.bar.fit();
      this.trackSheetHeight();
    });
    const headerPencil = !cardReply && !outcome ? document.querySelector('#new-message') : null;
    headerPencil?.addEventListener('click', () => {
      // Closing a phone sheet returns focus to its visible opener.
      const returnFocus = headerPencil.checkVisibility?.({ visibilityProperty: true }) === false
        ? document.activeElement : headerPencil;
      this.pop('message', { returnFocus });
    });
    callbacks.headerNote?.addEventListener('click', () => {
      this.pop('note-card', { returnFocus: callbacks.headerNote });
    });
    // Put back by the person (✕, Escape, a press outside), the composer folds to its line while still up, so it
    // comes back into its place at the height its holder kept there, and no card behind it moves (item 589).
    const putBack = () => { if (this.sheet?.classList.contains('notebook-mode')) return; this.bar.fold(); this.sheet?.close(); };
    if (!cardReply) document.querySelector('#new-message-close')?.addEventListener('click', putBack);
    this.sheet?.addEventListener('cancel', event => { if (!event.defaultPrevented) this.bar.fold(); });
    // A pencil opening restores focus to its trigger, usually New message.
    // A Notebook page restores its own focus and leaves `popped` false.
    this.sheet?.addEventListener('close', () => {
      if (this.disposed || this.sheet.open) return; // A newer opening owns a delayed close event.
      this.dismissMove?.();
      this.pencilReplyFocus = null;
      this.sheetHeight.close();
      this.resetSheetHeight();
      const sent = this.sentClosing; this.sentClosing = null;
      const sending = sent && sent.opening === this.opening;
      const popped = this.popped; this.popped = false; this.opening = Symbol(); this.noteTarget = '';
      const dockedDossier = this.popDockedDossier; this.popDockedDossier = null;
      this.mode = this.defaultKind();
      // Keep a deliberately chosen docked Dossier visible while there is
      // still writing or a refusal there. The sheet's default is independent.
      if (!sending && this.mode === 'dossier-reply' && dockedDossier === this.editor && this.hasDockedDossier())
        this.mode = 'message';
      this.kind = this.mode === 'dossier-reply' ? 'message' : this.mode;
      const returnFocus = this.popReturnFocus; this.popReturnFocus = null;
      this.popSent = null;
      this.resourceSent = null;
      const discardedWikiMessage = !sending && this.discardEmptyWikiMessage();
      if ((this.firstOfferEditor && this.clearFirstOffer()) || discardedWikiMessage) this.paintRecipients();
      if (returnFocus === headerPencil || returnFocus === callbacks.headerNote) returnFocus?.setAttribute('aria-expanded', 'false');
      if (sending) sent.closedOpening = this.opening;
      this.destinationPick?.close();
      this.paintStatus();
      this.bar.fold();
      // The native close event can arrive after a recovery landing has
      // already focused its unread card. Leave newer focus where it landed.
      const active = document.activeElement;
      if (popped && !sending && (active === this.popOpener || active === document.body || this.sheet.contains(active))) {
        const opener = returnFocus?.isConnected && returnFocus.getClientRects().length ? returnFocus : document.querySelector('#new-message');
        opener?.focus({ preventScroll: true });
      }
      this.callbacks.composerClosed?.();
    });
    // Only a press that starts and ends on the sheet's backdrop puts it back.
    let outside = null;
    this.sheet?.addEventListener('pointerdown', event => {
      outside = event.target === this.sheet ? {
        star: this.callbacks.starBehindComposerBackdrop?.(event),
        compose: this.popped && topicBehindPencil(this.root.ownerDocument, event),
      } : null;
    });
    this.sheet?.addEventListener('click', event => {
      const press = outside;
      outside = null;
      if (!press || event.target !== this.sheet) return;
      putBack();
      if (!this.sheet.open && press.star) {
        // The pressed star may also be the keyboard opener. Its new focus
        // belongs to the window load. Keep popReturnFocus for aria-expanded.
        if (this.callbacks.composerBackdropClicked?.(event, press.star)) this.popOpener = null;
      } else if (!this.sheet.open && press.compose) press.compose(event);
    });
    this.sheet?.addEventListener('wheel', event => this.scrollRail(event), { passive: false });
    if (!cardReply) this.pencilInput = new PencilInput(this);
    this.input=new WritingInput({field:this.field,editor:()=>this.editor,admits:()=>this.admits(),readOnly:()=>this.state().readOnly,
      fieldWords: writingWords, draftBody: (editor, words) => withLinks(words, knowledgeLinks(editor)),
      members:()=>this.members(),mentions:()=>this.kind==='message',
      broadcast:()=>broadcastChoice(this),
      changed: editor => {
        this.clearAgentSendReceipt?.();
        this.clearRoutedReceipt();
        this.addressAgentDay(editor);
        this.callbacks.edit(editor, this.presentation);
        if (this.bar.panel === 'who') this.paintRecipients();
        this.paintStatus({ choiceLast: true });
        this.images?.update();
        this.destinationPick?.update();
      },
    });
    // #img lists the topic's recent images under the writing (image-pick.mjs).
    this.images = new ImagePick({ field: this.field, host: this.field,
      admits: () => this.admits() && !this.state().readOnly && Boolean(this.callbacks.images),
      load: () => this.callbacks.images(this.editor), thumb: item => this.callbacks.imageBytes(item),
      choose: item => this.pickImage(item) });
    if (this.conversation) {
      const { api, bootstrap } = callbacks.conversation;
      this.destinationPick = new PencilDestination({
        field: this.field, api, instance: bootstrap.instance_id,
        source: () => this.presentation?.topic.id,
        admits: () => this.sheet.open && this.popped && this.destinationMode() &&
          !this.conversation.pending && !this.state().readOnly,
        choose: (target, query) => this.applyDestination(target, query),
      });
      this.$('post-destination').onclick = () => this.clearPostDestination();
    }
    if (!cardReply && callbacks.sendHistory) this.historyField = new HistoryField({
      field: this.field, host: this.field.parentNode, history: callbacks.sendHistory,
      key: () => this.pencilHistoryKey(),
      blocked: () => Boolean(this.input.mentions?.open || this.images.open || this.destinationPick && !this.destinationPick.list.hidden),
    });
    this.field.addEventListener('focus', () => { if (!this.pencilInput?.resetting) this.checkClipboard(); });
    this.windowFocus = () => { if (!this.root.hidden && this.root.isConnected) this.checkClipboard(); };
    window.addEventListener('focus', this.windowFocus);
    this.field.addEventListener('keydown', event => {
      if (this.routedReceipt && (['Enter', 'Backspace', 'Delete'].includes(event.key) ||
          event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey)) {
        this.clearRoutedReceipt();
        this.paintStatus();
      }
      if (this.images.key(event) || this.destinationPick?.key(event) || this.input.writingKey(event) ||
          this.historyField?.keydown(event) || (!this.cardReply && pencilWritingKey(event, this))) return;
      if (event.key === 'Enter' && (event.metaKey || this.agentDay && event.ctrlKey ||
          this.direct && !event.shiftKey && !event.altKey && !event.defaultPrevented) && !event.isComposing && event.keyCode !== 229) {
        event.preventDefault();
        if (!event.repeat) this.send();
      }
    });
    if (!cardReply) {
      const host = this.$('center-dossier-reply');
      if (host) bindPencilReplyTab(host, this);
      this.pencilKey = event => pencilKey(event, this);
      this.root.ownerDocument.addEventListener('keydown', this.pencilKey, true);
    }
    this.field.addEventListener('paste', event => this.paste(event));
    listenForFileDrop(this.field, () => this.admits() && !this.state().addDisabled, async files => {
      const p = this.presentation, editor = this.editor;
      try {
        const uploads = this.callbacks.uploads(editor);
        await uploads.chooseFiles(this.reserveFiles(uploads, p, editor), files);
      } catch (error) { this.notice(error, p, editor); }
      finally { this.paintStatus(); }
    });
    showFilePickerHint(this.$('plus-panel')?.querySelector('.plus-path-hint'));
    this.$('send').onclick = () => this.send();
    this.$('choose-image').onclick = () => this.chooseFile();
    this.$('add-image').onclick = async () => {
      const p = this.presentation, editor = this.editor;
      if (!this.admits() || this.state().addDisabled) return;
      if (this.pasteReady) {
        const file = await clipboardImage();
        if (!this.admits(p, editor)) return;
        if (file) await this.addImages([namedPastedImage(file)]);
        else { this.pasteReady = false; this.paintStatus(); }
      }
    };
    this.chooseFile = () => {
      const p = this.presentation, editor = this.editor;
      if (!this.admits(p, editor) || this.state().addDisabled) return;
      try {
        const uploads = this.callbacks.uploads(editor), token = this.reserveFiles(uploads, p, editor);
        this.imagePicker = { uploads, token, p, editor }; this.$('image-file').value = '';
        this.paintStatus(); this.$('image-file').click();
      } catch (error) { this.notice(error, p, editor); }
    };
    this.$('cancel-image').onclick = () => {
      if (!this.admits()) return;
      this.cancelPicker(); this.$('choose-image').focus();
    };
    this.$('image-file').addEventListener('cancel', () => this.cancelPicker());
    this.$('image-file').onchange = async event => {
      const picker = this.imagePicker, files = [...(event.target.files ?? [])]; this.imagePicker = null;
      if (!picker) return;
      try { await picker.uploads.chooseFiles(picker.token, files); }
      catch (error) { this.notice(error, picker.p, picker.editor); }
      finally { this.paintStatus(); }
    };
    this.$('review-versions').onclick = () => { if (this.admits()) this.callbacks.review(this.editor, this.presentation, this.$('review-versions')); };
    this.$('retry').onclick = async () => {
      this.$('retry').disabled = true;
      try { await this.callbacks.retry(this.presentation); } finally { this.$('retry').disabled = false; }
    };
  }
  $(name) { return this.root.querySelector(`#${this.prefix ?? 'inline-'}${name}`); }
  get editor() { return this.presentation?.editors.reply; }
  dispose() {
    this.clearDossierReceipt();
    this.clearRoutedReceipt();
    this.dismissMove?.();
    this.clearAgentSendReceipt?.();
    this.resetSheetHeight({ resetWidth: true });
    this.disposed = true; this.sendOpening = null; window.removeEventListener('focus', this.windowFocus);
    if (this.pencilKey) this.root.ownerDocument.removeEventListener('keydown', this.pencilKey, true);
    this.pencilInput?.dispose(); this.searchInput?.dispose(); this.search?.dispose();
    this.historyField?.dispose();
    this.destinationPick?.dispose();
    this.designPicker?.dispose();
    this.stopDockedGrowth?.();
    this.sheetHeight?.dispose();
    this.bar.dispose(); this.images.close(); this.input?.mentions?.dispose();
  }
  admits(p = this.presentation, editor = this.editor) { return Boolean(!this.disposed && editor && this.callbacks.admits(p, editor)); }
  pageJobs(editor = this.editor) { return this.notebookJobs.get(editor) ?? []; }
  pageBusy() { return this.pageJobs().some(job => job.busy); }
  waitingImageSend() {
    const send = this.imageSend;
    return Boolean(send && send.opening === this.opening && send.presentation === this.presentation &&
      send.editor === this.editor && send.mode === this.mode && !this.root.hidden &&
      this.root.isConnected !== false && send.sheetOpen === this.sheet?.open &&
      (!send.host || (send.host.opening === send.hostOpening && send.host.sheet.open === send.hostOpen &&
        send.host.hostedReplyField === this.field)));
  }
  // A card reply can also live outside the sheet. Only the currently hosted
  // field has a Dossier tab to move to.
  enableReplyDestinations(pencil) {
    this.replyPencil = pencil;
    if (this.destinationPick || !pencil.conversation) return;
    const { api, bootstrap } = pencil.callbacks.conversation;
    this.destinationPick = new PencilDestination({
      field: this.field, api, instance: bootstrap.instance_id,
      source: () => pencil.presentation?.topic.id,
      admits: () => pencil.dossierPencilOpen && pencil.hostedReplyField === this.field &&
        this.admits() && !this.state().readOnly && pencil.admits() && !pencil.state().readOnly,
      choose: (target, query) => pencil.moveReplyToDossier(this, target, query),
    });
  }
  async moveReplyToDossier(reply, target, { start, end }) {
    const from = reply.editor, source = reply.presentation, draft = from.draft;
    const editor = this.editor, p = this.presentation;
    const registry = this.callbacks.conversation.replyRegistry();
    const available = () => registry.ownsInlineDraft(p, editor) && reply.admits(source, from);
    if (!available() || needsReview(editor) || needsReview(from)) {
      reply.notice('Review your drafts before moving this reply.');
      return;
    }
    if (holdsWriting(editor.draft) || dossierOccupied(editor) || this.conversation.pending) {
      reply.notice('Dossier already has a draft. Open it ⌥D');
      return;
    }
    const opening = this.opening, cycle = from.clientCycleId, destinationCycle = editor.clientCycleId;
    const owned = () => available() && this.opening === opening && from.clientCycleId === cycle &&
      editor.clientCycleId === destinationCycle &&
      !this.conversation.pending;
    const current = options => owned() && !needsReview(editor, options) && !needsReview(from, options);
    const before = draft.body;
    const work = reply.callbacks.uploads?.(from)?.selectionWork?.();
    if (work) await Promise.allSettled(work.tasks);
    if (!current() || draft.body !== before || dossierOccupied(editor)) return;
    if (imageBarrier(from)) {
      reply.notice(imageBarrier(from));
      return;
    }
    const version = from.localVersion, destinationVersion = editor.localVersion;
    const { body, caret, restore } = replyBody(draft, { start, end });
    // A default recipient belongs to the old thread. Carry deliberate names.
    const addressees = draft.intent == null && draft.whisper == null
      ? draft.addressees.filter(name => !from.offered?.includes(name)) : draft.addressees;
    const members = reply.members(from);
    const names = moveNames({ ...draft, body, addressees }, members);
    let people;
    if (names.length) {
      try { people = await destinationPeople(this.callbacks.conversation, target, names); }
      catch (error) {
        reply.notice(Error('Couldn’t check who is there. Your reply hasn’t moved.', { cause: error }), source, from);
        return;
      }
    }
    if (!current() || version !== from.localVersion || destinationVersion !== editor.localVersion ||
        imageBarrier(from) || dossierOccupied(editor) || this.mode !== 'dossier-reply') return;
    const original = { quotes: draft.quotes, addressees: draft.addressees, intent: draft.intent,
      whisper: draft.whisper, mention_exclusions: draft.mention_exclusions };
    const { patch, losses } = planMove({ ...draft, body, addressees }, { to: target, names, members, people,
      label: this.callbacks.actorLabel, privateReply: whisperDraft(draft, source.source.whisper) });
    if (!this.chooseKind('message')) return;
    this.dismissMove?.();
    const paint = composer => {
      composer.drawEditor();
      composer.paintRecipients();
      composer.paintStatus();
    };
    // Retain the ready media under the receiving editor's cycle. Never move
    // a local byte pointer or an in-flight upload between journals.
    const copyImages = (sender, receiver, owner) => {
      if (!sender.draft.attachments.length) return;
      const verified = new Map(currentImages(sender).map(e => [e.association.media_id, e.ready_descriptor]));
      owner.callbacks.uploads(receiver).useVerifiedRetained(verified);
    };
    const clear = async (owner, e, stillCurrent, undo) => {
      if (!undo?.emptied) {
        const ids = currentImages(e).map(image => image.selection_id);
        const empty = () => {
          e.edit({ ...noWriting(), pencil_destination: null });
          if (undo) { undo.emptied = true; undo.dossier = e.localVersion; }
        };
        if (ids.length) {
          if (!await owner.callbacks.uploads(e).consume(ids, stillCurrent, empty)) return false;
        } else if (stillCurrent()) empty();
        else return false;
      }
      paint(owner);
      await registry.edited(e);
      await registry.flush(e);
      return true;
    };
    editor.receive({ ...noWriting(), body, addressees, caret, attachments: draft.attachments,
      intent: draft.intent ?? null, whisper: draft.whisper ?? null,
      mention_exclusions: draft.mention_exclusions ?? null, ...patch });
    const moved = { ...editor.draft };
    const restoreReply = async undo => {
      if (undo?.reply === undefined) {
        const words = restore(editor.draft.body);
        from.receive({ ...undoMove(editor.draft, original, moved), body: words, attachments: editor.draft.attachments,
          caret: { start: words.length, end: words.length } });
        if (undo) undo.reply = from.localVersion;
        copyImages(editor, from, reply);
        paint(reply);
      }
      await registry.edited(from);
    };
    // Neither side can send, change tabs or accept another pick while the
    // two journals are handing over the writing, including during Undo.
    const hold = busy => {
      this.destinationClearing = busy ? editor : null;
      reply.destinationClearing = busy ? from : null;
      if (this.admits(p, editor)) this.paintStatus();
      if (reply.admits(source, from)) reply.paintStatus();
    };
    const copy = editor.localVersion;
    let rolledBack = false;
    hold(true);
    try {
      copyImages(from, editor, this);
      paint(this);
      this.field.focus({ preventScroll: true });
      this.field.setSelectionRange(caret.start, caret.end);
      this.notice('');
      // In either direction, save a durable copy before clearing the original.
      await registry.edited(editor);
      const cleared = !imageBarrier(editor) && !imageBarrier(from) &&
        await clear(reply, from, () => current() && from.localVersion === version);
      // A Reply save can conflict before or during the clear. Keep the
      // conflict for review without leaving a public copy ready to send.
      const ownCopy = () => owned() && !needsReview(editor) && editor.localVersion === copy;
      if ((!cleared || needsReview(from)) && ownCopy()) {
        if (cleared && !holdsWriting(from.draft)) await restoreReply();
        if (!cleared || !imageBarrier(from)) rolledBack = await clear(this, editor, ownCopy);
      } else if (from.dirty) this.notice('Dossier has your writing. Check Reply before leaving this page.', p, editor);
    } catch (error) { this.notice(error, p, editor); }
    finally { hold(false); }
    if (rolledBack && owned()) {
      this.chooseKind('dossier-reply');
      reply.notice('Your reply hasn’t moved. Review the saved drafts.', source, from);
      return;
    }
    // A journal write may fail after the in-memory copy or clear. Retry
    // only our own two versions, without reapplying the move over new edits.
    const cleared = from.localVersion;
    let undo;
    const canReturn = options => current(options) && !this.postingSelected && !this.conversation.sending &&
      (undo ? from.localVersion === undo.reply && editor.localVersion === undo.dossier :
        from.localVersion === cleared && !dossierImage(from) && editor.draft.pencil_destination?.topicId === target.topicId);
    if (!canReturn()) return;
    offerMove(this, losses, async () => {
      if (!canReturn({ retryJournal: Boolean(undo) })) return;
      this.cancelDestinationLookup?.();
      hold(true);
      try {
        // Only a successful journal write clears the storage error. No
        // further transfer is allowed until both drafts are recoverable.
        const retry = [from, editor].filter(e => e.journalError);
        if (retry.length) await Promise.all(retry.map(e => registry.persistLocal(e)));
        if (!canReturn()) return;
        const uploading = this.callbacks.uploads?.(editor)?.selectionWork?.();
        if (uploading) await Promise.allSettled(uploading.tasks);
        if (!canReturn()) return;
        const barrier = imageBarrier(editor) || imageBarrier(from);
        if (barrier) { this.notice(barrier, p, editor); return; }
        if (!undo) {
          if (holdsWriting(from.draft) && (from.localVersion !== version || editor.draft.body !== body)) return;
          undo = { dossier: editor.localVersion, reply: holdsWriting(from.draft) ? version : undefined };
        }
        if (!undo.emptied) await restoreReply(undo);
        if (!canReturn() || imageBarrier(from) || !await clear(this, editor, canReturn, undo)) return;
      } catch (error) { this.notice(error, p, editor); return; }
      finally { hold(false); }
      if (canReturn()) return this.chooseKind('dossier-reply');
    });
  }
  destinationMode() {
    return !this.agentDay && (this.mode ?? this.kind) === 'message';
  }
  selectedPost() {
    const conversation = this.conversation;
    if (!this.destinationMode()) return null;
    if (conversation?.pending) return conversation.pending.target ?? null;
    return this.editor?.draft.pencil_destination ?? this.defaultDestination;
  }
  clearDossierReceipt() {
    const receipt = this.dossierReceipt;
    if (!receipt) return;
    clearTimeout(receipt.timer);
    receipt.button.remove();
    this.dossierReceipt = null;
  }
  showDossierReceipt(id) {
    this.clearDossierReceipt();
    const host = this.$('sent-dossier');
    const button = host.ownerDocument.createElement('button');
    button.type = 'button';
    button.textContent = 'Sent · Show';
    button.setAttribute('aria-label', 'Sent · Show sent dossier');
    const receipt = this.dossierReceipt = { button };
    button.onclick = () => {
      if (this.dossierReceipt === receipt && this.admits()) this.callbacks.showSentDossier(id);
    };
    host.append(button);
    receipt.timer = setTimeout(() => {
      if (this.dossierReceipt !== receipt) return;
      if (button === host.ownerDocument.activeElement)
        button.addEventListener('blur', () => { if (this.dossierReceipt === receipt) this.clearDossierReceipt(); }, { once: true });
      else this.clearDossierReceipt();
    }, 10_000);
  }
  clearRoutedReceipt() {
    if (!this.routedReceipt) return;
    clearTimeout(this.routedReceipt.timer);
    this.routedReceipt = null;
  }
  showRoutedReceipt(receipt) {
    this.clearRoutedReceipt();
    this.routedReceipt = receipt;
  }
  paintRoutedReceipt(status, receipt) {
    clearOpeningCheck(status);
    if (receipt.link && status.contains(receipt.link)) return;
    const label = status.ownerDocument.createElement('span');
    label.textContent = 'Sent to ' + destinationName(receipt.target);
    const link = status.ownerDocument.createElement('a');
    link.id = 'inline-post-destination-open';
    link.textContent = 'Open dossier';
    link.href = receipt.href;
    receipt.link = link;
    status.dataset.save = 'sent';
    status.ariaLabel = null;
    status.replaceChildren(label, ' · ', link);
    // A recovered send can confirm while the opening version scan still
    // owns the status. Count ten seconds from the first visible receipt.
    receipt.timer ??= setTimeout(() => {
      if (this.routedReceipt !== receipt) return;
      const focused = status.ownerDocument.activeElement === receipt.link;
      this.clearRoutedReceipt();
      this.paintStatus();
      if (focused) this.field.focus({ preventScroll: true });
    }, 10_000);
  }
  async clearPostDestination() {
    const p = this.presentation, editor = this.editor;
    if (this.state().readOnly || this.conversation.pending) return;
    const target = editor.draft.pencil_destination;
    this.defaultDestination = null;
    if (!target) {
      this.paintRecipients();
      this.paintStatus();
      this.field.focus({ preventScroll: true });
      return;
    }
    this.dismissMove?.();
    editor.edit({ pencil_destination: null });
    this.destinationClearing = editor;
    this.notice('');
    this.paintStatus();
    try {
      if (!await this.callbacks.conversation.keepDraft(p, editor)) throw Error('Could not clear the destination. Your draft is kept.');
    } catch (error) {
      editor.edit({ pencil_destination: target });
      this.notice(error, p, editor);
    } finally {
      this.destinationClearing = null;
      if (this.admits(p, editor)) {
        this.paintRecipients();
        this.paintStatus();
        this.field.focus({ preventScroll: true });
      }
    }
  }
  state() {
    const selected = this.selectedPost();
    const waiting = this.waitingImageSend();
    const note = this.kind === 'note-card', busy = waiting || this.destinationClearing === this.editor || this.pageBusy() ||
      selected && (this.conversation.sending || this.conversation.checking || this.postingSelected === this.editor);
    const active = this.admits(), writable = active && this.callbacks.writable?.(this.editor) !== false;
    const canWait = writable && !busy && (!selected || !this.conversation.pending);
    const imageWork = canWait ? this.callbacks.uploads?.(this.editor)?.selectionWork?.() : null;
    const state = writingState(this.editor, { active, writable, note, imageWork: Boolean(imageWork),
      status: this.callbacks.status, sign: this.callbacks.sign });
    state.imageWork = imageWork;
    if (waiting || imageWork && !state.sendDisabled) {
      state.message = waiting ? 'Sending…' : 'Uploading images…';
      state.sign = '';
    }
    if (note && this.noteTarget && !imageWork && !this.editor.draft.body.trim() && !this.editor.draft.attachments.length)
      state.sendDisabled = true;
    const barrier = note && imageBarrier(this.editor);
    if (barrier && !imageWork) { state.sendDisabled = true; state.message = barrier; state.sign = ''; }
    state.sendDisabled ||= Boolean(busy || (note && (this.noteDestinationUnconfirmed() || this.callbacks.notebook?.mayWrite !== true ||
      state.readOnly || !this.editor.context.topicId || this.editor.submissions.some(s => s.status === 'preparing' && !s.detached))));
    state.readOnly ||= Boolean(busy); state.addDisabled ||= Boolean(busy);
    if (selected && this.conversation.pending) state.sendDisabled = Boolean(!active || state.readOnly ||
      this.editor.authorityRecovery || this.editor.unavailable);
    // An outcome has no local Dossier sender. Clearing the chip requires a new choice.
    if (this.outcome && this.mode === 'message' && !selected) state.sendDisabled = true;
    if (this.conversation?.pending?.target) {
      // Other writing can resume after this exact post's receipt is settled.
      state.readOnly = state.addDisabled = true;
      if (!selected) state.sendDisabled = true;
    }
    const day = this.agentDay;
    if (day && (day.editor !== this.editor || !day.current() || this.callbacks.seatEnded?.(day.id)
      || this.callbacks.reach?.(day.id)?.reachable !== true || !this.agentDayDraftFits(this.editor, day.id))) {
      state.readOnly = state.addDisabled = state.sendDisabled = true;
    }
    return state;
  }
  bindKindTab(kind) {
    const button = this.$('kind-' + kind);
    button?.addEventListener('click', () => {
      const leavingSearch = this.mode === 'search' && kind !== 'search';
      if (this.chooseKind(kind, { fromStrip: leavingSearch }) && leavingSearch && !this.pencilOwnsTabFocus)
        button.focus({ preventScroll: true });
    });
    button?.addEventListener('keydown', event => {
      if (event.isComposing || event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
        event.preventDefault(); event.stopPropagation();
        if (!event.repeat) reach(button, event.key === 'ArrowUp' ? 'up' : 'down');
        return;
      }
      if (event.key === 'Escape' && !this.sheet?.open) {
        event.preventDefault(); event.stopPropagation(); this.mainField().focus(); return;
      }
      const kinds = this.kinds.filter(kind => !this.$('kind-' + kind).disabled);
      const index = kinds.indexOf(kind);
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? kinds.length - 1
        : event.key === 'ArrowRight' ? Math.min(index + 1, kinds.length - 1)
        : event.key === 'ArrowLeft' ? Math.max(index - 1, 0) : null;
      if (next === null) return;
      event.preventDefault(); event.stopPropagation();
      if (!event.repeat && next !== index && this.chooseKind(kinds[next], { fromStrip: true }) && !this.pencilOwnsTabFocus)
        this.$('kind-' + kinds[next]).focus();
    });
  }
  // Only the single-dossier center supplies a Reply destination.
  defaultKind() { return this.dossierReply ? 'dossier-reply' : 'message'; }
  hasDockedDossier() {
    const editor = this.editor;
    return Boolean(editor && (dossierOccupied(editor) || editor.conflict || editor.sendConflict ||
      this.$('notice')?.hidden === false));
  }
  // A late post can change the center while the next draft is being written.
  get writingDossier() {
    return (this.mode ?? this.kind) === 'message' && (this.sheet?.open ||
      this.root.ownerDocument.activeElement === this.field && holdsWriting(this.editor?.draft));
  }
  setDossierReply(target, { afterFirstPaint = false } = {}) {
    if (this.dossierReply?.root === target?.root) return;
    this.pencilReplyFocus = null;
    this.dossierReply = target;
    const tab = this.$('kind-dossier-reply');
    if (target && !tab) {
      const button = this.root.ownerDocument.createElement('button');
      button.id = `${this.prefix ?? 'inline-'}kind-dossier-reply`;
      button.type = 'button';
      button.textContent = 'Reply';
      button.setAttribute('role', 'tab');
      button.setAttribute('aria-controls', this.$('mode-panel').id);
      this.$('kind').prepend(button);
      this.kinds.unshift('dossier-reply');
      this.bindKindTab('dossier-reply');
    } else if (!target && tab) {
      tab.remove();
      this.kinds = this.kinds.filter(kind => kind !== 'dossier-reply');
    }
    let heldHeight = 0;
    if (afterFirstPaint) {
      const width = this.root.ownerDocument.defaultView.innerWidth;
      const footprint = this.replyFootprint?.width === width ? this.replyFootprint : this.shownReplyFootprint;
      heldHeight = footprint?.width === width ? footprint.height : this.root.offsetHeight;
    }
    const host = this.$('center-dossier-reply');
    if (host) {
      // Retire this mount while its editor read is still cancellable.
      host.replaceChildren();
      host.hidden = true;
    }
    const mode = this.mode ?? this.kind;
    if (target && (mode === 'dossier-reply' || mode === 'message' && !this.writingDossier)) {
      this.mode = 'dossier-reply';
      this.kind = 'message';
    } else if (!target && mode === 'dossier-reply') {
      this.mode = this.kind = 'message';
    }
    if (!afterFirstPaint || this.mode !== 'dossier-reply') this.paintStatus();
    else {
      // Switch the writing surface immediately. Its editor can follow the card.
      if (this.root.dataset.kind !== this.mode) this.root.dataset.kind = this.mode;
      // The box keeps its height until then, so it doesn't fold and spring back.
      if (heldHeight) this.root.style.minBlockSize = heldHeight + 'px';
      afterPaint(this.root.ownerDocument.defaultView, () => () => {
        if (!this.disposed && this.dossierReply === target) this.paintStatus();
      });
    }
  }
  dossierReplyReady(resting) {
    this.root.style.minBlockSize = '';
    const field = this.hostedReplyField;
    const request = this.pencilReplyFocus;
    this.pencilReplyFocus = null;
    if (field && request && this.dossierPencilOpen && this.opening === request.opening &&
        this.root.ownerDocument.activeElement === request.active) this.focusPencilTab();
    // Learn the height when the editor is ready. Reusing it on put-away
    // avoids forcing the old and new boxes through layout in the gesture.
    if (field) {
      const width = this.root.ownerDocument.defaultView.innerWidth;
      this.shownReplyFootprint = { width, height: this.root.offsetHeight };
      if (resting) this.replyFootprint = this.shownReplyFootprint;
    }
  }
  get dossierPencilOpen() { return Boolean(this.sheet?.open && this.callbacks.oneDossierMode?.()); }
  get pencilOwnsTabFocus() {
    return this.dossierPencilOpen;
  }
  focusWritingEnd(field) {
    field.focus({ preventScroll: true });
    field.setSelectionRange(field.value.length, field.value.length);
  }
  focusPencilTab() {
    if (this.mode !== 'dossier-reply') {
      this.focusWritingEnd(this.mainField());
      return;
    }
    const field = this.hostedReplyField;
    if (!field) {
      const tab = this.$('kind-dossier-reply');
      tab.focus({ preventScroll: true });
      this.pencilReplyFocus = { opening: this.opening, active: tab };
      return;
    }
    // Reply can finish loading while its tab is hidden and be measured at width zero.
    this.dossierReply.fit?.();
    this.focusWritingEnd(field);
  }
  mainField() {
    if (this.mode === 'search') return this.search.input;
    return this.hostedReplyField ?? this.field;
  }
  get hostedReplyField() {
    if (this.mode === 'dossier-reply') {
      const host = this.$('center-dossier-reply');
      return host?.hidden ? null : host?.querySelector('textarea[id$="-writing-body"]:not([hidden])');
    }
    return null;
  }
  chooseKind(kind, { fromStrip = false } = {}) {
    if (this.agentDay || (!this.callbacks.notebook && !this.search && !this.conversation && !this.dossierReply) ||
        kind === 'dossier-reply' && !this.dossierReply || !this.admits() || this.waitingImageSend() ||
        this.pageBusy() || this.destinationClearing || this.postingSelected || this.conversation?.sending || !this.kinds.includes(kind) ||
        kind === 'note-card' && this.callbacks.notebook?.mayWrite !== true) return false;
    if (kind !== this.mode) this.clearRoutedReceipt();
    const previousField = this.mainField();
    this.pencilReplyFocus = null;
    this.mode = kind;
    this.historyField?.reset();
    if (kind === 'dossier-reply') this.kind = 'message';
    else if (kind !== 'search') this.kind = kind;
    this.bar.close(); this.images?.close(); this.input?.mentions?.close(); this.destinationPick?.close();
    if (kind === 'note-card') this.loadNotePages();
    if (kind === 'message') this.callbacks.openWriting?.();
    if (this.selectedPost()) {
      this.recoverConversationWriting();
      this.checkSelectedPost();
    }
    this.paintStatus();
    if (this.pencilOwnsTabFocus) this.focusPencilTab();
    else if (!fromStrip) {
      const field = this.mainField();
      if (field !== previousField || this.hostedReplyField) field.focus({ preventScroll: true });
      if (kind === 'dossier-reply' && !this.hostedReplyField) this.dossierReply.focusWhenReady?.();
    }
    this.historyField?.refreshOffer();
    return true;
  }
  recoverConversationWriting() {
    if (this.state().readOnly) return;
    const earlier = this.conversation.recoverWriting();
    const editor = this.editor, p = this.presentation;
    const identity = this.conversation.pending?.request.expected?.pencil_draft;
    if (!earlier || holdsWriting(editor.draft) ||
        identity && editor.draft.generation !== identity.generation) return;
    editor.edit(earlier);
    this.drawEditor();
    Promise.resolve(this.callbacks.edit(editor, p)).catch(error => this.notice(error, p, editor));
  }
  notePageKey() {
    const { instanceId, actor, topicId } = this.editor?.context ?? {};
    if (this.cardReply || this.outcome || !instanceId || !actor || !topicId) return null;
    return 'aim-next.pencil-note-page.' + JSON.stringify([instanceId, actor, topicId]);
  }
  savedNotePage() {
    const key = this.notePageKey();
    if (key) try { return this.root.ownerDocument.defaultView.localStorage.getItem(key) ?? ''; } catch {}
    return '';
  }
  noteDestinationUnconfirmed() {
    const reading = this.noteReading;
    return Boolean(reading?.saved && reading.opening === this.opening && this.noteChoiceOpening !== this.opening);
  }
  clearPageReadNotice() {
    const version = this.noteReading?.noticeVersion;
    if (version !== undefined && this.noticeVersion === version) this.notice('');
  }
  async loadNotePages() {
    if (!this.callbacks.notebook?.pages) return;
    const p = this.presentation, editor = this.editor, opening = this.opening;
    const previous = this.noteReading;
    const retry = previous?.opening === opening;
    if (retry && previous.pending) return;
    // Snapshot the saved destination before yielding, so Send waits for its check.
    const saved = this.noteChoiceOpening === opening ? '' : retry ? previous.saved : this.savedNotePage();
    this.clearPageReadNotice();
    const reading = this.noteReading = { opening, saved, pending: true };
    const currentRead = () => this.admits(p, editor) && this.opening === opening && this.noteReading === reading;
    try {
      const pages = await this.callbacks.notebook.pages();
      if (!currentRead()) return;
      this.notePages = pages;
      // A page read may finish after someone used the picker in this opening.
      if (this.noteChoiceOpening !== opening) {
        this.noteChoiceOpening = opening;
        if (saved && pages.some(page => page.id === saved)) this.noteTarget = saved;
      }
    } catch (error) {
      if (currentRead() && this.kind === 'note-card') {
        this.notice(Error('Notebook pages could not be read. Choose Note to try again.', { cause: error }), p, editor);
        reading.noticeVersion = this.noticeVersion;
      }
    } finally {
      reading.pending = false;
      if (currentRead()) this.paintStatus();
    }
  }
  paintKind({ choiceWord, choiceLast = false, signedOut = false } = {}) {
    const mode = this.mode ?? this.kind;
    const searching = mode === 'search';
    const replying = mode === 'dossier-reply' && Boolean(this.dossierReply);
    const note = this.kind === 'note-card' && !replying;
    const canNote = this.callbacks.notebook?.mayWrite === true;
    const fixedDestination = this.agentDay;
    const canChoose = !fixedDestination && (canNote || Boolean(this.search || this.conversation || this.dossierReply));
    const busy = this.pageBusy();
    if (this.callbacks.headerNote) {
      paintValue(this.callbacks.headerNote, 'hidden', Boolean(fixedDestination) || !canNote);
      paintValue(this.callbacks.headerNote, 'disabled', busy || !this.admits());
    }
    // A Note is written on the Notebook's paper (paper-flight.css).
    const pencil = document.getElementById('inline-composer');
    if (pencil && (!this.cardReply || pencil.dataset.kind !== 'dossier-reply')) paintValue(pencil.dataset, 'kind', mode);
    const replyHost = this.$('center-dossier-reply');
    if (replyHost && !this.cardReply) {
      const showing = !replyHost.hidden;
      paintValue(replyHost, 'hidden', !replying);
      if (replying && !showing) this.dossierReply.show(replyHost);
      if (!replying && this.root.style.minBlockSize) this.root.style.minBlockSize = '';
    }
    if (this.search) {
      if (this.root.hasAttribute('data-searching') !== searching) this.root.toggleAttribute('data-searching', searching);
      this.search.setActive(searching);
    }
    paintValue(this.$('kind'), 'hidden', !canChoose);
    for (const kind of this.kinds) {
      const button = this.$('kind-' + kind);
      paintAttribute(button, 'aria-selected', String(kind === mode));
      paintValue(button, 'tabIndex', kind === mode ? 0 : -1);
      paintValue(button, 'hidden', kind === 'note-card' && !canNote || kind === 'dossier-reply' && !this.dossierReply);
      paintValue(button, 'disabled', busy || button.hidden);
    }
    if (!this.cardReply) {
      const panel = this.$('mode-panel'), status = this.$('mode-status');
      paintValue(status, 'hidden', !canChoose);
      paintAttribute(panel, 'role', canChoose ? 'tabpanel' : null);
      paintAttribute(panel, 'aria-labelledby', canChoose ? this.$('kind-' + (searching ? this.kind : mode)).id : null);
      if (canChoose) {
        const tab = this.$('kind-' + mode);
        const words = tab.textContent + ' mode';
        if (status.textContent !== words) status.textContent = words;
      }
    }
    paintValue(this.$('who-chip'), 'hidden', Boolean(fixedDestination) || note);
    for (const name of ['plus-button', 'attachments']) paintValue(this.$(name), 'hidden', false);
    if (note) for (const name of ['who-panel', 'writing-to']) paintValue(this.$(name), 'hidden', true);
    const select = this.$('note-page');
    if (select) {
      paintValue(select, 'hidden', searching || !note || !canNote);
      paintValue(select, 'disabled', busy);
      const pages = [{ id: '', name: 'New page' }, ...this.notePages];
      // A removed choice remains named until the person changes it: pressing
      // Add card must refuse, never silently create a different page.
      if (this.noteTarget && !pages.some(page => page.id === this.noteTarget)) pages.push({ id: this.noteTarget, name: 'Unavailable page' });
      const options = select.children;
      if (options.length !== pages.length || pages.some((page, index) =>
        options[index].value !== page.id || options[index].textContent !== page.name)) {
        select.replaceChildren(...pages.map(page => {
          const option = document.createElement('option');
          option.value = page.id;
          option.textContent = page.name;
          return option;
        }));
      }
      // With no selection the browser also reports '', the id of New page.
      if (select.selectedIndex === -1 || select.value !== this.noteTarget) select.value = this.noteTarget;
    }
    const agentLabel = this.direct ? this.field.placeholder : this.agentDay ? `Message ${this.agentDay.name}` : null;
    paintValue(this.$('writing-title'), 'textContent', agentLabel ?? (this.cardReply ? 'Reply' : searching ? 'Search this outcome' :
      note ? this.noteTarget ? 'Add a Notebook card' : 'New Notebook page' : 'New message'));
    paintAttribute(this.field, 'aria-label', agentLabel ?? (this.cardReply ? this.callbacks.replyLabel ?? 'Reply' :
      note ? 'Note' : 'New message'));
    const destinationWord = this.conversation ? this.paintDestination(this.selectedPost()) : null;
    // Show and typing used to finish with another choice paint. Activity
    // finishes with the destination or sign-in word. Write only the winner.
    const label = signedOut ? 'Sign in to send' : note ? (this.noteTarget ? 'Add card' : 'Start page')
      : choiceLast ? choiceWord : destinationWord ?? choiceWord;
    const word = label && this.$('send').querySelector('.send-word');
    if (word) paintValue(word, 'textContent', label);
  }
  paintDestination(selected) {
    const { pending, sending, checking } = this.conversation;
    const chip = this.$('post-destination');
    paintValue(chip, 'hidden', !selected);
    if (selected) {
      const name = destinationName(selected);
      paintValue(chip.firstElementChild, 'textContent', 'New dossier in ' + name);
      paintAttribute(chip, 'title', name);
      paintAttribute(chip, 'aria-label', 'Clear destination ' + name);
      paintValue(chip, 'disabled', Boolean(pending || sending || this.postingSelected || this.waitingImageSend()));
    } else paintAttribute(chip, 'title', null);
    if (!this.destinationMode()) return null;
    return selected && pending && !sending && !checking && !this.postingSelected ? 'Retry send' : 'Send';
  }
  offerPages(error = null, p = this.presentation, editor = this.editor) {
    const jobs = this.pageJobs(editor).filter(job => job.id || job.starter.pending);
    if (!error && !jobs.length) return;
    const parts = [error ?? 'Earlier Notebook pages are kept below. Your writing is kept.'];
    for (const job of jobs) {
      const button = document.createElement('button'); button.type = 'button';
      button.textContent = job.id ? job.target ? 'Open added card' : 'Open started page' : job.target ? `Retry adding card: ${job.title}` : `Retry earlier page: ${job.title}`;
      button.setAttribute('aria-label', job.id ? `Open started page: ${job.title}` : button.textContent);
      button.disabled = job.busy;
      button.onclick = () => {
        if (this.editor !== editor || !this.admits() || this.pageBusy() || !this.pageJobs().includes(job)) return;
        if (job.id) return this.finishPage(job).catch(error => this.notice(error));
        if (this.callbacks.notebook?.mayWrite === true) return this.createPage(job, false);
      };
      parts.push(button);
    }
    this.notice(parts, p, editor);
  }
  async finishPage(job) {
    const p = this.presentation, editor = this.editor, opening = this.opening;
    if (job.editor !== editor || !this.admits(p, editor) || !job.id || job.busy) return;
    job.busy = true; this.paintStatus();
    // Send into the Notebook (prototype, paper-flight.mjs): the writing as it stands, before it is cleared and the
    // sheet closes. With the Notebook shut, in two stages: the paper goes onto its page's row in the right rail,
    // and the Notebook then opens out of that row. With it open already, the paper flies into it.
    const shut = !document.getElementById('notebook-sheet-dialog')?.open;
    let flight = this.pageUnchanged(job) ? departing(this.$('composer') ?? document.querySelector('#inline-composer'), job.body, { holding: !shut }) : null;
    try {
      if (this.pageUnchanged(job)) {
        let version;
        const clear = () => { editor.edit({ body: '', attachments: [], caret: { start: 0, end: 0, direction: 'none' } }); version = editor.localVersion; };
        if (job.images.length) {
          if (!await this.callbacks.uploads(editor).consume(job.images.map(image => image.selection), () => this.pageUnchanged(job), clear)) { this.offerPages(); return; }
        } else clear();
        await this.callbacks.edit(editor, p);
        if (!this.admits(p, editor)) return;
        if (this.opening !== opening || editor.localVersion !== version || editor.clientCycleId !== job.cycle) { this.offerPages(); return; }
        this.drawEditor();
      }
      this.bar.fold(); if (this.sheet.open) this.sheet.close();
      const open = () => this.callbacks.notebook.open(job.id, {
        ...(job.target ? { mode: 'cards' } : { write: 'first' }),
        ...(job.card ? { card: job.card } : {}),
        beside: true,
        opener: document.querySelector('#new-message'),
      });
      if (flight && shut) {
        const row = await rowAppears(document, job.id);
        const landed = land(flight, row); flight = null; await landed;
        // A beat on the shelf, then the Notebook opens out of the row (NotebookSheet.open).
        await settle(row?.getBoundingClientRect ? row : null);
        await open();
      } else {
        await open();
        land(flight, landingIn(document, job.card ?? null)); flight = null;
      }
      this.notebookJobs.set(editor, this.pageJobs(editor).filter(other => other !== job));
    } finally { land(flight, null); job.busy = false; if (this.admits(p, editor)) this.paintStatus(); }
  }
  pageUnchanged(job) {
    const editor = job.editor;
    return editor.localVersion === job.version && editor.clientCycleId === job.cycle && editor.draft.body === job.body &&
      (editor.uploadState?.revision ?? 0) === job.uploadVersion && !editor.imageReservation && !editor.imageStorageError &&
      JSON.stringify(editor.draft.attachments) === JSON.stringify(job.attachments);
  }
  async moveNoteToPage(job) {
    const { editor, scope, body, attachments, images } = job;
    const p = this.presentation;
    const clear = async () => {
      if (!this.admits(p, editor) || !this.pageUnchanged(job)) return;
      const empty = () => editor.edit({ body: '', attachments: [], caret: { start: 0, end: 0, direction: 'none' } });
      if (images.length) {
        if (!await this.callbacks.uploads(editor).consume(images.map(image => image.selection), () => this.pageUnchanged(job), empty)) return;
      } else empty();
      await this.callbacks.edit(editor, p);
      if (this.admits(p, editor)) this.drawEditor();
    };
    const opener = this.bar.opener ?? this.root.ownerDocument.getElementById('new-message');
    const draft = this.callbacks.notebook.start(scope, { opener, words: body, attachments, images, accepted: clear });
    if (!draft) return;
    this.bar.fold();
    if (this.sheet.open) this.sheet.close();
    draft.focus();
  }
  async startPage({ save = false } = {}) {
    const editor = this.editor, kind = this.kind, body = editor.draft.body, target = this.noteTarget;
    const jobs = this.pageJobs(editor);
    if (this.pageBusy()) return;
    // Each changed writing gets its own creation owner. Earlier uncertain requests
    // keep their exact envelope; confirmed pages remain separate opening actions.
    const attachments = structuredClone(editor.draft.attachments), images = currentImages(editor).map(image => ({
      selection: image.selection_id, id: image.association.media_id, name: image.ready_descriptor.name }));
    let job = jobs.find(job => job.target === target && job.body === body && job.kind === kind && job.cycle === editor.clientCycleId && JSON.stringify(job.attachments) === JSON.stringify(attachments));
    if (job?.id) return this.finishPage(job);
    if (!job && !target && !save && this.callbacks.notebook.start) return this.moveNoteToPage({
      editor, body, attachments, images, scope: { kind: 'topic', id: editor.context.topicId },
      version: editor.localVersion, cycle: editor.clientCycleId, uploadVersion: editor.uploadState?.revision ?? 0,
    }).catch(error => this.notice(error));
    if (!job) {
      const writing = notebookWriting(body, kind, images);
      job = { editor, body, kind, target, attachments, images, historyKey: this.historyField ? this.pencilHistoryKey() : null, title: writing.title, words: writing.body, cardWords: writing.card, scope: { kind: 'topic', id: editor.context.topicId } };
      job.starter = target ? {
        get pending() { return job.applied === true; },
        create: async () => { await this.callbacks.notebook.append(target, job); return target; },
      } : new NotebookStart({ ...this.callbacks.notebook, scope: job.scope, again: ' Choose Start page to try once more.' });
      this.notebookJobs.set(editor, [...jobs, job]);
    }
    Object.assign(job, { version: editor.localVersion, cycle: editor.clientCycleId, uploadVersion: editor.uploadState?.revision ?? 0 });
    return this.createPage(job, true);
  }
  async createPage(job, automatic) {
    const p = this.presentation, editor = this.editor, opening = this.opening;
    job.busy = true; this.paintStatus();
    try {
      job.id = await job.starter.create(job.title, job.words, job.attachments); job.busy = false;
      if (job.id && job.historyKey && job.historyKey === this.callbacks.sendHistory?.key(['pencil', editor.context.topicId, job.kind]))
        this.callbacks.sendHistory.record(job.historyKey, job.body);
      if (!this.admits(p, editor)) return;
      if (automatic && this.opening === opening && this.pageUnchanged(job)) await this.finishPage(job);
      else this.offerPages();
    } catch (error) {
      job.busy = false;
      if (!job.id && !job.starter.pending) this.notebookJobs.set(editor, this.pageJobs(editor).filter(other => other !== job));
      this.offerPages(error, p, editor);
    } finally { job.busy = false; if (this.admits(p, editor)) this.paintStatus(); }
  }
  caret() { return this.input.caret(); }
  useLayout(instanceId) {
    if (instanceId && this.layoutInstance !== instanceId) {
      this.layoutInstance = instanceId;
      this.layout = new ReaderLayout(instanceId);
    }
  }
  scrollRail(event) {
    const sheet = this.sheet;
    if (this.disposed || !this.popped || !sheet.open || sheet.classList.contains('notebook-mode')
        || event.target !== sheet || event.ctrlKey || event.shiftKey) return;
    const doc = sheet.ownerDocument;
    if (!doc.defaultView.matchMedia('(min-width: 761px)').matches
        || containsPoint(sheet.getBoundingClientRect(), event)) return;
    const rail = doc.getElementById('rail');
    if (!rail || rail.scrollHeight <= rail.clientHeight || !containsPoint(rail.getBoundingClientRect(), event)) return;
    // The modal keeps the rail inert. Forward only vertical wheel movement over its visible backdrop.
    const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? rail.clientHeight : 1;
    if (!event.deltaY) return;
    event.preventDefault();
    rail.scrollBy({ top: event.deltaY * unit, behavior: 'instant' });
  }
  resetSheetHeight({ resetWidth = false } = {}) {
    if (!this.sheet) return;
    // Opening and closing reset the frame. A height drag only resets height.
    if (resetWidth || !this.sheet.open) this.sheet.style.removeProperty('--pencil-held-width');
    this.sheetResize?.disconnect();
    if (this.sheetHeightFrame != null) {
      this.root.ownerDocument.defaultView.cancelAnimationFrame(this.sheetHeightFrame);
      this.sheetHeightFrame = null;
    }
    this.sheetGrowth?.cancel();
    this.root.style.removeProperty('--pencil-held-height');
    this.heldSheetHeight = this.drawnSheetHeight = 0;
  }
  trackSheetHeight() {
    const { sheet, root } = this;
    const view = root.ownerDocument.defaultView;
    const keep = () => {
      if (!sheet.open || !this.popped || sheet.classList.contains('notebook-mode')) return;
      const height = root.getBoundingClientRect().height;
      if (height <= this.heldSheetHeight) {
        if (this.sheetGrowth?.playState !== 'running') this.drawnSheetHeight = sheet.getBoundingClientRect().height;
        return;
      }
      const before = this.sheetGrowth?.playState === 'running'
        ? sheet.getBoundingClientRect().height : this.drawnSheetHeight;
      this.sheetGrowth?.cancel();
      this.heldSheetHeight = height;
      root.style.setProperty('--pencil-held-height', `${height}px`);
      const after = this.drawnSheetHeight = sheet.getBoundingClientRect().height;
      if (before && after > before && !view.matchMedia('(prefers-reduced-motion: reduce)').matches) {
        // The composer lays out at the new size while the bottom-anchored dialog grows around it.
        this.sheetGrowth = sheet.animate({ height: [`${before}px`, `${after}px`] }, { duration: 120, easing: 'ease' });
      }
    };
    this.sheetResize ??= new ResizeObserver(() => {
      // Growing the sheet changes the dimensions that this callback observes.
      if (this.sheetHeightFrame != null) return;
      this.sheetHeightFrame = view.requestAnimationFrame(() => {
        this.sheetHeightFrame = null;
        keep();
      });
    });
    keep();
    this.sheetResize.observe(root, { box: 'border-box' });
  }
  dockDirect(host, name) {
    this.direct = true;
    host.append(this.root);
    this.setDirectName(name);
    this.bar.expand();
    this.$('send').setAttribute('aria-label', 'Send message');
  }
  setDirectName(name) {
    if (!this.direct) return;
    this.field.placeholder = 'Message ' + name;
    this.field.setAttribute('aria-label', this.field.placeholder);
  }
  pop(kind, { returnFocus = null, sent = null, wikiMessage = false } = {}) {
    if (this.direct) {
      this.bar.expand();
      this.field.focus();
      return false;
    }
    if (this.agentDay && !this.agentDay.leave()) return;
    if (!this.sheet || this.sheet.open || this.root.hidden) return;
    const headerNote = this.callbacks.headerNote;
    if (headerNote && returnFocus === headerNote && (headerNote.hidden || headerNote.disabled || this.waitingImageSend())) return;
    if (!wikiMessage && this.discardEmptyWikiMessage()) {
      this.drawEditor();
      this.paintRecipients();
    }
    this.resetSheetHeight();
    // At rest it is among the dossiers (item 465): a holder keeps its place there, so the feed does not move behind it.
    holdPlace(this.sheet);
    this.popOpener = this.root.ownerDocument.activeElement;
    this.popReturnFocus = returnFocus;
    if (this.firstOfferEditor && this.clearFirstOffer()) this.paintRecipients();
    this.popSent = sent;
    this.resourceSent = null;
    this.popDockedDossier = this.dossierReply && (this.mode ?? this.kind) === 'message' && this.hasDockedDossier() ? this.editor : null;
    this.sheet.showModal(); this.popped = true; this.opening = Symbol();
    if (returnFocus === headerNote || returnFocus?.id === 'new-message') returnFocus?.setAttribute('aria-expanded', 'true');
    this.noteTarget = '';
    // Opening an outcome must not write to the shared draft. A restored
    // destination or explicit rail choice takes precedence over this default.
    this.defaultDestination = !wikiMessage && this.outcome ? this.callbacks.defaultDestination?.() : null;
    const activated = this.chooseKind?.(kind ?? 'message');
    this.syncWidthPlacement?.({ opening: true });
    // Start at one line and fit the writing at the sheet’s current width.
    this.bar.fit();
    if (!activated || !this.pencilOwnsTabFocus) {
      const field = this.hostedReplyField ?? (kind === 'search' ? this.search.input : this.field);
      field.focus();
      this.field.setSelectionRange(this.field.value.length, this.field.value.length);
    }
    if (!this.sheetHeight?.open()) this.trackSheetHeight();
    return true;
  }
  async popResource(resource, returnFocus, sent) {
    const p = this.presentation, editor = this.editor;
    if (!this.admits() || !this.pop('message', { returnFocus })) return;
    const opening = this.opening;
    const current = () => this.opening === opening && this.sheet.open && this.mode === 'message' &&
      this.canMoveDraft(p, editor) && !this.selectedPost() && !editor.draft.wiki_subject;
    if (!current() || imageBarrier(editor)) {
      this.notice('Review the current draft before adding this item from Knowledge.');
      return;
    }
    this.field.focus();
    this.field.setSelectionRange(this.field.value.length, this.field.value.length);
    if (resource.kind === 'file') {
      try {
        await this.callbacks.uploads(editor).reuse(p, resource.attachment.id, resource.source, current);
      } catch (error) {
        if (this.opening === opening) this.notice(error, p, editor);
        return;
      }
    } else {
      const links = knowledgeLinks(editor);
      if (!links.some(link => link.url === resource.url)) changeLinks(editor, [...links, resource]);
    }
    // Only this opening can follow the receipt. Reopening an existing
    // chip after Cancel also opts in, without changing its addressing.
    if (!current()) return;
    this.resourceSent = sent;
    this.callbacks.edit(editor, p);
    this.paintRecipients();
    this.paintStatus({ choiceLast: true });
  }
  popDestination(target, returnFocus) {
    if (!this.conversation || !this.admits() || this.agentDay) return;
    if (!this.pop('message', { returnFocus, wikiMessage: true })) return;
    // On an Outcome the first opening mounts a read-only placeholder.
    // Only this opening can apply the click to the real, recovered draft.
    if (this.outcome && !this.presentation.initialized) {
      this.requestedDestination = { opening: this.opening, target };
      return;
    }
    this.applyDestination(target);
  }
  canMoveDraft(p, editor) {
    return this.admits(p, editor) && !this.state().readOnly && !this.conversation?.pending &&
      !this.conversation?.sending && !this.conversation?.checking && !this.postingSelected &&
      !this.destinationClearing && !this.pageBusy() && !needsReview(editor);
  }
  async applyDestination(target, query) {
    const p = this.presentation, editor = this.editor;
    if (!this.canMoveDraft(p, editor)) {
      this.notice('Review your current draft or send before changing the destination.');
      return;
    }
    const local = !this.outcome && target.topicId === p.topic.id &&
      (!query || editor.draft.whisper || editor.draft.wiki_subject);
    const members = this.members(editor);
    const names = local ? this.names(editor) : moveNames(editor.draft, members, this.names(editor));
    let people;
    if (names.length) {
      const opening = this.opening, cycle = editor.clientCycleId, body = editor.draft.body;
      // Undo still belongs to the previous move while this lookup is
      // pending. Cancelling must also fence a late answer or rejection.
      let cancelled = false;
      const release = () => {
        this.cancelDestinationLookup = null;
        this.destinationClearing = null;
        if (this.admits(p, editor)) this.paintStatus();
      };
      this.cancelDestinationLookup = () => { cancelled = true; release(); };
      this.destinationClearing = editor;
      this.paintStatus();
      try {
        people = await destinationPeople(this.callbacks.conversation, target, names);
      } catch (error) {
        if (!cancelled && this.opening === opening)
          this.notice(Error('Couldn’t check who is there. Your draft hasn’t moved.', { cause: error }), p, editor);
        return;
      } finally {
        if (!cancelled) release();
      }
      if (cancelled || opening !== this.opening || !this.sheet.open || cycle !== editor.clientCycleId ||
          body !== editor.draft.body || !this.canMoveDraft(p, editor)) return;
    }
    const move = planMove(editor.draft, { to: local ? null : target, names, people,
      members, label: this.callbacks.actorLabel });
    this.moveDraft(move, { query });
  }
  moveDraft({ patch, previous, losses }, { query, wikiTarget, prefill } = {}) {
    const p = this.presentation, editor = this.editor, opening = this.opening, cycle = editor.clientCycleId;
    const oldTarget = this.wikiSubjectTarget, oldMode = this.mode;
    const apply = (fields, subject, mode) => {
      this.wikiSubjectTarget = subject;
      if (!wikiTarget && !query) this.targetedOpening = opening;
      if (query) this.targetedOpening = null;
      editor.edit(fields);
      Promise.resolve(this.callbacks.edit(editor, p)).catch(error => this.notice(error, p, editor));
      this.notice('');
      if (fields.body !== undefined) this.drawEditor();
      this.paintRecipients();
      if (mode && !subject) this.chooseKind(mode);
      this.paintStatus();
    };
    if (prefill) Object.assign(patch, { body: prefill, caret: { start: prefill.length, end: prefill.length } });
    apply(patch, wikiTarget, query && patch.pencil_destination ? this.mode : 'message');
    if (query) {
      this.field.setSelectionRange(query.start, query.end);
      this.input.deleteSelection();
    } else if (!wikiTarget) this.focusWritingEnd(this.field);
    offerMove(this, losses, () => {
      if (opening !== this.opening || !this.sheet.open || cycle !== editor.clientCycleId) return;
      this.cancelDestinationLookup?.();
      if (!this.canMoveDraft(p, editor)) return;
      apply(undoMove(editor.draft, previous, patch), oldTarget, oldMode);
      this.field.focus({ preventScroll: true });
      return true;
    });
  }
  popWikiMessage(wiki, page, { prefill = '', opener } = {}) {
    const editor = this.editor;
    if (!wiki.keeper || editor?.context?.topicId !== wiki.topic_id || (page && page.topic_id !== wiki.topic_id) ||
        !this.canMoveDraft(this.presentation, editor)) return;
    if (this.sheet?.open ? (this.mode ?? this.kind) !== 'message'
      : !this.pop('message', { returnFocus: opener, wikiMessage: true })) return;
    const draft = editor.draft, target = page ?? wiki;
    const hasContent = wikiMessageHasContent(editor);
    if (hasContent && draft.wiki_subject?.wiki_id === wiki.id && draft.wiki_subject.page_id === page?.id &&
        !draft.pencil_destination) {
      this.wikiSubjectTarget = target;
      this.paintStatus();
      return;
    }
    const subject = page ? { wiki_id: wiki.id, page_id: page.id } : { wiki_id: wiki.id };
    const members = this.members(editor);
    const people = new Set([wiki.keeper.id, ...members.filter(person => !person.seat_ended).map(person => person.id)]);
    const move = planMove(draft, { wiki: { subject, keeper: wiki.keeper.id }, names: moveNames(draft, members, this.names(editor)),
      people, members, label: this.callbacks.actorLabel });
    this.moveDraft(move, { wikiTarget: target, prefill: !hasContent && prefill });
  }

  discardEmptyWikiMessage() {
    const editor = this.editor;
    if (!editor?.draft.wiki_subject || wikiMessageHasContent(editor) || !this.admits() || this.state().readOnly ||
        editor.conflict || editor.dossierSendPending) return false;
    editor.edit({ wiki_subject: null, addressees: [], intent: null, whisper: null,
      body: '', caret: { start: 0, end: 0 } });
    this.wikiSubjectTarget = null;
    this.callbacks.edit(editor, this.presentation);
    return true;
  }

  popFirstMessage(addressees, returnFocus, sent) {
    this.popWithRecipients(addressees, { returnFocus, sent });
  }
  popAddressed(addressee, intent, returnFocus, { explicit = false, onSent = null } = {}) {
    return this.popWithRecipients([addressee], { returnFocus, intent, explicit, onSent });
  }
  popAgentCardAsk(actor, returnFocus, onSent = null) {
    const editor = this.editor;
    if (!editor || !this.admits()) return;
    const { draft } = editor;
    if (holdsWriting(draft)) {
      const names = this.names(editor);
      const sameAsk = draft.intent === 'ask' && !draft.whisper && !draft.wiki_subject &&
        !draft.pencil_destination && names.length === 1 && names[0] === actor;
      if (this.pop('message', { returnFocus })) {
        if (sameAsk) this.resourceSent = onSent;
        else this.notice('Finish this draft before opening another Ask.');
      }
      return;
    }
    return this.popAddressed(actor, 'ask', returnFocus, { explicit: true, onSent });
  }
  popWithRecipients(addressees, { returnFocus, sent, intent = null, explicit = false, onSent = null }) {
    const editor = this.editor;
    if (!this.admits() || !this.pop('message', { returnFocus, sent })) return;
    const { draft } = editor;
    // A default opening keeps saved addressing, including a Tell whose To row
    // was emptied. An explicit menu choice updates the saved writing as To does.
    if (this.state().readOnly || editor.conflict || editor.unavailable || editor.authorityRecovery || editor.dossierSendPending ||
        (!explicit && (draft.intent != null || draft.whisper != null || this.names(editor).length))) return true;
    const hasWriting = holdsWriting(draft);
    // An untouched opening leaves no draft behind. The editor applies pill
    // addressing to existing writing or takes it with the first words.
    if (explicit && hasWriting) editor.edit({ addressees, ...chosen(intent) });
    else {
      if (intent) editor.offerAddressing(addressees, intent);
      else if (hasWriting) editor.edit({ addressees });
      else editor.offerAddressees(addressees);
      if (intent || !hasWriting) this.firstOfferEditor = editor;
    }
    // As with Discuss, only the addressed opening can follow its confirmed send.
    this.resourceSent = onSent;
    if (hasWriting) this.callbacks.edit(editor, this.presentation);
    this.paintRecipients(); this.paintStatus({ choiceLast: true });
    this.historyField?.refreshOffer();
    return true;
  }
  clearFirstOffer() {
    const editor = this.firstOfferEditor;
    if (!editor) return false;
    editor.dismissAddressingOffer();
    this.firstOfferEditor = null;
    return editor === this.editor;
  }
  show(p, { keepOpen = false } = {}) {
    if (this.presentation !== p) {
      this.clearRoutedReceipt();
      this.clearDossierReceipt();
    }
    if (this.presentation !== p && !keepOpen) {
      this.discardEmptyWikiMessage();
      this.mode = this.defaultKind();
      this.kind = this.mode === 'dossier-reply' ? 'message' : this.mode;
      this.opening = Symbol(); this.noteTarget = ''; this.notePages = [];
      if (this.sheet?.open) this.sheet.close();
    }
    this.presentation = p; this.root.hidden = false;
    if (this.direct) this.bar.expand();
    this.useLayout(p.editors.reply.context.instanceId);
    // A name typed in To stays with the new message of the topic it was typed in.
    this.bar.writes(this.cardReply ? this.editor.key : p.topic.id);
    this.clearAgentSendReceipt?.();
    this.field.disabled = false; showLine(this.$('notice'), '');
    this.$('destination').textContent = p.topic.workspace_id === 'w-people'
      ? `To ${p.topic.title} · private` : `To ${p.topic.outcome_title ?? p.topic.title}`;
    if (keepOpen && this.selectedPost()) this.recoverConversationWriting();
    if (keepOpen && this.selectedPost()) this.checkSelectedPost();
    this.drawEditor(); this.paintRecipients(); this.paintStatus({ choiceLast: true });
    const request = this.requestedDestination;
    this.requestedDestination = null;
    if (request && keepOpen && this.sheet.open && request.opening === this.opening && this.mode === 'message')
      this.applyDestination(request.target);
    this.offerPages();
  }
  // The composer could not load: it says why until Retry composer loads it.
  fail(error) {
    this.clearDossierReceipt();
    this.clearRoutedReceipt();
    this.clearAgentSendReceipt?.();
    this.root.hidden = false;
    this.field.disabled = true;
    for (const name of ['recipient-input', 'add-image', 'choose-image', 'send']) this.$(name).disabled = true;
    showLine(this.$('notice'), ['New message is unavailable.', error]);
    paintSaveStatus(this.$('save-state'), 'Writing is disabled until this composer can load.', '');
    this.$('retry').textContent = 'Retry composer'; this.$('retry').hidden = false;
  }
  appendQuote(quote, p, chartWords, { coverLink = null } = {}) {
    const editor = this.editor;
    if (!(this.cardReply || this.agentDay && coverLink) || this.presentation !== p || !this.admits(p, editor) || this.state().readOnly) return false;
    const body = editor.draft.body;
    const gap = !body || body.endsWith('\n\n') ? '' : body.endsWith('\n') ? '\n' : '\n\n';
    // Display the chart time inside the Markdown quote and keep the saved span as its anchor.
    const block = (chartWords ?? quote.excerpt).split('\n').map(line => '> ' + line).join('\n');
    // An anchored cover quote belongs to a reply on that dossier. Day starts a
    // new dossier, so it quotes the text and links to the source.
    const source = coverLink ? `\n\n[Source cover](${coverLink})` : '';
    const next = `${body}${gap}${block}${source}\n\n`;
    editor.edit({ body: next, ...(coverLink ? {} : { quotes: [...editor.draft.quotes, quote] }),
      caret: { start: next.length, end: next.length, direction: 'none' } });
    if (this.agentDay) {
      this.clearAgentSendReceipt?.();
      this.addressAgentDay(editor);
    }
    this.callbacks.edit(editor, p);
    this.drawEditor();
    this.field.focus({ preventScroll: true });
    this.field.scrollTop = body ? this.field.scrollHeight : 0;
    this.paintStatus({ choiceLast: true });
    return true;
  }

  drawEditor() {
    this.input?.mentions?.close();
    this.images?.close();
    this.callbacks.paintReplyTarget?.(this.$('reply-target'), this.cardReply ? this.editor : null, this.presentation);
    this.field.value = writingWords(this.editor);
    if (this.coverQuoteLabel) {
      const section = this.editor.draft.quotes.find(quote => quote.source?.kind === 'cover')?.section;
      this.coverQuoteLabel.hidden = !section;
      this.coverQuoteLabel.textContent = section ? `From the cover · ${section}` : '';
    }
    const caret = this.editor.draft.caret; this.field.setSelectionRange(caret.start, caret.end);
    if (this.bar.state === 'writing' && this.field.parentNode) this.bar.fit();
  }
  // A failure goes to the notice as the error itself (lines.mjs).
  notice(what, p = this.presentation, editor = this.editor) {
    if (this.presentation !== p || this.editor !== editor || !this.admits(p, editor)) return;
    this.clearAgentSendReceipt?.();
    this.noticeVersion = (this.noticeVersion ?? 0) + 1;
    showLine(this.$('notice'), what);
  }
  cancelPicker() {
    const picker = this.imagePicker; this.imagePicker = null;
    picker?.uploads.cancel(picker.token); this.$('image-file').value = ''; this.paintStatus();
  }
  // The topic's people are names tapped once; the small field beside them names anyone else.
  paintRecipients() {
    const p = this.presentation, editor = this.editor;
    const mentionMatches = this.bar?.mentionMatches ?? [];
    const off = name => this.removeName(name, p, editor);
    const offered = this.callbacks.addressable?.() ?? [];
    const people = mentionMatches.length ? [...mentionMatches, ...offered] : offered;
    const names = this.names(editor);
    paintAddress(this.$('recipient-chips'), this.$('recipient-input'), { people,
      nameOf: this.callbacks.actorLabel, seatEnded: this.callbacks.seatEnded, outsidePerson: this.callbacks.outsidePerson,
      named: recipientChoices(names).map(({ name }) => name), reach: this.callbacks.reach,
      topicId: editor.context?.topicId, remove: off,
      toggle: (name, on) => mentionMatches.includes(name) ? this.addName(name, true) : on ? this.addName(name) : off(name),
      summary: { host: this.naming.named, opener: this.naming.opener } });
    this.callbacks.recipientsPainted?.(names);
    // Who is named may have changed: what Send said goes if no longer true.
    this.bar.settle();
  }
  get kindOf() { return name => this.callbacks.people?.().kindOf(name); }
  // Who the topic's messages can be sent to by name (app.mjs whisperPeople).
  members(editor = this.editor) { return this.callbacks.people?.().members?.(editor?.context?.topicId) ?? []; }
  names(editor = this.editor, report) {
    const kept = this.agentDay?.editor === editor ? this.agentDay?.id : undefined;
    const exclusions = editor?.draft.mention_exclusions;
    if (editor && (this.firstOfferEditor === editor && editor.addressingOffer?.intent === 'whisper' ||
        whisperDraft(editor.draft, Boolean(this.cardReply && this.presentation?.source?.whisper)))) {
      report?.(null);
      const names = draftNames(editor, this.firstOfferEditor);
      return [...new Set(names)];
    }
    if (editor && (exclusions || kept || report || this.firstOfferEditor === editor || broadcasts(editor.draft.body))) {
      return addressedTo(editor.draft.body, this.members(editor), draftNames(editor, this.firstOfferEditor),
        report, kept, exclusions ?? [], true);
    }
    return editor ? addressedTo(editor.draft.body, this.members(editor), editor.draft.addressees) : [];
  }
  designRecipients(names, draft = this.editor?.draft) {
    const { editor } = this;
    if (!this.designPicker || !this.admits() || this.agentDay || this.selectedPost() ||
        (this.mode ?? this.kind) !== 'message' || editor.sourceRef.kind !== 'topic' || editor.draft.reply_to ||
        choiceOf(draft, names, this.kindOf).choice === 'whisper') return null;
    return names.length ? names : (this.callbacks.addressable?.() ?? []).filter(id => this.kindOf(id) === 'human');
  }
  paintDesign(names, readOnly, draft) {
    const recipients = this.designRecipients(names, draft);
    if (recipients === null) {
      this.designPicker?.update(null);
      return;
    }
    const { editor } = this;
    const uploads = this.callbacks.uploads(editor);
    const attachments = currentImages(editor).filter(image => image.attempts[image.choice]?.role !== 'explicit-download').map(image => ({
      id: image.selection_id,
      name: image.file?.name ?? image.ready_descriptor?.name,
      content_type: image.ready_descriptor?.content_type ?? image.file?.type,
      ...uploads.previewSelectionSize?.(image.selection_id),
    })).filter(isPictureAttachment);
    const item = { id: 'writing-preview', body: editor.draft.body, attachments };
    this.designPicker.update({ editor, recipients, readOnly, item, inline: !this.popped,
      hasWriting: written(editor.draft) || attachments.length > 0,
      context: { title: dossierPreview(item) || 'Dossier', titleFromWords: true, author: this.callbacks.designAuthor,
        mentionPeople: this.callbacks.designMentionPeople?.(editor.context.topicId) ?? this.members(editor),
        loadImage: file => uploads.preview(file.id) } });
  }
  // Whisper, Tell or Ask (whisper-choice.mjs), and who will see it, above the writing.
  // A status paint supplies the state and owns the final kind and button
  // paint. A choice made on its own must still update the button directly.
  paintChoice(status, { inStatus = false } = {}) {
    const editor = this.editor;
    if (!editor || this.kind && this.kind !== 'message') {
      paintOutsideWriting(this.field, []);
      this.designPicker?.update(null);
      this.input?.paintMentionProblem(null);
      if (editor && !inStatus) this.paintKind();
      return;
    }
    const { readOnly, sendDisabled } = status ?? this.state();
    const day = this.agentDay;
    const report = (problem, start) => this.input?.paintMentionProblem(readOnly ? null : problem,
      matches => this.bar.openMentionChoices(matches, () => { if (this.editor) this.paintRecipients(); }), start);
    const names = this.names(editor, report);
    const draft = day ? { ...editor.draft, intent: 'tell', whisper: false }
      : draftWithAddressing(editor, this.firstOfferEditor);
    const privateMessage = whisperDraft(draft, Boolean(this.cardReply && this.presentation?.source?.whisper));
    const selected = this.selectedPost();
    const wake = privateMessage || day || selected ? null : wakeAudience(this, editor, this.presentation?.source, draft, names);
    const outside = selected ? [] : this.callbacks.outsideAudience?.(editor.context?.topicId) ?? [];
    paintOutsideWriting(this.field, privateMessage ? outside.filter(person => names.length === 1 && names[0] === person.actor_id) : outside);
    const everyone = this.$('recipient-everyone');
    if (everyone) {
      paintValue(everyone, 'hidden', Boolean(day) || privateMessage || (wake ? Boolean(wake.broadcast) && !names.length : !names.length));
      const label = wake ? '@everyone' : 'Everyone here';
      if (everyone.textContent !== label) everyone.textContent = label;
      paintValue(everyone, 'disabled', readOnly);
    }
    const choice = paintChoice(this.$('intent-row'), { draft,
      names, kindOf: this.kindOf, wake,
      nameOf: this.callbacks.actorLabel,
      everyone: selected ? [] : this.callbacks.people?.().everyone ?? [],
      place: selected ? 'the destination' : null,
      privateTo: this.presentation?.topic?.workspace_id === 'w-people' ? this.presentation.topic.title : null,
      field: this.field, chip: this.$('who-chip'), lineHost: this.$('who-sentence'), readOnly: readOnly || Boolean(day),
      ...replyContext(this, editor),
      to: day || this.cardReply && !wake && !this.root?.closest?.('#inline-center-dossier-reply') ? null : this.$('writing-to'),
      recipientTip: id => visitingAddressTip(id, this.callbacks.reach?.(id, editor.context.topicId), this.callbacks.actorLabel),
      onChoose: choice => this.choose(choice) });
    // A routed retry sends the pending submission even if the new draft
    // awaits a recipient.
    const send = this.$('send');
    const waitingForRecipient = !this.conversation?.pending?.target && choice.waitingForRecipient === true;
    paintValue(send, 'disabled', sendDisabled || editor.peopleSignedOut === true || waitingForRecipient);
    const label = sendWord(choice, names);
    if (!inStatus) {
      const word = send.querySelector('.send-word');
      if (word) paintValue(word, 'textContent', label);
    }
    if (day) this.paintAgentDayTo(names);
    if (this.designPicker) this.paintDesign(names, readOnly, draft);
    return label;
  }
  paintAgentDayTo(names) {
    const to = this.$('writing-to'), doc = to.ownerDocument;
    const labels = names.map(this.callbacks.actorLabel);
    const key = JSON.stringify(labels);
    const hasContent = labels.length ? to.firstElementChild : to.textContent === 'To ';
    if (!hasContent || to.dataset.agentDayNames !== key) {
      const chips = labels.map(label => {
        const chip = doc.createElement('span');
        chip.className = 'person-pill';
        chip.textContent = label;
        return chip;
      });
      to.replaceChildren('To ', ...chips);
      paintValue(to.dataset, 'agentDayNames', key);
    }
    paintValue(to, 'hidden', false);
  }
  choose(choice) {
    const p = this.presentation, editor = this.editor;
    if (this.agentDay || this.kind !== 'message' || !this.admits(p, editor) || this.state().readOnly) { this.paintChoice(); return; }
    const writing = chosen(choice);
    if (choice === 'whisper') {
      writing.addressees = this.names(editor);
      if (editor.draft.wiki_subject) writing.wiki_subject = null;
    }
    if (this.firstOfferEditor === editor) {
      writing.addressees ??= draftNames(editor, this.firstOfferEditor);
      this.clearFirstOffer();
    }
    editor.edit(writing); this.callbacks.edit(editor, p); this.paintChoice();
    this.historyField?.refreshOffer();
  }
  // Names someone in the message (a name typed in the name field, compose-bar.mjs
  // takeName, or tapped once);
  // false when the writing cannot change now.
  addName(name, fromMention = false) {
    const p = this.presentation, editor = this.editor;
    if (this.agentDay && !fromMention || this.kind !== 'message' || !this.admits(p, editor) || this.state().readOnly) return false;
    if (fromMention) {
      if (!this.input.chooseMention(name, this.agentDay?.id)) return false;
      const patch = pickedMention(editor.draft, name);
      if (Object.hasOwn(patch, 'mention_exclusions')) editor.edit(patch);
    } else if (!draftNames(editor, this.firstOfferEditor).includes(name)) {
      // Named writing defaults to Ask; adding names holds no private choice (whisper-choice.mjs).
      editor.edit({ addressees: [...editor.draft.addressees, name], ...(this.cardReply ?
        naming(editor.draft, this.names(editor), this.kindOf, { answeringWhisper: Boolean(p.source?.whisper) }) : {}) });
    } else return true;
    this.callbacks.edit(editor, p); this.paintRecipients(); this.paintChoice();
    return true;
  }
  removeName(name, p = this.presentation, editor = this.editor) {
    if (this.agentDay || this.kind !== 'message' || !this.admits(p, editor) || this.state().readOnly) return;
    const rest = draftNames(editor, this.firstOfferEditor).filter(value => value !== name);
    const stillNamed = this.names(editor).some(id => id !== name);
    const mentioned = proseNames(editor.draft.body, this.members(editor)).includes(name);
    // The Agents pencil distinguishes declining everyone from opening untouched.
    if (this.firstOfferEditor === editor) this.clearFirstOffer();
    editor.declineAddressee(name);
    const privateDraft = whisperDraft(editor.draft, Boolean(this.cardReply && this.presentation?.source?.whisper));
    const choice = privateDraft ? { mention_exclusions: editor.draft.mention_exclusions ?? [] }
      : stillNamed ? {} : this.popSent ? chosen('tell') : unnamed;
    editor.edit({ addressees: rest, ...choice,
      ...(mentioned ? { mention_exclusions: excludeMention(editor.draft.mention_exclusions, name) } : {}) });
    this.callbacks.edit(editor, p, { addressEveryone: choice === unnamed });
    this.paintRecipients(); this.paintChoice();
  }
  addressEveryone() {
    const p = this.presentation, editor = this.editor;
    if (this.agentDay || this.kind !== 'message' || !this.admits(p, editor) || this.state().readOnly) return;
    if (this.firstOfferEditor === editor) this.clearFirstOffer();
    editor.offerAddressees([]);
    this.naming.field.value = '';
    const excluded = excludeMention(editor.draft.mention_exclusions, ...proseNames(editor.draft.body, this.members(editor)));
    const broadcast = wakeScope(this, editor)?.enabled ? broadcastWriting(editor.draft) : {};
    editor.edit({ addressees: [], mention_exclusions: excluded.length ? excluded : null, ...unnamed, ...broadcast });
    if (broadcast.body !== undefined) this.drawEditor();
    this.callbacks.edit(editor, p, { addressEveryone: true });
    this.paintRecipients(); this.paintChoice();
    this.$('who-done').focus({ preventScroll: true });
  }
  paintImages() {
    const p = this.presentation, editor = this.editor, uploads = this.callbacks.uploads(editor), host = this.$('attachments');
    const active = this.admits(p, editor) && !this.state().readOnly;
    const choices = imageChoices(uploads, active);
    for (const link of knowledgeLinks(editor)) {
      const text = link.name + (link.kind === 'page' ? ' · Page' : ' · Link');
      choices.push({ id: 'knowledge:' + link.url, link, text, view: JSON.stringify([text, active]),
        actions: [{ method: 'remove', label: 'Remove' }] });
    }
    paintImageRows(host, choices, active, async (action, choice, control) => {
      try {
        if (!this.admits(p, editor) || this.state().readOnly) return;
        if (choice.link) {
          const links = knowledgeLinks(editor);
          if (!links.includes(choice.link)) return;
          changeLinks(editor, links.filter(link => link !== choice.link));
          this.callbacks.edit(editor, p);
          this.paintRecipients();
          this.paintChoice();
          this.field.focus();
        } else await uploads[action.method](choice.id);
        // Remove takes its own button away; focus lands in the writing only
        // if it was still there. Where the person has since put it, it stays.
        if (action.method === 'remove' && this.admits(p, editor) && [null, document.body, control].includes(document.activeElement)) this.field.focus();
      }
      catch (error) { this.notice(error, p, editor); }
      finally { if (control.isConnected) control.disabled = !this.admits(p, editor) || this.state().readOnly; this.paintStatus(); }
    }, id => uploads.preview(id));
  }
  paintStatus({ choiceLast = false } = {}) {
    const chip = this.wikiSubjectChip, subject = this.editor?.draft.wiki_subject;
    if (chip) {
      paintValue(chip, 'hidden', !subject || (this.mode ?? this.kind) !== 'message');
      if (!chip.hidden) {
        const target = this.wikiSubjectTarget;
        const title = target?.id === (subject.page_id ?? subject.wiki_id) ? target.name
          : subject.page_id ? 'this Wiki page' : 'this Wiki';
        const label = 'About ' + title + ': ×';
        if (chip.textContent !== label) chip.textContent = label;
        paintAttribute(chip, 'aria-label', 'Remove subject: ' + title);
        paintValue(chip, 'disabled', this.state().readOnly);
      }
    }
    if (!this.editor) {
      if (choiceLast) this.paintChoice();
      return;
    }
    const state = this.state(), editor = this.editor, active = this.admits();
    if (!active || this.sheet?.open || this.agentDay || this.mode !== 'message') this.clearDossierReceipt();
    if (editor.restoredVersion === editor.localVersion && this.field.value !== writingWords(editor)) this.drawEditor();
    paintValue(this.root, 'inert', !active);
    paintValue(this.field, 'readOnly', state.readOnly);
    this.historyField?.sync();
    if(state.readOnly||!active)this.input?.mentions?.close();
    const unconfirmed = this.presentation.availabilityUnconfirmed;
    const review = this.callbacks.reviewState?.(editor);
    const status = this.$('save-state');
    paintValue(status.dataset, 'retrySend', editor.retryNotice && !unconfirmed ? 'yes' : '');
    // A saved current draft and a different recoverable version can coexist.
    // Keep a real warning with its action, never an unexplained link by a green dot.
    const compact = state.sign === 'saved' || state.sign === 'saving';
    // The device sign also carries access loss. Keep that warning and any
    // recovery action, but leave routine saves out of the DM live region.
    const quietSave = this.direct && (compact || (state.sign === 'device' && !editor.unavailable));
    const warning = !this.cardReply && (compact || quietSave) && !review?.hidden && review?.warning;
    const receipt = this.routedReceipt;
    if (receipt && (holdsWriting(editor.draft) || !this.destinationMode() || !active)) this.clearRoutedReceipt();
    const showingReceipt = this.routedReceipt && compact && !unconfirmed;
    // An earlier operation can be confirmed while another copy still
    // needs attention. Keep both the receipt and the reason to review.
    const detail = this.$('recovery-warning');
    if (detail) {
      paintValue(detail, 'hidden', !showingReceipt || !warning);
      if (!detail.hidden && detail.textContent !== warning) detail.textContent = warning;
    }
    if (showingReceipt) this.paintRoutedReceipt(status, receipt);
    else if (this.conversation?.checking || this.postingSelected) paintSaveStatus(status,
      this.conversation?.checking ? 'Checking send…' : 'Sending…', '');
    else if (warning && !unconfirmed) paintSaveStatus(status, warning, 'attention');
    else if (quietSave && !unconfirmed) paintSaveStatus(status, '', '');
    else paintSaveStatus(status, unconfirmed ? 'Topic access unconfirmed — writing kept on this device' : state.message,
      unconfirmed ? '' : state.sign);
    if (this.callbacks.savedAt) paintSaveTime(this.$('save-state'), this.presentation.availabilityUnconfirmed || !state.sign ||
      this.direct || warning || showingReceipt
      ? null : this.callbacks.savedAt(editor));
    const retryRecovery = editor.openingRecovery === 'retry';
    const retry = this.$('retry');
    paintValue(retry, 'textContent', retryRecovery ? 'Retry recovery' : 'Retry access');
    paintValue(retry, 'hidden', Boolean(editor.authorityRecovery || this.presentation.availabilityChecking ||
      !(retryRecovery || this.presentation.availabilityUnconfirmed || editor.unavailable)));
    if (this.kind && this.kind !== 'message') paintValue(this.$('send'), 'disabled', state.sendDisabled || editor.peopleSignedOut === true);
    paintValue(this.$('recipient-input'), 'disabled', state.readOnly);
    const choiceWord = this.paintChoice(state, { inStatus: true });
    const choose = this.$('choose-image'), add = this.$('add-image'), versions = this.$('review-versions');
    paintValue(choose, 'hidden', Boolean(editor.imageReservation));
    paintValue(choose, 'disabled', state.addDisabled);
    paintValue(add, 'hidden', choose.hidden || !this.pasteReady);
    paintValue(add, 'disabled', state.addDisabled);
    // The Paste image action checks this assignment by forcing the fallback label.
    if (add.textContent !== (this.pasteReady ? 'Paste image' : 'Add image')) {
      this.$('add-image').textContent = this.pasteReady ? 'Paste image' : 'Add image';
    }
    paintValue(this.$('cancel-image'), 'hidden', !editor.imageReservation);
    paintValue(versions, 'hidden', review ? review.hidden ||
      (!this.cardReply && !review.warning) : !this.callbacks.needsReview(editor));
    paintValue(versions, 'disabled', editor.openingRecovery === 'checking');
    if (review) paintValue(versions, 'textContent', review.text);
    // Status updates do not touch text or caret, even when uploads finish.
    this.paintImages(); this.callbacks.renderPending(this.$('pending'), editor, this.presentation);
    this.paintKind?.({ choiceWord, choiceLast, signedOut: !choiceLast && editor.peopleSignedOut });
  }
  async paste(event) {
    return pasteImages(event, files => this.addImages(files));
  }
  // Whether the image button can say Paste image: asked when the writing or
  // the window takes focus, never by prompting (image-pick.mjs).
  async checkClipboard() {
    const ready = await clipboardHoldsImage();
    if (this.disposed) return;
    if (ready !== Boolean(this.pasteReady)) { this.pasteReady = ready; if (this.editor) this.paintStatus(); }
  }
  // An image picked from the #img list: the #img words, which the list has
  // selected, come out as one edit, and the image's verified bytes go in as a
  // pasted image does, a copy of its own in this message.
  async pickImage(item) {
    const p = this.presentation, editor = this.editor;
    if (!this.admits(p, editor) || this.state().readOnly) return;
    this.input.deleteSelection();
    let file;
    try {
      const blob = await readInTurn(() => this.callbacks.imageBytes(item), { first: true });
      file = new File([blob], item.attachment.name, { type: blob.type });
    } catch (error) { this.notice([`${item.attachment.name}:`, error], p, editor); return; }
    if (this.presentation === p && this.editor === editor) return this.addImages([file]);
  }
  // Images pasted, picked or read from the clipboard, each through the same
  // admission and byte owner as Add image.
  async addImages(files) {
    const p = this.presentation, editor = this.editor;
    try {
      const refusal = pasteImageError(editor, 'reply', !this.admits(p, editor) || this.state().readOnly);
      if (refusal) throw Error(refusal);
      const uploads = this.callbacks.uploads(editor);
      const results = await Promise.allSettled(files.map(file => {
        try { return uploads.choose(this.reserveFiles(uploads, p, editor), file && namedPastedImage(file), { pasted: true }); } catch (error) { return Promise.reject(error); }
      }));
      const errors = results.filter(result => result.status === 'rejected');
      if (errors.length) this.notice(errors.map(result => result.reason), p, editor);
    } catch (error) { this.notice(error, p, editor); }
    finally { this.paintStatus(); }
  }
  reserveFiles(uploads, presentation, editor) {
    this.addressAgentDay(editor);
    return uploads.reserve(presentation);
  }

  addressAgentDay(editor) {
    const day = this.agentDay;
    if (!day || day.editor !== editor) return;
    if (addressedToAgentDay(editor.draft, day.id)) return;
    editor.edit({ addressees: [day.id], intent: 'tell', whisper: false });
    day.addressed = true;
  }

  agentDayDraftFits(editor, id) {
    const draft = editor.draft;
    if (draft.reply_to || draft.opening || draft.exchange_id || draft.whisper) return false;
    return addressedToAgentDay(draft, id) || agentDayWritingIsEmpty(editor);
  }

  showAgentDay(host, { id, name, current, leave, openSent, receive, hold }) {
    const editor = this.editor;
    const fits = editor && this.agentDayDraftFits(editor, id);
    if (this.agentDay?.host === host && this.agentDay.editor === editor && fits) {
      if (this.agentDay.name !== name) {
        this.agentDay.name = name;
        this.field.placeholder = `Message ${name}…`;
      }
      this.paintStatus();
      return true;
    }
    if (this.agentDay?.host === host) this.hideAgentDay(host);
    if (this.agentDay || this.sheet?.open || this.naming.sheet.open || this.bar.typedName ||
        !this.admits() || this.pageBusy() || this.root.hidden) return false;
    if (!fits || editor.submissions?.some(item => !item.detached && ['preparing', 'prepared'].includes(item.status))) return false;
    this.agentDay = { id, name, current, leave, openSent, receive, hold, host, editor, placeholder: this.field.placeholder };
    this.root.dataset.agentDayComposer = '';
    this.bar.fold();
    this.mode = this.kind = 'message';
    this.opening = Symbol();
    this.field.placeholder = `Message ${name}…`;
    host.append(this.root);
    this.bar.expand();
    this.paintStatus();
    return true;
  }

  focusAgentDay(host) {
    if (this.agentDay?.host === host && this.admits() && !this.field.readOnly) {
      this.field.focus({ preventScroll: true });
    }
  }

  hideAgentDay(host) {
    const day = this.agentDay;
    if (day?.host !== host) return;
    this.clearAgentSendReceipt?.();
    this.agentDay = null;
    delete this.root.dataset.agentDayComposer;
    this.bar.fold(); this.images?.close(); this.input?.mentions?.close();
    this.opening = Symbol();
    this.field.placeholder = day.placeholder;
    this.sheet.append(this.root);
    if (day.addressed && day.editor === this.editor && this.admits() && addressedToAgentDay(day.editor.draft, day.id) &&
        agentDayWritingIsEmpty(day.editor, { ...day.editor.draft, addressees: [] })) {
      day.editor.edit({ addressees: [], intent: null, whisper: null });
      this.callbacks.edit(day.editor, this.presentation);
    }
    showLine(this.$('notice'), '');
    this.paintRecipients(); this.paintStatus();
  }

  async waitForImageSend(imageWork, p, editor, opening) {
    const { mode, noteTarget } = this;
    const host = this.replyPencil?.hostedReplyField === this.field ? this.replyPencil : null;
    const send = { presentation: p, opening, editor, mode, sheetOpen: this.sheet?.open,
      host, hostOpening: host?.opening, hostOpen: host?.sheet.open };
    this.imageSend = send;
    this.paintStatus();
    try {
      if (!await imagesReadyForSend(editor, imageWork) || this.imageSend !== send ||
          !this.waitingImageSend() || !this.admits(p, editor)) return false;
      if (mode === 'note-card' && this.noteTarget !== noteTarget) return false;
      return true;
    } finally {
      if (this.imageSend === send) {
        this.imageSend = null;
        if (!this.disposed) this.paintStatus();
      }
    }
  }
  sendFromPencil() {
    const { opening, mode, sheet } = this;
    const current = () => sheet.open && this.opening === opening && this.mode === mode && this.admits();
    if (!current() || mode === 'search') return;
    if (mode === 'dossier-reply') {
      const reply = this.dossierReply?.composer;
      if (reply && reply.field === this.hostedReplyField)
        return reply.send(() => current() && this.hostedReplyField === reply.field);
      return;
    }
    return this.send(current);
  }
  pencilHistoryScope(choice) {
    if (!this.historyField || !this.sheet?.open || this.agentDay || !this.admits()) return null;
    const mode = this.mode ?? this.kind;
    if (mode === 'search' || mode === 'dossier-reply') return null;
    const fallbackTopic = this.callbacks.conversation?.sourceTopicId;
    const topicId = this.selectedPost()?.topicId ?? this.editor.context.topicId ?? fallbackTopic;
    if (!topicId) return null;
    // Ask and Tell are Dossier addressing choices. Whisper has its own history.
    const kind = mode === 'message' &&
      (choice?.whisper ?? whisperDraft(draftWithAddressing(this.editor, this.firstOfferEditor))) ? 'whisper' : mode;
    return ['pencil', topicId, kind];
  }

  pencilHistoryKey(choice) {
    const scope = this.pencilHistoryScope(choice);
    return scope ? this.callbacks.sendHistory.key(scope) : null;
  }

  async send(pencilCurrent = null, coverHistory = null) {
    if (this.callbacks.sendPaused?.(this.$('notice'))) return;
    this.input?.mentions?.close();
    const p = this.presentation, editor = this.editor, opening = this.opening;
    if (this.mode === 'search' || this.mode === 'dossier-reply' || editor?.peopleSignedOut || !this.admits(p, editor)) return;
    const openSent = this.popSent ?? this.resourceSent;
    if (!pencilCurrent && this.resourceSent && this.mode === 'message') {
      pencilCurrent = () => this.sheet.open && this.opening === opening && this.mode === 'message' && this.admits(p, editor);
    }
    const { sendDisabled, imageWork } = this.state();
    // A paste registers its selections synchronously. The sheet button can
    // still show the empty draft until the upload notification paints it.
    // Recompute its recipient guard too, before admitting the shortcut.
    if (pencilCurrent && !sendDisabled && (imageWork || editor.draft.attachments.length) && this.$('send').disabled)
      this.paintStatus();
    if (sendDisabled || pencilCurrent && this.$('send').disabled) return;
    this.dismissMove?.();
    if (imageWork) {
      if (!await this.waitForImageSend(imageWork, p, editor, opening)) return;
      const ready = this.state();
      if (ready.sendDisabled || ready.readOnly) return;
    }
    // A refusal in the sheet belongs to that attempt, not to the empty
    // composer that returns to the feed after a successful retry.
    if (pencilCurrent) {
      if (!pencilCurrent()) return;
      this.notice('');
    }
    const selected = this.conversation && this.selectedPost();
    if (selected && this.conversation.pending) {
      this.notice('');
      return this.sendToConversation(p, editor, { target: selected, pencilCurrent });
    }
    if (editor.draft.wiki_subject && (selected || (this.mode ?? this.kind) !== 'message')) {
      this.notice('Remove the Wiki page subject in Dossier before using this writing somewhere else.');
      return;
    }
    if (selected) {
      if (this.bar.holdSend()) return;
      this.notice('');
      const names = this.names(editor);
      const { intent, whisper } = sending(editor.draft, names, this.kindOf);
      if (whisper) {
        this.notice('Clear the destination to send a whisper. Your draft is kept.');
        return;
      }
      return this.sendToConversation(p, editor, { target: selected, pencilCurrent,
        addressing: { addressees: names, ...(intent ? { intent } : {}),
          ...(editor.draft.mention_exclusions ? { mention_exclusions: editor.draft.mention_exclusions } : {}) } });
    }
    if (this.kind && this.kind !== 'message') return this.startPage({ save: Boolean(pencilCurrent) });
    // A name typed in To and not named: Send waits, and says so (compose-bar.mjs).
    if (this.bar.holdSend()) return;
    if (pencilCurrent) this.bar.close();
    const agentDay = this.agentDay;
    const agentPageAddressee = agentDay?.id;
    if (agentPageAddressee) {
      this.clearAgentSendReceipt?.();
      this.addressAgentDay(editor);
    }
    const captureSend = this.cardReply && this.callbacks.captureSend?.(p, this.field);
    // The writing goes as the choice shows: a whisper, or a tell or ask that says so, to
    // whom the line said; Core resolves prose @names during preparation (addressing.py).
    try {
      const archive = this.cardReply && this.callbacks.checkReplyTarget
        ? await this.callbacks.checkReplyTarget(editor, p, this.$('reply-target')) : undefined;
      if (archive === null || !this.admits(p, editor) || pencilCurrent && !pencilCurrent()) return;
      const names = this.names(editor);
      const design = this.designPicker?.value(editor, this.designRecipients(names));
      const choice = sending(editor.draft, names, this.kindOf, replyContext(this, editor));
      if (choice.whisper && !canWhisper(names, this.kindOf)) return;
      const historyScope = this.historyField ? this.pencilHistoryScope(choice) : null;
      editor.edit(choice);
      const draft = editor.draft;
      const history = coverHistory ?? (historyScope ? { scope: historyScope } : null);
      // Inserting the local card above the dock and clearing a multiline
      // draft can both move the field before the first paint.
      const dock = this.callbacks.pending && !this.cardReply && !this.direct && !this.sheet?.open && !agentDay && !openSent;
      const before = dock && this.field.getBoundingClientRect();
      const sent = this.callbacks.send(editor, p, archive, design, agentPageAddressee, choice.whisper ? names[0] : null, history);
      if (this.admits(p, editor) && editor.draft !== draft) {
        this.drawEditor(); this.paintRecipients(); this.paintStatus({ choiceLast: true });
        if (this.cardReply && this.root?.closest?.('#inline-center-dossier-reply')?.closest('#new-message-sheet')?.open)
          this.focusWritingEnd(this.field);
        else this.field.focus({ preventScroll: true });
        this.callbacks.settled?.(editor, editor.submissions?.find(item => item.status === 'preparing' && !item.detached));
      }
      const version = editor.localVersion, cycle = editor.clientCycleId, noticeVersion = this.noticeVersion;
      const completion = { p, editor, opening, version, cycle, noticeVersion, openSent, agentDay, pencilCurrent,
        item: editor.submissions?.find(item => item.status === 'preparing' && !item.detached) };
      this.sendOpening = completion;
      if (captureSend && completion.item) captureSend(completion.item);
      // The pending card takes focus unless the dock keeps it for the next
      // message (a direct message or a new dossier in the feed).
      const pending = !openSent && completion.item && this.callbacks.pending?.(p, editor, completion.item, pencilCurrent);
      if (pending === true || pending === 'composer') {
        completion.leftPending = true;
        if (pending === 'composer') {
          completion.docked = true;
          this.clearDossierReceipt();
          this.bar.close();
          const doc = this.field.ownerDocument, win = doc.defaultView;
          if (before && before.bottom > 0 && before.top < win.innerHeight && doc.activeElement === this.field) {
            const delta = this.field.getBoundingClientRect().top - Math.max(0, before.top);
            if (delta) win.scrollBy({ top: delta, behavior: 'instant' });
          }
        } else if (!this.direct) {
          this.bar.fold();
          if (this.sheet?.open) { this.sentClosing = completion; this.sheet.close(); }
          if (this.cardReply && pencilCurrent?.()) this.replyPencil.sheet.close();
          this.callbacks.pendingFocus?.(completion.item);
        }
      }
      const result = await sent;
      if (result?.status === 'refused' && !result.detached && pencilCurrent?.() &&
          this.sendOpening === completion && this.noticeVersion === noticeVersion &&
          (editor.localVersion === version || result.restoredWriting && editor.restoredVersion === editor.localVersion)) {
        this.notice(result.receipt?.error ?? Error('Could not send. Your writing is kept.'), p, editor);
      }
      await this.finishSend(completion, result);
      return result;
    } catch (error) { this.notice(error, p, editor); }
  }
  checkSelectedPost() {
    const p = this.presentation, editor = this.editor, opening = this.opening;
    const target = this.conversation.pending?.target;
    const current = () => this.sheet?.open && this.opening === opening && this.destinationMode() && this.admits(p, editor) &&
      this.callbacks.conversation.ownsDraft(p, editor);
    if (!target || !current()) return;
    this.conversation.checkSelected(current, answer => this.sendToConversation(p, editor, { target }, answer))
      .catch(error => { if (current()) this.notice(error, p, editor); });
  }
  async sendToConversation(p, editor, options, checkedAnswer) {
    if (!options?.target || this.postingSelected) return;
    if (!checkedAnswer && !this.conversation.pending && !editor.draft.pencil_destination &&
        this.defaultDestination === options.target) {
      editor.edit({ pencil_destination: options.target });
    }
    const openCenter = !checkedAnswer && this.callbacks.captureCenterPost?.(options.target.topicId);
    const doc = this.root.ownerDocument, opening = this.opening, focus = doc.activeElement;
    const cycle = editor.clientCycleId, version = editor.localVersion;
    const uploadVersion = editor.uploadState?.revision ?? 0;
    const readyImages = currentImages(editor).map(image => image.selection_id);
    const { ownsDraft, keepDraft } = this.callbacks.conversation;
    const owns = () => ownsDraft(p, editor) && !editor.unavailable && !editor.authorityRecovery && !editor.conflict;
    const unchanged = () => owns() && editor.clientCycleId === cycle &&
      (editor.uploadState?.revision ?? 0) === uploadVersion &&
      this.conversation.holdsDraft(editor.draft);
    let clearedVersion;
    const clear = nextDraft => {
      editor.edit({
        body: '', attachments: [], quotes: [], addressees: [], intent: null, whisper: null,
        pencil_destination: null, mention_exclusions: null,
        caret: { start: 0, end: 0, direction: 'none' },
      });
      if (nextDraft) {
        editor.bindDraftIdentity(nextDraft);
        editor.ackVersion = editor.localVersion;
      }
      clearedVersion = editor.localVersion;
    };
    let confirmedPost = null, confirmedPending = null, keepForRecovery = true;
    try {
      this.postingSelected = editor;
      this.paintStatus();
      const sameOpening = () => this.admits(p, editor) && this.opening === opening && editor.clientCycleId === cycle && editor.localVersion === version;
      if (!this.conversation.pending) {
        const saved = await keepDraft(p, editor);
        if (!sameOpening()) return;
        if (!saved) throw Error('The destination could not be saved. Your draft is kept.');
      }
      const answer = checkedAnswer ?? await this.conversation.send(editor.draft, {
        ...options, historyScope: this.historyField ? this.pencilHistoryScope() : null,
      });
      if (!answer) return;
      const pending = this.conversation.pending, history = this.callbacks.sendHistory;
      if (history && Array.isArray(pending?.historyScope) && pending.historyScope[1] === pending.request.target.topic_id) {
        const key = history.key(pending.historyScope, pending.request.expected.authority.authority_epoch);
        history.record(key, pending.request.args.body);
      }
      confirmedPost = answer;
      confirmedPending = this.conversation.pending;
      const successor = answer.next_draft, remote = editor.conflict?.remote;
      const emptySuccessor = successor && remote?.id === successor.id && remote.generation === successor.generation &&
        remote.revision >= successor.revision && !holdsWriting(remote);
      if (emptySuccessor && ownsDraft(p, editor) && !editor.authorityRecovery &&
          (this.conversation.holdsDraft(editor.draft) ||
            editor.draft.generation === successor.generation && !holdsWriting(editor.draft))) {
        editor.conflict = null;
        if (!this.conversation.holdsDraft(editor.draft)) clear(remote);
      }
      // consume itself marks the editor image-busy. Check readiness before
      // that transaction and recheck identity, contents and selections inside.
      if (unchanged() && !imageBarrier(editor)) {
        if (readyImages.length) {
          if (!await this.callbacks.uploads(editor).consume(readyImages, unchanged, () => clear(emptySuccessor ? remote : successor))) return;
        } else clear(emptySuccessor ? remote : successor);
        if (this.admits(p, editor)) this.drawEditor();
      }
      const reconciled = () => owns() && !this.conversation.holdsDraft(editor.draft);
      keepForRecovery = !(reconciled() && await keepDraft(p, editor) && reconciled());
    } catch (error) { this.notice(error, p, editor); }
    finally {
      if (confirmedPost && this.admits(p, editor) && this.conversation.pending === confirmedPending) {
        try {
          const receipt = this.conversation.published(confirmedPost, confirmedPending, { keepForRecovery });
          // Only a rail shortcut closes its sheet. A typed route leaves the
          // same editor in place, even for a keyboard send.
          const current = () => this.admits(p, editor) && this.opening === opening &&
            this.destinationMode() && editor.clientCycleId === cycle && owns() &&
            (clearedVersion === undefined || editor.localVersion === clearedVersion) &&
            !holdsWriting(editor.draft) &&
            // A recovered operation can finish before the new tab's version
            // scan. Keep its link ready while the scan still owns the status.
            (!imageBarrier(editor) || checkedAnswer && editor.openingRecovery === 'checking');
          if (!keepForRecovery && current()) {
            const fromRail = opening && this.targetedOpening === opening && this.sheet?.open;
            if (fromRail || openCenter && await openCenter(confirmedPost.message_id)) {
              if (current() && this.sheet?.open) {
                this.bar.fold();
                this.sheet.close();
              }
            } else if (current()) {
              this.showRoutedReceipt(receipt);
              this.paintRecipients();
              this.defaultDestination = null;
            }
          }
        } catch (error) { this.notice(error, p, editor); }
      }
      this.postingSelected = null;
      if (this.admits(p, editor)) {
        this.paintStatus();
        if (confirmedPost && this.routedReceipt && this.opening === opening &&
            [focus, doc.body, this.sheet].includes(doc.activeElement)) this.field.focus({ preventScroll: true });
      }
    }
  }
  published(item) {
    const completion = this.sendOpening;
    if (completion?.item === item && !item.detached) {
      this.finishSend(completion, item)?.catch(error => this.notice(error, completion.p, completion.editor));
    }
  }
  async finishSend(completion, result) {
    if (completion.finished || result?.status !== 'confirmed' || result.detached || completion.editor.authorityRecovery) return;
    completion.finished = true;
    const latest = this.sendOpening === completion;
    if (latest) this.sendOpening = null;
    const day = completion.agentDay, receipt = result.receipt?.result;
    if (completion.docked && latest && receipt?.message_id && this.admits(completion.p, completion.editor) &&
        this.opening === completion.opening && !this.sheet?.open && !this.agentDay && this.mode === 'message') {
      this.showDossierReceipt(receipt.message_id);
    }
    if (day && day === this.agentDay && day.current() && receipt?.message_id) {
      day.receive?.(completion.p.topic, receipt, result.snapshot?.body ?? '');
    }
    if (completion.leftPending || this.direct) return;
    const { p, editor, opening, version, cycle, noticeVersion } = completion;
    // Confirmation may arrive through reconciliation. The empty successor and
    // this opening must still belong to this send before folding or landing.
    const current = () => this.admits(p, editor) &&
      this.opening === (completion.closedOpening ?? opening) && this.kind === 'message' &&
      editor.localVersion === version && editor.clientCycleId === cycle &&
      !currentImages(editor).length && !imageBarrier(editor) &&
      !this.imagePicker && !this.images?.open && !this.bar.panel && !this.naming.sheet.open &&
      !editor.authorityRecovery && !result.detached && this.noticeVersion === noticeVersion;
    if (!current()) return;
    if (completion.openSent && (!this.sheet?.open || this.mode !== 'message')) return;
    if (completion.pencilCurrent && !completion.pencilCurrent()) return;
    if (this.cardReply) {
      if (completion.pencilCurrent) this.replyPencil.sheet.close();
      return this.callbacks.sent?.(p, result);
    }
    if (this.agentDay) {
      const day = this.agentDay, message = result.receipt?.result?.message_id;
      if (!message || !day.current()) return;
      this.clearAgentSendReceipt?.();
      this.clearAgentSendReceipt = showAgentSendReceipt(this.$('notice'), {
        agent: day.name, topic: p.topic, message, open: day.openSent, hold: day.hold,
      });
      return;
    }
    const doc = this.root.ownerDocument, focused = this.root.contains(doc.activeElement), popped = this.popped, opener = this.popOpener;
    this.bar.fold();
    if (this.sheet?.open) {
      // Native dialog restoration happens as it closes; its queued close event
      // must finish before the confirmed card receives focus.
      const closed = new Promise(resolve => this.sheet.addEventListener('close', resolve, { once: true }));
      this.sentClosing = completion; this.sheet.close(); await closed;
    }
    if (completion.openSent) {
      const message = result.receipt?.result?.message_id;
      if (message && current()) return completion.openSent(message, current);
      return;
    }
    const returned = doc.activeElement;
    if (focused && current() && (this.root.contains(returned) || returned === doc.body ||
        popped && returned === opener)) {
      return this.callbacks.sent?.(p, result, () => current() && doc.activeElement === returned);
    }
  }
}
