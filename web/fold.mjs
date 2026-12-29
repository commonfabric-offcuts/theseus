// A message between others (docs/attention.md, "Messages between others"):
// sent by name to others, by someone else, and not an answer to one of the
// viewer's messages. It is never unread for the person; the topic page shows
// it folded into one quiet line, a button that opens its card below it and
// folds it away again.
import { paintAuthor } from './marks.mjs';
import { appendOutside } from './outside-agent.mjs';
import { linkWords } from './links.mjs';
import { paintRemoval } from './message-removal.mjs';
import { revisionOf } from './message-edit-writing.mjs';
import { messagePreviewParts } from './message-preview.mjs';
import { paintFoldPicture } from './card-images.mjs';

// A message that names no addressees is for everyone in the topic. Only a
// person (kind 'human') has messages between others, as Core settles them only
// for a person: an agent's deliveries are its work, unread until handled.
export function betweenOthers(item, viewer, kind) {
  if (typeof viewer !== 'string' || !viewer || !['human', 'agent'].includes(kind)) throw Error('Whether a message is between others depends on who reads it.');
  const to = item.addressees ?? [];
  if (!Array.isArray(to)) throw Error('A message names its addressees in a list.');
  return kind === 'human' && to.length > 0 && !to.includes(viewer) && item.author_id !== viewer && item.reply_to_author !== viewer;
}

const foldWords = item => item.text;
const cutShort = item => item.partial;

const folds = new WeakMap();

// The fold for card, which keeps its own place in the list: data-id and
// data-seq go on the fold, so what finds a message's place finds the fold.
export function foldCard(card, item, doc = document, nameOf = id => id) {
  const fold = doc.createElement('div'), line = doc.createElement('button'), author = doc.createElement('span'), words = doc.createElement('span');
  fold.className = 'message-fold'; fold.dataset.id = item.id; fold.dataset.seq = item.seq;
  line.type = 'button'; line.className = 'fold-line';
  author.className = 'fold-author'; words.className = 'fold-words';
  line.append(author, words);
  card.id = `card-${item.id}`; line.setAttribute('aria-controls', card.id);
  line.onclick = () => show(fold, card.hidden);
  fold.append(line, card);
  folds.set(fold, { line, author, words, card, recipients: doc.createElement('span'), nameOf, item, open: false });
  paintFoldWords(fold, item);
  show(fold, false);
  return fold;
}

// Opens (true) or folds (false) the card in fold.
export function show(fold, open) {
  const state = folds.get(fold), { line, card, item } = state;
  state.open = open;
  const ownNote = item.yours?.note === true;
  line.hidden = ownNote || Boolean(state.chat);
  card.hidden = !open && !ownNote && !state.chat; line.setAttribute('aria-expanded', String(!card.hidden));
}

// The outlined Chat bubble temporarily replaces a between-others line.
// Preserve whether the reader opened the card before switching views.
export function chatFold(entry, chat) {
  const state = folds.get(entry);
  if (!state || Boolean(state.chat) === chat) return;
  state.chat = chat;
  show(entry, state.open);
}

// The card a list entry shows: a fold's card, or the entry itself.
export const cardIn = entry => folds.get(entry)?.card ?? entry;

export const foldedWordsRevision = entry => folds.get(entry)?.wordsRevision;

// A fold's line says the message's latest words once it is edited (docs/message-edit.md).
export function paintFoldWords(entry, message, nameOf) {
  const fold = folds.get(entry);
  if (fold) {
    if (nameOf) fold.nameOf = nameOf;
    const item = messagePreviewParts(message, { folded: true });
    // Only folds that dropped markup need the original prose positions.
    if (item.idOffsets) {
      linkWords(fold.words, foldWords(item), { partial: cutShort(item), idOffsets: item.idOffsets });
    } else {
      linkWords(fold.words, foldWords(item), { partial: cutShort(item) });
    }
    fold.words.prepend(fold.recipients);
    if (item.suffix) fold.words.append(fold.words.ownerDocument.createTextNode(item.suffix));
    fold.wordsRevision = revisionOf(message);
    fold.words.classList.toggle('retracted-words', message.removal?.kind === 'retracted');
    paintRemoval(fold.line, message, fold.line.ownerDocument);
    paintFoldPicture(fold.line, message, fold.card);
  }
  paintOwnNoteFold(entry, message);
  paintFold(entry);
}

// Reader metadata can arrive after the card. Keep the requested fold for
// when its note is cleared; the note only overrides how it reads (800).
export function paintOwnNoteFold(entry, item) {
  const fold = folds.get(entry);
  if (!fold) return;
  fold.item = item;
  show(entry, fold.open);
}

// A name can arrive after the first paint. Keep names out of the message's
// link parser, and leave its links, open state and Unread pill in place.
export function paintFold(entry, marked) {
  const fold = folds.get(entry);
  if (!fold) return;
  const { item, recipients, nameOf } = fold;
  const to = ` to ${item.addressees.map(id => nameOf(id)).join(', ')}: `;
  if (recipients.textContent !== to) recipients.textContent = to;
  if (marked !== undefined) fold.marked = marked;
  if (fold.marked === undefined) return; // The card's first mark paint owns the author.
  paintAuthor(fold.author, nameOf(item.author_id), null, fold.marked);
  if (item.outside === true) appendOutside(fold.author.querySelector('.author-name'), item);
}

// The entry opened to show its card, and that card, to take the focus.
export function opened(entry) {
  if (folds.has(entry)) show(entry, true);
  return cardIn(entry);
}
