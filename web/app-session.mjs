import { isBusy, repeatBusyRead, sessionRefused, unconfirmed } from './api.mjs';
import { activeToastScope, mountToast } from './toast-tray.mjs';
import { timingCall } from './action-timing.mjs';
import { Editor, editorKey, restoreEditor, holdsWriting, noWriting, WRITING_FIELDS } from './editor.mjs';
import { dossierImage, dossierOccupied, dossierWriting } from './dossier-writing.mjs';
import { EditorSession, RuntimeAuthority } from './session.mjs';
import { RecoveryCleanup, eligible, foregroundRead } from './cleanup.mjs';
import { Uploads } from './uploads.mjs';
import { writingValue, imageValues } from './writing-comparison.mjs';
import { uploadWork, readableUploads, copyNeedsImageReview, refusedCopyAtDraft, copyChoiceKey, currentImages, samePin } from './upload-state.mjs';

const copy = value => structuredClone(value);
// Every field of a writing but where its caret sits, empty; and a reply's words as such a writing: its body, quotes
// and images, and who it goes to and how (a whisper stays a whisper to the same one, an ask an ask). A reply names
// each image by its whole description; a draft names it by its id alone, as Theseus keeps it and as an image the
// person chose goes in. Put back so, the draft saved is the draft Theseus holds, and the copy kept on this device is
// retired as soon as it is saved, so no later page holds it for review.
const emptyWriting = () => { const { caret, ...fields } = noWriting(); return fields; };
const writingOf = words => ({ ...Object.fromEntries(Object.entries(emptyWriting()).map(([field, empty]) => [field, copy(words[field] ?? empty)])),
  attachments: (words.attachments ?? []).map(({ id }) => ({ id })) });
// A listed copy that holds the reply for image review until it is resolved.
const imageCopy = item => item.uploadPresent || item.snapshot?.format === 2 || item.availability === 'unreadable';
const same = (a, b) => {
  if (a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every(key => Object.hasOwn(b, key) && same(a[key], b[key]));
};
// The refusal while an image is being chosen or kept: it is already in plain
// words, unlike a device save that failed.
class ImageHeld extends Error {
  constructor() { super('Keep this page open until the selected image is saved or removed.'); }
}
const realTimers = { setTimeout: (fn, ms) => setTimeout(fn, ms), clearTimeout: id => clearTimeout(id), now: () => Date.now() };
const pairedReads = async reads => {
  const settled = await Promise.allSettled(reads);
  const failed = settled.find(result => result.status === 'rejected');
  if (failed) throw failed.reason;
  return settled.map(result => result.value);
};

const unconfirmedSave = entry => ['CONNECTION_UNKNOWN', 'REQUEST_UNCONFIRMED'].includes(entry?.error?.code);
const deviceOnly = 'Saved on this device — not yet saved to Theseus';

// In-place topic switches retire the registry and the DOM. Carry only
// destinations and their labels across runs of this same bound document.
// The journal remains the sole owner of writing, receipts and retries.
const warnings = new WeakMap();
export class DraftWarnings {
  constructor(doc, binding, { field, open, blocked }) {
    Object.assign(this, { doc, field, open, blocked });
    const scope = JSON.stringify(binding);
    const previous = warnings.get(doc);
    const state = previous?.scope === scope ? previous : { scope, drafts: new Map(), destinations: new WeakSet() };
    this.drafts = state.drafts;
    this.destinations = state.destinations;
    warnings.set(doc, state);
  }

  update(session, title, hostTopicId) {
    if (this.disposed) return;
    const { editor } = session, { key, context } = editor;
    if (editor.dirty && !editor.journalError && !editor.unavailable && !editor.authorityRecovery && !editor.conflict &&
        context.topicId && unconfirmedSave(session.unsettledSave?.())) {
      // A Reader can be hosted in one topic and send to its Conversation.
      // A Notebook editor can still be pinned to an older revision.
      const source = editor.sourceRef ?? context.sourceRef;
      const draft = { key, topicId: context.topicId, source,
        hostTopicId: source.kind === 'topic' ? context.topicId : hostTopicId ?? context.topicId,
        kind: context.kind, title: title() || this.drafts.get(key)?.title || 'Draft' };
      this.drafts.set(key, draft);
      this.destinations.add(draft);
    } else if (!this.drafts.delete(key)) return;
    this.paint();
  }

  // A save may settle while the move is pending. Honor the clicked
  // destination even after its warning clears, only within this binding.
  readerDraft(draft, hostTopicId, messageId) {
    if (!this.destinations.has(draft) || draft.hostTopicId !== hostTopicId) return null;
    if (messageId) return draft.source.kind === 'message' && draft.source.id === messageId ? draft : null;
    return draft.source.kind === 'memory' ? draft : null;
  }

  paint() {
    if (this.disposed || !this.drafts.size && !this.toast && !this.fields?.size) return;
    let away;
    const fields = new Set();
    if (!this.blocked()) for (const draft of this.drafts.values()) {
      const field = this.field(draft);
      if (field) fields.add(field);
      const rect = field?.getBoundingClientRect();
      if (!rect?.width || !rect.height || rect.bottom <= 0 || rect.top >= this.doc.defaultView.innerHeight) away ??= draft;
    }
    if (fields.size && !this.observer) this.observer = new this.doc.defaultView.IntersectionObserver(() => this.paint());
    for (const before of this.fields ?? []) if (!fields.has(before)) this.observer.unobserve(before);
    for (const field of fields) if (!this.fields?.has(field)) this.observer.observe(field);
    this.fields = fields;
    if (!away) {
      this.toast?.dismiss();
      this.toast = null;
      return;
    }
    if (!this.toast) {
      const line = this.doc.createElement('div'), action = this.doc.createElement('button');
      line.className = 'release-toast page-toast draft-save-warning';
      line.setAttribute('role', 'status');
      this.text = this.doc.createElement('span');
      action.type = 'button';
      action.textContent = 'Open draft';
      action.onclick = () => this.open(this.away, action);
      line.append(this.text, action);
      this.toast = mountToast(this.doc, line, { tone: 'trouble', persistent: true });
    } else this.toast.move(activeToastScope(this.doc));
    this.away = away;
    const words = away.title + ' · ' + deviceOnly;
    if (this.text.textContent !== words) this.text.textContent = words;
  }

  dispose() {
    this.disposed = true;
    this.observer?.disconnect();
    this.toast?.dismiss();
  }
}

// Composition owns presentations and scheduling; EditorSession remains the only
// owner of save/prepare/send envelopes and authority recovery.
export class EditorRegistry {
  constructor({ api, bootstrap, journal, present = () => {}, closed = () => {}, changed = () => {}, published = () => {}, activity = () => {},
    saveDelayMs = 450, maxSaveDelayMs = 2000, pendingPageSize = 20, timers = realTimers, observedReplyCommit }) {
    if (!bootstrap?.actor || !bootstrap.instance_id || bootstrap.error) throw Error('A confirmed instance and actor are required.');
    if (!(saveDelayMs > 0 && maxSaveDelayMs >= saveDelayMs)) throw Error('Saves need bounded idle and maximum delays.');
    Object.assign(this, { api, bootstrap: copy(bootstrap), journal, present, closed, changed, published, activity, saveDelayMs, maxSaveDelayMs, pendingPageSize, timers, observedReplyCommit });
    this.runtime = new RuntimeAuthority({ api, instanceId: bootstrap.instance_id, authority: bootstrap.authority });
    this.sessions = new Map(); this.pages = new Map(); this.scheduled = new Map(); this.localWrites = new Map(); this.serverSaves = new Map();
    // When this page last saw each writing kept on this device, and saved to Theseus.
    this.savedTimes = new Map();
    this.recoveryTimers = new Map(); this.checkedAttempts = new WeakSet(); this.placingSubmissions = new WeakSet();
    this.registering = new Map();
    this.cards = new Map(); this.cardOpenings = new Map();
    this.current = null; this.inline = null; this.generation = 0; this.disposed = false; this.leaving = null; this.closing = null;
    this.neighborGeneration = 0;
    this.cleanup = new RecoveryCleanup({ api, bootstrap: this.bootstrap, journal, runtime: this.runtime, timers,
      changed: editor => this.changed(editor), stopped: () => this.disposed,
      paused: () => [...this.sessions.values()].some(session => session.recovery) });
  }

  sessionFor(editor) {
    const session = this.sessions.get(editor.key);
    if (!session || session.editor !== editor) throw Error('This writing is not registered in this document.');
    return session;
  }

  useJournal(journal) {
    if (this.disposed || this.journal) return false;
    this.journal = journal;
    this.cleanup.journal = journal;
    return true;
  }

  get interactive() { return this.current ?? this.inline; }
  // The presentation in front, holding this registered editor, whether or not
  // an open is under way.
  holds(presentation, editor) {
    return Boolean(presentation && (this.interactive === presentation || !this.current && presentation?.surface === 'card' &&
      this.cards.get(presentation.source.source_ref.id) === presentation && !presentation.hidden && !presentation.closing) && !this.disposed &&
      (presentation.surface !== 'inline' || presentation.initialized) &&
      (!editor || Object.values(presentation.editors).includes(editor) && this.sessions.get(editor.key)?.editor === editor));
  }
  // Every act on the writing in front: sending, images, versions, quiet closes.
  // An open under way stops them before it keeps the writing it is leaving,
  // and a close stops them while it keeps the writing it is closing.
  isCurrent(presentation, editor) { return this.holds(presentation, editor) && !this.pendingOpen && !this.closing; }
  // Typing in the Reader goes on while a step to another source waits: each
  // change is kept on this device as it lands, and Close, Escape or Topic
  // cancel the step and keep it. Once the step has read its source it stops
  // the Reader's typing and keeps the writing one last time before replacing
  // it. The inline composer waits from the start, since the open replaces it
  // in front with the Reader. A close stops typing while it keeps the writing,
  // so what it keeps is all there is when the Reader goes.
  isWritable(presentation, editor) {
    return this.holds(presentation, editor) && !this.closing &&
      (!this.pendingOpen || !['inline', 'card'].includes(presentation.surface) && this.leaving !== this.pendingOpen);
  }
  // A close under way is keeping this presentation's writing on this device.
  isClosing(presentation) { return Boolean(presentation && this.closing?.presentation === presentation); }
  isSourceCurrent(presentation) { return Boolean(presentation?.source && this.current?.source === presentation.source && !this.pendingOpen && !this.disposed); }

  async initializeInline(topic, openingState = null, timing = null, {
    deferDiscovery = Boolean(openingState), sourceRef = { kind: 'topic', id: topic.id },
  } = {}) {
    if (this.disposed || !topic?.id) throw Error('A confirmed topic is required before writing.');
    if (this.inline) {
      if (this.inline.topic.id !== topic.id || !same(this.inline.editors.reply.context.sourceRef, sourceRef))
        throw Error('This composer belongs to another source or topic.');
      return this.inline;
    }
    if (this.initializingInline) return this.initializingInline;
    const editorDone = timingCall(timing, 'span', 'initial_editor');
    const initialize = async () => {
      const state = openingState ?? await foregroundRead(this.cleanup, options => this.api.view('editor_state', { source_ref: sourceRef, topic_id: topic.id, limit: this.pendingPageSize, unsent: true }, options), () => !this.disposed);
      this.validateState(state, sourceRef, topic.id);
      if (state.note !== null) throw Error('A topic composer cannot hold a private note.');
      if (this.disposed) return null;
      const context = { instanceId: this.bootstrap.instance_id, actor: this.bootstrap.actor, sourceRef, topicId: topic.id, kind: 'reply' };
      this.setPending(editorKey(context), copy(state.submissions));
      const reply = await this.register(context, state.draft, { timing, editorDone, deferDiscovery });
      if (this.disposed) return null;
      reply.unavailable = !state.source_available || !state.destination_available;
      this.inline = { surface: 'inline', initialized: true, topic: copy(topic), editors: { reply }, mode: 'reply',
        destinationAvailable: !reply.unavailable };
      editorDone?.();
      await this.present(this.inline, timing); this.activity(); return this.inline;
    };
    this.initializingInline = initialize();
    try { return await this.initializingInline; }
    finally { editorDone?.(); this.initializingInline = null; }
  }

  // Each message reply has its own presentation, but its registered writing is
  // the same EditorSession the Reader uses. Loading a saved reply opens no Reader.
  async initializeCard(sourceRef, topic, timing = null) {
    const id = sourceRef.id;
    if (this.cards.has(id)) return this.cards.get(id);
    if (this.cardOpenings.has(id)) return this.cardOpenings.get(id);
    const load = async () => {
      const sourceAuthority = copy(this.runtime.current);
      const [source, state] = await foregroundRead(this.cleanup, options => pairedReads([
        this.api.view('source', sourceRef, { ...options, timing }),
        this.api.view('editor_state', { source_ref: sourceRef, topic_id: topic.id, limit: this.pendingPageSize, unsent: true }, { ...options, timing }),
      ]), () => !this.disposed);
      this.validateState(state, sourceRef, topic.id);
      if (source?.error || source?.instance_id !== this.bootstrap.instance_id || !same(source.source_ref, sourceRef) || !state.source_available)
        throw Error('This message is not available to you.');
      if (this.disposed) return null;
      const context = { instanceId: this.bootstrap.instance_id, actor: this.bootstrap.actor, sourceRef, topicId: topic.id, kind: 'reply' };
      this.setPending(editorKey(context), copy(state.submissions));
      const reply = await this.register(context, state.draft);
      if (this.disposed) return null;
      reply.unavailable = !state.destination_available; reply.read(sourceRef);
      const p = { surface: 'card', source, sourceAuthority, topic: copy(topic), editors: { reply }, mode: 'reply',
        destinationAvailable: state.destination_available, hidden: false };
      this.cards.set(id, p); this.activity(); return p;
    };
    const loading = load(); this.cardOpenings.set(id, loading);
    try { return await loading; }
    finally { if (this.cardOpenings.get(id) === loading) this.cardOpenings.delete(id); }
  }
  async hideCard(p, { current = () => true, finish = null } = {}) {
    if (!p || this.cards.get(p.source.source_ref.id) !== p || this.disposed || p.closing || !current()) return false;
    p.closing = true; this.activity();
    try {
      await this.keepLocal(p);
      if (this.disposed || !current()) return false;
      if (finish) return finish();
      p.hidden = true; return true;
    } catch (error) { throw this.closeRefusal(error); }
    finally { p.closing = false; this.activity(); }
  }

  async clearCardReply(p, { current = () => true } = {}) {
    const editor = p?.editors.reply;
    if (p?.surface !== 'card' || !this.isCurrent(p, editor) || !current()) return null;
    const session = this.sessionFor(editor), uploads = session.uploads;
    const hasUnsettledSend = () => session.sends.size || editor.submissions.some(item => !item.detached && item.status === 'preparing') ||
      this.doubt(editor).count;
    const canSave = () => !editor.conflict && !editor.authorityRecovery && !editor.unavailable && !this.peopleSignedOut;
    const cycle = editor.clientCycleId;
    const valid = () => session.registered() && editor.clientCycleId === cycle;
    const canClear = () => current() && valid() && !this.current && !this.pendingOpen && !hasUnsettledSend();
    const checkSavedDraft = () => {
      if (!canSave() || editor.adopting || editor.uploadOpaque)
        throw Error('Reply not cleared. Review the saved draft before trying again.');
    };
    if (!canClear()) return null;
    checkSavedDraft();
    p.closing = true; this.activity();
    const clear = () => {
      if (!canClear()) return null;
      checkSavedDraft();
      return this.clearReplyWriting(p, session, { canClear, valid, canSave, hasUnsettledSend });
    };
    try { return await (uploads ? uploads.settleForReplyClear(clear) : clear()); }
    finally { p.closing = false; this.activity(); }
  }

  async clearReplyWriting(p, session, { canClear, valid, canSave, hasUnsettledSend }) {
    const { editor, uploads } = session;
    const replyFields = ['reply_to', 'exchange_id'];
    let images = [], original, replyEdit, clearedVersion;
    let available = true;
    const write = async (writing, selected, stillCurrent = valid) => {
      let applied = false;
      const apply = () => {
        if (!stillCurrent()) return;
        if (!selected) {
          // Earlier attachment actions can be queued in the same journal.
          // Capture the draft they left in the transaction that parks it.
          images = currentImages(editor);
          if (!holdsWriting(editor.draft) && editor.draft.intent == null && editor.draft.whisper == null && !images.length) return;
          original = copy(Object.fromEntries([...WRITING_FIELDS, ...replyFields]
            .filter(field => Object.hasOwn(editor.draft, field)).map(field => [field, editor.draft[field]])));
          replyEdit = editor.replyEdit;
          if (images.length) session.replyClearUndo = (session.replyClearUndo ?? 0) + 1;
        }
        for (const image of images) {
          image.selected = selected;
          if (selected) delete image.discarded; else image.discarded = true;
          image.version++;
        }
        // Apply the source-author offer on the next new reply, after this
        // explicit replacement of the draft.
        const offered = editor.offered;
        editor.offered = [];
        for (const field of replyFields) {
          delete editor.draft[field];
          if (Object.hasOwn(writing, field)) editor.draft[field] = writing[field];
        }
        editor.edit(writing);
        editor.offered = offered;
        editor.replyEdit = selected ? replyEdit : null;
        if (selected) editor.restoredVersion = editor.localVersion;
        else clearedVersion = editor.localVersion;
        applied = true;
      };
      if (selected ? images.length : editor.uploadState) await uploads.transition(apply);
      else {
        apply();
        if (applied) await this.persistLocal(editor);
      }
      return applied;
    };
    const expire = async () => {
      if (!available) return;
      available = false;
      if (!images.length) return;
      session.replyClearUndo--;
      if (!session.registered()) return;
      for (const image of images) {
        if (image.selected) continue;
        await uploads.running.get(image.selection_id);
        if (image.selected || !session.registered()) continue;
        uploads.memory.delete(image.selection_id);
        await uploads.discard(image.selection_id);
      }
      this.cleanup.request(session);
    };
    const applyClear = async () => {
      try {
        if (!await write(noWriting(), false, canClear)) return false;
        await this.flush(editor);
        if (!valid() || editor.ackVersion < clearedVersion) throw Error('The cleared reply could not be saved.');
      } catch (error) {
        // A refused or uncertain clear leaves the writing available. A
        // later edit or a new draft slot still owns its own writing.
        try {
          if (clearedVersion !== undefined) await write(original, true, () => valid() && editor.localVersion === clearedVersion);
        } finally { await expire(); }
        throw Error('Reply not cleared. Your writing is kept.', { cause: error });
      }
      return true;
    };
    const restore = async () => {
      const unchanged = () => available && valid() && editor.localVersion === clearedVersion && !hasUnsettledSend() && canSave();
      if (p.closing || editor.imageReservation || editor.imageBusy || editor.adopting || editor.uploadOpaque ||
          uploads?.running.size || uploads?.adding.size || !unchanged()) return false;
      p.closing = true; this.activity();
      try {
        const end = original.body.length;
        if (!await write({ ...original, caret: { start: end, end } }, true, unchanged)) return false;
        // A verified save lets a subsequent reload reopen the restored reply.
        // On interruption the local copy and the save's normal status remain.
        await this.flush(editor).catch(error => { editor.journalError = error.message; });
        if (editor.dirty && canSave()) this.schedule(editor);
        return true;
      } finally { p.closing = false; this.activity(); await expire(); }
    };

    if (await applyClear()) return { restore, expire };
    await expire();
    return null;
  }

  async refreshCard(p, read, current = () => true) {
    const editor = p.editors.reply, serial = p.accessSerial = (p.accessSerial ?? 0) + 1;
    const sameCard = () => !this.disposed && this.cards.get(p.source.source_ref.id) === p &&
      p.accessSerial === serial && this.sessions.get(editor.key)?.editor === editor;
    p.availabilityChecking = true; p.availabilityUnconfirmed = true;
    editor.unavailable = true; this.cancelSave(editor); this.changed(editor);
    try {
      const state = await read('editor_state', { source_ref: editor.context.sourceRef, topic_id: p.topic.id });
      if (!sameCard() || !current()) return;
      this.validateState(state, editor.context.sourceRef, p.topic.id);
      p.availabilityUnconfirmed = false; p.sourceUnavailable = !state.source_available;
      p.destinationAvailable = state.destination_available;
      editor.unavailable = !state.source_available || !state.destination_available;
      if (!editor.unavailable && editor.dirty && !editor.authorityRecovery && !editor.conflict) this.schedule(editor);
    } finally {
      if (sameCard()) { p.availabilityChecking = false; this.changed(editor); }
    }
  }

  async refreshSharedReply(id, read, current = () => true, composer = false) {
    const reader = !composer && this.current?.source?.source_ref?.id === id ? this.current : null;
    const p = composer ? this.inline : reader ?? this.cards.get(id), editor = p?.editors.reply;
    if (!p || !editor || this.disposed || (composer
      ? p.topic.id !== id || !editor.visibleReply
      : this.pendingOpen || p.closing || !reader && (p.hidden || this.current))) return true;
    const session = this.sessionFor(editor), fence = session.sharedReplyFence({ forSave: true });
    // A pending send can hold the reply. The private note has a separate
    // session and can still take a clean update under the same authority.
    session.sharedRefreshDue = !fence && editor.visibleReply;
    // A Notebook reply cannot take a peer update while its own save is
    // outstanding. Re-read after the receipt, even if the note updates now.
    if (!fence && reader && !editor.visibleReply && (editor.dirty || session.unsettledSave()))
      session.sharedSaveDue = true;
    if (!fence && !reader?.editors.note) return true;
    const authority = fence?.authority ?? {
      authority_id: this.runtime.current.authority_id, authority_epoch: this.runtime.current.authority_epoch,
    };
    const held = () => current() && (composer ? this.inline === p && !this.disposed
      : this.isCurrent(p, editor)) && !p.closing &&
      this.sessions.get(editor.key) === session;
    const bound = b => b?.instance_id === this.bootstrap.instance_id && b.actor === this.bootstrap.actor &&
      same({ authority_id: b.authority?.authority_id, authority_epoch: b.authority?.authority_epoch }, authority);
    if (!bound(await read('bootstrap', {})) || !held()) return true;
    const args = { source_ref: editor.context.sourceRef, topic_id: editor.context.topicId };
    const state = await read('editor_state', { ...args, limit: 20, unsent: true });
    this.validateState(state, args.source_ref, args.topic_id);
    if (!held() || !state.source_available) return true;
    const note = reader?.editors.note;
    const noteUpdated = note && this.sessionFor(note).acceptSharedSave(state.note);
    const updated = { updated: true, presentation: p, reader: Boolean(reader) };
    if (!fence || !state.destination_available || !state.draft) return noteUpdated ? updated : true;
    const next = session.sharedReplyFence({ forSave: true });
    if (!same(next, fence)) {
      if (noteUpdated) { session.sharedRefreshDue = editor.visibleReply; return updated; }
      // A keystroke during a card read must not restart the whole read
      // when Core confirms the exact version already acknowledged here.
      // Never adopt the fetched body over newer typing. A different
      // writer's save or a new send cycle still needs another read.
      const draft = editor.draft;
      if (!reader && !composer && editor.visibleReply && next && next.cycle === fence.cycle &&
          same(next.authority, fence.authority) && draft.revision > 0 && state.draft.id === draft.id &&
          state.draft.generation === draft.generation && state.draft.revision === draft.revision &&
          Number.isSafeInteger(draft.reply_through) && state.submissions.reply_through === draft.reply_through) return true;
      return !editor.visibleReply;
    }
    const previous = fence.snapshot.draft.reply_through;
    const through = state.submissions.reply_through;
    const visible = Number.isSafeInteger(previous) && Number.isSafeInteger(through);
    if (visible ? through <= previous : !editor.draft.revision || state.draft.generation === editor.draft.generation) {
      if (session.acceptSharedSave(state.draft, through) || noteUpdated) return updated;
      return true;
    }
    if (!visible && state.draft.id !== editor.draft.id) return true;
    this.setPending(editor.key, copy(state.submissions));
    const own = editor.submissions.reduce((seq, item) => Math.max(seq, item.prepareReceipt?.result?.seq ?? 0), 0);
    // Check the send that created this slot, even if several sends arrived
    // before the refresh. Message rows have no seq, so bound their page to
    // the one result after through - 1 and verify its exact upper watermark.
    const cursor = visible ? through - 1 : Math.max(session.sharedThrough, own);
    const page = this.validatePage(await read('submissions', { ...args, cursor, limit: composer ? 1 : 20 }));
    if (!held() || !same(session.sharedReplyFence(), fence)) return !visible || !held();
    const item = page.items.find(item => item.topic_id === args.topic_id && same(item.source_ref, args.source_ref) &&
      (visible ? Number.isSafeInteger(item.reply_through) &&
        (composer ? item.seq === through : page.through === through && page.items.length === 1) :
        item.draft_id === editor.draft.id &&
        item.draft_generation === editor.draft.generation && item.draft_revision >= editor.draft.revision));
    if (!item) {
      if (!visible && page.next_cursor !== null) { session.sharedThrough = page.next_cursor; return false; }
      return true;
    }
    if (item.send_status !== 'committed') return true;
    const predecessor = item.dossier_cycle ?? item.reply_through;
    if (visible && (!Number.isSafeInteger(predecessor) || predecessor < previous || predecessor >= through)) return true;
    const forCycle = visible && predecessor !== previous
      ? await this.displacingSend(args, previous, through, read, () => held() && same(session.sharedReplyFence(), fence))
      : item;
    if (!forCycle) return !visible || !held() || same(session.sharedReplyFence(), fence);
    const readExact = async row => {
      const submission = await read('submission', { submission_id: row.id });
      return submission?.id === row.id && submission.draft_revision === row.draft_revision &&
        submission.send_operation_id === row.send_operation_id ? submission : null;
    };
    const submission = await readExact(forCycle);
    const latest = forCycle === item ? submission : await readExact(item);
    if (!held() || !bound(await read('bootstrap', {})) || !held() || !submission || !latest) return true;
    if (!await session.acceptSharedSend(state.draft, submission, fence, held, visible
      ? { previous, through, latest, predecessor } : null)) {
      return !visible || !held() || same(session.sharedReplyFence(), fence);
    }
    session.sharedThrough = page.through;
    return { retired: true, presentation: p, reader: Boolean(reader) };
  }

  async displacingSend(args, previous, through, read, current) {
    let cursor = previous;
    while (current()) {
      const page = this.validatePage(await read('submissions', { ...args, cursor, limit: 20 }));
      if (!current()) return null;
      const sent = page.items.find(item => item.topic_id === args.topic_id && same(item.source_ref, args.source_ref) &&
        (args.source_ref.kind === 'topic' ? Number.isSafeInteger(item.seq) && item.seq > cursor && item.seq <= through :
          page.through === through) && item.send_status === 'committed' &&
        (item.dossier_cycle ?? item.reply_through) === previous);
      if (sent) return sent;
      if (page.next_cursor === null || page.next_cursor <= cursor || page.next_cursor >= through) return null;
      cursor = page.next_cursor;
    }
    return null;
  }

  validateState(state, sourceRef, topicId) {
    if (state?.error || state?.instance_id !== this.bootstrap.instance_id || !same(state.source_ref, sourceRef) ||
        !same(state.destination, { topic_id: topicId ?? null })) throw Error('The source or destination identity could not be confirmed.');
    for (const remote of [state.draft, state.note]) {
      if (remote && (!remote.id || !Number.isInteger(remote.revision) || remote.revision < 1 ||
          remote.source_ref?.kind !== sourceRef.kind || remote.source_ref?.id !== sourceRef.id)) throw Error('The saved writing does not match this source.');
    }
    if (state.draft && !state.draft.generation) throw Error('The saved draft generation is missing.');
    // A mark is the person's own reminder on a message; a server without marks sends none.
    const mark = state.mark;
    if (mark !== undefined && mark !== null && !(typeof mark.marked === 'boolean' && Number.isSafeInteger(mark.mark_revision) &&
        mark.mark_revision >= 0 && mark.marked === (mark.mark_revision % 2 === 1))) throw Error('The mark could not be confirmed.');
    this.validatePage(state.submissions);
  }

  validatePage(page) {
    if (page?.instance_id !== this.bootstrap.instance_id || !Array.isArray(page.items) ||
        !(page.next_cursor === null || Number.isInteger(page.next_cursor)) || !(page.through === undefined || Number.isSafeInteger(page.through))) throw Error('The pending reply page could not be confirmed.');
    return page;
  }

  async register(context, remote, opening = null) {
    if (!this.journal) throw Error('Reply recovery is not ready.');
    const key = editorKey(context);
    if (this.sessions.has(key)) {
      const session = this.sessions.get(key);
      session.acceptSharedSave(remote, this.pages.get(key)?.reply_through);
      return session.editor;
    }
    if (this.registering.has(key)) return this.registering.get(key);
    const pending = this.createEditor(context, remote, opening);
    this.registering.set(key, pending);
    try { return await pending; } finally { if (this.registering.get(key) === pending) this.registering.delete(key); }
  }

  async createEditor(context, remote, opening = null) {
    const key = editorKey(context);
    let row = await this.journal.own(key);
    if (!row && context.kind === 'reply' && this.journal.resumeInterruptedSend)
      row = await this.journal.resumeInterruptedSend(key);
    const initial = { ...(remote ?? { id: crypto.randomUUID(), revision: 0,
      ...(context.kind === 'reply' ? { generation: crypto.randomUUID() } : {}) }) };
    const through = this.pages.get(key)?.reply_through;
    if (this.bootstrap.actor_kind === 'human' && context.kind === 'reply' && ['message', 'topic'].includes(context.sourceRef.kind) &&
        Number.isSafeInteger(through)) initial.reply_through = through;
    if (!row && this.journal.resumeUnsaved) row = await this.journal.resumeUnsaved(key, initial);
    if (row && (row.scope !== JSON.stringify([context.instanceId, context.actor]) || row.editorKey !== key ||
        row.snapshot?.context?.instanceId !== context.instanceId || row.snapshot.context.actor !== context.actor ||
        editorKey(row.snapshot.context) !== key || row.snapshot.key !== key)) throw Error('Recovery identity does not match this actor and source.');
    const editor = row ? restoreEditor(context, initial, row.snapshot) : new Editor(context, initial);
    editor.observedReplyCommit = this.observedReplyCommit;
    let dossierWasPending = editor.dossierSendPending, savingRetry;
    const scheduleRetry = () => {
      if (!editor.retryNotice || !editor.dirty || editor.conflict || editor.unavailable ||
          editor.authorityRecovery || savingRetry === editor.localVersion) return;
      // A successful preparation can clear the shared slot. Restore the
      // failed draft once with the usual revision check, never a send.
      savingRetry = editor.localVersion;
      this.schedule(editor);
    };
    const session = new EditorSession(editor, { api: this.api, journal: this.journal, authority: this.runtime.current,
      runtime: this.runtime, snapshot: row?.snapshot,
      changed: current => {
        if (this.disposed) return;
        const pending = current.dossierSendPending;
        if (dossierWasPending && !pending && current.dirty && current.restoredVersion !== current.localVersion &&
            !current.conflict && !current.unavailable && !current.authorityRecovery) this.schedule(current);
        dossierWasPending = pending;
        scheduleRetry();
        this.scheduleRecovery(session); this.changed(current);
      },
      published: (current, item, timing, placed) => { if (!this.disposed) this.published(current, item, timing, placed); },
      persisted: (saved, snapshot) => {
        const row = { id: this.journal.id(editor.key), writerId: this.journal.writerId, stamp: 'eligibility',
          active: 1, scope: JSON.stringify([context.instanceId, context.actor]), editorKey: editor.key, snapshot };
        if (snapshot.format === 2) return this.cleanup.request(saved);
        if (!eligible(row, context)) return;
        const writing = this.localWrites.get(editor.key);
        if (!writing?.continuous || writing.version !== snapshot.localVersion) return this.cleanup.request(saved);
        // The maximum-delay save fired while keys were still arriving.
        // Keep the recovery copy and run its usual proof only if this
        // version survives a pause. The next edit gets its own proof.
        this.timers.setTimeout(() => {
          if (!this.disposed && this.sessions.get(editor.key) === saved &&
              this.localWrites.get(editor.key) === writing) this.cleanup.request(saved);
        }, this.saveDelayMs)?.unref?.();
      },
      prepared: (_editor, _item, options) => {
        if (editor.dirty && editor.draft.generation && !editor.conflict && !editor.authorityRecovery) this.schedule(editor);
        if (!options.stay && this.isCurrent(options.presentation)) {
          this.close(options.presentation).catch(error => { editor.journalError = error.message; this.changed(editor); });
        }
      } });
    this.sessions.set(key, session);
    session.sharedThrough = this.pages.get(key)?.through ?? 0;
    // The server may already have a later peer edit while we replay a
    // save whose receipt was lost before reload.
    if (remote?.revision > editor.draft.revision && session.unsettledSave()) session.sharedSaveDue = true;
    if (row && editor.dirty && !editor.authorityRecovery && !editor.conflict && !editor.unavailable &&
        !editor.submissions.some(item => !item.detached && ['preparing', 'prepared'].includes(item.status)))
      this.schedule(editor);
    if (context.sourceRef.kind === 'topic' && editor.visibleReply && through > editor.draft.reply_through)
      session.sharedRefreshDue = true;
    Object.defineProperties(editor, { reviewWriterId: { value: this.journal.writerId }, reviewAuthority: { get: () => session.authority } });
    session.registered = () => this.sessions.get(key) === session && !this.disposed;
    // The first paint can already show a recovered submission's pictures.
    if (context.kind === 'reply') {
      session.uploads = new Uploads(session, this);
      session.uploads.importRetained();
    }
    // From here this writing can be in doubt, so the page is told now, as
    // setPending tells it of every later list.
    this.scheduleRecovery(session); this.changed(editor);
    if (context.kind === 'reply') {
      scheduleRetry();
      editor.recoveryDiscovery = true;
      editor.recoveryServerDraft = copy(remote ?? null);
      opening?.editorDone?.();
      if (opening?.deferDiscovery) {
        editor.openingRecovery = 'checking';
        return editor;
      }
      const discoveryDone = timingCall(opening?.timing, 'span', 'recovery_discovery');
      try {
        await this.recoveryCandidates(editor);
      } finally { discoveryDone?.(); }
      // A reply kept on this device that Theseus did not take, from a page
      // that was reloaded or lost its connection, goes on now that it answers.
      this.resumeSession(session);
    }
    return editor;
  }

  // The page reaches Theseus again: held replies go on (EditorSession.resumeHeld).
  resumeHeld() {
    if (this.peopleSignedOut) return Promise.resolve([]);
    return Promise.all([...this.sessions.values()].map(session => this.resumeSession(session)));
  }
  resumeSession(session) {
    if (this.peopleSignedOut) {
      session.editor.peopleSignedOut = true;
      return Promise.resolve();
    }
    this.scheduleRecovery(session);
    return session.resumeHeld().catch(error => { session.editor.journalError = error.message; this.changed(session.editor); });
  }

  async keepLocal(presentation) {
    if (!presentation) return;
    return this.keepEditorsLocal(Object.values(presentation.editors));
  }

  // Writing in front is kept on this device before a step replaces it. When
  // the device cannot keep it, the step is refused in plain words and the
  // device's own error goes to the console; the image refusal already is plain.
  async keepBeforeStep(presentation) {
    try { await this.keepLocal(presentation); }
    catch (error) {
      if (error instanceof ImageHeld) throw error;
      console.warn('Step: this device could not keep the writing', error);
      throw Error('Not opened: this device could not keep your writing. It stays here; keep this page open.', { cause: error });
    }
  }

  async keepEditorsLocal(editors) {
    await Promise.all(editors.filter(editor => uploadWork(editor) || editor.localVersion > 0 ||
      editor.submissions.length || this.sessionFor(editor).attempts.length).map(editor => this.persistLocal(editor)));
    if (editors.some(editor => editor.imageBusy || editor.imageReservation ||
        editor.uploadState?.entries.some(e => e.selected && ['memory-only', 'capturing'].includes(e.bytes_state)))) throw new ImageHeld();
  }

  async keepPeopleWriting() {
    const editors = [...this.sessions.values()].map(session => session.editor);
    if (!editors.length) return;
    await this.keepEditorsLocal(editors);
    this.journal?.keepForSignIn?.();
  }

  parkPeopleWriting() {
    if (!this.peopleSignedOut) {
      this.peopleSignedOut = true;
      this.cancelOpen();
      for (const { editor } of this.sessions.values()) {
        this.cancelSave(editor);
        editor.peopleSignedOut = true;
        this.changed(editor);
      }
    }
    return this.keepPeopleWriting();
  }

  async open(sourceRef, { topicId, opener, mode = 'reply', replyCard = null, fromCardReply = false, timing = null,
    previewSource = null, currentSource = () => true, openingTrigger, linkedWriting = null, inspectArchive = false, confirmStep = null } = {}) {
    // Reserve before local keeping so queued cleanup cannot overtake the open.
    let foreground = this.cleanup.foreground();
    const token = ++this.generation;
    let discardPreview = null;
    this.pendingOpen = token;
    this.activity();
    try {
    await this.keepBeforeStep(this.interactive);
    if (this.cards?.size) await this.keepEditorsLocal([...this.cards.values()].flatMap(p => Object.values(p.editors)));
    const sourceAuthority = copy(this.runtime.current);
    const previewsSource = previewSource && !confirmStep && !this.current && mode === 'reply' && !replyCard && !fromCardReply && sourceRef.kind === 'message';
    const current = () => !this.disposed && !this.peopleSignedOut && token === this.generation && currentSource();
    const ownsOpen = source => current() && (!previewsSource || same(this.runtime.current, sourceAuthority)) &&
      (!source || currentSource(source));
    const confirmed = source => !source?.error && source?.instance_id === this.bootstrap.instance_id && same(source.source_ref, sourceRef);
    const readEditor = options => this.api.view('editor_state',
      { source_ref: sourceRef, topic_id: topicId ?? null, limit: this.pendingPageSize, unsent: true },
      { ...options, timing, openingTrigger });
    let [sourceAnswer, state] = await repeatBusyRead(async () => {
      foreground ??= this.cleanup.foreground();
      let active = true;
      try {
        return await foreground.read(options => {
          const ownsPreview = source => active && !options.signal?.aborted && this.pendingOpen === token && ownsOpen(source);
          const showSource = async source => {
            if (!previewsSource || !ownsPreview(source) || !confirmed(source) || source.topic_id !== topicId ||
                source.withheld || source.removal) return source;
            // Keep outgoing writing before drawing. A foreground deadline can
            // end this attempt while the read or the local keep is still pending.
            this.leaving = token;
            await this.keepBeforeStep(this.interactive);
            if (ownsPreview(source)) discardPreview = previewSource(source, token);
            return source;
          };
          const source = this.api.view('source', sourceRef, { ...options, timing, openingTrigger }).then(showSource);
          // Legacy Core serializes foreground views. Admit the linked
          // source before starting its writing reads.
          return linkedWriting ? source.then(answer => [answer, null]) : pairedReads([source, readEditor(options)]);
        });
      } catch (error) {
        discardPreview?.(); discardPreview = null;
        foreground.release(); foreground = null;
        throw error;
      } finally {
        active = false;
      }
    }, current);
    if (linkedWriting) {
      // The source is readable during topic restoration. Release its read
      // slot so the journal and topic editor can finish before we ask for
      // the Reader's own writing. The latter gets its own read deadline.
      foreground?.release(); foreground = null;
      const ready = await linkedWriting();
      if (!ownsOpen(sourceAnswer)) return null;
      if (!ready) {
        // The topic offers retry. Leave the admitted text closeable with
        // its writing controls fenced.
        discardPreview = null;
        return null;
      }
      state = await foregroundRead(this.cleanup, readEditor, current);
      if (!ownsOpen(sourceAnswer)) return null;
    }
    // A message the person may not read, such as a whisper they are not in, is
    // refused exactly as one that is not there (docs/whispers.md): a link to
    // either opens nothing of it, and says so in plain words (docs/links.md).
    if(sourceAnswer?.error?.code==='PAGE_DELETED'&&state?.error?.code==='PAGE_DELETED')throw Error('This Notebook page was deleted. Its history is kept.');
    if (sourceAnswer?.error?.code === 'FORBIDDEN' && state?.error?.code === 'FORBIDDEN') throw Error('This message is not available to you.');
    this.validateState(state, sourceRef, topicId);
    const denied = state.source_available === false;
    const sourceUnavailable = denied && Boolean(state.draft || state.note) &&
      (confirmed(sourceAnswer) || ['FORBIDDEN', 'PAGE_DELETED'].includes(sourceAnswer?.error?.code));
    if (denied) { discardPreview?.(); discardPreview = null; }
    if (denied && !sourceUnavailable && confirmed(sourceAnswer)) throw Error('This message is not available to you.');
    if (!sourceUnavailable && !confirmed(sourceAnswer)) throw Error('The full source identity could not be confirmed.');
    const availableSource = sourceUnavailable ? null : sourceAnswer;
    if (!ownsOpen(availableSource)) return null;
    // The source and editor can both be slow. Confirm an archived reply's
    // placement after both arrive and before it can replace the current text.
    if (confirmStep) {
      if (!availableSource) return null;
      foreground?.release(); foreground = null;
      await foregroundRead(this.cleanup, confirmStep, current);
      if (!ownsOpen(availableSource)) return null;
    }
    const context = { instanceId: this.bootstrap.instance_id, actor: this.bootstrap.actor, sourceRef, topicId };
    // The fresh list stands even if this open is dropped below; the view is told.
    this.setPending(editorKey({ ...context, kind: 'reply' }), copy(state.submissions));
    const reply = await this.register({ ...context, kind: 'reply' }, state.draft);
    const note = await this.register({ ...context, kind: 'note' }, state.note);
    if (!ownsOpen(availableSource)) return null;
    // Writing typed while the step waited is kept on this device before the
    // step replaces it, or the step is refused and the writing stays in front.
    this.leaving = token; this.activity();
    await this.keepBeforeStep(this.interactive);
    if (!ownsOpen(availableSource)) return null;
    reply.unavailable = sourceUnavailable || !state.destination_available;
    note.unavailable = sourceUnavailable;
    // What the person now reads; writing not yet begun is about it.
    if (!sourceUnavailable) { reply.read(sourceRef); note.read(sourceRef); }
    const source = sourceUnavailable ? { instance_id: this.bootstrap.instance_id, source_ref: copy(sourceRef),
      topic_id: topicId ?? null, title: 'Source unavailable', body: '', attachments: [] } : sourceAnswer;
    const presentation = { token, source, sourceAuthority, sourceUnavailable, destinationAvailable: state.destination_available,
      editors: { reply, note }, mode, opener, mark: state.mark ?? null, replyCard, fromCardReply, timing, inspectArchive };
    this.pendingOpen = null;
    this.current = presentation; await this.present(presentation);
    if (token !== this.generation || this.disposed) return null;
    return presentation;
    } catch (error) {
      if (token !== this.generation || this.disposed) return null;
      throw error;
    } finally { discardPreview?.(); foreground?.release(); if (this.pendingOpen === token) this.pendingOpen = null; this.activity(); }
  }

  // Escape before the Reader shows, or a page that is leaving: the open under
  // way is dropped, as a newer open would drop it.
  cancelOpen() {
    if (!this.pendingOpen) return false;
    ++this.generation; this.pendingOpen = null; this.activity(); return true;
  }

  persistLocal(editor, typing = false) {
    const session = this.sessionFor(editor), marker = { version: editor.localVersion, pending: true };
    this.localWrites.set(editor.key, marker);
    // persist captures now; it does not wait behind a command or session queue.
    const saved = session.persist(undefined, typing);
    this.changed(editor);
    const settled = () => { marker.pending = false; this.changed(editor); };
    saved.then(() => { this.savedAt(editor).device = this.timers.now(); settled(); }, settled);
    return saved;
  }

  edited(editor) {
    const saved = this.persistLocal(editor, editor.visibleReply && editor.sourceRef.kind === 'message');
    if (!editor.authorityRecovery && !editor.conflict && !editor.unavailable) this.schedule(editor);
    return saved;
  }

  schedule(editor) {
    if (this.peopleSignedOut) return;
    let pending = this.scheduled.get(editor.key);
    const save = () => { this.flush(editor).catch(error => { editor.journalError = error.message; this.changed(editor); }); };
    if (!pending) {
      pending = { maximum: this.timers.setTimeout(() => {
        const writing = this.localWrites.get(editor.key);
        if (writing && editor.visibleReply && editor.sourceRef.kind === 'message') writing.continuous = true;
        save();
      }, this.maxSaveDelayMs) };
      this.scheduled.set(editor.key, pending);
    }
    if (pending.idle !== undefined) this.timers.clearTimeout(pending.idle);
    pending.idle = this.timers.setTimeout(save, this.saveDelayMs);
  }

  cancelSave(editor) {
    const pending = this.scheduled.get(editor.key);
    if (!pending) return;
    this.timers.clearTimeout(pending.idle); this.timers.clearTimeout(pending.maximum);
    this.scheduled.delete(editor.key);
  }

  flush(editor, options) {
    this.cancelSave(editor);
    if (editor.unavailable || this.peopleSignedOut) return this.persistLocal(editor).then(() => null);
    // Saves to Theseus under way, for the saving sign.
    const saved = this.sessionFor(editor).save(options);
    this.serverSaves.set(editor.key, (this.serverSaves.get(editor.key) ?? 0) + 1); this.changed(editor);
    saved.then(receipt => { if (receipt?.status === 'committed') this.savedAt(editor).theseus = this.timers.now(); }, () => {});
    const settled = () => {
      const left = this.serverSaves.get(editor.key) - 1;
      if (left) this.serverSaves.set(editor.key, left);
      else {
        this.serverSaves.delete(editor.key);
        // A failed lookup can outlast reconnect. Its journal notification
        // ran while this save was busy, possibly under a previous owner.
        const owner = this.sessions.get(editor.key);
        if (owner?.unsettledSave?.()) this.scheduleRecovery(owner);
      }
      this.changed(editor);
    };
    saved.then(settled, settled);
    return saved;
  }
  ownsInlineDraft(presentation, editor) {
    return !this.disposed && this.inline === presentation && presentation?.editors.reply === editor &&
      this.sessions.get(editor.key)?.editor === editor;
  }
  async keepInlineDraft(presentation, editor) {
    if (!this.ownsInlineDraft(presentation, editor) || editor.unavailable || editor.authorityRecovery || editor.conflict) return false;
    const version = editor.localVersion;
    const receipt = await this.flush(editor);
    const held = receipt ? receipt.status === 'committed' : !this.sessionFor(editor).unsettledSave();
    return this.ownsInlineDraft(presentation, editor) && held &&
      !editor.authorityRecovery && !editor.conflict && editor.ackVersion >= version && !editor.dirty;
  }
  send(editor, options = {}) {
    if (this.peopleSignedOut || this.api?.signedOut) throw Error('Sign in to send.');
    if (options.presentation && !this.isCurrent(options.presentation, editor)) throw Error('Return to this writing before sending.');
    if (editor.unavailable) throw Error('The source or destination is unavailable. Your writing is kept on this device.');
    const presentation = options.presentation ?? this.interactive, session = this.sessionFor(editor);
    const source = presentation?.source;
    // Source kind alone does not say whether Core will derive a reply. Keep
    // these validated facts with A before later writing/navigation can move.
    const replySource = source?.source_ref?.kind === 'message' && !source.error &&
      source.instance_id === editor.context.instanceId && same(source.source_ref, editor.sourceRef) &&
      typeof source.topic_id === 'string' && source.topic_id && typeof source.whisper === 'boolean' &&
      !source.withheld && !presentation.sourceUnavailable && !presentation.availabilityUnconfirmed &&
      presentation.destinationAvailable === true && this.isCurrent(presentation, editor) &&
      samePin(presentation.sourceAuthority, session.authority) && samePin(session.authority, this.runtime.current)
      ? { sourceRef: copy(source.source_ref), topicId: source.topic_id, whisper: source.whisper,
        destinationId: editor.context.topicId,
        authority: { authority_id: session.authority.authority_id, authority_epoch: session.authority.authority_epoch } } : null;
    this.cancelSave(editor);
    return session.send({ ...options, presentation, replySource });
  }

  // Move text to the existing topic composer, keeping the destination before
  // clearing the reply. The close barrier stops typing, sends and image choices;
  // every await also checks the generation and both registered editor versions.
  async startDossier(presentation, { link, names = [], kindOf = () => null, moveReply = true } = {}) {
    const target = this.inline, left = presentation?.editors.reply, there = target?.editors.reply;
    const source = presentation?.source;
    if (!this.isCurrent(presentation, left) || presentation.sourceUnavailable || presentation.availabilityUnconfirmed ||
        source?.source_ref?.kind !== 'message' || !target?.initialized ||
        source.topic_id !== target.topic.id || typeof link !== 'string' || !link) return false;
    if (!there.validateComposition() || there.context.topicId !== target.topic.id) {
      throw Error('Finish reviewing New message before starting a new dossier.');
    }
    const ready = (editor, where) => {
      const session = this.sessionFor(editor);
      if (dossierImage(editor)) throw Error('Finish or remove the image in ' + where + ' before starting a new dossier.');
      if (editor.unavailable || editor.conflict || editor.authorityRecovery || session.recovery || editor.journalError ||
          this.serverSaves.has(editor.key) || session.sends.size || session.unsettledSave() ||
          editor.submissions.some(item => !item.detached && ['preparing', 'prepared'].includes(item.status))) {
        throw Error('Finish saving or reviewing ' + where + ' before starting a new dossier.');
      }
    };
    ready(left, 'the reply'); ready(there, 'New message');
    if (dossierOccupied(there)) throw Error('Finish New message first. Your reply has not moved.');
    const writing = dossierWriting(source, left, { link, names, kindOf, moveReply, actor: this.bootstrap.actor });
    const generation = this.generation;
    let leftVersion = left.localVersion, thereVersion = there.localVersion;
    const stop = this.closing = { presentation };
    const current = () => !this.disposed && this.generation === generation && this.current === presentation &&
      this.inline === target && this.closing === stop && !this.pendingOpen &&
      this.sessions.get(left.key)?.editor === left && this.sessions.get(there.key)?.editor === there &&
      left.localVersion === leftVersion && there.localVersion === thereVersion;
    this.cancelSave(left); this.cancelSave(there); this.activity();
    try {
      try { await this.keepLocal(presentation); }
      catch (error) { throw Error('The reply could not be kept on this device. It stays here; keep this page open.', { cause: error }); }
      if (!current()) return false;
      ready(left, 'the reply'); ready(there, 'New message');
      if (dossierOccupied(there)) throw Error('Finish New message first. Your reply has not moved.');
      there.receive(writing); thereVersion = there.localVersion;
      try { await this.persistLocal(there); }
      catch (error) { throw Error('The new dossier could not be kept on this device. Your reply stays here; keep this page open.', { cause: error }); }
      if (!current()) return false;
      ready(left, 'the reply'); ready(there, 'New message');
      // Private notes remain in their own editor. Feed-menu use does not take a
      // saved reply that the person did not choose to move from the Reader.
      if (moveReply) {
        left.edit(noWriting()); leftVersion = left.localVersion;
        try { await this.persistLocal(left); }
        catch (error) { throw Error('New message holds your writing, but the old reply could not be cleared on this device. Keep this page open.', { cause: error }); }
      }
      if (!current()) return false;
      this.current = null; ++this.generation; this.closed(presentation);
      return true;
    } finally {
      if (this.closing === stop) this.closing = null;
      for (const editor of [left, there]) {
        if (!this.disposed && editor.dirty && !editor.conflict && !editor.authorityRecovery && !editor.unavailable) this.schedule(editor);
      }
      this.activity();
    }
  }

  async close(presentation, { explicit = false, current = () => true } = {}) {
    if (presentation?.surface === 'inline') return false;
    if (explicit) {
      if (!presentation || this.current !== presentation || this.disposed) return false;
      ++this.generation;
      // Close, Escape or × again: this close takes over from any under way.
      this.pendingOpen = null; this.closing = null;
    }
    const requestGeneration = this.generation;
    if (!this.isCurrent(presentation) || !current()) return false;
    // An image the person is choosing is theirs to finish: Close is refused at
    // once, so the choice is not stopped and dropped by the close.
    if (Object.values(presentation.editors).some(editor => editor.imageReservation)) {
      if (explicit) throw new ImageHeld();
      return false;
    }
    // Everything that can take this presentation out of front moves the
    // generation (an open, a mode change, another close, disposal), so while
    // it is unchanged the presentation is still current.
    // Typing and every act on the writing wait while it is kept on this
    // device, so the Reader never closes over writing the device did not keep.
    const stop = this.closing = { presentation };
    this.activity();
    try {
      // A refused explicit close says why to the person who asked for it,
      // while this is still the writing they asked to close; an automatic
      // close (a prepared send, a saved note) stays quietly open.
      try { await this.keepLocal(presentation); }
      catch (error) {
        if (explicit && requestGeneration === this.generation) throw this.closeRefusal(error);
        return false;
      }
      if (requestGeneration !== this.generation || !current()) return false;
      this.current = null; ++this.generation; this.closed(presentation); return true;
    } finally { if (this.closing === stop) this.closing = null; this.activity(); }
  }

  // A device save that failed is said in plain words, and the device's own
  // error goes to the console; the image refusal already is plain.
  closeRefusal(error) {
    if (error instanceof ImageHeld) return error;
    console.warn('Close: this device could not keep the writing', error);
    return Error('Not closed: this device could not keep your writing. It stays here; keep this page open.');
  }

  setMode(mode) {
    if (!this.current || !['reply', 'note'].includes(mode)) return null;
    this.pendingOpen = null;
    this.current = { ...this.current, token: ++this.generation, mode };
    this.activity();
    return this.current;
  }

  // Done's answer, for the Reader: true when Theseus holds the note as it is
  // written, and a note with nothing written is held as it is; false when
  // Theseus does not; null when the note is no longer in front, which leaves
  // nothing to say. A saved note leaves its Reader open, back on the reply.
  async saveNote(editor, presentation = this.current) {
    if (editor.context.kind !== 'note') throw Error('Only a private note may use Save note.');
    if (editor.unavailable) throw Error('The source is unavailable. Your note is kept on this device.');
    const version = editor.localVersion;
    const receipt = await this.flush(editor);
    if (!this.isCurrent(presentation)) return null;
    // No receipt: nothing was left to save, unless a save is unsettled or needs review.
    const held = receipt ? receipt.status === 'committed'
      : !editor.authorityRecovery && !editor.conflict && !this.sessionFor(editor).unsettledSave();
    return held && editor.ackVersion >= version && !editor.dirty;
  }

  savedAt(editor) {
    if (!this.savedTimes.has(editor.key)) this.savedTimes.set(editor.key, { device: null, theseus: null });
    return this.savedTimes.get(editor.key);
  }
  // When the save the saving sign speaks of was: saved to Theseus, or kept on
  // this device only; null for any other state, or before this page saw one.
  savedTime(editor) {
    const state = this.saveSign(editor).state, times = this.savedTimes.get(editor.key);
    return (state === 'saved' ? times?.theseus : state === 'device' ? times?.device : null) ?? null;
  }
  // The newest topic version this writing's own confirmed sends reached in
  // this runtime, which the page waits to see before it says it is current.
  // A send confirmed under an earlier runtime (a recovery copy from before
  // the database was restored, or one a runtime review set aside) names a
  // version this runtime may never reach, so it names none (item 54).
  localTopicVersion(editor) {
    const now = this.runtime.current;
    let newest = 0;
    for (const item of editor.submissions) {
      if (item.detached || item.authority?.authority_id !== now.authority_id || item.authority?.authority_epoch !== now.authority_epoch) continue;
      const version = item.status === 'confirmed' && item.receipt?.result?.topic?.version;
      if (Number.isInteger(version) && version > newest) newest = version;
    }
    return newest;
  }
  confirmationWork(session, item) {
    if (!item || !session.registered?.() || session.recovery || session.editor.unavailable || item.detached ||
        session.underWay(item.id) || !['preparing', 'prepared'].includes(item.status) ||
        (item.status === 'preparing' && item.blocked?.retryable === false) || item.saveConflict) return null;
    const entry = session.heldAttempt(item);
    if (entry?.receipt || entry?.error?.retryable === false) return null;
    if (entry && isBusy(entry.error) && (!entry.dispatched || entry.envelope.kind !== 'message.send')) return { kind: 'resume', item };
    return entry?.dispatched && !this.checkedAttempts.has(entry) ? { kind: 'lookup', entry, item } : null;
  }

  checkingConfirmation(editor, item) {
    const session = this.sessions.get(editor.key);
    return session?.editor === editor && Boolean(this.confirmationWork(session, item));
  }

  scheduleRecovery(session, delay = 350) {
    if (!session) return;
    const { editor } = session;
    if (!session.registered?.() || session.recovery || editor.unavailable || this.recoveryTimers.has(session)) return;
    const reply = () => editor.submissions.map(item => this.confirmationWork(session, item)).find(Boolean);
    const saving = () => {
      const entry = session.unsettledSave();
      if (!entry || editor.conflict || this.peopleSignedOut || this.serverSaves.has(editor.key)) return false;
      // A retired editor can leave only the dispatched ticket. The new owner
      // checks that operation before retrying. Journal errors are plain data.
      const { error } = entry;
      if (!error) return entry.dispatched && !entry.receipt;
      if (isBusy(error)) return true;
      return error.retryable !== false && unconfirmedSave(entry);
    };
    if (!reply() && !saving()) return;
    const timer = this.timers.setTimeout(async () => {
      try {
        if (!session.registered() || session.recovery || editor.unavailable) return;
        const work = reply();
        if (work?.kind === 'resume') await session.resumeHeld(work.item);
        else if (work?.kind === 'lookup') {
          try {
            const result = await this.checkConfirmation(editor, work.item, { background: true });
            if (result === 'recorded' || result === 'resume') {
              if (session.registered() && !editor.unavailable) await session.resumeHeld(work.item);
            } else if (result === 'unresolved') this.checkedAttempts.add(work.entry);
          } catch (error) {
            // A failed read or lost resolution receipt says nothing about
            // delivery. Retry the lookup with backoff while disconnected.
            if (!isBusy(error) && !unconfirmed(error) && !sessionRefused(error) && error.details?.error?.retryable === false)
              this.checkedAttempts.add(work.entry);
          }
        } else if (saving()) await this.flush(editor);
      } catch (error) {
        if (session.registered()) editor.journalError = error.message;
      } finally {
        this.recoveryTimers.delete(session);
        if (session.registered()) {
          this.scheduleRecovery(session, Math.min(delay * 2, 5000));
          this.changed(editor);
        }
      }
    }, delay);
    timer?.unref?.();
    this.recoveryTimers.set(session, timer);
  }

  checkConfirmation(editor, item, options) { return this.sessionFor(editor).reconcile(item, options); }
  status(editor) { return this.saveSign(editor).text; }
  // The saving sign beside the writing: its words, and its state (saving,
  // device, saved or attention) the page marks them with. It says whether
  // this device and Theseus each hold the writing yet, so the person knows
  // when it is safe to leave.
  saveSign(editor) {
    const sign = (state, text) => ({ state, text });
    if (editor.journalError) return sign('attention', 'Recovery copy unavailable — keep this page open');
    if (this.isClosing(this.current) && Object.values(this.current.editors).includes(editor)) return sign('saving', 'Closing — saving on this device…');
    if (this.localWrites.get(editor.key)?.pending) return sign('saving', 'Saving on this device…');
    if (editor.unavailable) return sign('device', 'Source or destination unavailable — writing kept on this device');
    if (editor.authorityRecovery) return sign('attention', 'Runtime changed — review saved version');
    if (editor.retryNotice && !editor.sendConflict) return sign('attention', "Didn't send. Send again.");
    if (editor.conflict) return editor.sendConflict ? sign('attention', 'Could not save — writing kept on this device')
      : sign('device', 'Saved on this device');
    if (!editor.dirty) return sign('saved', 'Saved to Theseus');
    if (unconfirmedSave(this.sessions.get(editor.key)?.unsettledSave?.())) return sign('device', deviceOnly);
    return this.scheduled.has(editor.key) || this.serverSaves.has(editor.key)
      ? sign('saving', 'Saved on this device — saving to Theseus…') : sign('device', deviceOnly);
  }

  async neighbors(presentation, { read } = {}) {
    const source = presentation.source;
    // An archived address inspects one dossier. Topic-wide neighbours are
    // neither its members nor its boundaries, including on a freshness pass.
    if (presentation.inspectArchive || source.source_ref.kind !== 'message' || !Number.isInteger(source.seq) ||
        presentation.sourceUnavailable) return { previous: null, next: null };
    const generation = ++this.neighborGeneration;
    const args = direction => ({ topic_id: source.topic_id, cursor: source.seq, audience: 'reader', direction, limit: 1 });
    let reads;
    if (read) reads = [await read('topic_messages', args('before')), await read('topic_messages', args('after'))];
    else {
      const foreground = this.cleanup.foreground();
      try { reads = await foreground.read(options => pairedReads(['before', 'after'].map(direction => this.api.view('topic_messages', args(direction), options)))); }
      finally { foreground.release(); }
    }
    if (generation !== this.neighborGeneration || read && !this.isSourceCurrent(presentation)) return null;
    const refs = reads.map(page => {
      this.validatePage(page);
      if (page.items.length > 1 || page.items.some(item => item.topic_id !== source.topic_id || typeof item.id !== 'string')) throw Error('The neighboring source identity could not be confirmed.');
      // Core's position for it says whether it sits below More, which the Reader's
      // one exit reads (stack-order.mjs, stepTarget) when the page has not loaded it.
      return page.items.length ? { kind: 'message', id: page.items[0].id, position: page.items[0].stack_position ?? null } : null;
    });
    return { previous: refs[0], next: refs[1] };
  }

  parkAuthority(binding, code) {
    if (binding.instance_id !== this.bootstrap.instance_id || binding.actor_id !== this.bootstrap.actor) return Promise.resolve();
    const pair = { authority_id: binding.authority_id, authority_epoch: binding.authority_epoch };
    // Each call closes its write gate synchronously, before waiting on any IDB.
    return Promise.all([...this.sessions.values()].map(session => {
      this.cancelSave(session.editor); return session.parkAuthority(pair, code);
    }));
  }

  // `shown(page, continued)` receives the checked page inside the cleanup task
  // that read it, so a later recheck's patch always lands after it. A page
  // continues the list only from the list's own next cursor: one whose list a
  // fresh discovery replaced meanwhile changes nothing and is refused.
  async recoveryCandidates(editor, options, shown = () => {}, openingRead = undefined) {
    const limit = options?.limit ?? 10;
    if (!Number.isInteger(limit) || limit < 1 || limit > 10) throw Error('Recovery cleanup reads one page of at most ten versions.');
    let stale = false;
    const result = await this.cleanup.discover(this.sessionFor(editor), async () => {
      const page = await this.journal.candidates(editor.key, { ...options, limit });
      return Array.isArray(page) ? { items: page, nextCursor: null } : page;
    }, async page => {
      // Compare unknown saved image bytes under the journal's scoped writer
      // lock. Digests are read evidence on this page, never edits to its copy.
      for (const row of page.items) if (row.availability === 'available' && row.snapshot?.uploadState?.entries?.some(e => e.selected && e.owner.kind === 'cycle' && !e.file?.sha256 && !e.ready_descriptor && !e.retained_ref)) {
        try { row.comparisonDigests = await this.journal.comparisonImages(editor.key, row); }
        catch { /* Unknown bytes remain unknown; the image recovery gate stays. */ }
      }
      const session = this.sessionFor(editor);
      for (const e of currentImages(editor)) if (!e.file?.sha256 && e.bytes_state === 'durable' && !e.ready_descriptor && !e.retained_ref) {
        try {
          const { hash } = await session.uploads.bytes(e);
          if (this.sessions.get(editor.key) === session && currentImages(editor).includes(e)) (editor.comparisonDigests ??= {})[e.selection_id] = hash;
        } catch { /* An unfinished selection is handled by its image owner. */ }
      }
      const continued = Boolean(options?.cursor);
      if (continued && options.cursor !== editor.candidatesNext) { stale = true; return; }
      editor.candidatesNext = page.nextCursor;
      if (editor.context.kind === 'reply') {
        if (!continued) editor.imageCopies = new Map();
        for (const item of page.items) if (imageCopy(item)) editor.imageCopies.set(item.id, item);
        editor.imageCopiesNext = page.nextCursor;
      }
      shown(page, continued);
    }, openingRead);
    if (stale) throw Error('Recovery changed. Try again.');
    if (editor.context.kind === 'reply') await this.settleImageCopies(editor);
    return result;
  }

  // After the image copies change: a refusal among them is compared with the
  // server draft read now, then the barrier and retained images follow. Up to
  // its first read it runs at once, so the barrier is never lowered early.
  // Only the latest settle's answer counts, and every settle finishes when the
  // latest one has, so no caller acts while a newer read is out. A failure is
  // reported only to the latest settle's caller; one a later settle overtook
  // finishes quietly, with the barrier that settle left.
  async settleImageCopies(editor) {
    const settle = editor.imageSettle = (editor.imageSettle ?? 0) + 1;
    const own = this.settleOnce(editor, settle);
    if (editor.imageSettle === settle) editor.imageSettled = own;
    for (let latest = settle, done = own; ; latest = editor.imageSettle, done = editor.imageSettled) {
      try { await done; } catch (error) { if (latest === settle && editor.imageSettle === settle) throw error; }
      if (editor.imageSettle === latest) return;
    }
  }

  async settleOnce(editor, settle) {
    // Deferred image checks share the opening scan's background lane,
    // including a settle triggered by a recheck of its saved copies.
    const readOptions = this.cleanup.partitioned && editor.openingRecovery === 'checking' ? { readClass: 'background' } : undefined;
    if ([...editor.imageCopies.values()].some(row => refusedCopyAtDraft(row, undefined))) {
      // Until this scoped read succeeds the old slot cannot dismiss a newly
      // discovered refusal. Retry can establish the exact revision later.
      editor.recoveryServerDraft = undefined;
      editor.recoveryDiscovery = true; this.changed(editor);
      const state = await this.api.view('editor_state', { source_ref: editor.context.sourceRef, topic_id: editor.context.topicId }, readOptions);
      if (editor.imageSettle !== settle) return;
      this.validateState(state, editor.context.sourceRef, editor.context.topicId);
      editor.recoveryServerDraft = copy(state.draft ?? null);
    }
    this.updateImageBarrier(editor);
    await this.sessionFor(editor).uploads.validateRetained(readOptions);
  }

  // A recheck of deferred rows replaces just those rows among the editor's
  // image copies, at once, and adds where a recovered one moved; it returns
  // what settles the copies after that, or null when the editor is no longer
  // this registry's.
  applyRecheck(editor, ids, page) {
    if (this.disposed || this.sessions.get(editor.key)?.editor !== editor) return null;
    if (editor.context.kind !== 'reply' || !editor.imageCopies) return Promise.resolve();
    for (const id of ids) editor.imageCopies.delete(id);
    for (const item of page.items) if (imageCopy(item)) editor.imageCopies.set(item.id, item);
    return this.settleImageCopies(editor);
  }

  updateImageBarrier(editor) {
    editor.recoveryDiscovery = Boolean(editor.imageCopiesNext || [...(editor.imageCopies?.values() ?? [])].some(row => copyNeedsImageReview(row, editor) &&
      !editor.imageWaivers?.has(JSON.stringify([editor.key, editor.clientCycleId, row.id, row.stamp]))));
    this.changed(editor);
  }

  // Removing a copy's image selections or discarding one retained file runs in
  // the editor's cleanup queue, so a recheck either sees the changed row or has
  // already been applied.
  async changeCandidateImages(editor, candidate, action) {
    const session = this.sessionFor(editor);
    const row = await this.cleanup.enqueue(editor.key, async () => {
      const row = await this.journal.changeCandidateImages(editor.key, candidate, action);
      if (editor.imageCopies && this.sessions.get(editor.key) === session) {
        editor.imageCopies.set(row.id, { ...row, availability: 'available' });
        this.updateImageBarrier(editor);
      }
      return row;
    });
    await session.uploads.validateRetained();
    return row;
  }

  async waiveUnreadable(editor, candidate) {
    const row = editor.imageCopies?.get(candidate.id);
    if (!row || row.stamp !== candidate.stamp || row.availability === 'open-in-another-tab' ||
        (row.snapshot && readableUploads(row.snapshot))) throw Error('Recover or resolve this image copy before sending.');
    const cycle = editor.clientCycleId;
    await this.journal.inspectCandidate(editor.key, candidate);
    if (editor.clientCycleId !== cycle || this.sessions.get(editor.key)?.editor !== editor) throw Error('This writing changed. Review the saved copy again.');
    (editor.imageWaivers ??= new Set()).add(JSON.stringify([editor.key, editor.clientCycleId, row.id, row.stamp]));
    this.updateImageBarrier(editor);
    await this.sessionFor(editor).uploads.validateRetained();
  }

  async keepCurrentWriting(editor, candidate) {
    const session = this.sessionFor(editor), cycle = editor.clientCycleId, version = editor.localVersion, images = editor.uploadState?.revision;
    const kept = await this.cleanup.enqueue(editor.key, async () => {
      const row = editor.imageCopies?.get(candidate.id);
      if (!row || row.stamp !== candidate.stamp || !refusedCopyAtDraft(row, editor.recoveryServerDraft)) throw Error('This saved refusal changed. Review it again.');
      const authority = copy(session.authority);
      const guard = () => this.sessions.get(editor.key) === session && !this.disposed && editor.clientCycleId === cycle &&
        editor.localVersion === version && editor.uploadState?.revision === images && same(session.authority, authority) && editor.imageCopies?.get(row.id)?.stamp === row.stamp;
      await this.journal.inspectCandidate(editor.key, candidate);
      if (!guard()) throw Error('This writing changed. Review the saved copy again.');
      const result = await this.journal.keepCandidate(editor.key, row, { writerId: this.journal.writerId, cycle, authority,
        draftId: editor.draft.id, generation: editor.draft.generation, writing: writingValue(editor.draft),
        images: imageValues(editor.draft, editor.uploadState, cycle, editor.comparisonDigests) }, guard);
      if (!guard()) throw Error('The choice was saved for earlier writing. Review this writing again.');
      const kept = { ...result, ...(row.comparisonDigests ? { comparisonDigests: row.comparisonDigests } : {}), availability: 'available' };
      editor.imageCopies.set(kept.id, kept);
      (editor.refusedCopyChoices ??= new Set()).add(copyChoiceKey(editor, kept));
      this.updateImageBarrier(editor); return kept;
    });
    await session.uploads.validateRetained();
    return kept;
  }

  async adoptCandidate(editor, candidate, presentation) {
    const previous = this.sessionFor(editor);
    if (!this.isCurrent(presentation, editor) || editor.localVersion || previous.attempts.length || editor.submissions.length || uploadWork(editor)) throw Error('This page has current writing. Keep both versions and copy deliberately.');
    const revision = editor.uploadState?.revision;
    const current = () => this.sessions.get(editor.key) === previous && this.isCurrent(presentation, editor) && !editor.localVersion &&
      editor.uploadState?.revision === revision && !editor.imageReservation && !editor.imageBusy;
    editor.adopting = true; this.changed(editor);
    try {
      const state = await this.api.view('editor_state', { source_ref: editor.context.sourceRef, topic_id: editor.context.topicId });
      this.validateState(state, editor.context.sourceRef, editor.context.topicId);
      if (!current()) throw Error('The current writing changed. Review both versions again.');
      await this.journal.adopt(editor.key, { id: candidate.id, stamp: candidate.stamp }, current);
      this.cancelSave(editor);
      this.sessions.delete(editor.key);
      const restored = await this.register(editor.context, editor.context.kind === 'note' ? state.note : state.draft);
      for (const shown of new Set([presentation, this.current, this.inline, ...this.cards.values()])) {
        if (shown?.editors[editor.context.kind] === editor) shown.editors[editor.context.kind] = restored;
      }
      if (this.isCurrent(presentation)) await this.present(presentation);
      return restored;
    } finally { editor.adopting = false; this.changed(editor); }
  }

  pendingError(editor, item) {
    const receipt = item.receipt;
    const correct = receipt?.kind === 'submission.prepare' ? receipt.operation_id === item.prepareOperationId
      : receipt?.kind === 'message.send' && receipt.operation_id === (item.sendOperationId ?? item.send_operation_id);
    if (receipt?.recorded === true && correct && receipt.instance_id === editor.context.instanceId && receipt.status === 'rejected') {
      return receipt.error ?? null;
    }
    // A refused draft save stopped before preparation, so it cannot have sent.
    return item.blocked?.phase === 'draft.save' && item.blocked.code === 'REVISION_CONFLICT' ? item.blocked : null;
  }

  // The first page of this writing's replies not sent, read again.
  async readPending(editor) {
    const page = this.validatePage(await this.api.view('submissions', { source_ref: editor.sourceRef,
      topic_id: editor.context.topicId, limit: this.pendingPageSize, unsent: true }));
    if (this.sessions.get(editor.key)?.editor === editor) this.setPending(editor.key, page);
    return page;
  }

  pending(editor) { return this.pages.get(editor.key) ?? { instance_id: this.bootstrap.instance_id, items: [], next_cursor: null }; }
  async morePending(editor) {
    this.sessionFor(editor);
    const previous = this.pending(editor);
    if (previous.next_cursor === null) return previous;
    const page = this.validatePage(await this.api.view('submissions', { source_ref: editor.sourceRef,
      topic_id: editor.context.topicId, cursor: previous.next_cursor, limit: this.pendingPageSize, unsent: true }));
    // Another open/refresh can replace the page while this read is in flight.
    if (this.pages.get(editor.key) !== previous) return this.pending(editor);
    const ids = new Set(previous.items.map(item => item.id));
    const result = { ...page, items: [...previous.items, ...page.items.filter(item => !ids.has(item.id))] };
    this.setPending(editor.key, result); return result;
  }
  // The only write of the server's list of a writing's replies not sent. The
  // page is told of every change, as it is of every registration (createEditor).
  setPending(key, page) {
    this.pages.set(key, page);
    const session = this.sessions.get(key); if (session) this.changed(session.editor);
  }

  // Outstanding sends still guard a destructive clear. They never
  // create a second list of drafts or a manual confirmation task.
  doubt(editor, { localOnly = false } = {}) {
    const session = this.sessions.get(editor.key);
    if (session?.editor !== editor) return { ids: new Set(), count: 0 };
    const page = this.pages.get(editor.key), unread = page?.next_cursor !== null;
    const local = new Map(editor.submissions.map(item => [item.id, item])), listed = new Map((page?.items ?? []).map(item => [item.id, item]));
    const sent = id => local.get(id)?.status === 'confirmed' || listed.get(id)?.send_status === 'committed' ||
      !unread && !listed.has(id) && local.get(id)?.status === 'prepared' && local.get(id).prepareReceipt?.result?.seq <= page.through;
    // A shared page may include another device's reservation. Keep its
    // destructive-clear guard, but it cannot hold this tab's editor open.
    const candidates = localOnly ? local : new Map([...listed, ...local]);
    const items = [...candidates.values()].filter(({ id }) => !sent(id) &&
      !local.has(local.get(id)?.correctedBy) && session.underWay(id) !== true &&
      !(local.get(id)?.restoredWriting && (localOnly || local.get(id).receipt?.error?.code !== 'REVISION_CONFLICT')) &&
      listed.get(id)?.send_status !== 'rejected'), ids = new Set(items.map(item => item.id));
    return { ids, items, unread, count: ids.size + Number(!localOnly && unread) };
  }
  get hasInFlightSend() { return [...this.sessions.values()].some(session => session.sends.size > 0); }
  get hasUnprotectedWriting() { return this.hasInFlightSend || this.hasUnprotectedLocalWriting; }
  get hasUnprotectedLocalWriting() {
    return [...this.sessions.values()].some(({ editor }) => this.localWrites.get(editor.key)?.pending ||
      editor.imageBusy || editor.imageReservation || editor.imageStorageError || editor.uploadState?.entries.some(e => e.selected && ['memory-only', 'capturing'].includes(e.bytes_state)) ||
      (editor.journalError && (uploadWork(editor) || editor.dirty || editor.submissions.some(item => item.status !== 'confirmed'))));
  }
  dispose() {
    this.disposed = true; ++this.generation;
    this.cleanup.dispose();
    for (const timer of this.recoveryTimers.values()) this.timers.clearTimeout(timer);
    this.recoveryTimers.clear();
    for (const { editor, timingFor } of this.sessions.values()) {
      this.cancelSave(editor);
      for (const item of editor.submissions) timingCall(timingFor(item), 'retire');
    }
  }
}
