import { currentImages, imageBarrier, freezeImages, readableUploads, refusedAtDraft } from './upload-state.mjs';
import { freezeKnowledgeLinks, restoreKnowledgeLinks } from './knowledge-draft.mjs';

// Private writing state. DOM, transport and persistence are separate owners.
const copy = value => structuredClone(value);
const emptyWriting = () => ({ body: '', attachments: [], quotes: [], addressees: [], caret: { start: 0, end: 0 } });
// Older pending sends can be confirmed without these visible-draft fields.
const visibleDossier = item => item.sourceRef?.kind === 'topic' && Number.isSafeInteger(item.snapshot?.reply_through);
// Writing that can move to another editor, with the values used to empty it.
// The Wiki subject belongs to its original topic draft.
const NO_WRITING = { mention_exclusions: null, body: '', attachments: [], quotes: [], addressees: [], intent: null, whisper: null, caret: { start: 0, end: 0 } };
export const WRITING_FIELDS = Object.freeze(Object.keys(NO_WRITING));
const DRAFT_FIELDS = [...WRITING_FIELDS, 'wiki_subject', 'pencil_destination'];
export const noWriting = () => copy(NO_WRITING);

// Keep the chosen way to send in the two fields Core reads from a draft.
export function addressingChoice(choice) {
  if (choice === 'whisper') return { whisper: true, intent: null };
  return { whisper: false, intent: choice };
}

// The first attachment counts as writing. A Send waiting for that attachment
// must expect the same names and intent as the edit that attaches it.
export function offeredAddressing(draft, offered, addressing) {
  return {
    addressees: [...offered, ...draft.addressees.filter(name => !offered.includes(name))],
    ...(addressing && draft.intent == null && draft.whisper == null ? addressingChoice(addressing.intent) : {}),
  };
}

// Whether there is anything to send: words (a quote is words in the field) or
// an image. With nothing written Send is dimmed, 👍 stands beside it, and the
// quiet line shows no Draft. Who the reply goes to, how it asks and where it
// is posted are choices about the writing, not writing, so however a name
// reaches the reply (offered, moved with it, or chosen) none of these change.
export const written = draft => Boolean(draft.body.trim() || draft.attachments.length);
// Whether a reply or note holds anything the person wrote or chose. Core keeps
// the same rule: only writing holds on to the Notebook revision it is about.
export const holdsWriting = draft => Boolean(draft && (draft.body || draft.attachments?.length || draft.quotes?.length ||
  draft.addressees?.length || draft.wiki_subject || draft.pencil_destination || ['reply_to', 'exchange_id', 'opening'].some(name => draft[name] != null)));
// Names a reply took from its offer go back to being offered when nothing else
// is written (Editor.offerAddressees).
const reoffer = (draft, offered) => {
  if (draft.addressees.length && draft.addressees.every(name => offered?.includes(name)) && !holdsWriting({ ...draft, addressees: [] })) draft.addressees = [];
};

function topicCompositionError(context, sourceRef, draft) {
  if (context.sourceRef?.kind !== 'topic') return null;
  const canonical = ref => ref?.kind === 'topic' && ref.id === context.topicId &&
    Object.keys(ref).length === 2 && typeof ref.id === 'string' && Boolean(ref.id);
  if (context.kind !== 'reply' || !canonical(context.sourceRef) || !canonical(sourceRef) ||
      Object.hasOwn(draft, 'source_ref') && !canonical(draft.source_ref) ||
      Object.hasOwn(draft, 'topic_id') && draft.topic_id !== context.topicId ||
      ['reply_to', 'exchange_id', 'opening'].some(field => Object.hasOwn(draft, field)) ||
      !Array.isArray(draft.quotes) || draft.quotes.length) {
    return 'This saved topic message has a different destination or reply fields. Its writing is kept; review it before continuing.';
  }
  return null;
}

export function editorKey({ instanceId, actor, sourceRef, topicId, kind = 'reply' }) {
  if (!instanceId || !actor || !sourceRef?.kind || !sourceRef?.id) throw new Error('An editor needs its instance, actor and stable source identity.');
  return JSON.stringify([instanceId, actor, kind, sourceRef.kind, sourceRef.id, kind === 'note' ? null : topicId ?? null]);
}

export function keyAction(event, { context, menuActive = false, quoteArmed = false, writingEmpty = false } = {}) {
  if (event.isComposing || event.keyCode === 229 || menuActive || event.key !== 'Enter') return 'native';
  if (event.repeat && (event.metaKey || event.altKey)) return 'native';
  if (context === 'note') return event.metaKey ? 'save-note' : 'newline';
  // Editing a sent message (docs/message-edit.md): ⌘ Return saves the edit.
  if (context === 'edit') return event.metaKey ? 'save-edit' : 'newline';
  if (event.metaKey && event.shiftKey && writingEmpty && ['reader', 'reply'].includes(context)) return 'return-gallery';
  if (event.metaKey) return event.shiftKey ? 'send-stay' : 'send-return';
  if (event.altKey && context === 'reply') return 'send-stay';
  if (!event.shiftKey && quoteArmed &&
      (context === 'reader' || context === 'reply' && !event.ctrlKey)) return 'quote';
  return context === 'reader' ? 'native' : 'newline';
}

export class Editor {
  constructor(context, draft) {
    // New topics are server-owned openings (opening.mjs), never a prepared submission.
    if (context?.sourceRef?.kind === 'new_topic') throw new Error('A new topic is written as an opening, not in a reply editor.');
    this.context = copy(context);
    this.key = editorKey(context);
    this.sourceRef = copy(draft?.source_ref ?? context.sourceRef);
    this.draft = { ...emptyWriting(), ...copy(draft ?? {}) };
    this.clientCycleId = crypto.randomUUID();
    this.localVersion = 0;
    this.ackVersion = 0;
    this.submissions = [];
    this.conflict = null;
    this.journalError = null;
    this.validateComposition();
  }

  validateComposition() {
    const message = topicCompositionError(this.context, this.sourceRef, this.draft);
    if (message) this.conflict = { error: { code: 'INVALID_TOPIC_COMPOSITION', message }, attempted: copy(this.draft) };
    return !message;
  }

  get retryNotice() {
    return this.restoredVersion === this.localVersion && this.holdsReplyWriting &&
      this.submissions.some(item => item.restoredVersion === this.localVersion && item.receipt?.error?.code === 'SEND_NOT_RECEIVED');
  }
  get dirty() { return this.localVersion > this.ackVersion; }
  get visibleReply() {
    return this.context.kind === 'reply' && ['message', 'topic'].includes(this.sourceRef.kind) && Number.isSafeInteger(this.draft.reply_through);
  }
  get dossierSendPending() {
    return this.sourceRef.kind === 'topic' && this.submissions.some(item => !item.detached &&
      visibleDossier(item) && ['preparing', 'prepared'].includes(item.status) &&
      !(item.prepareReceipt?.result?.seq < this.draft.reply_through));
  }
  get holdsReplyWriting() {
    return written(this.draft) || this.draft.quotes.length > 0 || currentImages(this).length > 0;
  }
  startReplyWriting() {
    if (this.visibleReply && !this.holdsReplyWriting) {
      this.replyEdit = { through: this.draft.reply_through, commit: this.observedReplyCommit?.() ?? null };
    }
  }
  get sendConflict() {
    return this.conflict && !(this.visibleReply && this.conflict.error?.code === 'REVISION_CONFLICT');
  }
  get canNavigateAfterSend() {
    const latest = this.submissions.at(-1);
    return Boolean(latest && !latest.detached && latest.preparationConfirmed === true);
  }

  // The Notebook revision the person is reading. Writing keeps the revision it
  // was started on. A reply or note with nothing in it, saved as it stands
  // (on opening, once an emptied one is saved, once a sent one's place is
  // empty), is about the revision in front of the person. A refused
  // preparation left its writing in Core's slot, so the slot keeps its
  // revision while it still holds that writing: until the refusal is prepared
  // again, or new writing is saved or sent in its place.
  read(ref) { this.reading = copy(ref); this.follow(); }
  follow() {
    const ref = this.reading, pinned = this.sourceRef;
    if (ref?.kind !== 'memory' || pinned?.kind !== 'memory' || ref.id !== pinned.id || ref.revision === pinned.revision) return;
    if (this.dirty || this.conflict || holdsWriting(this.draft) || this.imageReservation || this.imageBusy || this.uploadOpaque ||
        this.uploadState?.entries?.some(entry => entry.selected) ||
        this.submissions.some(item => item.status === 'preparing' && !item.detached || refusedAtDraft(item, this.draft))) return;
    this.pin(ref);
  }
  pin(ref) {
    this.sourceRef = copy(ref);
    if (Object.hasOwn(this.draft, 'source_ref')) this.draft.source_ref = copy(ref);
  }

  // Who a reply goes to unless the person says otherwise: the author of the
  // message it answers. They are offered while the reply holds nothing, become
  // its recipients with the first thing written, and are dropped when the
  // person removes them. Writing kept from before keeps its own recipients.
  // A reply that names only who it is offered to, with nothing else written,
  // holds nothing: once all that was written is gone (typed and deleted, a
  // quote or image removed, or so saved before), those names are offered again,
  // as before the first word, so the empty reply is empty everywhere.
  offerAddressees(names) { this.offered = [...names]; reoffer(this.draft, this.offered); }
  offerAddressing(names, intent) {
    this.offerAddressees(names);
    const applied = holdsWriting(this.draft);
    if (applied) this.edit({ addressees: names, ...addressingChoice(intent) });
    this.addressingOffer = { names: this.offered, intent, applied };
  }
  dismissAddressingOffer() {
    this.offerAddressees([]);
    // Fold the sheet without turning an automatically addressed draft into
    // a deliberate choice. The same editor owns the writing back in Feed.
    if (!this.addressingOffer?.applied) this.addressingOffer = null;
  }
  declineAddressee(name) { if (this.offered) this.offered = this.offered.filter(item => item !== name); }
  get offeredAddressees() {
    return holdsWriting(this.draft) ? [] : (this.offered ?? []).filter(name => !this.draft.addressees.includes(name));
  }

  // Writing moved here whole from another place reaches whoever it names:
  // a name offered here that it does not name is declined, not added to it.
  receive(writing) {
    if (this.offered) this.offered = this.offered.filter(name => writing.addressees.includes(name));
    this.edit(writing);
  }

  edit(patch) {
    const offered = this.offeredAddressees;
    if (this.addressingOffer && ['addressees', 'intent', 'whisper'].some(field => Object.hasOwn(patch, field))) {
      this.addressingOffer = null;
      this.offerAddressees([]);
    }
    const addressing = this.addressingOffer;
    const editsReply = this.visibleReply && (Object.hasOwn(patch, 'body') && patch.body !== this.draft.body ||
      Object.hasOwn(patch, 'attachments') || Object.hasOwn(patch, 'quotes') || Object.hasOwn(patch, 'wiki_subject'));
    // An edit to already saved or recovered writing keeps its original start.
    if (editsReply) this.startReplyWriting();
    // Only writing fields may be changed by user input, never its identity.
    for (const field of DRAFT_FIELDS) {
      if (field === 'pencil_destination' && patch[field] === null) delete this.draft[field];
      else if (Object.hasOwn(patch, field)) this.draft[field] = copy(patch[field]);
    }
    if (offered.length && holdsWriting(this.draft)) {
      const choice = offeredAddressing(this.draft, offered, addressing);
      Object.assign(this.draft, choice);
      if (Object.hasOwn(choice, 'intent')) addressing.applied = true;
    }
    if (addressing?.applied && this.draft.addressees.every(name => addressing.names.includes(name)) &&
        !holdsWriting({ ...this.draft, addressees: [] })) {
      this.draft.addressees = [];
      this.draft.intent = null;
      this.draft.whisper = null;
      addressing.applied = false;
      if (!this.offered.length) this.addressingOffer = null;
    }
    reoffer(this.draft, this.offered);
    if (editsReply && !this.holdsReplyWriting) this.replyEdit = null;
    this.localVersion += 1;
  }

  saveTicket(operationId) {
    if (!this.validateComposition()) return null;
    if ((this.context.kind !== 'note' && !this.draft.generation) || this.conflict) return null;
    return { operationId, key: this.key, localVersion: this.localVersion, draft: copy(this.draft), sourceRef: copy(this.sourceRef) };
  }

  matches(receipt, operationId, kind) {
    return receipt?.recorded === true && receipt.instance_id === this.context.instanceId && receipt.operation_id === operationId && receipt.kind === kind;
  }

  acceptSave(ticket, receipt, { bindDraft = true } = {}) {
    if (!ticket || ticket.key !== this.key) return false;
    const kind = this.context.kind === 'note' ? 'note.save' : 'draft.save';
    if (!this.matches(receipt, ticket.operationId, kind)) return false;
    // Send may have opened local B while A's earlier autosave was in flight.
    // Only a still-preparing A may absorb that acknowledgement. Once its
    // preparation is recorded, its source revision is fixed and B owns saves.
    const pending = bindDraft && kind === 'draft.save' && this.submissions.find(item =>
      item.status === 'preparing' && !item.detached && item.snapshot.id === ticket.draft.id &&
      item.snapshot.generation === ticket.draft.generation);
    const target = bindDraft ? (pending ? pending.snapshot : this.draft) : copy(ticket.draft);
    if (ticket.draft.id !== target.id || ticket.draft.generation !== target.generation) return false;
    if (receipt.status === 'rejected') {
      const conflict = { error: copy(receipt.error), attempted: copy(ticket.draft) };
      if (pending) pending.saveConflict = conflict;
      else if (bindDraft) this.conflict = conflict;
      return false;
    }
    if (receipt.status !== 'committed') return false;
    const result = receipt.result ?? {};
    const revision = kind === 'note.save' ? result.note_revision : result.draft_revision;
    if (!Number.isInteger(revision) || revision < (target.revision ?? 0)) return false;
    const note = kind === 'note.save', id = note ? result.note_id : result.draft_id;
    if (typeof id !== 'string' || !id || !note && (typeof result.generation !== 'string' || !result.generation)) return false;
    // Concurrent first saves start with provisional identities. The recorded
    // reply to this exact operation binds both tabs to the winning slot.
    if (id !== target.id || !note && result.generation !== target.generation) {
      if (ticket.draft.revision !== 0 || target.revision !== 0 || revision < 2 || id === target.id) return false;
      // The local successor still awaits its own generation and revision.
      if (pending && this.draft.id === target.id && this.draft.revision === null) this.draft.id = id;
      target.id = id;
      if (!note) target.generation = result.generation;
    }
    target.revision = revision;
    if (pending) pending.savedVersion = Math.max(pending.savedVersion ?? -1, ticket.localVersion);
    else if (bindDraft) { this.ackVersion = Math.max(this.ackVersion, ticket.localVersion); this.follow(); }
    return true;
  }

  beginPrepare({ prepareOperationId, sendOperationId, submissionId, replySource = null, replyArchiveConfirmed, design, agentPageAddressee, whisperAddressee }) {
    if (!this.validateComposition()) throw Error(this.conflict.error.message);
    if (this.context.kind === 'note') throw new Error('A private note cannot be sent.');
    const active = this.submissions.find(item => item.status === 'preparing' && !item.detached);
    if (active) return active;
    const barrier = imageBarrier(this);
    if (barrier) throw new Error(barrier);
    if (!this.draft.generation || this.sendConflict) throw new Error('Resolve the draft before preparing a send.');
    // A message to someone says whether it asks or tells. Core takes a
    // person's that says neither as a tell, but the page says it for them
    // anyway, so the frozen act names its intent: a tell, unless they chose Ask.
    // A whisper neither asks nor tells.
    if (this.draft.addressees?.length && this.draft.whisper !== true && !['ask', 'tell', 'reply_default'].includes(this.draft.intent)) this.edit({ intent: 'tell' });
    const submission = {
      id: submissionId, prepareOperationId, sendOperationId, attemptedMs: Date.now(),
      sourceRef: copy(this.sourceRef), topicId: this.context.topicId,
      snapshot: copy(this.draft), localVersion: this.localVersion,
      ...(this.replyEdit?.through === this.draft.reply_through && Number.isSafeInteger(this.replyEdit?.commit)
        ? { replyEditCommit: this.replyEdit.commit } : {}),
      ...(replySource ? { replySource: copy(replySource) } : {}),
      ...(typeof replyArchiveConfirmed === 'boolean' ? { replyArchiveConfirmed } : {}),
      ...(design ? { design: copy(design) } : {}),
      ...(agentPageAddressee ? { agentPageAddressee } : {}),
      ...(whisperAddressee ? { whisperAddressee } : {}),
      savedVersion: this.ackVersion, saveConflict: null,
      status: 'preparing', preparationConfirmed: false, receipt: null, presentPending: true,
    };
    freezeImages(this, submission);
    freezeKnowledgeLinks(this, submission);
    this.submissions.push(submission);
    // A stays visible in submissions. New keystrokes have a separate local home
    // immediately, even before the server assigns the successor generation.
    this.draft = { ...emptyWriting(), id: this.draft.id, revision: null, generation: null };
    this.replyEdit = null;
    // Keep versions monotonic across writing cycles. A refused preparation
    // retains the server slot: a late A save can share B's generation, but
    // must never acknowledge edits made after this boundary.
    this.ackVersion = this.localVersion;
    return submission;
  }

  bindDraftIdentity({ id, revision, generation }) {
    Object.assign(this.draft, { id, revision });
    if (generation !== undefined) this.draft.generation = generation;
    this.refreshComposeHeight?.();
  }

  acceptPreparation(receipt, { bindDraft = true } = {}) {
    const item = this.submissions.find(entry => this.matches(receipt, entry.prepareOperationId, 'submission.prepare'));
    if (!item || item.preparationConfirmed || item.status === 'refused') return false;
    if (receipt.status === 'rejected') {
      item.status = 'refused';
      item.receipt = copy(receipt);
      // No server rotation happened. A remains recoverable as a rejected
      // snapshot; B can now be saved into the existing slot explicitly.
      if (bindDraft) {
        this.bindDraftIdentity(item.snapshot);
        if (Number.isSafeInteger(item.snapshot.reply_through)) this.draft.reply_through = item.snapshot.reply_through;
      }
      return true;
    }
    const next = receipt.result?.next_draft;
    if (receipt.status !== 'committed' || receipt.result?.submission_id !== item.id || receipt.result?.send_operation_id !== item.sendOperationId || !next?.id || !next.generation || !Number.isInteger(next.revision)) return false;
    if (Number.isSafeInteger(item.snapshot.reply_through) && (!Number.isSafeInteger(next.reply_through) ||
        next.reply_through !== receipt.result.seq || next.reply_through <= item.snapshot.reply_through)) return false;
    item.preparationConfirmed = true;
    item.blocked = null;
    item.status = 'prepared';
    item.prepareReceipt = copy(receipt);
    // Bind the existing local B. Never replace its text with an empty server B.
    if (bindDraft) {
      this.bindDraftIdentity(next);
      if (Number.isSafeInteger(next.reply_through)) {
        this.draft.reply_through = next.reply_through;
        if (this.conflict?.error?.code === 'REVISION_CONFLICT') this.conflict = null;
      }
      this.follow();
    }
    return true;
  }

  restoreRefused(item) {
    if (item.status !== 'refused' || item.detached || item.restoredWriting || !item.snapshot ||
        (!item.waitingForBox && this.localVersion !== item.localVersion) ||
        holdsWriting(this.draft) || this.imageReservation || this.imageBusy || this.uploadOpaque ||
        (visibleDossier(item) ? this.sendConflict : this.conflict) || this.authorityRecovery) return false;
    for (const field of DRAFT_FIELDS) if (Object.hasOwn(item.snapshot, field)) this.draft[field] = copy(item.snapshot[field]);
    restoreKnowledgeLinks(this, item);
    this.replyEdit = this.visibleReply && item.snapshot.reply_through === this.draft.reply_through &&
      Number.isSafeInteger(item.replyEditCommit) ? { through: this.draft.reply_through, commit: item.replyEditCommit } : null;
    this.localVersion++;
    delete item.waitingForBox;
    item.restoredWriting = true;
    this.restoredVersion = this.localVersion;
    item.restoredVersion = this.localVersion;
    return true;
  }

  acceptSend(receipt, { bindDraft = true } = {}) {
    const item = this.submissions.find(entry => this.matches(receipt, entry.sendOperationId, 'message.send'));
    if (!item || !item.preparationConfirmed || !['committed', 'rejected'].includes(receipt.status)) return false;
    if (receipt.status === 'committed' && receipt.result?.submission_id !== item.id) return false;
    if (receipt.status === 'committed' && visibleDossier(item)) {
      const prepared = item.prepareReceipt?.result, next = receipt.result.next_draft;
      if (!prepared || typeof next?.id !== 'string' || prepared.draft_revision > 0 && next.id !== prepared.draft_id ||
          next.reply_through !== prepared.seq ||
          !Number.isSafeInteger(next.revision) || next.revision <= prepared.draft_revision ||
          typeof next.generation !== 'string' || next.generation === prepared.draft_generation) return false;
      if (bindDraft && this.draft.id === prepared.draft_id && this.draft.reply_through === next.reply_through) {
        this.bindDraftIdentity(next);
        const remote = this.conflict?.remote;
        if (this.conflict?.error?.code === 'REVISION_CONFLICT' && remote?.id === next.id &&
            remote.revision === next.revision && remote.generation === next.generation) this.conflict = null;
      }
    }
    item.receipt = copy(receipt);
    item.status = receipt.status === 'committed' ? 'confirmed' : 'refused';
    // A's outcome has no authority over B's writing or its save state.
    return true;
  }

  snapshot() {
    return copy({ ...this.journalExtras, format: this.uploadState || this.uploadOpaque ? 2 : 1,
      ...(this.uploadState || this.uploadOpaque ? { clientCycleId: this.clientCycleId, uploadState: this.uploadState } : {}), key: this.key, context: this.context, sourceRef: this.sourceRef, draft: this.draft,
      ...(Number.isSafeInteger(this.replyEdit?.commit) ? { replyEdit: this.replyEdit } : {}),
      localVersion: this.localVersion, ackVersion: this.ackVersion, submissions: this.submissions, conflict: this.conflict });
  }
}

export function restoreEditor(context, serverDraft, journal) {
  if (!journal) return new Editor(context, serverDraft);
  if (![1, 2].includes(journal.format) || journal.key !== editorKey(context)) throw new Error('Recovery data belongs to a different editor.');
  const editor = new Editor(context, serverDraft);
  editor.submissions = copy(journal.submissions);
  if (journal.format === 2) {
    editor.uploadOpaque = !readableUploads(journal);
    editor.clientCycleId = journal.clientCycleId;
    editor.uploadState = copy(journal.uploadState);
    editor.journalExtras = copy(journal);
    for (const field of ['format', 'key', 'context', 'sourceRef', 'draft', 'localVersion', 'ackVersion', 'submissions', 'conflict', 'clientCycleId', 'uploadState', 'attempts', 'activeAuthority', 'authorityRecovery', 'replyEdit']) delete editor.journalExtras[field];
  }
  const unsettled = journal.submissions.some(item => ['preparing', 'prepared'].includes(item.status) && !item.detached);
  const pendingSave = journal.attempts?.some(entry => entry.ticket && !entry.receipt && !entry.detached);
  const dirty = journal.localVersion > journal.ackVersion;
  const protectedWork = unsettled || journal.authorityRecovery || editor.uploadOpaque ||
    journal.uploadState?.entries?.length || journal.submissions.some(item => item.waitingForBox && !item.detached);
  const conflict = journal.conflict;
  const oldRevision = conflict && (conflict.error?.code === 'REVISION_CONFLICT' || !conflict.error && conflict.remote);
  const kept = dirty || pendingSave || protectedWork || conflict && !oldRevision;
  if (kept) {
    for (const field of ['sourceRef', 'draft', 'localVersion', 'ackVersion', 'submissions', 'conflict']) editor[field] = copy(journal[field]);
    if (context.sourceRef.kind === 'topic' && !Number.isSafeInteger(editor.draft.reply_through) &&
        Number.isSafeInteger(serverDraft?.reply_through)) editor.draft.reply_through = serverDraft.reply_through;
    // Offline input still belongs to the same box. Its next save is an
    // ordinary write. A send that rotated the slot must reconcile separately.
    if (oldRevision && !unsettled && (!serverDraft?.revision ||
        editor.draft.revision === 0 || editor.draft.id === serverDraft.id && editor.draft.generation === serverDraft.generation))
      editor.conflict = null;
  }
  const sameRevision = serverDraft && ['id', 'generation', 'revision'].every(
    field => serverDraft[field] === journal.draft[field]);
  const sameSavedDraft = sameRevision && serverDraft.reply_through === journal.draft.reply_through;
  if ((kept || sameSavedDraft) && editor.visibleReply && editor.holdsReplyWriting &&
      journal.replyEdit?.through === editor.draft.reply_through && Number.isSafeInteger(journal.replyEdit.commit)) {
    editor.replyEdit = copy(journal.replyEdit);
  }
  // A refused new dossier keeps the prior shared cycle even though the
  // sending tab saw its preparation sequence. Restore only the notice for
  // the same saved revision. Keep the server's cycle and its writing.
  const sameDossier = sameRevision && editor.sourceRef.kind === 'topic';
  if ((kept || sameSavedDraft || sameDossier) && editor.submissions.some(item =>
      item.restoredWriting && item.restoredVersion === journal.localVersion)) {
    if (!kept) editor.ackVersion = editor.localVersion = journal.localVersion;
    editor.restoredVersion = editor.localVersion;
  }
  editor.validateComposition();
  return editor;
}
