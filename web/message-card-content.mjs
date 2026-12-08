// Shared visual words for canonical and locally submitted cards. This module
// never admits a record, creates commands or binds message interactions.
import { formatWords, adoptWordsRevision } from './message-format.mjs';
import { routeHref, topicTarget } from './topic-navigation.mjs';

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
    const anchor = doc.createElement('a');
    anchor.href = routeHref({ ...topicTarget(answer.topic_id, answer.message_id), land: 'dossier' });
    anchor.textContent = 'Answered in another dossier';
    return anchor;
  }));
}
export function cardWordOptions(item, { revision, showChanges = true, displayRules = [] } = {}) {
  return { partial: item.preview === true, replyBasis: item.reply_basis ?? null,
    agentReply: item.author_kind === 'agent' && Boolean(item.reply_to), copyFences: 'feed',
    revision, struck: item.struck ?? null, showChanges, displayRules };
}
export function paintCardWords(card, item, options = {}) {
  const doc = card.ownerDocument;
  let words = card.querySelector(':scope > .message-preview');
  if (!words) { words = doc.createElement('span'); words.className = 'message-preview'; card.append(words); }
  const { revision, ...visualOptions } = options;
  const key = JSON.stringify([item.body, visualOptions]);
  if (painted.get(words) !== key) {
    formatWords(words, item.body, options); painted.set(words, key);
  } else adoptWordsRevision(words, revision);
  let cue = card.querySelector(':scope > .message-preview-cue');
  if (item.preview === true && !cue) {
    cue = doc.createElement('span'); cue.className = 'message-preview-cue'; cue.textContent = 'Excerpt · Open to read the rest'; words.after(cue);
  } else if (item.preview !== true) cue?.remove();
  return words;
}
