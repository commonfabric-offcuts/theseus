import { checkedView, readFailure } from './freshness.mjs';
import { replyTarget } from './reply-target.mjs';
import { replyWords } from './reply-basis.mjs';
import { routeHref } from './topic-navigation.mjs';
import { currentImages, imageBarrier, samePin } from './upload-state.mjs';
import { WritingInput } from './writing-input.mjs';
import { holdsWriting, written } from './editor.mjs';
import { ComposeBar } from './compose-bar.mjs';
import { clipboardHoldsImage, clipboardImage } from './image-pick.mjs';
import { paintImageRows } from './image-rows.mjs';
import { listenForFileDrop, showFilePickerHint } from './file-picker.mjs';
import { imageChoices, imagesReadyForSend, namedPastedImage, pasteImageError, pasteImages, writingState } from './writing-helpers.mjs';

const canReply = item => Boolean(item && !item.whisper && !item.withheld && !item.removal && !item.withdrawal);
const sourceMatches = (source, ref, { topicId, rootId }, instanceId) =>
  source?.instance_id === instanceId && source.source_ref?.kind === ref.kind && source.source_ref.id === ref.id &&
  source.topic_id === topicId && source.dossier?.root_id === rootId && source.whisper === false &&
  !source.withheld && !source.removal && !source.withdrawal;
const pendingReply = editor => editor?.submissions.findLast(act => !act.detached && ['preparing', 'prepared'].includes(act.status));

const hasOtherWriting = editor => {
  const { quotes, whisper, intent } = editor.draft;
  return quotes.length || whisper || intent === 'ask';
};

// The hosted dossier owns the choice of parent. The registry owns every
// version and operation of the reply to that parent.
export class SheetDossierReply {
  constructor({ host, api, bootstrap, current, replyRegistry, modeTab, name, sent }) {
    Object.assign(this, { host, api, bootstrap, current, replyRegistry, name, sent });
    this.form = host.querySelector('form');
    this.target = this.form.querySelector('#inline-dossier-reply-target');
    this.status = this.form.querySelector('[role=status]');
    this.field = this.form.querySelector('textarea');
    this.sendButton = this.form.querySelector('[type=submit]');
    this.link = this.form.querySelector('[data-reply-open]');
    this.images = this.form.querySelector('[data-reply-images]');
    this.file = this.form.querySelector('[type=file]');
    this.plus = this.form.querySelector('.plus-button');
    this.addImage = this.form.querySelector('[data-reply-add-image]');
    this.chooseImage = this.form.querySelector('[data-reply-choose-image]');
    this.cancelImage = this.form.querySelector('[data-reply-cancel-image]');
    this.bar = new ComposeBar({ root: this.form, field: this.field, openers: { plus: this.plus },
      panels: { plus: this.form.querySelector('.plus-panel') }, changed: (_state, panel) => {
        if (panel === 'plus') this.checkClipboard();
        this.paint();
      } });
    const input = new WritingInput({ field: this.field, editor: () => this.choice?.editor,
      admits: () => this.current() && !this.field.readOnly,
      changed: editor => {
        const choice = this.choice;
        this.sentWords = choice.imageNotice = '';
        choice.registry.edited(editor).catch(error => this.error(choice, error));
      } });
    this.field.addEventListener('compositionstart', () => { this.composing = true; });
    this.field.addEventListener('compositionend', () => {
      this.composing = false;
      queueMicrotask(() => this.paint());
    });
    this.field.addEventListener('keydown', event => {
      if (input.writingKey(event) || modeTab?.(event) || event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
      if (event.key === 'Enter' && event.metaKey && !event.repeat) {
        event.preventDefault();
        if (!this.sendButton.disabled) this.send();
      }
    });
    this.form.addEventListener('submit', event => { event.preventDefault(); this.send(); });
    this.field.addEventListener('paste', event => pasteImages(event, files => this.addImages(files)));
    listenForFileDrop(this.field, () => this.current() && !this.plus.disabled, async files => {
      const choice = this.choice;
      try {
        const uploads = choice.registry.sessionFor(choice.editor).uploads;
        await this.chooseFiles({ choice, uploads, token: uploads.reserve(choice.presentation) }, files);
      } catch (error) { this.imageError(choice, error); this.paint(); }
    });
    showFilePickerHint(this.form.querySelector('.plus-path-hint'));
    this.chooseImage.onclick = () => this.openImagePicker();
    this.addImage.onclick = () => this.openImagePicker(true);
    this.cancelImage.onclick = () => this.cancelPicker();
    this.file.addEventListener('cancel', () => this.cancelPicker());
    this.file.addEventListener('change', event => {
      const picker = this.picker;
      this.picker = null;
      if (picker) this.chooseFiles(picker, [...(event.target.files ?? [])]);
    });
  }

  get editingField() { return !this.field.hidden && !this.host.hidden ? this.field : null; }
  get needsSourceCheck() { return ['checking', 'unconfirmed'].includes(this.choice?.sourceState); }

  focusWhenReady() {
    this.focusOrigin = this.field.ownerDocument.activeElement;
    this.paintFocus();
  }

  paintFocus() {
    if (!this.focusOrigin) return;
    if (!this.current() || this.field.ownerDocument.activeElement !== this.focusOrigin) {
      this.focusOrigin = null;
    } else if (this.editingField && !this.field.readOnly) {
      this.focusOrigin = null;
      this.field.focus({ preventScroll: true });
    }
  }

  reset(posted) {
    this.posted = posted;
    this.focusOrigin = null;
    this.choice = this.follower = this.followFailure = this.retargeting = null;
    this.sentWords = '';
    this.composing = false;
    this.cancelPicker();
    this.bar.close();
  }

  dispose() {
    this.disposed = true;
    this.follower = this.retargeting = null;
    this.cancelPicker();
    this.bar.dispose();
  }

  checkOnOpen(entries) {
    // Reopening the same posted dossier retains its choice and draft, but
    // must not revive an earlier shortcut that is still awaiting a picture.
    this.opening = Symbol();
    this.followFailure = null;
    const choice = this.choice;
    if (choice?.editor && !entries.has(choice.item.id)) choice.sourceState = 'checking';
  }

  latestPageRead(entries) {
    // A failed follow must not retry on every repaint. A successful dossier
    // read is a new chance to follow the same parent.
    this.followFailure = null;
    this.paint(entries);
  }

  // A page can omit the pinned parent because newer replies filled it.
  // Refresh that one source while open so a retraction can stop the editor
  // without moving the draft to whichever message came next.
  async checkSource(entries, options) {
    const choice = this.choice, posted = this.posted;
    if (!choice?.editor || !this.current()) return;
    const shown = entries.get(choice.item.id)?.item;
    if (shown) {
      choice.sourceState = canReply(shown) ? 'available' : 'unavailable';
      return;
    }
    choice.sourceState = 'checking';
    this.paint(entries);
    const ref = { kind: 'message', id: choice.item.id };
    let state, revision;
    try {
      const source = checkedView(await this.api.view('source', ref, options), this.bootstrap.instance_id);
      state = sourceMatches(source, ref, posted, this.bootstrap.instance_id) ? 'available' : 'unavailable';
      if (state === 'available') revision = source.revision;
    } catch (error) {
      state = readFailure(error).kind === 'forbidden' ? 'unavailable' : 'unconfirmed';
    }
    if (this.choice === choice && this.posted === posted && this.current() && !options.signal.aborted) {
      choice.sourceState = state;
      choice.sourceRevision = revision;
    }
  }

  paint(entries = this.entries ?? new Map()) {
    if (this.disposed) return;
    this.entries = entries;
    this.latest = null;
    for (const { item } of entries.values()) {
      if (canReply(item) && (!this.latest || item.seq > this.latest.seq)) this.latest = item;
    }
    const choice = this.choice;
    const { editor, presentation, registry, item, busy, error, sourceState } = choice ?? {};
    const shown = entries.get(item?.id)?.item;
    const available = entries.size && (shown ? canReply(shown) : sourceState === 'available');
    const pending = pendingReply(editor);
    if (!busy && choice?.attempt?.status === 'confirmed' && !choice.attempt.detached && !written(editor.draft)) {
      this.finish();
      return;
    }
    const current = !this.disposed && !this.host.hidden && this.current();
    const blocked = !available || !editor || !registry.isCurrent(presentation, editor) || editor.unavailable ||
      editor.authorityRecovery || editor.conflict || editor.adopting || hasOtherWriting(editor) ||
      !samePin(presentation.sourceAuthority, registry.runtime.current);
    const writable = current && !blocked && !error;
    const active = writable && !pending && !busy;
    const imageWork = active && registry.sessionFor(editor).uploads.selectionWork();
    const state = editor && writingState(editor, { active, imageWork });
    const related = item ?? this.latest;
    this.field.hidden = !related;
    this.field.readOnly = !active;
    this.sendButton.hidden = this.plus.hidden = !writable || Boolean(pending && !busy);
    const signedOut = Boolean(editor?.peopleSignedOut || this.api.signedOut);
    this.sendButton.disabled = !active || state.sendDisabled || signedOut;
    if (this.sendButton.firstChild) this.sendButton.firstChild.nodeValue = signedOut ? 'Sign in to send ' : 'Send reply ';
    this.plus.disabled = !active || state.addDisabled;
    this.chooseImage.hidden = Boolean(editor?.imageReservation);
    this.addImage.disabled = this.chooseImage.disabled = this.plus.disabled;
    this.addImage.hidden = this.chooseImage.hidden || !this.pasteReady;
    this.cancelImage.hidden = !this.picker;
    this.link.hidden = !related || !(this.followFailure && !choice || available && (error || pending || blocked));
    if (related) this.link.href = routeHref({ kind: 'topic', id: this.posted.topicId, message: related.id });
    const revision = shown ? shown.revision : choice?.sourceRevision;
    const excerpt = available && revision === choice?.excerptRevision ? choice?.excerpt : '';
    const recipients = editor?.draft.addressees.map(id => this.name?.(id) ?? id).join(', ');
    const label = related ? [this.label(related), excerpt && '“' + excerpt + '”', recipients && 'To ' + recipients]
      .filter(Boolean).join(' · ') : '';
    if (this.target.textContent !== label) this.target.textContent = label;
    if (!busy) {
      const body = pending?.snapshot.body ?? editor?.draft.body ?? '';
      if (this.field.value !== body) {
        this.field.value = body;
        if (!pending && editor?.draft.caret) this.field.setSelectionRange(editor.draft.caret.start, editor.draft.caret.end);
      }
    }
    const unavailable = sourceState === 'checking' ? 'Checking the reply’s message…' :
      sourceState === 'unconfirmed' ? 'The reply’s message could not be checked. Saved writing is kept.' :
        'The reply’s message is unavailable. Saved writing is kept.';
    const words = !choice ? this.followFailure?.error || (related ? 'Reading reply draft…' : '') :
      error || (!available ? unavailable : busy ? 'Sending reply…' : pending ? 'Checking whether the reply was sent…' :
      blocked ? 'Continue this saved reply in Conversation.' : choice.imageNotice || (imageWork ? 'Uploading images…' : imageBarrier(editor)) ||
      (written(editor.draft) ? registry.status(editor) : this.sentWords));
    if (this.status.textContent !== words) this.status.textContent = words;
    this.paintImages(choice, active);
    this.paintFocus();
    if (current) this.followLatest();
  }

  label(item) {
    return 'In reply to ' + (this.name?.(item.author_id) ?? item.author_id);
  }

  mayFollow() {
    const { choice, composing } = this;
    if (composing || this.bar.panel || this.retargeting || choice?.explicit || choice?.busy || choice?.error) return false;
    const editor = choice?.editor;
    return !editor || !(holdsWriting(editor.draft) || hasOtherWriting(editor) || editor.dirty ||
      pendingReply(editor) || currentImages(editor).length || imageBarrier(editor));
  }

  // Read the candidate while the previous editor stays writable. If the
  // person starts writing during the read, keep the editor they saw.
  async followLatest() {
    const { latest: item, posted, choice: previous } = this;
    const registry = this.replyRegistry?.();
    if (!posted || !registry || !item || previous?.item.id === item.id || !this.mayFollow() ||
        [this.follower, this.followFailure].some(target => target?.id === item.id && target.revision === item.revision)) return;
    const ticket = this.follower = { id: item.id, revision: item.revision };
    const current = () => this.follower === ticket && this.posted === posted && this.choice === previous &&
      this.latest?.id === item.id && this.current() && this.mayFollow();
    try {
      const choice = await this.readChoice(item, posted, registry, current);
      if (choice && current()) {
        this.choice = choice;
        this.followFailure = null;
      }
    } catch (error) {
      if (current()) this.followFailure = { ...ticket, error: error.message };
    } finally {
      if (this.follower === ticket) {
        this.follower = null;
        this.paint();
      }
    }
  }

  async begin(item, { replace }) {
    const { posted, choice: previous } = this, registry = this.replyRegistry?.();
    if (!posted || !registry || !replace() || !canReply(item)) return;
    if (previous?.busy || pendingReply(previous?.editor) || previous?.editor?.imageReservation)
      throw Error('Finish the open reply or image selection first.');
    const editor = previous?.editor, version = editor?.localVersion;
    this.follower = null;
    const ticket = this.retargeting = Symbol();
    const current = () => this.retargeting === ticket && this.choice === previous && this.posted === posted &&
      editor?.localVersion === version && !previous?.busy && !editor?.imageReservation && replace();
    try {
      if (editor && previous.item.id !== item.id) await previous.registry.persistLocal(editor);
      if (!current()) return;
      const choice = await this.readChoice(item, posted, registry, current, true);
      if (!choice || !current()) return;
      this.choice = choice;
      this.followFailure = null;
      this.sentWords = '';
      this.bar.close();
      this.paint();
      this.field.focus();
    } finally {
      if (this.retargeting === ticket) {
        this.retargeting = null;
        this.paint();
      }
    }
  }

  async readChoice(item, posted, registry, current, explicit = false) {
    const { topicId } = posted;
    const { topic } = checkedView(await this.api.view('reply_destination', { topic_id: topicId }), this.bootstrap.instance_id);
    if (!current()) return null;
    if (topic?.id !== topicId || topic.archived !== false) throw Error('Open Conversation to review the reply destination.');
    const ref = { kind: 'message', id: item.id };
    const presentation = await registry.initializeCard(ref, topic);
    if (!current()) return null;
    const editor = presentation?.editors.reply;
    // Other uses the current Ask. The registry can keep a presentation
    // opened before an edit, and that presentation still owns its draft.
    const source = explicit
      ? checkedView(await this.api.view('source', ref), this.bootstrap.instance_id)
      : presentation?.source;
    if (!current()) return null;
    if (!sourceMatches(source, ref, posted, this.bootstrap.instance_id) || editor?.context.topicId !== topicId ||
        editor.sourceRef.kind !== ref.kind || editor.sourceRef.id !== ref.id || presentation.destinationAvailable !== true)
      throw Error('The reply’s source could not be confirmed.');
    if (explicit && source.revision !== item.revision) throw Error('The question changed. Review it before answering again.');
    const body = replyWords(source.body, source.reply_basis, item.author_kind === 'agent');
    const { excerpt } = replyTarget({ source: { ...source, body } }, { sourceRef: ref, topicId }, topic);
    presentation.hidden = false;
    return { item, registry, presentation, editor, explicit, sourceState: 'available', sourceRevision: source.revision,
      attempt: pendingReply(editor), excerpt, excerptRevision: source.revision };
  }

  async checkClipboard() {
    const choice = this.choice;
    const ready = await clipboardHoldsImage();
    if (this.choice === choice && !this.disposed && this.pasteReady !== ready) {
      this.pasteReady = ready;
      this.paint();
    }
  }

  async openImagePicker(paste = false) {
    const choice = this.choice;
    if (!choice || !this.current() || this.plus.disabled) return;
    try {
      const uploads = choice.registry.sessionFor(choice.editor).uploads;
      choice.imageNotice = '';
      const token = uploads.reserve(choice.presentation);
      const picker = this.picker = { choice, uploads, token };
      if (paste) {
        const file = await clipboardImage();
        if (this.picker !== picker) return;
        this.picker = null;
        if (file) {
          await this.chooseFiles(picker, [namedPastedImage(file)]);
          return;
        }
        this.pasteReady = false;
        uploads.cancel(token);
        this.paint();
        return;
      }
      this.file.value = '';
      this.paint();
      this.file.click();
    } catch (error) {
      this.cancelPicker();
      this.imageError(choice, error);
      this.paint();
    }
  }

  cancelPicker() {
    const picker = this.picker;
    this.picker = null;
    picker?.uploads.cancel(picker.token);
    this.file.value = '';
    this.paint();
  }

  async chooseFiles({ choice, uploads, token }, files) {
    try {
      if (this.choice !== choice || choice.sourceState !== 'available') uploads.cancel(token);
      else await uploads.chooseFiles(token, files);
    }
    catch (error) { this.imageError(choice, error); }
    finally { this.paint(); }
  }

  async addImages(files) {
    const choice = this.choice;
    if (!choice?.editor) return;
    try {
      const refusal = pasteImageError(choice.editor, 'reply', !this.current() || this.plus.disabled);
      if (refusal) throw Error(refusal);
      if (files.some(file => !file)) throw Error('Could not read the pasted image. Try Add image to choose the file.');
      choice.imageNotice = '';
      const uploads = choice.registry.sessionFor(choice.editor).uploads;
      const results = await Promise.allSettled(files.map(async file => {
        const named = namedPastedImage(file);
        await uploads.choose(uploads.reserve(choice.presentation), named);
      }));
      const failure = results.find(result => result.status === 'rejected');
      if (failure) this.imageError(choice, failure.reason);
    } catch (error) { this.imageError(choice, error); }
    finally { this.paint(); }
  }

  imageError(choice, error) {
    if (this.choice === choice) choice.imageNotice = error.message;
  }

  paintImages(choice, active) {
    if (!choice?.editor || choice.registry.sessions.get(choice.editor.key)?.editor !== choice.editor) {
      this.images.replaceChildren();
      return;
    }
    const { registry, editor, presentation } = choice;
    const uploads = registry.sessionFor(editor).uploads;
    paintImageRows(this.images, imageChoices(uploads, active), active, async (action, image, control) => {
      try {
        if (this.choice !== choice || !this.current() || this.field.readOnly || !registry.isCurrent(presentation, editor)) return;
        choice.imageNotice = '';
        await uploads[action.method](image.id);
        const doc = this.host.ownerDocument;
        if (action.method === 'remove' && this.choice === choice && this.current() &&
            [doc.body, control].includes(doc.activeElement)) this.field.focus({ preventScroll: true });
      } catch (error) { this.imageError(choice, error); }
      finally {
        if (control.isConnected) control.disabled = this.field.readOnly;
        this.paint();
      }
    }, id => uploads.preview(id));
  }

  async send(onConfirmed = null) {
    const choice = this.choice;
    this.paint();
    if (!choice || this.choice !== choice || !this.current() || this.api.signedOut || this.sendButton.disabled) return;
    const { editor, presentation, registry } = choice;
    const imageWork = registry.sessionFor(editor).uploads.selectionWork();
    const opening = this.opening;
    const current = () => this.choice === choice && !this.disposed && !this.host.hidden &&
      this.opening === opening && this.current() && !this.api.signedOut && !editor.peopleSignedOut &&
      registry.isCurrent(presentation, editor);
    this.field.focus({ preventScroll: true });
    choice.busy = true;
    this.paint();
    try {
      if (imageWork && (!await imagesReadyForSend(editor, imageWork) || !current())) return;
      const { localVersion, clientCycleId, sourceRef } = editor;
      const source = checkedView(await this.api.view('source', sourceRef), this.bootstrap.instance_id);
      if (!current() || localVersion !== editor.localVersion || clientCycleId !== editor.clientCycleId) return;
      if (!sourceMatches(source, sourceRef, this.posted, this.bootstrap.instance_id)) throw Error('The reply’s message is unavailable. Saved writing is kept.');
      if (editor.conflict || editor.authorityRecovery || hasOtherWriting(editor) || imageBarrier(editor) || pendingReply(editor) ||
          !samePin(presentation.sourceAuthority, registry.runtime.current)) return;
      const sending = registry.send(editor, { presentation, stay: true, replyArchiveConfirmed: false });
      choice.attempt = editor.submissions.at(-1);
      choice.onConfirmed = onConfirmed;
      const result = await sending;
      if (this.choice !== choice) return;
      if (result?.status === 'confirmed' && !result.detached && !written(editor.draft)) this.finish();
      else if (result?.status === 'refused' || result?.detached) this.error(choice, Error('The reply was not sent. Review it in Conversation.'));
    } catch (error) { this.error(choice, error); }
    finally {
      choice.busy = false;
      if (this.choice === choice) this.paint();
    }
  }

  error(choice, error) {
    if (this.choice !== choice) return;
    choice.error = error.message;
    this.paint();
  }

  finish() {
    const { onConfirmed } = this.choice;
    this.choice.onConfirmed = null;
    this.choice.attempt = null;
    this.choice.explicit = false;
    this.choice.imageNotice = '';
    this.sentWords = 'Reply sent';
    this.paint();
    this.sent();
    onConfirmed?.();
  }
}
