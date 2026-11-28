import { notTaken, NOT_TAKEN } from './api.mjs';
import { timeNode } from './times.mjs';

const keyOf = row => JSON.stringify([row.ask_id, row.actor_id]);
let runtime = null;
export const configureAskChoices = provide => { runtime = provide; };
export const hasChoiceOptions = row => Boolean(row?.ask_id && Array.isArray(row.options) && row.options.length &&
  (typeof row.can_choose === 'boolean' || row.answer?.kind === 'choice'));

// One press and one saved operation belong to the Ask and addressed person,
// whether they press in a cover or in the Reader.
export class AskChoices {
  constructor({ api, instanceId, authority, current = () => true, refresh = () => {}, other = () => {} }) {
    Object.assign(this, { api, instanceId, authority, current, refresh, other });
    this.states = new Map();
  }
  state(row) { return this.states.get(keyOf(row)); }
  learn(row) {
    const state = this.state(row);
    if (state && (row.answer?.reply_id || state.request && row.revision > state.request.expected.message_revision)) {
      this.states.delete(keyOf(row));
    }
  }
  async choose(row, ordinal, changed) {
    const key = keyOf(row), previous = this.state(row);
    if (!this.current() || row.can_choose !== true || previous?.busy || previous?.reply ||
        !Number.isSafeInteger(ordinal) || ordinal < 0 || ordinal >= row.options.length) return;
    let request = previous?.request;
    if (request && (request.args.ordinal !== ordinal || request.expected.message_revision !== row.revision)) return;
    if (!request) {
      const { authority_id, authority_epoch } = this.authority();
      request = { v: 1, instance_id: this.instanceId, operation_id: crypto.randomUUID(), kind: 'message.choose',
        target: { message_id: row.ask_id }, expected: { message_revision: row.revision, authority: { authority_id, authority_epoch } },
        args: { ordinal } };
    }
    const pending = { request, busy: true, notice: '' };
    this.states.set(key, pending); changed();
    let receipt, failure;
    try { receipt = await this.api.command(request); }
    catch (error) { failure = { error }; }
    if (this.state(row) !== pending) return;
    if (receipt?.instance_id === this.instanceId && receipt.status === 'committed' &&
        receipt.result?.message_id === row.ask_id && receipt.result.choice?.ordinal === ordinal &&
        receipt.result.choice.option === row.options[ordinal] && receipt.result.choice.reply_id) {
      this.states.set(key, { reply: receipt.result.choice.reply_id, notice: 'Answer saved.' });
    } else if (receipt?.instance_id === this.instanceId && ['rejected', 'retryable'].includes(receipt.status)) {
      const { kind, why } = notTaken({ receipt });
      this.states.set(key, { notice: why || NOT_TAKEN[kind] || 'The answer was refused.' });
    } else {
      const missed = failure ? notTaken(failure) : null;
      if (missed && ['busy', 'restarted', 'conflict', 'refused'].includes(missed.kind))
        this.states.set(key, { notice: missed.why || NOT_TAKEN[missed.kind] || 'The answer was refused.' });
      else this.states.set(key, { request, notice: 'Answer unconfirmed. Press the same option again to check.' });
    }
    if (this.current()) {
      changed();
      this.refresh(row.ask_id);
    }
  }
}

const paintRow = new WeakMap();
function showUpdate(doc, key) {
  for (const group of doc.querySelectorAll('.ask-choice-group')) {
    const entry = paintRow.get(group);
    if (entry?.key === key) entry.paint();
  }
}

function text(doc, words, className = '') {
  const element = doc.createElement('span');
  element.className = className; element.textContent = words;
  return element;
}

export function choiceControls(doc, row, { viewer, nameOf = id => id } = {}) {
  if (!hasChoiceOptions(row)) return null;
  const owner = runtime?.(), group = text(doc, '', 'ask-choice-group');
  const answer = row.answer;
  const actionable = !answer && row.can_choose === true && row.actor_id === viewer &&
    Number.isSafeInteger(row.revision) && row.revision > 0 && Boolean(owner);
  const defaultOrdinal = row.options.indexOf(row.default);
  group.setAttribute('role', 'group'); group.setAttribute('aria-label', row.text);
  owner?.learn(row);
  const controls = [];
  const buttons = row.options.map((option, ordinal) => {
    const chip = doc.createElement(actionable ? 'button' : 'span');
    chip.className = 'ask-choice-chip';
    const label = text(doc, answer?.ordinal === ordinal ? '✓ ' + option : option, 'ask-choice-label');
    const suffix = text(doc, !answer && ordinal === defaultOrdinal ? ' · default' : '', 'ask-choice-suffix');
    chip.title = option;
    chip.dataset.default = String(!answer && ordinal === defaultOrdinal);
    if (answer) chip.dataset.result = answer.ordinal === ordinal ? 'chosen' : 'other';
    chip.append(label, suffix);
    if (actionable) {
      chip.type = 'button'; controls.push(chip);
      chip.onclick = event => {
        event.stopPropagation();
        return owner.choose(row, ordinal, () => showUpdate(doc, keyOf(row)));
      };
    } else chip.setAttribute('aria-disabled', 'true');
    group.append(chip);
    return { chip, suffix };
  });
  if (actionable) {
    const other = doc.createElement('button');
    other.type = 'button'; other.className = 'ask-choice-chip ask-choice-other'; other.textContent = 'Other…';
    other.onclick = event => { event.stopPropagation(); owner.other(row, other); };
    controls.push(other); group.append(other);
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
  if (answer) {
    const attribution = text(doc, 'answered by ' + nameOf(answer.actor_id), 'ask-choice-detail');
    if (Number.isSafeInteger(answer.at_ms)) attribution.append(' · ', timeNode(answer.at_ms, doc));
    group.append(attribution);
  } else {
    const detail = [row.default == null ? 'No default promised' : defaultOrdinal < 0 ? 'Default: ' + row.default : '', row.reason].filter(Boolean);
    if (detail.length) group.append(text(doc, detail.join(' · '), 'ask-choice-detail'));
  }
  if (actionable) {
    const status = text(doc, '', 'ask-choice-status'); status.setAttribute('role', 'status'); group.append(status);
    const paint = () => {
      const state = owner.state(row), ordinal = state?.request?.args.ordinal;
      for (const [index, { chip, suffix }] of buttons.entries()) {
        const sending = Boolean(state?.busy && ordinal === index);
        chip.dataset.sending = String(sending);
        chip.disabled = Boolean(state?.busy || state?.reply || state?.request && ordinal !== index);
        suffix.textContent = sending ? ' · sending…' : index === defaultOrdinal ? ' · default' : '';
      }
      controls.at(-1).disabled = Boolean(state?.busy || state?.reply || state?.request);
      status.textContent = state?.notice ?? '';
    };
    paintRow.set(group, { key: keyOf(row), paint }); paint();
  }
  return group;
}
