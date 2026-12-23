import { interruptedReply } from './journal.mjs';
import { ownsBytes, readableUploads } from './upload-state.mjs';

export const changedCopy = 'This copy changed and was kept.';
export const copyId = row => JSON.stringify([row.id, row.stamp]);

export function readableCopy(row) {
  return row.availability === 'available' && row.snapshot?.context && row.stamp && (row.snapshot?.format === 1 || readableUploads(row.snapshot));
}

// A receipt check is read-only. It never resumes a send, adopts another tab's
// writing or edits its journal. Only the same operation in the same displayed
// version may use the answer. A recorded missing send is settled even though
// reload still offers its restored writing to the original tab.
export function pendingReplies(snapshot, receipts = new Map()) {
  const checks = [];
  for (const item of snapshot.submissions ?? []) {
    if (!interruptedReply({ ...snapshot, authorityRecovery: null, submissions: [item] })) continue;
    const preparing = item.status === 'preparing';
    const kind = preparing ? 'submission.prepare' : 'message.send';
    const id = preparing ? item.prepareOperationId : item.sendOperationId;
    const answer = receipts.get(id) ?? item.receipt;
    if (id && answer?.recorded === true && answer.instance_id === snapshot.context.instanceId &&
        answer.operation_id === id && answer.kind === kind &&
        (answer.status === 'rejected' || answer.status === 'committed' && answer.result?.submission_id === item.id)) continue;
    checks.push(id);
  }
  return checks;
}

export async function discardCopy(writing, editor, candidate, receipts, removed) {
  const { journal, cleanup } = writing;
  const key = editor.key;
  if (!readableCopy(candidate) || candidate.editorKey !== key) return false;
  return cleanup.enqueue(key, async () => {
    const confirm = row => row.id === candidate.id && row.stamp === candidate.stamp &&
      !pendingReplies(row.snapshot, receipts).length;
    let retired;
    if (ownsBytes(candidate.snapshot)) {
      const result = await journal.retireImageCandidate(key, candidate, row => {
        if (!confirm(row)) return null;
        const ids = row.snapshot.uploadState.entries.map(entry => entry.bytes_ref).filter(Boolean);
        return { ids, next: cleanup.releasedRow(row, ids), retire: true };
      });
      retired = result?.retired;
    } else retired = await journal.retireAcknowledged(key, candidate, confirm);
    if (!retired) return false;
    // Like discovery, update both lists inside the cleanup queue. A later
    // page or recheck can still supply a new version from the same writer.
    removed();
    if (editor.imageCopies?.get(candidate.id)?.stamp === candidate.stamp) {
      editor.imageCopies.delete(candidate.id);
      writing.updateImageBarrier(editor);
    }
    return true;
  });
}

export function settledReply(item) {
  return item?.status === 'confirmed' || item?.receipt?.recorded === true && item.receipt.status === 'rejected';
}

export function canClear(uploads, entry) {
  return entry.owner.kind === 'submission' && !entry.bytes_ref && !uploads.running.has(entry.selection_id) &&
    settledReply(uploads.editor.submissions.find(item => item.id === entry.owner.id));
}

// A refresh may replace every object. Only an unchanged selection owned by
// the same submission may follow the original action across a refresh.
export const earlierId = entry => JSON.stringify(['earlier', entry.owner.id, entry.selection_id, entry.version]);

export async function clearEarlierReply(uploads, key) {
  const find = () => uploads.editor.uploadState?.entries.find(entry =>
    entry.owner?.kind === 'submission' && earlierId(entry) === key && canClear(uploads, entry));
  if (!find()) return false;
  let state, entry, index;
  try {
    await uploads.transition(() => {
      entry = find();
      if (!entry) return;
      state = uploads.editor.uploadState;
      index = state.entries.indexOf(entry);
      state.entries.splice(index, 1);
    });
  } catch (error) {
    if (index !== undefined && state === uploads.editor.uploadState && !state.entries.some(e => e.selection_id === entry.selection_id))
      state.entries.splice(index, 0, entry);
    throw error;
  }
  return index !== undefined;
}

// One pending batch per sheet. The top difference and the matching closed-tab
// card have one key, one Undo and exactly one retirement.
// A close followed by an immediate reopen must also observe a refusal.
const finishing = new WeakMap();
export class DiscardReview {
  pending = new Map();
  stage(actions) {
    for (const [key, commit] of actions) this.pending.set(key, commit);
  }
  undo() { this.pending.clear(); }
  async commit() {
    const actions = [...this.pending.values()];
    this.pending.clear();
    const results = await Promise.allSettled(actions.map(async remove => remove()));
    const failed = results.find(result => result.status === 'rejected');
    if (failed) throw failed.reason;
    return results.every(result => result.value);
  }
  constructor(editor) {
    this.editor = editor;
    this.answers = new Map();
  }
  async notice() {
    const task = finishing.get(this.editor);
    if (!task) return '';
    const message = await task;
    if (finishing.get(this.editor) === task) finishing.delete(this.editor);
    return message;
  }
  finish() {
    clearTimeout(this.timer);
    if (!this.pending.size) return;
    const task = this.commit().then(ok => ok ? '' : changedCopy, () => 'Couldn’t discard this copy. Check recovery again.');
    finishing.set(this.editor, task);
    return task;
  }
  draw({ $, make, current, retry, node }) {
    const actions = new Map(), cards = new Map(), pending = this.pending;
    const all = $('review-discard-all'), status = $('review-undo'), undo = $('review-undo-button');
    const empty = node('h3', 'Nothing left to recover');
    let more = false, other = true, heading;
    const fresh = () => [...actions].filter(([key]) => !this.pending.has(key));
    const paint = () => {
      for (const [section, key] of cards) section.hidden = this.pending.has(key);
      all.hidden = fresh().length < 2;
      status.hidden = !this.pending.size;
      if (heading) heading.hidden = ![...cards].some(([section]) => section.dataset.earlier && !section.hidden);
      const done = !other && !more && ![...cards.keys()].some(section => !section.hidden);
      empty.hidden = !done;
      if (done) $('review-keep').focus({ preventScroll: true });
    };
    const stage = entries => {
      this.stage(entries);
      paint();
      clearTimeout(this.timer);
      this.timer = setTimeout(async () => {
        if (!this.pending.size) return;
        const task = this.finish();
        status.hidden = true;
        await task;
        if (this.active.current()) await this.active.retry();
      }, 10000);
    };
    this.active = { current, retry };
    undo.onclick = () => {
      if (!current()) return;
      clearTimeout(this.timer);
      this.undo();
      paint();
    };
    all.onclick = () => { if (current()) stage(fresh()); };
    return {
      track(section) { cards.set(section, null); },
      earlier(title) { heading = title; },
      offer(section, key, label, remove) {
        cards.set(section, key);
        actions.set(key, remove);
        section.hidden = pending.has(key);
        section.append(make(label, () => stage([[key, remove]])));
      },
      page(continued) { more = continued; paint(); },
      ready(hasOther) {
        other = hasOther;
        $('review-content').append(empty);
        paint();
      },
    };
  }
}
