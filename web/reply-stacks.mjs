import { isDismissOnlyMessage } from './question-state.mjs';
import { noticeRetry, noticeTools } from './notice-actions.mjs';
import { recordToggle as createRecordToggle } from './fold-motion.mjs';
import { emojiGroups } from './emoji-reactions.mjs';
import { CLOSE_IN_DOCK, PUT_AWAY } from './stack-menu-items.mjs';
import { messageWriter, paintByline } from './message-attribution.mjs';
import { detailText, detailChildren } from './card-detail-dom.mjs';
import { compareReplies, compareReplyPositions, editPlacement, replyPosition } from './stack-order.mjs';
// Replies gathered into stacks (docs/reply-stacks.md). A message and every
// loaded reply to it, and to those replies, read as one stack, with any stack
// someone joined to it: the message it starts with on top as its head, one
// compact row, and its replies under it oldest first, as a chat reads. The
// stacks keep the topic newest on top unless the reader placed one
// (stack-order.mjs decides all of that; this module draws it).
//
// Every message keeps its own entry (a card, or a fold of a message between
// others, fold.mjs), with its data-id and data-seq, inside the stack, so what
// finds a message finds it there; a reply folded away is its entry hidden in
// its place. A stack carries the data-seq of its newest message and the id of
// its head in data-stack. What a stack looks like is web/stack-look.css's
// alone: this module sets only the class names and data attributes it
// documents. Explicit dossier folded/open choices are personal Core acts;
// temporary reveals and which head shows its full message stay on this page. A message the reader
// folded is their own act, kept in Core (stack-feed.mjs): wherever it shows
// it is one row, who wrote it and its first words, with a cue that it is
// folded; a stack's first message too, under its head row, which stays the
// dossier's title (item 471). An open
// dossier of more than seven messages shows its newest seven and one row for
// the earlier ones, which shows them as rows for this visit (item 476): a way
// of showing it, kept by the page alone, never recorded.
import { cardIn, opened } from './fold.mjs';
import { chatItem, chatParentQuote, chatWindow, paintChatReplies } from './dossier-chat.mjs';
import { revealDossierFrame } from './fold-motion.mjs';
import { afterPaint, onLayout, swipeLanding } from './after-paint.mjs';
import { archiveOrder, closedStarOrder, lastSentBeforeReplies, gather, visibleStacks, withDossierHeads, dossiersOf, reheaded, ordered, keyOf, rowsOf, headOf, lineUnder, rowFolded, LEVELS, positionOf, placeOf, shownOrder, drawnBelow, pageOf, shown, earlierOf, importantOpenMessages, stackCover, stackName, starredDossierMembers, starredDossiers, dossierOf, trashedDossiers, newestReply, arrivalSnapshot, includeLatePins, staysForReader, messagePinned, starredOrPinned } from './stack-order.mjs';
import { ownWithdrawnQuestion } from './question-withdrawal.mjs';
import { messagePreview } from './message-preview.mjs';
import { dossierPreview, foldedMessagePreview } from './message-preview.mjs';
import { clearFoldPicture, paintFoldPicture } from './card-images.mjs';
import { placeInlineReplyMarker } from './message-format.mjs';
import { waitingDots } from './outcome-conversation.mjs';
import { paintRemoval } from './message-removal.mjs';
import { datedTime, paintTimeRange, shownTime, spokenNode, timeNode } from './times.mjs';
import { coordinationStack } from './coordination-stacks.mjs';
import { carriesNode, carriesOf } from './marks.mjs';
import { coverKey, coverSheet, paintCoverPills } from './dossier-cover.mjs';
import { AGENT_PALETTE } from './author-colors.mjs';
import { glyph, showGlyph, tagMark } from './glyphs.mjs';
import { cardRevisionTime, makeDossierEditEcho, placeDossierEditEcho } from './edit-echo.mjs';
import { coverRefreshTool, coverRequestError, firstCoverTarget, refreshLine } from './cover-refresh.mjs';
import { coverRevisionLabels, drawCoverRevision } from './cover-revision-detail.mjs';
import { dossierExchangeRows } from './dossier-exchange-rows.mjs';

const ENTRIES = ':scope > [data-id], :scope > .reply-stack > [data-id], :scope > .reply-stack > .stack-replies > [data-id]';
const states = new WeakMap(), drawnIndexes = new WeakMap();
const authorCharacters = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
// Replacement is the boundary shared by arrange and bounded-record disposal.
// The index refers only to that current stack snapshot, never evicted bodies.
function indexedStacks(state, initial) {
  let stacks;
  Object.defineProperty(state, 'stacks', { enumerable: true,
    get: () => stacks,
    set: next => {
      stacks = next;
      const index = new Map();
      for (const stack of next) {
        if (!index.has(stack.id)) index.set(stack.id, { stack, item: stack.head });
        for (const item of stack.replies) if (!index.has(item.id)) index.set(item.id, { stack, item });
      }
      drawnIndexes.set(state, index);
    },
  });
  state.stacks = initial;
}
const parts = new WeakMap();
const headRows = new WeakMap();
const foldedRows = new WeakMap();
const earlierRows = new WeakMap();
const foldHeaders = new WeakMap();
const foldCueLayouts = new WeakMap();
const replyMarkers = new WeakMap();

// Retiring a passive window releases layout references as well as card DOM.
// Canonical fold/place facts return with their records; this makes no act.
export function forgetStackMessages(list, retained) {
  const state = states.get(list); if (!state) return;
  readingFrames.delete(list);
  for (const name of ['kept', 'unreadKept', 'reading', 'peeked', 'landingPeeks', 'pendingPeeks', 'replySources', 'earlier', 'whole', 'waiting', 'waitingMembers', 'filled', 'revealedFilled', 'apart', 'sourceRoots', 'writing', 'folded', 'starred', 'coordination', 'coordinationHere', 'below', 'earlierRows', 'contextRows', 'recordOpen', 'recordRows', 'coverChangesOpen', 'stayedAtArrival']) {
    const set = state[name]; if (set) for (const id of set) if (!retained.has(id)) set.delete(id);
  }
  // Sections still own their DOM until arrange moves surviving children and
  // removes obsolete sections. Dropping this map entry first strands the DOM.
  for (const name of ['levels', 'savedLevels', 'here', 'checking', 'held', 'openRuns', 'exchangeViews', 'explicitReplyFolds']) {
    const map = state[name]; if (map) for (const id of map.keys()) if (!retained.has(id)) map.delete(id);
  }
  for (const [head, reply] of state.sentRows) if (!retained.has(head) || !retained.has(reply)) state.sentRows.delete(head);
  for (const hold of state.replyPlaces.values()) {
    for (const id of hold.arrivals) if (!retained.has(id)) hold.arrivals.delete(id);
  }
  for (const folds of [state.arrivalFolds, state.deferredArrivalFolds]) {
    for (const [root, fold] of folds) {
      if (!retained.has(root)) folds.delete(root);
      else for (const set of [fold.ids, fold.shown, fold.archive, fold.outside, fold.unreadAtArrival]) {
        for (const id of set ?? []) if (!retained.has(id)) set.delete(id);
      }
    }
  }
  for (const view of state.openRuns.values()) for (const set of [view.kept, view.opened, view.shown]) {
    for (const id of set) if (!retained.has(id)) set.delete(id);
  }
  for (const section of state.sections.values()) {
    const live = parts.get(section)?.liveReplies;
    if (live) for (const id of live) if (!retained.has(id)) live.delete(id);
  }
  for (const view of state.exchangeViews.values()) if (view) {
    for (const id of view.members.keys()) if (!retained.has(id)) view.members.delete(id);
    const groups = new Set(view.members.values());
    for (const id of view.open) if (!groups.has(id)) view.open.delete(id);
    for (const id of view.summaries.keys()) if (!groups.has(id)) view.summaries.delete(id);
    view.order = view.order.filter(id => {
      if (retained.has(id) || groups.has(id)) return true;
      view.slots.delete(id);
      return false;
    });
  }
  for (const node of state.scrolled.keys()) if (!node.isConnected) state.scrolled.delete(node);
  state.stacks = state.stacks.filter(stack => retained.has(stack.head.id)).map(stack => ({ ...stack,
    replies: stack.replies.filter(item => retained.has(item.id)) }));
  state.filling = null;
}

// Every message entry in the list, in the page's order: each stack's head,
// then its replies, folded ones included.
export const entries = list => [...list.querySelectorAll(ENTRIES)];

export const preparedDossierOf = node => node?.closest?.('[data-prepared-dossier]') ?? null;

// Sample before admitting new entries, which can move a previously visible
// reply even before its dossier is rearranged.
export function readingLatest(list, entryFor) {
  const state = stackState(list), visible = new Set(), doc = list.ownerDocument;
  if (list.hidden || doc.visibilityState === 'hidden' || doc.querySelector('dialog:modal')) return visible;
  for (const stack of state.stacks) {
    if (parts.get(state.sections.get(stack.id))?.toggle.dataset.state !== 'folded') continue;
    const item = visibleLatestReply(stack, entryFor, doc);
    if (item) visible.add(item.id);
  }
  return visible;
}

// The old compact head and its controls can still be visible when a first
// cover is about to replace them. Hold the reply that survives that change.
export function firstCoverReading(list, first, readMessages) {
  const state = states.get(list), section = first.closest('.reply-stack'), p = parts.get(section);
  if (!p || p.cover || p.toggle.dataset.state !== 'folded') return null;
  const doc = list.ownerDocument;
  if (list.hidden || doc.visibilityState === 'hidden' || doc.querySelector('dialog:modal')) return null;
  const stack = drawnIndexes.get(state)?.get(section.dataset.stack)?.stack;
  if (!stack || stack.dossier === state.singleDossierRoot) return null;
  const messages = readMessages();
  const belongs = item => item && !ownWithdrawnQuestion(item, state.viewer) &&
    (!item.stack_position || item.stack_position.root_id === stack.id);
  const head = messages.get(stack.id);
  if (!belongs(head)) return null;
  const replies = stack.replies.map(item => messages.get(item.id)).filter(belongs);
  const projected = { ...stack, head, replies }, cover = stackCover(projected, { alone: true, provenance: true });
  if (!cover || !hasDossierRecord(state, projected, cover)) return null;

  const retained = new Set(replies.map(item => item.id));
  const visible = entry => entry.parentElement === p.replies && retained.has(entry.dataset.id) && visibleWholeReply(entry, doc);
  if (visible(first)) return first;
  return [...p.replies.children].find(visible) ?? null;
}

// A pending Record read can insert lines between its cover and an open
// reply. Keep that reply, including when the cover is still in view.
export function recordHistoryReading(list, root, first) {
  const state = states.get(list), section = state?.sections.get(root), p = parts.get(section);
  if (!p || !state.recordOpen.has(root)) return null;
  const doc = list.ownerDocument, active = doc.activeElement;
  const replies = [...p.replies.children];
  const visible = entry => entry.dataset.id && visibleWholeReply(entry, doc);
  const focused = replies.find(entry => entry.contains(active) && visible(entry));
  if (focused) return focused;
  if (first?.closest('.reply-stack') !== section) return null;
  if (first.parentElement === p.replies && visible(first)) return first;
  return replies.find(entry => state.peeked.has(entry.dataset.id) && visible(entry)) ?? null;
}

function visibleLatestReply(stack, entryFor, doc) {
  const seq = newestReply(stack), item = stack.replies.find(reply => reply.seq === seq);
  return item && visibleWholeReply(entryFor(item.id), doc) ? item : null;
}

function visibleWholeReply(entry, doc) {
  const card = entry && cardIn(entry);
  if (!card || entry.hidden || card.dataset.folded === 'true' || card.dataset.earlier === 'true') return false;
  return inViewport(card, doc);
}

function inViewport(entry, doc) {
  const win = doc.defaultView;
  if (!win || !entry?.isConnected || entry.hidden || doc.visibilityState === 'hidden') return false;
  const top = win.visualViewport?.offsetTop ?? 0, bottom = top + (win.visualViewport?.height ?? win.innerHeight);
  const box = entry.getBoundingClientRect();
  return box.height > 0 && box.bottom > top && box.top < bottom;
}

// An open dossier has two distinct stops: its header control, then its
// original message. A folded dossier's compact head is followed by its
// chevron, then the replies it shows (564). Hidden messages and controls never
// enter the arrow-key order.
export function navigationStops(list) {
  const stops = [];
  for (const entry of entries(list)) {
    // What the page draws is what the keys reach: a card laid out is a stop.
    if (preparedDossierOf(entry)) continue;
    if (!entry.getClientRects().length) continue;
    const section = entry.closest('.reply-stack');
    const toggle = section?.dataset.stack === entry.dataset.id ? section.querySelector(':scope > .stack-toggle') : null;
    const header = toggle?.getClientRects().length ? toggle : null;
    if (header && section.dataset.headOpen === 'true') stops.push(header);
    stops.push(entry);
    if (header && section.dataset.headOpen === 'false') stops.push(header);
  }
  return stops;
}

// What a stop shows as selected, which the keys bring into view whole
// (reveal.mjs): a dossier's chevron, or its compact header standing for it,
// is the whole dossier, its header and whatever of its body shows; anything
// else, a message on its own included, is itself.
export function shownSelected(stop) {
  const section = stop?.closest?.('.reply-stack');
  if (!section || section.dataset.single === 'true') return stop;
  const head = stop.parentElement === section && (stop.classList.contains('stack-toggle') || (stop.dataset.id === section.dataset.stack && section.dataset.headOpen === 'false'));
  return head ? section : stop;
}

// The stop among stops that a focused element in the list stands for. A
// dossier's visible chevron is its own stop; anything else stands for the
// message entry it is in. Null when that is no stop.
export function stopAt(list, target, stops = navigationStops(list)) {
  if (stops.includes(target)) return target;
  const toggle = target?.closest?.('.stack-toggle');
  const entry = toggle ? toggle.parentElement.querySelector(':scope > [data-id]') : entryOf(list, target);
  return stops.includes(entry) ? entry : null;
}

// The message entry a target is in, on its own or in a stack: the card, or
// the fold holding it. Null for anything else in the list, a stack's lines included.
export function entryOf(list, target) {
  let at = target?.nodeType === 1 ? target : target?.parentElement;
  for (; at && at !== list; at = at.parentElement) {
    const parent = at.parentElement;
    if (!at.dataset?.id) continue;
    if (parent === list) return at;
    const stack = parent?.classList.contains('stack-replies') ? parent.parentElement : parent;
    if (stack?.classList.contains('reply-stack') && stack.parentElement === list) return at;
  }
  return null;
}

export function dossierHandle(section) {
  if (section?.dataset.unframed === 'true') {
    const entry = section.querySelector(':scope > [data-id]');
    const card = cardIn(entry);
    return card?.hidden ? entry.querySelector(':scope > .fold-line') : card?.querySelector(':scope > .message-author');
  }
  return section?.querySelector('.stack-head');
}

// The list's own child that holds entry: its stack, or the entry itself.
export function topOf(list, entry) {
  let at = entry;
  while (at && at.parentElement !== list) at = at.parentElement;
  return at;
}

// What the page keeps for a list's stacks: temporary level overrides ('folded',
// 'open', or 'head' for a quiet agent dossier not yet opened), replies kept in
// view once kept, folded messages opened for this view (peeked), messages a
// link, search or Starred drew where their dossier sits though it is put below
// More, each with the place Core held the dossier at then (here;
// stack-order.mjs, drawnBelow), the stack being renamed, the stacks as last
// drawn, the messages last drawn as their folded row (folded), and the stacks
// last drawn below More messages, by id (below). Item 476: the open dossiers
// whose earlier-messages row was opened this visit (earlier), the messages
// among those earlier ones shown whole this visit (whole), the messages
// last drawn as an earlier one's row (earlierRows), and, for each dossier drawn
// open, the first message it showed then (held; stack-order.mjs, earlierOf),
// so a message arriving hides nothing. Item 550: what More messages was
// pressed with (filling, fillFrom), the older messages it filled the stack
// shown last above it with (filled), and those it showed as cards of their
// own (apart; stack-order.mjs, gather). These holds are never recorded;
// savedLevels is only the current Core projection, separate from visit overrides.
export function stackState(list) {
  if (!states.has(list)) {
    // Scroll events do not bubble. Capture the box's own offsets when it
    // scrolls, so carrying a card never reads layout after another move.
    const scrolled = new Map();
    list.addEventListener('scroll', event => {
      const box = event.target, left = box.scrollLeft, top = box.scrollTop;
      if (left || top) scrolled.set(box, { left, top });
      else scrolled.delete(box);
    }, { capture: true, passive: true });
    const state = { scrolled, replyPlaces: new Map(), levels: new Map(), savedLevels: new Map(), kept: new Set(), unreadKept: new Set(), reading: new Set(), contextRows: new Set(), recordOpen: new Set(), recordRows: new Set(), peeked: new Set(), landingPeeks: new Set(), pendingPeeks: new Set(), replySources: new Set(), here: new Map(), renaming: null,
    stacks: [], sections: new Map(), folded: new Set(), coordination: new Set(), showCoordination: false, coordinationHere: new Set(), below: new Set(), viewer: null, again: () => {}, waiting: new Set(), waitingMembers: new Set(), trashed: new Set(), trashedRoots: new Set(), coverChangesOpen: new Set(),
      checking: new Map(), earlier: new Set(), whole: new Set(), earlierRows: new Set(), held: new Map(), openRuns: new Map(), exchangeViews: new Map(), arrivalFolds: new Map(),
      deferredArrivalFolds: new Map(), stayedAtArrival: new Set(), centerFolds: new Set(), centerOpens: new Set(),
      sentRows: new Map(), messagePins: new Map(), starred: new Set(), filling: null, filled: new Set(), revealedFilled: new Set(), apart: new Set(),
      explicitReplyFolds: new Map() };
    indexedStacks(state, state.stacks);
    states.set(list, state);
  }
  return states.get(list);
}

// TopicPins confirms the complete summary, including overflow rows, after
// opening, changing a pin or returning to the tab. Ignore title/count refreshes.
export function setMessagePins(state, rows) {
  const next = new Map();
  for (const { pin } of rows) {
    if (pin.kind === 'message' && !pin.moved && !pin.gone && pin.root_id) next.set(pin.id, pin.root_id);
  }
  if (next.size === state.messagePins.size && [...next].every(([id, root]) => state.messagePins.get(id) === root)) return;
  state.messagePins = next;
  state.again();
}

// Item 550: More messages, pressed, shows what it loads where its button was
// (docs/experience-guidelines.md, "Your place holds"). Of the older messages
// it loads, each of a dossier the page draws (stack-order.mjs, dossiersOf)
// shows there whole: at the end of the stack shown last above the button where
// it is of that stack's dossier and that stack is the dossier's own (filled),
// and as a card of its own otherwise (apart), so no stack drawn higher up
// takes it or another head, and nothing shown moves (gather). A card of its
// own that an earlier press showed (apart) is no dossier's stack: its
// dossier's stack sits higher up, so what the next press loads of that
// dossier shows as cards of their own below it, never at that stack's end.
// Older messages of a dossier the page does not draw are its stack there, as
// ever. Records the dossier whose own stack is that last one (null for a card
// of its own), the dossiers drawn, what was loaded when it was pressed and the
// oldest of it; arrangeStacks sorts the older page as it draws it (fill).
export function fillFrom(list) {
  const state = stackState(list), view = shownView(state);
  const known = new Set();
  let below = Infinity;
  for (const stack of state.stacks) for (const item of [stack.head, ...stack.replies]) { if (!item.dossierSource) { known.add(item.id); below = Math.min(below, item.seq); } }
  const last = shownStacks(state).filter(stack => !view.below(stack)).at(-1);
  state.filling = { into: last && !state.apart.has(last.id) ? last.dossier : null, drawn: new Set(state.stacks.map(stack => stack.dossier)), recollapsed: new Set(), known, below };
}

// Each message this drawing is the first to hold, older than everything
// loaded when More was pressed, of a dossier drawn then (fillFrom), joins
// the existing dossier as state.filled, wherever that dossier is drawn.
function fill(state, loaded) {
  const filling = state.filling;
  if (!filling) return;
  const dossier = dossiersOf(loaded, { filled: state.filled, apart: state.apart });
  for (const item of loaded) {
    if (state.sourceRoots?.has(item.id)) continue;
    const of = dossier.get(item.id);
    if (!filling.known.has(item.id) && item.seq < filling.below && filling.drawn.has(of)) {
      state.filled.add(item.id);
      if (!filling.recollapsed.has(of)) state.revealedFilled.add(item.id);
    }
    filling.known.add(item.id);
  }
}

// A cover with a live Ask for this reader supplies a default, never a saved
// fold. The center has its own explicit choices for the duration of the visit.
function centerLevel(state, stack) {
  return state.centerFolds.has(stack.dossier) ||
    stack.readerAskSeq != null && !state.centerOpens.has(stack.dossier) ? 'folded' : 'open';
}

// Ordinary dossiers begin open, agent-only dossiers as one quiet title row.
// The header alone is only ever an agent-only dossier's (item 394): any other
// stack left there (one that stopped being agent-only, say, after ⌘Z took it
// back to its row) shows latest plus unread.
export function levelOf(state, id) {
  const center = state.singleDossierRoot, stack = drawnIndexes.get(state)?.get(id)?.stack;
  if (center && (id === center || stack?.dossier === center))
    return centerLevel(state, stack ?? { dossier: center });
  if (state.sentRows?.has(id)) return 'folded';
  const level = state.levels.get(id) ?? state.savedLevels?.get(id)?.level ??
    (stack?.readerAskSeq != null ? 'folded' : state.coordination.has(id) ? 'head' : 'open');
  return level === 'head' && !state.coordination.has(id) ? 'folded' : level;
}

// An explicit choice starts a fresh partial view. Replies that were unread or
// starred when drawn stay put while read or unstarred, until the person
// changes the stack state.
// A message opened for that view folds to its row again; the reader's folds
// themselves are theirs in Core, and no state choice changes them. A dossier
// a link drew where it sits stays drawn there (here). Its earlier-messages row
// closes again, and what it showed whole folds back to rows (item 476).
export function setLevel(state, stack, level, { save = false } = {}) {
  if (state.singleDossierRoot && stack.dossier === state.singleDossierRoot) {
    // The center keeps its fold for this visit without changing the full Feed's view.
    if (level === 'open') {
      state.centerFolds.delete(stack.dossier);
      state.centerOpens.add(stack.dossier);
    } else {
      state.centerOpens.delete(stack.dossier);
      state.centerFolds.add(stack.dossier);
    }
    save = false;
  } else state.levels.set(stack.id, level);
  for (const item of [stack.head, ...stack.replies]) state.pendingPeeks?.delete(item.id);
  if (state.sentRows?.delete(stack.id) && level === 'open') {
    if (save) state.on?.level?.(stack, level);
    return;
  }
  state.openRuns.delete(stack.id);
  state.recordOpen?.delete(stack.id);
  if (save && level === 'folded') {
    // A deferred snapshot can replace the visible one after the reader scrolls away.
    for (const folds of [state.arrivalFolds, state.deferredArrivalFolds]) {
      const fold = folds?.get(stack.id);
      if (fold?.headFocus !== 'held') continue;
      fold.headFocus = 'released';
      fold.outside.delete(stack.id);
      fold.archive.add(stack.id);
      fold.ids.add(stack.id);
    }
  }
  state.peeked.delete(stack.id);
  state.unreadKept.delete(stack.id);
  state.landingPeeks?.delete(stack.id);
  for (const item of stack.replies) {
    state.kept.delete(item.id); state.unreadKept.delete(item.id); state.reading?.delete(item.id);
    state.explicitReplyFolds?.delete(item.id);
    state.peeked.delete(item.id); state.landingPeeks?.delete(item.id);
  }
  if (level !== 'open') {
    state.filling?.recollapsed.add(stack.dossier);
    for (const item of [stack.head, ...stack.replies]) state.revealedFilled?.delete(item.id);
  }
  state.earlier.delete(stack.id); for (const item of [stack.head, ...stack.replies]) state.whole.delete(item.id);
  if (save) state.on?.level?.(stack, level);
}

// How the page shows its stacks as last drawn (stack-order.mjs, shownOrder):
// which it drew below More messages, and which it drew but does not show (below
// More while it is closed, agent coordination while Show agent coordination is
// off). The stacks themselves stay in their own order for finding a message or
// revealing one (stackOf, reveal), so a link or search still reaches a dossier
// put aside. The Conversation's Only new (state.only, the messages it draws)
// is its own view: More's button goes, every New item shows wherever it sits,
// put aside or not, and hidden agent coordination stays hidden (aim.css,
// stack-look.css).
const archivedStarred = (state, stack) => state.starred?.has(dossierOf(stack)) === true;
const keptInOpenDossiers = (state, stack) => state.below.has(stack.id) &&
  (positionOf(stack)?.aside_until_ms || state.keepArchivedStarred && !positionOf(stack)?.aside_done?.ask_id &&
    (positionOf(stack)?.aside_keep === true || archivedStarred(state, stack)));
const coordinationRevealed = (state, stack) => [stack.head, ...stack.replies].some(item => state.coordinationHere.has(item.id) || item.yours?.note === true);
const shownNotice = (state, stack) => state.noticeRoots.has(stack.id) && stack.dossier === stack.id &&
  !stack.replies.length && !state.below.has(stack.id) && !stack.head.removal && !stack.head.withheld;
export function shownView(state, revealed = coordinationRevealed) {
  // shelved: the archive shelf is drawn beside the page, holding what More would show, so More does not open the feed.
  const only = state.noticeRoots ? null : state.only ?? null;
  const shelved = Boolean(state.shelved), asideShown = Boolean(state.moreOpen && !shelved || only);
  const center = state.singleDossierRoot;
  const below = stack => (center === undefined || stack.dossier !== center) && state.below.has(stack.id);
  return { below, archivedStarred: stack => archivedStarred(state, stack), only, asideShown, shelved,
    hidden: state.noticeRoots ? stack => !shownNotice(state, stack)
      : center === undefined ? stack => keptInOpenDossiers(state, stack) || (below(stack) && !asideShown) ||
      (!state.showCoordination && state.coordination.has(stack.id) && !revealed(state, stack))
      : stack => stack.dossier !== center };
}
export const shownStacks = state => shownOrder(state.stacks, shownView(state));
function sentRow(state, stack, level) {
  return !state.only && level === 'folded' ? state.sentRows.get(stack.id) ?? null : null;
}

function readingReply(state, sent, kept) {
  return item => item.id === state.heldReply || state.reading.has(item.id) || Boolean(sent && (item.id === sent || kept(item)));
}

function archiveRows(state) {
  return state.stacks.filter(stack => state.below.has(stack.id) && !keptInOpenDossiers(state, stack) &&
    (state.showCoordination || !state.coordination.has(stack.id)))
    .map(stack => ({ stack, section: state.sections.get(stack.id), starred: archivedStarred(state, stack) }));
}
// A quiet folder's visibility is decided once when painting its section.
// Looking up focus for each reply must not walk all the others again.
const paintedCoordination = (state, stack) =>
  parts.get(state.sections.get(stack.id))?.coordinationRevealed ?? coordinationRevealed(state, stack);

// Whether the page draws message id, by its one view: its stack on show
// (shownView, which a dossier a link drew where it sits is), and in it, under
// Only new, the New items alone, else its head and the replies its level
// shows. Every decision about what is drawn asks this (the keys' focus, the
// card a redraw holds), never the DOM. A message no stack holds (one Core's
// messages do not name) is drawn as Only new draws it.
export function drawn(list, id) {
  const state = stackState(list), view = shownView(state, paintedCoordination);
  if (state.waiting.has(id) || state.waitingMembers.has(id) || state.trashed.has(id)) return false;
  const found = drawnIndexes.get(state).get(id), stack = found?.stack;
  if (stack ? view.hidden(stack) : state.singleDossierRoot !== undefined || state.noticeRoots) return false;
  const item = found?.item ?? { id };
  if (view.only) return Boolean(view.only(item));
  if (!stack || state.landingPeeks.has(id)) return true;
  if (item === stack.head) return !parts.get(state.sections.get(stack.id))?.hiddenAsk;
  const level = levelOf(state, stack.id);
  // Use the final selection, including layout-only rows and arrival folds.
  // Looking up every visible card must not select the whole dossier again.
  const painted = parts.get(state.sections.get(stack.id));
  if (level !== 'open' && painted?.foldedView) return painted.foldedView.shown.has(id);
  if (painted?.shownReplies) return painted.shownReplies.has(id);
  const record = recordOf(state, stack, level);
  const open = state.openRuns.get(stack.id);
  if (level === 'open' && open) return open.shown.has(id);
  // A settled exchange can show one addressed reply and hide its neighbour.
  if (level === 'open' && painted?.exchangeShown) return painted.exchangeShown.has(id);
  const sent = sentRow(state, stack, level);
  const kept = each => state.kept.has(each.id);
  return shown(stack, item, { level, record, kept, pins: state.messagePins,
    writing: each => state.writing?.has(each.id), newReply: each => state.unreadKept.has(each.id),
    reading: readingReply(state, sent, kept), peeked: each => state.peeked.has(each.id),
    revealed: each => !sent && state.revealedFilled.has(each.id),
    earlier: state.earlier.has(stack.id), held: state.held.get(stack.id) ?? null });
}

// A closed dossier with its first message and cover has a local Record
// disclosure. Other views keep their own reply selection.
export function hasDossierRecord(state, stack, cover = stackCover(stack, { alone: true, provenance: true })) {
  const recorded = cover || stack.head.acts?.cover_revision || positionOf(stack)?.cover_revision;
  return Boolean(recorded && stack.replies.length && !state.only && !state.apart?.has(stack.id) && stack.dossier === stack.id);
}

function recordOf(state, stack, level) {
  return stack.dossier !== state.singleDossierRoot && level !== 'open' && hasDossierRecord(state, stack)
    ? state.recordOpen.has(stack.id) : null;
}

const waitingForReader = (item, viewer) => item.question?.state === 'waiting' &&
  item.question.waiting_on?.includes(viewer) && !item.withdrawal && !item.removal && !item.withheld;

// A passive focus/scroll hold can also set heldReply. Only an editor on
// the reply protects its body from an explicit fold.
const canFoldRetainedReply = (state, item, closingEmptyReply = false) => !starredOrPinned(item, state.messagePins) && !item.yours?.note &&
  (closingEmptyReply || !item.yours?.reply && !state.writing.has(item.id)) && !state.on?.writingSource?.(item.id) &&
  !waitingForReader(item, state.viewer);

// Only a currently displayed whole reply in a closed dossier needs a
// visit-local override. Look it up in the current paint's index.
export function foldableClosedReply(list, id, { closingEmptyReply = false } = {}) {
  const state = states.get(list), found = state && drawnIndexes.get(state).get(id);
  if (!found || found.item === found.stack.head) return false;
  const folded = parts.get(state.sections.get(found.stack.id))?.foldedView;
  return Boolean(folded?.shown.has(id) && !state.folded.has(id) && !state.earlierRows.has(id) &&
    canFoldRetainedReply(state, found.item, closingEmptyReply));
}

// A cover can include waits beyond the loaded replies. Use the sequence
// carried by that cover for those, but respect newer local question state.
function readerAsks(cover, { state, messages }) {
  const covered = new Set();
  let firstAsk = null;
  if (state.only || state.noticePage || !state.viewer) return { covered, firstAsk };
  for (const wait of cover?.waiting ?? []) {
    if (wait.met || !wait.ask_id || (wait.actor_id ?? cover.owner) !== state.viewer) continue;
    const ask = messages.get(wait.ask_id);
    if (ask && (!waitingForReader(ask, state.viewer) || ask.question.archived)) continue;
    covered.add(wait.ask_id);
    const seq = ask?.seq ?? wait.ask_seq;
    if (Number.isSafeInteger(seq)) firstAsk = Math.min(firstAsk ?? Infinity, seq);
  }
  return { covered, firstAsk };
}

// A wait is a live fact, not a visit hold. A read ask stops forcing a
// whole card as soon as this reader's part of the question is settled.
function foldedView(state, stack, unread, covered, chat) {
  const whole = new Set(), explicit = new Set(), readAfterAsk = new Set();
  const show = item => {
    if (state.explicitReplyFolds.has(item.id) && canFoldRetainedReply(state, item) &&
        rowFolded(item, { pins: state.messagePins, peeked: each => state.peeked.has(each.id) })) explicit.add(item.id);
    else whole.add(item.id);
  };
  // A partial page can put a post-Ask reply in the missing root's slot.
  const standIn = stack.dossier !== stack.id && stack.readerAskSeq != null && stack.head.seq > stack.readerAskSeq;
  for (const item of chat || standIn ? [stack.head, ...stack.replies] : stack.replies) {
    if (item.withdrawal || item.removal || item.withheld) {
      state.unreadKept.delete(item.id);
      continue;
    }
    if (chat) {
      if (unread(item)) state.unreadKept.add(item.id);
      if (state.unreadKept.has(item.id) || state.kept.has(item.id) || starredOrPinned(item, state.messagePins)) show(item);
    } else if (waitingForReader(item, state.viewer)) {
      state.unreadKept.delete(item.id);
      if (!covered.has(item.id)) whole.add(item.id);
    } else if (stack.readerAskSeq != null && item.seq > stack.readerAskSeq) {
      // Follow the current read receipt instead of keeping New for this visit.
      state.unreadKept.delete(item.id);
      if (unread(item) || state.explicitReplyFolds.has(item.id)) show(item);
      else readAfterAsk.add(item.id);
    } else {
      if (unread(item)) state.unreadKept.add(item.id);
      if (state.unreadKept.has(item.id) || state.explicitReplyFolds.has(item.id)) show(item);
    }
  }
  return { whole, explicit, readAfterAsk, shown: new Set() };
}

// Use the same lazy full-source reader as the dossier's first and last cards.
export const wholeFoldedReplies = section => parts.get(section)?.foldedView?.whole;

// The page as stepping reads it (stack-order.mjs, pageOf and stepTarget).
export const stackPage = (state, messages = null) => pageOf(state.stacks, shownView(state),
  { known: messages?.values() ?? [], viewer: state.viewer, trashed: state.trashed, trashedRoots: state.trashedRoots });

// The stack an entry is in, as last drawn: { stack, section (null for a
// message on its own), head: whether the entry is its head, index }.
export function stackOf(list, entry) {
  const state = stackState(list), id = entry?.dataset?.id;
  const index = state.stacks.findIndex(stack => stack.id === id || stack.replies.some(item => item.id === id));
  if (index < 0) return null;
  const stack = state.stacks[index];
  return { stack, index, head: stack.id === id, section: state.sections.get(stack.id) ?? null };
}

export function regroupDossierAfterReply(list, parent) {
  const state = states.get(list);
  const stack = state && drawnIndexes.get(state).get(parent)?.stack;
  const view = stack && state.openRuns.get(stack.id);
  if (!view) return false;
  view.recompute = true;
  return true;
}

// Where the New line goes for message seq: under the lowest stack holding
// anything new since it (stack-order.mjs, lineUnder), so the line never cuts a
// stack in two. The seq itself when no loaded stack holds it. When that stack
// is not on show (below a closed More), the line takes the first place shown
// after it, under the nearest stack shown above it, rather than sitting below
// More; with none shown above it there is no line.
export function lineSeq(list, seq) {
  const state = states.get(list);
  if (!seq || !state) return seq;
  const at = lineUnder(state.stacks, seq, state.viewer);
  if (at === null) return entries(list).some(entry => Number(entry.dataset.seq) === seq &&
    (state.waiting.has(entry.dataset.id) || state.waitingMembers.has(entry.dataset.id) || state.trashed.has(entry.dataset.id))) ? null : seq;
  const view = shownView(state);
  if (!view.hidden(state.stacks[at])) return state.stacks[at].newest;
  const above = state.stacks.slice(0, at).findLast(stack => !view.below(stack) && !view.hidden(stack));
  return above ? above.newest : null;
}

// Opens the stack that folds entry away, so the entry can be shown or take
// the focus; full: a head shows its full message too. A message the reader
// folded opens from its row for this view (a link, search, Starred), and its
// fold stays theirs in Core: nothing is written; one in a dossier put below
// More is drawn where the dossier sits (here) while Core holds the dossier at
// the place it held when the link was followed, until an Archive or
// Bring back on any device. The page may not yet have heard of a move Core
// made before then (item 426): until the page has read Core's place again,
// the dossier is drawn where it sits wherever Core holds it (pending), and
// that read's place is the one it holds to (stack-feed.mjs, landedBelow).
// An earlier reply opens their row and shows whole for this visit (476).
// A full landing on the first message shows it whole without opening the
// earlier replies (875); an already-opened row stays as the reader left it.
// open expands as far as the target in an open dossier. A landing into a
// closed dossier peeks at its target for this visit, leaving the level alone.
export function reveal(entry, { full = false, open = false, record: showRecord = false, loadCoverHistory = true, landing = false } = {}) {
  const feed = entry?.closest?.('#messages');
  if (feed && states.has(feed)) {
    const state = stackState(feed);
    const stack = state.stacks.find(each => each.id === entry.dataset.id || each.replies.some(item => item.id === entry.dataset.id));
    if (!state.showCoordination && stack && state.coordination.has(stack.id)) {
      state.coordinationHere.add(entry.dataset.id); state.again();
    }
  }
  const section = entry?.closest?.('.reply-stack');
  const list = section ? section.parentElement : entry?.parentElement;
  if (!list || !states.has(list)) return entry;
  const state = stackState(list), id = section?.dataset.stack, own = entry.dataset.id;
  const record = showRecord && own !== id && section?.querySelector(':scope > .stack-record-toggle');
  const center = state.singleDossierRoot && section?.dataset.dossier === state.singleDossierRoot;
  const closedCenter = center && levelOf(state, id) !== 'open';
  const keepClosed = (landing || closedCenter && own !== id) && section && !record && levelOf(state, id) !== 'open';
  if (showRecord && !record) open = true;
  let changed = Boolean(!keepClosed && section && (entry.hidden || open || full && own === id) && state.sentRows.delete(id));
  const openingRecord = record && !state.recordOpen.has(id);
  if (record) {
    if (openingRecord) { state.recordOpen.add(id); changed = true; }
    if (!state.peeked.has(own)) { state.peeked.add(own); changed = true; }
  } else if (keepClosed && (!state.landingPeeks.has(own) || !state.peeked.has(own))) {
    state.landingPeeks.add(own);
    state.peeked.add(own);
    changed = true;
  } else if (closedCenter && open && !keepClosed) {
    state.centerFolds.delete(state.singleDossierRoot);
    state.centerOpens.add(state.singleDossierRoot);
    changed = true;
  } else if (!center && !keepClosed && section && (entry.hidden || levelOf(state, id) === 'head')) {
    state.levels.set(id, 'open'); changed = true;
  }
  if (!center && !keepClosed) {
    if (section && full && own === id && state.levels.get(id) !== 'open') {
      const level = levelOf(state, id);
      // Keep the explicit open choice without redrawing a dossier that
      // already shows at that level.
      state.levels.set(id, 'open');
      changed ||= level !== 'open';
    }
    if (section && open && state.levels.get(id) !== 'open') { state.levels.set(id, 'open'); changed = true; }
  }
  const stack = state.stacks.find(each => each.id === own || each.replies.some(item => item.id === own));
  let exchange = state.exchangeViews.get(id);
  if (!state.exchangeViews.has(id) && stack && stack.id === stack.dossier && own !== id && state.headerUnread && !state.only && levelOf(state, id) === 'open') {
    exchange = dossierExchangeRows(stack.replies, null)?.view;
    if (exchange) state.exchangeViews.set(id, exchange);
  }
  const group = exchange?.members.get(own);
  if (!keepClosed && group && !exchange.open.has(group)) { exchange.open.add(group); changed = true; }
  if (section && state.headerUnread && !state.only && (own !== id || full)) {
    if (!state.peeked.has(own) && (entry.hidden || state.earlierRows.has(own))) {
      state.peeked.add(own); changed = true;
    }
    if (state.earlierRows.has(own) && !state.whole.has(own)) { state.whole.add(own); changed = true; }
  } else {
    if (section && stack && (own !== id || full) && earlierOf(stack, levelOf(state, id), { held: state.held.get(id) ?? null }).some(item => item.id === own)) {
      if (own !== id && !state.earlier.has(id)) { state.earlier.add(id); changed = true; }
      if (!state.whole.has(own)) { state.whole.add(own); changed = true; }
    }
  }
  if (state.folded.has(own)) { state.peeked.add(own); changed = true; }
  if (stack && positionOf(stack)?.below) {
    const mark = { place: placeOf(positionOf(stack)), pending: true,
      ...(state.keepArchivedStarred && { kept: !positionOf(stack)?.aside_done?.ask_id && archivedStarred(state, stack) }) };
    state.here.set(own, mark); state.on?.landedBelow?.(own, mark); changed = true;
  }
  if (openingRecord && stack && state.on?.readCoverRevisions && hasDossierRecord(state, stack)) {
    if (loadCoverHistory) void loadCoverRevisions(section, stack, state);
    else {
      coverHistoryOf(section);
      state.again();
    }
  } else if (changed) state.again();
  return state.on?.entryFor?.(own) ?? entry;
}

// Whether a press at target falls on an earlier message's row as the page
// draws it (item 476): the card is drawn as that row, the press is not on a
// first message's tab above it, and Only new, which draws the card whole with
// no row in it, is off. Anywhere else the card acts as any card does.
export function onEarlierRow(entry, target) {
  const card = cardIn(entry);
  return card.dataset.earlier === 'true' && !target?.closest?.('.stack-head') && !card.closest('.only-new');
}

// A click on a message drawn as its folded row unfolds it (its head row's
// click does, for a stack's first message: headClick). One drawn as an
// earlier message's row shows whole in place, for this visit, recording
// nothing (item 476). Answers whether the click was the row's.
export function foldedClick(list, entry, event) {
  if (!entry || event?.target?.closest?.('.message-window-header')) return false;
  const state = stackState(list), id = entry.dataset.id, floating = 'floatingEntry' in entry.dataset;
  if (onEarlierRow(entry, event?.target) && state.earlierRows.has(id)) { state.whole.add(id); state.again(); return true; }
  const card = cardIn(entry);
  if (card.dataset.folded !== 'true' || (!floating && !state.folded.has(id))) return false;
  // A folded Chat bubble still shows the run's byline. Leave its agent
  // card and color controls to the message's own click handler.
  if (card.dataset.chatBubble && event?.target?.closest?.('.author-name, .delegated-for')?.closest('.message-author')) return false;
  // A personal Chat fold can sit inside a between-others fold. When the
  // full reply needs a card, one press must get past both layers.
  if (card.dataset.chatBubble) opened(entry);
  if (!floating && (state.contextRows.has(id) || state.recordRows.has(id))) { state.peeked.add(id); state.again(); return true; }
  state.on?.unfold?.(id);
  return true;
}

// A click on a stack's head row outside the title and pencil shows or hides
// its full message. The row is the dossier's title whether its first
// message is folded or not (item 471). Answers whether the click was the
// row's; a click on the full message, its folded row included, is not, and
// does what it does on any card: so too on a head a folded stack shows whole
// (a gathered stack's, item 550, paintStack).
export function headClick(list, entry, event) {
  const found = stackOf(list, entry), state = stackState(list);
  if (!found?.head || !found.section || !found.stack.replies.length) return false;
  const { stack } = found, act = event?.target?.closest?.('.stack-act')?.dataset.stackAct;
  if (act === 'new') { state.on?.newest?.(stack, event.target.closest('.stack-new-action')); return true; }
  if (act === 'rename' || event?.target?.closest?.('.stack-name')) return true;
  // The first message drawn as an earlier one's row, under the tab: a press
  // there shows it whole, for this visit (item 476); the tab acts as before.
  if (state.earlierRows.has(stack.id) && onEarlierRow(entry, event?.target)) { state.whole.add(stack.id); state.again(); return true; }
  const open = levelOf(state, stack.id) === 'open', row = Boolean(event?.target?.closest?.('.stack-head'));
  if (act === 'hide' || (open && row)) {
    state.on?.acted?.(stack.id);
    setLevel(state, stack, 'folded', { save: true }); state.again();
    return true;
  }
  if (!open && (row || found.section.dataset.headOpen !== 'true')) { setLevel(state, stack, 'open', { save: true }); state.again(); return true; }
  return false;
}

// A click on the header of a message a dossier shows whole (who wrote it and
// when) folds it, for the reader alone (item 471); its words, its bar and
// Return open the Reader. A control in the header (the star, the reply arrow)
// answers its own press. Answers whether the click was the header's.
export function headerClick(list, entry, event) {
  const card = entry && cardIn(entry), header = event?.target?.closest?.('.message-author');
  if (!header || header.parentElement !== card || card.dataset.folded === 'true') return false;
  const control = event.target.closest('a, button, [role=button], input, textarea, select');
  if (control && control !== card) return false;
  if (!foldHeaderContext(entry)) return false;
  stackState(list).on?.fold?.(entry.dataset.id);
  return true;
}

// The same dossier context owns the header's act and its visual affordance.
function foldHeaderContext(entry) {
  const section = entry?.closest('.reply-stack');
  return section?.dataset.single === 'false' && !section.closest('.only-new');
}

function foldCueLayout(doc) {
  const ViewObserver = doc.defaultView?.ResizeObserver;
  if (!ViewObserver || !doc.createRange) return null;
  if (foldCueLayouts.has(doc)) return foldCueLayouts.get(doc);
  const pending = new Set();
  const queue = header => {
    const schedule = swipeLanding(doc.defaultView) ? afterPaint : onLayout;
    if (!pending.size) schedule(doc.defaultView, () => {
      const changes = [];
      const words = doc.createRange();
      for (const header of pending) {
        const drawn = foldHeaders.get(header.parentElement);
        if (!header.isConnected || drawn?.header !== header || !drawn.foldGlyph) {
          sizes.unobserve(header);
          continue;
        }
        const box = header.getBoundingClientRect();
        const left = box.left + (box.width - Number(drawn.foldGlyph.getAttribute('width'))) / 2;
        const update = header.querySelector(':scope > .message-update:not([hidden])');
        if (update && header.firstElementChild && update.getBoundingClientRect().top >= header.firstElementChild.getBoundingClientRect().bottom - 1) {
          words.setStart(header, 0);
          words.setEndBefore(update);
        } else words.selectNodeContents(header);
        const clear = box.width > 0 && [...words.getClientRects()].every(rect => rect.width === 0 || rect.right <= left - 12);
        changes.push([drawn.foldGlyph, clear]);
      }
      pending.clear();
      return () => {
        for (const [glyph, clear] of changes) glyph.toggleAttribute('data-byline-clear', clear);
      };
    });
    pending.add(header);
  };
  const sizes = new ViewObserver(entries => { for (const entry of entries) queue(entry.target); });
  const layout = { queue, sizes };
  foldCueLayouts.set(doc, layout);
  return layout;
}

// Repainting the byline may change its width without resizing the header.
export function refreshFoldCue(header) {
  if (header && foldHeaders.get(header.parentElement)?.foldGlyph) foldCueLayout(header.ownerDocument)?.queue(header);
}

// The glyphs sit outside the byline so its redraw leaves them intact. The
// left chevron serves both views, while the center glyph serves open cards.
function paintFoldHeader(entry, doc) {
  const card = cardIn(entry), header = card.querySelector(':scope > .message-author');
  const eligible = Boolean(header && foldHeaderContext(entry)), prior = foldHeaders.get(card);
  const open = eligible && card.dataset.folded !== 'true' && card.dataset.earlier !== 'true';
  card.classList.toggle('message-header-foldable', eligible);
  if (prior?.header !== header || !eligible) prior?.header.classList.remove('message-fold-header');
  if (prior?.foldGlyph && (prior.header !== header || !open)) foldCueLayouts.get(doc)?.sizes.unobserve(prior.header);
  if (!eligible) {
    prior?.chevron.remove();
    prior?.foldGlyph?.remove();
    foldHeaders.delete(card);
    return;
  }
  header.classList.add('message-fold-header');
  let chevron = prior?.chevron;
  if (!chevron) {
    const ns = 'http://www.w3.org/2000/svg';
    chevron = doc.createElementNS(ns, 'svg');
    chevron.classList.add('message-header-chevron');
    for (const [key, value] of Object.entries({ viewBox: '0 0 16 16', width: '14', height: '14', 'aria-hidden': 'true', focusable: 'false' })) chevron.setAttribute(key, value);
    const path = doc.createElementNS(ns, 'path');
    for (const [key, value] of Object.entries({ d: 'M4.5 6.5L8 10l3.5-3.5', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.8', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' })) path.setAttribute(key, value);
    chevron.append(path);
  }
  if (chevron.parentElement !== card) card.append(chevron);
  let foldGlyph = prior?.foldGlyph;
  if (!open) {
    foldGlyph?.remove();
    foldGlyph = null;
  } else {
    if (!foldGlyph) {
      foldGlyph = glyph('fold', doc, 14);
      foldGlyph.classList.add('message-header-fold-glyph');
    }
    if (foldGlyph.parentElement !== card) card.append(foldGlyph);
  }
  foldHeaders.set(card, { header, chevron, foldGlyph });
  if (foldGlyph) {
    const layout = foldCueLayout(doc);
    if (prior?.header !== header || !prior.foldGlyph) layout?.sizes.observe(header);
    layout?.queue(header);
  }
}

// Lets go of the replies kept in view in the stacks where pick(section)
// holds, so they fold as they now would (a stack dealt with, read elsewhere),
// and of the full message a head was showing.
export function unkeep(list, pick) {
  const state = stackState(list);
  let changed = false;
  for (const stack of state.stacks) {
    const section = state.sections.get(stack.id);
    if (!section || !pick(section)) continue;
    changed = state.unreadKept.delete(stack.id) || changed;
    for (const item of stack.replies) {
      changed = state.kept.delete(item.id) || changed;
      changed = state.unreadKept.delete(item.id) || changed;
      changed = state.explicitReplyFolds.delete(item.id) || changed;
    }
    if (state.levels.get(stack.id) === 'open') { setLevel(state, stack, 'folded'); changed = true; }
  }
  if (changed) state.again();
}

// Snapshot endpoints as identities, not a cloned Range: clones retarget too.
// The live clone is instead a witness of DOM-only retargeting. A replacement
// Selection Range or a direct edit of its boundaries must win over our restore.
function keepRangeDuringMove(parent, node, ref) {
  if (!node.isConnected) {
    parent.insertBefore(node, ref);
    return;
  }
  const doc = parent.ownerDocument, selection = doc?.getSelection?.();
  const range = selection?.rangeCount === 1 && !selection.isCollapsed ? selection.getRangeAt(0) : null;
  if (!range || !selection.setBaseAndExtent ||
      ![selection.anchorNode, selection.focusNode].some(end => node.contains(end))) {
    parent.insertBefore(node, ref); return;
  }
  const endpoint = (node, offset) => ({ node, offset, data: node.data,
    before: node.childNodes?.[offset - 1], after: node.childNodes?.[offset] });
  const anchor = endpoint(selection.anchorNode, selection.anchorOffset), focus = endpoint(selection.focusNode, selection.focusOffset);
  const witness = range.cloneRange(), active = doc.activeElement;
  let chosen = false;
  const choice = event => { if (event.type !== 'focusin' || event.target !== active) chosen = true; };
  const choices = ['focusin', 'pointerdown', 'keydown', 'beforeinput', 'selectstart'];
  for (const type of choices) doc.addEventListener?.(type, choice, true);
  const valid = end => end.node.isConnected && (end.data !== undefined ? end.node.data === end.data && end.offset <= end.data.length :
    end.offset <= end.node.childNodes.length && end.node.childNodes[end.offset - 1] === end.before && end.node.childNodes[end.offset] === end.after);
  try {
    parent.insertBefore(node, ref);
    if (chosen || doc.getSelection() !== selection || selection.rangeCount !== 1 || selection.getRangeAt(0) !== range ||
        !['startContainer', 'startOffset', 'endContainer', 'endOffset'].every(key => range[key] === witness[key]) ||
        !valid(anchor) || !valid(focus) ||
        doc.activeElement !== active && doc.activeElement && doc.activeElement !== doc.body) return;
    if (selection.anchorNode !== anchor.node || selection.anchorOffset !== anchor.offset ||
        selection.focusNode !== focus.node || selection.focusOffset !== focus.offset) {
      selection.setBaseAndExtent(anchor.node, anchor.offset, focus.node, focus.offset);
    }
  } finally {
    for (const type of choices) doc.removeEventListener?.(type, choice, true);
    witness.detach?.();
  }
}

// Detachment can send focus to the body. A real focus/input choice made by
// a caller during painting wins, including a deliberate choice of the body.
function keepArrangementFocus(doc, active) {
  let changed = false;
  const chosen = event => { if (event.type !== 'focusin' || event.target !== active) changed = true; };
  const types = ['focusin', 'pointerdown', 'keydown', 'beforeinput', 'selectstart'];
  if (active) for (const type of types) doc.addEventListener?.(type, chosen, true);
  return () => {
    if (active) for (const type of types) doc.removeEventListener?.(type, chosen, true);
    if (!changed && active?.isConnected && doc.activeElement !== active && (!doc.activeElement || doc.activeElement === doc.body)) active.focus({ preventScroll: true });
  };
}

// Puts each node of desired, in order, among parent's children that count,
// moving only what is out of place.
function reconcile(parent, desired, moved, counts = () => true) {
  const next = node => { while (node && !counts(node)) node = node.nextElementSibling; return node; };
  let ref = next(parent.firstElementChild);
  for (const node of desired) {
    if (node === ref) { ref = next(ref.nextElementSibling); continue; }
    keepRangeDuringMove(parent, node, ref);
    moved.push(node);
  }
}

const element = (doc, tag, className, text) => {
  const node = doc.createElement(tag); if (className) node.className = className; if (text !== undefined) node.textContent = text; return node;
};

function makeStack(doc, id) {
  const section = element(doc, 'div', 'reply-stack'), replies = element(doc, 'div', 'stack-replies');
  const toggle = element(doc, 'button', 'stack-toggle'); toggle.type = 'button';
  replies.id = `stack-replies-${id}`; toggle.setAttribute('aria-controls', replies.id);
  section.dataset.stack = id; section.setAttribute('role', 'group');
  parts.set(section, { replies, toggle, tools: makeTools(doc), header: element(doc, 'div', 'stack-frame-head'), lines: new Map(), placed: null, rename: null, cover: null, coverKey: '' });
  return section;
}

// The title bar's glyphs (item 473), at the right of the dossier's title bar:
// Reply, request a cover or refresh, Archive, More, and Close.
// More opens the same menu as right-clicking the first message. Each tool is
// a button of its own beside the head's card, never inside it (a card is
// itself a button), so Tab reaches it; it is named, with that name as its
// accessible label. stack-look.css shows them while the dossier is under the pointer,
// selected or holds the focus, and keeps their place while they are hidden.
function makeTools(doc) {
  const tools = element(doc, 'div', 'stack-tools');
  tools.setAttribute('role', 'group');
  tools.addEventListener('mousedown', event => {
    if (event.button !== 0 || !doc.documentElement.hasAttribute('data-touch-card-tools')) return;
    // WebKit sends mousedown after touchend. Blurring the header here can
    // clip the tools before the click and send it to the card underneath.
    const active = doc.activeElement;
    if (!tools.parentElement?.contains(active)) return;
    if (active.closest('.stack-head, .stack-toggle, .stack-tools, .dossier-cover.scroll-in-place') ||
        event.target.closest('[data-tool=update]')) event.preventDefault();
  });
  for (const name of ['reply', 'archive', 'menu', 'keep']) {
    const button = element(doc, 'button', 'stack-tool'); button.type = 'button'; button.dataset.tool = name;
    tools.append(button);
  }
  const menu = tools.querySelector('[data-tool=menu]');
  menu.setAttribute('aria-haspopup', 'menu'); menu.setAttribute('aria-expanded', 'false');
  return tools;
}

function nameTool(button, words) {
  if (button.getAttribute('aria-label') !== words) button.setAttribute('aria-label', words);
}

function paintHeaderRefresh(doc, section, p, cover, first, context, offered, bodyStart, compactHead) {
  // With a sheet the corner already announces errors. Without one, show
  // the same status under the tab, outside the row of tool hit areas.
  const showError = error => {
    if (cover || !error) {
      p.requestError?.remove();
      p.requestError = null;
      return;
    }
    if (!p.requestError) {
      p.requestError = coverRequestError(doc);
      const before = p.requestLine ?? bodyStart;
      if (compactHead?.parentElement === section) compactHead.after(p.requestError);
      else if (before.parentElement === section) section.insertBefore(p.requestError, before);
    }
    if (p.requestError.textContent !== error) p.requestError.textContent = error;
  };
  const update = offered && coverRefreshTool(doc, cover, first, context, p.update, showError);
  if (!update) {
    p.update?.remove();
    showError('');
  } else if (!p.update) p.tools.insertBefore(update, p.tools.querySelector('[data-tool=archive]'));
  p.update = update || null;
}

export function toggleDossierArchive(state, stack) {
  return state.on?.aside?.(stack, !positionOf(stack)?.below);
}

function paintTools(tools, stack, shown, { state, doc, prepareCenter }, sheet) {
  const reply = tools.querySelector('[data-tool=reply]'), archive = tools.querySelector('[data-tool=archive]'),
    menu = tools.querySelector('[data-tool=menu]'), keep = tools.querySelector('[data-tool=keep]');
  const original = stack.id === stack.dossier, position = positionOf(stack);
  const canReplyToOpening = original && !stack.head.withheld && !stack.head.removal && !stack.head.withdrawal &&
    !isDismissOnlyMessage(stack.head, state.viewer);
  tools.setAttribute('aria-label', `Dossier: ${shown.name}`);
  const latestReply = { label: 'Reply', glyph: 'reply', act: () => state.on?.reply?.(stack) };
  const latest = stack.replies.reduce((a, b) => b.seq > a.seq ? b : a, stack.head);
  reply.hidden = state.on?.canReplyToDossier === false || isDismissOnlyMessage(latest, state.viewer);
  nameTool(reply, latestReply.label);
  showGlyph(reply, latestReply.glyph, doc);
  reply.onclick = () => {
    if (reply.hidden) return;
    const coverAsk = !state.only && sheet?.querySelector('.cover-ask-field');
    if (coverAsk && !coverAsk.disabled && !coverAsk.hidden && !coverAsk.parentElement?.hidden &&
        !doc.defaultView?.matchMedia?.('(max-width: 760px)').matches) {
      if (sheet.closest('[data-window-cover]')) state.on?.openCover?.(sheet);
      else if (tools.parentElement?.dataset.compact === 'true') {
        setLevel(state, stack, 'open');
        state.on?.arrange?.();
      }
      coverAsk.focus();
      return;
    }
    if (canReplyToOpening && state.on?.replyToDossier && doc.defaultView?.matchMedia?.('(max-width: 760px)').matches)
      return state.on.replyToDossier(stack, reply);
    return latestReply.act();
  };
  archive.hidden = !position || position.trashed || !state.on?.aside;
  nameTool(archive, position?.below ? 'Bring back' : 'Archive');
  showGlyph(archive, position?.below ? 'back' : 'archive', doc);
  archive.onclick = () => toggleDossierArchive(state, stack);
  const putAway = stack.dossier === (prepareCenter ?? state.singleDossierRoot) && Boolean(state.on?.putDossierAway);
  keep.hidden = !putAway && !state.on?.canKeepDossier?.(stack);
  keep.toggleAttribute('data-center-put-away', putAway);
  nameTool(keep, putAway ? PUT_AWAY : CLOSE_IN_DOCK);
  showGlyph(keep, 'close', doc);
  keep.onclick = () => putAway ? state.on.putDossierAway(stack) : state.on?.keepDossier?.(stack);
  menu.disabled = !original;
  nameTool(menu, original ? 'More for this dossier' : 'First message not shown');
  if (menu.textContent !== '⋯') menu.textContent = '⋯';
  menu.onclick = () => state.on?.menu?.(stack, menu, reply.hidden ? [] : [latestReply]);
}

// A dossier's folder and title bar wear the colour of the agent who posted its
// first message (item 477), across their whole face, as that agent's cards
// do: the reader's own choice of colour for it, or its own. A dossier a
// person began, the reader's own included, keeps the neutral folder.
function paintFolderColor(section, stack, colorOf) {
  const color = stack.id === stack.dossier ? colorOf(stack.head) ?? null : null;
  if (color !== null && !AGENT_PALETTE.includes(color)) throw Error(`A folder colour must be one of the palette's, not ${color}.`);
  for (const name of AGENT_PALETTE) section.classList.toggle(`agent-${name}`, name === color);
  const shown = color === null ? '' : 'agent';
  if (section.dataset.color !== shown) section.dataset.color = shown;
  if (color && stack.head?.author_kind === 'agent') section.dataset.agentTint = '';
  else delete section.dataset.agentTint;
}

// Each drawn dossier's folder in the colour the reader now sees its first
// poster in, after they chose another colour for an agent: nothing else is
// drawn again, so nothing moves and no card loses what marks it.
export function paintFolderColors(list) {
  const state = states.get(list);
  if (!state) return;
  for (const stack of state.stacks ?? []) {
    const section = state.sections.get(stack.id);
    if (!section) continue;
    paintFolderColor(section, stack, state.colorOf);
    for (const control of parts.get(section).lines.values()) if (echoParts.has(control)) paintEchoColor(control, state.colorOf);
  }
}

// Item 550: a dossier whose stack another head now heads (stack-order.mjs,
// reheaded) keeps what the page holds of it for this visit, from its head
// before (from) to its head now (to): how far it is open, the first of the
// seven it shows, and whether its earlier-messages row was opened.
function rehead(state, from, to) {
  const runs = state.openRuns.get(from);
  if (runs) state.openRuns.set(to, runs); else state.openRuns.delete(to);
  state.openRuns.delete(from);
  for (const kept of [state.levels, state.held]) {
    if (kept.has(from)) kept.set(to, kept.get(from)); else kept.delete(to);
    kept.delete(from);
  }
  const sent = state.sentRows.get(from);
  if (sent) {
    state.sentRows.set(to, sent);
    if (state.savedLevels.has(from)) state.savedLevels.set(to, state.savedLevels.get(from));
  } else state.sentRows.delete(to);
  state.sentRows.delete(from);
  for (const visible of [state.earlier, state.recordOpen, state.coverChangesOpen]) {
    if (visible.delete(from)) visible.add(to); else visible.delete(to);
  }
}

// A line of the stack's (a fold line, a join line), kept across repaints by
// key, so one holding the focus keeps it.
function line(section, key, make) {
  const { lines } = parts.get(section);
  if (!lines.has(key)) lines.set(key, make());
  return lines.get(key);
}

const echoParts = new WeakMap();

function paintEchoColor(echo, colorOf) {
  const parent = echoParts.get(echo).parent;
  const color = parent ? colorOf(parent) : null;
  for (const name of AGENT_PALETTE) echo.classList.toggle(`agent-${name}`, name === color);
  echo.dataset.color = color ? 'agent' : '';
  if (color && parent.author_kind === 'agent') echo.dataset.agentTint = '';
  else delete echo.dataset.agentTint;
}

function makeEchoButton(doc) {
  const button = element(doc, 'button', 'reply-echo');
  button.type = 'button';
  const heading = element(doc, 'span', 'reply-echo-heading');
  const author = element(doc, 'span', 'reply-echo-author');
  const detail = element(doc, 'span', 'reply-echo-detail');
  const excerpt = element(doc, 'span', 'reply-echo-excerpt');
  heading.setAttribute('aria-hidden', 'true');
  excerpt.setAttribute('aria-hidden', 'true');
  heading.append(author, detail);
  button.append(heading, excerpt);
  echoParts.set(button, { author, detail, excerpt });
  return button;
}

function paintReplyEcho(section, entry, previous, { state, messages, nameOf, colorOf, doc, exchange, coveredSource, covered }, visible, parents, inRecord = true) {
  const card = cardIn(entry), item = messages.get(entry.dataset.id), id = item.reply_to;
  const parent = id ? messages.get(id) : null;
  const group = exchange?.members.get(item.id);
  const sameExchange = group && group === exchange.members.get(id);
  const hasContext = visible && (!state.only || state.only(item)) && id && item.reply_to_author &&
    !item.withheld && !item.removal && !item.withdrawal && !item.reply_to_withheld && !parent?.withheld;
  const adjacent = hasContext && id === previous?.dataset.id;
  if (adjacent) card.dataset.replyParentVisible = '';
  else delete card.dataset.replyParentVisible;
  const marker = replyMarkers.get(card);
  if (!inRecord || !hasContext || adjacent || sameExchange || id === coveredSource || covered?.has(id)) {
    marker?.remove();
    replyMarkers.delete(card);
    delete card.dataset.replyEcho;
    return null;
  }

  const name = nameOf(item.reply_to_author);
  const sent = parent?.sent_ms ?? item.reply_to_sent_ms;
  const time = Number.isSafeInteger(sent) ? shownTime(sent) : '';
  const removal = parent?.removal ?? item.reply_to_removal;
  const source = `${name === 'You' ? 'your' : `${name}'s`} message${time ? ` from ${time}` : ''}`;
  const label = removal?.kind === 'unsent' ? `Go to the dossier for ${source}` : `Go to ${source}`;
  const land = () => {
    if (removal?.kind !== 'unsent') return state.on?.landReply?.(id);
    // Core has removed the original's card and source. Its dossier is the
    // place still available from this reply.
    section.tabIndex = -1;
    section.scrollIntoView({ block: 'nearest' });
    section.focus({ preventScroll: true });
  };
  // Cards condense repeated references to an inline time. Every Chat bubble
  // needs its own words-only link, even when another reply quoted this parent.
  if (parents?.has(id)) {
    card.dataset.replyEcho = '';
    const button = marker ?? element(doc, 'button', 'reply-echo-marker');
    button.type = 'button';
    button.dataset.words = time ? `↩ ${shownTime(sent, sent)}` : '↩';
    button.setAttribute('aria-label', label);
    button.onclick = event => { event.stopPropagation(); return land(); };
    replyMarkers.set(card, button);
    return null;
  }
  parents?.add(id);
  marker?.remove();
  replyMarkers.delete(card);

  const withdrawn = Boolean(parent?.withdrawal || item.reply_to_withdrawn || removal);
  const quote = !parents && !withdrawn && chatParentQuote(item, parent);
  const cited = quote && messagePreview({ body: quote });
  const words = withdrawn ? '' : cited || messagePreview(parent ?? { body: item.reply_to_excerpt, preview: true });
  card.dataset.replyEcho = cited ? 'quote' : '';
  const echo = line(section, `reply-echo:${item.id}`, () => makeEchoButton(doc));
  const parts = echoParts.get(echo);
  parts.parent = parent ?? { author_id: item.reply_to_author, author_kind: item.reply_to_author_kind };
  parts.author.dataset.words = name;
  parts.detail.dataset.words = `${time ? ` · ${time}` : ''}${withdrawn ? ' · withdrawn' : ''}`;
  parts.excerpt.dataset.words = words;
  if (words && echo.dataset.echoWords === undefined) echo.dataset.echoWords = '';
  else if (!words && echo.dataset.echoWords !== undefined) delete echo.dataset.echoWords;
  paintEchoColor(echo, colorOf);
  echo.setAttribute('aria-label', label);
  const description = [withdrawn ? 'Withdrawn' : words, item.reply_cover_section && `Replying to the cover · ${item.reply_cover_section}`].filter(Boolean).join('. ');
  if (description) echo.setAttribute('aria-description', description);
  else echo.removeAttribute('aria-description');
  echo.onclick = land;
  return echo;
}

function placeReplyMarker(entry) {
  const card = cardIn(entry), marker = replyMarkers.get(card);
  if (!marker || marker.closest('.message-edit-in-card')) return;
  const summary = card.dataset.earlier === 'true' ? earlierRows.get(card)
    : card.dataset.folded === 'true' ? foldedRows.get(card) : null;
  const row = entry !== card ? entry : summary?.querySelector('.folded-words');
  if (row) {
    if (row.firstElementChild !== marker) row.prepend(marker);
  } else {
    const preview = card.querySelector(':scope > .message-preview');
    if (preview) placeInlineReplyMarker(preview, marker);
  }
}

function answerQuestionTime(answer, messages) {
  return messages.get(answer?.reply_to)?.sent_ms ?? answer?.reply_to_sent_ms;
}

function latestAnswerForReader(stack, cover, viewer, messages) {
  const waits = [...(cover?.waiting ?? []), ...(cover?.answered_choices ?? [])];
  const coverMessages = new Set(waits.flatMap(wait => [wait.ask_id, wait.message_id]));
  return stack.replies.reduce((latest, item) => {
    // Public agent Asks to this person use a linked cover wait, even after it
    // settles and the cover moves on. The Record owns their quoted reply.
    if (item.author_kind !== 'agent' || item.reply_to_author !== viewer || !item.reply_to ||
        item.withheld || item.removal || item.withdrawal || item.reply_to_withheld ||
        item.reply_to_withdrawn || item.reply_to_removal || coverMessages.has(item.id) ||
        item.intent === 'ask' && !item.whisper && item.addressees?.includes(viewer)) return latest;
    if (!latest) return item;
    const currentQuestionAt = answerQuestionTime(item, messages);
    const latestQuestionAt = answerQuestionTime(latest, messages);
    if (currentQuestionAt != null && latestQuestionAt != null && currentQuestionAt !== latestQuestionAt) {
      return currentQuestionAt > latestQuestionAt ? item : latest;
    }
    return latest.seq >= item.seq ? latest : item;
  }, null);
}

function pendingQuestionForReader(stack, viewer, answer, messages) {
  const answeredQuestion = messages.get(answer?.reply_to);
  const answeredQuestionAt = answerQuestionTime(answer, messages);
  let newest = null, fallback = null;
  for (const item of [stack.head, ...stack.replies]) {
    if (item.author_id !== viewer || item.intent !== 'ask' || item.awaiting_ask_reply !== true ||
        item.withheld || item.removal || item.withdrawal || !item.addressees?.length) continue;
    if (item.seq > (newest?.seq ?? 0)) newest = item;
    if (item.seq <= (fallback?.seq ?? 0) || (answeredQuestion ? item.seq <= answeredQuestion.seq
      : answeredQuestionAt != null ? item.sent_ms < answeredQuestionAt
      : answer && item.seq <= answer.seq)) continue;
    fallback = item;
  }
  if (!newest) return null;
  // A reply elsewhere can answer a more recent note. Keep the outstanding
  // Ask visible so its reader can follow that reply without treating it as an answer.
  const elsewhere = latestReplyElsewhere(stack, newest);
  // An edit-added reply can belong to this same message while the original
  // Ask still waits on its own recipients.
  const answeredEdit = answer?.reply_to === newest.id && newest.added_edit_asks?.includes(answer.author_id);
  if (elsewhere || newest === fallback || answeredEdit) return { pending: newest, elsewhere };
  return fallback ? { pending: fallback, elsewhere: latestReplyElsewhere(stack, fallback) } : null;
}

function answerQuestionRow(doc, tag = 'div') {
  const row = element(doc, tag, 'stack-answer-question');
  row.append(element(doc, 'strong', '', 'You asked:'), element(doc, 'span'));
  return row;
}

function latestReplyElsewhere(stack, pending) {
  return [stack.head, ...stack.replies].reduce((latest, item) => {
    if (!(item.seq > (latest?.seq ?? pending.seq)) || !item.reply_to || item.reply_to === pending.id ||
        item.author_kind !== 'agent' || !pending.addressees.includes(item.author_id) ||
        item.withheld || item.removal || item.withdrawal) return latest;
    const toAsker = item.addressees?.length ? item.addressees.includes(pending.author_id)
      : item.reply_to_author === pending.author_id;
    return toAsker ? item : latest;
  }, null);
}

export function revealPendingQuestion(entry) {
  const section = entry?.closest('.reply-stack');
  const row = section?.querySelector(':scope > .stack-pending-question');
  if (!row || row.dataset.pendingQuestion !== entry.dataset.id) return false;
  const state = stackState(section.parentElement);
  const id = entry.dataset.id;
  if (!state.pendingPeeks.has(id)) {
    state.pendingPeeks.add(id);
    state.peeked.add(id);
    state.again();
  }
  return true;
}

function paintPendingQuestion(section, pending, elsewhere, entry, { state, nameOf, doc }) {
  if (!pending) return null;
  const words = messagePreview(pending);
  if (!words) return null;
  const pair = line(section, `pending-question:${pending.id}`, () => {
    const row = element(doc, 'div', 'stack-answer-pair stack-pending-question');
    row.dataset.pendingQuestion = pending.id;
    row.setAttribute('role', 'group');
    const question = answerQuestionRow(doc, 'button');
    question.type = 'button';
    question.id = `pending-question-${pending.id}`;
    row.setAttribute('aria-labelledby', question.id);
    const edit = element(doc, 'button', 'stack-pending-edit');
    edit.type = 'button';
    edit.setAttribute('aria-label', 'Edit your question');
    edit.setAttribute('aria-keyshortcuts', 'E');
    edit.append(element(doc, 'span', 'choice-chip', 'Edit'));
    const waiting = element(doc, 'div', 'stack-answer-waiting');
    waiting.append(element(doc, 'span', 'stack-pending-recipients'), waitingDots(doc, 'Waiting for a reply'));
    row.append(question, edit, waiting);
    return row;
  });
  const [question, edit, waiting] = pair.children;
  const expanded = state.pendingPeeks.has(pending.id);
  question.hidden = expanded;
  edit.hidden = expanded || !state.on?.pendingEdit?.(pending);
  question.setAttribute('aria-expanded', String(expanded));
  detailText(question.children[1], words);
  const waitingOn = pending.added_edit_asks?.length ? pending.question?.waiting_on : null;
  detailText(waiting.children[0], (waitingOn ?? pending.addressees).map(nameOf).join(', '));
  const open = event => {
    if (expanded || event.defaultPrevented || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey ||
        !pair.isConnected || !revealPendingQuestion(entry)) return;
    state.on?.showPendingCard?.(pending.id, event.pointerType);
  };
  const editQuestion = event => {
    if (edit.hidden || !pair.isConnected) return;
    event.stopPropagation();
    state.on?.pendingEdit?.(pending)?.act();
  };
  pair.onclick = event => {
    if (!event.target.closest('a, .stack-pending-edit')) open(event);
  };
  edit.onclick = editQuestion;
  pair.onkeydown = event => {
    if (event.defaultPrevented || event.isComposing || event.repeat || event.metaKey || event.ctrlKey ||
        event.shiftKey || event.altKey || (event.target !== pair && event.target !== question)) return;
    if (event.key.toLowerCase() === 'e' && !edit.hidden) {
      event.preventDefault(); editQuestion(event);
    } else if (event.target === pair && (event.key === 'Enter' || event.key === ' ')) {
      event.preventDefault(); event.stopPropagation(); open(event);
    }
  };
  const link = pair.querySelector('.stack-pending-elsewhere');
  if (!elsewhere) link?.remove();
  else {
    const anchor = link ?? element(doc, 'a', 'stack-pending-elsewhere');
    if (!link) {
      const summary = element(doc, 'span', 'stack-pending-elsewhere-summary');
      summary.append('Replied', element(doc, 'span'), element(doc, 'span'));
      const arrow = element(doc, 'span', '', '›');
      arrow.setAttribute('aria-hidden', 'true');
      anchor.append(summary, arrow);
      pair.append(anchor);
    }
    const [timestamp, words] = anchor.firstElementChild.children;
    if (!Number.isSafeInteger(elsewhere.sent_ms)) {
      if (timestamp.firstChild) timestamp.replaceChildren();
    } else if (timestamp.firstElementChild?.dataset.ms !== String(elsewhere.sent_ms)) {
      timestamp.replaceChildren(' ', spokenNode(elsewhere.sent_ms, 'at', doc));
    }
    const excerpt = messagePreview(elsewhere);
    const quoted = excerpt.startsWith('“') ? excerpt : `“${excerpt}”`;
    detailText(words, excerpt ? `: ${quoted}` : '');
    anchor.href = '/?' + new URLSearchParams({ topic: elsewhere.topic_id, message: elsewhere.id });
    anchor.onclick = event => {
      if (event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || !state.on?.landReply) return;
      event.preventDefault();
      event.stopPropagation();
      return state.on.landReply(elsewhere.id, { highlight: true });
    };
  }
  return pair;
}

function paintAnswerPair(section, answer, { state, messages, nameOf, doc }) {
  if (!answer) return null;
  const parent = messages.get(answer.reply_to);
  if (parent?.withheld || parent?.removal || parent?.withdrawal) return null;
  const questionWords = messagePreview(parent ?? { body: answer.reply_to_excerpt, preview: true });
  const answerWords = messagePreview(answer);
  if (!questionWords || !answerWords) return null;
  const pair = line(section, `answer-pair:${answer.id}`, () => {
    const row = element(doc, 'div', 'stack-answer-pair');
    const reply = element(doc, 'button', 'stack-answer-reply');
    reply.type = 'button';
    reply.append(element(doc, 'strong', 'stack-answer-label'), element(doc, 'span', 'stack-answer-author'),
      element(doc, 'span', 'stack-answer-words'));
    row.append(answerQuestionRow(doc), reply);
    return row;
  });
  const [question, reply] = pair.children;
  const [label, author, words] = reply.children;
  const fresh = state.headerUnread(answer);
  pair.dataset.unread = String(fresh);
  detailText(question.children[1], questionWords);
  detailText(label, fresh ? 'Answers you' : 'Answered you');
  detailText(author, nameOf(answer.author_id));
  detailText(words, answerWords);
  reply.setAttribute('aria-label', `${label.textContent} · ${author.textContent}: ${answerWords}`);
  reply.setAttribute('aria-expanded', String(state.peeked.has(answer.id)));
  reply.onclick = () => {
    if (state.peeked.has(answer.id)) state.peeked.delete(answer.id);
    else state.peeked.add(answer.id);
    state.again();
  };
  return pair;
}

const hasRevision = item => Number.isSafeInteger(cardRevisionTime(item));

function paintRevision(section, entry, item, visible, { state, doc }) {
  const read = state.on?.readEditEcho;
  if (!read) return null;
  const key = `edit-echo:${item.id}`, revised = hasRevision(item);
  if (!revised && !parts.get(section).lines.has(key)) return null;
  const author = cardIn(entry).querySelector(':scope > .message-author');
  if (!author) return null;
  const whole = visible && !state.folded.has(item.id) && !state.earlierRows.has(item.id);
  const showsChanges = whole && revised &&
    !entry.dataset.windowReference && !Object.hasOwn(entry.dataset, 'exchangePlaceholder');
  const panel = showsChanges
    ? line(section, key, () => makeDossierEditEcho(doc, `dossier-changes-${item.id}`)) : null;
  placeDossierEditEcho(author, section, panel, item, read, () => state.again());
  return panel;
}

function paintRecordRevisions(section, stack, items, { state, nameOf, doc, moved }) {
  const revisions = items.flatMap(item => {
    const at = cardRevisionTime(item);
    const visible = state.showCoordination || !state.coordination.has(stack.id) || state.coordinationHere.has(item.id);
    return visible && Number.isSafeInteger(at) ? [{ item, at }] : [];
  });
  if (!revisions.length) return null;
  const rows = line(section, 'record-edits', () => element(doc, 'div', 'stack-record-edits'));
  rows.id = `stack-record-edits-${stack.id}`;
  const jumps = revisions.sort((a, b) => a.at - b.at || a.item.seq - b.item.seq).map(({ item, at }) => {
    const button = line(section, `record-edit:${item.id}`, () => {
      const node = element(doc, 'button', 'stack-record-edit');
      node.type = 'button';
      node.append(element(doc, 'span'), element(doc, 'span'));
      return node;
    });
    const author = messageWriter(item);
    detailText(button.firstElementChild, `${author === state.viewer ? 'You' : nameOf(author)} revised #${item.seq} · `);
    const time = button.lastElementChild;
    if (time.firstElementChild?.dataset.ms !== String(at))
      time.replaceChildren(timeNode(at, doc));
    button.onclick = () => state.on?.landReply?.(item.id, { highlight: true });
    return button;
  });
  reconcile(rows, jumps, moved);
  return { rows, jumps };
}

function editMarker(section, item, placement, { doc, nameOf, state }) {
  const marker = line(section, `edit-marker:${item.id}`, () => {
    const button = element(doc, 'button', 'stack-earlier stack-edit-marker');
    button.type = 'button';
    const arrow = element(doc, 'span', 'stack-edit-marker-arrow', '↻');
    arrow.setAttribute('aria-hidden', 'true');
    const name = element(doc, 'strong');
    const sent = element(doc, 'time', 'stack-edit-marker-sent');
    const edited = element(doc, 'time');
    const direction = element(doc, 'span', 'stack-edit-marker-direction', 'moved ↓');
    direction.setAttribute('aria-hidden', 'true');
    button.append(arrow, name, sent, edited, direction);
    button.dataset.editMarker = item.id;
    return button;
  });
  const [, name, sent, changed] = marker.children;
  const author = nameOf(messageWriter(item));
  const original = shownTime(item.sent_ms);
  const revised = shownTime(placement.at_ms);
  detailText(name, author);
  detailText(sent, ` · ${original}`);
  detailText(changed, ` · revised ${revised}`);
  const whose = item.author_id === state.viewer ? 'your' : `${author}’s`;
  marker.setAttribute('aria-label', `Go to ${whose} ${original} message, revised ${revised}`);
  marker.onclick = () => state.on?.landReply?.(item.id, { highlight: true });
  return marker;
}

function editMarkerRows(rows, stack, earlier) {
  const markers = [stack.head, ...stack.replies].flatMap(item => {
    const placement = editPlacement(item, stack.dossier);
    return placement ? [{ kind: 'edit-marker', item, placement }] : [];
  });
  if (!markers.length) return rows;
  markers.sort((a, b) => compareReplyPositions(a.placement.previous, b.placement.previous));
  const first = stack.replies[0];
  let next = 0;
  const takeBefore = position => {
    const before = [];
    while (next < markers.length && compareReplyPositions(markers[next].placement.previous, position) < 0)
      before.push(markers[next++]);
    return before;
  };
  const planned = [];
  for (const [index, row] of rows.entries()) {
    if (row.kind === 'fold' || row.kind === 'earlier') {
      const inRun = [];
      const last = row.items.at(-1) ?? (index === 0 && earlier ? first : null);
      if (last) inRun.push(...takeBefore(replyPosition(last, stack.dossier)));
      planned.push(inRun.length ? { ...row, markers: inRun } : row);
    } else {
      if (row.item) planned.push(...takeBefore(replyPosition(row.item, stack.dossier)));
      planned.push(row);
    }
  }
  return [...planned, ...markers.slice(next)];
}

const replies = n => (n === 1 ? 'reply' : 'replies');
// The head's row, set into its card: its short name (renamed in place), who
// started the stack and the marks of what that first message carries (an
// image, the reader's own note and saved reply: marks.mjs, item 127), how many
// replied and who, and what is new. The 646 star toggles its actual first message.
const headDetails = new WeakMap();
function paintHead(card, stack, section, { open, state, unread, nameOf, doc, separate = false, moreReplies = false, totalReplies = null, hasRecord = false }) {
  let row = headRows.get(card);
  if (!row) { row = element(doc, 'span', 'stack-head'); headRows.set(card, row); }
  if (card.firstElementChild !== row) card.prepend(row);
  card.classList.add('stack-head-card');
  let kept = headDetails.get(row);
  if (!kept) { kept = new Map(); headDetails.set(row, kept); }
  const piece = (key, make) => { if (!kept.has(key)) kept.set(key, make()); return kept.get(key); };
  const original = stack.id === stack.dossier;
  const current = target => row.isConnected && row.contains(target) &&
    row.closest('.reply-stack')?.dataset.stack === stack.id && drawnIndexes.get(state)?.get(stack.id)?.stack.id === stack.id;
  card.dataset.dossierHead = String(original);
  const name = piece('name', () => element(doc, 'span', 'stack-name'));
  // The whole heading is one text node. Even selecting a word outside
  // the link would lose its Range if a late name replaced that node.
  const currentName = () => current(name) && kept.get('nameSource') === onNamed;
  let latest, waiting = false;
  const paintName = text => {
    latest = text;
    if (waiting || name.textContent === text) return;
    const selection = name.textContent && name.isConnected && doc.getSelection?.();
    if (selection && !selection.isCollapsed && selection.containsNode(name, true)) {
      waiting = true;
      doc.addEventListener('selectionchange', () => {
        waiting = false;
        if (currentName()) paintName(latest);
      }, { once: true });
      return;
    }
    detailText(name, text);
  };
  const onNamed = () => {
    if (currentName()) paintName(dossierPreview(stack.head, { card: true }));
  };
  kept.set('nameSource', onNamed);
  const preview = item => original ? dossierPreview(item, { card: true, onNamed }) : 'Dossier';
  const head = headOf(stack, { preview, unread });
  if (totalReplies != null) head.count = totalReplies;
  if (!original) {
    head.count += 1;
    head.repliers = [...new Set([stack.head.author_id, ...head.repliers])];
    head.headNew = false;
    head.fresh = [stack.head, ...stack.replies].filter(unread).length;
  }
  const act = (name, className, text, title) => {
    const span = element(doc, 'span', `stack-act ${className}`, text); span.dataset.stackAct = name;
    return span;
  };
  paintName(head.name);
  name.classList.toggle('retracted-words', original && !head.typed && stack.head.removal?.kind === 'retracted');
  name.setAttribute('aria-description', head.typed ? `Named by ${nameOf(head.typed.by)}${head.mintedBy ? ' when the first reply landed' : ''} for everyone here. Double-click to rename.` : 'Double-click to give it a short name everyone here sees');
  if (separate) name.tabIndex = -1;
  else name.removeAttribute('tabindex');
  const rename = event => {
    event.stopPropagation();
    if (!current(event.currentTarget) || state.renaming === stack.id) return;
    event.preventDefault();
    state.on?.rename?.(stack);
  };
  // A single click leaves text selection to the browser and never reaches
  // the head row's fold or the message card's Reply.
  name.onpointerdown = event => {
    const last = state.lastTitleTap;
    state.lastTitleTap = null;
    state.titleTouch = event.pointerType === 'touch' && event.isPrimary
      ? { name, pointer: event.pointerId, x: event.clientX, y: event.clientY, last } : null;
  };
  name.onpointerup = event => {
    const touch = state.titleTouch;
    if (touch?.name !== name || touch.pointer !== event.pointerId) return;
    if (Math.hypot(event.clientX - touch.x, event.clientY - touch.y) > 12) state.titleTouch = null;
    else touch.at = event.timeStamp;
  };
  name.onpointercancel = () => { state.titleTouch = null; };
  name.onclick = event => {
    event.stopPropagation();
    const touch = state.titleTouch;
    state.titleTouch = null;
    if (touch?.name !== name || touch.at === undefined || event.detail === 0 || event.timeStamp - touch.at > 400) return;
    // WebKit delivers the taps but no dblclick. Only an accepted click
    // completes a tap, and the next press consumes it even if it becomes a swipe.
    const { last, at, x, y } = touch;
    if (last?.name === name && at - last.at <= 350 && Math.hypot(x - last.x, y - last.y) <= 24) {
      rename(event);
      return;
    }
    const tap = { name, at, x, y };
    state.lastTitleTap = tap;
    doc.addEventListener('pointerdown', next => {
      if (state.lastTitleTap !== tap) return;
      if (next.pointerType !== 'touch' || !next.isPrimary || !name.contains(next.target)) state.lastTitleTap = null;
    }, { capture: true, passive: true, once: true });
  };
  name.ondblclick = rename;
  const pen = piece('pen', () => {
    const node = element(doc, 'button', 'stack-act stack-pen'); node.type = 'button';
    node.dataset.stackAct = 'rename'; node.setAttribute('aria-label', 'Rename dossier');
    const pencil = doc.getElementById('new-message')?.querySelector('svg')?.cloneNode(true);
    if (pencil) node.append(pencil);
    return node;
  });
  pen.onclick = rename;
  const meta = piece('meta', () => element(doc, 'span', 'stack-meta'));
  const count = piece('count', () => element(doc, 'span', 'stack-count'));
  // The rail can be hidden on phones, and answered Asks have no rail row.
  // Revealing a link moves the stack above More without reopening it.
  const centered = original && state.singleDossierRoot === stack.dossier;
  const placement = centered && archivedStarred(state, stack) && positionOf(stack);
  const closed = placement?.below && !placement.aside_until_ms
    ? piece('closed', () => element(doc, 'span', 'stack-closed', 'closed')) : null;
  detailText(count, `${head.count} ${replies(head.count)}${moreReplies ? ' shown' : ''}`);
  const repliers = head.repliers.length ? piece('repliers', () => element(doc, 'span', 'stack-repliers')) : null;
  if (repliers) detailText(repliers, ` · ${head.repliers.map(nameOf).join(', ')}`);
  const checking = state.checking.get(stack.id);
  const cards = [stack.head, ...stack.replies];
  const forYouCards = state.headerUnread ? cards.filter(state.headerUnread) : null;
  const forYou = forYouCards?.length ?? null;
  const newMark = (className, words) => {
    const mark = checking?.node ?? piece(className, () => act('new', className + ' stack-new-action', undefined, 'Open and read the newest new message'));
    detailText(mark, words);
    mark.setAttribute('role', 'button'); mark.tabIndex = 0;
    const windowNew = state.on?.floatingEntry &&
      (forYouCards ?? cards).some(item => (forYouCards || unread(item)) && state.on.floatingEntry(item.id));
    const order = windowNew ? 'next' : 'newest';
    mark.setAttribute('aria-label', checking ? 'Checked; no new messages'
      : forYou !== null ? `Open and read the ${order} message for you` : `Open and read the ${order} new message`);
    // Binding is refreshed independently of DOM identity. Retired controls
    // cannot act, and current owners still decide permission/refusal.
    mark.onclick = event => {
      if (event.button !== 0 || !current(mark)) return;
      event.stopPropagation();
      state.on?.newest?.(stack, mark);
    };
    mark.onkeydown = event => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      if (!current(mark)) return;
      event.preventDefault(); event.stopPropagation(); state.on?.newest?.(stack, mark);
    };
    return mark;
  };
  const fresh = checking?.kind === 'fresh' || (!checking && (forYou ?? head.fresh))
    ? newMark('stack-fresh', checking ? '✓' : forYou === null ? ' · ' + head.fresh + ' new' : ' · ' + forYou + ' for you') : null;
  // Reading New can remove the badge before the next touch. Keep the room
  // the badge occupied on this head for the rest of the phone Feed visit.
  if (fresh) section.dataset.stackNewRoom = '';
  detailChildren(meta, [count, ...(repliers ? [repliers] : []), ...(fresh ? [fresh] : [])]);
  const minted = head.mintedBy ? piece('minted', () => element(doc, 'span', 'stack-named')) : null;
  if (minted) {
    detailText(minted, `Named by ${nameOf(head.mintedBy)}`);
    minted.setAttribute('aria-description', `Named by ${nameOf(head.mintedBy)} when the first reply landed; a name anyone types replaces it`);
  }
  const who = piece('who', () => element(doc, 'span', 'stack-who'));
  if (original && stack.head.outside === true) {
    const name = element(doc, 'span', 'stack-who-name');
    paintByline(name, stack.head, state.actorName);
    who.replaceChildren(name, name.lastElementChild);
  } else if (original && stack.head.writer_id) paintByline(who, stack.head, state.actorName);
  else detailText(who, original ? nameOf(stack.head.author_id) : 'First message not shown');
  const carried = headCarries(row, original ? carriesOf(stack.head) : null, doc);
  const star = piece('star', () => {
    const node = element(doc, 'span', 'stack-act stack-star'); node.setAttribute('role', 'button'); node.tabIndex = 0; node.dataset.stackAct = 'star';
    node.onmousedown = event => event.preventDefault();
    node.onkeydown = event => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      event.preventDefault(); event.stopPropagation(); node.click();
    };
    return node;
  });
  star.onclick = event => {
    if (!current(star)) return;
    event.preventDefault(); event.stopPropagation(); state.on?.star?.(stack);
  };
  const { ids = [] } = state.starredMembers?.get(dossierOf(stack)) ?? {};
  const next = state.on?.nextStar?.(stack, ids) ?? 0;
  const starCount = ids.length;
  star.dataset.starred = String(starCount > 0);
  const starWords = starCount === 0 ? 'Star this dossier' : starCount === 1 ? 'Go to starred message'
    : `Go to starred message (${next + 1} of ${starCount})`;
  detailText(star, starCount > 1 ? `★\uFE0E ${starCount}` : starCount ? '★\uFE0E' : '☆\uFE0E');
  star.setAttribute('aria-label', starWords);
  state.on?.starAvailability?.(star, dossierOf(stack));
  const newHead = forYou === null && (checking?.kind === 'head' || (!checking && head.headNew))
    ? newMark('stack-new', checking ? '✓' : 'New') : null;
  const tags = original ? stack.head.acts?.tags : null;
  const tagLine = tags?.length ? piece('tags', () => element(doc, 'span', 'stack-tags')) : null;
  if (tagLine) {
    const mark = piece('tag-mark', () => tagMark(doc, { class: 'stack-tag-mark', role: 'img', 'aria-label': 'Tags' }));
    const labels = [mark];
    for (const [index, { name }] of tags.slice(0, 2).entries()) {
      if (index > 0) {
        const comma = piece('tag-comma', () => element(doc, 'span', 'stack-tag-comma'));
        detailText(comma, ', ');
        labels.push(comma);
      }
      const label = piece('tag-' + index, () => element(doc, 'span', 'stack-tag'));
      detailText(label, name);
      labels.push(label);
    }
    if (tags.length > 2) {
      const hidden = tags.length - 2;
      const more = piece('tags-more', () => element(doc, 'span', 'stack-tags-more'));
      detailText(more, `+${hidden}`);
      more.setAttribute('aria-label', `${hidden} more ${hidden === 1 ? 'tag' : 'tags'}`);
      labels.push(more);
    }
    detailChildren(tagLine, labels);
  }
  const hide = open ? piece('hide', () => act('hide', 'stack-hide')) : null;
  if (hide) detailText(hide, hasRecord ? 'Close dossier' : 'Show latest and unread replies');
  const titleLine = piece('title-line', () => element(doc, 'span', 'stack-tab-title'));
  const detailLine = piece('detail-line', () => element(doc, 'span', 'stack-head stack-tab-details'));
  paintRemoval(detailLine, original ? stack.head : null, doc);
  const removal = detailLine.querySelector('.message-retracted');
  const update = detailLine.querySelector(':scope > .message-update');
  detailChildren(titleLine, [name, pen].filter(Boolean));
  detailChildren(detailLine, [
    who,
    ...(carried ? [carried] : []),
    ...[minted, newHead, star, closed, meta, tagLine, removal, update].filter(Boolean),
  ]);
  detailChildren(row, [titleLine, detailLine, hide].filter(Boolean));
  row.dataset.renaming = String(state.renaming === stack.id);
  return head;
}

// A stale rendered mark confirms the explicit check, then redraws from the
// current unread predicate. Keep it through a repaint, including new arrivals.
export async function checkDossierNew(list, stack, pressed) {
  const state = stackState(list);
  if (state.checking.has(stack.id)) return;
  state.checking.set(stack.id, { kind: pressed.classList.contains('stack-fresh') ? 'fresh' : 'head', node: pressed });
  pressed.textContent = '✓'; pressed.setAttribute('aria-label', 'Checked; no new messages');
  state.again();
  const mark = state.sections.get(stack.id)?.querySelector('.stack-new-action');
  if (mark) {
    mark.textContent = '✓';
    const animation = mark.animate([{ opacity: 1, transform: 'scale(.8)' }, { opacity: 1, transform: 'scale(1)', offset: .4 },
      { opacity: 0, transform: 'scale(1)' }], { duration: 280, easing: 'ease-out', fill: 'forwards' });
    await animation.finished.catch(() => {});
  }
  state.checking.delete(stack.id); state.again();
}

// One changed card's dossier reads its current confirmed New state without
// arranging the feed. Use the existing header owner, including head-New to
// unread-replies transitions, while retaining the stack's presentation.
export function paintHeadReading(card, messages, unread, nameOf) {
  const section = card.closest('.reply-stack'), list = section?.parentElement;
  if (!list) return;
  const state = states.get(list), stack = state?.stacks?.find(stack => stack.id === section.dataset.stack);
  if (!stack || state.checking.has(stack.id)) return;
  const row = section.querySelector('.stack-head');
  if (!row) return;
  const current = { ...stack, head: messages.get(stack.head.id) ?? stack.head,
    replies: stack.replies.map(item => messages.get(item.id) ?? item) };
  const host = row.parentElement;
  paintHead(host, current, section, { state, unread, nameOf, doc: card.ownerDocument,
    open: Boolean(row.querySelector('.stack-hide')), separate: host.classList.contains('stack-frame-head'),
    hasRecord: hasDossierRecord(state, current) });
}

// The marks alone on the row of the stack a message heads, when only what that message
// carries changed (item 127): the row's other parts, the stacks' order and the New line
// stay as they are, so nothing is arranged again. A card heading no stack has no row.
function headCarries(row, carries, doc) {
  const kept = headDetails.get(row), key = JSON.stringify(carries);
  if (kept.get('carries-key') !== key) {
    kept.set('carries-key', key); kept.set('carries', carries ? carriesNode(doc, carries) : null);
  }
  return kept.get('carries');
}

export function paintHeadCarries(card, item, doc = card.ownerDocument) {
  const section = card.closest('.reply-stack');
  if (section?.dataset.stack !== item.id) return;
  card = section.querySelector(':scope > .stack-frame-head') ?? card;
  if (card.dataset.dossierHead !== 'true') return;
  const row = headRows.get(card);
  const details = row?.parentElement === card ? row.querySelector(':scope > .stack-tab-details') : null;
  if (!details) return;
  const carried = headCarries(row, carriesOf(item), doc), previous = details.querySelector(':scope > .card-carries');
  if (previous !== carried) previous?.remove();
  if (carried && carried.parentElement !== details) details.firstElementChild.after(carried);
}

// A message that no longer heads a stack is a card again.
function unhead(entry) {
  if (Object.hasOwn(entry.dataset, 'exchangePlaceholder')) return;
  const card = cardIn(entry);
  card.classList.remove('stack-head-card');
  headRows.get(card)?.remove();
}

// A message the reader folded, as one row set into its card: who wrote it,
// its first words, and that it is folded (stack-look.css hides the rest of the
// card). folded false takes the row away and the card reads whole. A head's
// row goes after its title row, which stays first.
function paintFoldedWords(row, item, doc, nameOf, record, capAuthor = false) {
  const [author, words] = row.children;
  const time = row.querySelector(':scope > .stack-record-time');
  if (record && Number.isSafeInteger(item.sent_ms)) {
    if (time?.dataset.ms !== String(item.sent_ms)) {
      const stamp = timeNode(item.sent_ms, doc);
      stamp.className = 'stack-record-time';
      time?.remove();
      row.append(stamp);
    }
  } else time?.remove();
  paintByline(author, item, nameOf);
  if (capAuthor) {
    const name = author.firstChild, full = name?.nodeValue;
    const after = full?.length > 12 ? Array.from(authorCharacters.segment(full))[12] : null;
    if (after) {
      const short = element(doc, 'span', null, full.slice(0, after.index) + '…');
      short.setAttribute('aria-hidden', 'true');
      name.replaceWith(element(doc, 'span', 'sr-only', full), short);
    }
  }
  words.textContent = messagePreview(item);
  if (item.attachments?.length) {
    const attachmentWords = foldedMessagePreview(item);
    if (words.textContent !== attachmentWords) words.textContent = attachmentWords;
  }
  words.classList.toggle('retracted-words', item.removal?.kind === 'retracted');
  if (record) paintRecordEmoji(row, item, nameOf);
  else row.querySelector(':scope > .record-emoji')?.remove();
  paintRemoval(row, item, doc);
}

export function paintRecordEmoji(row, item, nameOf) {
  const reactions = [...emojiGroups(item, null, nameOf)];
  let note = row.querySelector(':scope > .record-emoji');
  if (reactions.length) {
    if (!note) {
      note = element(row.ownerDocument, 'span', 'record-emoji');
      row.querySelector(':scope > .folded-words').after(note);
    }
    const label = reactions.map(([emoji, { names }]) => emoji + ' ' + names.join(', ')).join(' · ');
    if (note.textContent !== label) note.textContent = label;
    note.setAttribute('aria-description', label);
  } else note?.remove();
}

function paintFolded(entry, item, folded, { nameOf, doc, context, record }) {
  const floating = 'floatingEntry' in entry.dataset;
  if (context || record) entry.dataset.stackContext = 'true';
  else if (!floating) delete entry.dataset.stackContext;
  const card = cardIn(entry);
  try {
    if (!folded) clearFoldPicture(foldedRows.get(card));
    if (!folded) { foldedRows.get(card)?.remove(); if (card.dataset.folded) card.dataset.folded = 'false'; return; }
    let row = foldedRows.get(card);
    if (!row) {
      row = element(doc, 'span', 'message-folded');
      row.append(element(doc, 'span', 'folded-author'), element(doc, 'span', 'folded-words'), element(doc, 'span', 'folded-cue', 'Folded'));
      foldedRows.set(card, row);
    }
    if (floating) row.firstElementChild?.classList.remove('sr-only');
    row.classList.toggle('stack-record-row', Boolean(record));
    paintFoldedWords(row, item, doc, nameOf, record, !record && foldHeaderContext(entry));
    paintFoldPicture(row, item, card);
    const waiting = row.querySelector(':scope > .folded-edit-wait');
    if (item.added_edit_asks?.length && item.awaiting_ask_reply && item.question?.waiting_on?.length) {
      const label = waiting ?? element(doc, 'span', 'folded-edit-wait');
      if (!waiting) {
        label.append(element(doc, 'span', 'stack-pending-recipients'), waitingDots(doc, 'Waiting for a reply'));
        row.append(label);
      }
      detailText(label.firstElementChild, item.question.waiting_on.map(nameOf).join(', '));
    } else waiting?.remove();
    const title = card.querySelector(':scope > .stack-head'), at = title ? title.nextElementSibling : card.firstElementChild;
    if (at !== row) card.insertBefore(row, at);
    card.dataset.folded = 'true';
  } finally {
    if (floating) placeReplyMarker(entry);
  }
}

export function paintFloatingFolded(entry, item, folded, options) {
  paintFolded(entry, item, folded, options);
}

// Item 645: consecutive drawn folded rows share one visible sender name.
// Keep each row's attribution in the accessibility tree. Work from the drawn
// structure, with no layout reads and no grouping across a dossier or a line.
export function paintFoldedNames(list, messages, state = stackState(list), roots = list.children) {
  const visit = nodes => {
    let previous = null;
    for (const entry of nodes) {
      if (!entry || entry.hidden || (!state.showCoordination && entry.dataset.coordination === 'agents' && entry.dataset.coordinationRevealed !== 'true')) continue;
      if (entry.classList.contains('reply-stack')) {
        const head = entry.querySelector(':scope > [data-id]');
        visit([...(state.only || entry.dataset.headOpen === 'true' ? [head] : []), ...entry.querySelector(':scope > .stack-replies').children]);
        previous = null;
        continue;
      }
      const item = messages.get(entry.dataset.id);
      // Only new hides settled cards and separator rows through CSS. Its
      // predicate, rather than stale data-item attributes, owns this decision.
      if (state.only && (!item || !state.only(item))) continue;
      const card = cardIn(entry), author = card.querySelector(':scope > .message-folded > .folded-author');
      const folded = item && !card.hidden && state.folded.has(item.id) && !state.earlierRows.has(item.id);
      const byline = item && JSON.stringify([messageWriter(item), item.writer_id ? item.author_id : null]);
      const record = state.recordRows?.has(entry.dataset.id);
      if (author) author.classList.toggle('sr-only', Boolean(folded && !record && previous === byline));
      previous = folded && !record ? byline : null;
    }
  };
  visit(roots);
}

// One of an open dossier's earlier messages, shown as one row set into its
// card for this visit (item 476): who wrote it and its line, as a folded row
// reads, with nothing saying it is folded, since it is not. A first message's
// row comes after its tab. on false takes the row away.
function paintEarlier(entry, item, on, { nameOf, doc }) {
  const card = cardIn(entry);
  if (!on) {
    const row = earlierRows.get(card);
    clearFoldPicture(row);
    row?.remove();
    if (card.dataset.earlier) card.dataset.earlier = 'false';
    return;
  }
  let row = earlierRows.get(card);
  if (!row) { row = element(doc, 'span', 'message-earlier'); row.append(element(doc, 'span', 'folded-author'), element(doc, 'span', 'folded-words')); earlierRows.set(card, row); }
  const [author, said] = row.children;
  paintByline(author, item, nameOf);
  said.textContent = foldedMessagePreview(item);
  paintFoldPicture(row, item, card);
  said.classList.toggle('retracted-words', item.removal?.kind === 'retracted');
  paintRemoval(row, item, doc);
  const tab = headRows.get(card)?.parentElement === card ? headRows.get(card) : null;
  if (tab ? tab.nextElementSibling !== row : card.firstElementChild !== row) { if (tab) tab.after(row); else card.prepend(row); }
  card.dataset.earlier = 'true';
}

function renameField(section, stack, head, { state, doc }) {
  const p = parts.get(section);
  if (state.renaming !== stack.id) { p.rename?.remove(); p.rename = null; return null; }
  if (p.rename) return p.rename;
  const field = element(doc, 'div', 'stack-rename'), input = element(doc, 'input', 'stack-rename-input'), hint = element(doc, 'span', 'stack-rename-hint', 'Return saves · Esc cancels');
  input.type = 'text'; input.value = head.name; input.maxLength = 200;
  input.setAttribute('aria-label', 'Short name for this dossier, for everyone here; empty Return gives back its first line');
  // edited: the person typed in it, so what it saves is theirs, though it
  // read the same when it opened (item 470).
  let done = false, saving = false, edited = false;
  const markWriting = () => input.toggleAttribute('data-unprotected-writing', edited || saving);
  input.addEventListener('input', () => { edited = true; markWriting(); });
  const finish = async save => {
    if (done || saving) return;
    saving = true; input.readOnly = true;
    markWriting();
    try {
      if (save) { const saved = state.on?.renamed?.(stack, input.value, { edited }); if (saved?.then) await saved; }
      if (p.rename !== field || state.renaming !== stack.id) return;
      done = true; state.renaming = null; p.rename = null; field.remove();
      if (save) state.on?.renameFinished?.(stack); else state.on?.cancelled?.(stack);
    } catch (error) { if (p.rename === field && state.renaming === stack.id) { hint.textContent = error.message; input.focus(); } }
    finally { saving = false; input.readOnly = false; markWriting(); }
  };
  input.addEventListener('keydown', event => {
    if (event.isComposing || event.keyCode === 229) return;
    if (event.key !== 'Enter' && event.key !== 'Escape') return;
    event.preventDefault(); event.stopPropagation();
    if (!event.repeat) finish(event.key === 'Enter');
  });
  input.addEventListener('blur', () => finish(true));
  field.append(input, hint);
  p.rename = field; p.input = input;
  return field;
}

// The rename field of the stack headed by id, while it is open.
export function renameInput(list, id) {
  const section = stackState(list).sections.get(id);
  return section ? parts.get(section).input ?? null : null;
}

function coverHistoryOf(section) {
  const partsOfStack = parts.get(section);
  return partsOfStack.coverHistory ??= { items: [], cursor: null, loading: false, failed: false, unloaded: true };
}

async function loadCoverRevisions(section, stack, state) {
  const partsOfStack = parts.get(section), history = coverHistoryOf(section);
  if (history.loading) return;
  const current = () => section.isConnected && state.recordOpen.has(stack.id) && partsOfStack.coverHistory === history;
  const args = { message_id: stack.id, ...(history.cursor !== null && { cursor: history.cursor }) };
  history.loading = true;
  history.failed = false;
  history.unloaded = false;
  state.again();
  try {
    const page = await state.on.readCoverRevisions(args);
    if (!current()) return;
    if (page === null) {
      history.items.length = 0;
      history.cursor = null;
      throw Error('Cover revisions are no longer available.');
    }
    if (page.root_id !== stack.id || page.topic_id !== stack.head.topic_id) throw Error('Cover revisions are from another dossier');
    history.items.push(...page.items);
    history.items.sort((a, b) => a.at_ms - b.at_ms || a.revision - b.revision);
    history.cursor = page.next_cursor;
  } catch {
    if (!current()) return;
    history.failed = true;
  }
  history.loading = false;
  if (state.on?.coverRevisionsChanged) state.on.coverRevisionsChanged(stack.id);
  else state.again();
}

function coverRevisionLine(section, stack, item, { doc, state }) {
  return line(section, `cover-revision:${item.revision}`, () => {
    const read = state.on?.readCoverRevision;
    const row = element(doc, 'div', 'stack-cover-revision');
    const summary = read ? element(doc, 'button', 'stack-cover-revision-summary') : row;
    row.dataset.coverRevision = String(item.revision);
    const diamond = element(doc, 'span', 'stack-cover-revision-mark', '◆');
    diamond.setAttribute('aria-hidden', 'true');
    const fields = coverRevisionLabels(item);
    const copy = element(doc, 'span', 'stack-cover-revision-copy');
    if (fields.length || !item.note) copy.append(element(doc, 'span', 'stack-cover-revision-label',
      fields.join(', ') || 'Cover change'));
    if (item.note) {
      const note = element(doc, 'span', 'stack-cover-revision-note', item.note);
      note.setAttribute('aria-description', item.note);
      copy.append(note);
    }
    summary.append(diamond, timeNode(item.at_ms, doc), copy);
    if (read) {
      const detail = element(doc, 'div', 'stack-cover-revision-detail');
      summary.type = 'button';
      summary.setAttribute('aria-expanded', 'false');
      detail.hidden = true;
      row.append(summary, detail);
      let loading = false, loaded = false;
      summary.onclick = async event => {
        event.stopPropagation();
        detail.hidden = !detail.hidden;
        summary.setAttribute('aria-expanded', String(!detail.hidden));
        if (detail.hidden || !row.isConnected || loading || loaded) return;
        loading = true;
        detail.setAttribute('role', 'status');
        detail.textContent = 'Loading cover change…';
        try {
          const result = await read({ message_id: stack.id, revision: item.revision });
          if (!row.isConnected) return;
          if (result?.root_id !== stack.id || result?.topic_id !== stack.head.topic_id ||
              result?.revision !== item.revision || !Array.isArray(result.fields))
            throw Error('Cover change unavailable');
          const changes = drawCoverRevision(doc, result.fields);
          detail.removeAttribute('role');
          if (result.before_available === false) {
            const note = element(doc, 'p', null, 'Older versions of this cover were cleared. This shows the words available for this revision.');
            detail.replaceChildren(note, ...changes);
          } else if (changes.length) detail.replaceChildren(...changes);
          else detail.textContent = 'No written words changed.';
          loaded = true;
        } catch {
          if (row.isConnected) detail.textContent = 'Could not load this cover change. Close it and try again.';
        } finally {
          loading = false;
        }
      };
    }
    return row;
  });
}

function coverChangesDisclosure(section, stack, panel, history, writers, { doc, state }) {
  const button = line(section, 'cover-changes', () => {
    const node = element(doc, 'button', 'stack-earlier stack-cover-changes');
    node.type = 'button';
    node.setAttribute('aria-label', 'Cover changes');
    node.setAttribute('aria-controls', panel.id);
    const mark = element(doc, 'span', 'stack-cover-revision-mark', '◆');
    mark.setAttribute('aria-hidden', 'true');
    const label = element(doc, 'span', 'stack-cover-changes-label');
    label.append(mark, element(doc, 'span', null, 'Cover changes'));
    const summary = element(doc, 'span', 'stack-cover-changes-summary');
    summary.append(element(doc, 'span', 'stack-cover-changes-count'), doc.createElement('time'),
      element(doc, 'span', 'stack-cover-changes-writers'));
    node.append(label, summary);
    return node;
  });
  const summary = button.lastElementChild, [count, range, names] = summary.children;
  const earlier = history.cursor !== null;
  detailText(count, `${history.items.length}${earlier ? '+' : ''}`);
  paintTimeRange(range, history.items[0].at_ms, history.items.at(-1).at_ms);
  const authors = writers.join(', ');
  detailText(names, authors);
  button.setAttribute('aria-description',
    `${history.items.length}${earlier ? ' or more' : ''} cover changes, ${datedTime(history.items[0].at_ms)} – ${datedTime(history.items.at(-1).at_ms)}, ${authors}`);
  const show = open => {
    button.setAttribute('aria-expanded', String(open));
    summary.hidden = open;
    panel.hidden = !open;
  };
  show(state.coverChangesOpen.has(stack.id));
  button.onclick = event => {
    event.stopPropagation();
    const open = !state.coverChangesOpen.has(stack.id);
    if (open) state.coverChangesOpen.add(stack.id);
    else state.coverChangesOpen.delete(stack.id);
    show(open);
  };
  return button;
}

function coverRevisionGroups(section, stack, revisions, context) {
  const { doc, nameOf } = context, groups = new Map(), rows = [], writers = [];
  for (const item of revisions) {
    if (!groups.has(item.by)) groups.set(item.by, []);
    groups.get(item.by).push(item);
  }
  for (const [writer, items] of groups) {
    const name = line(section, `cover-writer:${writer}`, () => element(doc, 'h3', 'stack-cover-writer'));
    const author = nameOf(writer);
    detailText(name, author);
    writers.push(author);
    rows.push(name);
    for (const item of items) rows.push(coverRevisionLine(section, stack, item, context));
  }
  return { rows, writers };
}

// The messages of a dossier that stay for the reader (stack-order.mjs,
// staysForReader), on the pages that draw dossiers by unread state (topic and
// conversation pages pass headerUnread). None under Only new, and none while
// one dossier holds the center: the rule is the feed's alone. One pass over
// the dossier's messages at each draw; nothing is stored between draws.
const NONE_STAY = new Set();
const readerFeed = state => Boolean(state.headerUnread && !state.only && !state.singleDossierRoot);
function stayingIn(state, stack) {
  if (!readerFeed(state)) return NONE_STAY;
  let ids = null;
  if (staysForReader(stack.head, state.viewer)) ids = new Set([stack.head.id]);
  for (const item of stack.replies) if (staysForReader(item, state.viewer)) (ids ??= new Set()).add(item.id);
  return ids ?? NONE_STAY;
}

// Whether a reply sent from this open dossier leaves it open (stack-feed.mjs,
// dossierToFoldAfterSend): it holds a message that stays for the reader, or
// an arrival came to it while one did (arrivalRecord). The second keeps the
// answer from turning on where the page's layout let that arrival's fold land.
export function staysOpenAfterSend(state, stack) {
  return readerFeed(state) && (state.stayedAtArrival.has(stack.id) || staysForReader(stack.head, state.viewer) ||
    stack.replies.some(item => staysForReader(item, state.viewer)));
}

function openDossierRows(view, stack, byId, options, { state, doc }, staying) {
  const current = importantOpenMessages(stack, { viewer: state.viewer, unread: state.headerUnread });
  // What stays for the reader is kept whole for this draw only (stayingIn). It
  // never joins view.kept, which the center view draws from as well.
  const kept = ids => (staying.size ? new Set([...ids, ...staying]) : ids);
  if (!view.recompute) {
    for (const id of current) view.kept.add(id);
    return rowsOf(stack, { ...options, openKeep: kept(view.kept) });
  }

  // A send can fold a read exchange only after its visible cards leave the
  // viewport. Retain previously kept cards in that run; its already hidden
  // or explicitly expanded replies keep the way they were shown.
  view.recompute = false;
  const previous = view.kept;
  view.kept = current;
  const candidate = rowsOf(stack, { ...options, openKeep: kept(current) });
  let protectedRun = false;
  for (const row of candidate) {
    if (row.kind !== 'fold' || !row.items.some(item => inViewport(byId.get(item.id), doc))) continue;
    for (const item of row.items) if (previous.has(item.id)) current.add(item.id);
    protectedRun = true;
  }
  return protectedRun ? rowsOf(stack, { ...options, openKeep: kept(current) }) : candidate;
}

// An explicit expansion stays attached to its replies when a later send
// joins two otherwise consecutive runs.
function splitOpenRuns(rows, view) {
  return rows.flatMap((row, index) => {
    if (row.kind !== 'fold' || index === 0 && view.prefixOpen) return [row];
    const groups = [];
    for (const item of row.items) {
      const expanded = view.opened.has(item.id), last = groups.at(-1);
      if (last?.expanded === expanded) last.items.push(item);
      else groups.push({ kind: 'fold', items: [item], expanded });
    }
    return groups;
  });
}

function paintOpenRun(section, stack, row, view, first, earlier, byId, desired, context) {
  const { state, nameOf, doc } = context;
  const items = row.items, loaded = items.length;
  const expanded = first && view.prefixOpen || items.some(item => view.opened.has(item.id));
  const key = first ? 'open-run:first' : `open-run:${items[0].id}`;
  const button = line(section, key, () => {
    const node = element(doc, 'button', 'stack-earlier stack-run');
    node.type = 'button';
    const detail = element(doc, 'span', 'stack-run-detail');
    detail.append(element(doc, 'span', 'stack-run-authors'), element(doc, 'span', 'stack-run-until'), element(doc, 'time'));
    const arrow = element(doc, 'span', 'stack-run-chevron');
    arrow.setAttribute('aria-hidden', 'true');
    node.append(element(doc, 'span', 'stack-run-count'), detail, arrow);
    return node;
  });
  const [count, detail, arrow] = button.children;
  const [authors, until, time] = detail.children;
  const unknown = Boolean(first && earlier);
  const times = items.map(item => item.sent_ms).filter(Number.isSafeInteger);
  const firstKnown = stack.replies.find(item => Number.isSafeInteger(item.sent_ms))?.sent_ms;
  const end = times.length ? Math.max(...times) : first ? firstKnown : null;
  const start = times.length ? Math.min(...times) : end;
  const byline = [...new Set(items.map(item => nameOf(item.author_id)))].join(', ');
  detailText(count, expanded ? loaded ? `Fold these ${loaded}` : 'Fold earlier replies'
    : unknown ? '··· earlier replies' : `··· ${loaded} ${replies(loaded)}`);
  detailText(authors, byline && Number.isSafeInteger(end) ? `${byline} · ` : byline);
  detailText(until, Number.isSafeInteger(end) && unknown ? 'until ' : '');
  time.hidden = !Number.isSafeInteger(end);
  if (!time.hidden) paintTimeRange(time, unknown ? end : start, end);
  detail.hidden = expanded || !byline && time.hidden;
  detailText(arrow, expanded ? '⌃' : '›');
  button.setAttribute('aria-expanded', String(expanded));
  const loadEarlier = () => {
    if (view.loadingEarlier) return;
    const request = earlier.load();
    if (request?.then) {
      view.loadingEarlier = request;
      void request.finally(() => { view.loadingEarlier = null; });
    }
  };
  button.onclick = event => {
    const focused = doc.activeElement === button;
    if (first) view.prefixOpen = !expanded;
    for (const item of items) {
      if (expanded) view.opened.delete(item.id);
      else view.opened.add(item.id);
    }
    state.again();
    if (focused && button.isConnected) {
      button.focus({ preventScroll: true });
      if (event?.detail === 0) button.scrollIntoView({ block: 'nearest' });
    }
    if (!expanded && unknown) loadEarlier();
  };
  if (expanded && unknown) {
    const more = line(section, 'open-run:load-more', () => {
      const node = element(doc, 'button', 'stack-earlier stack-run-more', 'Load earlier replies');
      node.type = 'button';
      return node;
    });
    more.onclick = loadEarlier;
    desired.push(more);
  }
  if (!expanded) desired.push(button);
  const markers = expanded ? [...row.markers ?? []] : [];
  for (const item of items) {
    while (markers.length && compareReplyPositions(markers[0].placement.previous, replyPosition(item, stack.dossier)) < 0) {
      const marker = markers.shift();
      desired.push(editMarker(section, marker.item, marker.placement, { doc, nameOf, state }));
    }
    const entry = expanded ? exchangeEntryOf(byId, item, true, context) : byId.get(item.id);
    entry.hidden = !expanded;
    if (expanded) {
      view.opened.add(item.id);
      view.shown.add(item.id);
      if (!state.folded.has(item.id) && !state.whole.has(item.id)) state.earlierRows.add(item.id);
    }
    desired.push(entry);
  }
  for (const marker of markers) desired.push(editMarker(section, marker.item, marker.placement, { doc, nameOf, state }));
  if (expanded) desired.push(button);
}

function exchangeEntryOf(byId, item, show, { state, messages }) {
  const entry = byId.get(item.id);
  if (show && !Object.hasOwn(entry.dataset, 'exchangePlaceholder')) return entry;
  const updated = state.on?.exchangeEntry?.(entry, item, show, messages) ?? entry;
  if (updated !== entry) byId.set(item.id, updated);
  return updated;
}

function paintExchangeHeading(section, grouped, { state, doc }) {
  const bar = line(section, 'exchange-heading', () => {
    const node = element(doc, 'div', 'stack-exchanges-heading');
    const button = element(doc, 'button', 'stack-exchanges-all');
    button.type = 'button';
    const title = element(doc, 'span', 'stack-exchanges-title');
    title.setAttribute('role', 'heading'); title.setAttribute('aria-level', '3');
    node.append(title, button);
    return node;
  });
  const [title, toggle] = bar.children;
  const groups = grouped.rows.filter(row => row.kind === 'exchange');
  const allOpen = groups.every(row => row.open);
  detailText(title, `Exchanges · ${groups.length}`);
  detailText(toggle, allOpen ? 'Fold all' : 'Open all');
  toggle.onclick = () => {
    if (allOpen) parts.get(section).liveReplies?.clear();
    for (const row of groups) {
      if (allOpen) grouped.view.open.delete(row.id);
      else grouped.view.open.add(row.id);
    }
    state.again();
  };
  return bar;
}

function paintExchange(section, row, view, { state, doc, nameOf }) {
  const shell = line(section, `exchange:${row.id}`, () => {
    const node = element(doc, 'div', 'stack-exchange');
    const button = element(doc, 'button', 'stack-exchange-toggle');
    button.type = 'button';
    const status = element(doc, 'span', 'stack-exchange-state');
    status.setAttribute('aria-hidden', 'true');
    const counts = element(doc, 'span', 'stack-exchange-counts');
    counts.append(element(doc, 'span', 'stack-exchange-count'), element(doc, 'time', 'stack-exchange-time'));
    const preview = element(doc, 'span', 'stack-exchange-preview');
    preview.append(element(doc, 'span', 'stack-exchange-author'), doc.createTextNode(''));
    button.append(status, element(doc, 'strong', 'stack-exchange-label'), counts, preview);
    const continuation = element(doc, 'a', 'stack-exchange-continues');
    node.append(button, continuation);
    return node;
  });
  const [button, continuation] = shell.children;
  const [mark, label, counts, preview] = button.children;
  const [count, time] = counts.children;
  const summary = row.summary;
  shell.dataset.state = summary.state;
  button.setAttribute('aria-expanded', String(row.open));
  button.setAttribute('aria-description', summary.state === 'moved_on' ? 'Continued exchange' :
    summary.state === 'settled' ? 'Settled exchange' : 'Open exchange');
  detailText(mark, summary.state === 'settled' ? '✓' : summary.state === 'moved_on' ? '↗' : '‹');
  detailText(label, summary.label);
  detailText(count, `${summary.count ?? row.items.length} msgs`);
  const first = summary.first_ms ?? row.items[0]?.sent_ms;
  const last = summary.last_ms ?? row.items.at(-1)?.sent_ms;
  time.hidden = !Number.isSafeInteger(first) || !Number.isSafeInteger(last);
  if (!time.hidden) paintTimeRange(time, first, last);
  const answer = summary.answer ??
    row.items.findLast(item => item.author_kind === 'agent' && !item.withheld && !item.removal && !item.withdrawal);
  const words = messagePreview(answer).replace(/^(?:@[a-z0-9_.-]+(?:[\s,:;]+|$))+/i, '');
  detailText(preview.firstChild, words ? nameOf(answer.author_id) : '');
  detailText(preview.lastChild, words ? `: ${words}` : '');
  preview.hidden = row.open || !words;
  button.onclick = event => {
    if (event.metaKey) {
      for (const id of view.summaries.keys()) view.open.add(id);
      state.again();
      return;
    }
    if (row.open) {
      view.open.delete(row.id);
      const live = parts.get(section).liveReplies;
      if (live) for (const item of row.items) live.delete(item.id);
    } else view.open.add(row.id);
    state.again();
  };
  continuation.hidden = summary.state !== 'moved_on' || !summary.continues_in;
  if (!continuation.hidden) {
    const title = summary.continues_title;
    detailText(continuation, title ? `Continues in “${title}” ›` : 'Continues in another dossier ›');
    continuation.href = state.on?.exchangeHref?.(summary) ?? '#';
    continuation.onclick = event => state.on?.continueExchange?.(event, summary);
  }
  return shell;
}

// staying: the messages that stay for the reader in this draw (stayingIn).
// stayed: whether this draw or the one before it drew any such message.
function arrivalRecord(stack, byId, level, { state, doc, arrivals }, keepOpening, folded, staying, stayed) {
  if (!state.headerUnread || state.only || level === 'head' || stack.id !== stack.dossier || !stack.replies.length) return null;
  const selection = arrivals && doc.getSelection?.();
  const ranges = selection && !selection.isCollapsed
    ? Array.from({ length: selection.rangeCount }, (_, index) => selection.getRangeAt(index)) : [];
  const held = (item, ignoreReadingHold = false) => {
    // A folded visit keeps its replies in view after reading and through later arrivals.
    if (folded && (folded.sent === item.id || state.unreadKept.has(item.id) || state.explicitReplyFolds.has(item.id))) return true;
    const entry = byId.get(item.id);
    return item.id === stack.id && keepOpening ||
      !ignoreReadingHold && item.id === state.heldReply ||
      state.writing.has(item.id) || state.on?.writingSource?.(item.id) || entry?.dataset.windowReference !== undefined ||
      item.yours?.note === true || item.acts?.starred === true;
  };
  // An Ask can be on the cover or arrive while the dossier is open.
  // Its wait is temporary in either case, independent of the folded rows.
  const waiting = item => item !== stack.head && waitingForReader(item, state.viewer);
  // A live paint also reports the focused card as heldReply, the list's scroll anchor.
  const focusedHead = arrivals && byId.get(stack.id)?.contains(doc.activeElement);
  const options = {
    viewer: state.viewer, waiting, unread: item => state.headerUnread(item) ||
      arrivals?.has(item.id) && !item.addressees?.length,
    inUse: item => {
      const entry = byId.get(item.id);
      return held(item, item === stack.head && focusedHead) || Boolean(entry && (
        item !== stack.head && entry.contains(doc.activeElement) || ranges.some(range => range.intersectsNode(entry))));
    },
  };
  const snapshot = arrivals && arrivalSnapshot(stack, arrivals, options);
  // What the Record does with each card of an archive: it hides it (items),
  // or the card stays for the reader and is drawn whole (lifted), or the card
  // is unread, held or opened by a link and leaves the archive for good (gone).
  // A lifted card is still archived: a dossier closed later files it again.
  const sorted = (archive, peeked, pins, releaseHeadFocus = false) => {
    const items = [], lifted = new Set(), gone = [];
    let pinned = false;
    for (const item of [stack.head, ...stack.replies]) {
      if (!archive.has(item.id) || waiting(item)) continue;
      const released = releaseHeadFocus && item === stack.head;
      if (state.headerUnread(item) || held(item, released) || peeked(item)) gone.push(item.id);
      // Keep a pin beside the Record like a star, but retain its original
      // archive membership so unpinning can restore the row and count.
      else if (messagePinned(item, pins)) pinned = true;
      else if (staying.has(item.id)) lifted.add(item.id);
      else items.push(item);
    }
    return { items, lifted, gone, pinned };
  };
  if (snapshot) {
    const ids = snapshot.archive;
    // Only focus can be released by a manual fold. Let the other rules decide first.
    const headFocus = focusedHead && ids.delete(stack.id) ? 'held' : null;
    if (headFocus) snapshot.outside.add(stack.id);
    const fold = { ...snapshot, ids: new Set(ids), shown: new Set(), headFocus };
    for (const item of stack.replies) if (waiting(item)) fold.ids.delete(item.id);
    // The page may place this arrival by a layout that staying cards changed.
    // A reply sent later leaves such a dossier open (staysOpenAfterSend).
    if (stayed) state.stayedAtArrival.add(stack.id);
    // When every card this arrival would file stays for the reader, the fold
    // hides nothing. It then makes no Record where the dossier had none, as
    // when the page puts a fold off (app.mjs, deferRecordFolds): closed, the
    // dossier still shows its first and newest message alone. A Record the
    // dossier already has is brought up to date as before.
    // Decide whether to create the Record without pins. A pin only lifts
    // a card while drawing it and must not change what unpinning restores.
    const now = staying.size && !state.arrivalFolds.has(stack.id)
      ? sorted(ids, item => state.peeked.has(item.id) && state.landingPeeks.has(item.id)) : null;
    // Keeping just the focused message out of the archive is not enough:
    // switching to Record also replaces the opening and expanded run above
    // it. Save the arrival snapshot before that switch can discard the run.
    const pending = state.deferredArrivalFolds.get(stack.id);
    // When all addressed cards stay visible there is no new Record to
    // defer or release. Retire any older reading hold on the same run.
    if (now?.lifted.size && !now.items.length && (!pending || pending.readingId)) {
      if (pending) state.deferredArrivalFolds.delete(stack.id);
      return { skippedArchive: ids };
    }
    if (level === 'open' && state.replyPlaces.has(stack.id) && (!pending || pending.readingId)) {
      // Match the feed's reading anchor at the moving end of a selection.
      // Dragging text need not leave keyboard focus on either reply.
      const visibleReply = node => node && stack.replies.find(item => {
        const entry = byId.get(item.id);
        return entry?.contains(node) && inViewport(entry, doc);
      });
      const selected = ranges.length && (visibleReply(selection.focusNode) || visibleReply(selection.anchorNode));
      const reading = selected || visibleReply(doc.activeElement);
      if (reading) {
        fold.readingId = reading.id;
        fold.fromSelection = Boolean(selected);
      }
    }
    // A second arrival can beat the idle release while the reader selects
    // text elsewhere in the run. Keep the new snapshot waiting too.
    if (pending?.readingId && !fold.readingId && ranges.length) {
      const section = state.sections.get(stack.id);
      if (section && ranges.some(range => range.intersectsNode(section))) {
        fold.readingId = pending.readingId;
        fold.fromSelection = true;
      }
    }
    if (fold.readingId || pending && !pending.readingId) state.deferredArrivalFolds.set(stack.id, fold);
    else {
      // Focus can leave just before a second arrival, ahead of the idle
      // release. Apply the new snapshot instead of stranding the first one.
      if (pending) state.deferredArrivalFolds.delete(stack.id);
      for (const id of fold.ids) if (!state.landingPeeks.has(id)) state.peeked.delete(id);
      state.arrivalFolds.set(stack.id, fold);
    }
  }
  // The pin can be removed before the page releases a deferred fold.
  includeLatePins(stack, state.deferredArrivalFolds.get(stack.id), state.messagePins, options);
  const fold = state.arrivalFolds.get(stack.id);
  if (!fold) return null;
  includeLatePins(stack, fold, state.messagePins, options);
  const archive = fold.archive ?? fold.ids;
  const { items, lifted, gone, pinned } = sorted(archive, item => state.peeked.has(item.id),
    state.messagePins, fold.headFocus === 'released');
  for (const id of gone) {
    archive.delete(id);
    fold.outside?.add(id);
  }
  // Scroll anchoring and fold motion read the effective ids directly.
  fold.ids = new Set(items.map(item => item.id));
  return { record: { ...fold, items, lifted, pinned } };
}

function moreNewLine(section, stack, count, first, { state, doc }) {
  const button = line(section, 'more-new', () => {
    const node = element(doc, 'button', 'stack-earlier stack-more-new');
    node.type = 'button';
    return node;
  });
  button.textContent = `··· ${count} more new`;
  button.onclick = () => {
    setLevel(state, stack, 'open', { save: true });
    state.peeked.add(first);
    state.again();
    state.on?.landReply?.(first, { highlight: true });
  };
  return button;
}

// The topic counts can name questions beyond the first page. Read just those
// messages on demand, without advancing the ordinary history cursor.
function moreWaitingLine(section, stack, covered, earlier, { state, doc, messages }) {
  if (!earlier?.loadWaiting || !earlier.waiting?.length) return null;
  const missing = new Set();
  for (const [id] of earlier.waiting) {
    if (id && id !== stack.dossier && !covered.has(id) && !messages.has(id)) missing.add(id);
  }
  if (!missing.size) return null;
  const button = line(section, 'more-waiting', () => {
    const node = element(doc, 'button', 'stack-earlier stack-more-waiting');
    node.type = 'button';
    return node;
  });
  button.textContent = `${missing.size} more waiting ›`;
  button.onclick = async () => {
    if (button.getAttribute('aria-busy') === 'true') return;
    const center = state.singleDossierRoot;
    const current = () => section.isConnected && state.sections.get(stack.id) === section &&
      !state.only && !state.recordOpen.has(stack.id) && state.singleDossierRoot === center &&
      levelOf(state, stack.id) !== 'open';
    button.setAttribute('aria-busy', 'true');
    try {
      if (!await earlier.loadWaiting([...missing], current) || !current()) return;
      const updated = drawnIndexes.get(state).get(stack.id)?.stack;
      const targets = updated?.replies.filter(item => missing.has(item.id) && waitingForReader(item, state.viewer));
      if (!targets?.length) return;
      setLevel(state, updated, 'open');
      for (const item of targets) state.peeked.add(item.id);
      state.again();
      state.on?.landReply?.(targets[0].id, { highlight: true });
    } finally {
      button.removeAttribute('aria-busy');
    }
  };
  return button;
}

function openChatLine(section, stack, visible, count, wholeReply, { state, unread, doc }) {
  const button = line(section, 'chat-more', () => {
    const node = element(doc, 'button', 'stack-earlier stack-chat-more');
    node.type = 'button';
    node.setAttribute('aria-controls', parts.get(section).replies.id);
    return node;
  });
  // Replacing the text node mid-press can cancel a WebKit click.
  const label = count + ' more in this chat · Open';
  if (button.textContent !== label) button.textContent = label;
  button.onclick = () => {
    // A sighting can clear the header before a bubble changes, and opening
    // the Reader can clear a bubble before its receipt reaches the header.
    const first = visible.find(unread);
    const peeks = visible.filter(item => state.peeked.has(item.id) ||
      state.landingPeeks.has(item.id) || wholeReply(item) && item.acts?.folded);
    setLevel(state, stack, 'open', { save: true });
    for (const item of visible) if (item !== stack.head) state.kept.add(item.id);
    for (const item of peeks) state.peeked.add(item.id);
    if (first) state.peeked.add(first.id);
    state.again();
    if (first) state.on?.landReply?.(first.id, { highlight: true });
  };
  return button;
}

function paintStack(section, stack, byId, context) {
  const { state, keep, unread, nameOf, colorOf, doc, moved, prepareCenter } = context;
  const p = parts.get(section), head = exchangeEntryOf(byId, stack.head, true, context), single = !stack.replies.length;
  const center = stack.dossier === (prepareCenter ?? state.singleDossierRoot);
  let earlierReplies = state.on?.earlierReplies?.(stack.dossier);
  const view = state.savedLevels?.get(stack.id)?.view ?? 'cards';
  const chat = view === 'chat';
  const previouslyChat = section.dataset.view === 'chat';
  if (section.dataset.view !== view) section.dataset.view = view;
  const dossierCover = stackCover(stack, { alone: true, provenance: true });
  const poppedHead = Boolean(head.dataset.windowReference);
  const unframed = !center && single && stack.id === stack.dossier && !stack.sourceStack && !earlierReplies &&
    !poppedHead && stack.head.author_kind === 'human' && !dossierCover && !stackName(stack)?.text;
  const framing = section.dataset.unframed === 'true' && !unframed;
  if (framing && !single && cardIn(head).dataset.folded !== 'true') {
    // An arrival may file a read opening message into the Record. Keep the
    // same face in this visit until the reader explicitly folds it.
    state.peeked.add(stack.id);
    p.keepOpening = true;
    if (levelOf(state, stack.id) !== 'open') {
      state.sentRows.delete(stack.id);
      state.levels.set(stack.id, 'open');
    }
  }
  p.keepOpening = Boolean(p.keepOpening && state.peeked.has(stack.id));
  const active = doc.activeElement;
  const focusedRun = active && (active.classList.contains('stack-run') || active.classList.contains('stack-run-more')) && p.replies.contains(active) ? active : null;
  const focusedRunIndex = focusedRun ? [...p.replies.children].filter(line => line.classList.contains('stack-run')).indexOf(focusedRun) : -1;
  const cover = state.apart.has(stack.id) ? null : dossierCover;
  const { covered, firstAsk } = readerAsks(cover, context);
  stack.readerAskSeq = firstAsk;
  const askDefault = stack.readerAskSeq != null;
  const level = single && !askDefault && !(center && earlierReplies) ? 'open'
    : center ? centerLevel(state, stack) : levelOf(state, stack.id);
  const centerClosed = center && level !== 'open';
  // Recover the row from Core without recreating a visit's fold-after-send
  // override. A saved open choice must still open the dossier on reload.
  const chatClosed = chat && !state.only && !single && level !== 'open';
  const receipt = !chatClosed && level === 'folded' && readerFeed(state) && !state.recordOpen.has(stack.id)
    ? lastSentBeforeReplies(stack, state.viewer) : null;
  const visitSent = center || chatClosed ? null : sentRow(state, stack, level);
  const sent = receipt?.id ?? visitSent;
  const focusedSentAsk = active?.parentElement === section && active.dataset.pendingQuestion === sent;
  const coordination = state.coordination.has(stack.id);
  const drawnOpen = !single && level === 'open';
  // In an open feed dossier, messages to the reader and their own replies stay whole
  // until the reader folds it (stayingIn): in its folded runs, under a folded
  // exchange's row and beside the arrival Record. Every other level, the center
  // view and the dossiers beside it draw as they did.
  const stayedBefore = p.hadStaying;
  const staying = drawnOpen && !center ? stayingIn(state, stack) : NONE_STAY;
  if (!prepareCenter) p.hadStaying = staying.size > 0;
  if (level === 'open' || chatClosed) covered.clear();
  const folded = !state.only && level !== 'open' && (!single || askDefault)
    ? foldedView(state, stack, state.headerUnread ?? unread, covered, chatClosed) : null;
  if (folded && receipt) folded.sent = receipt.id;
  if (!prepareCenter) p.foldedView = folded;
  const wholeReply = item => folded?.whole.has(item.id) ?? false;
  const retainedReply = item => wholeReply(item) || Boolean(folded?.explicit.has(item.id));
  // More appends earlier history newest first at its button. After an
  // explicit refold, put active older replies back before the newer ones.
  let rowStack = stack;
  if ((folded?.whole.size || folded?.explicit.size) && stack.filled?.size) {
    const earlier = item => stack.filled.has(item.id) && !state.revealedFilled.has(item.id) && (retainedReply(item) || item.id === sent);
    const active = stack.replies.filter(earlier);
    if (active.length) rowStack = { ...stack, replies: [...active.reverse(), ...stack.replies.filter(item => !earlier(item))] };
  }
  if (!chatClosed && folded && state.headerUnread && !state.recordOpen.has(stack.id)) rowStack = closedStarOrder(rowStack, retainedReply, state.messagePins);
  // If this paint creates the first Record, the page may still roll it back
  // to keep the reading position. Include this arrival in that layout too.
  const trackingLive = p.liveReplies && context.arrivals?.size && !state.arrivalFolds.has(stack.id);
  // Keep the ordinary arrival history up to date for when the Ask settles.
  const onArrival = center ? null : arrivalRecord(stack, byId, level, context, p.keepOpening, folded, staying,
    stayedBefore || staying.size > 0);
  const chatOpen = chat && drawnOpen && !state.only;
  const arrival = askDefault || chatOpen || chatClosed ? null : onArrival?.record;
  const shownReplies = chatOpen ? new Set() : arrival?.shown;
  if (!prepareCenter) p.shownReplies = shownReplies;
  const arrivalOpen = Boolean(arrival && state.recordOpen.has(stack.id));
  const groupExchanges = !chatOpen && (arrival ? arrivalOpen : drawnOpen) && state.headerUnread && !state.only && stack.dossier === stack.id;
  const exchangeView = state.exchangeViews.get(stack.id);
  // Put addressed replies held by a star, note or recent author back in
  // their time slots before grouping, so a heading cannot split them from
  // their exchange. Leave the live tail after the last filed reply alone.
  const filed = item => arrival.ids.has(item.id) || arrivalOpen && arrival.lifted.has(item.id);
  const lastFiled = arrivalOpen && staying.size ? stack.replies.findLastIndex(filed) : -1;
  const inHistory = (item, index) => filed(item) || index < lastFiled && staying.has(item.id);
  const historyReplies = arrival ? stack.replies.filter(inHistory) : stack.replies;
  // A cursor can coexist with full exchange summaries. Keep the layout
  // chosen on entry while Show earlier replies fills the gaps.
  const grouped = groupExchanges && (arrival || exchangeView !== null)
    ? dossierExchangeRows(historyReplies, exchangeView) : null;
  const exchangeShown = grouped && !arrival && !center && readerFeed(state) &&
    (staying.size || state.stayedAtArrival.has(stack.id)) ? new Set() : null;
  // Chat discards the Cards exchange layout. Remember live answers on the
  // open dossier so switching either way keeps a reply to a settled parent
  // visible in Cards, even when it arrived in Chat. Chat keeps its own tail.
  if (!prepareCenter && !drawnOpen) p.liveReplies = null;
  const skipped = onArrival?.skippedArchive;
  if (drawnOpen && !center && readerFeed(state) && !askDefault &&
      (trackingLive || skipped && (exchangeShown || chatOpen))) {
    const live = p.liveReplies ??= new Set();
    for (const item of stack.replies) {
      if (skipped?.has(item.id)) live.delete(item.id);
      else if (context.arrivals.has(item.id)) live.add(item.id);
    }
  }
  if (!prepareCenter) p.exchangeShown = exchangeShown;
  if (groupExchanges) state.exchangeViews.set(stack.id, grouped?.view ?? (arrival ? undefined : null));
  else if (!arrival) state.exchangeViews.delete(stack.id);
  const keepMatters = !chatOpen && !arrival && drawnOpen && state.headerUnread && !state.only && !grouped;
  const runView = keepMatters ? state.openRuns.get(stack.id) ??
    { kept: new Set(), opened: new Set(), shown: new Set(), prefixOpen: false, recompute: false } : null;
  if (runView) state.openRuns.set(stack.id, runView);
  else if (!visitSent) state.openRuns.delete(stack.id);
  // Fully open, the first message shows as any message does: whole, or its
  // folded row (item 471). Open, with more than seven messages, the earlier
  // ones wait behind one row until it is opened (item 476): a first message
  // among them is its tab alone till then. Once shown, its personal fold
  // alone chooses its row or whole message, as its Fold menu does (1101).
  // The seven are counted when it is first drawn open, and the first of them is
  // held, so a message arriving joins them below and hides nothing; any other
  // level lets go of it, so the next opening counts again.
  let before = [];
  if (keepMatters || chatOpen) state.held.delete(stack.id);
  else if (!arrival && !visitSent && !grouped) {
    if (!drawnOpen) state.held.delete(stack.id);
    if (drawnOpen) before = earlierOf(stack, level, { held: state.held.get(stack.id) ?? null });
    if (drawnOpen) state.held.set(stack.id, [stack.head, ...stack.replies][before.length].id);
  }
  const earlierOpen = state.earlier.has(stack.id), headBefore = before.includes(stack.head);
  const held = state.held.get(stack.id) ?? null;
  const keptWhole = item => starredOrPinned(item, state.messagePins);
  const open = !single && level === 'open' && (!headBefore || earlierOpen || keptWhole(stack.head) || state.whole.has(stack.id));
  // Item 550: a stack gathered under a first message the page has not loaded
  // (stack-order.mjs, gather) is headed by one of its replies, a card of its
  // own before 550: folded, it shows whole, as each reply kept in view does,
  // never as its tab alone.
  const kept = item => {
    if (state.kept.has(item.id)) return true;
    if (!unread(item)) return false;
    state.kept.add(item.id); return true;
  };
  head.hidden = false;
  if (!single) opened(head);
  // Explicit navigation, a note and an active editor all keep their card.
  const canFold = item => !keptWhole(item) && item.id !== state.heldReply && !state.peeked.has(item.id) &&
    !state.writing.has(item.id) && !item.yours?.note && !item.yours?.reply;
  const moreNew = new Set();
  let moreNewButton = null;
  if (receipt && folded) {
    // The visible three can earn read receipts while the dossier is still
    // closed. Keep their places until the reader changes the fold.
    const newHere = item => state.unreadKept.has(item.id) || state.headerUnread(item);
    const fresh = stack.replies.filter(item => item.seq > receipt.seq && wholeReply(item) && newHere(item))
      .sort((a, b) => a.seq - b.seq);
    const snapshot = earlierReplies?.newAfterSent;
    // Loaded replies can overlap the sparse preview or arrive after it.
    // Subtract only members already accounted for at the opening boundary.
    const missing = snapshot?.sent_id === receipt.id ? Math.max(0, snapshot.count - stack.replies.filter(item =>
      item.seq > receipt.seq && item.seq <= snapshot.through && (item.unread || newHere(item))).length) : 0;
    const selection = fresh.length > 3 && doc.getSelection?.();
    for (const item of fresh.slice(0, -3)) {
      const entry = byId.get(item.id);
      if (!canFold(item) || waitingForReader(item, state.viewer) || state.reading.has(item.id) ||
          state.landingPeeks.has(item.id) || entry.dataset.windowReference || entry.contains(doc.activeElement) ||
          selection && !selection.isCollapsed && selection.containsNode(entry, true)) continue;
      moreNew.add(item.id);
      folded.whole.delete(item.id);
    }
    const first = missing && !context.messages.has(snapshot.first_id) ? snapshot.first_id : fresh[0]?.id;
    if (first && (missing || moreNew.size)) moreNewButton = moreNewLine(section, stack, missing + moreNew.size, first, context);
  }
  const hideAsk = covered.has(stack.id) && !poppedHead && canFold(stack.head);
  const separate = center || single || Boolean(state.only) || poppedHead || hideAsk;
  const showToggle = !separate || askDefault || center && !state.only && (!single || Boolean(earlierReplies));
  if (separate) unhead(head);
  const rootId = dossierOf(stack);
  const coverRecord = hasDossierRecord(state, stack, cover);
  const hasRecord = coverRecord || Boolean(arrival?.items.length);
  // Chat replaces the Record control, but a covered agent exchange still
  // needs its cover and a single click from the default head to open.
  const closedCover = !center && coverRecord && level !== 'open';
  const record = chatClosed ? null : arrival ? hasRecord ? arrivalOpen : null
    : closedCover ? state.recordOpen.has(stack.id) : null;
  const isReplySource = item => state.replySources.has(item.id) && state.peeked.has(item.id);
  let whole = centerClosed || single || open || keptWhole(stack.head) || poppedHead || stack.dossier !== stack.id || stack.head.yours?.note === true ||
    state.writing.has(stack.id) || record === false && isReplySource(stack.head);
  if (chatClosed) whole = wholeReply(stack.head) || !canFold(stack.head) || poppedHead || stack.dossier !== stack.id;
  if (arrival) whole = !arrival.ids.has(stack.id);
  if (!drawnOpen && state.landingPeeks.has(stack.id)) whole = true;
  if (!record) {
    p.coverHistory = null;
    state.recordOpen.delete(stack.id);
  }
  // A first cover or an unstar can replace a whole reply with a Record row.
  // Keep an on-screen reply as a local peek, even if it has a saved fold.
  const firstCover = !arrival && record === false && !p.lines.has('record') && p.toggle.dataset.state === 'folded';
  const recordUnchanged = !arrival && record !== null && p.lines.get('record')?.getAttribute('aria-expanded') === String(record);
  if ((firstCover || recordUnchanged) && section.isConnected) {
    for (const item of stack.replies) {
      const entry = byId.get(item.id);
      if (entry?.parentElement !== p.replies) continue;
      const unstarred = !item.acts?.starred && cardIn(entry).dataset.starred === 'true';
      if ((firstCover || unstarred) && doc.visibilityState !== 'hidden' && !doc.querySelector?.('dialog:modal') &&
          visibleWholeReply(entry, doc)) {
        state.peeked.add(item.id);
        state.folded.delete(item.id);
      }
    }
  }
  const answer = !arrival && record === false && state.headerUnread ? latestAnswerForReader(stack, cover, state.viewer, context.messages) : null;
  const question = !arrival && record === false && state.headerUnread && !state.only
    ? pendingQuestionForReader(stack, state.viewer, answer, context.messages) : null;
  const pending = question?.pending;
  const pendingEntry = pending && byId.get(pending.id);
  const pendingSource = pending && (keptWhole(pending) || retainedReply(pending) || isReplySource(pending) || state.landingPeeks.has(pending.id) || pendingEntry?.dataset.windowReference);
  const pendingPair = pendingSource ? null : paintPendingQuestion(section, pending, question?.elsewhere, pendingEntry, context);
  // Keep a question opened at the waiting row in that slot for the visit.
  // A direct answer can drop the waiting row while its editor still has focus.
  const heldQuestion = id => record === false && state.pendingPeeks.has(id);
  const pendingPeek = pendingPair && heldQuestion(pending.id) ? pendingEntry : null;
  if (heldQuestion(stack.id)) whole = true;
  head.hidden = hideAsk && !record;
  if (!prepareCenter) p.hiddenAsk = head.hidden;
  if (head.hidden) whole = false;
  const answerPair = pendingPair || pendingSource || answer && (keptWhole(answer) || retainedReply(answer) || isReplySource(answer) || byId.get(answer.id)?.dataset.windowReference)
    ? null : paintAnswerPair(section, answer, context);
  if (answerPair) answerPair.firstElementChild.hidden = heldQuestion(answer.reply_to);
  const answerPeek = answerPair && state.peeked.has(answer.id) ? exchangeEntryOf(byId, answer, true, context) : null;
  // A sparse star already belongs to the server's earlier count. The
  // closed Chat header must not describe hidden resident replies as shown.
  const totalReplies = chatClosed && Number.isSafeInteger(earlierReplies?.remaining)
    ? earlierReplies.remaining + stack.replies.filter(item => item.seq >= earlierReplies.cursor).length : null;
  const shown = paintHead(separate ? p.header : cardIn(head), stack, section, { open: (arrival ? whole : open) && !separate, state, unread, nameOf, doc, separate,
    moreReplies: Boolean(earlierReplies) && totalReplies == null, totalReplies, hasRecord });
  const coverContext = { viewer: state.viewer, nameOf, topicId: stack.head.topic_id, rootId,
    namer: shown.typed?.by, dossierName: shown.name,
    privateRoot: stack.head.id === rootId && stack.head.whisper === true };
  const key = coverKey(cover, coverContext);
  const rootInRecord = (arrival ? arrival.ids.has(stack.id) : !whole);
  if (wholeReply(stack.head)) {
    state.folded.delete(stack.id);
    opened(head);
  }
  const sentHead = receipt?.id === stack.id;
  const readHead = (sentHead || folded?.readAfterAsk.has(stack.id)) && !poppedHead && canFold(stack.head);
  if (readHead || record && rootInRecord && !state.peeked.has(stack.id)) {
    state.recordRows.add(stack.id);
    state.folded.add(stack.id);
  }
  // A closed header keeps stars. Active replies bring back the normal folded rows too.
  const repliesLevel = centerClosed || level === 'head'
    ? folded?.whole.size || folded?.explicit.size || folded?.readAfterAsk.size ? 'folded' : 'head' : level;
  p.toggle.dataset.state = level;
  const compact = !closedCover && record === null && !separate && !whole && coordination &&
    repliesLevel === 'head' && state.renaming !== stack.id &&
    !stack.replies.some(item => keptWhole(item) || item.yours?.note === true || state.writing.has(item.id));
  Object.assign(section.dataset, { coordination: coordination ? 'agents' : '', compact: String(compact) });
  p.toggle.setAttribute('aria-expanded', String(center || single ? level === 'open' : record === null && drawnOpen));
  const toggleLabels = state.headerUnread && !state.only
    ? { head: 'Closed dossier. Open dossier', folded: 'Closed dossier. Open dossier', open: 'Open dossier. Close dossier' }
    : hasRecord
    ? { head: 'Closed dossier. Show all messages', folded: 'Closed dossier. Show all messages', open: 'All messages shown. Close dossier' }
    : { head: 'Closed; show latest and unread replies', folded: 'Closed replies; show all messages', open: 'All messages; show latest and unread replies' };
  const landed = state.landingPeeks.has(stack.id) || stack.replies.some(item => state.landingPeeks.has(item.id));
  const openFromPeek = !drawnOpen && landed;
  const toggleLabel = center ? centerClosed ? 'Open dossier' : 'Fold dossier'
    : openFromPeek && level === 'head' && !state.headerUnread && !hasRecord
    ? 'Closed dossier. Show all messages' : toggleLabels[level];
  p.toggle.setAttribute('aria-label', `${toggleLabel}: ${shown.name}`);
  p.toggle.onclick = () => {
    if (center) {
      const next = centerClosed ? 'open' : 'folded';
      if (state.on?.centerFold) state.on.centerFold(stack, next);
      else { setLevel(state, stack, next); state.again(); }
      return;
    }
    setLevel(state, stack, openFromPeek || !arrival && closedCover ? 'open' : LEVELS[(LEVELS.indexOf(level) + 1) % LEVELS.length], { save: !single });
    state.on?.folded?.(stack, level); state.again();
  };
  const desired = [];
  const reading = readingReply(state, sent, kept);
  // The selection endpoint can be the page's temporary reading anchor.
  // It is already visible inside the expanded run. Promoting it to a
  // standalone reply would put a Fold button inside the selected text.
  const inHeldRun = runView && state.deferredArrivalFolds.get(stack.id)?.readingId &&
    runView.opened.has(state.heldReply) ? state.heldReply : null;
  const rowOptions = { level: repliesLevel, pins: state.messagePins, kept: state.only ? kept : item => state.kept.has(item.id),
    writing: item => state.writing.has(item.id), unread, newReply: retainedReply,
    reading: item => item.id !== inHeldRun && reading(item) || folded?.readAfterAsk.has(item.id),
    revealed: item => !sent && state.revealedFilled.has(item.id),
    peeked: item => state.peeked.has(item.id) || Boolean(byId.get(item.id)?.dataset.windowReference),
    landed: item => state.landingPeeks.has(item.id), earlier: earlierOpen, held, headWhole: open, record };
  const withJoin = row => stack.joins.has(row.item.id)
    ? [{ kind: 'join', item: row.item, join: stack.joins.get(row.item.id) }, row] : [row];
  const liveReplies = exchangeShown && !onArrival?.record ? p.liveReplies : null;
  const exchangeRows = grouped?.rows.flatMap(row => {
    if (row.kind === 'reply') return withJoin(row);
    // A live reply placed among filed cards stays whole on its own. Holding
    // it must not expand its settled neighbours when opening the Record.
    const displayed = row.items.some(item => (!arrival || filed(item)) && (item.id === state.heldReply ||
      state.writing.has(item.id) || item.yours?.note === true || item.yours?.reply === true));
    if (displayed) { grouped.view.open.add(row.id); row.open = true; }
    // A folded exchange keeps a star in view, and a message that stays for the reader too
    // (staying): its author settling the exchange is not the reader folding the message.
    const members = row.items.map(item => ({ kind: 'reply', item, exchange: row.id,
      exchangeHidden: !row.open && !keptWhole(item) && !staying.has(item.id) &&
        !(liveReplies?.has(item.id) && !item.acts?.folded) }));
    return [{ kind: 'exchange', row }, ...(row.open ? editMarkerRows(members.flatMap(withJoin), { ...stack, replies: row.items }, null) : members)];
  });
  const exchangeHeading = grouped && paintExchangeHeading(section, grouped, context);
  let rows = exchangeRows ?? (single ? [] : runView
    ? splitOpenRuns(openDossierRows(runView, stack, byId, rowOptions, context, staying), runView) : rowsOf(rowStack, rowOptions));
  let chatMore = null;
  if (chatOpen || chatClosed) {
    const replies = [...stack.replies].sort((a, b) => a.seq - b.seq);
    // Keep the same nodes for cached pages and keep active fields, named
    // attention rows and navigation targets visible beyond the chosen tail.
    // The saved-view receipt can repaint after the switch hold has ended.
    // Keep its reading anchor for this window, without growing the recent tail.
    const count = state.on?.chatCount?.() ?? 7;
    const anchor = chatClosed ? null : !previouslyChat ? state.heldReply : p.chatWindow?.count === count ? p.chatWindow.anchor : null;
    const stays = chatClosed && !center ? stayingIn(state, stack) : staying;
    // Own replies outside the recent tail stay visible without taking a
    // spot from that tail. Other authors keep Chat's existing paging rules.
    const visibleTail = chatWindow(replies, count, earlierReplies?.cursor, chatClosed ? null : p.chatWindow,
      item => item.id !== anchor && !(item.author_id === state.viewer && stays.has(item.id)) &&
        !state.kept.has(item.id) && canFold(item) && !unread(item) && !state.landingPeeks.has(item.id) &&
        !byId.get(item.id)?.dataset.windowReference);
    p.chatWindow = chatClosed ? null : { count, floor: visibleTail.floor, anchor };
    const hidden = new Set(visibleTail.hidden);
    if (chatClosed) {
      // Count only cards in the opening window. Older pages have their own
      // control. Keep the rows already on screen across the change of level.
      const retained = whole ? [stack.head] : [], reveal = whole ? [] : [stack.head];
      for (const item of replies) {
        if (retainedReply(item) || !canFold(item) || state.landingPeeks.has(item.id) || byId.get(item.id)?.dataset.windowReference) {
          retained.push(item);
          hidden.delete(item);
        } else if (!hidden.has(item)) {
          reveal.push(item);
          hidden.add(item);
        }
      }
      if (reveal.length && !earlierReplies?.chatPending?.(stack))
        chatMore = openChatLine(section, stack, retained, reveal.length, wholeReply, context);
    }
    rows = replies.flatMap(item => hidden.has(item) ? [{ kind: 'reply', item, chatHidden: true }] :
      withJoin({ kind: 'reply', item }));
    if (chatOpen && hidden.size) {
      const reveal = () => {
        p.chatWindow = { ...visibleTail.reveal(), anchor };
        state.again();
      };
      earlierReplies = {
        ...earlierReplies, remaining: earlierReplies && earlierReplies.remaining == null ? null :
          (earlierReplies?.remaining ?? 0) + hidden.size,
        load: () => state.on?.revealChat ? state.on.revealChat(reveal) : reveal(),
      };
    }
  } else if (!chat || !drawnOpen) p.chatWindow = null;
  if (arrival) {
    const archivedRows = exchangeRows ?? historyReplies.flatMap(item => {
      if (staying.has(item.id)) return withJoin({ kind: 'reply', item });
      const row = { kind: 'reply', item, arrivalHidden: !arrivalOpen, record: arrivalOpen };
      return arrivalOpen ? withJoin(row) : [row];
    });
    rows = archivedRows;
    for (const [index, item] of rowStack.replies.entries()) {
      if (!inHistory(item, index)) rows.push(...withJoin({ kind: 'reply', item }));
    }
    arrival.shown.clear();
  }
  if (runView) {
    runView.shown.clear();
    if (rows[0]?.kind !== 'fold') {
      if (earlierReplies) rows.unshift({ kind: 'fold', items: [] });
      else runView.prefixOpen = false;
    }
  }
  if (!arrival && !grouped && !state.only && (level === 'open' || record === true)) rows = editMarkerRows(rows, stack, earlierReplies);
  const history = p.coverHistory, previousHistoryControl = p.lines.get('earlier-cover-revisions');
  const hasHistoryControl = history && (history.unloaded || history.failed || history.cursor !== null || history.loading && previousHistoryControl);
  const historyFocus = previousHistoryControl && previousHistoryControl === doc.activeElement && !hasHistoryControl;
  const { rows: coverRows, writers } = coverRevisionGroups(section, stack, history?.items ?? [], context);
  if (hasHistoryControl) {
    const more = line(section, 'earlier-cover-revisions', () => {
      const button = element(doc, 'button', 'stack-earlier stack-cover-history-control');
      button.type = 'button';
      return button;
    });
    more.setAttribute('aria-disabled', String(history.loading));
    more.textContent = history.loading ? 'Loading cover changes…' : history.failed ? 'Retry cover changes' : history.unloaded ? 'Show cover changes' : 'Show earlier cover changes';
    more.onclick = () => { void loadCoverRevisions(section, stack, state); };
    coverRows.push(more);
  } else if (history?.loading) {
    const notice = line(section, 'cover-revisions-loading', () => {
      const node = element(doc, 'div', 'stack-cover-revision', 'Loading cover changes…');
      node.setAttribute('role', 'status');
      return node;
    });
    coverRows.push(notice);
  }
  if (coverRows.length && !p.coverChanges) {
    p.coverChanges = element(doc, 'div', 'stack-cover-changes-panel');
    p.coverChanges.id = `stack-cover-changes-${stack.id}`;
  } else if (!coverRows.length && p.coverChanges) {
    p.coverChanges.remove();
    p.coverChanges = null;
  }
  const coverDisclosure = history?.items.length
    ? coverChangesDisclosure(section, stack, p.coverChanges, history, writers, context) : null;
  if (p.coverChanges && !coverDisclosure) p.coverChanges.hidden = false;
  // Keep the paging control for the lifetime of this cursor. A star can take
  // the last addressed card out, then an arrival can replace the archive.
  // A fold that never filed a card on its own still gets no extra row.
  if (!earlierReplies) p.earlierRun = null;
  else if (arrival?.lifted.size || arrival?.pinned || onArrival?.skippedArchive) {
    p.earlierRun ??= { opened: new Set(), shown: new Set(), prefixOpen: false, loadingEarlier: null };
  }
  if (arrival && p.earlierRun && drawnOpen && (staying.size || arrival.pinned) && record === null) {
    p.earlierRun.prefixOpen = false;
    paintOpenRun(section, stack, { kind: 'fold', items: [] }, p.earlierRun, true, earlierReplies, byId, desired, context);
  } else if (earlierReplies && !centerClosed && !runView && (arrival ? arrivalOpen : drawnOpen || single || record)) {
    const button = line(section, 'earlier-replies', () => {
      const node = element(doc, 'button', 'stack-earlier', 'Show earlier replies');
      node.type = 'button'; return node;
    });
    button.onclick = () => earlierReplies.load();
    const n = earlierReplies.remaining;
    const label = !chatOpen ? 'Show earlier replies' : n > 0 ?
      '··· ' + n + (n === 1 ? ' earlier reply' : ' earlier replies') : '··· Earlier replies';
    if (button.textContent !== label) button.textContent = label;
    desired.push(button);
  }
  if (sentHead && moreNewButton) desired.push(moreNewButton);
  if (exchangeHeading) desired.push(exchangeHeading);
  // A reply drawn starred stays as an unread one does: its star taken off, here or elsewhere, never folds it away under the reader (item 413).
  for (const row of rows) if (row.kind === 'reply' && row.item.acts?.starred === true) state.kept.add(row.item.id);
  for (const [index, row] of rows.entries()) {
    if (row.kind === 'exchange') {
      desired.push(paintExchange(section, row.row, grouped.view, context));
      continue;
    }
    if (row.kind === 'edit-marker') {
      desired.push(editMarker(section, row.item, row.placement, context));
      continue;
    }
    if (row.kind === 'reply') {
      const item = row.item;
      const afterAsk = folded?.readAfterAsk.has(item.id);
      const extraClosed = !chatClosed && !afterAsk && !arrival && item.dossier_layout_extra && !drawnOpen && !state.only && !retainedReply(item) &&
        item.id !== sent && canFold(item);
      // A latest, starred, parent or arrival row may still have been selected.
      const onCover = !record && covered.has(item.id) && canFold(item);
      const hidden = !byId.get(item.id)?.dataset.windowReference &&
        Boolean(row.arrivalHidden || row.exchangeHidden || row.chatHidden || extraClosed || onCover || moreNew.has(item.id)) && (drawnOpen || !state.landingPeeks.has(item.id));
      const entry = exchangeEntryOf(byId, item, !hidden, context);
      entry.hidden = hidden;
      if (row.exchange) entry.dataset.dossierExchange = row.exchange;
      else delete entry.dataset.dossierExchange;
      if (entry !== answerPeek) desired.push(entry);
      if (item.id === sent && moreNewButton) desired.push(moreNewButton);
      runView?.shown.add(row.item.id);
      if (!hidden) shownReplies?.add(item.id);
      if (!hidden) exchangeShown?.add(item.id);
      const readRow = afterAsk && !record && canFold(item);
      if (row.record || readRow || (!arrival || receipt) && item.id === sent && !keptWhole(item) &&
          !state.writing.has(sent) && !state.peeked.has(sent) && !item.yours?.note && !item.yours?.reply) {
        state.recordRows.add(row.item.id); state.folded.add(row.item.id);
      }
      if (row.context && row.folded) { state.contextRows.add(row.item.id); state.folded.add(row.item.id); }
      if (wholeReply(item) && item.id !== sent) {
        state.folded.delete(item.id);
        opened(entry);
      }
      if (!hidden && (!pendingPair || item.id !== pending.id || heldQuestion(item.id))) folded?.shown.add(item.id);
      // An earlier message reads as its row; one the reader folded keeps that row, a starred one stays whole.
      if (row.earlier && !row.folded && !state.writing.has(row.item.id) && row.item.yours?.note !== true && !keptWhole(item) && !state.whole.has(row.item.id)) state.earlierRows.add(row.item.id);
      continue;
    }
    if (row.kind === 'earlier') {
      // One row for the earlier messages, at the top of the folder (item 476):
      // a press shows them all as rows, for this visit, and moves nothing
      // below More. The keys go on to the first of them when they were on it
      // and the press was not a finger's: on a phone the focus would light that
      // message, and a tap lights nothing but the message it lands on.
      const button = line(section, 'earlier', () => { const node = element(doc, 'button', 'stack-earlier'); node.type = 'button'; return node; });
      button.replaceChildren(element(doc, 'span', 'stack-earlier-words', row.words), ...(row.fresh ? [element(doc, 'span', 'stack-fresh', ` · ${row.fresh} new`)] : []));
      button.onclick = event => {
        const focused = doc.activeElement === button && event?.pointerType !== 'touch';
        state.earlier.add(stack.id); state.again(); state.on?.earlier?.(stack, row.items.length);
        const first = entries(section.parentElement ?? section).find(each => each.dataset.id === row.items[0].id);
        if (focused && first) cardIn(first).focus({ preventScroll: true });
      };
      desired.push(button);
      for (const item of row.items) if (item !== stack.head) {
        const visible = Boolean(state.only?.(item));
        const entry = visible ? exchangeEntryOf(byId, item, true, context) : byId.get(item.id);
        desired.push(entry); entry.hidden = !visible;
      }
      continue;
    }
    if (row.kind === 'join') {
      const join = line(section, `join:${row.item.id}`, () => {
        const node = element(doc, 'div', 'stack-join-line'), words = element(doc, 'span', 'stack-join-words'), split = element(doc, 'button', 'stack-split', 'Split back out');
        split.type = 'button'; node.append(words, split); node.dataset.join = row.item.id; Object.assign(node, { words, split });
        return node;
      });
      join.words.textContent = `Joined from its own stack by ${nameOf(row.join.by)}${Number.isSafeInteger(row.join.at_ms) ? `, ${shownTime(row.join.at_ms)}` : ''}`;
      join.split.onclick = () => state.on?.split?.(row.item);
      desired.push(join); continue;
    }
    if (runView) {
      paintOpenRun(section, stack, row, runView, index === 0, earlierReplies, byId, desired, context);
      continue;
    }
    // Folded runs need no repeated count or control between the messages:
    // the header already gives the count, and its chevron opens every run.
    // Only new draws a New item wherever it sits, a folded one included.
    for (const item of row.items ?? []) {
      const visible = Boolean(state.only?.(item));
      const entry = visible ? exchangeEntryOf(byId, item, true, context) : byId.get(item.id);
      entry.hidden = !state.only?.(item); desired.push(entry); }
  }
  if (chatMore) desired.push(chatMore);
  const moreWaiting = !state.only && level !== 'open' && !record &&
    moreWaitingLine(section, stack, covered, earlierReplies, context);
  if (moreWaiting && record === null) {
    const latest = desired.findLastIndex(node => node.dataset.id && !node.hidden);
    desired.splice(latest < 0 ? desired.length : latest, 0, moreWaiting);
  }
  const openDecisions = new Set((cover?.waiting ?? [])
    .filter(wait => !wait.met && (wait.go_ahead || wait.options?.length)).map(wait => wait.ask_id));
  let newestRecord = arrival && record === false && level !== 'open'
    ? arrival.items.reduce((latest, item) =>
      !covered.has(item.id) && (!latest || item.seq > latest.seq) ? item : latest, null)
    : !arrival && record === false && !state.only
    ? [stack.head, ...stack.replies].reduce((latest, item) => {
      if (folded?.shown.has(item.id) || moreNew.has(item.id) || covered.has(item.id) || item === stack.head && whole ||
          isReplySource(item) || openDecisions.has(item.id) || pendingPair && item.id === pending.id ||
          answerPair && (item.id === answer.id || item.id === answer.reply_to)) return latest;
      return latest && compareReplies(latest, item, stack.dossier) >= 0 ? latest : item;
    }, null) : null;
  if (sent && newestRecord && (newestRecord.id === sent || kept(newestRecord))) newestRecord = null;
  const recordToggle = record !== null ? line(section, 'record', () => {
    const button = createRecordToggle(doc);
    const preview = element(doc, 'span', 'stack-record-preview');
    preview.append(element(doc, 'span', 'folded-author'), element(doc, 'span', 'folded-words'));
    button.append(preview);
    return button;
  }) : null;
  if (!recordToggle) clearFoldPicture(p.lines.get('record')?.querySelector('.stack-record-preview'));
  if (recordToggle) {
    const [label, preview] = recordToggle.children;
    const count = arrival?.items.length ?? 0;
    const recordLabel = count && drawnOpen ? `${count} earlier ${count === 1 ? 'message' : 'messages'}`
      : count ? `Record · ${count}` : 'Record';
    label.hidden = !arrival && Boolean(newestRecord);
    if (label.textContent !== recordLabel) {
      label.textContent = recordLabel;
      if (count && context.arrivals && doc.defaultView?.matchMedia?.('(prefers-reduced-motion: no-preference)').matches) {
        label.animate?.([{ color: 'var(--stack-cover-accent)' }, { color: 'currentColor' }], { duration: 650 });
      }
    }
    recordToggle.setAttribute('aria-label', recordLabel);
    preview.hidden = !newestRecord;
    if (newestRecord) {
      preview.dataset.messageId = newestRecord.id;
      paintFoldedWords(preview, newestRecord, doc, nameOf, true);
      const recordCard = byId.get(newestRecord.id);
      paintFoldPicture(preview, newestRecord, recordCard && cardIn(recordCard));
      const color = colorOf(newestRecord);
      for (const name of AGENT_PALETTE) preview.classList.toggle(`agent-${name}`, color === name);
      preview.dataset.unread = String((arrival ? state.headerUnread : unread)(newestRecord));
      preview.dataset.color = color ? 'agent' : '';
      recordToggle.setAttribute('aria-description', [preview.dataset.unread === 'true' && 'Unread', ...[...preview.children].slice(0, 2).map(part => part.textContent)].filter(Boolean).join('. '));
    } else {
      delete preview.dataset.messageId;
      clearFoldPicture(preview);
      recordToggle.removeAttribute('aria-description');
    }
    recordToggle.setAttribute('aria-controls', p.coverChanges ? `${p.replies.id} ${p.coverChanges.id}` : p.replies.id);
    recordToggle.setAttribute('aria-expanded', String(record));
    recordToggle.onclick = () => {
      if (record) {
        state.recordOpen.delete(stack.id);
        for (const item of [stack.head, ...stack.replies]) {
          if (!state.landingPeeks.has(item.id)) state.peeked.delete(item.id);
          state.reading.delete(item.id);
        }
      } else {
        state.recordOpen.add(stack.id);
        if (coverRecord && state.on?.readCoverRevisions) {
          void loadCoverRevisions(section, stack, state);
          if (newestRecord && !arrival) state.on?.focusRecordMessage?.(newestRecord.id);
          return;
        }
      }
      state.again();
      if (newestRecord && !arrival) state.on?.focusRecordMessage?.(newestRecord.id);
    };
  }
  const headVisible = state.only ? state.only(stack.head) : whole || record === true;
  const echoParents = new Set();
  const replyContext = grouped || pendingPair || covered.size
    ? { ...context, covered, exchange: grouped?.view, coveredSource: pendingPair ? pending.id : null } : context;
  const headEcho = paintReplyEcho(section, head, null, replyContext, headVisible && !state.recordRows.has(stack.id), echoParents, !arrival || arrivalOpen && rootInRecord);
  const headRevision = paintRevision(section, head, stack.head, headVisible, context);
  const answerRevision = answerPeek ? paintRevision(section, answerPeek, answer, true, context) : null;
  if (answerPeek) paintReplyEcho(section, answerPeek, null, replyContext, false, echoParents);
  let previous = headVisible ? head : null;
  const withEchoes = [], openedQuestions = [];
  const chatRows = chat && !record ? [] : null;
  let lastChatSent;
  for (const entry of desired) {
    const id = entry.dataset.id, heldOpen = heldQuestion(id);
    if (pendingPair && id === pending.id && !heldOpen) entry.hidden = true;
    const item = context.messages.get(id);
    const revision = item ? paintRevision(section, entry, item, !entry.hidden, context) : null;
    if (heldOpen) {
      paintReplyEcho(section, entry, null, replyContext, false, echoParents);
      openedQuestions.push(entry);
      if (revision) openedQuestions.push(revision);
      if (entry === pendingPeek) openedQuestions.push(pendingPair);
      continue;
    }
    if (chatRows) {
      // The opening card and non-message lines never start the clock.
      // Feed the divider to the run painter, but keep the echo with its reply.
      if (item && !entry.hidden && !('exchangePlaceholder' in entry.dataset) && (!state.only || state.only(item))) {
        const sent = item.sent_ms;
        if (Number.isSafeInteger(sent) && Number.isSafeInteger(lastChatSent) && sent - lastChatSent >= 3600000) {
          const divider = line(section, `chat-time:${id}:${sent}`, () => {
            const time = spokenNode(sent, 'chatBreak', doc);
            time.className = 'chat-time-break';
            return time;
          });
          withEchoes.push(divider);
          chatRows.push(divider);
        }
        lastChatSent = sent;
      }
      chatRows.push(entry);
    }
    if (entry.dataset.id && !Object.hasOwn(entry.dataset, 'exchangePlaceholder')) {
      if (!grouped) delete entry.dataset.dossierExchange;
      const inRecord = arrivalOpen && arrival.ids.has(entry.dataset.id);
      const bubble = chat && !record && chatItem(entry, item, state);
      const openingBubble = bubble && item.reply_to === stack.head.id;
      const echo = paintReplyEcho(section, entry, previous, replyContext,
        !entry.hidden && !openingBubble && (inRecord || entry.dataset.id === sent || !state.recordRows.has(entry.dataset.id)),
        bubble ? null : echoParents, !arrival || inRecord);
      if (echo) {
        if (bubble) {
          const side = item.author_id === state.viewer ? 'own' : 'peer';
          if (echo.dataset.chatSide !== side) echo.dataset.chatSide = side;
          const parent = item.reply_to_author === state.viewer ? 'own' : 'peer';
          if (echo.dataset.chatParent !== parent) echo.dataset.chatParent = parent;
        } else {
          delete echo.dataset.chatSide;
          delete echo.dataset.chatParent;
        }
        withEchoes.push(echo);
      }
    }
    if (!entry.hidden) previous = entry.dataset.id && !state.recordRows.has(entry.dataset.id) ? entry : null;
    withEchoes.push(entry);
    if (revision) withEchoes.push(revision);
  }
  if (chat || previouslyChat) {
    // Reconcile runs from the rows actually shown, including Only new,
    // edits and arrivals. The opening message and Record keep their faces.
    paintChatReplies([head, answerPeek, ...openedQuestions], context, false);
    paintChatReplies(chatRows ?? desired, context, chat && !record, stack.head.id);
  }
  const recordEdits = record && coverRecord
    ? paintRecordRevisions(section, stack, [stack.head, ...stack.replies], context) : null;
  if (recordEdits) {
    const controls = recordToggle.getAttribute('aria-controls');
    recordToggle.setAttribute('aria-controls', `${controls} ${recordEdits.rows.id}`);
  }
  const used = new Set([...withEchoes, ...coverRows, ...openedQuestions, headEcho, headRevision, answerRevision,
    recordToggle, moreWaiting, recordEdits?.rows, ...(recordEdits?.jumps ?? []), coverDisclosure, answerPair, pendingPair]);
  for (const [key, node] of p.lines) if (!used.has(node)) { node.remove(); p.lines.delete(key); }
  if (p.coverChanges) reconcile(p.coverChanges, coverRows, moved);
  reconcile(p.replies, withEchoes, moved);
  if (focusedRun && !focusedRun.isConnected) {
    const runs = withEchoes.filter(line => line.classList.contains('stack-run'));
    const position = runs[Math.min(Math.max(focusedRunIndex, 0), runs.length - 1)];
    const replacement = focusedRun.getAttribute('aria-expanded') !== 'false'
      ? runs.find(line => line.getAttribute('aria-expanded') === 'true') ?? position ?? p.toggle
      : position ?? p.toggle;
    replacement.focus({ preventScroll: true });
  }
  if (historyFocus) (coverDisclosure ?? recordToggle)?.focus({ preventScroll: true });
  // Presentation only: overlap adjacent visible faces, never a provenance
  // line. Hidden replies neither consume an edge nor separate two faces.
  // Item 550: what More messages filled the stack with (stack.filled) is a
  // run of whole cards a sheet gap apart, below the faces it showed: none
  // overlaps another or covers the face above it, so nothing above moves
  // and each card follows the one before as the first follows the last.
  const faces = [head, answerPeek, ...desired];
  for (const entry of faces) if (entry?.dataset.id) {
    const filled = String(Boolean(stack.filled?.has(entry.dataset.id)));
    if (entry.dataset.stackFilled !== filled) entry.dataset.stackFilled = filled;
  }
  // The cover is first in the folder under its tab, before any message face.
  // A reply-headed or singleton folder takes the same cover from its dossier.
  // Drawn again only when what it says changes; never duplicated as card pills.
  const coverUpdateControl = '.cover-refresh-glyph';
  let restoreCoverUpdateFocus = false;
  if (key !== p.coverKey) {
    const previous = p.cover;
    restoreCoverUpdateFocus = Boolean(active && previous?.querySelector(coverUpdateControl) === active);
    p.cover = cover ? coverSheet(doc, cover, coverContext, previous) : null;
    if (previous !== p.cover) {
      if (p.cover) p.cover.tabIndex = -1;
      previous?.remove();
    }
    p.coverKey = key;
  }
  const coverSlot = p.cover && (state.on?.coverSlot?.(p.cover, {
    rootId, section, name: shown.name, cover, head: stack.head, replies: stack.replies,
  }) ?? p.cover);
  // The cover precedes every message; adjacent message faces overlap as usual.
  // Derive both edges before writing them. Clearing and restoring an
  // unchanged edge makes the browser restyle that card on every arrival.
  const overlappingFaces = new Set(), coveredFaces = new Set();
  let previousFace = whole && (!headRevision || headRevision.hidden) ? head : null;
  for (const entry of withEchoes) {
    if (entry.hidden) continue;
    if (record) continue;
    if (chat) continue;
    if (!entry.dataset.id || entry.dataset.stackFilled === 'true') { previousFace = null; continue; }
    if (previousFace) {
      overlappingFaces.add(entry);
      coveredFaces.add(previousFace);
    }
    previousFace = entry;
  }
  for (const entry of faces) if (entry?.dataset.id) {
    const overlap = String(overlappingFaces.has(entry)), isCovered = String(coveredFaces.has(entry));
    if (entry.dataset.stackOverlap !== overlap) entry.dataset.stackOverlap = overlap;
    if (entry.dataset.stackCovered !== isCovered) entry.dataset.stackCovered = isCovered;
  }
  if (stack.placed !== null && !p.placed) {
    p.placed = element(doc, 'p', 'stack-placed-line');
    const words = element(doc, 'span', 'stack-placed-words', 'Placed here by you'), free = element(doc, 'button', 'stack-unplace', 'Reset position');
    free.type = 'button'; p.placed.append(words, free); p.free = free;
  }
  if (p.placed) p.free.onclick = () => state.on?.unplace?.(stack);
  const rename = renameField(section, stack, shown, context);
  if (framing) p.tools.querySelector('[data-tool=thumb]')?.remove();
  const guard = state.noticePage?.starHint;
  const hint = guard?.root === stack.id && state.starred.has(stack.id) && shownNotice(state, stack) ? guard.hint : null;
  if (p.noticeHint !== hint) p.noticeHint?.remove();
  p.noticeHint = hint;
  if (state.noticePage && shownNotice(state, stack)) {
    p.tools.remove();
    p.noticeTools = noticeTools(doc, state.noticePage, stack.id, p.noticeTools);
  } else {
    p.noticeTools?.remove();
    p.noticeTools = null;
    paintTools(p.tools, stack, shown, context, p.cover);
  }
  p.requestLine?.remove();
  const firstTarget = firstCoverTarget(stack);
  // In a compact exchange the opening card itself is the entire title bar.
  paintHeaderRefresh(doc, section, p, cover, firstTarget, coverContext,
    !unframed && stack.id === stack.dossier, headEcho ?? head, compact ? head : null);
  p.requestLine = !p.cover && firstTarget ? refreshLine(doc, firstTarget, coverContext) : null;
  const requestRows = [p.requestError, p.requestLine].filter(Boolean);
  paintFolderColor(section, stack, colorOf);
  const trailingRecord = record === false && (folded?.whole.size || moreWaiting);
  reconcile(section, [...(separate ? [p.header] : []), ...(coverSlot ? [coverSlot] : []), ...(recordToggle && !trailingRecord ? [recordToggle] : []),
    ...(coverDisclosure ? [coverDisclosure] : []), ...(coverRows.length ? [p.coverChanges] : []),
    ...(recordEdits ? [recordEdits.rows] : []), ...(compact ? [] : requestRows),
    ...(headEcho ? [headEcho] : []), head, ...(compact ? requestRows : []),
    ...(headRevision ? [headRevision] : []),
    ...(pendingPeek === head ? [pendingPair] : []),
    ...(answerPair ? [answerPair] : []), ...(answerPeek ? [answerPeek] : []), ...(answerRevision ? [answerRevision] : []),
    ...(rename ? [rename] : [...(showToggle ? [p.toggle] : []), p.noticeTools ?? p.tools]), ...(hint ? [hint] : []), p.replies,
    ...openedQuestions, ...(pendingPair && !pendingPeek ? [pendingPair] : []),
    ...(moreWaiting && record === false ? [moreWaiting] : []), ...(trailingRecord ? [recordToggle] : []),
    ...(stack.placed !== null ? [p.placed] : [])], moved);
  if (restoreCoverUpdateFocus && !active.isConnected && doc.activeElement === doc.body)
    (p.cover?.querySelector(coverUpdateControl) ?? p.tools.querySelector('[data-tool=menu]'))?.focus({ preventScroll: true });
  if (focusedSentAsk && !active.isConnected && doc.activeElement === doc.body) {
    const card = cardIn(byId.get(sent));
    if (card?.getClientRects().length) card.focus({ preventScroll: true });
  }
  if (!separate) p.header.remove();
  if (!showToggle || rename) p.toggle.remove();
  if (rename) p.tools.remove();
  if (stack.placed === null) p.placed?.remove();
  Object.assign(section.dataset, { seq: String(stack.newest), fold: level, headOpen: String(whole || record === true), placed: String(stack.placed !== null),
    single: String(single), unframed: String(unframed), dossier: stack.dossier, empty: String(Boolean(state.only && ![stack.head, ...stack.replies].some(state.only))),
    renaming: String(state.renaming === stack.id), covered: String(Boolean(p.cover)) });
  const first = (single || centerClosed || chatClosed || drawnOpen || record === true) && headVisible && stack.id === rootId ? stack.id : '';
  // The newest reply can stay visible when the rest of the dossier is folded.
  const newestReply = stack.head.seq === stack.newest && stack.id !== rootId && headVisible
    ? stack.head : stack.replies.find(item => item.seq === stack.newest);
  const latest = newestReply?.id ?? '';
  section.dataset.fullFirst = first;
  section.dataset.fullLatest = latest;
  section.setAttribute('aria-label', `Dossier: ${shown.name}`);
  section.toggleAttribute('data-center-dossier', center && !prepareCenter);
  if (framing && !prepareCenter) revealDossierFrame([p.header.querySelector('.stack-head'), cardIn(head).querySelector(':scope > .stack-head'),
    p.toggle, coverSlot, p.replies]);
}

// Gathers the list's entries into stacks and draws them, on every topic page
// alike. messages: the loaded messages by id. keep(item): a reply the usual
// fold keeps in view; once kept it stays kept, so a reply the person is
// reading is never folded away under them. unread(item): counted as new on a
// fold line and the head. viewer: who reads. nameOf(actor): a person's name
// as the page shows it. colorOf(item): the palette colour the reader sees the
// item's author in when that is an agent other than them, else null; a
// dossier's folder wears its first message's. on: what the stack's own
// controls do (stack-feed.mjs).
// home: the page's New message composer at rest (#new-message-sheet, item
// 465), drawn just above More, under the last dossier shown above it; it is
// never moved while it is up over the page, and goes to its place when next
// drawn after it is put back. While the list is hidden it rests after it, at
// the page's end.
// A read changes presentation, never Core position/structure. Snapshot those
// facts as bytes: shared message objects may be mutated in place later. Body,
// names and covers are presentation, not grouping/order inputs. Compare the
// winning position separately: a clock tick alone is harmless, but it can
// select a different order key when two members disagree.
const readingFrames = new WeakMap();
function structural(value) {
  if (!value) return value;
  const { name, name_revision, cover, cover_revision, cover_read_seq, cover_refresh, cover_refresh_revision,
    cover_nature, ...facts } = value;
  return facts;
}
function placement(position) {
  if (!position) return position;
  const { at, has_other_messages, ...facts } = structural(position);
  return facts;
}
function readingPosition(stack) {
  const effective = placement(positionOf(stack));
  // A fetched head is added after sorting. Its newer observation must
  // not hide a change to the key that ordered the loaded members.
  // The original members include the author's now-hidden withdrawn asks.
  const source = stack.sourceStack ?? stack;
  if (!source.sourceHead || !source.replies.length) return JSON.stringify(effective);
  const [head, ...replies] = source.replies;
  return JSON.stringify([effective, placement(positionOf({ dossier: source.dossier, head, replies }))]);
}
function readingProjection(item) {
  const { unread, reactions, replied, awaiting_reply, body, acts, stack_position, ...other } = item;
  return JSON.stringify([other, structural(acts), placement(stack_position)]);
}
function readingMode(state) {
  return JSON.stringify([state.viewer, state.showCoordination, state.moreOpen,
    state.shelved, state.renaming]);
}
function rememberReadingFrame(list, messages, byId, state, options) {
  readingFrames.set(list, { entries: new Map(byId), options, only: state.only, mode: readingMode(state),
    shapes: new Map([...new Set([...byId.keys(), ...state.stacks.flatMap(stack => [stack.dossier,
      ...(stack.sourceStack ? [stack.sourceStack.head.id, ...stack.sourceStack.replies.map(item => item.id)] : [])])])]
      .filter(id => messages.get(id)).map(id => [id, readingProjection(messages.get(id))])),
    positions: new Map(state.stacks.map(stack => [stack.id, readingPosition(stack)])),
    levels: new Map(state.stacks.map(stack => [stack.id, levelOf(state, stack.id)])) });
}
function hasCardWriting(entry) {
  const card = cardIn(entry);
  return card?.getAttribute('data-card-reply') != null || card?.getAttribute('data-card-edit') != null;
}

function forgetClosedReplySources(state) {
  for (const id of state.replySources) if (!state.peeked.has(id)) state.replySources.delete(id);
  for (const id of state.pendingPeeks) if (!state.peeked.has(id)) state.pendingPeeks.delete(id);
}

// Repaint existing affected folders without gathering, sorting or reconciling
// the outer list. False asks the caller to use the ordinary arrangement owner.
// Preflight every affected folder before making any presentation change.
export function repaintStackReading(list, ids, messages, { center = null, prepareCenter = null, records = null, activateCenter = null } = {}) {
  const state = states.get(list), frame = readingFrames.get(list);
  if (!state || !frame || frame.only !== state.only || frame.mode !== readingMode(state)) return false;
  const index = drawnIndexes.get(state), affected = new Set();
  let departing = null;
  const destination = center ?? prepareCenter;
  if (destination) {
    const previous = index.get(state.singleDossierRoot)?.stack, next = index.get(destination)?.stack;
    if (!records || state.only || !previous || previous === next || next?.id !== destination || next.sourceStack ||
        state.below.has(destination) || state.coordination.has(destination) ||
        state.stacks.some(stack => stack.id !== destination && stack.dossier === destination) ||
        [state.apart, state.filled, state.waitingMembers].some(group =>
          [...group].some(id => messages.get(id)?.stack_position?.root_id === destination))) return false;
    const members = new Set([next.head.id, ...next.replies.map(item => item.id)]);
    const currentRoots = dossiersOf([...records.values()]);
    for (const [id, root] of currentRoots) if (root === destination && !members.has(id)) return false;
    departing = state.sections.get(previous.id);
    if (!departing?.hasAttribute('data-center-dossier')) return false;
  }
  for (const id of ids) {
    const found = index.get(id);
    if (found) affected.add(found.stack);
    else if (messages.has(id)) return false;
  }
  // The hold affects which replies a closed dossier shows. When it moves,
  // both ends must change together or drawn() can disagree with the DOM.
  const heldReply = destination ? state.heldReply : state.on?.heldReply?.();
  if (heldReply !== state.heldReply) {
    for (const id of [state.heldReply, heldReply]) {
      const stack = index.get(id)?.stack;
      if (stack && stack.head.id !== id) affected.add(stack);
    }
  }
  const ready = [];
  for (const stack of affected) {
    const section = state.sections.get(stack.id);
    if (!section?.isConnected || section.parentElement !== list || frame.levels.get(stack.id) !== levelOf(state, stack.id)) return false;
    if (prepareCenter) {
      const { cover, coverHistory, keepOpening } = parts.get(section);
      const runs = state.openRuns.get(stack.id);
      if (keepOpening || section.dataset.unframed === 'true' ||
          state.recordOpen.has(stack.id) || state.coverChangesOpen.has(stack.id) || coverHistory || state.renaming === stack.id ||
          state.earlier.has(stack.id) || runs?.loadingEarlier || state.exchangeViews.get(stack.id) ||
          cover?.isConnected && !section.contains(cover) || [...state.scrolled.keys()].some(box => section.contains(box))) return false;
    }
    const members = [stack.head, ...stack.replies].map(item => messages.get(item.id));
    const source = stack.sourceStack, references = [...new Set([stack.dossier,
      ...(source ? [source.head.id, ...source.replies.map(item => item.id)] : [])])];
    if (members.some(item => !item || frame.shapes.get(item.id) !== readingProjection(item)) ||
        references.some(id => frame.shapes.has(id) && (!messages.get(id) || frame.shapes.get(id) !== readingProjection(messages.get(id))))) return false;
    const byId = new Map();
    for (const item of members) {
      const entry = frame.entries.get(item.id);
      if (!entry?.isConnected || entry.closest('.reply-stack') !== section ||
          hasCardWriting(entry) !== state.writing.has(item.id)) return false;
      if (prepareCenter && (state.writing.has(item.id) || state.on?.writingSource?.(item.id) ||
          Object.hasOwn(entry.dataset, 'windowReference') || Object.hasOwn(entry.dataset, 'exchangePlaceholder'))) return false;
      byId.set(item.id, entry);
    }
    const next = { ...stack, head: members[0], replies: members.slice(1),
      ...(source ? { sourceStack: { ...source, head: messages.get(source.head.id), replies: source.replies.map(item => messages.get(item.id)) } } : {}) };
    if (frame.positions.get(stack.id) !== readingPosition(next)) return false;
    ready.push({ before: stack, stack: next, section, byId });
  }
  const { keep = () => false, unread = () => false, nameOf = id => id, colorOf = () => null, doc = list.ownerDocument } = frame.options;
  // Layout preparation reuses the connected cards but does not keep reading,
  // folding or grouping changes before the destination actually opens.
  const paintState = prepareCenter ? { ...state,
    on: { ...state.on, exchangeEntry: undefined, coverSlot: undefined },
    held: new Map(state.held), openRuns: new Map(), exchangeViews: new Map(state.exchangeViews),
    recordOpen: new Set(state.recordOpen), unreadKept: new Set(state.unreadKept), kept: new Set(state.kept),
    peeked: new Set(state.peeked), earlierRows: new Set(state.earlierRows), contextRows: new Set(state.contextRows),
    recordRows: new Set(state.recordRows), folded: new Set(state.folded),
  } : state;
  if (prepareCenter) {
    const runs = state.openRuns.get(prepareCenter);
    if (runs) paintState.openRuns.set(prepareCenter, { ...runs, kept: new Set(runs.kept),
      opened: new Set(runs.opened), shown: new Set(runs.shown) });
    drawnIndexes.set(paintState, index);
  } else forgetClosedReplySources(state);
  paintState.heldReply = heldReply;
  const focused = doc.activeElement;
  const active = list.contains(focused) && !departing?.contains(focused) ? focused : null, moved = [];
  const restoreFocus = keepArrangementFocus(doc, active);
  try {
  if (center) {
    state.singleDossierRoot = center;
    // The following full arrangement will capture the new presentation.
    readingFrames.delete(list);
  }
  for (const { before, stack, section, byId } of ready) {
    if (!prepareCenter) state.stacks[state.stacks.indexOf(before)] = stack;
    for (const item of [stack.head, ...stack.replies]) {
      if (!prepareCenter) index.set(item.id, { stack, item });
      paintState.earlierRows.delete(item.id); paintState.contextRows.delete(item.id); paintState.recordRows.delete(item.id);
      if (!paintState.writing.has(item.id) && rowFolded(item, { pins: paintState.messagePins, peeked: each => paintState.peeked.has(each.id) })) paintState.folded.add(item.id);
      else paintState.folded.delete(item.id);
    }
    paintStack(section, stack, byId, { state: paintState, messages, keep, unread, nameOf, colorOf, doc, moved, prepareCenter });
    const heads = stack.replies.length && !state.only;
    for (const [id, entry] of byId) {
      if (Object.hasOwn(entry.dataset, 'exchangePlaceholder')) continue;
      const item = messages.get(id);
      if (!heads || id !== stack.id) unhead(entry);
      paintFolded(entry, item, paintState.folded.has(id), { nameOf, doc, context: paintState.contextRows.has(id), record: paintState.recordRows.has(id) });
      paintEarlier(entry, item, paintState.earlierRows.has(id), { nameOf, doc });
      placeReplyMarker(entry);
      paintFoldHeader(entry, doc);
    }
    if (!destination) paintFoldedNames(list, messages, state, [section]);
  }
  if (center) {
    // Keep the departing layout in place while preparing the hidden
    // destination, then switch visibility in one write phase.
    departing.hidden = true;
    departing.removeAttribute('data-center-dossier');
    const section = state.sections.get(center);
    section.hidden = false;
    activateCenter?.(section);
    paintFoldedNames(list, messages, state, [section]);
  }
  if (!ready.length || prepareCenter) return true;
  if (!center) {
    const coordinationNews = state.stacks.some(stack => state.coordination.has(stack.id) && [stack.head, ...stack.replies].some(unread));
    state.on?.coordinationCount?.(state.coordination.size, coordinationNews);
    if (ready.some(({ stack }) => state.below.has(stack.id))) state.on?.archived?.(archiveRows(state));
  }
  const activeSection = center && state.sections.get(center);
  for (const [box, position] of state.scrolled) {
    if (!list.contains(box)) { state.scrolled.delete(box); continue; }
    if (!activeSection?.contains(box) && !moved.some(node => node.contains(box))) continue;
    box.scrollLeft = position.left; box.scrollTop = position.top; state.scrolled.delete(box);
  }
  state.on?.arranged?.(center ? state.sections.get(center) : null);
  return true;
  } finally { restoreFocus(); }
}

// Only open dossiers in this feed have a place to protect. Even when More
// shows an archived dossier, its next qualifying reply returns it at the top.
const canHoldReplyPlace = (state, view, stack) =>
  !state.apart.has(stack.id) && !state.below.has(stack.id) && !stack.archivedAtPaint && !view.hidden(stack);

// A live reply can change the order key before it is painted. Capture only
// the dossiers receiving those replies, while their old sections are in place.
export function holdVisibleReplyPlaces(list, arrivals, messages, entryFor, viewer, { includeOffscreen = false } = {}) {
  if (!arrivals?.size || list.hidden || list.inert) return;
  const state = stackState(list), roots = new Map();
  for (const id of arrivals) {
    const item = messages.get(id);
    if (item?.reply_to && item.author_id !== viewer) {
      const root = item.stack_position?.root_id ?? drawnIndexes.get(state)?.get(item.reply_to)?.stack.dossier;
      if (!root) continue;
      if (!roots.has(root)) roots.set(root, []);
      roots.get(root).push(id);
    }
  }
  if (!roots.size) return;
  const view = shownView(state), line = state.newLine;
  if (line?.dataset.line === 'new' && !line.inert && !state.replyLineHeld && replyPlaceVisible(list, line))
    state.replyLineHeld = line;
  for (const stack of state.stacks) {
    const root = stack.dossier;
    const replies = roots.get(root);
    if (!replies || !canHoldReplyPlace(state, view, stack)) continue;
    const hold = state.replyPlaces.get(root);
    if (hold) {
      for (const id of replies) hold.arrivals.add(id);
      continue;
    }
    if (!includeOffscreen && !replyPlaceVisible(list, state.sections.get(stack.id) ?? entryFor(stack.id))) continue;
    const position = positionOf(stack);
    state.replyPlaces.set(root, { orderKey: keyOf(stack), orderTie: stack.orderTie ?? stack.lifted,
      placeRevision: position?.place_revision ?? 0, asideRevision: position?.aside_revision ?? 0,
      arrivals: new Set(replies) });
  }
}

export function replyPlaceVisible(list, node) {
  if (!node || node.hidden || node.parentElement !== list) return false;
  const box = node.getBoundingClientRect(), { visualViewport, innerHeight } = list.ownerDocument.defaultView;
  const top = visualViewport?.offsetTop ?? 0;
  return box.height > 0 && box.bottom > top && box.top < top + (visualViewport?.height ?? innerHeight);
}

export function forgetSeenReplyOffers(list, ids) {
  const state = states.get(list);
  if (!state?.replyPlaces.size) return;
  const index = drawnIndexes.get(state);
  for (const id of ids) {
    const root = index.get(id)?.stack.dossier;
    state.replyPlaces.get(root)?.arrivals.delete(id);
  }
}

// Removing a hold only selects a new feed order. Core and the Dock keep
// reading the saved keys.
export function releaseReplyPlaces(list, { offscreen = false, offerAbove = null } = {}) {
  const state = stackState(list);
  const line = state.replyLineHeld;
  const releaseLine = Boolean(line && (!offscreen || !offerAbove && !replyPlaceVisible(list, line)));
  if (releaseLine) state.replyLineHeld = null;
  if (!state.replyPlaces.size) return releaseLine;
  if (!offscreen) { state.replyPlaces.clear(); return true; }
  const visible = new Set(state.stacks.filter(stack => state.replyPlaces.has(stack.dossier) &&
    !state.apart.has(stack.id) && replyPlaceVisible(list, state.sections.get(stack.id))).map(stack => stack.dossier));
  let released = releaseLine;
  for (const [root, hold] of state.replyPlaces) {
    if (visible.has(root)) continue;
    if (offerAbove) {
      if (hold.advances) for (const id of hold.arrivals) offerAbove(id);
      continue;
    }
    state.replyPlaces.delete(root);
    released = true;
  }
  return released;
}

function heldReplyOrder(state, stacks) {
  if (!state.replyPlaces.size) return stacks;
  // The previous paint owns the visibility flags. A fetched or changing
  // head can have a different ID from the newly gathered branch.
  const view = shownView(state), holds = state.replyPlaces, eligible = new Map(), retained = new Set();
  for (const stack of state.stacks) {
    const place = holds.get(stack.dossier);
    if (place && canHoldReplyPlace(state, view, stack)) eligible.set(stack.dossier, place);
  }
  const result = stacks.map(stack => {
    const place = eligible.get(stack.dossier);
    if (!place || state.apart.has(stack.id)) return stack;
    const position = positionOf(stack);
    if ((position?.place_revision ?? 0) !== place.placeRevision || (position?.aside_revision ?? 0) !== place.asideRevision) return stack;
    retained.add(stack.dossier);
    const key = keyOf(stack);
    place.advances = key > place.orderKey || key === place.orderKey && (stack.orderTie ?? stack.lifted) > place.orderTie;
    return { ...stack, orderKey: place.orderKey, orderTie: place.orderTie };
  });
  for (const root of holds.keys()) if (!retained.has(root)) holds.delete(root);
  return result;
}

export function arrangeStacks(list, messages, options = {}) {
  const { keep = () => false, unread = () => false, quiet = () => false, viewer = null, nameOf = id => id, colorOf = () => null, on = null, home = null, coordinationHost = null, doc = list.ownerDocument } = options;
  const state = stackState(list);
  forgetClosedReplySources(state);
  const noticePage = options.noticePage;
  Object.assign(state, { viewer, colorOf, actorName: options.actorName ?? nameOf, keepArchivedStarred: options.keepArchivedStarred,
    noticePage, noticeRoots: noticePage?.roots,
    headerUnread: options.headerUnread, singleDossierRoot: options.singleDossierRoot,
    again: on?.arrange ?? (() => arrangeStacks(list, messages, options)) });
  if (on) state.on = on;
  state.heldReply = state.on?.heldReply?.();
  const active = list.contains(doc.activeElement) ? doc.activeElement : null;
  const restoreFocus = keepArrangementFocus(doc, active);
  try {
  const byId = new Map(entries(list).map(entry => [entry.dataset.id, entry]));
  for (const entry of options.detachedEntries ?? []) byId.set(entry.dataset.id, entry);
  const admitted = [...byId.keys()].map(id => messages.get(id)).filter(Boolean);
  state.trashedRoots = trashedDossiers(admitted);
  state.trashed = new Set(admitted.filter(item => state.trashedRoots.has(item.stack_position?.root_id)).map(item => item.id));
  // New above stands for dossiers kept outside the header-visible feed.
  // Keep their cards connected, including replies whose root is still loading.
  // Their records remain in messages, with the same unread and order keys.
  const waiting = new Map();
  if (state.waiting.size) {
    const kept = new Set();
    for (const item of admitted) {
      const { id } = item, root = item.stack_position?.root_id ?? item.reply_to ?? id;
      if (state.trashed.has(id) || !state.waiting.has(root)) continue;
      const entry = byId.get(id);
      entry.hidden = true;
      waiting.set(id, entry); byId.delete(id);
      kept.add(root);
    }
    for (const root of state.waiting) if (!kept.has(root)) state.waiting.delete(root);
  }
  state.waitingMembers = new Set(waiting.keys());
  // Retain hidden entries so a restore can use the same cards and drafts.
  const trashed = [];
  for (const id of state.trashed) {
    trashed.push(byId.get(id)); byId.delete(id);
  }
  const loaded = admitted.filter(item => byId.has(item.id));
  // Keep structural entries connected for later arrangements, but outside
  // every visible stack and every folded/earlier row painter. No saved hide
  // choice: each arrangement derives it from the current withdrawal fact.
  const withdrawn = new Map();
  for (const item of loaded) if (ownWithdrawnQuestion(item, viewer)) {
    withdrawn.set(item.id, byId.get(item.id)); byId.delete(item.id);
  }
  state.sourceRoots ??= new Set();
  for (const item of loaded) if (item.dossierSource) state.sourceRoots.add(item.id);
  for (const id of state.sourceRoots) { state.filled.delete(id); state.revealedFilled.delete(id); state.apart.delete(id); }
  // A root already displayed as a source keeps the same loaded branch anchor
  // when More reaches it. Otherwise an earlier own branch could jump above
  // the formerly gathered head. The root's actual item now owns its bytes.
  // Stars never change this presentation-only boundary or the ordinary
  // filled/apart classification: neither act may rehead or reorder a dossier.
  const sourceRoots = state.sourceRoots;
  const descendants = loaded.filter(item => !sourceRoots.has(item.id));
  const dossiers = new Set(dossiersOf(descendants).values());
  const paged = loaded.filter(item => !sourceRoots.has(item.id) || !dossiers.has(item.id));
  fill(state, paged);
  // While the inline field holds a card, keep the dossier's edit positions
  // from the last paint. New words can still arrive under the field.
  const heldEdits = new Map();
  for (const stack of state.stacks) {
    const members = [stack.head, ...stack.replies];
    if (members.some(item => cardIn(byId.get(item.id))?.dataset?.cardEdit != null))
      for (const item of members) heldEdits.set(item.id, item.edit_placement);
  }
  const placed = heldEdits.size ? paged.map(item =>
    heldEdits.has(item.id) ? { ...item, edit_placement: heldEdits.get(item.id) } : item) : paged;
  // Cards loaded earlier as fragments still belong to the active dossier.
  const center = state.singleDossierRoot;
  const belongsToCenter = id => messages.get(id)?.stack_position?.root_id === center;
  const apart = center && state.apart.size ? new Set([...state.apart].filter(id => !belongsToCenter(id))) : state.apart;
  const filled = center && state.filled.size ? new Set([...state.filled].filter(id => !belongsToCenter(id))) : state.filled;
  const gathered = withDossierHeads(ordered(heldReplyOrder(state, gather(placed, { viewer, filled, apart }))), messages, { apart, sourceRoots });
  const stacks = visibleStacks(gathered, viewer);
  if (options.reading?.size) {
    const previous = drawnIndexes.get(state);
    for (const stack of stacks) {
      const seq = newestReply(stack), latest = stack.replies.find(reply => reply.seq === seq);
      if (!latest || previous.has(latest.id)) continue;
      for (const item of stack.replies) {
        if (latest.seq > item.seq && options.reading.has(item.id)) state.reading.add(item.id);
      }
    }
  }
  for (const [from, to] of reheaded(state.stacks, stacks)) rehead(state, from, to);
  state.stacks = stacks;
  // Hydrate the existing Core projection without performing an explicit gesture:
  // remote choices must not release writing/reading holds. An unchanged read
  // preserves a temporary link reveal; a new choice or canonical root replaces it.
  for (const stack of stacks) {
    const sent = state.sentRows.get(stack.id);
    if (sent && !stack.replies.some(item => item.id === sent)) state.sentRows.delete(stack.id);
    const position = positionOf(stack);
    // A link can reveal an archived dossier outside More. Remember its
    // boundary before a live read updates the messages' positions in place.
    stack.archivedAtPaint = Boolean(position?.below);
    if (!position || !('level_revision' in position)) continue;
    const next = { root: position.root_id, level: position.level, revision: position.level_revision,
      ...(position.view && { view: position.view }) };
    const before = state.savedLevels.get(stack.id);
    if (before && (before.root !== next.root || before.level !== next.level ||
        !next.view && before.revision !== next.revision)) {
      state.levels.delete(stack.id);
      state.sentRows.delete(stack.id);
    }
    state.savedLevels.set(stack.id, next);
  }
  // An open reply or edit holds its card on this page through a remote fold.
  state.writing = new Set(loaded.filter(item => hasCardWriting(byId.get(item.id))).map(item => item.id));
  const loadedStar = id => messages.has(id) || options.unsent?.(id);
  state.starred = starredDossiers(gathered, loadedStar);
  state.starredMembers = starredDossierMembers(gathered, loadedStar, state.starred);
  state.earlierRows = new Set(); state.contextRows = new Set(); state.recordRows = new Set();
  state.folded = new Set(loaded.filter(item => !state.writing.has(item.id) && rowFolded(item, { pins: state.messagePins, peeked: each => state.peeked.has(each.id) })).map(item => item.id));
  state.coordination = new Set(stacks.filter(stack => coordinationStack(stack, quiet)).map(stack => stack.id));
  list.dataset.showCoordination = String(state.showCoordination);
  const coordinationNews = stacks.some(stack => state.coordination.has(stack.id) && [stack.head, ...stack.replies].some(unread));
  state.on?.coordinationCount?.(state.coordination.size, coordinationNews);
  const top = [...waiting.values(), ...trashed, ...withdrawn.values()], archived = [], keptSections = new Set(), live = new Set(), moved = [], context = { state, messages, keep, unread, nameOf, colorOf, doc, moved, arrivals: options.arrivals };
  state.below = new Set();
  for (const stack of stacks) {
    const head = byId.get(stack.id);
    head.dataset.coordination = state.coordination.has(stack.id) ? 'agents' : '';
    // An agent coordination dossier moves below More like any other.
    const below = drawnBelow(stack, item => {
      const mark = state.here.get(item.id);
      // A reveal keeps its reading position when the last star is removed.
      // Adding a star to an ordinary archive reveal still makes it kept.
      if (mark && state.keepArchivedStarred && !mark.kept && !positionOf(stack)?.aside_done?.ask_id && archivedStarred(state, stack)) {
        state.here.delete(item.id);
        return null;
      }
      return mark?.pending ? placeOf(positionOf(stack)) : mark?.place ?? null;
    });
    if (below) state.below.add(stack.id);
    live.add(stack.id);
    if (!state.sections.has(stack.id)) state.sections.set(stack.id, makeStack(doc, stack.id));
    const section = state.sections.get(stack.id);
    paintStack(section, stack, byId, context);
    const revealed = coordinationRevealed(state, stack);
    parts.get(section).coordinationRevealed = revealed;
    section.dataset.coordinationRevealed = String(revealed);
    if (stack.dossier === center) top.push(section);
    else if (keptInOpenDossiers(state, stack)) keptSections.add(section);
    else if (below) archived.push(stack);
    else top.push(section);
  }
  const aside = archiveOrder(archived, stack => archivedStarred(state, stack)).map(stack => state.sections.get(stack.id));
  // More counts the dossiers it would show: with Show agent coordination off,
  // agent coordination put aside stays hidden below More too and is not counted.
  const shownAside = aside.filter(node => state.showCoordination || node.dataset.coordination !== 'agents').length;
  state.belowCount = shownAside;
  if (shownAside && !state.more) {
    state.more = element(doc, 'button', 'stack-more'); state.more.type = 'button';
    state.more.onclick = () => { state.on?.navigate?.(); state.moreOpen = !state.moreOpen; state.again(); state.on?.more?.(); };
  }
  // Where the feed is not drawn (app.mjs drawFeed), the composer at rest goes
  // to the page's end instead, as a dialog in a box not drawn shows nothing.
  if (options.pageEnd) top.push(options.pageEnd);
  const resting = home && !home.open && !list.hidden;
  if (resting) top.push(home);
  else if (home && !home.open && home.parentElement === list) list.parentElement.append(home);
  if (shownAside) {
    state.more.textContent = `Archived (${shownAside})`;
    state.more.setAttribute('aria-expanded', String(Boolean(state.moreOpen)));
  } else state.more?.remove();
  if (shownAside || coordinationHost && state.coordination.size) {
    state.controls ??= element(doc, 'div', 'stack-controls');
    if (shownAside) state.controls.append(state.more);
    if (coordinationHost) state.controls.append(coordinationHost);
    top.push(state.controls);
  } else state.controls?.remove();
  top.push(...aside, ...keptSections);
  const shownNotices = new Set();
  if (noticePage) {
    for (const stack of stacks) {
      const section = state.sections.get(stack.id);
      const visible = shownNotice(state, stack);
      section.toggleAttribute('data-notice-card', visible);
      if (visible) shownNotices.add(section);
    }
    const notices = [...shownNotices].sort((a, b) =>
      noticePage.roots.get(b.dataset.dossier) - noticePage.roots.get(a.dataset.dossier));
    if (noticePage.action?.root && !noticePage.busy)
      noticeRetry(noticePage, notices.some(section => section.dataset.dossier === noticePage.action.root));
    const detail = notices.length ? `${notices.length} ${notices.length === 1 ? 'post' : 'posts'} nobody has replied to` : 'No notices';
    if (noticePage.detail.textContent !== detail) noticePage.detail.textContent = detail;
    top.splice(0, top.length, noticePage.header, ...notices, ...top.filter(node => !shownNotices.has(node)));
  } else {
    for (const section of state.sections.values()) section.removeAttribute('data-notice-card');
  }
  // Entries the page has that Core's messages do not name stay where they are,
  // and so does anything else that is not a dossier, More or the composer at
  // rest (a line, or what holds the composer's place while it is up).
  reconcile(list, top, moved, node => (node === home ? resting : node.dataset.id ? messages.has(node.dataset.id) : !node.dataset.line && (node === noticePage?.header || node === options.pageEnd || node === state.controls || node === state.more || node.classList.contains('reply-stack'))));
  for (const [id, section] of state.sections) if (!live.has(id)) {
    clearFoldPicture(parts.get(section)?.lines.get('record')?.querySelector('.stack-record-preview'));
    section.remove();
    state.sections.delete(id);
  }
  // The archive shelf: the dossiers below More, in their order, for the right rail's foot; after reconcile, so the
  // sections it reads its replicas' look from are on the page.
  state.on?.archived?.(archiveRows(state));
  for (const entry of byId.values()) if (entry.parentElement === list) entry.hidden = false;
  // Only a stack's head carries its row: a message that headed one before a
  // join, or before its replies went, is a card again.
  const heads = new Set(stacks.filter(stack => stack.replies.length && !state.only).map(stack => stack.id));
  for (const [id, entry] of byId) if (!heads.has(id)) unhead(entry);
  // Every message the reader folded is its one-line row, in a stack or on its own, a stack's first message too.
  for (const [id, entry] of byId) if (messages.get(id) && !Object.hasOwn(entry.dataset, 'exchangePlaceholder')) paintFolded(entry, messages.get(id), state.folded.has(id), { nameOf, doc, context: state.contextRows.has(id), record: state.recordRows.has(id) });
  // An open dossier's earlier messages, once their row is opened, read as rows (item 476).
  for (const [id, entry] of byId) if (messages.get(id) && !Object.hasOwn(entry.dataset, 'exchangePlaceholder')) {
    paintEarlier(entry, messages.get(id), state.earlierRows.has(id), { nameOf, doc });
    placeReplyMarker(entry);
  }
  for (const entry of byId.values()) paintFoldHeader(entry, doc);
  // Every admitted entry now has a folder and its cover sheet. Clear any
  // pills left from the former standalone rendering, including apart cards.
  for (const [id, entry] of byId) paintCoverPills(cardIn(entry), null, { viewer, nameOf, topicId: messages.get(id)?.topic_id });
  // A star shows on its card wherever it is (stack-look.css).
  for (const [id, entry] of byId) { const starred = String(Boolean(messages.get(id)?.acts?.starred)); if (cardIn(entry).dataset.starred !== starred) cardIn(entry).dataset.starred = starred; }
  // What is hidden here is what shownView says is hidden: below a closed More,
  // unless Only new draws the New items there.
  const { asideShown } = shownView(state);
  for (const node of top) if (node !== state.controls && node !== home && node !== options.pageEnd) node.hidden =
    noticePage ? node !== noticePage.header && !shownNotices.has(node) :
      state.singleDossierRoot !== undefined && node.classList.contains('reply-stack') && !node.hasAttribute('data-center-dossier') ||
      withdrawn.has(node.dataset.id) || waiting.has(node.dataset.id) || state.trashed.has(node.dataset.id) || keptSections.has(node) || aside.includes(node) && !asideShown;
  // Detaching a card can reset its table or long-message scroll. Restore
  // only boxes known from their scroll events inside a node actually moved,
  // after every nested/outer move, without reading positions or descendants.
  // Consume the attempt even when a hidden box cannot take the write: only
  // a fresh scroll event may record another restore (item 896).
  for (const [box, { left, top }] of state.scrolled) {
    if (!list.contains(box)) { state.scrolled.delete(box); continue; }
    if (!moved.some(node => node.contains(box))) continue;
    box.scrollLeft = left; box.scrollTop = top;
    state.scrolled.delete(box);
  }
  state.on?.arranged?.();
  paintFoldedNames(list, messages, state);
  rememberReadingFrame(list, messages, byId, state, options);
  } finally { restoreFocus(); }
}
