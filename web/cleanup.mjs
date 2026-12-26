import { editorKey } from './editor.mjs';
import { uploadProof } from './upload-cleanup.mjs';
import { supportsAdmission } from './freshness.mjs';
import { Deadline, isBusy, repeatBusyRead, unconfirmed } from './api.mjs';

const RETRY_DELAYS = [250, 1000, 4000];

const copy = value => structuredClone(value);
export const same = (a, b) => {
  if (a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every(key => Object.hasOwn(b, key) && same(a[key], b[key]));
};
const pair = a => a && typeof a.authority_id === 'string' && a.authority_id && typeof a.authority_epoch === 'string' && a.authority_epoch
  ? { authority_id: a.authority_id, authority_epoch: a.authority_epoch } : null;
const fields = ['body', 'attachments', 'quotes', 'addressees', 'intent', 'whisper', 'reply_to', 'exchange_id', 'caret', 'wiki_subject', 'mention_exclusions', 'pencil_destination'];
const recognizedDraft = (draft, note = false) => {
  const allowed = note ? ['body', 'caret', 'attachments', 'quotes', 'addressees'] : [...fields, 'generation', 'reply_through'];
  return draft && Object.keys(draft).every(key => [...allowed, 'id', 'revision', 'source_ref'].includes(key)) &&
    (!Object.hasOwn(draft, 'reply_through') || Number.isSafeInteger(draft.reply_through) && draft.reply_through >= 0) &&
    (!Object.hasOwn(draft, 'intent') || [null, 'ask', 'tell', 'reply_default'].includes(draft.intent)) &&
    (draft.mention_exclusions == null ||
      Array.isArray(draft.mention_exclusions) && draft.mention_exclusions.every(name => typeof name === 'string')) &&
    (!Object.hasOwn(draft, 'pencil_destination') || (['topic', 'outcome'].includes(draft.pencil_destination?.kind) &&
      Object.keys(draft.pencil_destination).length === 5 &&
      ['topicId', 'workspaceId', 'outcome', 'topic'].every(name => typeof draft.pencil_destination[name] === 'string'))) &&
    (!Object.hasOwn(draft, 'whisper') || [null, true, false].includes(draft.whisper)) &&
    ['attachments', 'quotes', 'addressees'].every(key => !Object.hasOwn(draft, key) ||
      Array.isArray(draft[key]) && (!note || draft[key].length === 0));
};
const writing = (draft, note = false) => Object.fromEntries((note ? ['body', 'caret'] : fields)
  .filter(key => Object.hasOwn(draft, key)).map(key => [key, copy(draft[key])]));
const withoutCaret = value => { const result = copy(value); delete result.caret; return result; };

// Only the current caret is a restoration hint. Frozen tickets and attempts
// remain exact, including their original caret and every authority pin.
export function meaningfulSnapshot(snapshot) {
  const result = copy(snapshot); delete result.draft.caret; return result;
}

export function eligible(row, context) {
  try {
    const s = row.snapshot, key = editorKey(context), a = pair(s.activeAuthority);
    return row.active === 1 && !row.superseded_by && typeof row.writerId === 'string' && Boolean(row.writerId) &&
      typeof row.stamp === 'string' && Boolean(row.stamp) && row.id === JSON.stringify([key, row.writerId]) &&
      row.scope === JSON.stringify([context.instanceId, context.actor]) && row.editorKey === key &&
      s.format === 1 && s.key === key && editorKey(s.context) === key && same(s.context, context) &&
      same(s.sourceRef, context.sourceRef) && (!s.draft.source_ref || same(s.draft.source_ref, s.sourceRef)) &&
      ['reply', 'note'].includes(context.kind) && typeof s.draft.id === 'string' && Boolean(s.draft.id) &&
      Number.isInteger(s.draft.revision) && s.draft.revision > 0 &&
      recognizedDraft(s.draft, context.kind === 'note') &&
      typeof s.draft.body === 'string' && ['attachments', 'quotes', 'addressees'].every(key => Array.isArray(s.draft[key])) &&
      (context.kind === 'note' || typeof s.draft.generation === 'string' && Boolean(s.draft.generation)) &&
      Number.isInteger(s.localVersion) && s.localVersion >= 0 && s.localVersion === s.ackVersion &&
      !s.conflict && !s.authorityRecovery && a && ['initial', 'complete', 'incomplete', 'unknown'].includes(s.activeAuthority.continuity) &&
      Array.isArray(s.attempts) && Array.isArray(s.submissions) &&
      s.attempts.every(e => !e.detached && !e.error && e.dispatched === true && e.receipt?.status === 'committed' &&
        same(e.envelope?.expected?.authority, a)) &&
      s.submissions.every(item => !item.detached && !item.blocked && !item.saveConflict && item.status === 'confirmed' &&
        item.preparationConfirmed === true && same(item.authority, a) && item.receipt?.status === 'committed');
  } catch { return false; }
}

// This read-only coordinator never joins the private-save or public-send queue.
// Each captured row gets its own bounded confirmation cache and fresh bracket.
// paused() is true while writing waits on a review of a runtime change: no
// copy is checked against an authority in question then, so the cleanup's own
// reads stop at once, a check already under way included, and a park brings
// no bootstrap. Reads it carries for others (freshness) go on. A park starts
// no check, of the own copy or of a listed row, and checks nothing again: what
// it deferred waits for the first resume after it ends, since a check run
// during the park would only be deferred again, for as long as the review lasts.
export class RecoveryCleanup {
  constructor({ api, bootstrap, journal, runtime, changed, stopped = () => false, paused = () => false,
    timers = globalThis, yieldBatch = () => new Promise(resolve => setTimeout(resolve, 0)) }) {
    Object.assign(this, { api, bootstrap, journal, runtime, changed, stopped, paused, timers, yieldBatch });
    this.queues = new Map(); this.requested = new Map();
    this.readTail = Promise.resolve(); this.activeRead = null; this.foregroundCount = 0;
    this.partitioned = supportsAdmission(bootstrap); this.readEpoch = 0; this.readController = null;
    this.foregroundListeners = new Set();
    // The row IDs (and own copy) whose check a read deferred, per editor and
    // bound to the session that deferred them. They are checked again once no
    // foreground read remains and the editor's queue has drained. Transient
    // failures also use a limited background retry. Nothing is checked again
    // while a park lasts. A later check answers for the row, and an editor
    // that is no longer registered leaves nothing to check.
    this.waiting = new Map(); this.resumeListeners = new Set();
  }
  deferred(cause) { return Object.assign(Error('Background reading is deferred; the recovery copy is retained.'), { code: 'CLEANUP_DEFERRED', ...(cause ? { cause } : {}) }); }
  defer(session, error, row, attempt = 0) {
    if (this.stopped() || session.registered?.() === false) return;
    const interrupted = error?.code === 'CLEANUP_DEFERRED' && !error.cause;
    const cause = error?.cause ?? error;
    const retryable = cause?.details?.error?.retryable;
    if (!interrupted && !isBusy(cause) && !(retryable ?? unconfirmed(cause))) return;
    const key = session.editor.key, held = this.waiting.get(key);
    if (held && held.session !== session) this.forget(key);
    const entry = held?.session === session ? held : { session, ids: new Set(), own: false, ready: false, attempt, timer: null };
    if (row) entry.ids.add(row.id); else entry.own = true;
    entry.attempt = Math.min(entry.attempt, attempt);
    entry.ready ||= interrupted;
    this.waiting.set(key, entry);
    if (entry.ready) { this.clearRetryTimer(entry); return; }
    if (entry.timer !== null || entry.attempt >= RETRY_DELAYS.length) return;
    entry.timer = this.timers.setTimeout(() => {
      entry.timer = null;
      entry.attempt++;
      entry.ready = true;
      this.resume();
    }, RETRY_DELAYS[entry.attempt]);
    entry.timer?.unref?.();
  }
  clearRetryTimer(entry) {
    if (entry.timer !== null) this.timers.clearTimeout(entry.timer);
    entry.timer = null;
  }
  forget(key) {
    const entry = this.waiting.get(key);
    if (entry) this.clearRetryTimer(entry);
    this.waiting.delete(key);
  }
  checking(session, rowId) {
    const key = session.editor.key, entry = this.waiting.get(key);
    if (entry?.session !== session) return;
    if (rowId === undefined) entry.own = false; else entry.ids.delete(rowId);
    if (!entry.own && !entry.ids.size) this.forget(key);
  }
  // A recheck of a stopped cleanup does nothing, so only foreground reads and a park hold this.
  resume() {
    if (this.stopped() || this.foregroundCount || this.paused()) return;
    for (const [key, entry] of [...this.waiting]) {
      if (entry.session.registered?.() === false) { this.forget(key); continue; }
      if (!entry.ready || this.queues.has(key)) continue;
      this.forget(key);
      this.enqueue(key, () => this.recheck(entry)).catch(() => {});
    }
  }
  reconnected() {
    for (const entry of this.waiting.values()) {
      this.clearRetryTimer(entry);
      entry.attempt = 0;
      entry.ready = true;
    }
    this.resume();
  }
  dispose() {
    for (const key of this.waiting.keys()) this.forget(key);
  }
  // Only the deferred rows are checked again, as the journal holds them now: a
  // row that changed is checked at its current stamp, and one that left the
  // journal is absent from the page. Listeners patch what the editor shows for
  // exactly those IDs inside this task, leaving every loaded page in place.
  async recheck({ session, ids, own, attempt }) {
    if (this.stopped() || session.registered?.() === false) return;
    if (own) await this.retireOwn(session, undefined, attempt);
    if (!ids.size || this.stopped() || session.registered?.() === false) return;
    let items;
    try { items = await this.journal.current(session.editor.key, [...ids]); }
    catch (error) { for (const id of ids) this.defer(session, error, { id }, attempt); return; }
    const page = await this.check(session, { items, nextCursor: null }, undefined, attempt);
    for (const listener of this.resumeListeners) {
      try { listener(session, [...ids], page); } catch { /* Other listeners still receive the recheck. */ }
    }
  }
  read(operation, own = false, openingCurrent = null, expires = Infinity) {
    // Only opening recovery uses the server's independent background lane
    // through foreground activity. Legacy servers keep foreground priority.
    const independent = this.partitioned && openingCurrent !== null;
    const epoch = this.readEpoch;
    const interrupted = () => independent
      ? !openingCurrent() || this.stopped() || this.paused()
      : epoch !== this.readEpoch;
    if (!independent && this.foregroundCount) return Promise.reject(this.deferred());
    const next = this.readTail.then(async () => {
      if (interrupted() || !independent && this.foregroundCount || this.stopped() || own && this.paused()) throw this.deferred();
      const remaining = expires - Date.now();
      if (remaining <= 0) throw this.deferred(Error('The opening recovery read budget elapsed.'));
      const timeout = Math.min(this.runtime.readTimeoutMs, remaining);
      // A read that runs out got no answer (api.mjs Deadline); one a
      // foreground read stops (readController) is the page's own doing.
      const deadline = new Deadline(timeout, 'Background read timed out.');
      if (!independent) this.readController = deadline.controller;
      const timer = setTimeout(() => deadline.failure(), timeout);
      const transport = Promise.resolve().then(() => operation({ signal: deadline.signal, ...(this.partitioned ? { readClass: 'background' } : {}) }));
      this.activeRead = transport;
      try {
        const answer = await transport;
        if (interrupted()) throw this.deferred();
        if (isBusy(answer)) throw this.deferred(Object.assign(Error(answer.error?.message ?? 'Server busy'), { details: answer }));
        return answer;
      } catch (error) {
        if (interrupted()) throw this.deferred();
        if (error.status === 503 || Date.now() >= expires) throw this.deferred(error);
        throw error;
      } finally {
        clearTimeout(timer);
        if (this.activeRead === transport) { this.activeRead = null; this.readController = null; }
      }
    });
    // Occupancy follows the actual aborted/settled transport, never a timeout
    // race that could free a slot while its request is still alive.
    this.readTail = next.catch(() => {});
    return next;
  }
  foreground() {
    ++this.foregroundCount;
    if (this.partitioned) {
      ++this.readEpoch; this.readController?.abort();
      for (const listener of this.foregroundListeners) listener();
    }
    const deadline = new Deadline(this.runtime.readTimeoutMs, 'Reader request timed out. Your writing is kept.');
    let released = false, inFlight = 0, counted = true;
    const releaseCount = () => {
      if (!released || inFlight || !counted) return;
      counted = false;
      if (--this.foregroundCount) return;
      // Foreground activity can bring the next retry forward, spending a step
      // of the same budget. Interrupted reads are already ready to finish.
      for (const entry of this.waiting.values()) {
        if (entry.ready || entry.attempt >= RETRY_DELAYS.length) continue;
        this.clearRetryTimer(entry);
        entry.attempt++;
        entry.ready = true;
      }
      this.resume();
    };
    return {
      read: async operation => {
        if (released) throw Error('This foreground read was released.');
        if (!this.partitioned && this.activeRead) await deadline.bound(this.activeRead.catch(() => {}));
        if (deadline.passed) throw deadline.failure();
        ++inFlight;
        const transport = Promise.resolve().then(() => operation({ signal: deadline.signal, reader: true }));
        const done = () => { --inFlight; releaseCount(); };
        transport.then(done, done);
        const finished = this.api?.readNotices?.watchForeground?.();
        try { return await deadline.bound(transport); }
        finally { finished?.(); }
      },
      release: () => { released = true; releaseCount(); },
    };
  }
  // A read for a list the page shows, which every commit reloads. Where the
  // server keeps the lanes apart, its foreground lane gives the read room, so
  // it neither waits for background reads nor stops them: the freshness pass a
  // commit asks for runs beside that commit's list reloads. Without the
  // partition it waits its turn as any foreground read does.
  async list(operation) {
    if (this.partitioned) return operation({ readClass: 'foreground' });
    const foreground = this.foreground();
    try { return await foreground.read(operation); } finally { foreground.release(); }
  }
  enqueue(key, action) {
    const task = (this.queues.get(key) ?? Promise.resolve()).catch(() => {}).then(action);
    this.queues.set(key, task);
    const done = () => { if (this.queues.get(key) === task) { this.queues.delete(key); this.resume(); } };
    task.then(done, done); return task;
  }
  async idle(key) { while (this.queues.has(key)) await this.queues.get(key); }
  request(session) {
    const key = session.editor.key;
    if (this.requested.has(key)) { this.requested.set(key, session); return; }
    this.requested.set(key, session);
    this.enqueue(key, async () => {
      while (this.requested.has(key) && !this.stopped()) {
        const latest = this.requested.get(key); this.requested.delete(key);
        await this.retireOwn(latest);
      }
      this.requested.delete(key);
    }).catch(() => {});
  }
  own(session) { return this.enqueue(session.editor.key, () => this.retireOwn(session)); }
  // Discovery retires the own copy, reads a page, checks it and applies it in
  // one task, so no recheck runs between the read and what it shows.
  discover(session, readPage, apply, read = operation => this.read(operation, true)) {
    return this.enqueue(session.editor.key, async () => {
      await this.retireOwn(session, read);
      const page = await this.check(session, await readPage(), read);
      await apply(page); return page;
    });
  }
  openingRead(current) {
    let expires, deferred;
    return async operation => {
      if (deferred) throw deferred;
      expires ??= Date.now() + 3_000;
      try { return await this.read(operation, true, current, expires); }
      catch (error) {
        // Keep retained copies visible and leave any remaining checks to
        // cleanup rechecks, without trying each remaining row against a busy lane.
        if (error.code === 'CLEANUP_DEFERRED') deferred = error;
        throw error;
      }
    };
  }
  async retireOwn(session, read = operation => this.read(operation, true), attempt = 0) {
    if (this.stopped() || session.replyClearUndo || session.registered?.() === false) return false;
    if (this.paused()) { this.defer(session, this.deferred(), undefined, attempt); return false; }
    this.checking(session);
    try {
      let row = await this.journal.own(session.editor.key), projected;
      if (row?.snapshot.format === 2) {
        if (session.editor.imageBusy || session.editor.imageReservation || session.uploads?.running.size || session.registered?.() === false ||
            !same(meaningfulSnapshot(session.snapshot()), meaningfulSnapshot(row.snapshot))) return false;
        const proof = await uploadProof(row, session.editor.context, { api: this.api, read, authority: this.runtime.current });
        if (!proof) return false;
        if (proof.release.length) {
          const original = row, next = this.releasedRow(row, proof.release);
          const current = () => !this.stopped() && !session.replyClearUndo && session.registered?.() !== false && !session.editor.imageBusy && !session.uploads?.running.size &&
            same(meaningfulSnapshot(session.snapshot()), meaningfulSnapshot(original.snapshot));
          if (!await this.journal.releaseExact(original, next, proof.release, current, () => {
            for (const changed of next.snapshot.uploadState.entries) {
              const live = session.editor.uploadState.entries.find(e => e.selection_id === changed.selection_id);
              if (proof.release.includes(live.bytes_ref)) { live.bytes_ref = null; live.bytes_state = 'released'; live.version = changed.version; }
            }
            session.editor.uploadState.revision = next.snapshot.uploadState.revision;
          })) return false;
          row = next;
        }
        projected = proof.projected;
        if (!projected) return false;
      }
      if (!row || !same(meaningfulSnapshot(session.snapshot()), meaningfulSnapshot(row.snapshot)) ||
          !await this.confirm(projected ?? row, session.editor.context, read)) return false;
      const current = () => !this.stopped() && !session.replyClearUndo && same(pair(session.authority), pair(this.runtime.current)) && same(meaningfulSnapshot(session.snapshot()), meaningfulSnapshot(row.snapshot));
      const removed = await this.journal.removeExact(session.editor.key, row.stamp, current, () => {
        if (current()) session.acknowledgedSnapshot = meaningfulSnapshot(row.snapshot);
      });
      if (removed) this.changed(session.editor);
      return removed;
    } catch (error) { this.defer(session, error, undefined, attempt); return false; }
  }
  releasedRow(row, ids) {
    const next = copy(row); next.stamp = crypto.randomUUID();
    // Proven byte release changes no saved writing or refused submission.
    // Carry its exact choice forward with this bookkeeping-only stamp.
    if (next.reviewChoice?.stamp === row.stamp) next.reviewChoice.stamp = next.stamp;
    for (const e of next.snapshot.uploadState.entries) if (ids.includes(e.bytes_ref)) { e.bytes_ref = null; e.bytes_state = 'released'; e.version++; }
    next.snapshot.uploadState.revision++;
    return next;
  }
  candidates(session, page) { return this.enqueue(session.editor.key, () => this.check(session, page)); }
  async check(session, page, read = operation => this.read(operation, true), attempt = 0) {
    if (this.stopped() || session.registered?.() === false) return page;
    const retained = [];
    for (const row of page.items) {
      this.checking(session, row.id);
      if (this.paused() && row.availability === 'available') { retained.push(row); this.defer(session, this.deferred(), row, attempt); continue; }
      if (row.availability === 'available' && row.snapshot?.format === 2 && this.journal.retireImageCandidate) {
        try {
          const result = await this.journal.retireImageCandidate(session.editor.key, row, async captured => {
            const proof = await uploadProof(captured, session.editor.context, { api: this.api, read, authority: this.runtime.current });
            if (!proof) return null;
            const next = proof.release.length ? this.releasedRow(captured, proof.release) : captured;
            const retire = proof.projected && await this.confirm(proof.projected, session.editor.context, read);
            return { next, ids: proof.release, retire };
          });
          if (!result?.retired) retained.push(result?.row ? { ...result.row, availability: 'available' } : row);
        } catch (error) { retained.push(row); this.defer(session, error, row, attempt); }
        continue;
      }
      if (this.stopped() || session.registered?.() === false || row.availability !== 'available' || !row.snapshot || !eligible(row, session.editor.context)) { retained.push(row); continue; }
      try {
        const removed = await this.journal.retireAcknowledged(session.editor.key, row,
          captured => same(captured.snapshot, row.snapshot) && this.confirm(captured, session.editor.context, read));
        if (!removed) retained.push(row); else this.changed(session.editor);
      } catch (error) { retained.push(row); this.defer(session, error, row, attempt); }
    }
    return { ...page, items: retained };
  }
  async confirm(row, context, read = operation => this.read(operation, true)) {
    if (this.stopped() || context.instanceId !== this.bootstrap.instance_id || context.actor !== this.bootstrap.actor || !eligible(row, context)) return false;
    const s = row.snapshot, authority = pair(s.activeAuthority), note = context.kind === 'note';
    const visible = !note && ['message', 'topic'].includes(context.sourceRef.kind) && Number.isSafeInteger(s.draft.reply_through);
    const validBootstrap = b => !b?.error && b?.actor === context.actor && b.instance_id === context.instanceId &&
      same(pair(b.authority), authority) && same(pair(this.runtime.current), authority);
    const first = await read(options => this.api.bootstrap(options));
    if (!validBootstrap(first)) return false;
    const state = await read(options => this.api.view('editor_state', { source_ref: s.sourceRef, topic_id: context.topicId ?? null, limit: 1 }, options));
    const remote = note ? state?.note : state?.draft;
    const expected = { ...writing(s.draft, note), source_ref: s.sourceRef, id: s.draft.id, revision: s.draft.revision,
      ...(note ? {} : { generation: s.draft.generation }) };
    if (state?.error || state?.instance_id !== context.instanceId || !same(state.source_ref, s.sourceRef) ||
        !same(state.destination, { topic_id: context.topicId ?? null }) || state.source_available !== true ||
        !note && state.destination_available !== true || !remote || !same(withoutCaret(remote), withoutCaret(expected)) ||
        visible && state.submissions?.reply_through !== s.draft.reply_through) return false;
    if (note && s.submissions.length) return false;
    const operations = new Map(), submissions = new Map(); let reads = 0;
    const exact = async (name, id) => {
      if (reads && reads % 10 === 0) await this.yieldBatch();
      if (this.stopped()) throw Error('Cleanup stopped.');
      ++reads;
      return read(options => this.api.view(name, name === 'operation' ? { operation_id: id } : { submission_id: id }, options));
    };
    for (const entry of s.attempts) {
      const e = entry.envelope, r = entry.receipt;
      if (!e?.operation_id || operations.has(e.operation_id) || e.instance_id !== context.instanceId || e.v !== 1 ||
          !r?.recorded || r.status !== 'committed' || r.error || r.instance_id !== context.instanceId ||
          r.operation_id !== e.operation_id || r.kind !== e.kind) return false;
      if (entry.ticket) {
        const ticket = entry.ticket, kind = note ? 'note.save' : 'draft.save';
        if (!recognizedDraft(ticket.draft, note)) return false;
        const envelope = { v: 1, instance_id: context.instanceId, operation_id: ticket.operationId, kind,
          target: note ? { note_id: ticket.draft.id } : { draft_id: ticket.draft.id },
          expected: { [note ? 'note_revision' : 'draft_revision']: ticket.draft.revision, authority },
          args: { source_ref: ticket.sourceRef, ...writing(ticket.draft, note),
            ...(note ? {} : { topic_id: context.topicId, generation: ticket.draft.generation }) } };
        if (!note && ticket.draft.revision === 0 && Number.isSafeInteger(ticket.draft.reply_through) &&
            Object.hasOwn(e.expected, 'reply_through')) envelope.expected.reply_through = ticket.draft.reply_through;
        // Concurrent saves can advance by more than one revision. Verify
        // the exact receipt below and the final slot against editor_state.
        const revision = r.result?.[note ? 'note_revision' : 'draft_revision'];
        if (!Number.isSafeInteger(revision) || revision <= ticket.draft.revision) return false;
        const first = ticket.draft.revision === 0;
        const result = note ? { note_id: first ? s.draft.id : ticket.draft.id, note_revision: revision }
          : { draft_id: first ? s.draft.id : ticket.draft.id, draft_revision: revision,
            generation: first && ticket.draft.id !== s.draft.id ? r.result.generation : ticket.draft.generation };
        if (ticket.key !== s.key || !same(ticket.sourceRef, s.sourceRef) || !same(e, envelope) || !same(r.result, result)) return false;
      } else if (e.kind === 'submission.keep_discarded_reply') {
        if (!visible || !e.operation_id.startsWith(`discarded:${r.result?.submission_id}:`) ||
            e.args.submission_id !== r.result?.submission_id || !same(e.args.writing?.source_ref, s.sourceRef) ||
            !Number.isSafeInteger(e.expected.reply_through) || e.expected.reply_through >= s.draft.reply_through) return false;
      } else if (!s.submissions.some(item => entry.submissionId === item.id &&
          (e.operation_id === item.prepareOperationId || e.operation_id === item.sendOperationId))) return false;
      const actual = await exact('operation', e.operation_id);
      if (!same(actual, r)) return false;
      operations.set(e.operation_id, entry);
    }
    for (const item of s.submissions) {
      if (!recognizedDraft(item.snapshot)) return false;
      if (submissions.has(item.id) || !same(item.sourceRef, s.sourceRef) || item.topicId !== context.topicId) return false;
      const prepare = operations.get(item.prepareOperationId), send = operations.get(item.sendOperationId);
      const expected = { draft_revision: item.snapshot.revision, authority };
      const visibleItem = Number.isSafeInteger(item.snapshot.reply_through);
      if (typeof item.replyArchiveConfirmed === 'boolean') expected.reply_archive_confirmed = item.replyArchiveConfirmed;
      const prepareEnvelope = { v: 1, instance_id: context.instanceId, operation_id: item.prepareOperationId, kind: 'submission.prepare',
        target: { topic_id: context.topicId }, expected,
        args: { draft_id: item.snapshot.id, submission_id: item.id, send_operation_id: item.sendOperationId } };
      if (item.design) prepareEnvelope.args.design = item.design;
      if (item.agentPageAddressee) prepareEnvelope.args.agent_page_addressee = item.agentPageAddressee;
      if (item.whisperAddressee) prepareEnvelope.args.whisper_addressee = item.whisperAddressee;
      if (visibleItem) {
        expected.reply_through = item.snapshot.reply_through;
        if (Number.isSafeInteger(item.replyEditCommit)) expected.reply_edit_commit = item.replyEditCommit;
        prepareEnvelope.args.visible_reply = { source_ref: item.sourceRef, ...writing(item.snapshot) };
      } else if (prepare?.envelope.args.saved_reply) {
        prepareEnvelope.args.saved_reply = { source_ref: item.sourceRef, ...writing(item.snapshot), generation: item.snapshot.generation };
      }
      const sendEnvelope = { v: 1, instance_id: context.instanceId, operation_id: item.sendOperationId,
        kind: 'message.send', target: { topic_id: context.topicId },
        expected: { authority }, args: { submission_id: item.id } };
      const preparation = item.prepareReceipt?.result;
      const visibleDossier = visibleItem && context.sourceRef.kind === 'topic';
      if (!prepare || !send || !same(prepare.envelope, prepareEnvelope) || !same(send.envelope, sendEnvelope) ||
          !same(prepare.receipt, item.prepareReceipt) || !same(send.receipt, item.receipt) ||
          preparation?.submission_id !== item.id || preparation.send_operation_id !== item.sendOperationId ||
          (visibleItem ? !visible || preparation.next_draft?.reply_through !== preparation.seq ||
            preparation.seq <= item.snapshot.reply_through || typeof preparation.draft_generation !== 'string'
            : preparation.draft_id !== item.snapshot.id || !Number.isSafeInteger(preparation.draft_revision) ||
              preparation.draft_revision < item.snapshot.revision) ||
          preparation.next_draft?.id !== preparation.draft_id ||
          preparation.next_draft.revision !== preparation.draft_revision + (visibleDossier ? 0 : 1) ||
          typeof preparation.next_draft.generation !== 'string' || item.receipt.result?.submission_id !== item.id) return false;
      const detail = await exact('submission', item.id);
      const expectedDetail = { ...writing(item.snapshot), source_ref: item.sourceRef, id: item.id, topic_id: item.topicId,
        ...(item.design ? { design: item.design } : {}),
        draft_id: preparation.draft_id, draft_revision: preparation.draft_revision,
        draft_generation: visibleItem ? preparation.draft_generation : item.snapshot.generation,
        prepare_operation_id: item.prepareOperationId, send_operation_id: item.sendOperationId, authority,
        instance_id: context.instanceId, send_receipt: item.receipt };
      if (!same(detail, expectedDetail)) return false;
      submissions.set(item.id, item);
    }
    // A locally allocated empty B is acknowledged only by its exact preparation
    // receipt, or a later exact save. Equality of version counters is not proof.
    if (s.attempts.length && !s.attempts.some(({ ticket, receipt }) => ticket && ticket.localVersion === s.ackVersion &&
        receipt.result?.[note ? 'note_id' : 'draft_id'] === s.draft.id && (note || receipt.result.generation === s.draft.generation) &&
        receipt.result?.[note ? 'note_revision' : 'draft_revision'] === s.draft.revision &&
        same(withoutCaret(writing(ticket.draft, note)), withoutCaret(writing(s.draft, note)))) &&
        !s.submissions.some(item => same(item.receipt.result.next_draft ?? item.prepareReceipt.result.next_draft,
          { id: s.draft.id, revision: s.draft.revision, generation: s.draft.generation,
            ...(visible ? { reply_through: s.draft.reply_through } : {}) }) &&
          same(withoutCaret(writing(s.draft)), { body: '', attachments: [], quotes: [], addressees: [] }))) return false;
    const last = await read(options => this.api.bootstrap(options));
    return !this.stopped() && validBootstrap(last) && same(pair(first.authority), pair(last.authority));
  }
}

export function foregroundRead(cleanup, operation, current) {
  return repeatBusyRead(async () => {
    const foreground = cleanup.foreground();
    try { return await foreground.read(operation); }
    finally { foreground.release(); }
  }, current);
}
