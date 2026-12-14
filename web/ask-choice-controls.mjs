import { attemptOf, notTaken, NOT_TAKEN, unconfirmed } from './api.mjs';
import { timeNode } from './times.mjs';
import { samePin } from './upload-state.mjs';
import { glyph } from './glyphs.mjs';
import { prepareDetachedDone } from './mark-done.mjs';
import { ANSWER_UNCONFIRMED, answerFeedback, startAnswerFeedback, finishAnswerFeedback,
  answerRefusal, paintAnswerMark, paintAnswerStatus, recordAnswerForWaitCount } from './answer-feedback.mjs';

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
export const configureAskChoices = provide => { runtime = provide; };
export const removeChoiceReply = id => runtime?.()?.removeReply(id);
export const hasChoiceOptions = row => Boolean(row?.ask_id && Array.isArray(row.options) &&
  (row.can_close_stale || row.answer?.kind === 'stale' || row.options.length &&
    (typeof row.can_choose === 'boolean' || row.answer?.kind === 'choice')));

const choiceSurfaces = ['.dossier-cover', '.cover-pills', '.message-card', '.sheet-dossier-ask', '.agent-card-waits',
  '.for-you-window', '#reader'];
const choiceSurface = group => group.closest(choiceSurfaces.join(', '));

// One press and one saved operation belong to the Ask and addressed person,
// whether they press in a cover or in the Reader.
export class AskChoices {
  constructor({ api, instanceId, authority, current = () => true, removed = () => false, refresh = () => {},
    other = () => {}, prepareArchive = () => null, doneFiling, choiceFollowUp }) {
    Object.assign(this, { api, instanceId, authority, current, removed, refresh, other, prepareArchive, doneFiling, choiceFollowUp });
    this.states = new Map();
    this.staleStates = new Map();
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
  async choose(row, ordinal, changed, group, answered, committed) {
    const key = keyOf(row), previous = this.state(row), doc = group?.ownerDocument;
    const shared = answerFeedback(doc, row.ask_id, row.actor_id, row.revision);
    if (shared?.phase === 'sending' || shared?.phase === 'saved') return;
    if (!this.current() || row.can_choose !== true || this.staleState(row)?.request || previous?.busy || previous?.reply ||
        !Number.isSafeInteger(ordinal) || ordinal < 0 || ordinal >= row.options.length) return;
    const followUp = this.choiceFollowUp?.(row, ordinal);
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
        samePin(retry.expected.authority, this.authority())) request = retry;
    if (!request) {
      const { authority_id, authority_epoch } = this.authority();
      request = { v: 1, instance_id: this.instanceId, operation_id: crypto.randomUUID(), kind: 'message.choose',
        target: { message_id: row.ask_id }, expected: { message_revision: row.revision, authority: { authority_id, authority_epoch } },
        args: { ordinal } };
    }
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
    const recoverable = (pending.archive || followUp) && (!receipt?.operation_id || failure && unconfirmed(failure) ||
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
        confirmChoice(saved);
        changed();
        this.refresh(row.ask_id);
        complete?.(saved);
      };
      this.states.set(key, state);
    };
    const afterPaint = accepted && complete ? () => {
      if (this.current() && !this.removed(reply)) return complete(receipt);
    } : null;
    const exact = exactOperation(receipt, request) && receipt.kind === request.kind;
    if (this.state(row) !== pending) {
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
    const recorded = exact && receipt.recorded === true;
    const refused = exact && ['rejected', 'retryable'].includes(receipt.status);
    const missed = refused ? notTaken({ receipt }) : failure && !receipt?.operation_id ? notTaken({ error: failure }) : null;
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
        saved = { reply, ordinal, changed, anchor, afterPaint: confirmedReply === reply ? null : afterPaint, feedback: pending.feedback };
        this.states.set(key, saved);
      } else this.states.delete(key);
      finishAnswerFeedback(pending.feedback, accepted ? 'saved' : 'clear', reply);
    } else if (refused && recorded || !uncertain && missed && ['busy', 'restarted', 'conflict', 'refused'].includes(missed.kind)) {
      const { words: notice, canRetry } = answerRefusal(receipt?.error, missed?.kind);
      this.states.set(key, { notice, canRetry, refused: ordinal, revision: row.revision, anchor, ...(missed.kind === 'busy' ? { retry: request } : {}) });
      finishAnswerFeedback(pending.feedback, 'clear');
    } else {
      // An unrecorded reply describes this attempt alone. An earlier attempt
      // may already have committed, so keep its exact command for the retry.
      keepUncertain();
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
      if (accepted && (confirmedReply === reply || settledDuringHold)) return afterPaint?.();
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
    const first = replacement.querySelector('button.ask-choice-chip:not(:disabled)') ??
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
    observer = new Resize(entries => {
      for (const { target } of entries) {
        if (target.isConnected) choiceLayouts.get(target)?.();
        else observer.unobserve(target);
      }
    });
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
  const surface = focus?.closest('.message-card, .dossier-cover, .sheet-dossier-ask');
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

export function paintChoiceRows(host, rows, context, { showQuestion = true } = {}) {
  const key = JSON.stringify([context.viewer, rows, showQuestion, context.readOnly, context.replyAfterEdit]);
  if (host.dataset.key === key) return;
  host.dataset.key = key;
  const doc = host.ownerDocument;
  const panels = [];
  for (const row of rows) {
    const group = choiceControls(doc, row, context);
    if (!group) continue;
    const panel = doc.createElement('div');
    panel.className = 'ask-choice-panel';
    if (showQuestion) {
      const question = doc.createElement('p');
      question.className = 'ask-choice-question';
      question.textContent = row.text;
      panel.append(question);
    }
    panel.append(group);
    panels.push(panel);
  }
  host.replaceChildren(...panels);
  host.hidden = panels.length === 0;
}

export function choiceControls(doc, row, { viewer, nameOf = id => id, readOnly = false, choices,
  current = () => true, replyAfterEdit = false, answering, committing, defaultFirst = false, otherReply, otherLabel = otherReply ? 'Reply…' : 'Other…' } = {}) {
  if (!hasChoiceOptions(row)) return null;
  const owner = readOnly ? null : choices ?? runtime?.(), group = text(doc, '', 'ask-choice-group');
  const answer = row.answer;
  const stale = answer?.kind === 'stale';
  const canClose = !answer && row.can_close_stale === true && row.actor_id === viewer && Boolean(owner);
  const canReopen = stale && row.can_reopen_stale === true && Boolean(owner);
  const lines = canClose ? text(doc, '', 'ask-choice-lines') : group;
  if (canClose) group.append(lines);
  const actionable = !answer && row.can_choose === true && row.actor_id === viewer &&
    Number.isSafeInteger(row.revision) && row.revision > 0 && Boolean(owner);
  const edited = replyAfterEdit && row.can_reply_after_edit === true;
  const otherActionable = actionable || (edited && row.actor_id === viewer && !answer && Boolean(owner));
  const defaultOrdinal = row.options.indexOf(row.default), defaultWords = '\u00a0· default';
  group.setAttribute('role', 'group'); group.setAttribute('aria-label', row.text);
  const key = keyOf(row), settled = owner?.learn(row);
  const controls = [];
  let other, close, reopen;
  const buttons = row.options.map((option, ordinal) => {
    const chip = doc.createElement(actionable ? 'button' : 'span');
    chip.className = 'ask-choice-chip';
    const done = ordinal === row.closes;
    const selected = answer?.ordinal === ordinal;
    const choiceWords = done ? option.replace(/\s*·[\s\u00a0]*Mark done$/iu, '') || option : option;
    const words = selected ? '✓ ' + option : option;
    const label = text(doc, done ? choiceWords : words, 'ask-choice-label');
    chip.title = option;
    if (done) {
      const check = glyph('seat-done', doc, 15);
      label.prepend(check);
      chip.dataset.marksDone = '';
      const action = choiceWords === option ? '' : ', and mark this dossier done';
      chip.title = choiceWords + action;
      if (actionable) chip.setAttribute('aria-label', chip.title);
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
        return owner.choose(row, ordinal, () => showUpdate(doc, key), group, answering?.(), committing?.());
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
        if (otherReply) otherReply(row, other);
        else owner.other(row, other);
      }
    };
    controls.push(other); lines.append(other);
  }
  if (defaultFirst && defaultOrdinal >= 0) {
    const primary = buttons[defaultOrdinal].chip;
    lines.prepend(primary);
    if (actionable) controls.splice(0, controls.length, ...Array.from(lines.children));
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
  if (canClose) {
    close = staleButton(doc, '×', 'ask-choice-close');
    close.setAttribute('aria-label', 'Close as stale');
    close.title = 'Close as stale';
    close.onclick = event => {
      event.stopPropagation();
      if (current()) return owner.changeStale(row, group, () => showUpdate(doc, key));
    };
    lines.append(close);
  }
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
    const detail = [edited ? 'Edited after asking. Reply in words.' : '',
      row.default == null ? 'No default promised' : defaultOrdinal < 0 ? 'Default: ' + row.default : '', row.reason].filter(Boolean);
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
      if (staleAct?.notice) return staleAct.notice;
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
