// Chat is a presentation of the existing reply cards. Keep the card node,
// its controls and editing state, and never measure words to classify a reply.
import { parseBlocks } from './message-format.mjs';
import { cardIn, chatFold } from './fold.mjs';
import { replyWords } from './reply-basis.mjs';
import { messageWriter } from './message-attribution.mjs';

const parsed = new WeakMap();
const surfaces = new WeakMap();
const plain = blocks => blocks.every(block => block.kind === 'paragraph' ||
  (block.kind === 'quote' && block.blocks && plain(block.blocks)));

export function bubbleReply(item, viewer) {
  if (!item || item.record || item.record_card || item.removal || item.withdrawal || item.withheld) return false;
  if (viewer && item.author_id === viewer) return true;
  if (item.design || item.attachments?.length || item.preview || item.release ||
      item.question || item.options?.length || !item.body || item.body.length > 1200) return false;
  const cached = parsed.get(item);
  if (cached?.body === item.body) return cached.short;
  const short = Array.from(item.body).length <= 600 && plain(parseBlocks(item.body));
  parsed.set(item, { body: item.body, short });
  return short;
}

// The owner decides the side. A change of owner or credited writer needs
// a fresh byline, including when a delegate hands back to the owner.
function sameSpeaker(a, b) {
  return b && a.author_id === b.author_id && messageWriter(a) === messageWriter(b);
}

// Null is a visible card or divider. Hidden rows have no place in the run.
// Only the old and new last entries change when a speaker continues a run.
export function chatRuns(items, viewer) {
  return items.map((item, index) => {
    if (!item) return null;
    const own = item.author_id === viewer;
    const between = !own && item.author_kind === 'agent' && item.reply_to_author !== viewer &&
      !item.addressees?.includes(viewer) && Boolean(item.reply_to_author || item.addressees?.length);
    return {
      side: own ? 'own' : between ? 'outline' : 'peer',
      start: !sameSpeaker(item, items[index - 1]),
      end: !sameSpeaker(item, items[index + 1]),
    };
  });
}

// Switching from a fully loaded Cards layout, or reducing the preference,
// can leave more resident rows than the new tail. Hold its first reply so a
// later arrival never takes away a row the reader has already seen.
export function chatWindow(replies, count, cursor, previous, canHide = () => true) {
  const recent = cursor ? replies.filter(item => item.seq >= cursor) : replies;
  const floor = previous?.count === count ? previous.floor :
    recent.length > count ? recent.at(-count).seq : null;
  // The label and the twelve-row page advance over the very same list.
  // A retained star, editor or navigation target consumes no page space.
  const hidden = floor == null ? [] : recent.filter(item => item.seq < floor && canHide(item));
  const reveal = () => ({ count, floor: hidden.length > 12 ? hidden.at(-12).seq : null });
  return { count, floor: hidden.length ? floor : null, hidden, reveal };
}

function initials(name) {
  const words = name.trim().split(/[\s-]+/u);
  return (words.length > 1 ? words.slice(0, 2).map(w => [...w][0]).join('') :
    [...words[0]].slice(0, 2).join('')).toLocaleUpperCase();
}

function mark(element, key, value) {
  if (value == null) {
    if (key in element.dataset) delete element.dataset[key];
  } else if (element.dataset[key] !== value) element.dataset[key] = value;
}

// Reply and the viewer's own editor open beneath the same bubble.
export function chatItem(entry, item, state) {
  return !state.recordRows.has(item.id) && !state.folded.has(item.id) && !state.earlierRows.has(item.id) &&
    (!state.writing.has(item.id) || item.author_id === state.viewer ||
      cardIn(entry).getAttribute('data-card-edit') === null) && bubbleReply(item, state.viewer);
}

// A run has only one byline. Keep each question's edit credit with its
// recipients even when the next send has no visible byline of its own.
function askLabel(item, nameOf) {
  const names = ids => ids.map(id => nameOf(id) || id).join(', ');
  const original = item.addressees?.length && (item.intent === 'ask' || item.added_edit_asks?.length)
    ? (item.intent === 'ask' ? 'Asks ' : 'To ') + names(item.addressees) : null;
  if (!item.added_edit_asks?.length) return original;
  const added = names(item.added_edit_asks);
  return original ? original + ' · asks ' + added + ' (added in an edit)' : 'Asks ' + added + ' (asked in an edit)';
}

function decorate(entry, item, run, { nameOf, state, messages }, root) {
  const card = cardIn(entry);
  if (!run && !card.dataset.chatBubble) return;
  // The row and its words stay in place. A grid layer behind the content
  // supplies a tight box for the fill and the toolbar's one geometry read.
  let surface = surfaces.get(card);
  if (!run) {
    surface?.remove();
    surfaces.delete(card);
  } else if (!surface || surface.parentElement !== card) {
    surface = card.ownerDocument.createElement('span');
    surface.className = 'chat-surface';
    surface.setAttribute('aria-hidden', 'true');
    card.append(surface);
    surfaces.set(card, surface);
  }
  // Hide only the prefix supplied by Core for a reply to the opening.
  // Keep authored blockquotes and context for replies to other messages.
  const basis = item?.reply_basis;
  const opening = run && root && item.reply_to === root;
  const ownWords = opening && (basis?.reason || basis?.excerpt) && replyWords(item.body, basis, true);
  const hidePrefix = ownWords && ownWords !== item.body;
  mark(card, 'chatOpening', opening ? (hidePrefix ? 'prefix' : 'plain') : null);
  mark(card, 'chatBubble', run?.side);
  // The reading pass can run before a view switch. Reconcile the same wait
  // row here too, including when this card goes back to Cards or folds.
  const ask = run?.side === 'own' ? askLabel(item, nameOf) : null;
  if (ask || card.dataset.chatAsk) {
    mark(card, 'chatAsk', ask);
    state.on?.paintAwaiting?.(card, item ?? messages.get(entry.dataset.id) ?? {});
  }
  mark(card, 'chatRun', run && (run.start ? run.end ? 'only' : 'first' : run.end ? 'last' : 'middle'));
  mark(card, 'chatFace', run?.end && run.side !== 'own' ? initials(nameOf(item.author_id) || item.author_id) : null);
  if (entry !== card) chatFold(entry, Boolean(run));
}

export function paintChatReplies(entries, context, active, root) {
  const { state, messages } = context;
  const items = [], rows = [];
  for (const entry of entries) {
    const id = entry?.dataset.id;
    const item = id && active && !entry.hidden && !('exchangePlaceholder' in entry.dataset) &&
      (!state.only || state.only(messages.get(id))) && messages.get(id);
    if (!item) {
      if (id) decorate(entry, null, null, context);
      if (active && entry && !entry.hidden && !id) { rows.push(null); items.push(null); }
      continue;
    }
    rows.push(entry);
    items.push(chatItem(entry, item, state) ? item : null);
  }
  const runs = chatRuns(items, state.viewer);
  for (let i = 0; i < rows.length; i++) if (rows[i]) decorate(rows[i], items[i], runs[i], context, root);
}
