import { snoozeTime } from './ask-snooze.mjs';
import { waitingAnswered, watchAnswerFeedback } from './answer-feedback.mjs';
// Core owns the question. Terminal facts survive older cover/source reads.

export const terminalQuestion = value => ['resolved', 'superseded', 'withdrawn'].includes(value?.state);
export class QuestionStates {
  constructor(topicId = null) { this.topicId = topicId; this.closed = new Map(); this.removed = new Set(); this.archived = false; }
  learn(id, value) {
    if (id && terminalQuestion(value) && !this.closed.has(id)) this.closed.set(id, value);
    const closed = this.closed.get(id);
    // Closure is immutable; topic archival is current presentation, not a fact to pin.
    if (!closed || value?.archived === undefined) return closed ?? value;
    const checks = terminalQuestion(value) ? value.checks : null;
    return { ...closed, archived: value.archived, ...(checks && { checks }) };
  }
  remove(id) { if (id) this.removed.add(id); }
  of(item) {
    const id = item?.id ?? item?.source_ref?.id;
    if (item?.removal) this.remove(id);
    if (this.removed.has(id)) return null;
    return this.learn(id, item?.withdrawal ? { state: 'withdrawn', waiting_on: [], may_resolve: false, ...item.withdrawal } : item?.question);
  }
  cover(cover, topicId = this.topicId) {
    const waits = cover?.waiting ?? [], answers = cover?.answered_choices ?? [];
    const archived = this.archived && (!this.topicId || topicId === this.topicId);
    const hidden = wait => archived || this.closed.has(wait.ask_id ?? wait.message_id) || this.removed.has(wait.ask_id ?? wait.message_id);
    const removed = row => this.removed.has(row.ask_id) || this.removed.has(row.answer?.reply_id);
    const unavailable = id => this.removed.has(id) || this.closed.get(id)?.state === 'withdrawn';
    const hideHero = cover?.hero && unavailable(cover.hero.message_id);
    const hidePayloadImage = cover?.payload?.image && unavailable(cover.payload.message_id);
    const quiet = entry => this.removed.has(entry.reply_id) || hidden(entry);
    if (!hideHero && !hidePayloadImage && !waits.some(hidden) && !answers.some(removed) && !cover?.no_responses?.some(quiet)) return cover;
    const kept = { ...cover, waiting: waits.filter(wait => !hidden(wait)) };
    if (hideHero) delete kept.hero;
    if (hidePayloadImage) {
      kept.payload = { ...cover.payload, has_other_attachments: false };
      delete kept.payload.image;
    }
    if (cover.no_responses) kept.no_responses = cover.no_responses.filter(entry => !quiet(entry));
    if (answers.length) kept.answered_choices = answers.filter(row => !removed(row));
    if (cover.quote_wait_indices) kept.quote_wait_indices = cover.quote_wait_indices.filter((_, index) => !hidden(waits[index]));
    return kept;
  }
}
let states = null;
export const configureQuestionStates = value => { states = value; };
export const questionOf = item => states ? states.of(item) : item?.removal ? null : item?.question;
export const currentQuestionCover = (cover, topicId) => states?.cover(cover, topicId) ?? cover;

// A large group is a notice. Wrappers must not replace omitted actions with their own.
export const isDismissOnlyChat = row => row?.group_chat && row.options?.length === 1;
export const hasDismissOnlyChat = (rows, viewer) => rows?.some(row => row.actor_id === viewer && isDismissOnlyChat(row));
export const isDismissOnlyMessage = (item, viewer) => Boolean(item?.question &&
  hasDismissOnlyChat(questionOf(item)?.choice_rows, viewer));

export function coverWithChoices({ cover, cover_revision, answered_choices, answered_choices_at_ms } = {}) {
  if (!answered_choices?.length) return cover ?? null;
  return { ...(cover ?? { revision: cover_revision }), waiting: cover?.waiting ?? [],
    at_ms: cover?.at_ms ?? answered_choices_at_ms, answered_choices };
}

// Only current waiting/action presentation is drawn; terminal facts still
// flow through questionOf for eligibility, stale-read and closure handling.
export function questionPill(doc, item, { nameOf = id => id, resolve = null, busy = false, viewer = null } = {}) {
  const question = questionOf(item);
  if (!question || question.archived || question.state !== 'waiting') return null;
  const node = doc.createElement(question.may_resolve && resolve ? 'button' : 'span');
  node.className = 'question-state row-pill pill-waits';
  function paint() {
    const answered = waitingAnswered(doc, { ask_id: item.id ?? item.source_ref?.id, actor_id: viewer, revision: item.revision });
    const waiting = answered ? question.waiting_on.filter(id => id !== viewer) : question.waiting_on;
    const timers = question.snoozed?.filter(timer => waiting.includes(timer.actor_id)) ?? [];
    const awake = waiting.filter(id => !timers.some(timer => timer.actor_id === id));
    const words = [awake.length && 'Waiting on ' + awake.map(nameOf).join(', '),
      ...timers.map(timer => {
        const label = timer.actor_id === viewer ? 'Snoozed' : 'Snoozed by ' + nameOf(timer.actor_id);
        return label + ' · ' + snoozeTime(timer.until_ms);
      })].filter(Boolean).join(' · ');
    node.hidden = waiting.length === 0;
    if (node.textContent !== words) node.textContent = words;
    if (node.type === 'button') node.setAttribute('aria-label', `${words}. Mark resolved`);
  }
  if (question.may_resolve && resolve) {
    node.type = 'button'; node.disabled = busy;
    node.setAttribute('aria-label', 'Mark this question resolved');
    node.onclick = () => resolve(item.id ?? item.source_ref.id);
  }
  if (viewer && question.waiting_on.includes(viewer)) watchAnswerFeedback(node, paint);
  else paint();
  return node;
}

export class Resolutions {
  constructor({ api, instanceId, authority, learned = () => {}, say = () => {}, current = () => true, recorded = () => {} }) {
    Object.assign(this, { api, instanceId, authority, learned, say, current, recorded });
    this.pending = new Map(); this.busy = new Set();
  }
  async resolve(id) {
    if (!this.current() || this.busy.has(id)) return null;
    let request = this.pending.get(id);
    if (!request) {
      const { authority_id, authority_epoch } = this.authority();
      request = { v: 1, instance_id: this.instanceId, operation_id: crypto.randomUUID(), kind: 'message.resolve',
        target: { message_id: id }, expected: { authority: { authority_id, authority_epoch } }, args: {} };
      this.pending.set(id, request);
    }
    this.busy.add(id); this.say('Resolving question…', id);
    try {
      const receipt = await this.api.command(request);
      if (receipt?.instance_id === this.instanceId && receipt.status === 'committed' && receipt.result?.message_id === id && receipt.result.question?.state === 'resolved') {
        this.pending.delete(id);
        if (this.current()) { this.learned(receipt.result); this.say('Question resolved.', id); this.recorded(receipt); }
        return receipt;
      }
      if (receipt?.instance_id === this.instanceId && receipt.recorded === true) this.pending.delete(id);
      if (this.current()) this.say(receipt?.error?.message ?? 'Resolution is unconfirmed. Press the Waiting on pill again to retry.', id);
      return null;
    } catch {
      if (this.current()) this.say('Resolution is unconfirmed. Press the Waiting on pill again to retry.', id);
      return null;
    } finally { this.busy.delete(id); }
  }
}
