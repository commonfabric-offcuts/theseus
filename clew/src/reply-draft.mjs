import { Deadline } from '../../web/api.mjs';
import { same } from '../../web/cleanup.mjs';
import { holdsWriting } from '../../web/editor.mjs';
import { pendingReply, checkReply } from './writer.mjs';

const validLists = draft => ['quotes', 'addressees', 'attachments'].every(k => Array.isArray(draft[k]));
export const emptyReply = draft => draft === null || Boolean(draft && draft.body === '' && validLists(draft) &&
  !holdsWriting(draft) && !draft.whisper && !draft.intent && !draft.mention_exclusions?.length);

const sameSlot = (a, b) => b ? a.id === b.id && a.generation === b.generation && a.revision === b.revision : a.revision === 0;

// Only public text can be kept as a second copy. Never import its audience,
// attachments, quoted material, or destination into the active composer.
function publicText(draft, ref) {
  return draft && typeof draft.body === 'string' && draft.body && validLists(draft) &&
    !draft.attachments.length && !draft.quotes.length && !draft.whisper &&
    [null, undefined, 'tell', 'reply_default'].includes(draft.intent) && !draft.exchange_id &&
    !draft.wiki_subject && !draft.opening && !draft.pencil_destination &&
    (!draft.reply_to || ref.kind === 'message' && draft.reply_to === ref.id) ? draft.body : null;
}

async function keepCopy(session, body) {
  const e = session.editor;
  const prior = e.journalExtras?.clewCopies ?? [];
  const copies = [body, ...prior.filter(text => text !== body)];
  e.journalExtras = { ...e.journalExtras, clewCopies: copies };
  try {
    await session.persist();
    const row = await session.journal.own(e.key);
    if (row?.writerId === session.journal.writerId && row.editorKey === e.key &&
        same(row.snapshot?.clewCopies, copies)) return true;
  } catch { /* The exact backup must be readable before Send. */ }
  e.journalExtras.clewCopies = prior;
  return false;
}

const sameWriting = (draft, sent) => draft.body === sent.body &&
  same(draft.attachments.map(a => a.id), sent.attachments.map(a => a.id));

async function snapshot(read, session, item) {
  const e = session.editor;
  const { authority_id, authority_epoch } = session.authority;
  if (!item.id || !item.send_operation_id || !same(item.source_ref, e.sourceRef) ||
      item.topic_id !== e.context.topicId) return null;
  const sent = await read('submission', { submission_id: item.id });
  return sent.instance_id === e.context.instanceId && sent.id === item.id &&
    typeof sent.body === 'string' && Array.isArray(sent.attachments) && sent.attachments.every(a => a?.id) &&
    same(sent.authority, { authority_id, authority_epoch }) && sent.send_operation_id === item.send_operation_id &&
    same(sent.source_ref, e.sourceRef) && sent.topic_id === e.context.topicId ? sent : null;
}

async function committed(read, session, item) {
  const sent = await snapshot(read, session, item);
  const receipt = sent?.send_receipt;
  if (!sent || receipt?.instance_id !== sent.instance_id || receipt.status !== 'committed' ||
      receipt.kind !== 'message.send' || receipt.operation_id !== item.send_operation_id ||
      receipt.result?.submission_id !== sent.id || !receipt.result.message_id) return null;
  return sent;
}

// If the opening omitted its editor, we know the commit we saw, but
// not its submission cursor. Walk the exact predecessor links backwards
// from the confirmed slot until we reach writing visible at that opening.
async function sinceOpening(read, session, remote, submissions, args) {
  const { reply_through: through, through: latest = through } = submissions;
  if (!Number.isSafeInteger(latest) || latest < through) return null;
  const history = [], opened = session.editor.journalExtras?.clewOpeningCommit;
  if (!Number.isSafeInteger(opened) || opened < 0) return null;
  for (let seq = through; seq > 0;) {
    if (history.length === args.limit) return 'limit';
    const page = await read('submissions', { ...args, cursor: seq - 1, limit: 1 });
    const item = page.items?.[0];
    if (page.instance_id !== session.editor.context.instanceId || page.reply_through !== through ||
        page.through !== latest || !Array.isArray(page.items) || page.items.length !== 1 || item?.seq !== seq ||
        item.send_status !== 'committed' || !Number.isSafeInteger(item.reply_through) ||
        item.reply_through < 0 || item.reply_through >= seq) return null;
    const sent = await committed(read, session, item);
    const result = sent?.send_receipt.result, next = result?.next_draft;
    if (next?.reply_through !== seq || !Number.isSafeInteger(result.reply_commit_seq) ||
        result.reply_commit_seq <= 0 || seq === through && (!remote || remote.id !== next.id ||
          remote.generation !== next.generation || remote.generation === sent.draft_generation ||
          !(remote.revision > sent.draft_revision))) return null;
    if (result.reply_commit_seq <= opened) break;
    history.push(sent);
    // The previous attempt may be a refusal. Core keeps the same
    // dossier cycle across retries, pointing back to the prior send.
    seq = item.dossier_cycle ?? item.reply_through;
    if (!Number.isSafeInteger(seq) || seq < 0 || seq > item.reply_through) return null;
  }
  return history;
}

// A tab can miss several complete sends. Compare the whole interval from
// its original cycle, or leave its writing untouched. A partial page can
// never authorize a rebind, even when the last publication looks distinct.
async function interveningSends(read, session, remote, cursor, through, args) {
  const e = session.editor;
  const page = await read('submissions', { ...args, cursor });
  if (page.instance_id !== e.context.instanceId || page.reply_through !== through || page.through !== through ||
      !Array.isArray(page.items) || !page.items.length || page.items.length > args.limit) return null;
  if (page.next_cursor != null) return 'limit';
  const topic = e.sourceRef.kind === 'topic', history = [];
  let before = cursor;
  for (const [index, item] of page.items.entries()) {
    // Message metadata identifies the predecessor. Topic metadata also
    // gives this submission's own sequence. Other editors may have gaps
    // in the global sequence, so never increment a cursor by hand.
    const after = index + 1 < page.items.length ? page.items[index + 1].reply_through : through;
    if (item.reply_through !== before || !Number.isSafeInteger(after) || after <= before || after > through ||
        topic && item.seq !== after || item.send_status !== 'committed') return null;
    const sent = await committed(read, session, item);
    if (!sent || topic && sent.send_receipt.result.next_draft?.reply_through !== after) return null;
    history.push(sent);
    before = after;
  }
  const last = history.at(-1), successor = last.send_receipt.result.next_draft;
  if (!remote || remote.id !== (topic ? successor.id : last.draft_id) ||
      remote.generation === last.draft_generation || !(remote.revision > last.draft_revision) ||
      topic && remote.generation !== successor.generation) return null;
  return history;
}

// The browser lock spans the scoped read AND the operation, including
// publication for topic drafts. Other profiles/devices do not share it.
export function replyDraft(session, signal, report, confirmLoss, locks = navigator.locks) {
  const e = session.editor;
  const args = { topic_id: e.context.topicId, source_ref: e.sourceRef, limit: 20 };
  async function lock(work, waiting) {
    // A stalled tab cannot keep a second field locked forever. Only the
    // wait for ownership can expire. Never interrupt a dispatched send.
    const timeout = AbortSignal.timeout(15000);
    const queued = AbortSignal.any([signal, timeout]);
    const hint = waiting && setTimeout(() => waiting(true), 5000);
    let acquired = false;
    try {
      return await locks.request('clew-reply:' + e.key, { signal: queued }, () => {
        acquired = true;
        clearTimeout(hint);
        waiting?.(false);
        return work();
      });
    } catch (error) {
      if (acquired || signal.aborted || !timeout.aborted) throw error;
      report({ reason: 'sending', notSent: Boolean(waiting) && !pendingReply(e) });
    } finally { clearTimeout(hint); }
  }

  async function ready(send, pending, timing) {
    const stop = (reason, body) => {
      report({ reason, body, notSent: send && !pending && reason !== 'sent' });
      return false;
    };
    const local = pending?.snapshot ?? e.draft;
    // All reads for a Send share one deadline, including the history.
    // The first quiet retry is later than the normal recovery deadline.
    const limit = new Deadline(send ? 15000 : session.runtime.readTimeoutMs, 'Couldn’t check the saved draft.');
    const current = AbortSignal.any([signal, limit.signal]);
    const read = (name, params) => {
      current.throwIfAborted();
      return limit.bound(session.api.view(name, params, {
        signal: current, timing, whileBusy: send ? () => !current.aborted : undefined,
      }));
    };
    let state, prior;
    try {
      const save = session.unsettledSave();
      if (save?.dispatched) {
        const receipt = await read('operation', { operation_id: save.envelope.operation_id });
        signal.throwIfAborted();
        if (receipt.recorded) await session.apply(save, receipt);
      }
      state = await read('editor_state', { ...args, unsent: true });
      const page = state?.submissions, remote = state?.draft;
      // No topic draft fitted in the opening. Only this authoritative
      // scoped read can anchor the first local save to a send cycle.
      const unbound = !pending && e.sourceRef.kind === 'topic' && local.revision === 0 &&
        local.reply_through === undefined;
      if (state?.error || !session.validPrivateState(state) || !same(state.destination, { topic_id: args.topic_id }) ||
          page?.instance_id !== e.context.instanceId || !Array.isArray(page.items) ||
          !Number.isSafeInteger(page.reply_through) || !(page.reply_through >= (unbound ? 0 : local.reply_through)) ||
          remote !== null && (!remote?.id || !remote.generation || !Number.isSafeInteger(remote.revision))) return stop('read');
      // Unsent is oldest first, including rejected attempts. Only a complete
      // list from this same draft read can rule out a later interrupted send.
      if (page.next_cursor === undefined) return stop('read');
      if (page.next_cursor !== null || page.items.length > args.limit) return stop('limit');
      const unresolved = [];
      for (const held of page.items) {
        if (held.send_status === 'rejected') continue;
        if (held.send_status !== 'unknown') return stop('read');
        if (pending && held.id === pending.id && held.send_operation_id === pending.sendOperationId) continue;
        // Message preparation already advanced the cycle. A freshly opened
        // reply can send distinct writing without resolving the other tab’s
        // operation. A topic draft, in contrast, is reserved until publication.
        if (e.sourceRef.kind !== 'message' || page.reply_through !== local.reply_through ||
            !sameSlot(local, remote)) return stop('sending');
        const frozen = await snapshot(read, session, held);
        if (!frozen || frozen.send_receipt !== null ||
            frozen.draft_id !== remote?.id || frozen.draft_generation === remote.generation ||
            !(remote.revision > frozen.draft_revision)) return stop('sending');
        unresolved.push(frozen);
      }
      // Typing during a later lookup can match an earlier snapshot.
      if (unresolved.some(sent => sameWriting(local, sent))) return stop('sending');
      if (unbound) {
        if (!emptyReply(remote)) return stop('occupied', publicText(remote, e.sourceRef));
        prior = await sinceOpening(read, session, remote, page, args);
        if (prior === 'limit') return stop('limit');
        if (!prior) return stop('read');
      } else if (page.reply_through !== local.reply_through) {
        if (pending) return stop('sending');
        prior = await interveningSends(read, session, remote, local.reply_through, page.reply_through, args);
        if (prior === 'limit') return stop('limit');
        if (!prior) return stop('read');
      }
    } catch { return stop('read'); }
    if (signal.aborted || session.recovery || e.sendConflict || pendingReply(e) !== pending) return false;
    const remote = state.draft, through = state.submissions.reply_through;
    if (prior?.some(sent => sameWriting(local, sent))) return stop('sent');
    if (!sameSlot(local, remote) || prior || e.conflict) {
      if (!emptyReply(remote)) {
        const body = publicText(remote, e.sourceRef);
        if (!body || !send) return stop('occupied', body);
        if (!await keepCopy(session, body) && (signal.aborted || !confirmLoss())) return stop('occupied', body);
        // A distinct visible send may follow a confirmed peer publication.
        // It never takes the occupied draft id, revision or generation.
        if (prior) local.reply_through = through;
      } else {
        if (pending || !send && !e.dirty || session.unsettledSave() || !remote && local.revision !== 0 ||
            remote && !prior && local.revision && (remote.id !== local.id || remote.revision < local.revision)) return stop('read');
        if (remote) e.bindDraftIdentity(remote);
        local.reply_through = through;
        if (e.replyEdit) e.replyEdit.through = through;
        e.conflict = null;
      }
    }
    if (signal.aborted) return false;
    report(null);
    return true;
  }

  return {
    save: (explicit = false) => lock(async () => {
      if (session.recovery || e.sendConflict || pendingReply(e) || !(explicit || e.dirty || session.unsettledSave())) return;
      if (!await ready(false) || !(e.dirty || session.unsettledSave())) return;
      await session.save();
      // One fresh check after a recorded refusal. Never spin on a bad read.
      if (e.conflict && !e.sendConflict && !signal.aborted && await ready(false)) {
        await session.save();
        if (e.conflict && !e.sendConflict) report({ reason: 'read' });
      }
    }),
    send: (prior, waiting, timing) => lock(async () => {
      if (prior) return checkReply(session, prior, () => prior.status === 'prepared' && e.sourceRef.kind === 'message' ||
        ready(true, prior));
      if (await ready(true, undefined, timing)) return session.send({ timing });
    }, waiting),
    recover: () => lock(async () => {
      const review = session.recovery;
      if (review?.phase !== 'ready' || !emptyReply(review.remote) || pendingReply(e)) return session.retryAuthority();
      await session.resumePrivate(review, e.localVersion);
    }),
  };
}
