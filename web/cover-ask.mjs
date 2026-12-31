import { Editor, editorKey, restoreEditor } from './editor.mjs';
import { EditorSession } from './session.mjs';
import { same } from './cleanup.mjs';
import { Uploads } from './uploads.mjs';
import { currentImages, imageBarrier } from './upload-state.mjs';
import { WritingInput } from './writing-input.mjs';
import { HistoryField } from './send-history.mjs';
import { MentionPick } from './mention-pick.mjs';
import { retainTouchSendFocus } from './compose-bar.mjs';
import { paintImageRows } from './image-rows.mjs';
import { imageChoices, imagesReadyForSend, namedPastedImage, pasteImages } from './writing-helpers.mjs';
import { clipboardHoldsImage, clipboardImage } from './image-pick.mjs';
import { listenForFileDrop, showFilePickerHint } from './file-picker.mjs';

let nextAsk = 0;

function attachmentBlock(entry) {
  if (!entry.uploads) return null;
  if (entry.uploads.removing.size) return 'Wait for the file to be removed.';
  if (entry.uploads.current().some(file => file.remove_requested)) return 'Retry removing the file before sending.';
  return imageBarrier(entry.editor);
}

// Uploads publish and remove files through their own journal transitions.
// The last typing stamp can predate Ready, even for the draft just sent.
function matchesChoiceDraft(entry, row) {
  const { editor } = entry;
  if (!row || row.snapshot.draft.body !== entry.writing.body) return false;
  if (!editor.uploadState) return row.stamp === entry.stamp;
  const saved = row.snapshot;
  return saved.clientCycleId === editor.clientCycleId && saved.localVersion === editor.localVersion &&
    saved.uploadState?.revision === editor.uploadState.revision && same(saved.draft, editor.draft);
}

function paintFileStemGaps(chips) {
  const cuts = [...chips.querySelectorAll('.file-chip-stem')].map(stem => {
    const suffix = stem.nextElementSibling;
    // Measure the space the stem would have before adding its suffix gap.
    // Including the current gap keeps a near-fit name from toggling on resize.
    const gap = parseFloat(stem.ownerDocument.defaultView.getComputedStyle(suffix).marginInlineStart);
    const room = Math.round(stem.getBoundingClientRect().width + gap);
    return [stem, room > 0 && stem.scrollWidth > room];
  });
  for (const [stem, cut] of cuts) stem.toggleAttribute('data-truncated', cut);
}

function drawExtras(doc, fieldBox, field) {
  const make = (tag, className, text) => {
    const node = doc.createElement(tag);
    node.className = className;
    if (tag === 'button') node.type = 'button';
    if (text) node.textContent = text;
    return node;
  };
  field.id = 'cover-ask-field-' + ++nextAsk;
  const plus = make('button', 'plus-button cover-ask-plus');
  const square = make('span', '');
  square.setAttribute('aria-hidden', 'true');
  square.append(make('span', '', '+'));
  plus.append(square);
  plus.hidden = true;
  plus.setAttribute('aria-label', 'Add to this Ask');
  plus.setAttribute('aria-haspopup', 'dialog');
  plus.setAttribute('aria-expanded', 'false');
  const panel = make('div', 'compose-panel plus-panel cover-ask-panel');
  panel.id = field.id + '-plus';
  panel.hidden = true;
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-label', 'Add to this Ask');
  plus.setAttribute('aria-controls', panel.id);
  const close = make('button', 'panel-done', '✕');
  close.setAttribute('aria-label', 'Close');
  const tiles = make('div', 'tiles');
  const choose = make('button', 'tile', 'Add file');
  const paste = make('button', 'tile', 'Paste image');
  paste.hidden = true;
  tiles.append(choose, paste);
  const hint = make('p', 'plus-path-hint');
  hint.append('Paste a path: ', make('kbd', '', '⌘⇧G'), ' in the file dialog');
  hint.hidden = true;
  panel.append(tiles, close, hint);
  const picker = doc.createElement('input');
  picker.type = 'file';
  picker.multiple = true;
  picker.hidden = true;
  const chips = make('div', 'attachments image-strip cover-ask-chips');
  fieldBox.append(plus, picker);
  return { plus, panel, close, choose, paste, picker, chips, hint };
}

export function drawCoverAsk(doc, row) {
  const fieldBox = doc.createElement('div');
  fieldBox.className = 'cover-ask-box';
  const field = doc.createElement('textarea');
  field.className = 'cover-ask-field'; field.rows = 1; field.disabled = true;
  const mirror = doc.createElement('span');
  mirror.className = 'cover-ask-size'; mirror.setAttribute('aria-hidden', 'true');
  const hint = doc.createElement('span');
  hint.className = 'cover-ask-placeholder'; hint.setAttribute('aria-hidden', 'true');
  const hintName = doc.createElement('span');
  hintName.className = 'cover-ask-placeholder-name';
  hint.append('Ask ', hintName, ' about this…');
  fieldBox.append(mirror, field, hint);
  const ask = doc.createElement('button');
  ask.type = 'button'; ask.className = 'cover-answer'; ask.disabled = true; ask.textContent = 'Ask';
  const shortcut = doc.createElement('span');
  shortcut.className = 'cover-ask-shortcut'; shortcut.setAttribute('aria-hidden', 'true'); shortcut.textContent = '⌘↵';
  ask.append(' ', shortcut);
  const composer = doc.createElement('button');
  composer.type = 'button'; composer.className = 'cover-ask-composer'; composer.hidden = true;
  composer.textContent = 'Open in composer ↗';
  const recoveryBox = doc.createElement('div');
  recoveryBox.className = 'review-chips cover-ask-recovery'; recoveryBox.hidden = true;
  const recovery = doc.createElement('button');
  recovery.type = 'button'; recovery.className = 'recovery-link'; recovery.textContent = 'Check recovery';
  recoveryBox.append(recovery);
  const status = doc.createElement('span');
  status.className = 'cover-answer-status'; status.setAttribute('role', 'status');
  const reply = doc.createElement('button');
  reply.type = 'button'; reply.className = 'cover-ask-reply'; reply.hidden = true;
  reply.textContent = 'Reply below';
  const extras = drawExtras(doc, fieldBox, field);
  row.append(fieldBox, ask, extras.panel, extras.chips, composer, recoveryBox, status, reply);
  row.onclick = event => event.stopPropagation();
  row.onkeydown = event => event.stopPropagation();
  return { row, fieldBox, field, mirror, placeholder: hint, hintName, ask, composer, recoveryBox, recovery, status, reply, ...extras };
}

// The cover owns its own draft and uploaded selections until the normal
// reply editor durably takes the writing and verified attachment refs.
export class CoverAsks {
  constructor({ instanceId, actor, nameOf, available, eligible, replyBelow, transfer, review, members, uploadOwner, history }) {
    Object.assign(this, { instanceId, actor, nameOf, available, eligible, replyBelow, transfer, review, members, uploadOwner, history });
    this.drafts = new Map();
  }

  mount(controls, { id, topicId, keeper, quote }) {
    const context = { instanceId: this.instanceId, actor: this.actor, kind: 'reply', topicId, sourceRef: { kind: 'cover', id } };
    const key = editorKey(context);
    if (!this.drafts.has(key)) this.drafts.set(key, { id, topicId, context, key, controls: new Set(), writing: null, ready: false });
    const entry = this.drafts.get(key);
    for (const other of entry.controls) if (other !== controls && !other.row.isConnected) {
      other.chipSizes?.disconnect();
      other.historyField?.dispose();
      other.historyField = null;
      entry.controls.delete(other);
    }
    entry.controls.add(controls);
    controls.target = { keeper, quote };
    controls.answer = (opener, send, option = false) => {
      if (!controls.row.isConnected || entry.busy || entry.adopting) return;
      if (!this.hasWriting(entry)) return send();
      return this.submit(entry, opener, true, { send, option });
    };
    controls.replyToChoice = (opener, choice, fallback) => {
      if (!controls.row.isConnected || entry.busy || entry.adopting) return;
      if (!this.hasWriting(entry)) return fallback();
      return this.submit(entry, opener, false, { choice, openChoice: () => fallback(true) });
    };
    controls.writingInput ??= new WritingInput({ field: controls.field });
    controls.writingInput.admits = () => controls.row.isConnected && this.canWrite(entry) && Boolean(this.target(entry, controls));
    if (this.history) controls.historyField ??= new HistoryField({
      field: controls.field, host: controls.fieldBox, history: this.history,
      key: () => controls.writingInput.admits() ? this.history.key(['cover-ask', entry.id]) : null,
      blocked: () => Boolean(controls.mention?.open || !controls.panel.hidden),
    });
    controls.field.oninput = () => {
      const target = this.target(entry, controls);
      if (!this.canWrite(entry) || !controls.row.isConnected || !target) {
        this.paint(entry);
        return;
      }
      const body = controls.field.value;
      this.write(entry, target, body);
      controls.mention?.update();
    };
    const submit = (event, direct) => {
      event.preventDefault?.();
      event.stopPropagation();
      if (controls.row.isConnected) return this.submit(entry, controls.field, direct);
    };
    controls.field.onkeydown = event => {
      event.stopPropagation();
      if (controls.writingInput.writingKey(event) || controls.historyField?.keydown(event)) return;
      if (event.key === 'Enter' && event.metaKey && !event.isComposing && event.keyCode !== 229 && !event.repeat) submit(event, true);
    };
    controls.ask.onclick = event => submit(event, true);
    controls.composer.onclick = event => submit(event, false);
    controls.reply.onclick = event => {
      event.stopPropagation();
      if (!controls.row.isConnected || !this.available(topicId)) return;
      if (this.hasWriting(entry) && entry.writing.quote)
        return this.submit(entry, controls.reply, false);
      return this.replyBelow(id, topicId, controls.reply);
    };
    controls.recovery.onclick = () => this.review({
      opener: controls.recovery, field: controls.field,
      current: () => controls.row.isConnected && this.available(entry.topicId),
      currentWords: () => entry.writing?.body ?? '',
      currentFiles: () => currentImages(entry.editor ?? {}).map(file => file.file?.name ?? 'Attachment'),
      copies: cursor => this.copies(entry, cursor),
      canRecover: () => this.canRecover(entry),
      recover: (candidate, current) => this.adopt(entry, candidate, current),
    });
    if (this.uploadOwner && !controls.attachmentsMounted) this.mountExtras(entry, controls);
    this.paint(entry);
    this.recover(entry);
  }

  hasWriting(entry) {
    return Boolean(entry.writing?.body.trim() || entry.uploads?.current().length);
  }

  write(entry, target, body, keepTarget = false) {
    const writing = body || keepTarget || entry.uploads?.current().length ? { ...target, body } : null;
    entry.writing = writing;
    if (!writing && entry.editor.uploadState && !entry.editor.uploadState.entries.some(file => file.bytes_ref)) {
      entry.editor = new Editor(entry.context);
      entry.uploads = entry.session = entry.snapshot = null;
    }
    entry.editor.edit({ body, quotes: writing ? [writing.quote] : [], addressees: writing ? [writing.keeper] : [] });
    return this.save(entry);
  }

  ensureUploads(entry) {
    if (entry.uploads) return entry.uploads;
    const registry = this.uploadOwner(), editor = entry.editor;
    if (!registry || registry.disposed || !editor) throw Error('The Ask draft is unavailable.');
    const session = new EditorSession(editor, { api: registry.api, journal: this.journal,
      authority: registry.runtime.current, runtime: registry.runtime, snapshot: entry.snapshot });
    const current = () => entry.editor === editor && this.journal === session.journal;
    session.registered = current;
    entry.session = session;
    return entry.uploads = new Uploads(session, registry, { current, changed: () => this.paint(entry) });
  }

  mountExtras(entry, controls) {
    controls.attachmentsMounted = true;
    const { row, field, plus, panel, close, choose, paste, picker, hint, writingInput } = controls;
    showFilePickerHint(hint);
    retainTouchSendFocus(plus, field);
    retainTouchSendFocus(controls.ask, field);
    // Keep the quiet plus in place between a mouse press and its click.
    plus.addEventListener('mousedown', event => {
      if (event.button === 0 && field.ownerDocument.activeElement === field) event.preventDefault();
    });
    const admits = () => writingInput.admits();
    const closePanel = () => { panel.hidden = true; plus.setAttribute('aria-expanded', 'false'); };
    controls.mention = new MentionPick({ field, admits, members: () => this.members(entry.topicId),
      insert: text => writingInput.insertText(text) });
    field.addEventListener('focusin', () => { closePanel(); this.paint(entry); });
    row.addEventListener('focusout', event => {
      if (!row.contains(event.relatedTarget)) { closePanel(); controls.mention.close(); }
      queueMicrotask(() => this.paint(entry));
    });
    plus.onclick = async () => {
      if (!admits()) return;
      if (!panel.hidden) { closePanel(); field.focus(); return; }
      controls.mention.close();
      panel.hidden = false; plus.setAttribute('aria-expanded', 'true');
      choose.focus();
      const hasImage = await clipboardHoldsImage();
      if (admits() && !panel.hidden) paste.hidden = !hasImage;
    };
    close.onclick = () => { closePanel(); field.focus(); };
    controls.closePanel = closePanel;
    panel.addEventListener('keydown', event => {
      if (event.key === 'Escape') { event.preventDefault(); closePanel(); field.focus(); }
    });
    choose.onclick = () => {
      if (!admits()) return;
      controls.fileSelection = entry.editor;
      picker.value = '';
      picker.click();
      closePanel();
      field.focus({ preventScroll: true });
    };
    picker.addEventListener('cancel', () => { controls.fileSelection = null; });
    picker.onchange = () => {
      const selected = controls.fileSelection;
      controls.fileSelection = null;
      if (selected === entry.editor && admits()) return this.attach(entry, controls, [...picker.files], true);
    };
    paste.onclick = async () => {
      if (!admits()) return;
      const editor = entry.editor;
      const file = await clipboardImage();
      if (editor !== entry.editor || !admits()) return;
      closePanel();
      if (file) await this.attach(entry, controls, [namedPastedImage(file)]);
      field.focus({ preventScroll: true });
    };
    field.addEventListener('paste', event => {
      if (admits()) return pasteImages(event, files =>
        this.attach(entry, controls, files.map(file => file && namedPastedImage(file))));
    });
    listenForFileDrop(field, admits, files => this.attach(entry, controls, files, true));
  }

  async attach(entry, controls, files, fromFilePicker = false) {
    const target = this.target(entry, controls);
    if (!files.length || !controls.row.isConnected || !this.canWrite(entry) || !target) return;
    entry.notice = '';
    try {
      const uploads = this.ensureUploads(entry);
      // Journal writes and capture serialize on the same key. Register the
      // selection in this paste event so the next keystroke can wait for it.
      if (!entry.writing) this.write(entry, target, '', true);
      if (!this.canWrite(entry) || !controls.row.isConnected) return;
      const results = await Promise.allSettled(files.map(file => uploads.add(file, { fromFilePicker, pasted: !fromFilePicker })));
      const failures = results.filter(result => result.status === 'rejected');
      if (failures.length) entry.notice = failures.map(result => result.reason.message).join(' ');
    } catch (error) { entry.notice = error.message; }
    finally {
      if (!this.hasWriting(entry) && entry.writing && !entry.writing.body) {
        const notice = entry.notice;
        await this.write(entry, target, '');
        if (notice) entry.notice = notice;
      }
      this.paint(entry);
    }
  }

  paintAttachments(entry, controls, active) {
    const uploads = entry.uploads;
    const choices = uploads ? imageChoices(uploads, active).map(choice => {
      if (choice.rejected) return choice;
      const file = uploads.find(choice.id).file;
      return { ...choice, file: file ? { name: file.name, size: file.size } : choice.file };
    }) : [];
    paintImageRows(controls.chips, choices, active, async (action, choice, control) => {
      if (uploads !== entry.uploads || !controls.row.isConnected || !this.canWrite(entry)) return;
      entry.notice = '';
      try {
        await uploads[action.method](choice.id);
        if (action.method === 'remove') {
          if (uploads === entry.uploads && !this.hasWriting(entry) && entry.writing && !entry.writing.body)
            await this.write(entry, entry.writing, '');
          if (controls.row.isConnected && controls.field.ownerDocument.activeElement === controls.field.ownerDocument.body)
            controls.field.focus({ preventScroll: true });
        }
      } catch (error) { entry.notice = error.message; }
      finally {
        if (control.isConnected) control.disabled = !this.canWrite(entry) || !this.target(entry, controls);
        this.paint(entry);
      }
    });
    if (choices.length) {
      paintFileStemGaps(controls.chips);
      if (!controls.chipSizes) {
        controls.chipSizes = new ResizeObserver(() => paintFileStemGaps(controls.chips));
        controls.chipSizes.observe(controls.chips);
      }
    } else if (controls.chipSizes) {
      controls.chipSizes.disconnect();
      controls.chipSizes = null;
    }
  }

  useJournal(journal) {
    this.journal = journal;
    for (const entry of this.drafts.values()) {
      this.paint(entry);
      this.recover(entry);
    }
  }

  canWrite(entry) {
    return entry.ready && !entry.busy && !entry.adopting && this.available(entry.topicId);
  }

  get unprotected() {
    return [...this.drafts.values()].some(entry => entry.saving || entry.saveFailed ||
      entry.editor?.imageBusy || entry.editor?.imageStorageError ||
      currentImages(entry.editor ?? {}).some(file => ['capturing', 'memory-only'].includes(file.bytes_state)));
  }

  target(entry, controls, direct = false) {
    const target = entry.writing ?? controls.target;
    const { keeper, quote } = target;
    if (!keeper || !quote) return null;
    // A note answers the selected Ask. Only a separate Ask addresses the keeper.
    if (!direct && (controls.options || controls.editedReply)) return target;
    return keeper !== this.actor && this.eligible(keeper, entry.topicId) ? target : null;
  }

  paintRecipients(topicId) {
    for (const entry of this.drafts.values()) {
      if (entry.topicId === topicId) this.paint(entry, true);
    }
  }

  paint(entry, recipientsOnly = false) {
    const text = entry.writing?.body ?? '', typed = this.hasWriting(entry);
    const blocked = attachmentBlock(entry);
    const uploading = blocked && entry.uploads?.selectionWork();
    for (const controls of entry.controls) {
      const { fieldBox, field, mirror, hintName, ask, composer, status, reply } = controls;
      const keeper = this.target(entry, controls, true)?.keeper;
      const hasTarget = Boolean(keeper);
      const showField = hasTarget || Boolean(this.target(entry, controls));
      const mayReply = this.available(entry.topicId);
      const name = keeper ? this.nameOf(keeper) : '';
      // Participant reads also arrive after unrelated acts. Avoid rewriting
      // the field, its sizing mirror and attachments on every visible cover.
      // A teammate may now match even when the keeper is unchanged.
      if (recipientsOnly) controls.mention?.refresh();
      const previous = controls.recipient;
      if (recipientsOnly && previous && previous.keeper === keeper &&
          previous.name === name && previous.mayReply === mayReply) continue;
      controls.recipient = { keeper, name, mayReply };
      const available = entry.ready && mayReply && showField;
      fieldBox.hidden = !showField;
      ask.hidden = !hasTarget;
      reply.hidden = showField || !mayReply;
      const prompt = name ? `Ask ${name} about this…` : hasTarget ? 'Ask about this…' : 'Add a note…';
      if (field.placeholder !== prompt) {
        field.placeholder = prompt;
        field.setAttribute('aria-label', prompt);
        hintName.textContent = name;
        if (hasTarget) controls.placeholder.replaceChildren('Ask ', hintName, ' about this…');
        else controls.placeholder.textContent = prompt;
      }
      if (field.value !== text) field.value = text;
      mirror.textContent = text + '\u200b';
      field.disabled = !available;
      const busy = Boolean(entry.busy || entry.adopting);
      reply.disabled = busy;
      field.readOnly = busy;
      controls.historyField?.sync();
      ask.disabled = !hasTarget || !available || busy || !typed || Boolean(blocked && !uploading);
      composer.disabled = !available || busy || Boolean(blocked);
      composer.hidden = !hasTarget || !typed;
      const cue = controls.options && typed ? 'Your note goes with the option you pick.' : '';
      status.textContent = entry.notice || (uploading ? entry.busy ? 'Sending…' : 'Uploading images…' : blocked || cue);
      status.classList.toggle('cover-note', Boolean(cue && status.textContent === cue));
      if (controls.attachmentsMounted) {
        controls.plus.hidden = !available || !(typed || fieldBox.contains(field.ownerDocument.activeElement) ||
          controls.panel.contains(field.ownerDocument.activeElement));
        controls.plus.disabled = busy;
        if (!available || busy) { controls.closePanel(); controls.mention.close(); }
        this.paintAttachments(entry, controls, available && !busy);
      }
      controls.recoveryBox.hidden = !entry.hasCopies;
      controls.recovery.disabled = !this.available(entry.topicId) || Boolean(entry.loading || busy);
    }
  }

  async copies(entry, cursor = null) {
    const page = await this.journal.candidates(entry.key, { cursor, limit: 10 });
    return { ...page, items: page.items.filter(copy => copy.availability !== 'available' || copy.snapshot?.draft?.body ||
      currentImages(copy.snapshot).length) };
  }

  mayReplace(entry) {
    return !entry.writing && !entry.saving && !entry.saveFailed && !entry.busy && this.available(entry.topicId);
  }

  canRecover(entry) {
    return !entry.adopting && this.mayReplace(entry);
  }

  take(entry, row) {
    const draft = row?.snapshot.draft;
    entry.snapshot = row?.snapshot;
    entry.editor = row?.snapshot.format === 2 ? restoreEditor(entry.context, null, row.snapshot) : new Editor(entry.context, draft);
    entry.session = entry.uploads = null;
    if (row?.snapshot.format === 2 && this.uploadOwner) this.ensureUploads(entry);
    entry.writing = draft && (draft.body || currentImages(entry.editor).length)
      ? { body: draft.body, quote: draft.quotes[0], keeper: draft.addressees[0] } : null;
    entry.stamp = row?.stamp;
    entry.notice = '';
    entry.ready = true;
  }

  async adopt(entry, candidate, current) {
    if (!current() || !this.canRecover(entry)) throw Error('The current writing changed. Review it before recovering.');
    entry.adopting = true;
    this.paint(entry);
    const owns = () => current() && this.mayReplace(entry);
    try {
      const row = await this.journal.adopt(entry.key, candidate, owns, { replaceEmpty: entry.stamp ?? null });
      this.take(entry, row);
    } finally {
      entry.adopting = false;
      this.paint(entry);
    }
  }

  recover(entry) {
    if (!this.journal || entry.loading || entry.ready) return;
    const journal = this.journal;
    let own, inspected = false;
    entry.loading = (async () => {
      own = await journal.own(entry.key);
      inspected = true;
      let row = own;
      const page = await this.copies(entry);
      let candidate;
      if (!row) {
        const previousId = journal.previousWriter && journal.previousWriter !== journal.writerId
          ? JSON.stringify([entry.key, journal.previousWriter]) : null;
        const [previous] = previousId ? await journal.current(entry.key, [previousId]) : [];
        const available = page.items.filter(copy => copy.availability === 'available');
        if (previous?.availability === 'available') candidate = previous;
        else if (!previous && !page.nextCursor && available.length === 1) [candidate] = available;
        entry.hasCopies = Boolean(page.nextCursor || page.items.some(copy => copy.id !== candidate?.id) || previous && !candidate);
        if (candidate) {
          entry.hasCopies = true;
          row = await journal.adopt(entry.key, candidate, () => this.canRecover(entry));
          entry.hasCopies = Boolean(page.nextCursor || page.items.some(copy => copy.id !== candidate.id));
        }
      } else entry.hasCopies = Boolean(page.nextCursor || page.items.length);
      this.take(entry, row);
    })().catch(error => {
      if (inspected) this.take(entry, own);
      entry.notice = error.message;
    }).finally(() => {
      entry.loading = null;
      this.paint(entry);
    });
  }

  save(entry) {
    const editor = entry.editor;
    const snapshot = () => entry.session?.snapshot() ?? editor.snapshot();
    const current = () => entry.editor === editor;
    const put = editor.uploadState ? this.journal.saveLatest(entry.key, snapshot, current, undefined, undefined, editor)
      : this.journal.save(snapshot(), undefined, undefined, editor, current);
    const saving = put.then(stamp => {
      entry.stamp = stamp;
      if (entry.saving === saving) { entry.notice = ''; entry.saveFailed = false; }
    }, () => {
      if (entry.saving === saving) {
        entry.notice = 'Could not keep this Ask on this device. Edit it or try again to save it.';
        entry.saveFailed = true;
      }
    }).finally(() => {
      if (entry.saving === saving) { entry.saving = null; this.paint(entry); }
    });
    entry.saving = saving;
    this.paint(entry);
    return saving;
  }

  cleared(entry, editor) {
    entry.editor = editor;
    entry.session = entry.uploads = entry.snapshot = entry.writing = entry.stamp = null;
    entry.notice = '';
    this.paint(entry);
  }

  async submit(entry, opener, direct, { send, option, choice, openChoice } = {}) {
    if (!this.canWrite(entry) || !this.hasWriting(entry)) return;
    const { editor, writing } = entry;
    if (direct && !send && (writing.keeper === this.actor || !this.eligible(writing.keeper, entry.topicId))) return;
    const imageWork = (direct || choice) && entry.uploads?.selectionWork();
    if (!imageWork && attachmentBlock(entry)) return;
    entry.busy = true;
    entry.notice = '';
    this.paint(entry);
    let moved;
    try {
      if (imageWork && (!await imagesReadyForSend(editor, imageWork) || entry.editor !== editor ||
          entry.writing !== writing || !opener.isConnected ||
          (!send && !choice && !this.eligible(writing.keeper, entry.topicId)) || attachmentBlock(entry))) return;
      // A ready choice sends the visible draft in this click task. Only
      // retiring that draft needs the journal read and its exact stamp.
      const immediate = option && !imageWork;
      let row;
      if (!immediate) {
        await entry.saving;
        if (entry.saveFailed) await this.save(entry);
        if (entry.saveFailed || !this.available(entry.topicId)) return;
        row = await this.journal.own(entry.key);
        if (!row) throw Error('Your Ask could not be read from the device journal. Try saving it again.');
      }
      const cleared = new Editor(entry.context);
      const attachments = entry.editor.draft.attachments;
      const attachmentProofs = entry.uploads?.current().map(file => ({
        ...file.ready_descriptor, id: file.ready_descriptor.media_id,
      })) ?? [];
      if (send || choice) {
        if (!opener.isConnected || entry.editor !== editor || entry.writing !== writing) return;
        if (row && row.snapshot.draft.body !== writing.body)
          throw Error('Your note changed on this device. Review it and try again.');
      }
      if (send) {
        // Retry can arrive from another surface after more typing or a
        // file change. The upload revision can advance without a keystroke.
        const journal = this.journal, version = editor.localVersion, uploadRevision = editor.uploadState?.revision;
        const owns = () => this.journal === journal && entry.editor === editor && entry.writing === writing &&
          editor.localVersion === version && editor.uploadState?.revision === uploadRevision;
        const note = writing.body.trim();
        const args = { ...(note && { note }), ...(attachments.length && {
          attachments: attachmentProofs.map(({ id }) => ({ id })),
        }) };
        if (attachments.length !== attachmentProofs.length || attachmentBlock(entry))
          throw Error('Wait for your files to finish uploading.');
        const refused = words => { if (owns()) { entry.notice = words; this.paint(entry); } };
        const committed = async () => {
          if (!owns()) return;
          try {
            if (immediate) {
              await entry.saving;
              row = await journal.own(entry.key);
              if (!owns()) return;
              if (entry.saveFailed || !matchesChoiceDraft(entry, row)) {
                refused('Answer saved. The cover draft changed and was kept.');
                return;
              }
            }
            const stamp = await journal.clearCover(row, cleared.snapshot(), owns);
            if (!stamp || !owns()) {
              refused('Answer saved. The cover draft changed and was kept.');
              return;
            }
            this.cleared(entry, cleared);
            entry.stamp = stamp;
          } catch { refused('Answer saved. The cover draft could not be cleared on this device.'); }
        };
        return await send({ args, committed, refused });
      }
      moved = await this.transfer({ ...entry.writing, attachments, attachmentProofs, choice, openChoice,
        id: entry.id, topicId: entry.topicId, opener, direct,
      });
      if (!moved) return;
      if (!await moved.keep(row, cleared.snapshot()))
        throw Error('Your Ask is still on the cover. Try moving it again.');
      this.cleared(entry, cleared);
      entry.stamp = (await this.journal.own(entry.key))?.stamp;
      await moved.finish();
    } catch (error) {
      entry.notice = error.message;
    } finally {
      moved?.release?.();
      entry.busy = false;
      this.paint(entry);
    }
  }
}
