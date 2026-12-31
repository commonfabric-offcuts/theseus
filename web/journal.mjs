import { timingCall } from './action-timing.mjs';
import { isBusy } from './api.mjs';
import { editorKey as keyFor, holdsWriting } from './editor.mjs';
import { ownsBytes, readableUploads } from './upload-state.mjs';
import { WaitingWrites } from './waiting-writes.mjs';
const containsBytes = (value, seen = new Set()) => {
  if (value instanceof Blob || value instanceof ArrayBuffer || ArrayBuffer.isView(value)) return true;
  if (!value || typeof value !== 'object' || seen.has(value)) return false;
  seen.add(value);
  return (value instanceof Map ? [...value.keys(), ...value.values()] : value instanceof Set ? [...value] : Object.values(value)).some(v => containsBytes(v, seen));
};

// A committed preparation can already have cleared the server draft. Between
// that durable receipt and the first dispatch there is no send attempt yet.
// After an unrecorded busy answer the same reservation is still undelivered.
function undeliveredReply({ context, attempts }, item) {
  const receipt = item.prepareReceipt;
  if (!item.preparationConfirmed || item.receipt || !item.prepareOperationId ||
      item.topicId !== context.topicId || item.sourceRef?.kind !== context.sourceRef.kind ||
      item.sourceRef.id !== context.sourceRef.id || receipt?.recorded !== true ||
      receipt.instance_id !== context.instanceId || receipt.kind !== 'submission.prepare' ||
      receipt.operation_id !== item.prepareOperationId || receipt.status !== 'committed' ||
      receipt.result?.submission_id !== item.id || receipt.result.send_operation_id !== item.sendOperationId) return false;
  const send = attempts.find(entry => entry?.envelope?.operation_id === item.sendOperationId ||
    entry?.submissionId === item.id && entry.envelope?.kind === 'message.send');
  if (!send) return true;
  return send.submissionId === item.id && !send.detached && !send.receipt && send.dispatched === false &&
    send.envelope.kind === 'message.send' && send.envelope.operation_id === item.sendOperationId && isBusy(send.error);
}

export function interruptedReply(saved) {
  if (saved.context.kind !== 'reply' || saved.authorityRecovery || !Array.isArray(saved.submissions) ||
      (saved.format === 2 && !readableUploads(saved))) return false;
  return saved.submissions.some(item => {
    if (!item || item.detached || !item.id) return false;
    if (item.status === 'refused') return item.receipt?.error?.code === 'SEND_NOT_RECEIVED' &&
      (item.waitingForBox || item.restoredWriting && item.restoredVersion === saved.localVersion && holdsWriting(saved.draft));
    const preparing = item.status === 'preparing';
    if (!preparing && item.status !== 'prepared') return false;
    const operation = preparing ? item.prepareOperationId : item.sendOperationId;
    if (!operation || !Array.isArray(saved.attempts)) return false;
    if (!preparing && undeliveredReply(saved, item)) return true;
    return saved.attempts.some(entry =>
      entry?.submissionId === item.id && !entry.detached && entry.dispatched && !entry.receipt &&
      entry.envelope?.operation_id === operation && entry.envelope.kind === (preparing ? 'submission.prepare' : 'message.send'));
  });
}

// Unacknowledged browser work, never a replacement for AIM's canonical store.
export class RecoveryJournal {
  constructor(backend, writerId) {
    if (!writerId) throw new Error('Recovery needs a tab identity.');
    this.backend = backend;
    this.writerId = writerId;
    this.queues = new Map();
    this.waitingWrites = new WaitingWrites();
  }
  id(editorKey) { return JSON.stringify([editorKey, this.writerId]); }
  row(snapshot) {
    return { id: this.id(snapshot.key), editorKey: snapshot.key, writerId: this.writerId,
      scope: JSON.stringify([snapshot.context.instanceId, snapshot.context.actor]), active: 1,
      stamp: crypto.randomUUID(), saved_ms: Date.now(), snapshot: structuredClone(snapshot) };
  }
  enqueue(editorKey, task, timing) {
    timingCall(timing, 'mark', 'journal_queue');
    const admitted = timingCall(timing, 'span', 'journal_queue');
    const previous = this.queues.get(editorKey) ?? Promise.resolve();
    const next = previous.catch(() => {}).then(() => { admitted?.(); return task(); });
    this.queues.set(editorKey, next);
    next.then(() => { if (this.queues.get(editorKey) === next) this.queues.delete(editorKey); }, () => { if (this.queues.get(editorKey) === next) this.queues.delete(editorKey); });
    return next;
  }
  save(snapshot, alreadyAcknowledged = () => false, timing, replaceable, guard) {
    const row = this.row(snapshot);
    return this.queueWrite(snapshot.key, async () => {
      if (guard && !guard()) throw Error('This editor was replaced.');
      if (alreadyAcknowledged()) return null;
      await this.put(row, guard, timing, replaceable);
      return row.stamp;
    }, timing, replaceable, () => (!guard || guard()) && !alreadyAcknowledged() && row);
  }
  saveLatest(key, snapshot, guard = () => true, acknowledged = () => false, timing, replaceable) {
    return this.queueWrite(key, async () => {
      if (!guard()) throw Error('This image editor was replaced.');
      if (acknowledged()) return null;
      const row = this.row(snapshot());
      await this.put(row, guard, timing, replaceable); return row.stamp;
    }, timing, replaceable, () => guard() && !acknowledged() && this.row(snapshot()));
  }
  queueWrite(key, write, timing, replaceable, latest) {
    // A page can leave before the queue runs. Keep only the newest
    // replaceable edit, never an earlier draft behind a send or other barrier.
    const pending = this.backend.pendingWrites;
    if (replaceable) pending?.set(key, latest);
    else pending?.delete(key);
    return this.waitingWrites.push(this.queues.get(key), run => this.enqueue(key, run, timing), () => {
      if (pending?.get(key) === latest) pending.delete(key);
      return write();
    }, replaceable);
  }
  transition(key, snapshot, mutate, guard = () => true, timing) {
    return this.enqueue(key, async () => {
      if (!guard()) throw Error('This image editor was replaced.');
      mutate();
      const row = this.row(snapshot());
      await this.put(row, guard, timing); return row.stamp;
    }, timing);
  }
  async put(row, guard, timing, replaceable) {
    timingCall(timing, 'count', 'backend_puts');
    const done = timingCall(timing, 'span', 'journal_backend');
    try { return await this.backend.put(row, guard, timing, replaceable); } finally { done?.(); }
  }
  capture(key, snapshot, bytes, entry, guard) {
    return this.enqueue(key, async () => {
      if (!guard()) throw Error('This image selection no longer belongs to this editor.');
      entry.bytes_ref = bytes.id; entry.bytes_state = 'durable';
      try { await this.backend.capture(this.row(snapshot()), bytes, guard); }
      catch (error) { entry.bytes_ref = null; entry.bytes_state = 'memory-only'; throw error; }
    });
  }
  readBytes(key, id) { return this.enqueue(key, () => this.backend.readBytes(this.id(key), id)); }
  releaseBytes(key, snapshot, ids, guard = () => true, committed = () => {}) {
    return this.enqueue(key, async () => {
      if (!guard()) return false;
      const old = await this.backend.get(this.id(key));
      if (!old) return false;
      const next = this.row(snapshot());
      const released = await this.backend.releaseBytes(next, old.stamp, ids, guard);
      if (released) committed(next);
      return released;
    });
  }
  releaseExact(row, next, ids, guard, committed = () => {}) {
    return this.enqueue(row.editorKey, async () => {
      if (!guard()) return false;
      const released = await this.backend.releaseBytes(next, row.stamp, ids, guard);
      if (released) committed();
      return released;
    });
  }
  own(editorKey) { return this.enqueue(editorKey, () => this.backend.get(this.id(editorKey))); }
  candidates(editorKey, options) { return this.backend.forEditor(editorKey, options); }
  current(editorKey, ids) { return this.backend.currentCandidates(editorKey, ids); }
  async inspectCandidate(editorKey, candidate) {
    const row = this.backend.inspectCandidate ? await this.backend.inspectCandidate(editorKey, candidate) : await this.backend.get(candidate.id);
    if (!row || row.id !== candidate.id || row.stamp !== candidate.stamp || row.editorKey !== editorKey) throw Error('This saved copy changed. Review it again.');
    return row;
  }
  history(editorKey, options) { return this.backend.history(editorKey, options); }
  adopt(editorKey, candidate, guard = () => true, options) { return this.enqueue(editorKey, () => {
    if (!guard()) throw Error('The current writing changed. Review both versions again.');
    return this.backend.adopt(editorKey, candidate, guard, options);
  }); }
  removeExact(editorKey, stamp, current = () => true, retired = () => {}) {
    return this.enqueue(editorKey, async () => {
      if (!current()) return false;
      const removed = await this.backend.removeExact(this.id(editorKey), stamp);
      if (removed) retired();
      return removed;
    });
  }
  transferCover(source, cleared, destination, guard, choiceTarget) {
    return this.enqueue(source.editorKey, () => this.enqueue(destination.key, () => {
      if (!guard()) return false;
      return this.backend.transferCover(source, this.row(cleared), this.row(destination), guard, choiceTarget);
    }));
  }
  // A committed option already owns the writing. Retire the exact cover
  // snapshot and its retained bytes without creating a second reply draft.
  clearCover(source, cleared, guard) {
    return this.enqueue(source.editorKey, async () => {
      const next = this.row(cleared);
      return guard() && await this.backend.transferCover(source, next, null, guard) ? next.stamp : null;
    });
  }
  retireAcknowledged(editorKey, candidate, confirm) { return this.backend.retireAcknowledged(editorKey, candidate, confirm); }
  retireImageCandidate(editorKey, candidate, prove) { return this.backend.retireImageCandidate?.(editorKey, candidate, prove); }
  changeCandidateImages(editorKey, candidate, action) { return this.backend.changeCandidateImages(editorKey, candidate, action); }
  keepCandidate(editorKey, candidate, choice, guard) { return this.backend.keepCandidate(editorKey, candidate, choice, guard); }
  comparisonImages(editorKey, candidate) { return this.backend.comparisonImages?.(editorKey, candidate) ?? Promise.resolve({}); }
  close() { return this.backend.close?.(); }
}

export async function openJournal({ instanceId, actor, topicId = null, person = false, win = globalThis, timing = null } = {}) {
  if (!instanceId || !actor) throw Error('Recovery needs the confirmed instance and actor.');
  if (!navigator.locks?.request) throw Error('Recovery ownership is unavailable in this browser. Keep this page open.');
  const scope = JSON.stringify([instanceId, actor]);
  const personReturnKey = 'aim-next-recovery-person-return:' + scope;
  let returning = null;
  try { if (person) returning = win.sessionStorage.getItem(personReturnKey); } catch { /* Recovery versions still work. */ }
  // A switch can outlive the old document and more than one intervening
  // topic. Keep only a writer ID in this tab, scoped to the confirmed
  // account and the page that held the editors. Its Web Lock is mandatory.
  const switchKey = topicId && 'aim-next-return-writing:' + JSON.stringify([instanceId, actor, topicId]);
  let switched = null;
  try { if (switchKey) switched = win.sessionStorage.getItem(switchKey); } catch { /* optional until departure */ }
  // A topic-specific handoff may be newer than this tab's sign-in hint.
  if (/^[0-9a-f-]{36}$/.test(switched ?? '')) returning = switched;
  if (!/^[0-9a-f-]{36}$/.test(returning ?? '')) returning = null;
  let writerId = returning ?? crypto.randomUUID();
  const held = new Map(), leases = new Map(), releasing = new Map();
  let closed = false;
  const lockName = writer => 'aim-next-recovery-writer:' + JSON.stringify([instanceId, actor, writer]);
  // One lease per writer this document is taking or using for a cleanup. Its
  // users share it, and the last to leave releases it unless an adoption kept
  // it. A new take waits until this document's previous release of that
  // writer has completed, so it is never refused by its own lock.
  const share = writer => {
    let lease = leases.get(writer);
    if (!lease) {
      lease = { users: 0, kept: false, release: null, released: null };
      lease.end = (releasing.get(writer) ?? Promise.resolve()).then(() => new Promise((resolve, reject) => {
        lease.released = navigator.locks.request(lockName(writer), { mode: 'exclusive', ifAvailable: true }, granted => {
          if (!granted || closed) { resolve(null); return; }
          const lifetime = new Promise(release => { lease.release = release; });
          resolve(lease.release); return lifetime;
        });
        lease.released.catch(reject);
      }));
      leases.set(writer, lease);
    }
    lease.users++;
    return lease;
  };
  const leave = (writer, lease) => {
    if (--lease.users) return;
    leases.delete(writer);
    if (lease.kept || !lease.release) return;
    const done = lease.released.then(() => {}, () => {});
    releasing.set(writer, done);
    done.then(() => { if (releasing.get(writer) === done) releasing.delete(writer); });
    lease.release();
  };
  // Take this writer's lock and hold it until the journal closes.
  const lock = async writer => {
    if (closed) throw Error('Recovery storage is closed.');
    if (held.has(writer)) return true;
    const lease = share(writer);
    try {
      const end = await lease.end;
      if (!end || closed) return false;
      lease.kept = true; held.set(writer, end); return true;
    } finally { leave(writer, lease); }
  };
  // Hold another writer's lock only while run() works on its rows, so a
  // cleanup that is declined or fails never leaves that writer looking open
  // in another tab.
  const borrow = async (writer, run) => {
    if (closed) throw Error('Recovery storage is closed.');
    if (held.has(writer)) return run(true);
    const lease = share(writer);
    try { return await run(Boolean(await lease.end)); }
    finally { leave(writer, lease); }
  };
  const holds = writer => held.has(writer) || leases.has(writer);
  // Whether no document holds this writer now. It takes no lock, so probes of
  // one writer, in this tab or another, never see each other as its holder.
  const free = async writer => {
    if (closed) throw Error('Recovery storage is closed.');
    if (held.has(writer)) return true;
    const lease = leases.get(writer);
    if (lease && await lease.end) return true;
    await releasing.get(writer);
    const name = lockName(writer);
    return !(await navigator.locks.query()).held.some(lock => lock.name === name);
  };
  // Closing ends every lock this document holds, and every lease a cleanup
  // was granted. A write transaction made before close fails at its next
  // callback (see transact), so no write relies on a lock after close.
  const release = () => {
    closed = true;
    for (const end of held.values()) end();
    for (const lease of leases.values()) lease.release?.();
    held.clear();
  };
  let database;
  const pendingWrites = new Map();
  // A hidden page lets every lock go at once, from before it holds the first:
  // a page in the back/forward cache is not open to write, and another tab's
  // free() must not read its writer as held (item 67). Such a page reloads
  // when it is shown again (app.mjs), so nothing needs the locks back.
  const staged = new Set();
  // Submit the last text before the existing lock-release listener runs.
  // Capture also runs before application teardown can retire the editor.
  win.addEventListener?.('pagehide', () => {
    if (closed || !held.has(writerId)) return;
    for (const [key, latest] of pendingWrites) {
      try {
        const row = latest();
        if (valid(row, key) && row.writerId === writerId && typing(row)) {
          void journal.backend.put(row, undefined, undefined, true).catch(() => {});
        }
      } catch { /* Keep the previous durable copy if this editor is gone. */ }
    }
  }, { capture: true, once: true });
  win.addEventListener?.('pagehide', () => { database?.close(); release(); });
  const lockDone = timingCall(timing, 'span', 'journal_lock');
  try {
    if (returning && !await lock(writerId)) writerId = crypto.randomUUID();
    if (!await lock(writerId)) throw Error('This document could not acquire recovery ownership.');
  } finally { lockDone?.(); }
  const databaseDone = timingCall(timing, 'span', 'journal_database');
  try { database = await new Promise((resolve, reject) => {
    let failed = false;
    const request = indexedDB.open('aim-next-pending', 2);
    request.onupgradeneeded = () => {
      const store = request.result.objectStoreNames.contains('editors')
        ? request.transaction.objectStore('editors') : request.result.createObjectStore('editors', { keyPath: 'id' });
      if (!store.indexNames.contains('editorKey')) store.createIndex('editorKey', 'editorKey');
      if (!store.indexNames.contains('scope')) store.createIndex('scope', 'scope');
      store.createIndex('scopedActive', ['scope', 'editorKey', 'active', 'id']);
      // One schema upgrade retains v1 rows. Discovery below never scans the
      // origin: both current candidates and history use the scoped index.
      store.openCursor().onsuccess = event => {
        const cursor = event.target.result;
        if (cursor) { cursor.update({ ...cursor.value, active: cursor.value.superseded_by ? 0 : 1 }); cursor.continue(); }
      };
    };
    request.onsuccess = () => { if (failed) request.result.close(); else resolve(request.result); };
    request.onerror = () => { failed = true; reject(request.error); };
    request.onblocked = () => { failed = true; reject(new Error('Recovery storage is blocked by another tab.')); };
  }); } catch (error) { release(); throw error; }
  finally { databaseDone?.(); }
  database.onversionchange = () => { database.close(); release(); };
  // A previous identity is only a hint. No path reads, adopts, or writes its
  // rows without the same scope checks and lifetime ownership as discovery.
  const hintKey = 'aim-next-recovery-hint:' + scope;
  let previousWriter = null;
  try { previousWriter = win.sessionStorage.getItem(hintKey); win.sessionStorage.setItem(hintKey, writerId); } catch { /* hints are optional */ }

  const scopedKey = key => {
    let parts; try { parts = JSON.parse(key); } catch (error) { throw Error('Invalid recovery editor identity.', { cause: error }); }
    if (!Array.isArray(parts) || parts[0] !== instanceId || parts[1] !== actor) throw Error('Recovery editor belongs to a different actor or instance.');
    return key;
  };
  const valid = (row, key) => {
    try {
      return row?.scope === scope && !containsBytes(row) && row.editorKey === scopedKey(key) && [1, 2].includes(row.snapshot?.format) &&
        row.snapshot.key === key && row.snapshot.context.instanceId === instanceId && row.snapshot.context.actor === actor &&
        keyFor(row.snapshot.context) === key && ['reply', 'note'].includes(row.snapshot.context.kind) &&
        typeof row.writerId === 'string' && row.writerId.length > 0 && typeof row.stamp === 'string' &&
        row.id === JSON.stringify([key, row.writerId]);
    } catch { return false; }
  };
  const transact = (mode, operation, timing) => new Promise((resolve, reject) => {
    if (closed) { reject(Error('Recovery storage is closed.')); return; }
    const tx = database.transaction('editors', mode, mode === 'readwrite' ? { durability: 'strict' } : undefined);
    const store = tx.objectStore('editors');
    const transactionDone = timingCall(timing, 'span', 'journal_transaction');
    timingCall(timing, 'count', 'journal_transactions');
    let result, failure;
    tx.oncomplete = () => { transactionDone?.(); resolve(result ?? null); };
    tx.onerror = event => reject(failure ?? event?.target?.error ?? tx.error ?? new Error('Recovery storage failed.'));
    tx.onabort = () => reject(failure ?? tx.error ?? new Error('Recovery storage was interrupted.'));
    const fail = error => { failure = error; try { tx.abort(); } catch { reject(error); } };
    // Close ends every lock this document holds, so a write transaction made
    // before close must not write after it: its next callback fails it instead.
    const get = (id, action) => { store.get(id).onsuccess = event => {
      if (mode === 'readwrite' && closed) { fail(Error('Recovery storage is closed.')); return; }
      try { action(event.target.result); } catch (error) { fail(error); } }; };
    try {
      if (mode === 'readwrite' && tx.durability !== 'strict') throw Error('Strict recovery durability is unavailable. Keep this page open.');
      operation(store, value => { result = value; }, get, fail, tx);
    } catch (error) { fail(error); }
  });
  const page = async (key, active, { limit = 20, cursor = null } = {}) => {
    scopedKey(key);
    if (!Number.isInteger(limit) || limit < 1 || limit > 50 || (cursor !== null && typeof cursor !== 'string')) throw Error('Invalid recovery page.');
    const rows = await transact('readonly', (store, finish) => {
      const range = IDBKeyRange.bound([scope, key, active, cursor ?? ''], [scope, key, active, []], cursor !== null);
      store.index('scopedActive').getAll(range, limit + 1).onsuccess = event => finish(event.target.result);
    });
    const selected = rows.slice(0, limit), items = [];
    for (const row of selected) {
      const item = await listed(row, key, active);
      if (item) items.push(item);
    }
    return { items, nextCursor: rows.length > limit ? selected.at(-1).id : null };
  };
  // How a stored row is listed for an editor, or null when it is not listed.
  const listed = async (row, key, active) => {
    if (active === 1 && (row.superseded_by || row.writerId === writerId)) return null;
    if (!valid(row, key) || typeof row.snapshot.draft?.body !== 'string') {
      if (row.snapshot?.context && (row.snapshot.context.instanceId !== instanceId || row.snapshot.context.actor !== actor)) return null;
      return { id: row.id, editorKey: key, stamp: row.stamp, saved_ms: row.saved_ms, availability: 'unreadable', uploadPresent: row.snapshot?.format === 2 };
    }
    if (active === 0 || await free(row.writerId)) return { ...row, availability: 'available' };
    // Every current reply uses format 2, including a box with no files.
    const uploadPresent = row.snapshot.format === 2 &&
      (!readableUploads(row.snapshot) || row.snapshot.uploadState.entries.length > 0);
    return { id: row.id, editorKey: row.editorKey, writerId: row.writerId, stamp: row.stamp,
      saved_ms: row.saved_ms, availability: 'open-in-another-tab', uploadPresent };
  };
  const validBytes = (bytes, row) => {
    const size = bytes?.blob instanceof Blob ? bytes.blob.size : bytes?.data instanceof ArrayBuffer && bytes.blob === undefined ? bytes.data.byteLength : null;
    if (!bytes || row.active !== 1 || row.superseded_by || bytes.kind !== 'upload-bytes-v1' ||
        bytes.scope !== scope || bytes.editorKey !== row.editorKey || Object.hasOwn(bytes, 'active') ||
        bytes.id !== JSON.stringify([row.editorKey, 'upload-bytes', bytes.selection_id]) || size === null) return false;
    const owners = row.snapshot.uploadState?.entries?.filter(e => e.bytes_ref === bytes.id);
    if (owners?.length !== 1 || owners[0].selection_id !== bytes.selection_id) return false;
    const file = owners[0].file;
    return file && ['name', 'size', 'type', 'last_modified'].every(k => file[k] === bytes.metadata?.[k]) && size === file.size;
  };
  const decodedBytes = bytes => {
    if (bytes.blob instanceof Blob) return bytes;
    const { data, ...row } = bytes;
    return { ...row, blob: new Blob([data], { type: row.metadata.type }) };
  };
  // The shared box holds ordinary autosaves across tabs. Keep in-flight
  // publication and retained bytes in their existing writer-owned rows.
  // The box is outside the candidate indexes, so it never becomes history.
  const boxId = key => JSON.stringify([scopedKey(key), 'unsaved']);
  const plain = s => s.activeAuthority && !s.authorityRecovery && !s.conflict &&
    (s.format === 1 || readableUploads(s) && !s.uploadState.entries.length) &&
    Array.isArray(s.submissions) && s.submissions.every(item => item?.status === 'confirmed' && !item.detached) &&
    Array.isArray(s.attempts) && s.attempts.every(entry => entry && !entry.detached && (entry.receipt?.status === 'committed' ||
      entry.ticket && !entry.receipt && ['draft.save', 'note.save'].includes(entry.envelope?.kind)));
  // One unsaved value per live editor. Two tabs may both be offline.
  // Only replace this writer's entry, never another tab's outstanding
  // operation. An acknowledgement removes just the entry it settled.
  const otherWriters = (box, owner) => (box?.pending ?? []).filter(row => row.writerId !== owner);
  const clearOwnBox = (store, get, key) => {
    const id = boxId(key);
    clearTyping(store, key);
    get(id, box => {
      if (!box) return;
      const pending = otherWriters(box, writerId);
      if (pending.length === box.pending.length) return;
      if (pending.length || box.retiredStamps?.length) store.put({ ...box, pending });
      else store.delete(id);
    });
  };
  // Commit typing while the writer still owns its lock. A closing page
  // cannot rely on a read callback to merge the last keystroke into the
  // shared box. Only this writer touches its slot until the lock is free.
  // Like the box, it has no active/scope fields in the recovery catalogue.
  const typingId = (key, owner) => JSON.stringify([key, 'typing', owner]);
  const hasTyping = key => returning === writerId || staged.has(key);
  const clearTyping = (store, key) => {
    if (hasTyping(key)) store.delete(typingId(key, writerId));
  };
  const typing = ({ snapshot: s }) => s.context.kind === 'reply' &&
    ['message', 'topic'].includes(s.context.sourceRef?.kind) && plain(s) && s.localVersion > s.ackVersion &&
    typeof s.draft?.body === 'string' && !s.draft.attachments?.length;
  const typingRow = (slot, key) => {
    const row = slot?.row;
    if (valid(row, key) && slot.editorKey === key && slot.id === typingId(key, row.writerId) &&
        row.active === 1 && !row.superseded_by && typing(row)) return row;
  };
  const trim = row => {
    // Only an unconfirmed save needs its original operation id on reload.
    row.snapshot.attempts = row.snapshot.attempts.filter(entry => !entry.receipt);
    row.snapshot.submissions = [];
  };
  const journal = new RecoveryJournal({
    pendingWrites,
    put: (row, guard = () => true, timing, replaceable) => transact('readwrite', (store, _finish, get, _fail, tx) => {
      if (!valid(row, row.editorKey) || row.writerId !== writerId || !held.has(writerId)) throw Error('Recovery write identity does not match this document.');
      if (replaceable && typing(row)) {
        trim(row);
        if (!guard()) throw Error('This editor was replaced before its recovery write.');
        timingCall(timing, 'count', 'journal_writes');
        const putDone = timingCall(timing, 'span', 'journal_put');
        const saved = store.put({ id: typingId(row.editorKey, writerId), editorKey: row.editorKey, row });
        if (saved && putDone) saved.onsuccess = () => putDone();
        staged.add(row.editorKey);
        tx.commit?.();
        return;
      }
      get(row.id, existing => {
        if (existing && (!valid(existing, row.editorKey) || existing.superseded_by)) throw Error('Existing recovery ownership does not match this document.');
        if (!guard()) throw Error('This editor was replaced before its recovery write.');
        timingCall(timing, 'count', 'journal_writes');
        const putDone = timingCall(timing, 'span', 'journal_put');
        let request;
        if (plain(row.snapshot) && row.snapshot.localVersion > row.snapshot.ackVersion) {
          trim(row);
          const id = boxId(row.editorKey);
          get(id, box => {
            if (!guard()) throw Error('The editor changed while keeping this text.');
            clearTyping(store, row.editorKey);
            const saved = store.put({ ...box, id, pending: [row, ...otherWriters(box, writerId)] });
            if (saved && putDone) saved.onsuccess = () => putDone();
            if (existing) store.delete(row.id);
          });
        } else {
          clearOwnBox(store, get, row.editorKey);
          request = store.put(row);
        }
        if (request && putDone) request.onsuccess = () => putDone();
      });
    }, timing),
    get: id => transact('readonly', (_store, finish, get) => {
      const [key, writer] = JSON.parse(id); scopedKey(key);
      get(id, row => {
        if (row && (!valid(row, key) || writer !== writerId || row.superseded_by)) throw Error('Recovery identity does not match this document.');
        // Topic switches can hand this page its former writer. Never hide
        // retained files or an interrupted publication behind plain typing.
        if (row && (!hasTyping(key) || !plain(row.snapshot))) return finish(row);
        get(boxId(key), box => {
          const pending = box?.pending.find(item => item.writerId === writerId);
          const old = row ?? (valid(pending, key) ? pending : null);
          if (!hasTyping(key)) return finish(old);
          get(typingId(key, writerId), slot => {
            const final = typingRow(slot, key);
            finish(final && !box?.retiredStamps?.includes(final.stamp) ? final : old);
          });
        });
      });
    }),
    forEditor: (key, options) => page(key, 1, options),
    // The active candidates among these IDs, listed as a page lists them now.
    // A copy another document recovered is listed where it moved.
    currentCandidates: async (key, ids) => {
      scopedKey(key);
      if (!Array.isArray(ids) || ids.some(id => typeof id !== 'string')) throw Error('Invalid recovery IDs.');
      const rows = await transact('readonly', (store, finish) => {
        const found = [], seen = new Set();
        let left = 0;
        const read = id => {
          if (seen.has(id)) return;
          seen.add(id); left++;
          store.get(id).onsuccess = event => {
            const row = event.target.result;
            if (row?.scope === scope && row.editorKey === key && row.active === 0 && row.superseded_by) read(JSON.stringify([key, row.superseded_by]));
            else found.push(row);
            if (!--left) finish(found);
          };
        };
        for (const id of ids) read(id);
        if (!left) finish(found);
      });
      const items = [];
      for (const row of rows) {
        if (!row || row.scope !== scope || row.editorKey !== key || row.active !== 1) continue;
        const item = await listed(row, key, 1);
        if (item) items.push(item);
      }
      return items;
    },
    inspectCandidate: async (key, candidate) => {
      scopedKey(key);
      const row = await transact('readonly', (_store, finish, get) => get(candidate.id, finish));
      if (!row || row.scope !== scope || row.editorKey !== key || row.stamp !== candidate.stamp || row.active !== 1 || row.superseded_by ||
          row.id !== JSON.stringify([key, row.writerId]) || !await free(row.writerId)) throw Error('This saved copy changed or is open in another tab. Review it again.');
      return row;
    },
    history: (key, options) => page(key, 0, options),
    capture: async (row, bytes, guard) => {
      // Serialize outside the transaction. WebKit can reject both File and
      // Blob backing when IDB stores them; buffers retain the same exact bytes.
      const data = await bytes.blob.arrayBuffer();
      const { blob, ...metadata } = bytes;
      return transact('readwrite', (store, _finish, get) => {
        if (!valid(row, row.editorKey) || row.writerId !== writerId || !held.has(writerId) || !guard()) throw Error('Image capture ownership changed.');
        get(row.id, existing => {
          if (existing && (!valid(existing, row.editorKey) || existing.superseded_by)) throw Error('Image capture ownership changed.');
          get(bytes.id, previous => {
            if (previous || !validBytes(bytes, row) || !guard()) throw Error('Image bytes cannot be replaced.');
            clearOwnBox(store, get, row.editorKey);
            store.put({ ...metadata, data }); store.put(row);
          });
        });
      });
    },
    readBytes: (id, bytesId) => transact('readonly', (_store, finish, get) => get(id, row => {
      if (!row || !valid(row, row.editorKey) || row.writerId !== writerId || !held.has(writerId) || row.superseded_by) throw Error('Image recovery ownership changed.');
      get(bytesId, bytes => { if (!validBytes(bytes, row)) throw Error('The retained image bytes are unavailable.'); finish(decodedBytes(bytes)); });
    })),
    releaseBytes: (next, stamp, ids, guard) => transact('readwrite', (store, finish, get) => get(next.id, row => {
      if (!valid(row, next.editorKey) || row.stamp !== stamp || row.writerId !== writerId || !held.has(writerId) || row.superseded_by || !guard()) { finish(false); return; }
      let remaining = ids.length;
      if (!remaining) { finish(false); return; }
      for (const id of ids) get(id, bytes => {
        if (!validBytes(bytes, row) || !guard() || next.snapshot.uploadState?.entries.some(e => e.bytes_ref === id)) throw Error('Image release ownership changed.');
        store.delete(id);
        if (!--remaining) { store.put(next); finish(true); }
      });
    })),
    transferCover: (source, cleared, destination, guard, choiceTarget) => transact('readwrite', (store, finish, get) => {
      scopedKey(source.editorKey);
      const left = source.snapshot.context;
      if (left.sourceRef.kind !== 'cover' || source.id !== cleared.id || source.writerId !== writerId ||
          !valid(cleared, source.editorKey) || holdsWriting(cleared.snapshot.draft) || cleared.snapshot.format !== 1)
        throw Error('The cover draft changed. Review it again.');
      if (destination !== null) {
        scopedKey(destination.editorKey);
        const right = destination.snapshot.context;
        const target = choiceTarget?.rootId === left.sourceRef.id ? choiceTarget.askId : left.sourceRef.id;
        if (right.sourceRef.kind !== 'message' || target !== right.sourceRef.id || left.topicId !== right.topicId ||
            destination.writerId !== writerId || !valid(destination, destination.editorKey))
          throw Error('The cover and reply do not share the expected writing destination.');
      }
      get(source.id, current => {
        if (!valid(current, source.editorKey) || current.stamp !== source.stamp ||
            current.active !== 1 || current.superseded_by || !held.has(writerId) || !guard()) { finish(false); return; }
        const replace = previous => {
          if (previous && (!valid(previous, destination.editorKey) || previous.superseded_by)) { finish(false); return; }
          const refs = current.snapshot.uploadState?.entries.map(file => file.bytes_ref).filter(Boolean) ?? [];
          const move = () => {
            if (!guard()) { finish(false); return; }
            for (const ref of refs) store.delete(ref);
            store.put(cleared);
            if (destination) store.put(destination);
            finish(true);
          };
          if (!refs.length) { move(); return; }
          let pending = refs.length;
          for (const ref of refs) get(ref, bytes => {
            if (!validBytes(bytes, current)) throw Error('The selected file bytes could not be retired.');
            if (!--pending) move();
          });
        };
        if (destination) get(destination.id, replace);
        else replace();
      });
    }),
    adopt: async (key, { id, stamp }, guard = () => true, { replaceEmpty = null } = {}) => {
      scopedKey(key);
      const source = await transact('readonly', (_store, finish, get) => get(id, finish));
      if (!valid(source, key) || (source.snapshot.format === 2 && !readableUploads(source.snapshot)) || source.stamp !== stamp || source.superseded_by || source.writerId === writerId || !guard()) throw Error('This recovery version changed. Review it again.');
      if (!await lock(source.writerId)) throw Error('Open in another tab. Close that tab before retrying recovery.');
      return transact('readwrite', (store, finish, get) => get(id, current => {
        if (!valid(current, key) || current.stamp !== stamp || current.superseded_by || current.writerId !== source.writerId) throw Error('This recovery version changed. Review it again.');
        const ownId = JSON.stringify([key, writerId]);
        get(ownId, target => {
          // A cover can explicitly replace its exact saved clear. The clear
          // and chosen copy move in one transaction, even if the choice went stale.
          const emptyCover = replaceEmpty !== null && valid(target, key) && target.active === 1 &&
            !target.superseded_by && target.id === ownId && target.stamp === replaceEmpty &&
            target.snapshot.format === 1 && target.snapshot.context.sourceRef.kind === 'cover' &&
            target.snapshot.draft && !holdsWriting(target.snapshot.draft) &&
            !target.snapshot.submissions?.length && !target.snapshot.attempts?.length;
          if ((target || replaceEmpty !== null) && !emptyCover || !guard())
            throw Error('This document already has writing. Keep both versions for now.');
          const adopted = { ...current, id: ownId, writerId, stamp: crypto.randomUUID(), active: 1 };
          const history = structuredClone(current);
          for (const entry of history.snapshot.uploadState?.entries ?? []) {
            if (entry.bytes_ref) { entry.bytes_ref = null; entry.bytes_state = 'moved'; entry.moved_to = ownId; }
          }
          store.put(adopted);
          store.put({ ...history, stamp: crypto.randomUUID(), active: 0, superseded_by: writerId });
          finish(adopted);
        });
      }));
    },
    removeExact: (id, stamp) => transact('readwrite', (store, finish, get) => {
      const [key, writer] = JSON.parse(id); scopedKey(key);
      get(id, row => {
        if (writer === writerId && held.has(writerId) && valid(row, key) && row.active === 1 && !row.superseded_by && row.stamp === stamp && !ownsBytes(row.snapshot)) { store.delete(id); finish(true); }
        else finish(false);
      });
    }),
    retireAcknowledged: async (key, candidate, confirm) => {
      scopedKey(key);
      const matches = row => valid(row, key) && row.active === 1 && !row.superseded_by && row.writerId !== writerId &&
        row.writerId === candidate.writerId && row.id === candidate.id && row.stamp === candidate.stamp;
      const source = await transact('readonly', (_store, finish, get) => get(candidate.id, finish));
      if (!matches(source)) return false;
      return borrow(source.writerId, async owned => {
        if (!owned) return false;
        const captured = await transact('readonly', (_store, finish, get) => get(candidate.id, finish));
        if (!matches(captured) || !await confirm(structuredClone(captured))) return false;
        return transact('readwrite', (store, finish, get) => get(candidate.id, current => {
          if (matches(current) && holds(current.writerId) && !ownsBytes(current.snapshot)) { store.delete(current.id); finish(true); }
          else finish(false);
        }));
      });
    },
    retireImageCandidate: async (key, candidate, prove) => {
      scopedKey(key);
      const matches = row => valid(row, key) && row.snapshot.format === 2 && row.active === 1 && !row.superseded_by &&
        row.writerId !== writerId && row.writerId === candidate.writerId && row.id === candidate.id && row.stamp === candidate.stamp;
      const source = await transact('readonly', (_store, finish, get) => get(candidate.id, finish));
      if (!matches(source)) return null;
      return borrow(source.writerId, async owned => {
      if (!owned) return null;
      const captured = await transact('readonly', (_store, finish, get) => get(candidate.id, finish));
      if (!matches(captured)) return null;
      const proof = await prove(structuredClone(captured));
      if (!proof) return null;
      return transact('readwrite', (store, finish, get) => get(candidate.id, current => {
        if (!matches(current) || !holds(current.writerId)) { finish(null); return; }
        const complete = () => {
          if (proof.retire && !ownsBytes(proof.next.snapshot)) { store.delete(current.id); finish({ retired: true }); }
          else { if (proof.ids.length) store.put(proof.next); finish({ row: proof.next }); }
        };
        let remaining = proof.ids.length;
        if (!remaining) { complete(); return; }
        for (const id of proof.ids) get(id, bytes => {
          if (!validBytes(bytes, current) || proof.next.snapshot.uploadState.entries.some(e => e.bytes_ref === id)) throw Error('Retained image ownership changed.');
          store.delete(id); if (!--remaining) complete();
        });
      }));
      });
    },
    comparisonImages: async (key, candidate) => {
      scopedKey(key);
      const matches = row => valid(row, key) && row.active === 1 && !row.superseded_by &&
        row.id === candidate.id && row.stamp === candidate.stamp && row.writerId !== writerId;
      const row = await transact('readonly', (_store, finish, get) => get(candidate.id, finish));
      if (!matches(row)) throw Error('This saved image copy changed.');
      return borrow(row.writerId, async owned => {
        if (!owned) throw Error('This image copy is open in another tab.');
        const hashes = {};
        for (const e of row.snapshot.uploadState?.entries ?? []) {
          if (!e.selected || e.owner.kind !== 'cycle' || e.file?.sha256 || e.ready_descriptor || e.retained_ref) continue;
          const bytes = await transact('readonly', (_store, finish, get) => get(candidate.id, current => {
            if (!matches(current) || !holds(current.writerId)) throw Error('This saved image copy changed.');
            get(e.bytes_ref, bytes => {
              if (!validBytes(bytes, current)) throw Error('The saved image bytes cannot be compared yet.');
              finish(decodedBytes(bytes));
            });
          }));
          if (bytes.blob.size !== e.file.size || ['name', 'size', 'type', 'last_modified'].some(k => bytes.metadata[k] !== e.file[k])) throw Error('The saved image bytes do not match this selection.');
          hashes[e.selection_id] = [...new Uint8Array(await crypto.subtle.digest('SHA-256', await bytes.blob.arrayBuffer()))].map(n => n.toString(16).padStart(2, '0')).join('');
        }
        const current = await transact('readonly', (_store, finish, get) => get(candidate.id, finish));
        if (!matches(current) || !holds(current.writerId)) throw Error('This saved image copy changed while comparing it.');
        return hashes;
      });
    },
    keepCandidate: async (key, candidate, choice, guard) => {
      scopedKey(key);
      if (choice.writerId !== writerId || !choice.cycle || !choice.authority?.authority_id || !choice.authority?.authority_epoch ||
          !choice.writing || !Array.isArray(choice.images) || containsBytes(choice)) throw Error('This writing cannot yet be compared.');
      const matches = row => valid(row, key) && row.active === 1 && !row.superseded_by &&
        row.id === candidate.id && row.stamp === candidate.stamp && row.writerId !== writerId;
      const row = await transact('readonly', (_store, finish, get) => get(candidate.id, finish));
      if (!matches(row) || !guard()) throw Error('This saved copy changed. Review it again.');
      return borrow(row.writerId, owned => {
        if (!owned) throw Error('This saved copy is open in another tab.');
        return transact('readwrite', (store, finish, get) => get(candidate.id, current => {
          if (!matches(current) || !holds(current.writerId) || !guard()) throw Error('This writing changed. Review it again.');
          const next = structuredClone(current); next.stamp = crypto.randomUUID();
          next.reviewChoice = { ...structuredClone(choice), stamp: next.stamp };
          store.put(next); finish(next);
        }));
      });
    },
    changeCandidateImages: async (key, candidate, action) => {
      scopedKey(key);
      const matches = row => valid(row, key) && readableUploads(row.snapshot) && row.active === 1 && !row.superseded_by &&
        row.id === candidate.id && row.stamp === candidate.stamp && row.writerId !== writerId;
      const row = await transact('readonly', (_store, finish, get) => get(candidate.id, finish));
      if (!matches(row)) throw Error('This saved copy changed or is open in another tab. Review it again.');
      return borrow(row.writerId, owned => {
      if (!owned) throw Error('This saved copy changed or is open in another tab. Review it again.');
      return transact('readwrite', (store, finish, get) => get(candidate.id, current => {
        if (!matches(current) || !holds(current.writerId)) throw Error('This saved copy changed. Review it again.');
        const next = structuredClone(current), state = next.snapshot.uploadState;
        next.stamp = crypto.randomUUID(); state.revision++;
        if (action.kind === 'remove') {
          const removed = new Set();
          for (const e of state.entries) if (e.selected && e.owner.kind === 'cycle') {
            if (e.association?.media_id ?? e.retained_ref?.id) removed.add(e.association?.media_id ?? e.retained_ref.id);
            e.selected = false; e.association = null; e.version++;
          }
          if (next.snapshot.draft.attachments.some(r => removed.has(r.id))) {
            next.snapshot.draft.attachments = next.snapshot.draft.attachments.filter(r => !removed.has(r.id)); next.snapshot.localVersion++;
          }
          store.put(next); finish(next);
        } else if (action.kind === 'discard') {
          const e = state.entries.find(e => e.selection_id === action.selectionId);
          if (!e || e.selected && e.owner.kind === 'cycle' || !e.bytes_ref) throw Error('Remove the saved image selection before discarding its retained file.');
          const id = e.bytes_ref;
          get(id, bytes => {
            if (!validBytes(bytes, current)) throw Error('The retained byte ownership could not be confirmed.');
            e.bytes_ref = null; e.bytes_state = 'released'; e.discarded = true; e.version++;
            store.delete(id); store.put(next); finish(next);
          });
        } else throw Error('Unknown saved-image action.');
      }));
      });
    },
    close: () => { database.close(); release(); },
  }, writerId);
  if (switchKey) {
    // Opening a topic need not open all its card replies. Leave the ID in
    // this tab so a later visit can still acquire the writer for those cards.
    journal.keepForTopicSwitch = () => {
      if (closed || !held.has(writerId)) throw Error('Writing recovery is no longer open.');
      win.sessionStorage.setItem(switchKey, writerId);
      if (win.sessionStorage.getItem(switchKey) !== writerId) throw Error('Writing recovery is unavailable.');
    };
  }
  journal.previousWriter = previousWriter;
  const reloadWriter = win.performance?.getEntriesByType?.('navigation')[0]?.type === 'reload' &&
    previousWriter !== writerId && /^[0-9a-f-]{36}$/.test(previousWriter ?? '') ? previousWriter : null;
  // Older clients kept even ordinary autosaves under the writer's ID.
  // A recorded private-save refusal settles only its own ticket. It says
  // nothing about a later edit or a request still awaiting its receipt.
  const unsaved = (row, key, initial) => {
    if (!valid(row, key) || row.writerId === writerId || row.active !== 1 || row.superseded_by ||
        !Number.isSafeInteger(row.saved_ms)) return null;
    const s = row.snapshot, draft = s.draft;
    if (!(s.localVersion > s.ackVersion) || typeof draft?.body !== 'string' || draft.attachments?.length ||
        !Array.isArray(s.attempts)) return null;
    if (initial && s.context.kind === 'reply') {
      if (Number.isSafeInteger(draft.reply_through) && Number.isSafeInteger(initial.reply_through) &&
          draft.reply_through !== initial.reply_through) return null;
      if (draft.revision > 0 && (draft.id !== initial.id || draft.generation !== initial.generation)) return null;
    }
    const kind = s.context.kind === 'note' ? 'note.save' : 'draft.save';
    const attempts = s.attempts.filter(entry => {
      const { ticket, envelope, receipt } = entry ?? {};
      return !(ticket?.key === key && !entry.detached && envelope?.kind === kind &&
        typeof ticket.operationId === 'string' && ticket.operationId === envelope.operation_id &&
        receipt?.recorded === true && receipt.instance_id === instanceId && receipt.kind === kind &&
        receipt.operation_id === ticket.operationId && receipt.status === 'rejected' &&
        receipt.error?.code === 'REVISION_CONFLICT');
    });
    const conflict = s.conflict;
    if (conflict) {
      const refused = attempts.length < s.attempts.length;
      if (conflict.error && conflict.error.code !== 'REVISION_CONFLICT') return null;
      if (!refused && !conflict.remote) return null;
    }
    const snapshot = { ...s, attempts, conflict: null };
    if (!plain(snapshot)) return null;
    return { ...snapshot, attempts: attempts.filter(entry => !entry.receipt), submissions: [] };
  };
  journal.resumeUnsaved = (key, initial) => journal.enqueue(scopedKey(key), async () => {
    const id = boxId(key);
    // Look up just this editor's writer IDs and typing slots. Never load
    // the file bytes under other three-part keys. The deferred recovery
    // catalogue can still be slow or unavailable without blocking typing.
    const candidates = await transact('readonly', (store, finish, get) => {
      const rows = [];
      const add = (row, legacy, slot = null) => {
        if (!unsaved(row, key, initial)) return;
        const { id, writerId, stamp, saved_ms } = row;
        rows.push({ id, writerId, stamp, saved_ms, legacy, slot });
      };
      get(id, box => {
        for (const row of box?.pending ?? []) add(row, false);
        store.index('editorKey').getAllKeys(key).onsuccess = event => {
          for (const address of event.target.result) {
            let parts;
            try { parts = JSON.parse(address); } catch { continue; }
            if (!Array.isArray(parts) || parts[0] !== key) continue;
            const slot = parts.length === 3 && parts[1] === 'typing';
            if (!slot && parts.length !== 2) continue;
            get(address, value => {
              const row = slot ? typingRow(value, key) : value;
              if (!box?.retiredStamps?.includes(row?.stamp)) add(row, true, slot ? address : null);
            });
          }
        };
      });
      finish(rows);
    });
    // Prefer this tab on reload. On fresh navigation take the newest
    // available writing. Recheck both ownership and stamp at transfer.
    const available = [];
    for (const candidate of candidates) if (await free(candidate.writerId)) available.push(candidate);
    available.sort((a, b) => b.saved_ms - a.saved_ms || Number(!!b.slot) - Number(!!a.slot));
    const saved = available.find(row => row.writerId === reloadWriter) ?? available[0];
    if (!saved) return null;
    const { legacy } = saved;
    return borrow(saved.writerId, granted => {
      if (!granted || !held.has(writerId)) return null;
      return transact('readwrite', (store, finish, get) => get(id, currentBox => {
        if (currentBox?.pending.some(row => row.writerId === writerId)) return;
        const take = current => {
          if (current?.stamp !== saved.stamp || current.id !== saved.id ||
              legacy && currentBox?.retiredStamps?.includes(current.stamp)) return;
          const snapshot = unsaved(current, key, initial);
          if (!snapshot) return;
          const resumed = { ...current, snapshot, id: journal.id(key), writerId, stamp: crypto.randomUUID() };
          // Supersede only the older, unowned entries we actually saw.
          // An active writer or a replacement stamp stays independent.
          const older = available.filter(row => row !== saved && row.saved_ms <= saved.saved_ms);
          const keep = entry => !older.some(row => !row.legacy && row.id === entry.id && row.stamp === entry.stamp);
          const pending = otherWriters(currentBox, saved.writerId).filter(keep);
          const next = { ...currentBox, id, pending: [resumed, ...pending] };
          // Indexed rows belong to their old clients. Remember their exact
          // stamps instead of deleting anything outside the borrowed lock.
          const retired = older.filter(row => row.legacy).map(row => row.stamp);
          if (retired.length) next.retiredStamps = [...new Set([...(currentBox?.retiredStamps ?? []), ...retired])];
          store.put(next);
          if (legacy) store.delete(saved.slot ?? saved.id);
          finish(resumed);
        };
        get(journal.id(key), own => {
          if (own) return;
          if (saved.slot) get(saved.slot, slot => take(typingRow(slot, key)));
          else if (legacy) get(saved.id, take);
          else take(currentBox?.pending.find(row => row.id === saved.id));
        });
      }));
    });
  });
  // Only an interrupted send from this tab can resume on reload. Hold both
  // Web Locks and move its original operation and receipt together.
  if (reloadWriter) {
    journal.resumeInterruptedSend = key => journal.enqueue(scopedKey(key), () => borrow(previousWriter, granted => {
      if (!granted || !held.has(writerId)) return null;
      const id = JSON.stringify([key, previousWriter]), own = journal.id(key);
      return transact('readwrite', (store, finish, get) => get(id, row => {
        if (!valid(row, key) || row.id !== id || row.active !== 1 || row.superseded_by) return;
        if (!interruptedReply(row.snapshot)) return;
        get(own, target => {
          if (target) return;
          const resumed = { ...row, id: own, writerId, stamp: crypto.randomUUID() };
          store.put(resumed);
          store.delete(id);
          finish(resumed);
        });
      }));
    }));
  }
  if (person) journal.keepForSignIn = () => {
    // Retain only this tab's writer ID, never any words or credentials.
    // Confirmed bootstrap and the original writer lock gate opening the rows.
    try { win.sessionStorage.setItem(personReturnKey, writerId); } catch { /* Recovery versions still work. */ }
  };
  return journal;
}
