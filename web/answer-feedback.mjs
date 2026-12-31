// Local presentation for one revision of an Ask. Core still owns the answer.
// All copies in this document read the same selection and redraw in place.
import { pendingPayload, validWaitCounts } from './dossier-waits.mjs';
import { activeAskFor } from './topic-state.mjs';
import { glyph } from './glyphs.mjs';

// Retries share the exact request, even on another copy of an Ask. Keep
// the local draft owner off the wire and bound to that original request.
export const answerWriting = new WeakMap();
const documents = new WeakMap();
const countReceipts = new WeakMap();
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

// Numeric selections are message.choose. Go-aheads and row tables have
// their own confirmation timing and unknown-outcome presentation.
export const isOption = record => Number.isSafeInteger(record?.selection);
export const instantAnswer = record => isOption(record) || record?.selection === 'no_response';
const countsAsAnswered = record => record && record.phase !== 'refused' &&
  !(instantAnswer(record) && record.phase === 'uncertain');

export function waitingAnswered(doc, row) {
  const record = documents.get(doc)?.get(keyOf(row.ask_id, row.actor_id));
  if (row.revision != null && record?.revision !== row.revision) return false;
  return Boolean(countsAsAnswered(record));
}

export function recordAnswerForWaitCount(record, replyId, commit) {
  if (!record || !replyId || !Number.isSafeInteger(commit)) return;
  let receipts = countReceipts.get(record.doc);
  if (!receipts) countReceipts.set(record.doc, receipts = new Map());
  record.countCommit = commit;
  if ((receipts.get(record.key)?.commit ?? -1) > commit) return;
  receipts.set(record.key, { revision: record.revision, replyId, commit });
}

export function hasLocalWaitCountFeedback(doc) {
  return Boolean(documents.get(doc)?.size || countReceipts.get(doc)?.size);
}

export function watchAnswerFeedback(node, paint) {
  if (node.dataset.answerFeedback !== '') node.dataset.answerFeedback = '';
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
  if (instantAnswer(record)) {
    paintCopies(doc);
    return record;
  }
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
  if (phase === 'saved' && !instantAnswer(record) && doc.defaultView?.setTimeout) {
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

// A newer close can already be in flight when an earlier Reopen reaches another tab.
export function learnReopenedWait(doc, row) {
  if (!Number.isSafeInteger(row?.no_response_retracted_through)) return;
  const state = answerFeedback(doc, row.ask_id, row.actor_id, row.revision);
  if (state?.selection === 'no_response' && state.phase === 'saved' &&
      state.countCommit <= row.no_response_retracted_through) clearAnswerFeedbackReply(doc, state.replyId);
}

export function clearAnswerFeedbackReply(doc, replyId) {
  let removed = false;
  for (const [key, receipt] of countReceipts.get(doc) ?? []) {
    if (receipt.replyId === replyId) removed = countReceipts.get(doc).delete(key) || removed;
  }
  for (const record of documents.get(doc)?.values() ?? []) {
    if (record.replyId === replyId) finishAnswerFeedback(record, 'clear');
  }
  if (removed) paintCopies(doc);
}

// Topic summaries identify an Ask by message id. Where the page has read
// that message, use its revision too so an edit can put the wait back.
export function topicWaitFeedback(doc, topic, reader, revisionOfAsk = () => undefined, dossierForAsk) {
  const asks = topic?.asks;
  if (!Array.isArray(asks)) return topic;
  const pending = asks.filter(ask => ask.checking || ask.actor_id !== reader || !waitingAnswered(doc, {
    ask_id: ask.message_id, actor_id: reader, revision: revisionOfAsk(ask.message_id),
  }));
  if (dossierForAsk && hasLocalWaitCountFeedback(doc) && validWaitCounts(topic.wait_counts) &&
      Number.isSafeInteger(topic.wait_counts_at)) {
    const complete = Array.isArray(topic.waiting_roots) && topic.waiting_roots.every(row => Object.hasOwn(row, 'answers'));
    if (complete || topic.first_ask_id) {
      const projected = { ...topic, asks: pending };
      const answered = countedAnswer(doc, reader, topic.wait_counts_at, revisionOfAsk);
      if (complete) projectCountedWaits(projected, answered);
      else if (pending.length !== asks.length) projectDossierCounts(doc, reader, projected, asks, dossierForAsk);
      if (topic.first_ask_id && answered([topic.first_ask_id]))
        projected.first_ask_id = nextCountedAsk(projected, reader, answered, dossierForAsk, complete);
      return projected;
    }
  }
  if (pending.length === asks.length) return topic;
  const projected = { ...topic, asks: pending };
  if (dossierForAsk && validWaitCounts(topic.wait_counts))
    projectDossierCounts(doc, reader, projected, asks, dossierForAsk);
  return projected;
}

function countedAnswer(doc, reader, at, revisionOfAsk) {
  const receipts = countReceipts.get(doc), active = documents.get(doc);
  for (const [key, receipt] of receipts ?? []) {
    if (receipt.commit <= at) receipts.delete(key);
  }
  return ([id, revision]) => {
    const key = keyOf(id, reader), knownRevision = revision ?? revisionOfAsk(id);
    const feedback = active?.get(key), receipt = receipts?.get(key);
    const sameRevision = record => record && (knownRevision == null || record.revision === knownRevision);
    if (sameRevision(receipt)) return true;
    return sameRevision(feedback) && countsAsAnswered(feedback) && (feedback.countCommit ?? Infinity) > at;
  };
}

function projectCountedWaits(topic, answered) {
  const counts = { ...topic.wait_counts };
  topic.waiting_roots = topic.waiting_roots.filter(root => {
    const answers = root.answers;
    if (!answers?.asks?.length || !answers.asks.every(answered)) return true;
    counts.questions--;
    if (answers.acceptance) counts.to_accept++;
    return answers.acceptance;
  });
  topic.wait_counts = counts;
}

// After a local answer, a manual wait can outlive the first Ask. Large
// openings may omit roots, and a mixed cover can omit its answer list.
function nextCountedAsk(topic, reader, answered, dossierForAsk, complete) {
  const remaining = new Set(), mixed = new Set();
  for (const root of topic.waiting_roots ?? []) {
    if (!root.answers) mixed.add(root.root_id);
    for (const ask of root.answers?.asks ?? []) if (!answered(ask)) remaining.add(ask[0]);
  }
  const next = topic.asks.filter(ask => activeAskFor(ask, reader) && !ask.until_ms &&
    !answered([ask.message_id]) && (!complete || remaining.has(ask.message_id) ||
      (mixed.size && mixed.has(dossierForAsk(ask.message_id, false)?.root))));
  return next.sort((a, b) => a.since_ms - b.since_ms)[0]?.message_id ?? remaining.values().next().value ?? null;
}

function projectDossierCounts(doc, reader, topic, asks, dossierForAsk) {
  const { asks: pending, wait_counts: counts, waiting_roots: waitingRoots } = topic;
  const checking = new Set(asks.filter(ask => ask.checking).map(ask => ask.message_id));
  const stillOpen = new Set(pending.filter(ask => ask.actor_id === reader && !ask.checking)
    .map(ask => dossierForAsk(ask.message_id, false)?.root));
  if (stillOpen.has(undefined)) return;
  const unanswered = new Set(pending);
  const answeredRoots = new Map();
  for (const ask of asks) {
    if (unanswered.has(ask)) continue;
    const dossier = dossierForAsk(ask.message_id);
    if (dossier && !stillOpen.has(dossier.root)) answeredRoots.set(dossier.root, dossier.cover);
  }
  const projected = { ...counts };
  const remaining = Array.isArray(waitingRoots) ? new Map(waitingRoots.map(row => [row.root_id, row])) : null;
  for (const [root, cover] of answeredRoots) {
    if (remaining && !remaining.has(root)) continue;
    const waits = (cover?.waiting ?? []).filter(wait => !wait.met && !wait.snoozed?.length && !checking.has(wait.ask_id) &&
      (wait.actor_id ?? cover.owner) === reader);
    if (!projected.questions || waits.some(wait => !waitingAnswered(doc, { ...wait, actor_id: reader }))) continue;
    projected.questions--;
    if (cover?.owner === reader && pendingPayload(cover.payload)) projected.to_accept++;
    else remaining?.delete(root);
  }
  topic.wait_counts = projected;
  if (remaining) topic.waiting_roots = [...remaining.values()];
}

export function answerRefusal(error, kind, writing = null, option = false) {
  const { code, current_versions } = error ?? {};
  if (writing) {
    if (code === 'BODY_TOO_LARGE') return { words: 'Shorten your note and choose again.', canRetry: false };
    if (code === 'TOO_MANY_ATTACHMENTS') return { words: 'Remove a file or choose smaller files and try again.', canRetry: false };
    if (code === 'ATTACHMENT_NOT_READY') return { words: 'Wait for your files to finish uploading and try again.', canRetry: true };
    if (code === 'MEDIA_REMOVED' || code === 'FORBIDDEN' && writing.args.attachments?.length)
      return { words: 'A file is unavailable. Remove it or attach it again.', canRetry: false };
  }
  if (code === 'FACT_STATE' || code === 'PAGE_STATE' ||
      code === 'REVISION_CONFLICT' && Number.isSafeInteger(current_versions?.fact_revision))
    return { words: 'This proposal changed. Nothing was recorded. Check the Wiki before answering.', canRetry: false };
  if (code === 'QUESTION_CHANGED' || code === 'CHOICE_REVISION_STALE' ||
      code === 'REVISION_CONFLICT' && Number.isSafeInteger(current_versions?.message_revision))
    return { words: option ? 'This question changed. Read it again, then choose.'
      : 'The question changed while you chose. Read it again, then choose.', canRetry: false };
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
