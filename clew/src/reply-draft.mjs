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

// A successor can have arrived after another tab sent this very text. Do
// not turn an old copy into a new publication just by changing its cycle.
async function previousSend(read, session, remote, through, args) {
  const e = session.editor;
  const { authority_id, authority_epoch } = session.authority;
  const page = await read('submissions', { ...args, cursor: through - 1 });
  const previous = page.items?.[0];
  if (page.instance_id !== e.context.instanceId || page.reply_through !== through || page.through !== through ||
      previous?.send_status !== 'committed' || !previous.id || !same(previous.source_ref, e.sourceRef) ||
      previous.topic_id !== e.context.topicId) return null;
  const sent = await read('submission', { submission_id: previous.id });
  const receipt = sent.send_receipt;
  const successor = receipt?.result?.next_draft;
  const topic = e.sourceRef.kind === 'topic';
  if (!remote || remote.id !== (topic ? successor?.id : sent.draft_id) ||
      remote.generation === sent.draft_generation || !(remote.revision > sent.draft_revision) ||
      topic && (remote.generation !== successor.generation || successor.reply_through !== through)) return null;
  return sent.instance_id === e.context.instanceId && sent.id === previous.id &&
    typeof sent.body === 'string' && Array.isArray(sent.attachments) && sent.attachments.every(a => a?.id) &&
    same(sent.authority, { authority_id, authority_epoch }) && sent.send_operation_id === previous.send_operation_id &&
    same(sent.source_ref, e.sourceRef) && sent.topic_id === e.context.topicId &&
    receipt?.instance_id === sent.instance_id && receipt.status === 'committed' &&
    receipt.kind === 'message.send' && receipt.operation_id === previous.send_operation_id &&
    receipt.result?.submission_id === sent.id && receipt.result.message_id ? sent : null;
}

// The browser lock spans the scoped read AND the operation, including
// publication for topic drafts. Other profiles/devices do not share it.
export function replyDraft(session, signal, report, confirmLoss, locks = navigator.locks) {
  const e = session.editor;
  const args = { topic_id: e.context.topicId, source_ref: e.sourceRef, limit: 1 };
  const read = (name, params) => session.runtime.read(options =>
    session.api.view(name, params, { signal: AbortSignal.any([signal, options.signal]) }));
  const lock = work => locks.request('clew-reply:' + e.key, { signal }, work);
  const stop = (reason, body) => { report({ reason, body }); return false; };

  async function ready(send, pending) {
    const local = pending?.snapshot ?? e.draft;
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
      if (state?.error || !session.validPrivateState(state) || !same(state.destination, { topic_id: args.topic_id }) ||
          page?.instance_id !== e.context.instanceId || !Array.isArray(page.items) ||
          !Number.isSafeInteger(page.reply_through) || !(page.reply_through >= local.reply_through) ||
          remote !== null && (!remote?.id || !remote.generation || !Number.isSafeInteger(remote.revision))) return stop('read');
      if (page.items.some(item => item.send_status === 'unknown' && item.id !== pending?.id)) return stop('sending');
      if (page.reply_through !== local.reply_through) {
        if (pending) return stop('sending');
        prior = await previousSend(read, session, remote, page.reply_through, args);
        if (!prior) return stop('read');
      }
    } catch { return stop('read'); }
    if (signal.aborted || session.recovery || e.sendConflict || pendingReply(e) !== pending) return false;
    const remote = state.draft, through = state.submissions.reply_through;
    if (prior && local.body === prior.body && same(local.attachments.map(a => a.id), prior.attachments.map(a => a.id))) {
      return stop('sent');
    }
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
        if (e.conflict && !e.sendConflict) stop('read');
      }
    }),
    send: prior => lock(async () => {
      if (prior) return checkReply(session, prior, () => prior.status === 'prepared' && e.sourceRef.kind === 'message' ||
        ready(true, prior));
      if (await ready(true)) return session.send();
    }),
    recover: () => lock(async () => {
      const review = session.recovery;
      if (review?.phase !== 'ready' || !emptyReply(review.remote) || pendingReply(e)) return session.retryAuthority();
      await session.resumePrivate(review, e.localVersion);
    }),
  };
}
