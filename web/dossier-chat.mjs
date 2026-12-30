// Chat is a presentation of the existing reply cards. Keep the card node,
// its controls and editing state, and never measure words to classify a reply.
import { drawnDisplayRules, parseBlocks, rangeOf, redrawMessageWords, sourcePosition, spaceChatParagraphs } from './message-format.mjs';
import { cardIn, chatFold } from './fold.mjs';
import { replyWords } from './reply-basis.mjs';
import { messageWriter } from './message-attribution.mjs';
import { glyph } from './glyphs.mjs';
import { messagePinned } from './stack-order.mjs';
import { watchChatWords } from './chat-disclosure.mjs';
import { shownTime, spokenNode } from './times.mjs';

const parsed = new WeakMap();
const surfaces = new WeakMap();
const pins = new WeakMap();
const stars = new WeakMap();
const plain = blocks => blocks.every(block => block.kind === 'paragraph' ||
  (block.kind === 'quote' && block.blocks && plain(block.blocks)));

export function bubbleReply(item, viewer) {
  if (!item || item.record || item.record_card || item.removal || item.withdrawal || item.withheld) return false;
  if (viewer && item.author_id === viewer) return true;
  if (item.design || item.preview || item.release ||
      item.question || item.options?.length) return false;
  // File-only replies can be bubbles, but a thread pointer still needs parsed words.
  if (item.attachments?.length) return Boolean(viewer);
  if (!item.body) return false;
  // Both sides can show rich words. Only the thread pointer calls without
  // a viewer and needs the bounded plain-text parse and its matching quote.
  if (viewer) return true;
  if (item.body.length > 1200) return false;
  const cached = parsed.get(item);
  if (cached?.body === item.body) return cached.short;
  const blocks = Array.from(item.body).length <= 600 ? parseBlocks(item.body) : null;
  const short = blocks !== null && plain(blocks);
  const quote = short && blocks.length > 1 && blocks[0].kind === 'quote' ? blocks[0].words.text : null;
  parsed.set(item, { body: item.body, short, quote });
  return short;
}

// A pin has its own copy even when the feed hasn't loaded that page.
// Prefer a newer view choice over the one stored with the copy.
export function chatPinTarget(item, entry, savedLevels, viewer) {
  const position = item?.stack_position;
  if (!position?.root_id || item.id === position.root_id) return false;
  if (cardIn(entry)?.dataset.chatBubble) return true;
  const saved = savedLevels.get(position.root_id);
  const view = !saved || position.level_revision > saved.revision ? position.view : saved.view;
  return view === 'chat' && bubbleReply(item, viewer);
}

// Use the same parsed first block as the bubble. A saved passage can
// outlive an edit to its parent. Never hide it behind unrelated words.
export function chatParentQuote(item, parent) {
  if (!bubbleReply(item)) return null;
  const { quote } = parsed.get(item), basis = item.reply_basis;
  if (!quote?.trim()) return null;
  if (basis) {
    if (basis.source?.id !== item.reply_to || basis.excerpt !== quote) return null;
    // The loaded parent can be just a preview of the cited revision.
    if (parent?.preview && parent.revision && parent.revision === basis.source.revision) return quote;
  }
  return (parent?.body ?? item.reply_to_excerpt)?.includes(quote) ? quote : null;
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

// Only the local presentation sees pending words. Keep the saved item and
// its availability flags authoritative for all other uses.
function chatPresentation(item, state) {
  if (!item) return item;
  const edit = item.author_id === state.viewer && state.writing.has(item.id) && state.on?.editPreview?.(item.id);
  return edit ? { ...item, body: edit.body, attachments: edit.attachments } : item;
}

// Reply and the viewer's own editor open beneath the same bubble.
export function chatItem(entry, item, state) {
  return eligible(entry, chatPresentation(item, state), state);
}

function eligible(entry, item, state) {
  if (state.recordRows.has(item.id) || state.earlierRows.has(item.id)) return false;
  // A personal fold shows the existing one-line preview, even when the
  // open reply needs a full card. Keep its place in the speaker's run.
  if (state.folded.has(item.id)) return !item.record && !item.record_card &&
    !item.removal && !item.withdrawal && !item.withheld;
  return (!state.writing.has(item.id) || item.author_id === state.viewer ||
    cardIn(entry).getAttribute('data-card-edit') === null) && bubbleReply(item, state.viewer);
}

function paintPin(card, pinned) {
  let label = pins.get(card);
  if (!pinned) {
    if (label) {
      label.remove();
      pins.delete(card);
      delete card.dataset.chatPinned;
    }
    return;
  }
  const author = card.querySelector(':scope > .message-author');
  if (!author) return;
  if (!label) {
    label = card.ownerDocument.createElement('span');
    label.className = 'chat-pin';
    label.append(glyph('pin', card.ownerDocument, 14), 'Pinned ·');
    pins.set(card, label);
    card.dataset.chatPinned = '';
  }
  if (!author.contains(label)) author.append(label);
}

// Keep both layers outside the words, actions and byline.
function paintLayer(card, layers, active, className) {
  let layer = layers.get(card);
  if (!active) {
    if (layer) {
      layer.remove();
      layers.delete(card);
    }
    return;
  }
  if (!layer || layer.parentElement !== card) {
    layer = card.ownerDocument.createElement('span');
    layer.className = className;
    layer.setAttribute('aria-hidden', 'true');
    if (layers === stars) {
      layer.textContent = '★';
      layer.setAttribute('role', 'img');
      layer.setAttribute('aria-label', 'Starred');
    }
    card.append(layer);
    layers.set(card, layer);
  }
  return layer;
}

// Own plain Cards have one literal text node. Only this representation
// needs a redraw on a view switch. Keep a selection across a remote switch.
function redrawPlain(words) {
  const selection = words.ownerDocument.getSelection?.();
  const range = selection?.rangeCount === 1 && !selection.isCollapsed && selection.getRangeAt(0);
  const inside = range && words.contains(range.startContainer) && words.contains(range.endContainer);
  const start = inside ? sourcePosition(range.startContainer, range.startOffset) : null;
  const end = inside ? sourcePosition(range.endContainer, range.endOffset, true) : null;
  const backward = inside && selection.anchorNode === range.endContainer && selection.anchorOffset === range.endOffset;
  redrawMessageWords(words, drawnDisplayRules(words));
  if (start === null || end === null) return;
  const mapped = rangeOf(words, start, end);
  if (!mapped) return;
  const a = [mapped.startContainer, mapped.startOffset], b = [mapped.endContainer, mapped.endOffset];
  selection.setBaseAndExtent(...(backward ? b : a), ...(backward ? a : b));
}

function paintSurface(card, side) {
  const switchView = Boolean(side) !== Boolean(card.dataset.chatBubble);
  paintLayer(card, surfaces, side, 'chat-surface');
  mark(card, 'chatBubble', side);
  if (switchView) {
    const words = card.querySelector?.(':scope > .message-preview');
    if (words?.classList?.contains('edit-plain-flow')) redrawPlain(words);
    else if (words?.childNodes?.length > 1) spaceChatParagraphs(words, Boolean(side));
  }
}

export const chatBreak = (previous, sent) =>
  Number.isSafeInteger(previous) && Number.isSafeInteger(sent) && sent - previous >= 3600000;

export function chatDivider(sent, doc) {
  const time = spokenNode(sent, 'chatBreak', doc);
  time.className = 'chat-time-break';
  return time;
}

// Local replies have no message id. Keep their presentation separate from
// the saved list, but continue its last visible speaker and clock.
const pending = new WeakMap(), tails = new WeakMap();
export function rememberPendingReply(card, message, attempted) {
  if (!pending.has(card)) pending.set(card, { attempted: attempted ?? Date.now() });
  // Refresh the privacy-checked parent context on every submission paint.
  pending.get(card).message = message;
}

// Join both corners immediately. A new canonical pass owns its own run,
// so a late detach must never restore a now-obsolete corner.
function extendRun(local, tail) {
  const old = local.tail;
  if (old === tail) return;
  if (old && old.follower === local && tails.get(old.container) === old && old.container.contains(old.card)) {
    mark(old.card, 'chatRun', old.run);
    old.follower = null;
  }
  local.tail = tail;
  if (tail) {
    tail.follower = local;
    mark(tail.card, 'chatRun', tail.run === 'only' ? 'first' : 'middle');
  }
}

// The keyboard can be on the parent link just before receipt. Its card
// owns the focus hold across both the feed move and stack arrangement.
export function pendingReplyForLink(link) {
  const card = link?.nextElementSibling;
  return card && pending.get(card)?.echo === link ? card : null;
}

export function releasePendingReply(card) {
  const local = pending.get(card);
  if (!local) return false;
  extendRun(local, null);
  const focusedEcho = local.echo && local.echo === card.ownerDocument.activeElement;
  local.divider?.remove();
  local.echo?.remove();
  delete card.dataset.replyEcho;
  pending.delete(card);
  const heading = card.querySelector(':scope > .message-author');
  if (heading) delete heading.dataset.pendingTime;
  return Boolean(focusedEcho);
}

// Keep the entire group together on repaint, including a time break
// before an older parent's link.
export function pendingReplyStart(card) {
  const { divider, echo } = pending.get(card) ?? {};
  const first = echo?.nextElementSibling === card ? echo : card;
  return divider?.nextElementSibling === first ? divider : first;
}

export function refreshPendingChat(container, cards) {
  if (!cards) {
    // A view switch can precede the next submission update. Local replies
    // occupy the tail of the list, outside the canonical message set.
    cards = [];
    for (let node = container.lastElementChild; node; node = node.previousElementSibling) {
      if (node.classList.contains('fold-ghost')) continue;
      if (!pending.has(node)) break;
      cards.push(node);
      node = pendingReplyStart(node);
    }
    if (!cards.length) return;
    cards.reverse();
  }
  const section = container.classList.contains('stack-replies') ? container.parentElement : null;
  const chat = section?.dataset?.view === 'chat' &&
    !section.querySelector(':scope > .stack-record-toggle[aria-expanded="true"]');
  const tail = tails.get(container);
  for (const [index, card] of cards.entries()) {
    const local = pending.get(card);
    if (!local || (!chat && !card.dataset.chatBubble)) continue;
    const heading = card.querySelector(':scope > .message-author');
    const status = card.querySelector('.pending-send-state');
    const owner = chat ? card : heading;
    if (status && status.parentElement !== owner) owner.append(status);
    const before = pending.get(cards[index - 1]), after = pending.get(cards[index + 1]);
    const gap = chat && chatBreak(before?.attempted ?? tail?.sent, local.attempted);
    const parent = local.message.reply_to;
    const opening = chat && parent === section.dataset.stack;
    const adjacent = chat && !before && parent === tail?.id;
    const echo = chat && !opening && !adjacent && tail?.paintEcho?.(card, local);
    if (echo) {
      if (echo.nextElementSibling !== card) container.insertBefore(echo, card);
    } else {
      local.echo?.remove();
      delete card.dataset.replyEcho;
    }
    local.echo = echo || null;
    if (gap) {
      const divider = local.divider ??= chatDivider(local.attempted, card.ownerDocument);
      const first = echo || card;
      if (divider.nextElementSibling !== first) container.insertBefore(divider, first);
    } else local.divider?.remove();
    const followsOwn = !gap && (before || tail?.card);
    extendRun(local, chat && !before && followsOwn ? tail : null);
    const more = after && !chatBreak(local.attempted, after.attempted);
    const run = followsOwn ? (more ? 'middle' : 'last') : (more ? 'first' : 'only');
    mark(card, 'chatRun', chat ? run : null);
    mark(card, 'chatOpening', opening ? 'plain' : null);
    mark(card, 'replyParentVisible', adjacent ? '' : null);
    mark(heading, 'pendingTime', chat ? shownTime(local.attempted) : null);
    paintSurface(card, chat ? 'own' : null);
  }
}

// A pop-out takes the original node out of the stack and uses Cards.
export function clearChatReply(entry) {
  decorate(entry, null, null, {});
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

function decorate(entry, item, run, { nameOf, state, messages }, root, cardSide) {
  const card = cardIn(entry);
  if (!run && !cardSide && !card.dataset.chatBubble && !card.dataset.chatCard) return;
  const pinned = run && messagePinned(item, state.messagePins);
  paintPin(card, pinned);
  paintSurface(card, run?.side);
  const badge = paintLayer(card, stars, run && item.acts?.starred, 'chat-star');
  // Announce the mark when the repeated byline and its toggle are hidden.
  if (badge) {
    const hidden = String(run.start || !!pinned);
    if (badge.getAttribute('aria-hidden') !== hidden) badge.setAttribute('aria-hidden', hidden);
  }
  // Hide only the prefix supplied by Core for a reply to the opening.
  // Keep authored blockquotes and context for replies to other messages.
  const basis = item?.reply_basis;
  const opening = run && root && item.reply_to === root;
  const ownWords = opening && (basis?.reason || basis?.excerpt) && replyWords(item.body, basis, true);
  const hidePrefix = ownWords && ownWords !== item.body;
  mark(card, 'chatOpening', opening ? (hidePrefix ? 'prefix' : 'plain') : null);
  // The reading pass can run before a view switch. Reconcile the same wait
  // row here too, including when this card goes back to Cards or folds.
  const ask = run?.side === 'own' && !state.folded.has(item.id) ? askLabel(item, nameOf) : null;
  if (state && (ask || card.dataset.chatAsk)) {
    mark(card, 'chatAsk', ask);
    state.on?.paintAwaiting?.(card, item ?? messages.get(entry.dataset.id) ?? {});
  }
  mark(card, 'chatCard', cardSide);
  watchChatWords(card, run && run.side !== 'own' && !state.folded.has(item.id) ? item : null);
  mark(card, 'chatRun', run && (run.start ? run.end ? 'only' : 'first' : run.end ? 'last' : 'middle'));
  const face = cardSide === 'peer' || (run?.end && run.side !== 'own');
  mark(card, 'chatFace', face ? initials(nameOf(item.author_id) || item.author_id) : null);
  if (entry !== card) chatFold(entry, Boolean(run));
}

export function paintChatReplies(entries, context, active, root, container, lastSent, { previousId, paintEcho } = {}) {
  const { state, messages } = context;
  const items = [], rows = [];
  for (const entry of entries) {
    const id = entry?.dataset.id;
    const item = id && active && !entry.hidden && !('exchangePlaceholder' in entry.dataset) &&
      (!state.only || state.only(messages.get(id))) && messages.get(id);
    const shown = chatPresentation(item, state);
    if (shown && eligible(entry, shown, state)) {
      rows.push(entry);
      items.push(shown);
      continue;
    }
    // Each visible card has its own sender and separates adjacent bubble runs.
    // Record and Earlier summaries are navigation rows, not reply cards.
    const reply = item && !state.recordRows.has(id) && !state.earlierRows.has(id);
    const side = reply ? (item.author_id === state.viewer ? 'own' : 'peer') : null;
    if (id) decorate(entry, item || null, null, context, root, side);
    if (item || (active && entry && !entry.hidden && !id)) { rows.push(null); items.push(null); }
  }
  const runs = chatRuns(items, state.viewer);
  for (let i = 0; i < rows.length; i++) if (rows[i]) decorate(rows[i], items[i], runs[i], context, root);
  if (container) {
    const last = items.at(-1);
    const card = sameSpeaker({ author_id: state.viewer }, last) ? cardIn(rows.at(-1)) : null;
    // A visible full card breaks the run but can still be the adjacent parent.
    const id = previousId === undefined ? last?.id : previousId;
    if (active) tails.set(container, { container, sent: lastSent, id, card, run: card?.dataset.chatRun, paintEcho });
    else tails.delete(container);
  }
}
