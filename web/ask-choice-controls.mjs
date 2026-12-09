import { attemptOf, notTaken, NOT_TAKEN } from './api.mjs';
import { timeNode } from './times.mjs';
import { samePin } from './upload-state.mjs';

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

const choiceSurfaces = ['.dossier-cover', '.cover-pills', '.message-card', '.sheet-dossier-ask', '.agent-card-waits', '#reader'];
const choiceSurface = group => group.closest(choiceSurfaces.join(', '));

// One press and one saved operation belong to the Ask and addressed person,
// whether they press in a cover or in the Reader.
export class AskChoices {
  constructor({ api, instanceId, authority, current = () => true, removed = () => false, refresh = () => {}, other = () => {} }) {
    Object.assign(this, { api, instanceId, authority, current, removed, refresh, other });
    this.states = new Map();
    this.staleStates = new Map();
  }
  state(row) { return this.states.get(keyOf(row)); }
  staleState(row) {
    const state = this.staleStates.get(keyOf(row));
    return state?.replyId === (row.answer?.reply_id ?? null) && state.generation === row.stale_generation ? state : null;
  }
  learn(row) {
    const state = this.state(row);
    const confirmed = row.answer?.reply_id && !this.removed(row.answer.reply_id);
    const stale = this.staleStates.get(keyOf(row));
    if (stale && (row.stale_generation > stale.generation || stale.done && !this.staleState(row))) {
      if (stale.replyId && this.reopenFocus?.key === keyOf(row)) this.reopenFocus.approved = true;
      this.staleStates.delete(keyOf(row));
    }
    if (state && (confirmed || state.request && row.revision > state.request.expected.message_revision)) {
      if (confirmed && state.busy) state.confirmedReply = row.answer.reply_id;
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
  async choose(row, ordinal, changed, group, answered, committed) {
    const key = keyOf(row), previous = this.state(row);
    if (!this.current() || row.can_choose !== true || this.staleState(row)?.request || previous?.busy || previous?.reply ||
        !Number.isSafeInteger(ordinal) || ordinal < 0 || ordinal >= row.options.length) return;
    let request = previous?.request;
    if (request && (request.args.ordinal !== ordinal || request.expected.message_revision !== row.revision)) return;
    const retry = previous?.retry;
    if (!request && retry?.args.ordinal === ordinal && retry.expected.message_revision === row.revision) request = retry;
    if (!request) {
      const { authority_id, authority_epoch } = this.authority();
      request = { v: 1, instance_id: this.instanceId, operation_id: crypto.randomUUID(), kind: 'message.choose',
        target: { message_id: row.ask_id }, expected: { message_revision: row.revision, authority: { authority_id, authority_epoch } },
        args: { ordinal } };
    }
    const anchor = group ? new WeakRef(group) : previous?.anchor;
    const pending = { request, busy: true, notice: previous?.request ? previous.notice : '', anchor };
    this.states.set(key, pending); changed();
    let receipt, failure;
    try { receipt = await this.api.command(request); }
    catch (error) { failure = error; receipt = attemptOf(error)?.details; }
    const reply = savedChoice(receipt, request, row);
    const accepted = reply && !this.removed(reply);
    const afterPaint = accepted && answered ? () => {
      if (this.current() && !this.removed(reply)) return answered(receipt);
    } : null;
    if (this.state(row) !== pending) {
      // A fresh read can paint this same answer before its command returns.
      if (pending.confirmedReply === reply) {
        if (accepted && this.current()) committed?.(receipt);
        return afterPaint?.();
      }
      return;
    }
    const exact = exactOperation(receipt, request) && receipt.kind === request.kind;
    const recorded = exact && receipt.recorded === true;
    const refused = exact && ['rejected', 'retryable'].includes(receipt.status);
    const missed = refused ? notTaken({ receipt }) : failure && !receipt?.operation_id ? notTaken({ error: failure }) : null;
    if (reply) {
      // An unsend can reach this page before the old choice receipt does.
      if (accepted) this.states.set(key, { reply, changed, notice: 'Answer saved.', anchor, afterPaint });
      else this.states.delete(key);
    } else if (refused && recorded || !previous?.request && missed && ['busy', 'restarted', 'conflict', 'refused'].includes(missed.kind)) {
      const notice = missed.why || NOT_TAKEN[missed.kind] || 'The answer was refused.';
      this.states.set(key, { notice, anchor, ...(missed.kind === 'busy' ? { retry: request } : {}) });
    } else {
      // An unrecorded reply describes this attempt alone. An earlier attempt
      // may already have committed, so keep its exact command for the retry.
      this.states.set(key, { request, notice: 'Answer unconfirmed. Press the same option again to check.', anchor });
    }
    if (this.current()) {
      if (accepted) committed?.(receipt);
      changed();
      this.refresh(row.ask_id);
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
      candidate.dataset.waitingChoice === 'true' && candidate.getClientRects().length &&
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
    const pending = { request, busy: true, anchor };
    this.states.set(key, pending);
    changed();
    let receipt;
    const pinned = () => samePin(request.expected.authority, this.authority());
    try {
      if (pinned()) receipt = await this.api.view('operation', { operation_id: request.operation_id }, { readClass: 'foreground' });
    } catch {
      // Keep the original operation available for another check.
    }
    if (this.state(row) !== pending) return;
    const exact = this.current() && pinned() && exactOperation(receipt, request);
    const unknown = exact && receipt.status === 'unknown' && receipt.recorded === false && Object.keys(receipt).length === 4;
    const rejected = exact && receipt.kind === request.kind && receipt.status === 'rejected' &&
      receipt.recorded === true && Boolean(receipt.error?.code);
    const reply = exact && savedChoice(receipt, request, row);
    if (reply && !this.removed(reply)) this.states.set(key, { reply, changed, notice: 'Answer saved.', anchor });
    else if (unknown || rejected || reply) {
      // Core has already fenced this choice revision with the newer Ask edit.
      this.states.delete(key);
    } else this.states.set(key, { request, checkFailed: true, anchor });
    if (this.current()) {
      changed();
      if (reply) this.refresh(row.ask_id);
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
      return fragments.some(rect => rect.top - fragments[0].top > 1);
    });
    for (const [index, chip] of chips.entries()) chip.toggleAttribute('data-wrapped', wrapped[index]);
  };
  choiceLayouts.set(group, layout);
  observer.observe(group);
  return () => layout(true);
}

function showUpdate(doc, key) {
  const groups = [...doc.querySelectorAll(`[data-choice-key="${CSS.escape(key)}"]`)];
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
  current = () => true, replyAfterEdit = false, answering, committing } = {}) {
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
    const label = text(doc, answer?.ordinal === ordinal ? '✓ ' + option : option, 'ask-choice-label');
    const suffix = text(doc, !answer && ordinal === defaultOrdinal ? defaultWords : '', 'ask-choice-suffix');
    chip.title = option;
    if (answer) chip.dataset.result = answer.ordinal === ordinal ? 'chosen' : 'other';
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
    other.type = 'button'; other.className = 'ask-choice-chip ask-choice-other'; other.textContent = 'Other…';
    other.onclick = event => {
      event.stopPropagation();
      if (!current()) return;
      const state = owner.state(row);
      if (edited && state?.request) return owner.checkEditedChoice(row, () => showUpdate(doc, key), group);
      if (!state?.request && !state?.reply && !owner.staleState(row)?.request) owner.other(row, other);
    };
    controls.push(other); lines.append(other);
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
    const attribution = text(doc, 'answered by ' + nameOf(answer.actor_id), 'ask-choice-detail');
    if (Number.isSafeInteger(answer.at_ms)) attribution.append(' · ', timeNode(answer.at_ms, doc));
    group.append(attribution);
  } else {
    const detail = [edited ? 'Edited after asking. Reply in words.' : '',
      row.default == null ? 'No default promised' : defaultOrdinal < 0 ? 'Default: ' + row.default : '', row.reason].filter(Boolean);
    if (detail.length) group.append(text(doc, detail.join(' · '), 'ask-choice-detail'));
  }
  const layout = watchChoiceShape(group, buttons.map(({ chip }) => chip));
  if (otherActionable || canClose || canReopen) {
    const status = text(doc, '', 'ask-choice-status'); status.setAttribute('role', 'status'); group.append(status);
    const words = () => {
      const state = owner.state(row);
      const staleAct = owner.staleState(row);
      if (staleAct?.notice) return staleAct.notice;
      if (!edited || !state?.request) return state?.notice ?? '';
      return state.checkFailed ? 'Couldn’t check the earlier choice. Try again.' : 'The earlier choice is unconfirmed.';
    };
    const paint = (active = false) => {
      const state = owner.state(row), ordinal = state?.request?.args.ordinal;
      const staleAct = owner.staleState(row), stalePending = staleAct?.busy || staleAct?.done || staleAct?.request;
      for (const [index, { chip, suffix }] of (actionable ? buttons.entries() : [])) {
        const sending = Boolean(state?.busy && ordinal === index);
        chip.dataset.sending = String(sending);
        chip.disabled = Boolean(stalePending || state?.busy || state?.reply || state?.request && ordinal !== index);
        suffix.textContent = sending ? ' · sending…' : index === defaultOrdinal ? defaultWords : '';
      }
      const check = edited && Boolean(state?.request);
      if (other) {
        other.textContent = check ? (state.busy ? 'Checking answer…' : 'Check answer') : 'Other…';
        other.disabled = Boolean(stalePending || state?.busy || state?.reply || state?.request && !check);
      }
      if (close) close.disabled = Boolean(staleAct?.busy || staleAct?.done || state?.busy || state?.request || state?.reply);
      if (reopen) reopen.disabled = Boolean(staleAct?.busy || staleAct?.done);
      const notice = active ? words() : '';
      if (status.textContent !== notice) status.textContent = notice;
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
