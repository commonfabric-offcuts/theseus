import { attemptOf, notTaken, NOT_TAKEN, unconfirmed } from './api.mjs';
import { swipeLanding } from './after-paint.mjs';
import { clock, spokenNode, timeNode } from './times.mjs';
import { samePin } from './upload-state.mjs';
import { canSnooze, snoozeChip, snoozeTime } from './ask-snooze.mjs';
import { glyph } from './glyphs.mjs';
import { literalWords, withoutInlineEmphasis } from './message-format.mjs';
import { askCheckTier, askSinceMs, checkDayLimit, checkFreshLimit, watchAskReviewAge } from './ask-check-age.mjs';
import { prepareDetachedDone } from './mark-done.mjs';
import { showDossierUndo } from './dossier-undo-notice.mjs';
import { ANSWER_UNCONFIRMED, answerWriting, answerFeedback, startAnswerFeedback, finishAnswerFeedback, clearAnswerFeedbackReply,
  answerRefusal, paintAnswerMark, paintAnswerStatus, recordAnswerForWaitCount, watchAnswerFeedback } from './answer-feedback.mjs';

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
export const hasChoiceOptions = row => Boolean(row?.ask_id && Array.isArray(row.options) &&
  (row.can_close_stale || row.answer?.kind === 'stale' || row.options.length &&
    (typeof row.can_choose === 'boolean' || row.answer?.kind === 'choice')));

const choiceSurfaces = ['.dossier-cover', '.cover-pills', '.message-card', '.agent-card-waits',
  '.for-you-window', '#reader'];
const choiceSurface = group => group.closest(choiceSurfaces.join(', '));

// One press and one saved operation belong to the Ask and addressed person,
// whether they press in a cover or in the Reader.
export class AskChoices {
  constructor({ api, instanceId, authority, human = true, current = () => true, removed = () => false, refresh = () => {},
    other = () => {}, prepareArchive = () => null, doneFiling, choiceFollowUp }) {
    Object.assign(this, { api, instanceId, authority, human, current, removed, refresh, other, prepareArchive, doneFiling, choiceFollowUp });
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
    if (state && (confirmed || state.request && row.revision > state.request.expected.message_revision)) {
      if (confirmed && state.feedback?.showingSaved && state.reply === row.answer.reply_id) {
        state.confirmedDuringHold = true;
        return;
      }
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
      if (!confirmed && row.can_reply_after_edit && state.busy) state.edited = true;
      finishAnswerFeedback(state.feedback, 'clear');
      if (confirmed && row.answer.reply_id === state.reply && state.afterPaint) queueMicrotask(state.afterPaint);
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
  async readChoiceReceipt(request) {
    try {
      return await this.api.view('operation', { operation_id: request.operation_id }, { readClass: 'foreground' });
    } catch {
      return null;
    }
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
  async choose(row, ordinal, changed, group, answered, committed, writing) {
    const key = keyOf(row), previous = this.state(row), doc = group?.ownerDocument;
    const shared = answerFeedback(doc, row.ask_id, row.actor_id, row.revision);
    if (shared?.phase === 'sending' || shared?.phase === 'saved') return;
    if (!this.current() || row.can_choose !== true || this.staleState(row)?.request || previous?.busy || previous?.reply ||
        !Number.isSafeInteger(ordinal) || ordinal < 0 || ordinal >= row.options.length) return;
    const followUp = this.choiceFollowUp?.(row, ordinal);
    // For you settles on the receipt and removes the row. It won't necessarily
    // paint the saved reply, so don't leave its navigation waiting for learn().
    const followOnCommit = Boolean(committed && followUp);
    const complete = followUp ? async receipt => {
      const follow = await followUp(receipt);
      await answered?.(receipt, { followUp: Boolean(follow) });
      return follow?.();
    } : answered;
    const uncertain = previous?.request ?? (shared?.phase === 'uncertain' ? shared.request : null);
    let request = uncertain;
    if (request && !samePin(request.expected.authority, this.authority())) {
      this.states.delete(key);
      finishAnswerFeedback(previous?.feedback ?? shared, 'clear');
      changed();
      this.refresh(row.ask_id);
      return;
    }
    if (request && (request.kind !== 'message.choose' || request.args.ordinal !== ordinal ||
        request.expected.message_revision !== row.revision)) return;
    const retry = previous?.retry;
    if (!request && retry?.args.ordinal === ordinal && retry.expected.message_revision === row.revision &&
        samePin(retry.expected.authority, this.authority()) &&
        !writing && !answerWriting.has(retry)) request = retry;
    if (!request) {
      const { authority_id, authority_epoch } = this.authority();
      request = { v: 1, instance_id: this.instanceId, operation_id: crypto.randomUUID(), kind: 'message.choose',
        target: { message_id: row.ask_id }, expected: { message_revision: row.revision, authority: { authority_id, authority_epoch } },
        args: { ordinal, ...writing?.args } };
      if (writing) answerWriting.set(request, writing);
    }
    const note = answerWriting.get(request);
    const anchor = group ? new WeakRef(group) : previous?.anchor;
    const focus = doc?.activeElement;
    const pressed = group?.contains?.(focus) ? focus : null;
    const current = () => this.current() && samePin(request.expected.authority, this.authority());
    const closing = ordinal === row.closes;
    const archive = closing ? previous?.archive ?? shared?.archive ?? this.prepareArchive(row, group, current) : null;
    const pending = { request, archive, busy: true, notice: uncertain ? ANSWER_UNCONFIRMED : '', anchor };
    this.states.set(key, pending);
    pending.feedback = startAnswerFeedback(doc, row.ask_id, row.actor_id, row.revision, ordinal, changed, group);
    if (pending.feedback) pending.feedback.request = request;
    changed();
    let receipt, failure;
    if (closing && !archive && !uncertain) {
      pending.archive = await prepareDetachedDone({ api: this.api, instanceId: this.instanceId, authority: this.authority,
        current, refresh: this.refresh, row, group, doneFiling: this.doneFiling });
    }
    if (pending.feedback && pending.archive) pending.feedback.archive = pending.archive;
    if (current()) {
      try { receipt = await this.api.command(request); }
      catch (error) { failure = error; receipt = attemptOf(error)?.details; }
    }
    // A refused retry can leave the result of the earlier attempt unknown.
    const recordOption = /^record(?:ed)?(?: in .+)?$/iu.test(row.options[ordinal].trim());
    const recoverable = (note || pending.archive || followUp || recordOption) && (!receipt?.operation_id || failure && unconfirmed(failure) ||
      uncertain && !receipt.recorded);
    if (recoverable && current()) {
      const saved = await this.readChoiceReceipt(request);
      if (savedChoice(saved, request, row)) receipt = saved;
    }
    if (!current()) {
      if (this.state(row) === pending) this.states.delete(key);
      finishAnswerFeedback(pending.feedback, 'clear');
      return;
    }
    const reply = savedChoice(receipt, request, row);
    const accepted = reply && !this.removed(reply) && (!pending.confirmedReply || pending.confirmedReply === reply);
    if (accepted) recordAnswerForWaitCount(pending.feedback, reply, receipt.result.reply_commit_seq);
    const confirmChoice = (saved = receipt) => {
      if (saved.result.wiki_record) this.recordedFact(doc, saved, request, current);
      committed?.(saved);
      if (saved.result.archived) pending.archive?.(saved.result);
    };
    const keepUncertain = () => {
      const state = { request, archive: pending.archive, notice: ANSWER_UNCONFIRMED, anchor, feedback: pending.feedback };
      if (recoverable) state.reconcileChoice = async seen => {
        if (state.reconciling || !current()) return;
        state.reconciling = true;
        const saved = await this.readChoiceReceipt(request);
        state.reconciling = false;
        if (!current() || this.state(row) !== state || savedChoice(saved, request, row) !== seen || this.removed(seen)) return;
        recordAnswerForWaitCount(pending.feedback, seen, saved.result.reply_commit_seq);
        this.states.delete(key);
        finishAnswerFeedback(pending.feedback, 'clear');
        if (note) await note.committed();
        if (!current()) return;
        confirmChoice(saved);
        changed();
        this.refresh(row.ask_id);
        complete?.(saved);
      };
      this.states.set(key, state);
    };
    if (accepted && note) await note.committed();
    const afterPaint = accepted && complete ? () => {
      if (this.current() && !this.removed(reply)) return complete(receipt);
    } : null;
    const exact = exactOperation(receipt, request) && receipt.kind === request.kind;
    const recorded = exact && receipt.recorded === true;
    const refused = exact && ['rejected', 'retryable'].includes(receipt.status);
    const missed = refused ? notTaken({ receipt }) : failure && !receipt?.operation_id ? notTaken({ error: failure }) : null;
    if (this.state(row) !== pending) {
      // An edit can replace the row before the command returns. The original
      // writing still owns its refusal, guarded against newer drafts.
      if (refused && note) note.refused(uncertain && !recorded ? ANSWER_UNCONFIRMED :
        answerRefusal(receipt.error, missed?.kind, note).words);
      // A fresh read can paint this same answer before its command returns.
      if (pending.confirmedReply && pending.confirmedReply === reply) {
        finishAnswerFeedback(pending.feedback, accepted ? 'saved' : 'clear', reply);
        changed();
        await pending.feedback?.shown;
        if (accepted && current() && !this.removed(reply)) {
          confirmChoice();
          return afterPaint?.();
        }
        return;
      }
      if (!pending.confirmedReply) finishAnswerFeedback(pending.feedback, 'clear');
      if (pending.edited && !this.state(row) && exact && receipt.status === 'rejected' && receipt.error?.message) {
        this.states.set(key, { notice: answerRefusal(receipt.error).words, anchor });
        changed();
      }
      return;
    }
    const confirmedReply = pending.confirmedReply;
    if (!reply && confirmedReply && !this.removed(confirmedReply)) {
      // A current read has already confirmed this choice. Its saved state
      // survives a lost response, without passing off a read as a receipt.
      const confirmed = { reply: confirmedReply, ordinal, changed, anchor, feedback: pending.feedback };
      this.states.set(key, confirmed);
      finishAnswerFeedback(pending.feedback, 'saved', confirmedReply);
      changed();
      await pending.feedback?.shown;
      if (this.state(row) === confirmed) {
        if (recoverable) keepUncertain();
        else this.states.delete(key);
      }
      finishAnswerFeedback(pending.feedback, 'clear');
      if (current()) { changed(); this.refresh(row.ask_id); }
      return;
    }
    let saved;
    if (reply) {
      // An unsend can reach this page before the old choice receipt does.
      if (accepted) {
        saved = { reply, ordinal, changed, anchor,
          afterPaint: confirmedReply === reply || followOnCommit ? null : afterPaint, feedback: pending.feedback };
        this.states.set(key, saved);
      } else this.states.delete(key);
      finishAnswerFeedback(pending.feedback, accepted ? 'saved' : 'clear', reply);
    } else if (refused && recorded || !uncertain && missed && ['busy', 'restarted', 'conflict', 'refused'].includes(missed.kind)) {
      const { words: notice, canRetry } = answerRefusal(receipt?.error, missed?.kind, note);
      note?.refused(notice);
      this.states.set(key, { notice, canRetry, refused: ordinal, revision: row.revision, anchor, ...(missed.kind === 'busy' ? { retry: request } : {}) });
      finishAnswerFeedback(pending.feedback, 'clear');
    } else {
      // An unrecorded reply describes this attempt alone. An earlier attempt
      // may already have committed, so keep its exact command for the retry.
      keepUncertain();
      note?.refused(ANSWER_UNCONFIRMED);
      finishAnswerFeedback(pending.feedback, 'uncertain');
    }
    if (accepted) {
      changed();
      await pending.feedback?.shown;
    }
    if (current()) {
      // The confirming read may already have drawn the result during the
      // hold. Retire the local choice and complete that paint just once.
      const settledDuringHold = this.state(row) === saved && saved &&
        (saved.confirmedDuringHold || confirmedReply === reply);
      if (settledDuringHold) {
        this.states.delete(key);
        finishAnswerFeedback(pending.feedback, 'clear');
      }
      if (accepted && !this.removed(reply)) confirmChoice();
      changed();
      if (this.state(row)?.refused !== undefined && pressed?.isConnected &&
          (doc.activeElement === doc.body || doc.activeElement === pressed)) pressed.focus({ preventScroll: true });
      this.refresh(row.ask_id);
      if (accepted && (followOnCommit || confirmedReply === reply || settledDuringHold)) return afterPaint?.();
    }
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
    const exact = this.current() && pinned() && exactOperation(receipt, request);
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
    if (this.current()) {
      changed();
      if (reply && receipt.result.archived) {
        await pending.feedback?.shown;
        if (this.current() && pinned() && !this.removed(reply)) pending.archive?.(receipt.result);
      }
      if (reply && this.current()) this.refresh(row.ask_id);
    }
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
  for (const group of groups) paintRow.get(group).paint(group === active);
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

export function paintChoiceRows(host, rows, context, { showQuestion = true, ask = null, checks = [] } = {}) {
  const now = clock.now();
  const times = checks.map(check => check.closed_ms == null
    ? askCheckTier({ wait: { ...ask, ...check, ask_id: ask.id } }, now) : now - check.closed_ms >= checkDayLimit);
  const key = JSON.stringify([context.viewer, rows, showQuestion, context.readOnly, context.replyAfterEdit, checks, times, ask?.id, ask?.question?.snoozed, canSnooze(ask?.question, context.viewer)]);
  if (host.dataset.key === key) return;
  host.dataset.key = key;
  const doc = host.ownerDocument;
  const panels = [];
  const owner = !context.readOnly && snoozeOwner(context.choices);
  const eligible = Boolean(owner && canSnooze(ask?.question, context.viewer));
  panels.push(...snoozeLines(doc, ask?.question?.snoozed, context));
  let offered = false;
  const reviews = new Map(checks.map(check => [check.reader_id, askReview(doc, { ask, check, now }, context)]));
  for (const row of rows) {
    const review = reviews.get(row.actor_id);
    const group = choiceControls(doc, row, { ...context, review, snooze: eligible,
      otherLabel: eligible ? 'Reply…' : context.otherLabel });
    if (eligible && group?.querySelector('.ask-snooze')) offered = true;
    if (!group) continue;
    const panel = doc.createElement('div');
    panel.className = 'ask-choice-panel';
    if (showQuestion) {
      const question = doc.createElement('p');
      question.className = 'ask-choice-question';
      literalWords(question, withoutInlineEmphasis(row.text), row.revision, { inlineCode: true });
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
    actions.append(snoozeChip(doc, ask.id, owner, context.current ?? (() => actions.isConnected)));
    panels.push(actions);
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

export function choiceControls(doc, row, { viewer, nameOf = id => id, readOnly = false, choices,
  current = () => true, replyAfterEdit = false, answering, committing, otherReply, withCoverNote, withCoverReply, review, snooze = false,
  inlineClose = false, leadingControls = [], otherLabel = otherReply ? 'Reply…' : 'Other…', showLiteralDefault = true, showReason = true } = {}) {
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
  const defaultOrdinal = row.options.indexOf(row.default), defaultWords = '\u00a0· default';
  group.setAttribute('role', 'group'); group.setAttribute('aria-label', withoutInlineEmphasis(row.text));
  const key = keyOf(row), settled = owner?.learn(row);
  const controls = [...leadingControls];
  let other, close, reopen, timer;
  const buttons = row.options.map((option, ordinal) => {
    const chip = doc.createElement(actionable ? 'button' : 'span');
    chip.className = 'ask-choice-chip';
    const done = ordinal === row.closes;
    const selected = answer?.ordinal === ordinal;
    const choiceWords = done ? option.replace(/\s*·[\s\u00a0]*Mark done$/iu, '') || option : option;
    const words = selected ? '✓ ' + option : option;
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
        return withCoverNote ? withCoverNote(chip, send) : send();
      };
    } else chip.setAttribute('aria-disabled', 'true');
    lines.append(chip);
    return { chip, suffix };
  });
  if (otherActionable) {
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
  if (snooze && (otherActionable || (inlineClose && canClose))) {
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
  if (review?.button) {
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
    const local = answerFeedback(doc, row.ask_id, viewer, row.revision);
    const showingDone = answer.ordinal === row.closes && local?.showingSaved && local.replyId === answer.reply_id;
    const attribution = text(doc, showingDone ? `You · ${row.options[answer.ordinal]}`
      : 'answered by ' + nameOf(answer.actor_id), 'ask-choice-detail');
    if (showingDone) attribution.dataset.doneChoiceSaved = '';
    else if (Number.isSafeInteger(answer.at_ms)) attribution.append(' · ', timeNode(answer.at_ms, doc));
    group.append(attribution);
  } else {
    const detail = [row.record_undone ? 'Undone · back in Proposed' : '',
      edited ? 'Edited after asking. Reply in words.' : '',
      row.default == null ? 'No default promised' : showLiteralDefault && defaultOrdinal < 0 ? 'Default: ' + row.default : '',
      showReason && row.reason].filter(Boolean);
    if (detail.length) group.append(text(doc, detail.join(' · '), 'ask-choice-detail'));
  }
  const layout = watchChoiceShape(group, buttons.map(({ chip }) => chip));
  if (otherActionable || canClose || canReopen) {
    const status = text(doc, '', 'ask-choice-status'); status.setAttribute('role', 'status'); group.append(status);
    const feedback = () => answerFeedback(doc, row.ask_id, viewer, row.revision);
    const retry = staleButton(doc, 'Try again', 'ask-choice-retry');
    retry.hidden = true;
    retry.onclick = event => {
      event.stopPropagation();
      const index = owner.state(row)?.refused;
      if (current() && actionable && !retry.hidden && index !== undefined) buttons[index]?.chip.click();
    };
    group.append(retry);
    const words = () => {
      const state = owner.state(row);
      const visible = feedback();
      if (visible?.phase === 'sending' && visible.slow) return 'Saving…';
      if (visible?.showingSaved) {
        return visible.selection === row.closes && visible.replyId
          ? `You · ${row.options[visible.selection]}` : 'Answer saved.';
      }
      const staleAct = owner.staleState(row);
      // A duplicate summary without the action must not take the only retry notice.
      if (staleAct?.notice && (close || reopen)) return staleAct.notice;
      if (!edited || !state?.request) return state?.notice ?? '';
      return state.checkFailed ? 'Couldn’t check the earlier choice. Try again.' : 'The earlier choice is unconfirmed.';
    };
    const paint = (active = false) => {
      const state = owner.state(row), ordinal = state?.request?.args.ordinal;
      const staleAct = owner.staleState(row), stalePending = staleAct?.busy || staleAct?.done || staleAct?.request;
      const local = feedback();
      const selected = local?.selection ?? state?.ordinal ?? ordinal;
      const chosen = Number.isSafeInteger(selected) && (local || state?.busy || state?.reply || state?.request);
      const busy = local?.phase === 'sending' || state?.busy;
      const saved = local?.phase === 'saved' || state?.reply;
      const unresolved = local?.phase === 'uncertain' || state?.request;
      const mark = busy ? 'sending' : saved ? 'saved' : null;
      for (const [index, { chip, suffix }] of (actionable ? buttons.entries() : [])) {
        if (chosen) chip.dataset.result = index === selected ? 'chosen' : 'other';
        else delete chip.dataset.result;
        chip.disabled = Boolean(stalePending || busy || saved || unresolved && index !== selected);
        paintAnswerMark(chip, chosen && index === selected ? mark : null);
        const tail = !chosen && index === defaultOrdinal ? defaultWords : '';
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
      const notice = active ? words() : '';
      const phase = local?.phase ?? (state?.refused !== undefined ? 'refused' : null);
      group.toggleAttribute('data-answer-sending', Boolean(busy));
      status.toggleAttribute('data-done-choice-saved', Boolean(notice && local?.showingSaved &&
        local.replyId && local.selection === row.closes));
      paintAnswerStatus(status, phase, notice);
      layout();
    };
    group.dataset.choiceKey = key;
    group.dataset.waitingChoice = String(!answer && row.actor_id === viewer && (actionable || canClose));
    paintRow.set(group, { words, anchor: () => (owner.staleState(row) ?? owner.state(row))?.anchor?.deref(), paint });
    paint();
    if (group.dataset.waitingChoice === 'true' && owner.reopenFocus?.key === key) {
      queueMicrotask(() => owner.restoreChoiceFocus(key, doc));
    }
  }
  if (settled || otherActionable && owner.state(row) || owner?.staleState(row)) queueMicrotask(() => showUpdate(doc, key));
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
