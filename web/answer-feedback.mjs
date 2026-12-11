// Local presentation for one revision of an Ask. Core still owns the answer.
// All copies in this document read the same selection and redraw in place.
import { pendingPayload, validWaitCounts } from './dossier-waits.mjs';
import { glyph } from './glyphs.mjs';

const documents = new WeakMap();
const painters = new WeakMap();
const keyOf = (id, actor) => JSON.stringify([id, actor]);
export const ANSWER_SAVED_MS = 650;
export const ANSWER_UNCONFIRMED = 'Answer unconfirmed. Press the same option again to check.';

function states(doc) {
  let entries = documents.get(doc);
  if (!entries) documents.set(doc, entries = new Map());
  return entries;
}

export function answerFeedback(doc, id, actor, revision) {
  const record = documents.get(doc)?.get(keyOf(id, actor));
  return record?.revision === revision ? record : null;
}

export function waitingAnswered(doc, row) {
  const record = documents.get(doc)?.get(keyOf(row.ask_id, row.actor_id));
  if (row.revision != null && record?.revision !== row.revision) return false;
  return Boolean(record && record.phase !== 'refused');
}

export function watchAnswerFeedback(node, paint) {
  node.dataset.answerFeedback = '';
  painters.set(node, paint);
  paint();
}

function paintCopies(doc) {
  for (const node of doc.querySelectorAll?.('[data-answer-feedback]') ?? []) painters.get(node)?.();
}

export function paintAnswerMark(button, phase) {
  const show = phase === 'sending' || phase === 'saved';
  let mark = button.querySelector('.answer-mark');
  if (!show) { mark?.remove(); return; }
  if (!mark) {
    mark = button.ownerDocument.createElement('span');
    mark.className = 'answer-mark';
    mark.setAttribute('aria-hidden', 'true');
    button.prepend(mark);
  }
  if (mark.dataset.answerMark === phase) return;
  mark.dataset.answerMark = phase;
  if (phase === 'saved') mark.replaceChildren(glyph('answer-saved', button.ownerDocument, 13));
  else mark.replaceChildren();
}

export function paintAnswerStatus(status, phase, words) {
  phase ??= '';
  const saving = phase === 'sending' && words;
  const text = saving ? 'Saving your answer…' : words;
  if (status.dataset.answerStatus === phase && status.dataset.answerWords === text) return;
  status.dataset.answerStatus = phase;
  status.dataset.answerWords = text;
  status.textContent = text;
  if (saving) {
    const doc = status.ownerDocument;
    const spoken = doc.createElement('span');
    spoken.className = 'sr-only';
    spoken.textContent = text;
    const visible = doc.createElement('span');
    visible.className = 'answer-saving-short';
    visible.setAttribute('aria-hidden', 'true');
    visible.textContent = 'Saving…';
    status.replaceChildren(spoken, visible);
  }
}

export function startAnswerFeedback(doc, id, actor, revision, selection, changed = () => {}, origin = null) {
  if (!doc?.defaultView || !id || !actor || !Number.isSafeInteger(revision)) return null;
  const key = keyOf(id, actor), entries = states(doc);
  const prior = entries.get(key);
  if (prior) clearTimeout(prior.timer);
  prior?.endHold?.();
  const record = { doc, key, revision, selection, phase: 'sending', slow: false, replyId: null };
  if (origin) record.origin = new WeakRef(origin);
  entries.set(key, record);
  record.timer = setTimeout(() => {
    if (entries.get(key) !== record || record.phase !== 'sending') return;
    record.slow = true;
    changed();
    paintCopies(doc);
  }, 1000);
  paintCopies(doc);
  return record;
}

export function finishAnswerFeedback(record, phase, replyId = null, words = '') {
  if (!record) return;
  const { doc, key } = record, entries = states(doc);
  clearTimeout(record.timer);
  if (entries.get(key) !== record) return;
  record.endHold?.();
  record.slow = false;
  record.replyId = replyId;
  record.words = words;
  record.phase = phase;
  if (phase === 'clear') entries.delete(key);
  if (phase === 'saved' && doc.defaultView?.setTimeout) {
    record.showingSaved = true;
    record.shown = new Promise(resolve => {
      const timer = doc.defaultView.setTimeout(() => {
        record.endHold();
        paintCopies(doc);
      }, ANSWER_SAVED_MS);
      record.endHold = () => {
        doc.defaultView.clearTimeout(timer);
        record.endHold = null;
        record.showingSaved = false;
        resolve();
      };
    });
  }
  paintCopies(doc);
}

export function clearAnswerFeedbackReply(doc, replyId) {
  for (const record of documents.get(doc)?.values() ?? []) {
    if (record.replyId === replyId) finishAnswerFeedback(record, 'clear');
  }
}

// Topic summaries identify an Ask by message id. Where the page has read
// that message, use its revision too so an edit can put the wait back.
export function topicWaitFeedback(doc, topic, reader, revisionOfAsk = () => undefined, dossierForAsk) {
  const asks = topic?.asks;
  if (!Array.isArray(asks)) return topic;
  const pending = asks.filter(ask => ask.checking || ask.actor_id !== reader || !waitingAnswered(doc, {
    ask_id: ask.message_id, actor_id: reader, revision: revisionOfAsk(ask.message_id),
  }));
  if (pending.length === asks.length) return topic;
  const projected = { ...topic, asks: pending };
  if (dossierForAsk && validWaitCounts(topic.wait_counts))
    projected.wait_counts = projectDossierCounts(doc, reader, topic.wait_counts, asks, pending, dossierForAsk);
  return projected;
}

function projectDossierCounts(doc, reader, counts, asks, pending, dossierForAsk) {
  const checking = new Set(asks.filter(ask => ask.checking).map(ask => ask.message_id));
  const stillOpen = new Set(pending.filter(ask => ask.actor_id === reader && !ask.checking)
    .map(ask => dossierForAsk(ask.message_id, false)?.root));
  if (stillOpen.has(undefined)) return counts;
  const unanswered = new Set(pending);
  const answeredRoots = new Map();
  for (const ask of asks) {
    if (unanswered.has(ask)) continue;
    const dossier = dossierForAsk(ask.message_id);
    if (dossier && !stillOpen.has(dossier.root)) answeredRoots.set(dossier.root, dossier.cover);
  }
  const projected = { ...counts };
  for (const cover of answeredRoots.values()) {
    const waits = (cover?.waiting ?? []).filter(wait => !wait.met && !checking.has(wait.ask_id) &&
      (wait.actor_id ?? cover.owner) === reader);
    if (!projected.questions || waits.some(wait => !waitingAnswered(doc, { ...wait, actor_id: reader }))) continue;
    projected.questions--;
    if (cover?.owner === reader && pendingPayload(cover.payload)) projected.to_accept++;
  }
  return projected;
}

export function answerRefusal(error, kind) {
  const { code, current_versions } = error ?? {};
  if (code === 'QUESTION_CHANGED' || code === 'CHOICE_REVISION_STALE' ||
      code === 'REVISION_CONFLICT' && Number.isSafeInteger(current_versions?.message_revision))
    return { words: 'The question changed while you chose. Read it again, then choose.', canRetry: false };
  if (code === 'QUESTION_NOT_WAITING') {
    // This receipt's existing reason distinguishes a stale close from the
    // other outcomes of QUESTION_NOT_WAITING. Core's Reopen control remains.
    const stale = error.message === 'Reopen the stale Ask before answering';
    const words = stale ? 'This question was closed as stale.' : "This question isn't waiting anymore.";
    return { words, canRetry: false };
  }
  if (['busy', 'restarted', 'conflict'].includes(kind) ||
      ['AUTHORITY_CHANGED', 'AUTHORITY_BUSY', 'AUTHORITY_MISMATCH', 'REVISION_CONFLICT'].includes(code))
    return { words: "That didn't save. Try again.", canRetry: true };
  return { words: "That didn't save.", canRetry: false };
}
