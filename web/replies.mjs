import { actorName } from './actor-names.mjs';
// What a reply card says of the message it answers: whose it is and how it
// begins, on one quiet line. A message that answers none says nothing.
import { ownWithdrawnQuestion } from './question-withdrawal.mjs';
import { inlineExcerpt } from './message-format.mjs';
import { linkWords } from './links.mjs';
import { paintRemoval } from './message-removal.mjs';
import { retiredName } from './retired-actors.mjs';

const EXCERPT = 60;
const paintedReplies = new WeakMap();

function excerptSource(item, { parent = null, viewer = null } = {}) {
  if (!item?.reply_to || item.reply_cover_section || ownWithdrawnQuestion(parent, viewer) ||
      item.reply_to_withdrawn === true && item.reply_to_author === viewer) return '';
  // Pending sends may still carry the entire body. Match Core's 120
  // characters without walking an arbitrarily large message on each paint.
  const raw = String(item.reply_to_excerpt ?? '');
  return raw.length <= 120 ? raw : Array.from(raw.slice(0, 240)).slice(0, 120).join('');
}

function excerpt(source) {
  return inlineExcerpt(source, EXCERPT);
}

function parentName(item, context) {
  const id = item?.reply_to_author;
  if (!id) return 'an earlier message';
  const history = context?.authorHistory?.has(id) ? context.authorHistory.get(id) : item.reply_to_author_history;
  if (history?.retired && history.actor_id === id) return retiredName(history);
  return context?.nameOf?.(id) ?? actorName({ id, name: history?.actor_id === id ? history.name : undefined });
}

export function replyLine(item, context) {
  if (!item?.reply_to) return '';
  if (item.reply_cover_section) return `Replying to the cover · ${item.reply_cover_section}`;
  const prefix = `Replying to ${parentName(item, context)}`, words = excerpt(excerptSource(item, context)).text;
  return words ? `${prefix}: ${words}` : prefix;
}

// Both initial card drawing and repaint use the same original-word boundary.
export function paintReplyLine(line, item, context) {
  const source = excerptSource(item, context);
  const section = item?.reply_cover_section;
  const author = parentName(item, context);
  // An edit can change the destination while keeping exactly the same label.
  const key = JSON.stringify([item?.reply_to ?? null, item?.reply_to_author ?? null, author, source, section,
    item?.reply_to_removal?.kind ?? null, item?.reply_to_removal?.at_ms ?? null]);
  if (paintedReplies.get(line) === key) return line;
  paintedReplies.set(line, key);
  line.replaceChildren();
  if (!item?.reply_to) return line;
  if (section) { line.textContent = replyLine(item, context); return line; }
  const doc = line.ownerDocument;
  line.append(`Replying to ${author}`);
  const { text: words, links } = excerpt(source);
  if (words) {
    const original = doc.createElement('span');
    original.className = 'reply-parent-words';
    original.classList.toggle('retracted-words', item.reply_to_removal?.kind === 'retracted');
    linkWords(original, words, { links });
    line.append(': ', original);
  }
  paintRemoval(line, { removal: item.reply_to_removal });
  return line;
}
