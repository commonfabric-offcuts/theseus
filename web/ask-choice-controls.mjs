import { hasDismissOnlyChat, isDismissOnlyChat } from './question-state.mjs';
import { finishPaint, timingCall, timingFailure } from './action-timing.mjs';
import { attemptOf, notTaken, NOT_TAKEN, unconfirmed } from './api.mjs';
import { swipeLanding } from './after-paint.mjs';
import { clock, spokenNode, timeNode } from './times.mjs';
import { samePin } from './upload-state.mjs';
import { canSnooze, snoozeChip, snoozeTime } from './ask-snooze.mjs';
import { glyph } from './glyphs.mjs';
import { joinInlineCodeLines, literalWords, parseBlocks, withoutInlineEmphasis } from './message-format.mjs';
import { replyWords } from './reply-basis.mjs';
import { askCheckTier, askSinceMs, checkDayLimit, checkFreshLimit, watchAskReviewAge } from './ask-check-age.mjs';
import { choiceUndo, confirmDone } from './mark-done.mjs';
import { showDossierUndo } from './dossier-undo-notice.mjs';
import { answerWriting, answerFeedback, startAnswerFeedback, finishAnswerFeedback, clearAnswerFeedbackReply, learnReopenedWait,
  answerRefusal, paintAnswerStatus, recordAnswerForWaitCount, watchAnswerFeedback } from './answer-feedback.mjs';

const choiceFailed = "Couldn't save your answer.";

function choiceFailure(doc, words, retry, reopen) {
  if (!doc?.body || !doc.defaultView?.setTimeout) return;
  const dismiss = showDossierUndo(doc, words, retry || reopen, undefined, retry ? 'Retry' : 'Open again', {
    tone: 'trouble', onNotice: notice => {
      if (!retry || !reopen) return;
      const button = doc.createElement('button');
      button.type = 'button';
      button.textContent = 'Open again';
      button.onclick = () => { dismiss(); reopen(); };
      notice.append(button);
    },
  });
  return dismiss;
}

const keyOf = row => JSON.stringify([row.ask_id, row.actor_id]);
const exactOperation = (receipt, request) => receipt?.instance_id === request.instance_id &&
  receipt.operation_id === request.operation_id;

function savedChoice(receipt, request, row) {
  const choice = receipt?.result?.choice, ordinal = request.args.ordinal;
  if (exactOperation(receipt, request) && receipt.kind === request.kind && receipt.recorded === true &&
      receipt.status === 'committed' && receipt.result?.message_id === row.ask_id &&
      choice?.ordinal === ordinal && choice.option === row.options[ordinal] && choice.reply_id) return choice.reply_id;
}
let runtime = null;
export function snoozeOwner(owner = runtime?.()) {
  return owner?.human === false ? null : owner;
}
export const configureAskChoices = provide => { runtime = provide; };
export const removeChoiceReply = id => runtime?.()?.removeReply(id);
export { hasDismissOnlyChat, isDismissOnlyChat };
export const hasChoiceOptions = row => Boolean(row?.ask_id && Array.isArray(row.options) &&
  (row.can_close_stale || row.answer?.kind === 'stale' || row.options.length &&
    (typeof row.can_choose === 'boolean' || row.answer?.kind === 'choice')));

const choiceSurfaces = ['.dossier-cover', '.cover-pills', '.message-card', '.agent-card-waits',
  '.for-you-window', '#reader'];
const choiceSurface = group => group.closest(choiceSurfaces.join(', '));

// One press and one saved operation belong to the Ask and addressed person,
// whether they press in a cover or in the Reader.
export class AskChoices {
  constructor({ api, instanceId, authority, beginTiming, human = true, current = () => true, removed = () => false, refresh = () => {},
    other = () => {}, prepareArchive = () => null, doneFiling, choiceFollowUp }) {
    Object.assign(this, { api, instanceId, authority, beginTiming, human, current, removed, refresh, other, prepareArchive, doneFiling, choiceFollowUp });
    this.states = new Map();
    this.staleStates = new Map();
    this.reviewActs = new Map();
  }
  async review(key, kind, target, args, expected, confirms) {
    if (!this.current()) return false;
    let act = this.reviewActs.get(key);
    if (act?.busy) return false;
    if (!act) {
      const { authority_id, authority_epoch } = this.authority();
      const request = { v: 1, instance_id: this.instanceId, operation_id: crypto.randomUUID(), kind,
        target, args, expected: { ...expected, authority: { authority_id, authority_epoch } } };
      act = { request, busy: false };
      this.reviewActs.set(key, act);
    }
    act.busy = true;
    try {
      const receipt = await this.api.command(act.request);
      if (!exactOperation(receipt, act.request) || (receipt.status === 'committed' && confirms && !confirms(receipt))) {
        throw Error('Could not confirm the update. Try again.');
      }
      if (receipt.recorded || receipt.status === 'committed') this.reviewActs.delete(key);
      if (receipt.status !== 'committed') {
        const error = Error(receipt.error?.message ?? 'Could not update the Ask.');
        error.code = receipt.error?.code;
        error.recorded = receipt.recorded === true;
        throw error;
      }
      await this.refresh();
      return true;
    } finally {
      act.busy = false;
    }
  }
  state(row) { return this.states.get(keyOf(row)); }
  staleState(row) {
    const state = this.staleStates.get(keyOf(row));
    return state?.replyId === (row.answer?.reply_id ?? null) && state.generation === row.stale_generation ? state : null;
  }
  learn(row) {
    let state = this.state(row);
    if (state?.refused !== undefined && row.revision > state.revision) {
      state.dismiss?.();
      this.states.delete(keyOf(row));
      state = row.can_reply_after_edit ? { notice: state.notice, anchor: state.anchor } : null;
      if (state) this.states.set(keyOf(row), state);
    }
    const replyId = row.answer?.reply_id;
    const confirmed = replyId && !this.removed(replyId) ? replyId : null;
    const stale = this.staleStates.get(keyOf(row));
    if (stale && (row.stale_generation > stale.generation || stale.done && !this.staleState(row))) {
      if (stale.replyId && this.reopenFocus?.key === keyOf(row)) this.reopenFocus.approved = true;
      this.staleStates.delete(keyOf(row));
    }
    if (state && (confirmed || row.revision > (state.request?.expected.message_revision ?? state.feedback?.revision))) {
      const matchesChoice = confirmed && state.request && row.revision === state.request.expected.message_revision &&
        row.answer.ordinal === state.request.args.ordinal;
      if (matchesChoice && state.reconcileChoice) {
        void state.reconcileChoice(confirmed);
        return;
      }
      if (confirmed && state.busy) {
        state.confirmedReply = confirmed;
        if (matchesChoice && (state.feedback?.origin || state.archive)) return;
      }
      if (!confirmed && state.busy) state.edited = true;
      finishAnswerFeedback(state.feedback, 'clear');
      state.dismiss?.();
      return this.states.delete(keyOf(row));
    }
  }
  removeReply(id) {
    for (const [key, state] of this.states) {
      if (state.reply !== id) continue;
      this.states.delete(key);
      if (this.current()) state.changed();
    }
  }
  async readChoiceReceipt(request, timing) {
    // A tagged view would bypass sharing with the existing operation check.
    const end = timingCall(timing, 'span', 'followup_read');
    try {
      return await this.api.view('operation', { operation_id: request.operation_id }, { readClass: 'foreground' });
    } catch {
      return null;
    } finally { timingCall(end, 'call'); }
  }
  recordedFact(doc, receipt, request, current) {
    const batch = receipt.result.wiki_record;
    if (!doc || !batch?.wiki_id || batch.facts?.length !== 1) return;
    const command = { v: 1, instance_id: this.instanceId, operation_id: crypto.randomUUID(),
      kind: 'knowledge.record_undo', target: { wiki_id: batch.wiki_id, operation_id: request.operation_id },
      args: {}, expected: { authority: request.expected.authority } };
    const undo = async () => {
      if (!current()) return;
      let saved;
      try { saved = await this.api.command(command); }
      catch (error) { saved = attemptOf(error)?.details; }
      if (!current()) return;
      if (!exactOperation(saved, command) || saved.kind !== command.kind || !saved.recorded) {
        showDossierUndo(doc, 'Undo was not confirmed.', undo, undefined, 'Retry Undo', { tone: 'trouble' });
      } else if (saved.status !== 'committed') {
        showDossierUndo(doc, saved.error?.message || 'Could not undo recording.', null, undefined, undefined, { tone: 'trouble' });
      } else {
        this.removeReply(receipt.result.choice.reply_id);
        clearAnswerFeedbackReply(doc, receipt.result.choice.reply_id);
        this.refresh(request.target.message_id);
        showDossierUndo(doc, 'Undone · back in Proposed', null, undefined, undefined, { tone: 'done' });
      }
    };
    const destination = [batch.wiki_name, batch.page_name].filter(Boolean).join(' › ');
    showDossierUndo(doc, 'Recorded in ' + destination, undo, undefined, 'Undo', {
      onNotice: notice => notice.classList.add('wiki-record-notice'),
    });
  }
  async choose(row, ordinal, changed, group, answered, committed, writing, retry) {
    const key = keyOf(row), doc = group?.ownerDocument;
    const shared = answerFeedback(doc, row.ask_id, row.actor_id, row.revision);
    if (shared?.phase === 'sending' || shared?.phase === 'saved') return;
    const previous = this.state(row) ?? shared?.recovery;
    if (row.can_choose !== true || this.staleState(row)?.request || previous?.busy || previous?.reply ||
        !Number.isSafeInteger(ordinal) || ordinal < 0 || ordinal >= row.options.length) return;
    const redraw = () => { if (this.current()) return changed(); };
    const uncertain = previous?.request ?? (shared?.phase === 'uncertain' ? shared.request : null);
    let request = retry ?? uncertain;
    if (!request && previous?.retry?.args.ordinal === ordinal && previous.revision === row.revision &&
        !writing && !answerWriting.has(previous.retry)) request = previous.retry;
    if (request && !samePin(request.expected.authority, this.authority())) {
      previous?.dismiss?.();
      this.states.delete(key);
      finishAnswerFeedback(previous?.feedback ?? shared, 'clear');
      redraw();
      this.refresh(row.ask_id);
      return;
    }
    if (request && (request.kind !== 'message.choose' || request.args.ordinal !== ordinal ||
        request.expected.message_revision !== row.revision)) return;
    if (!request) {
      const { authority_id, authority_epoch } = this.authority();
      request = { v: 1, instance_id: this.instanceId, operation_id: crypto.randomUUID(), kind: 'message.choose',
        target: { message_id: row.ask_id }, expected: { message_revision: row.revision, authority: { authority_id, authority_epoch } },
        args: { ordinal, ...writing?.args } };
      if (writing) answerWriting.set(request, writing);
    }
    const note = answerWriting.get(request);
    const current = () => samePin(request.expected.authority, this.authority());
    const anchor = group ? new WeakRef(group) : previous?.anchor;
    const focus = doc?.activeElement;
    const pressed = group?.contains?.(focus) ? focus : null;
    const followUp = this.choiceFollowUp?.(row, ordinal);
    const closing = ordinal === row.closes;
    const pending = { request, busy: true, anchor };
    previous?.dismiss?.();
    this.states.set(key, pending);

    // Dispatch before any redraw, archive preparation, Reader close or read.
    // The command belongs to the authority that saw the Ask, not the surface.
    const timing = timingCall(this, 'beginTiming', 'choose');
    let sent, receipt, failure;
    try { sent = this.api.command(request, timing ? { timing } : undefined); }
    catch (error) { failure = error; }
    const archive = pending.archive = closing
      ? previous?.archive ?? shared?.archive ?? this.prepareArchive(row, group, current) : null;
    // Only Done is identified before sending. Even “Record” can be
    // an ordinary option, so Wiki Undo needs a confirmed wiki_record.
    const offerUndo = () => closing ? choiceUndo(doc, current, archive) : null;
    let toast = previous?.queuedUndo ?? offerUndo();
    const feedback = pending.feedback = startAnswerFeedback(doc, row.ask_id, row.actor_id, row.revision, ordinal, redraw, group);
    if (feedback) Object.assign(feedback, { request, archive });
    redraw();
    if (!note) answered?.leave?.();
    try { receipt = await sent; }
    catch (error) { failure = error; }
    receipt ??= attemptOf(failure)?.details;
    const exact = value => exactOperation(value, request) && value.kind === request.kind;
    const rejected = value => exact(value) && ['rejected', 'retryable'].includes(value.status);
    const missed = rejected(receipt) ? notTaken({ receipt }) : failure && !receipt?.operation_id ? notTaken({ error: failure }) : null;
    // A refused retry says nothing about an earlier unconfirmed send.
    const definite = rejected(receipt) && receipt.recorded || !uncertain && missed &&
      ['busy', 'restarted', 'conflict', 'refused'].includes(missed.kind) && (!failure || !unconfirmed(failure));
    if (current() && !definite && !savedChoice(receipt, request, row)) {
      const saved = await this.readChoiceReceipt(request, timing);
      if (savedChoice(saved, request, row) || rejected(saved) && saved.recorded) receipt = saved;
    }
    if (!current() || rejected(receipt) && ['AUTHORITY_CHANGED', 'AUTHORITY_MISMATCH'].includes(receipt.error?.code)) {
      timingCall(timing, 'finish', 'incomplete', 'retired');
      toast?.cancel();
      if (this.state(row) === pending) this.states.delete(key);
      finishAnswerFeedback(feedback, 'clear');
      redraw();
      if (current()) this.refresh(row.ask_id);
      return;
    }
    const confirm = async (saved, reply) => {
      recordAnswerForWaitCount(feedback, reply, saved.result.reply_commit_seq);
      if (saved.result.archived) {
        archive?.(saved.result);
        if (toast) confirmDone({ api: this.api, instanceId: this.instanceId, authority: request.expected.authority,
          current, refresh: this.refresh, row, doc, doneFiling: this.doneFiling, archive, toast }, saved.result);
      } else {
        toast?.cancel();
        if (saved.result.wiki_record) this.recordedFact(doc, saved, request, current);
      }
      if (note) await note.committed();
      if (!current() || this.removed(reply)) {
        timingCall(timing, 'finish', 'incomplete', 'retired');
        return;
      }
      if (this.current()) committed?.(saved);
      const drawnReply = redraw();
      // The sending state already highlights the choice. Only the saved
      // reply painted by a live copy can end this press's observation.
      if (drawnReply === reply && current() && this.current()) finishPaint(timing, 'choose_confirmed_dom');
      else timingCall(timing, 'finish', 'incomplete', 'retired');
      this.refresh(row.ask_id);
      const follow = await followUp?.(saved);
      if (!current() || this.removed(reply)) return;
      if (this.current()) await answered?.(saved, { followUp: Boolean(follow) });
      if (current()) return follow?.();
    };
    const reply = savedChoice(receipt, request, row);
    const accepted = reply && !this.removed(reply) && (!pending.confirmedReply || pending.confirmedReply === reply);
    const owns = this.state(row) === pending;
    if (accepted && (owns || pending.confirmedReply === reply)) {
      if (owns && !pending.confirmedReply) {
        this.states.set(key, { reply, ordinal, changed, anchor, feedback });
        finishAnswerFeedback(feedback, 'saved', reply);
      } else {
        if (owns) this.states.delete(key);
        finishAnswerFeedback(feedback, 'clear');
      }
      return confirm(receipt, reply);
    }
    const refused = definite || rejected(receipt) && receipt.recorded;
    if (!this.current() || reply || pending.edited) timingCall(timing, 'finish', 'incomplete', 'retired');
    else timingCall(timing, 'finish', 'failed', refused ? 'refused' : timingFailure(
      missed?.kind === 'unreached' ? 'unreached' : 'unconfirmed'));
    if (!pending.confirmedReply || refused || reply) {
      toast?.cancel();
      if (!toast?.pressed) toast = null;
    }
    const reason = refused ? answerRefusal(receipt?.error, missed?.kind, note, true) : null;
    const notice = reason?.words ?? choiceFailed;
    if (!owns || reply) {
      if (owns) this.states.delete(key);
      finishAnswerFeedback(feedback, 'clear');
      if (refused) note?.refused(notice);
      if (pending.edited && !this.state(row) && refused) this.states.set(key, { notice, anchor });
      redraw();
      if (pending.edited && refused) choiceFailure(doc, notice, null, !note && answered?.reopen);
      return;
    }
    const state = { notice, anchor, revision: row.revision, feedback };
    if (refused) {
      state.refused = ordinal;
      state.canRetry = reason.canRetry && !receipt?.recorded;
      if (state.canRetry) state.retry = request;
    } else {
      // A later canonical read can still identify our operation. Only its
      // matching receipt may clear a draft or authorize Undo.
      state.request = request;
      if (feedback) feedback.recovery = state;
      state.archive = archive;
      // A missed response need not lose an Undo already pressed. Keep it
      // only for this operation, never for another answer to the same Ask.
      if (toast?.pressed) state.queuedUndo = toast;
      state.canRetry = true;
      state.reconcileChoice = async seen => {
        if (state.reconciling || !current()) return;
        state.reconciling = true;
        const saved = await this.readChoiceReceipt(request);
        state.reconciling = false;
        if (!current() || this.state(row) !== state || savedChoice(saved, request, row) !== seen || this.removed(seen)) return;
        state.dismiss?.();
        this.states.delete(key);
        finishAnswerFeedback(feedback, 'clear');
        toast ??= offerUndo();
        await confirm(saved, seen);
      };
    }
    const again = state.canRetry && (() => {
      if (this.state(row) !== state) return;
      return this.choose(row, ordinal, changed, group, answered, committed, null, request);
    });
    state.again = again;
    this.states.set(key, state);
    if (!refused && pending.confirmedReply && !this.removed(pending.confirmedReply)) {
      // A canonical answer won the race. Keep reconciliation available
      // without presenting an already answered question as a failed save.
      finishAnswerFeedback(feedback, 'saved', pending.confirmedReply);
      redraw();
      finishAnswerFeedback(feedback, 'clear');
      this.refresh(row.ask_id);
      return;
    }
    note?.refused(notice);
    finishAnswerFeedback(feedback, refused ? 'clear' : 'uncertain');
    redraw();
    if (pressed?.isConnected && (doc.activeElement === doc.body || doc.activeElement === pressed)) pressed.focus({ preventScroll: true });
    state.dismiss = choiceFailure(doc, notice, again, !note && answered?.reopen);
    this.refresh(row.ask_id);
  }

  async closeNoResponse(doc, row, answered) {
    const { ask_id: id, actor_id: actor, revision } = row;
    if (!this.human || !this.current() || !row.can_close_no_response || !id || !actor || !Number.isSafeInteger(revision)) return;
    const previous = answerFeedback(doc, id, actor, revision);
    if (previous && previous.phase !== 'refused') return;
    const { authority_id, authority_epoch } = this.authority();
    const request = previous?.retry ?? { v: 1, instance_id: this.instanceId, operation_id: crypto.randomUUID(),
      kind: 'message.no_response', target: { message_id: id }, args: {},
      expected: { message_revision: revision, authority: { authority_id, authority_epoch } } };
    const pinned = () => samePin(request.expected.authority, this.authority());
    if (request.kind !== 'message.no_response' || !pinned()) return;
    previous?.dismiss?.();

    // Dispatch first. All surfaces share the exact operation and rollback by Ask revision.
    let sent, receipt;
    try { sent = this.api.command(request); }
    catch (error) { receipt = attemptOf(error)?.details; }
    const record = startAnswerFeedback(doc, id, actor, revision, 'no_response');
    answered?.leave?.();
    try { receipt ??= await sent; }
    catch (error) { receipt = attemptOf(error)?.details; }
    if (!pinned()) return finishAnswerFeedback(record, 'clear');
    const exact = exactOperation(receipt, request) && receipt.kind === request.kind && receipt.recorded === true;
    const reply = exact && receipt.status === 'committed' && receipt.result?.message_id === id && receipt.result.reply_id;
    if (reply && !this.removed(reply)) {
      recordAnswerForWaitCount(record, reply, receipt.result.reply_commit_seq);
      finishAnswerFeedback(record, 'saved', reply);
      if (this.current()) await answered?.(receipt);
    } else if (reply) {
      finishAnswerFeedback(record, 'clear');
    } else {
      const refused = exact && receipt.status === 'rejected';
      if (!refused && record) record.retry = request;
      const notice = !refused ? 'Could not confirm the request was closed.'
        : receipt.error?.code === 'QUESTION_NOT_WAITING' ? 'This question is no longer waiting.'
        : receipt.error?.code === 'REVISION_CONFLICT' ? 'This question changed. Read it again before closing.'
        : 'Could not close this question. Check the latest request.';
      finishAnswerFeedback(record, 'refused', null, notice);
      if (this.current() && record && answerFeedback(doc, id, actor, revision) === record) {
        const retry = () => {
          if (answerFeedback(doc, id, actor, revision) === record) return this.closeNoResponse(doc, row, answered);
        };
        record.dismiss = choiceFailure(doc, notice, refused ? null : retry, answered?.reopen);
      }
    }
    if (this.current()) this.refresh(id);
  }

  async changeStale(row, group, changed) {
    const replyId = row.answer?.reply_id ?? null;
    const reopening = replyId !== null;
    const previous = this.staleState(row), choice = this.state(row);
    if (!this.current() || previous?.busy || previous?.done || choice?.request || choice?.reply ||
        !(reopening ? row.can_reopen_stale : row.can_close_stale)) return;
    const key = keyOf(row), kind = reopening ? 'message.reopen_stale' : 'message.close_stale';
    const generation = row.stale_generation;
    const { authority_id, authority_epoch } = this.authority();
    const expected = { authority: { authority_id, authority_epoch } };
    if (!reopening) expected.message_revision = row.revision;
    const request = previous?.request ?? { v: 1, instance_id: this.instanceId, operation_id: crypto.randomUUID(), kind,
      target: { message_id: row.ask_id }, expected, args: reopening ? { reply_id: replyId } : { generation } };
    if (!samePin(request.expected.authority, expected.authority)) return;
    const pending = { replyId, generation, request, busy: true, anchor: new WeakRef(group) };
    if (reopening && group.contains(group.ownerDocument.activeElement)) {
      this.reopenFocus = { key, group: pending.anchor, surface: choiceSurface(group), approved: false };
    }
    this.staleStates.set(key, pending); changed();
    let receipt, failure;
    try { receipt = await this.api.command(request); }
    catch (error) { failure = error; receipt = attemptOf(error)?.details; }
    if (this.staleStates.get(key) !== pending) return;
    const exact = exactOperation(receipt, request) && receipt.kind === kind;
    const result = receipt?.result;
    const saved = exact && receipt.recorded === true && receipt.status === 'committed' && result?.message_id === row.ask_id &&
      (reopening ? result.reply_id === replyId && result.removal?.kind === 'retracted'
        : result.choice?.kind === 'stale' && result.choice.reply_id);
    const missed = exact && ['rejected', 'retryable'].includes(receipt.status)
      ? notTaken({ receipt }) : failure && !receipt?.operation_id ? notTaken({ error: failure }) : null;
    const refused = (exact && receipt.recorded === true || !previous?.request) &&
      ['busy', 'restarted', 'conflict', 'refused'].includes(missed?.kind);
    if (saved) {
      this.staleStates.set(key, { replyId, generation, done: true, anchor: pending.anchor });
      if (reopening && this.reopenFocus?.key === key) this.reopenFocus.approved = true;
    } else if (refused) {
      this.staleStates.set(key, { replyId, generation, anchor: pending.anchor,
        notice: missed.why || NOT_TAKEN[missed.kind] || 'The Ask could not be changed.',
        ...(missed.kind === 'busy' ? { request } : {}) });
      if (this.reopenFocus?.key === key) this.reopenFocus = null;
    } else {
      this.staleStates.set(key, { replyId, generation, request, anchor: pending.anchor,
        notice: reopening ? 'Reopen unconfirmed. Press Reopen to check.' : 'Close unconfirmed. Press Close as stale to check.' });
    }
    if (this.current() && samePin(request.expected.authority, this.authority())) {
      changed();
      this.refresh(row.ask_id);
      if (saved && reopening) this.restoreChoiceFocus(key, group.ownerDocument);
    }
  }

  restoreChoiceFocus(key, doc) {
    const hint = this.reopenFocus;
    if (!hint?.approved || hint.key !== key) return;
    const old = hint.group.deref(), focus = doc.activeElement, oldSurface = hint.surface;
    const card = oldSurface?.closest('.message-card');
    const focusReturnedToCard = Boolean(card && focus?.matches('.message-card') && focus.dataset.id === card.dataset.id);
    if (focus !== doc.body && focus !== oldSurface && !focusReturnedToCard && !old?.contains(focus)) {
      this.reopenFocus = null;
      return;
    }
    const reader = oldSurface?.closest('#reader') ?? null;
    const surfaceKind = choiceSurfaces.find(selector => oldSurface?.matches(selector));
    const groups = [...doc.querySelectorAll(`[data-choice-key="${CSS.escape(key)}"]`)].filter(candidate =>
      paintRow.has(candidate) && candidate.dataset.waitingChoice === 'true' && candidate.getClientRects().length &&
      candidate.closest('#reader') === reader);
    const replacement = groups.find(candidate => choiceSurface(candidate) === oldSurface) ??
      groups.find(candidate => surfaceKind && choiceSurface(candidate)?.matches(surfaceKind));
    if (!replacement) return;
    const first = replacement.querySelector('button.cover-answer:not(:disabled), button.ask-choice-chip:not(:disabled)') ??
      choiceSurface(replacement)?.querySelector('button[data-react="yes"]:not(:disabled), button.cover-answer:not(:disabled)') ??
      replacement.querySelector('.ask-choice-close:not(:disabled)');
    if (first) {
      first.focus({ preventScroll: true });
      this.reopenFocus = null;
    }
  }

  async checkEditedChoice(row, changed, group) {
    const previous = this.state(row), request = previous?.request;
    if (!this.current() || row.can_reply_after_edit !== true || !request || previous.busy ||
        request.expected.message_revision !== row.revision) return;
    const key = keyOf(row), anchor = group ? new WeakRef(group) : previous.anchor;
    const pending = { request, archive: previous.archive, busy: true, anchor, feedback: previous.feedback };
    this.states.set(key, pending);
    changed();
    const pinned = () => samePin(request.expected.authority, this.authority());
    const receipt = pinned() ? await this.readChoiceReceipt(request) : null;
    if (this.state(row) !== pending) return;
    const exact = pinned() && exactOperation(receipt, request);
    const unknown = exact && receipt.status === 'unknown' && receipt.recorded === false && Object.keys(receipt).length === 4;
    const rejected = exact && receipt.kind === request.kind && receipt.status === 'rejected' &&
      receipt.recorded === true && Boolean(receipt.error?.code);
    const reply = exact && savedChoice(receipt, request, row);
    if (reply && !this.removed(reply)) {
      recordAnswerForWaitCount(pending.feedback, reply, receipt.result.reply_commit_seq);
      this.states.set(key, { reply, ordinal: request.args.ordinal, changed, anchor, feedback: pending.feedback });
      finishAnswerFeedback(pending.feedback, 'saved', reply);
      const note = answerWriting.get(request);
      if (note) await note.committed();
    }
    else if (unknown || rejected || reply) {
      // Core has already fenced this choice revision with the newer Ask edit.
      this.states.delete(key);
      finishAnswerFeedback(pending.feedback, 'clear');
    } else this.states.set(key, { request, archive: pending.archive, checkFailed: true, anchor, feedback: pending.feedback });
    if (this.current()) changed();
    if (!reply || !pinned() || this.removed(reply)) return;
    const doc = group?.ownerDocument ?? pending.feedback?.doc;
    if (receipt.result.archived) {
      const archive = pending.archive;
      archive?.(receipt.result);
      const toast = choiceUndo(doc, pinned, archive);
      confirmDone({ api: this.api, instanceId: this.instanceId, authority: request.expected.authority,
        current: pinned, refresh: this.refresh, row, doc, doneFiling: this.doneFiling, archive, toast }, receipt.result);
    } else if (receipt.result.wiki_record) this.recordedFact(doc, receipt, request, pinned);
    this.refresh(row.ask_id);
  }
}

const paintRow = new WeakMap();
const noticeKeys = new WeakMap();
const choiceLayouts = new WeakMap();
const choiceObservers = new WeakMap();

function watchChoiceShape(group, chips) {
  const doc = group.ownerDocument;
  const Resize = doc.defaultView?.ResizeObserver;
  if (!Resize) return () => {};
  let observer = choiceObservers.get(doc);
  if (!observer) {
    const resized = entries => {
      const landing = swipeLanding(doc.defaultView);
      if (landing) return void landing.then(() => resized(entries));
      for (const { target } of entries) {
        if (target.isConnected) choiceLayouts.get(target)?.();
        else observer.unobserve(target);
      }
    };
    observer = new Resize(resized);
    choiceObservers.set(doc, observer);
  }
  let width = 0;
  const layout = (changed = false) => {
    const available = group.clientWidth;
    if (!available || available === width && !changed) return;
    width = available;
    // Measure with the normal chip's padding. The wider padding for a block
    // must not make an option remain wrapped after the viewport grows.
    for (const chip of chips) chip.removeAttribute('data-wrapped');
    const wrapped = chips.map(chip => {
      const fragments = [...chip.children].flatMap(words => [...words.getClientRects()]).filter(rect => rect.width > 0);
      return fragments.some(rect => rect.top >= fragments[0].bottom - 1);
    });
    for (const [index, chip] of chips.entries()) chip.toggleAttribute('data-wrapped', wrapped[index]);
  };
  choiceLayouts.set(group, layout);
  observer.observe(group);
  return () => layout(true);
}

function showUpdate(doc, key) {
  // The archive flight briefly clones cards with the same choice key.
  const groups = [...doc.querySelectorAll(`[data-choice-key="${CSS.escape(key)}"]`)].filter(group => paintRow.has(group));
  const notices = groups.filter(group => paintRow.get(group).words());
  let keys = noticeKeys.get(doc);
  if (!keys) noticeKeys.set(doc, keys = new Set());
  if (notices.length) keys.add(key);
  else keys.delete(key);
  const reader = doc.querySelector('#reader:modal');
  const shown = notices.filter(group => (!reader || reader.contains(group)) && group.getClientRects().length);
  const { innerHeight, innerWidth } = doc.defaultView;
  const inView = shown.filter(group => {
    const { top, bottom, left, right } = group.getBoundingClientRect();
    return bottom > 0 && top < innerHeight && right > 0 && left < innerWidth;
  });
  const copies = inView.length ? inView : shown;
  const focus = doc.activeElement;
  const surface = focus?.closest('.message-card, .dossier-cover');
  const preferred = copies.find(group => paintRow.get(group).anchor() === group);
  const active = preferred ?? copies.find(group => group.contains(focus)) ??
    copies.find(group => surface?.contains(group)) ?? copies[0];
  let drawnReply;
  for (const group of groups) {
    const reply = paintRow.get(group).paint(group === active);
    if (reply && (!reader || reader.contains(group)) && !group.closest('[hidden], [inert]')) drawnReply = reply;
  }
  return drawnReply;
}

export function repaintChoiceNotices(doc) {
  for (const key of noticeKeys.get(doc) ?? []) showUpdate(doc, key);
}

function text(doc, words, className = '') {
  const element = doc.createElement('span');
  element.className = className; element.textContent = words;
  return element;
}

function reviewButton(doc, label, action, status, className = 'ask-choice-chip') {
  const button = doc.createElement('button');
  button.type = 'button';
  button.className = className;
  button.textContent = label;
  button.onclick = async event => {
    event.stopPropagation();
    if (button.disabled) return;
    button.disabled = true;
    status.textContent = '';
    try { await action(); }
    catch (error) { status.textContent = error.message; }
    finally { button.disabled = false; }
  };
  return button;
}

export function askReview(doc, review, context) {
  const { ask, check, now, inSettled = false } = review;
  const { nameOf = id => id, readOnly, current = () => true } = context;
  const owner = readOnly ? null : context.choices ?? runtime?.();
  const status = text(doc, '', 'ask-review-notice');
  status.setAttribute('role', 'status');
  const perform = (key, kind, target, args = {}, expected = {}) =>
    current() && owner?.review(JSON.stringify([ask.id, check.reader_id, kind, key]), kind, target, args, expected);
  const name = nameOf(check.author_id);
  if (check.closed_ms != null) {
    watchAskReviewAge(doc, check.closed_ms + checkDayLimit);
    const line = doc.createElement('div');
    line.className = 'ask-review-closed';
    const heading = text(doc, 'Closed without an answer', 'ask-review-heading');
    const label = text(doc, `${name} didn't say whether it's still needed, so this closed `, 'ask-review-line');
    label.append(spokenNode(check.closed_ms, 'at', doc), context.viewer === check.reader_id
      ? ". You didn't answer, and nothing was decided."
      : `. ${nameOf(check.reader_id)} didn't answer, and nothing was decided.`);
    line.append(heading, label);
    if (check.can_reply && owner) {
      const choices = doc.createElement('div');
      choices.className = 'ask-review-actions';
      choices.hidden = true;
      const expand = reviewButton(doc, 'Answer anyway', () => {
        choices.hidden = !choices.hidden;
        expand.setAttribute('aria-expanded', String(!choices.hidden));
        if (!choices.hidden) choices.querySelector('button')?.focus();
      }, status);
      expand.setAttribute('aria-expanded', 'false');
      for (const label of check.options ?? []) {
        choices.append(reviewButton(doc, label, async () => {
          const sent = await perform(label, 'message.post', { topic_id: ask.topic_id },
            { body: label, reply_to: ask.id, intent: 'tell', addressees: [check.author_id] });
          if (sent) {
            choices.hidden = true;
            expand.setAttribute('aria-expanded', 'false');
            status.textContent = 'Reply sent.';
            expand.focus();
          }
        }, status));
      }
      choices.append(reviewButton(doc, 'Other…', () => {
        if (current()) return context.reviewReply ? context.reviewReply(ask, choices.lastChild)
          : owner.other({ ask_id: ask.id, text: ask.body }, choices.lastChild);
      }, status, 'ask-choice-chip ask-choice-other'));
      line.append(expand, choices, status);
    }
    if (inSettled || now - check.closed_ms < checkDayLimit) return { line };
    const settled = doc.createElement('details');
    settled.className = 'ask-review-settled';
    const summary = doc.createElement('summary');
    summary.textContent = 'Settled';
    settled.append(summary, line);
    return { line: settled };
  }
  const line = text(doc, '', 'ask-review-line');
  if (check.confirmed_ms != null) {
    const label = doc.createElement('strong');
    label.textContent = 'Still needed';
    label.className = 'ask-review-kept';
    line.append(label, ` · ${name}, `, timeNode(check.confirmed_ms, doc));
    if (check.reason) line.append(`: “${check.reason}”`);
  } else if (check.checked_ms != null) {
    line.textContent = context.viewer === check.reader_id ? `Asked ${name} if it's still needed · `
      : `${nameOf(check.reader_id)} asked ${name} if it's still needed · `;
    line.append(timeNode(check.checked_ms, doc));
    if (check.can_pull_back && owner) {
      const pull = reviewButton(doc, 'Pull back', () => perform(check.question_id, 'for_you.uncheck',
        { ask_id: ask.id }, {}, { checking_question_id: check.question_id }), status, 'ask-choice-chip ask-review-pull');
      line.append(' · ', pull, status);
    }
  }
  const position = check.confirmed_ms != null ? 'before' : 'after';
  if (!check.can_check || !owner || ask.question?.snoozed?.some(timer => timer.actor_id === check.reader_id)) return { position, line: line.childNodes.length ? line : null };
  const wait = { ...ask, ...check, ask_id: ask.id };
  const since = askSinceMs(wait);
  watchAskReviewAge(doc, since + checkFreshLimit, since + checkDayLimit);
  const tier = askCheckTier({ wait }, now);
  const button = reviewButton(doc, 'Still needed?', () => perform(check.question_id ?? 'check',
    'for_you.check', { ask_id: ask.id }), status, 'ask-choice-chip ask-review-trigger for-you-still-needed');
  if (tier === 'fresh') {
    button.replaceChildren(glyph('still-needed', doc, 14));
    button.setAttribute('aria-label', 'Ask if still needed');
    button.classList.add('ask-review-fresh');
  } else if (tier === 'yellow') button.classList.add('for-you-still-needed-aged');
  watchAnswerFeedback(button, () => {
    const feedback = answerFeedback(doc, ask.id, check.reader_id, ask.revision);
    button.disabled = Boolean(feedback && feedback.phase !== 'refused');
  });
  return { button, position, line: line.childNodes.length ? line : null, status };
}

export function snoozeLines(doc, timers, context) {
  return (timers ?? []).map(timer => {
    const until = snoozeTime(timer.until_ms);
    const name = context.nameOf?.(timer.actor_id) ?? timer.actor_id;
    const words = timer.actor_id === context.viewer ? 'You snoozed this until ' + until
      : name + ' snoozed this until ' + until + ' · not waiting on them until then';
    const line = text(doc, words, 'ask-snooze-line');
    line.prepend(glyph('clock', doc, 15));
    return line;
  });
}

export function noResponseChip(doc, row, owner, current, hide, answering) {
  learnReopenedWait(doc, row);
  const chip = staleButton(doc, 'No reply needed', 'ask-choice-chip ask-choice-other ask-no-response');
  chip.onclick = event => {
    event.stopPropagation();
    if (current()) return owner.closeNoResponse(doc, row, answering?.());
  };
  watchAnswerFeedback(chip, () => {
    const state = answerFeedback(doc, row.ask_id, row.actor_id, row.revision);
    const clearing = state?.phase === 'sending' || state?.phase === 'saved';
    if (hide) hide.toggleAttribute('data-quiet-closing', clearing);
    chip.disabled = clearing;
    chip.textContent = state?.retry ? 'Retry' : 'No reply needed';
    if (state?.words) chip.title = state.words;
    else chip.removeAttribute('title');
  });
  return chip;
}

export function noResponseLine(doc, entry, context, owner) {
  const words = entry.by === context.viewer ? 'You marked this as needing no reply'
    : (context.nameOf?.(entry.by) ?? entry.by) + " marked this as needing no reply. Reopen if that's wrong.";
  const line = text(doc, words, 'ask-review-actions ask-snooze-line ask-no-response-line');
  if (owner && entry.can_reopen) {
    const status = text(doc, '', 'ask-review-notice');
    status.setAttribute('role', 'status');
    const button = reviewButton(doc, 'Reopen', async () => {
      if (!line.isConnected || context.current && !context.current()) return;
      const reply = entry.reply_id;
      const saved = await owner.review('reopen:' + reply, 'message.reopen_stale', { message_id: entry.ask_id },
        { reply_id: reply }, {}, receipt => receipt.kind === 'message.reopen_stale' && receipt.recorded &&
          receipt.result?.message_id === entry.ask_id && receipt.result.reply_id === reply && receipt.result.removal?.kind === 'retracted');
      if (saved) {
        clearAnswerFeedbackReply(doc, reply);
        line.hidden = true;
      }
    }, status, 'ask-choice-chip ask-choice-other ask-reopen-no-response');
    line.append(button, status);
  }
  return line;
}

// A CLI wait can retain the Markdown marks from a one-line heading.
function choicePrompt(text, messageCard) {
  if (!messageCard || !text?.trimStart().startsWith('#')) return text;
  const blocks = parseBlocks(text);
  return blocks.length === 1 && blocks[0].kind === 'heading' ? blocks[0].words.text : text;
}

// Only the extra heading can be omitted. The card keeps its original words,
// including the reply context, other paragraphs, links and quote offsets.
function cardHasQuestion(ask, row) {
  if (!row?.text || !ask?.body) return false;
  const body = replyWords(ask.body, ask.reply_basis, ask.author_kind === 'agent' && Boolean(ask.reply_to));
  const prompt = row.text.trim();
  const partial = ask.preview === true;
  if (!partial && body.trim() === prompt) return true;
  // Compare complete prose blocks. A matching quote, list item or code
  // example is not the question. Never discard a destination only the
  // heading supplies, even when its label matches the body's words.
  const question = withoutInlineEmphasis(prompt);
  const matches = words => withoutInlineEmphasis(words) === question ||
    words.includes('](') && withoutInlineEmphasis(words, { linkLabels: true }) === question;
  // aim_next.cli._ask_wait_text joins consecutive lines, including heading
  // marks, but drops leading addresses. Never join across a missing block.
  const lines = [];
  const finishParagraph = () => {
    const found = lines.length > 0 && matches(lines.join(' '));
    lines.length = 0;
    return found;
  };
  let end = 0;
  for (const block of parseBlocks(body, { partial })) {
    if (block.kind !== 'paragraph' && block.kind !== 'heading') continue;
    if (!/^\r?\n$/.test(body.slice(end, block.start)) && finishParagraph()) return true;
    // The last line can be cut even when the visible prefix matches.
    if (partial && block.end === body.length) return false;
    end = block.end;
    const raw = body.slice(block.start, end).trim();
    if (matches(block.words.text.trim()) || block.kind === 'heading' && matches(raw)) return true;
    for (const line of joinInlineCodeLines(raw).split('\n')) {
      const words = line.trim().replace(/^(?:@[\p{L}\p{N}_.-]+[,:]?(?:\s+|$))+/u, '');
      if (words && !words.startsWith('>')) lines.push(words);
      else if (finishParagraph()) return true;
    }
  }
  return finishParagraph();
}

export function paintChoiceRows(host, rows, context, { showQuestion = true, messageCard = false, ask = null, checks = [] } = {}) {
  if (messageCard && rows.length === 1 && cardHasQuestion(ask, rows[0])) showQuestion = false;
  const now = clock.now();
  const times = checks.map(check => check.closed_ms == null
    ? askCheckTier({ wait: { ...ask, ...check, ask_id: ask.id } }, now) : now - check.closed_ms >= checkDayLimit);
  const key = JSON.stringify([context.viewer, rows, showQuestion, messageCard, context.readOnly, context.replyAfterEdit, checks, times, ask?.id,
    ask?.revision, ask?.question?.can_close_no_response, ask?.question?.no_response_retracted_through, ask?.question?.no_response, ask?.question?.no_responses,
    ask?.question?.can_reopen, ask?.question?.snoozed, canSnooze(ask?.question, context.viewer)]);
  if (host.dataset.key === key) return;
  host.dataset.key = key;
  const doc = host.ownerDocument;
  const panels = [];
  const owner = !context.readOnly && snoozeOwner(context.choices);
  const eligible = Boolean(owner && canSnooze(ask?.question, context.viewer) && !hasDismissOnlyChat(rows, context.viewer));
  panels.push(...snoozeLines(doc, ask?.question?.snoozed, context));
  let offered = false;
  const reviews = new Map(checks.map(check => [check.reader_id, askReview(doc, { ask, check, now }, context)]));
  for (const row of rows) {
    const review = reviews.get(row.actor_id);
    const group = choiceControls(doc, row, { ...context, review, snooze: eligible, messageCard,
      otherLabel: eligible ? 'Reply…' : context.otherLabel });
    if (eligible && group?.querySelector('.ask-snooze')) offered = true;
    if (!group) continue;
    const panel = doc.createElement('div');
    panel.className = 'ask-choice-panel';
    if (showQuestion) {
      const question = doc.createElement('p');
      question.className = 'ask-choice-question';
      literalWords(question, withoutInlineEmphasis(choicePrompt(row.text, messageCard)), row.revision, { copyCode: true, namedLinks: messageCard });
      panel.append(question);
    }
    if (review?.line && review.position === 'before') panel.append(review.line);
    panel.append(group);
    if (review?.line && review.position !== 'before') panel.append(review.line);
    reviews.delete(row.actor_id);
    panels.push(panel);
  }
  if (eligible && !offered) {
    const actions = text(doc, '', 'ask-review-actions');
    if (ask.question.can_answer_by_reply && context.reviewReply) {
      const button = doc.createElement('button');
      button.type = 'button';
      button.className = 'ask-choice-chip ask-choice-other';
      button.textContent = 'Reply…';
      button.onclick = () => context.reviewReply(ask, button);
      actions.append(button);
    }
    const current = context.current ?? (() => actions.isConnected);
    actions.append(snoozeChip(doc, ask.id, owner, current));
    if (ask.question.can_close_no_response) actions.append(noResponseChip(doc, {
      ask_id: ask.id, actor_id: context.viewer, revision: ask.revision, can_close_no_response: true,
      no_response_retracted_through: ask.question.no_response_retracted_through,
    }, owner, current, actions, context.answering));
    panels.push(actions);
  }
  if (ask?.question?.no_response) {
    const question = ask.question;
    const entries = question.no_responses ?? [{ ...question.no_response, can_reopen: question.can_reopen }];
    for (const entry of entries) panels.push(noResponseLine(doc, { ...entry, ask_id: ask.id }, context, owner));
  }
  for (const review of reviews.values()) {
    if (review.line) panels.push(review.line);
    if (review.button) {
      const actions = text(doc, '', 'ask-review-actions');
      actions.append(review.button, review.status);
      panels.push(actions);
    }
  }
  host.replaceChildren(...panels);
  host.hidden = panels.length === 0;
}

export function choiceControls(doc, row, { viewer, nameOf = id => id, readOnly = false, choices, messageCard = false,
  current = () => true, replyAfterEdit = false, answering, committing, otherReply, withCoverNote, withCoverReply, review, chatCard, snooze = false,
  inlineClose = false, leadingControls = [], otherLabel = otherReply ? 'Reply…' : 'Other…', showLiteralDefault = true, showReason = true, optionsOnly = false } = {}) {
  if (!hasChoiceOptions(row)) return null;
  const owner = readOnly ? null : choices ?? runtime?.(), group = text(doc, '', 'ask-choice-group');
  const answer = row.answer;
  const stale = answer?.kind === 'stale';
  const canClose = !answer && row.can_close_stale === true && row.actor_id === viewer && Boolean(owner);
  const canReopen = stale && row.can_reopen_stale === true && Boolean(owner);
  // Only the corner × needs a positioning wrapper. Cover actions wrap with the choices.
  const lines = canClose && !inlineClose ? text(doc, '', 'ask-choice-lines') : group;
  if (lines !== group) group.append(lines);
  const actionable = !answer && row.can_choose === true && row.actor_id === viewer &&
    Number.isSafeInteger(row.revision) && row.revision > 0 && Boolean(owner);
  const edited = replyAfterEdit && row.can_reply_after_edit === true;
  const otherActionable = actionable || (edited && row.actor_id === viewer && !answer && Boolean(owner));
  const defaultOrdinal = optionsOnly ? -1 : row.options.indexOf(row.default), defaultWords = '\u00a0· default';
  group.setAttribute('role', 'group');
  group.setAttribute('aria-label', withoutInlineEmphasis(choicePrompt(row.text, messageCard), { linkLabels: messageCard }));
  const key = keyOf(row), settled = owner?.learn(row);
  const controls = [...leadingControls];
  let other, close, reopen, timer;
  const buttons = row.options.map((option, ordinal) => {
    const chip = doc.createElement(actionable ? 'button' : 'span');
    chip.className = 'ask-choice-chip';
    const done = ordinal === row.closes;
    const selected = answer?.ordinal === ordinal;
    const choiceWords = done ? option.replace(/\s*·[\s\u00a0]*Mark done$/iu, '') || option : option;
    const words = selected ? '✓ ' + (answer.option ?? option) : option;
    const label = text(doc, done ? choiceWords : words, 'ask-choice-label');
    chip.dataset.option = option;
    if (done) {
      const check = glyph('seat-done', doc, 15);
      label.prepend(check);
      chip.dataset.marksDone = '';
      const action = choiceWords === option ? '' : ', and mark this dossier done';
      const accessibleChoice = choiceWords + action;
      if (actionable) chip.setAttribute('aria-label', accessibleChoice);
      else {
        if (selected) label.prepend(text(doc, 'Chosen option. ', 'sr-only'));
        if (action) label.append(text(doc, action, 'sr-only'));
      }
    }
    const suffix = text(doc, !answer && ordinal === defaultOrdinal ? defaultWords : '', 'ask-choice-suffix');
    if (answer) chip.dataset.result = selected ? 'chosen' : 'other';
    chip.append(label, suffix);
    if (actionable) {
      chip.type = 'button'; controls.push(chip);
      chip.onclick = event => {
        event.stopPropagation();
        if (!current()) return;
        const send = writing => current() &&
          owner.choose(row, ordinal, () => showUpdate(doc, key), group, answering?.(), committing?.(), writing);
        return withCoverNote ? withCoverNote(chip, send, true) : send();
      };
    } else chip.setAttribute('aria-disabled', 'true');
    lines.append(chip);
    return { chip, suffix };
  });
  const dismissOnly = isDismissOnlyChat(row);
  if (otherActionable && !optionsOnly && !dismissOnly) {
    other = doc.createElement('button');
    other.type = 'button'; other.className = 'ask-choice-chip ask-choice-other';
    other.textContent = otherLabel;
    other.onclick = event => {
      event.stopPropagation();
      if (!current()) return;
      const state = owner.state(row);
      if (edited && state?.request) return owner.checkEditedChoice(row, () => showUpdate(doc, key), group);
      if (!state?.request && !state?.reply && !owner.staleState(row)?.request) {
        const reply = drafted => otherReply ? otherReply(row, other, drafted) : owner.other(row, other, drafted);
        return withCoverReply ? withCoverReply(other, row, reply) : reply();
      }
    };
    controls.push(other); lines.append(other);
  }
  if (snooze && !dismissOnly && (otherActionable || (inlineClose && canClose))) {
    timer = snoozeChip(doc, row.ask_id, owner, current);
    controls.push(timer);
    lines.append(timer);
  }
  if (canClose) {
    close = staleButton(doc, inlineClose ? 'Close as stale' : '×', 'ask-choice-close');
    close.setAttribute('aria-label', 'Close as stale');
    close.onclick = event => {
      event.stopPropagation();
      if (current()) return owner.changeStale(row, group, () => showUpdate(doc, key));
    };
    if (inlineClose) {
      close.classList.add('ask-choice-chip');
      controls.push(close);
      lines.append(close);
    }
  }
  if (!dismissOnly && review?.button) {
    lines.append(review.button);
    controls.push(review.button);
    group.append(review.status);
  }
  for (const button of controls) {
    button.onkeydown = event => {
      event.stopPropagation();
      const direction = { ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 }[event.key];
      if (!direction) return;
      event.preventDefault();
      const enabled = controls.filter(each => !each.disabled), cursor = enabled.indexOf(button);
      if (cursor >= 0) enabled[(cursor + direction + enabled.length) % enabled.length].focus();
    };
  }
  if (close && !inlineClose) lines.append(close);
  if (stale) {
    const status = text(doc, 'Closed as stale', 'ask-choice-status');
    if (Number.isSafeInteger(answer.at_ms)) status.append(' · ', timeNode(answer.at_ms, doc));
    if (canReopen) {
      reopen = staleButton(doc, 'Reopen', 'ask-choice-reopen');
      reopen.onclick = event => {
        event.stopPropagation();
        if (current()) return owner.changeStale(row, group, () => showUpdate(doc, key));
      };
      status.append(' · ', reopen);
    }
    group.append(status);
  } else if (answer) {
    const attribution = text(doc, 'answered by ' + nameOf(answer.actor_id), 'ask-choice-detail');
    if (Number.isSafeInteger(answer.at_ms)) attribution.append(' · ', timeNode(answer.at_ms, doc));
    group.append(attribution);
  } else if (!optionsOnly) {
    const detail = [row.record_undone ? 'Undone · back in Proposed' : '',
      edited ? 'Edited after asking. Reply in words.' : '',
      row.default == null ? 'No default promised' : showLiteralDefault && defaultOrdinal < 0 ? 'Default: ' + row.default : '',
      showReason && row.reason].filter(Boolean);
    if (detail.length) group.append(text(doc, detail.join(' · '), 'ask-choice-detail'));
  }
  const layout = watchChoiceShape(group, buttons.map(({ chip }) => chip));
  if (actionable && row.group_chat) {
    const chips = buttons.map(({ chip }) => chip);
    for (const chip of chips) {
      chip.disabled = true;
      chip.onclick = null;
    }
    import('./imessage-chats.mjs').then(({ bindChatAsk }) =>
      bindChatAsk(group, row, owner, current, chips, chatCard)).catch(() => {
      group.append(text(doc, 'Open Group chats in Settings to review this chat.', 'ask-choice-status'));
    });
    return group;
  }
  if (otherActionable || canClose || canReopen) {
    const status = text(doc, '', 'ask-choice-status'); status.setAttribute('role', 'status'); group.append(status);
    const feedback = () => answerFeedback(doc, row.ask_id, viewer, row.revision);
    const retryState = () => owner.state(row) ?? feedback()?.recovery;
    const retry = staleButton(doc, 'Retry', 'ask-choice-retry');
    retry.hidden = true;
    retry.onclick = event => {
      event.stopPropagation();
      if (!current() || !actionable || retry.hidden) return;
      const state = retryState(), request = state?.request ?? state?.retry;
      if (!state?.canRetry || !request || state.revision !== row.revision) return;
      // The request survives navigation. The callbacks must belong to
      // the copy where Retry was pressed, including a reopened Reader.
      return owner.choose(row, request.args.ordinal, () => showUpdate(doc, key), group,
        answering?.(), committing?.(), null, request);
    };
    group.append(retry);
    const words = () => {
      const state = retryState();
      const staleAct = owner.staleState(row);
      // A duplicate summary without the action must not take the only retry notice.
      if (staleAct?.notice && (close || reopen)) return staleAct.notice;
      if (!edited || !state?.request) return state?.notice ?? '';
      return state.checkFailed ? 'Couldn’t check the earlier choice. Try again.' : 'The earlier choice is unconfirmed.';
    };
    const paint = (active = false) => {
      const state = retryState(), ordinal = state?.request?.args.ordinal;
      const staleAct = owner.staleState(row), stalePending = staleAct?.busy || staleAct?.done || staleAct?.request;
      const local = feedback();
      const selected = local?.selection ?? state?.ordinal ?? ordinal;
      const chosen = Number.isSafeInteger(selected) && (local || state?.busy || state?.reply || state?.request);
      const busy = local?.phase === 'sending' || state?.busy;
      const saved = local?.phase === 'saved' || state?.reply;
      const unresolved = local?.phase === 'uncertain' || state?.request;
      const inCover = actionable && withCoverNote && Number.isSafeInteger(selected) && (busy || saved);
      for (const [index, { chip, suffix }] of (actionable ? buttons.entries() : [])) {
        if (chosen) chip.dataset.result = index === selected ? 'chosen' : 'other';
        else delete chip.dataset.result;
        chip.disabled = Boolean(stalePending || busy || saved || unresolved && index !== selected);
        const tail = (!chosen || inCover) && index === defaultOrdinal ? defaultWords : '';
        if (suffix.textContent !== tail) suffix.textContent = tail;
        if (chip.dataset.marksDone !== undefined) {
          if (tail) chip.setAttribute('aria-description', 'Default option');
          else chip.removeAttribute('aria-description');
        }
      }
      const check = edited && Boolean(state?.request);
      if (other) {
        if (chosen) other.dataset.result = 'other'; else delete other.dataset.result;
        other.textContent = check ? (state.busy ? 'Checking answer…' : 'Check answer') : otherLabel;
        other.disabled = Boolean(stalePending || busy || saved || unresolved && !check);
      }
      if (timer) timer.disabled = Boolean(stalePending || busy || saved || unresolved);
      retry.hidden = !active || !actionable || state?.revision !== row.revision || !state?.canRetry;
      if (close) close.disabled = Boolean(staleAct?.busy || staleAct?.done || busy || saved || unresolved);
      if (reopen) reopen.disabled = Boolean(staleAct?.busy || staleAct?.done);
      const notice = inCover ? 'You · ' + row.options[selected] : active ? words() : '';
      const phase = local?.phase ?? (state?.refused !== undefined ? 'refused' : null);
      group.toggleAttribute('data-answer-sending', Boolean(busy));
      group.toggleAttribute('data-choice-answered', Boolean(inCover));
      paintAnswerStatus(status, inCover ? 'chosen' : phase, notice);
      layout();
      if (actionable && saved && !busy && group.isConnected && current() &&
          buttons[selected]?.chip.dataset.result === 'chosen') return local?.replyId ?? state?.reply;
    };
    group.dataset.choiceKey = key;
    group.dataset.waitingChoice = String(!answer && row.actor_id === viewer && (actionable || canClose));
    paintRow.set(group, { words, anchor: () => (owner.staleState(row) ?? owner.state(row))?.anchor?.deref(), paint });
    paint();
    if (group.dataset.waitingChoice === 'true' && owner.reopenFocus?.key === key) {
      queueMicrotask(() => owner.restoreChoiceFocus(key, doc));
    }
  }
  if (settled || otherActionable && (owner.state(row) || answerFeedback(doc, row.ask_id, viewer, row.revision)?.recovery) ||
      owner?.staleState(row)) queueMicrotask(() => showUpdate(doc, key));
  return group;
}

function staleButton(doc, label, className) {
  const button = doc.createElement('button');
  button.type = 'button';
  button.textContent = label;
  button.className = className;
  button.onkeydown = event => event.stopPropagation();
  return button;
}
