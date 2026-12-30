// Shared visual words for canonical and locally submitted cards. This module
// never admits a record, creates commands or binds message interactions.
import { formatWords, adoptWordsRevision, matchingAskBlock, drawnText } from './message-format.mjs';
import { routeHref, topicTarget } from './topic-navigation.mjs';
import { timeNode } from './times.mjs';

const painted = new WeakMap();
export function paintAnswerLinks(host, item) {
  const links = item.removal || item.withheld ? [] : item.answered_in ?? [];
  let strip = host.querySelector(':scope > .message-answered-in');
  if (!links.length) { strip?.remove(); return; }
  const key = JSON.stringify(links);
  if (strip?.dataset.links === key) return;
  const doc = host.ownerDocument;
  if (!strip) {
    strip = doc.createElement('span'); strip.className = 'message-answered-in';
    strip.addEventListener('click', event => event.stopPropagation());
    host.append(strip);
  }
  strip.dataset.links = key;
  strip.replaceChildren(...links.map(answer => {
    if (answer.withheld) {
      const fallback = doc.createElement('span');
      fallback.textContent = 'Answered in another dossier';
      return fallback;
    }
    const anchor = doc.createElement('a');
    anchor.href = routeHref({ ...topicTarget(answer.topic_id, answer.message_id), land: 'dossier' });
    const author = doc.createElement('span');
    author.className = 'answer-link-author';
    author.textContent = answer.author ? `↪ Answered by ${answer.author} in` : '↪ Answered in';
    const dossier = doc.createElement('span');
    dossier.className = 'answer-link-dossier';
    const title = doc.createElement('span');
    title.textContent = answer.dossier;
    dossier.append('“', title, '”');
    anchor.append(author, ' ', dossier);
    if (Number.isFinite(answer.sent_ms)) {
      const time = timeNode(answer.sent_ms, doc);
      anchor.append(' · ', time);
    }
    anchor.append(' ›');
    return anchor;
  }));
}
export function cardWordOptions(item, { revision, showChanges = true, displayRules = [], copyFences = 'feed', editableCode = false } = {}) {
  const rows = !item.withheld && !item.removal && !item.withdrawal && item.question?.choice_rows;
  return { partial: item.preview === true, replyBasis: item.reply_basis ?? null,
    askBlock: rows?.length === 1 ? matchingAskBlock(item, rows[0]) : undefined,
    agentReply: item.author_kind === 'agent' && Boolean(item.reply_to), copyFences, editableCode,
    revision, struck: item.struck ?? null, showChanges, displayRules, broadcastWords: !item.whisper && !item.outside };
}
export function paintCardWords(card, item, options = {}) {
  const doc = card.ownerDocument;
  let words = card.querySelector(':scope > .message-preview');
  if (!words) { words = doc.createElement('span'); words.className = 'message-preview'; card.append(words); }
  const { revision, ...visualOptions } = options;
  const editablePlain = card.classList.contains('own-message');
  const key = JSON.stringify([item.body, visualOptions, editablePlain]);
  if (painted.get(words) !== key || drawnText(words) !== item.body) {
    formatWords(words, item.body, { ...options, editablePlain });
    painted.set(words, key);
  } else adoptWordsRevision(words, revision);
  let cue = card.querySelector(':scope > .message-preview-cue');
  if (item.preview === true && !cue) {
    cue = doc.createElement('span'); cue.className = 'message-preview-cue'; cue.textContent = 'Excerpt · Open to read the rest'; words.after(cue);
  } else if (item.preview !== true) cue?.remove();
  return words;
}
