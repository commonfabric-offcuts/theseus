import { isDismissOnlyMessage } from './question-state.mjs';
import { samePin } from './upload-state.mjs';
import { finishPaint, timingCall, timingFailure } from './action-timing.mjs';
import { touchSwipe, wheelSwipe } from './message-fold-swipe.mjs';
import { StarredFoldFeedback, starredFoldDrag } from './starred-fold-feedback.mjs';
import { checkedView } from './freshness.mjs';
import { dossierReplyMenuItem, stackMenuItems, STARRED_FOLD_REASON } from './stack-menu-items.mjs';
import { paintAwaiting } from './card-reading.mjs';
import { archiveReadConfirmed } from './archive-new.mjs';
import { answerFeedback } from './answer-feedback.mjs';
import { matchesDone, readDonePosition, restoreDone } from './mark-done.mjs';
import { unstarDossier } from './dossier-unstar.mjs';
import { readNamedMessagePages } from './named-message-reads.mjs';
import { openSplitSources } from './dossier-splits.mjs';
import { openDossierJoin } from './dossier-join.mjs';
// What a person does to reply stacks on a topic page or a Conversation
// (docs/reply-stacks.md), and the keys and menu items that do it: star a
// message, fold a message to one line and unfold it, rename a stack, move it,
// join it to its neighbour and split it back out, fold and open it, and put
// the last of those back with ⌘Z.
//
// A star, a folded message, a stack's place and a stack dealt with are the
// reader's own; a stack's short name and its joins are everyone's in the
// topic. Each is a new record about a message, a Core command fenced on the
// revision the page last read (aim_next/stacks.py); the page shows the act at
// once and sends the acts one after another, so a quick run of presses each
// sends the revision the one before it made. What Core holds stays the message's acts (topic-views.mjs);
// an act not yet answered is drawn over them until its answer lands, and the
// stacks are drawn again whenever an answer changes what they show. Explicit
// dossier levels and individual message folds are separate personal Core acts.
import { cardIn } from './fold.mjs';
import { arrangeStacks, entries, entryOf, stackOf, stackState, setLevel, levelOf, reveal, foldedClick, foldableClosedReply, hasDossierRecord, renameInput, shownSelected, shownStacks, unkeep, shownView, drawn, prepareChatBubbleFold, repaintStackReading, paintRecordEmoji, toggleDossierArchive, dossierHandle, staysOpenAfterSend } from './reply-stacks.mjs';
import { moveOf, keyOf, joinShown, joinOf, foldStep, laterActs, positionOf, placeOf, sideOf, headOf, stackCover, stackName, dossierOf, laterPosition, compareDossierMembers } from './stack-order.mjs';
import { archiveDossierKey, keyAction, pageItself, writing } from './pane-keys.mjs';
import { feedKey, panes } from './panes.mjs';
import { dossierPreview } from './message-preview.mjs';
import { messagePreview } from './message-preview.mjs';
import { revealSelection } from './reveal.mjs';
import { mayThumb, thumbed, currentThumbs, paintThumbPending, ungivenThumb } from './reactions.mjs';
import { contact, heard, notTaken, NOT_TAKEN } from './api.mjs';
import { CoordinationChoice } from './coordination-choice.mjs';
import { firstCoverMenuItem } from './cover-refresh.mjs';
import { foldInMotion, stopFoldTranslation, closeUp, quietDossierMotion, fadeQuietReturn } from './fold-motion.mjs';
import { ArchiveShelf } from './archive-shelf.mjs';
import { TRASH_PAGE_SIZE } from './archive-trash.mjs';
import { confirmTagPage } from './dossier-tag-panel.mjs';
import { feedDossierSwipe } from './feed-dossier-swipe.mjs';
import { oneDossierSwipe } from './one-dossier-swipe.mjs';
import { afterPaint, holdAfterPaint } from './after-paint.mjs';
import { showDossierUndo } from './dossier-undo-notice.mjs';

// The line a card is pressed by and read from: its title bar on a dossier's
// first message, else who wrote it, else its folded or earlier row.
const LINES = [':scope > .stack-head', ':scope > .message-author', ':scope > .message-folded', ':scope > .message-earlier'];
const lineOf = card => LINES.map(selector => card?.querySelector(selector)).find(line => line?.getClientRects().length) ?? card;
const NOTE_FOLD = 'Fold saved; your private note keeps this message whole';
function canRetainFold(feed, id, closingEmptyReply = false) {
  return !feed.floatingEntry?.(id)?.isConnected && foldableClosedReply(feed.list, id, { closingEmptyReply });
}
const FIELD = { 'stack.level': 'level', 'stack.aside': 'aside', 'stack.trash': 'trash', 'stack.tag': 'tag', 'message.star': 'star', 'message.deal': 'deal', 'message.fold': 'fold', 'message.fold_through': 'fold', 'stack.place': 'place', 'stack.name': 'name', 'stack.join': 'join' };
// Feed and rail commands share the same revision fence and envelope.
export function stackActEnvelope({ instanceId, authority, kind, item, args, placeRevision, operationId = crypto.randomUUID() }) {
  const field = FIELD[kind];
  if (!field) throw Error('That message action is not available.');
  const { authority_id, authority_epoch } = authority;
  return { v: 1, instance_id: instanceId, operation_id: operationId, kind, target: { message_id: item.id },
    expected: { [`${field}_revision`]: item.acts?.[`${field}_revision`] ?? 0,
      ...(placeRevision !== undefined && { place_revision: placeRevision }), authority: { authority_id, authority_epoch } }, args };
}
// One Unstar may remove several member stars. Include the named reads and
// every write in one sample. An early member cannot confirm the gesture.
async function timeDossierUnstar(feed, source, anchor, current, remove) {
  const timing = timingCall(feed, 'beginTiming', 'star');
  if (!timing) return remove(null);
  const group = { timing, saved: new Map() }, authority = feed.authority();
  const root = source.id, targets = source.stack_position?.starred ?? [];
  const observe = () => {
    const entry = feed.cardEntryFor(anchor), section = entry?.closest?.('.reply-stack');
    const header = section?.querySelector('.stack-star');
    const settled = [...group.saved].every(([id, revision]) => {
      const member = feed.messages().get(id) ?? feed.standIns.get(id);
      return !feed.pending.get(id)?.some(mark => 'starred' in mark) &&
        (!member || member.acts.star_revision === revision && member.acts.starred === false);
    });
    if (group.saved.size && settled && current() && !feed.gone && samePin(authority, feed.authority()) &&
        entry?.dataset.id === anchor && section?.dataset.stack === root && header?.isConnected &&
        header.dataset.starred === 'false' && !feed.state.starredMembers?.get(root)?.ids.length)
      finishPaint(timing, 'star_confirmed_dom');
    else timingCall(timing, 'finish', 'incomplete', 'retired');
  };
  const afterDraw = () => feed.press.after(observe, () => timingCall(observe, 'call'));
  let result;
  try { result = await remove(group); }
  catch (error) {
    // An off-page member can commit before its positions read fails. Only
    // a receipt for every target lets the header confirm the whole removal.
    if (error instanceof ActFailure || !group.saved.size)
      timingCall(timing, 'finish', 'failed', error instanceof ActFailure ? timingFailure(notTaken(error).kind) : 'unknown');
    else if (targets.every(id => group.saved.has(id))) afterDraw();
    else timingCall(timing, 'finish', 'incomplete', 'retired');
    throw error;
  }
  afterDraw();
  return result;
}

// Timing is observational. It cannot authorize a write or replace an act's
// existing refusal and reconciliation paths.
export function savedStar(request, receipt) {
  const result = receipt?.result;
  return receipt?.recorded === true && receipt.status === 'committed' && receipt.kind === 'message.star' &&
    receipt.instance_id === request.instance_id && receipt.operation_id === request.operation_id &&
    result?.message_id === request.target.message_id && result.starred === request.args.starred &&
    typeof result.changed === 'boolean' && Number.isSafeInteger(result.star_revision) &&
    result.star_revision === request.expected.star_revision + Number(result.changed);
}
const FEED_ACTIONS = ['move-up', 'move-down', 'open', 'right', 'left', 'join-up', 'join-down', 'undo', 'fold-message'];

// Whether a touch began on something between it and the list that scrolls
// sideways (a wide table, a block of code): a sideways drag there scrolls it.
// A long message scrolling up and down in its card is not (item 381), nor is
// a box a rounding pixel or two wider than it shows.
const SIDEWAYS_SLACK = 2;
export function scrollsSideways(target, list) {
  for (let at = target; at && at !== list; at = at.parentElement) {
    if (at.scrollWidth - at.clientWidth > SIDEWAYS_SLACK && /^(auto|scroll)$/.test(at.ownerDocument.defaultView.getComputedStyle(at).overflowX)) return true;
  }
  return false;
}

// Whether a swipe that went across (its summed deltaX) folds the message, or
// unfolds it. With macOS's natural scrolling, the default, fingers moving
// right scroll the content left, a negative deltaX: swiped right folds, as a
// finger's swipe right does on a phone. With natural scrolling off the two
// ways change places.
const swipeFolds = across => across < 0;

// The acts a commit's result says, as the message's acts read.
function learned(kind, result, viewer, now) {
  const field = FIELD[kind], revision = { [`${field}_revision`]: result[`${field}_revision`] };
  // A reader's Mark done receipt can retain the original archive request for
  // Undo. Only the restored archive inherits that credit. Agent Done arrives
  // through the reader's acts or positions, never as a stack.aside command.
  if (kind === 'stack.aside') return { aside: result.through, ...(result.until_ms && { aside_until_ms: result.until_ms }), ...(result.keep && { aside_keep: true }),
    ...(result.done && { aside_done: result.done }), ...(result.request && !result.done && { archived_by: result.request.agent_id }), ...revision };
  if (kind === 'stack.trash') return { trashed: result.trashed, ...revision };
  if (kind === 'message.star') return { starred: result.starred, ...revision };
  if (kind === 'message.deal') return { dealt: result.dealt, ...revision };
  if (kind === 'message.fold' || kind === 'message.fold_through') return { folded: result.folded, ...revision };
  if (kind === 'stack.level') return { level: result.level, ...('view' in result && { view: result.view }), ...revision };
  if (kind === 'stack.place') return { placed: result.key, ...revision };
  if (kind === 'stack.name') return { name: result.name ? { text: result.name, by: viewer, at_ms: now } : null, ...revision };
  return { joined: result.into ? { into: result.into, by: viewer, at_ms: now } : null, ...revision };
}
// An act's words in a notice, with the card it names: "folding “The latest
// reply…”". The card is named by its one line (messagePreview), cut short to fit
// the rail.
const CARD_WORDS = 40;
const DOING = {
  'stack.level': args => args.view ? 'switching the view of' : args.level === null ? 'restoring the default view of' : args.level === 'open' ? 'opening' : 'collapsing',
  'stack.aside': args => args.through === null ? 'bringing back' : args.keep ? 'docking' : args.done ? 'marking done' : 'archiving',
  'stack.trash': args => args.trashed ? 'moving to Trash' : 'moving out of Trash',
  'stack.tag': args => args.applied ? `adding “${args.name}” to` : `removing “${args.name}” from`,
  'message.star': args => args.starred ? 'starring' : 'unstarring',
  'message.deal': () => 'marking as dealt with',
  'message.fold': args => args.folded ? 'folding' : 'unfolding',
  // Option's fold (item 472): the message and every one before it in its dossier.
  'message.fold_through': () => 'folding every message up to',
  'stack.place': args => args.key === null ? 'resetting the position of' : 'moving',
  'stack.name': args => args.name ? 'renaming' : 'naming by its first line',
  'stack.join': args => args.into ? 'joining' : 'splitting out',
  'message.thumb': args => args.thumbed ? 'the thumbs-up on' : 'taking back the thumbs-up on',
  'message.answer': args => args.answer === 'yes' ? 'answering Go ahead to' : 'answering Don’t to',
  'message.mark': args => args.marked ? 'marking unread' : 'marking read',
};
function doing(kind, item, args, name = null) {
  // Splitting removes this message from its containing dossier; that
  // dossier's name still belongs to the messages which stay there.
  const line = kind === 'stack.join' && args.into === null ? dossierPreview(item) : name ?? dossierPreview(item);
  const short = line.length > CARD_WORDS ? `${line.slice(0, CARD_WORDS - 1).trimEnd()}…` : line;
  return `${DOING[kind](args)} ${!short ? 'a message' : short.startsWith('“') ? short : `“${short}”`}`;
}
const upper = words => words[0].toUpperCase() + words.slice(1);
// The page's own acts, made for the person rather than by them (a stack dealt
// with as their reply arrives): settled as every act is, without a word.
const QUIET = new Set(['message.deal']);
// An act that did not commit: the attempt's own failure (error) when Core sent
// no receipt, else Core's receipt.
class ActFailure extends Error {
  constructor(envelope, { error = null, receipt = null }) {
    super('An act did not commit.', { cause: error ?? receipt });
    Object.assign(this, { envelope, error, receipt });
  }
}
// Why an act is not settled, so it is kept and sent again as it was made, under
// its own operation, once Theseus has answered since: no word on whether Core
// recorded it (api.mjs notTaken: unreached or unconfirmed), or an answer that
// Core took nothing yet (a busy lane, a session the server refused as a
// restarted one does, a receipt to try again). Core answers the same operation
// with what it recorded, or records it then (aim_next/store.py, its
// operations). Null for an answer that settles it: a refusal, said as one.
function waiting(failure) {
  const { kind } = notTaken(failure);
  return kind in WAITING ? kind : null;
}
const WAITING = {
  unreached: what => `Not known yet whether ${what} was saved: the connection was interrupted. The page asks Theseus again.`,
  unconfirmed: what => `Not known yet whether ${what} was saved: Theseus could not confirm it. The page asks again.`,
  busy: what => `${upper(what)} is not saved yet: Theseus was busy. The page sends it again.`,
  restarted: what => `${upper(what)} is not saved yet: Theseus restarted. The page sends it again.`,
};
// An answer that settles an act, in words of the act's own (notTaken's kind and
// why): what Core holds stands, and the card shows it. again: what the person
// does to make it once more, for an act the page does not send again itself.
function notSaved(what, { kind, why }, again = '') {
  if (kind === 'refused') return `${upper(what)} was not saved${why ? `: ${why}` : ''}. The card shows what Theseus holds.`;
  if (kind === 'conflict') return `${upper(what)} was not saved: ${NOT_TAKEN.conflict}. The card shows what Theseus holds.`;
  if (kind === 'unconfirmed') return `Not known whether ${what} was saved: ${NOT_TAKEN.unconfirmed}. ${again}`;
  return `${upper(what)} was not saved: ${NOT_TAKEN[kind]}. ${again}`;
}
// What the person does to make once more a card command the page does not send again itself.
const AGAIN = { 'message.thumb': 'Press again: Core keeps one of each.', 'message.answer': 'Press again: Core keeps one of each.', 'message.mark': 'Choose it again to send the same request.' };
// What an act shows at once, before Core answers.
function shownAct(kind, args, viewer, now) {
  if (kind === 'stack.level') return { ...args };
  if (kind === 'stack.trash') return { trashed: args.trashed };
  if (kind === 'stack.aside') return { aside: args.through, aside_until_ms: undefined, archived_by: undefined, aside_keep: args.keep === true, aside_done: args.done ? { manual: true } : null,
    ...(typeof args.key === 'number' ? { order_key: args.key } : {}) };
  if (kind === 'message.star') return { starred: args.starred };
  if (kind === 'message.deal') return { dealt: args.dealt };
  if (kind === 'message.fold') return { folded: args.folded };
  if (kind === 'message.fold_through') return {};
  if (kind === 'stack.place') return { placed: args.key };
  if (kind === 'stack.name') return { name: args.name ? { text: args.name, by: viewer, at_ms: now } : null };
  return { joined: args.into ? { into: args.into, by: viewer, at_ms: now } : null };
}

export class StackFeed {
  // list: #messages. messages(): the loaded messages by id. keep, unread,
  // nameOf: as arrangeStacks takes them. send(envelope): Core's command.
  // reread(): reads the acts again from Core, after a refusal. starsChanged():
  // the reader's stars moved (the right rail's Starred). status(words): says
  // what became of an act; line(): the element it says it in.
  // hold(paint, act?): repaints keeping the page where the person is; act
  // names the card before its callback changes anything ({id, anchor}). press: the
  // press held down on the page (press-hold.mjs).
  // navigate(): materialize waiting arrivals at the put-aside More destination.
  // Card acts (including star/menu) never invoke it.
  // thumb(item, on): the message's thumbs-up, as its bar's 👍 gives it (a folded row's 👍).
  // redrawn(): the stacks were drawn again, so what else shows a message's acts (the Reader's star) follows.
  // home: the page's New message composer at rest, drawn just above More (arrangeStacks); put back after
  // being up over the page, it goes to that place at once.
  // reply(id, card): the Reader on a message, the cursor in the reply (a title bar's Reply). menu(item, anchor):
  // the menu a right-click on a message opens, from anchor (a title bar's ⋯). colorOf: as arrangeStacks takes it.
  constructor({ list, messages, viewer, instanceId, authority, send, beginTiming, keep, unread, headerUnread, nameOf, actorName = nameOf, quiet = () => false, filterHost = null, reread = () => {}, starsChanged = () => {}, previewStar = null, status = () => {}, line = () => null,
    newest = () => {}, refreshPositions = async () => {}, acted = () => {}, moreChanged = () => {}, arranged = () => {}, hold = paint => paint(), navigate = () => {}, press, thumb = null, redrawn = () => {}, home = null, reply = () => {}, replyToDossier = null, canReplyToDossier = () => true, menu = () => {},
    earlierReplies = null, chatCount = () => 7, readCoverRevisions = null, readCoverRevision = null, archiveCounts = null, pageEnd = null, colorOf = () => null, landReply = () => {}, readNamed = null, archiveTopic = null, landArchive = () => {}, tagArchived = null,
    captureArchive = () => null, captureEmptyReply = null, closeReplyToFold = null, clock = () => Date.now(), thumbPending = () => null,
    keepArchivedStarred = false, dockShortcuts = false, unsent = () => false, dossierNotice = null, doneFiling = null, archiveFiling = null,
    focusOpenHeading = null, foldArchive = null, keptDossierRow = null, keptSwipeArrival = null, currentDossier = null, tagSwitches = null, exchangeHref = null, continueExchange = null, exchangeEntry = null, pendingEdit = null, editPreview = null, showPendingCard = null,
    openCover = null, coverSlot = null, floatingEntry = null, readerStar = null, dossierCount = null,
    writingSource = null, heldReply = null, landStar = () => {}, starReadCurrent = () => () => true, doc = document }) {
    Object.assign(this, { list, messages, viewer, instanceId, authority, commandOf: send, beginTiming, keep, unread, headerUnread, nameOf, quiet, filterHost, reread, starsChanged, previewStar, status, line, newest, refreshPositions, acted, moreChanged, arranged, hold, navigate, press, thumb, redrawn, home, reply, menu, earlierReplies, chatCount, archiveCounts, pageEnd, colorOf, landReply, captureArchive, captureEmptyReply, closeReplyToFold, clock, doc });
    this.actorName = actorName;
    this.replyToDossier = replyToDossier;
    this.canReplyToDossier = canReplyToDossier;
    this.floatingEntry = floatingEntry;
    this.readerStar = readerStar;
    this.dossierCount = dossierCount;
    this.keepArchivedStarred = keepArchivedStarred;
    this.dockShortcuts = dockShortcuts;
    this.unsent = unsent;
    this.dossierNotice = dossierNotice;
    this.doneFiling = doneFiling;
    this.archiveFiling = archiveFiling;
    this.pendingEdit = pendingEdit;
    this.editPreview = editPreview;
    this.showPendingCard = showPendingCard;
    this.focusOpenHeading = focusOpenHeading;
    this.foldArchive = foldArchive;
    this.keptDossierRow = keptDossierRow;
    this.keptSwipeArrival = keptSwipeArrival;
    this.currentDossier = currentDossier;
    this.exchangeHref = exchangeHref;
    this.continueExchange = continueExchange;
    this.exchangeEntry = exchangeEntry;
    this.openCover = openCover;
    this.coverSlot = coverSlot;
    this.writingSource = writingSource;
    this.heldReply = heldReply;
    this.landStar = landStar;
    this.starReadCurrent = starReadCurrent;
    this.lastStar = new Map();
    this.archiveReads = new Map();
    this.starredFoldFeedback = new StarredFoldFeedback(doc);
    this.thumbPending = thumbPending;
    this.readNamed = readNamed; this.readCoverRevisions = readCoverRevisions; this.readCoverRevision = readCoverRevision;
    this.archiveTopic = archiveTopic; this.landArchive = landArchive;
    this.tagArchived = tagArchived;
    this.tagSwitches = tagSwitches;
    this.archiveAvailable = true; this.headerStars = new Set();
    this.coordinationChoice = new CoordinationChoice({ instanceId, viewer, view: doc.defaultView ?? globalThis.window });
    this.state.showCoordination = this.coordinationChoice.on;
    home?.addEventListener('close', () => this.arrange());
    this.undos = []; this.chain = Promise.resolve(); this.newestSeen = null;
    // A stand-in for each message the page has not loaded that an act is on (a
    // dossier's root, a message Option's fold folded), kept so each act on it
    // learns the revision the act before it left, as a loaded message does.
    this.standIns = new Map();
    // The acts shown and not yet answered, by message, in the order made; and
    // the acts each message was last drawn with; and when each act shown was
    // made, as a count of the acts made, across messages (shownPlaces).
    this.pending = new Map(); this.drawn = new Map(); this.made = new WeakMap(); this.makes = 0;
    // The acts not settled, by operation, each kept with its exact request
    // until Core answers it (waiting); and what the page says of each act not
    // settled or refused, by operation (or, for a card command it does not
    // send again, by command and message), in the order said.
    this.doubts = new Map(); this.notices = new Map(); this.noticeShown = ''; this.unheard = null;
    // How many reads of what shows the cards have begun, and answers said, in the order they were (answered, reading).
    this.reads = 0;
    this.listen();
    this.said = doc.createElement('div');
    this.said.className = 'sr-only'; this.said.setAttribute('aria-live', 'polite'); this.said.id = 'stack-said';
    doc.body.append(this.said);
    // Take a stack step before the document's pane navigation sees the key.
    // At either end the event bubbles untouched, so the next press leaves.
    list.addEventListener('keydown', event => this.key(event));
    // A message swiped to the right on a phone folds to its row, and its row
    // swiped to the left unfolds it; a drag on something that scrolls
    // sideways scrolls it instead. Native selection handles keep their drag.
    this.cancelSwipe = touchSwipe(list, target => {
      if (scrollsSideways(target, list)) return null;
      if (this.noticePage) return this.noticeSwipe(target);
      if (this.singleDossierWorkflow?.view.enabled) return this.singleDossierSwipe(target);
      const gesture = this.gestureTarget(target);
      if (!gesture && target?.closest?.('.reply-stack')) return null;
      const title = dossierHandle(gesture?.found.section);
      if (title?.contains(target) && !title.matches('.fold-line')) {
        const control = target.closest('a,button,input,textarea,select,[contenteditable],[role=button]');
        if (control && title.contains(control) && !control.matches('.stack-name')) return null;
        if (!gesture?.whole) return null;
      }
      if ((gesture?.whole && !positionOf(gesture.found.stack)?.below) || this.starredDossierSwipe(gesture))
        return this.prepareDossierSwipe(gesture);
      const act = (across, option) => this.feedSwipe(target, gesture, across > 0, option);
      act.drag = this.starredDragAt(target);
      return act;
    }, undefined, { unfold: (target, fold) => this.unfoldSwipe(target, fold) });
    // Two fingers across a laptop's trackpad do the same. Not passive: while a
    // swipe over a message goes across, the page keeps it from the browser,
    // which would otherwise go back or forward a page.
    list.addEventListener('wheel', event => this.wheeled(event), { passive: false });
  }
  get state() { return stackState(this.list); }
  // A star/menu action owns the hold before any optimistic change, and
  // includes synchronous focus transfers. Nested arrange calls use that hold.
  cardAct(id, act, anchor = null, { folding = false, stableRows = false } = {}) {
    if (this.acting) return act();
    this.acting = true;
    try { return this.hold(act, { id, anchor, folding }, { stableRows }); }
    finally { this.acting = false; }
  }
  // A message's acts as the page shows them: what Core holds, with each act
  // not yet answered over it. known: the message when the page has not loaded it.
  actsOf(id, known = null) {
    let acts = ((this.arrangeMessages ?? this.messages()).get(id) ?? known)?.acts ?? {};
    for (const { stack_position, ...shown } of this.pending.get(id) ?? []) acts = { ...acts, ...shown };
    return acts;
  }
  // The loaded messages as the stacks draw them, each with its acts as shown.
  shownMessages() {
    const messages = this.arrangeMessages ?? this.messages();
    return { has: id => messages.has(id), get: id => {
      const item = messages.get(id);
      if (!item) return item;
      const acts = this.actsOf(id);
      this.drawn.set(id, JSON.stringify(acts));
      // Where a join of its dossier is not yet answered, the message shows where that act puts it (join).
      let stack_position = item.stack_position;
      for (const mark of this.pending.get(id) ?? []) if ('stack_position' in mark) stack_position = mark.stack_position;
      // A committed root act can precede its positions read. Keep its newer
      // revision, including when the first message is outside the loaded page.
      const root = stack_position?.root_id, known = messages.get(root) ?? this.standIns.get(root);
      if (known && (known.acts?.level_revision ?? -1) > (stack_position?.level_revision ?? -1)) {
        stack_position = { ...stack_position, level: known.acts.level, level_revision: known.acts.level_revision,
          ...(known.acts.view && { view: known.acts.view }) };
      }
      if (known && (known.acts?.trash_revision ?? -1) > (stack_position?.trash_revision ?? -1)) {
        stack_position = { ...stack_position, trashed: known.acts.trashed, trash_revision: known.acts.trash_revision };
      }
      stack_position = this.railPosition(stack_position);
      // A recorded return is already above the shelf, even if refreshing
      // positions failed. Don't offer Bring back again on the reopened card.
      if (known?.acts?.aside === null && known.acts.aside_revision > stack_position?.aside_revision) {
        stack_position = { ...stack_position, below: false, through: null, aside_revision: known.acts.aside_revision,
          aside_keep: false, aside_until_ms: undefined, aside_done: undefined, archived_by: undefined };
      }
      for (const pending of this.pending.get(root) ?? []) {
        if ('level' in pending) stack_position = { ...stack_position, level: pending.level };
        if (pending.view) stack_position = { ...stack_position, view: pending.view };
        if ('aside' in pending) stack_position = { ...stack_position, through: pending.aside, below: pending.aside !== null, aside_keep: pending.aside_keep, aside_until_ms: pending.aside_until_ms,
          archived_by: undefined, aside_done: pending.aside_done, ...('order_key' in stack_position && pending.aside === null ? { order_key: pending.order_key ?? Math.min(0, ...this.state.stacks.map(keyOf)) - 1 } : {}) };
        if ('name' in pending) stack_position = { ...stack_position, name: pending.name };
        if ('placed' in pending) stack_position = { ...stack_position, placed: pending.placed,
          ...('order_key' in stack_position ? { order_key: pending.placed ?? stack_position.order_entry_key } : {}) };
      }
      // A live read can see the atomic archive before the choice receipt
      // paints its answer. Keep that dossier in view for the saved feedback.
      const done = stack_position?.below && stack_position.aside_done;
      const ask = done && messages.get(done.ask_id);
      const feedback = ask && answerFeedback(this.doc, done.ask_id, this.viewer, ask.revision ?? 1);
      if (feedback?.phase === 'sending' || feedback?.showingSaved && feedback.replyId === done.reply_id) {
        stack_position = { ...stack_position, showingDoneAnswer: true };
      }
      const places = stack_position?.places && this.shownPlaces(stack_position, messages);
      if (places && places !== stack_position.places) stack_position = { ...stack_position, places };
      // A join or split not yet answered: the positions Core sent name the dossier it left (stack-order.mjs, positionOf).
      const moving = (this.pending.get(id) ?? []).some(mark => 'joined' in mark);
      return this.pending.has(id) || stack_position !== item.stack_position ? { ...item, acts, stack_position, ...(moving ? { moving } : {}) } : item;
    } };
  }
  forgetMessages(retained) {
    for (const id of this.drawn.keys()) if (!retained.has(id)) this.drawn.delete(id);
    for (const id of this.standIns.keys()) if (!retained.has(id) && !this.pending.has(id)) this.standIns.delete(id);
  }
  // The places on a dossier's other messages (its position's places, stack-order.mjs heldPlace) as the page holds
  // them. A place act not yet answered on any message of the dossier is the one set last, the last made first, listed
  // or not: the positions read after Let new replies move it list none of the places its ⌘Z puts back, and each shows
  // at once, as one on a stack's head did before item 550. Another listed shows as the page holds its message at that
  // place's revision or later, an act answered before the positions are read again. The list Core sent where nothing
  // differs.
  shownPlaces(position, messages) {
    const root = position.root_id, known = id => messages.get(id) ?? this.standIns.get(id);
    const making = [...this.pending].flatMap(([id, marks]) => {
      const mark = marks.findLast(each => 'placed' in each), item = known(id);
      return id !== root && mark && (item?.stack_position?.root_id ?? item?.dossier) === root ? [{ id, order: this.made.get(mark) }] : [];
    }).sort((a, b) => b.order - a.order);
    const listed = position.places.filter(each => !making.some(({ id }) => id === each.message_id)).map(each => {
      const acts = known(each.message_id) && this.actsOf(each.message_id, known(each.message_id));
      return acts && (acts.place_revision ?? 0) >= each.place_revision && acts.placed !== each.placed ? { ...each, placed: acts.placed ?? null } : each;
    });
    if (!making.length && listed.every((each, index) => each === position.places[index])) return position.places;
    const latest = position.places.reduce((most, each) => Math.max(most, each.at_ms), 0);
    return [...making.map(({ id }, index) => {
      const acts = this.actsOf(id, known(id));
      return { message_id: id, placed: acts.placed ?? null, place_revision: acts.place_revision ?? 0, at_ms: latest + making.length - index };
    }), ...listed];
  }
  arrange(reading, quietMotion, firstEntries, { keepAnchor = true } = {}) {
    const arrivals = this.arrivalIds;
    this.arrivalIds = null;
    const before = this.arrangeMessages;
    this.arrangeMessages = this.messages();
    try {
      const paint = () => this.paintArrangement(reading, firstEntries, arrivals, keepAnchor);
      const detected = keepAnchor ? this.quietDossierChanges() : null;
      const motion = quietMotion ?? detected;
      return motion ? quietDossierMotion(this.list, paint, motion) : paint();
    } finally { this.arrangeMessages = before; }
  }

  quietDossierChanges() {
    if (!this.keepArchivedStarred) return;
    const previous = this.hiddenDossiers;
    const positions = new Map();
    for (const { stack_position: position } of this.arrangeMessages.values()) {
      if (!position) continue;
      const root = position.root_id;
      positions.set(root, laterPosition(positions.get(root), position));
    }
    const hidden = this.hiddenDossiers = new Set();
    const leaving = [], returning = [];
    for (const [root, saved] of positions) {
      const position = this.railPosition(saved);
      const kept = position.aside_keep === true && position.below;
      if (kept) hidden.add(root);
      if (!previous || position !== saved) continue;
      if (kept && !previous.has(root)) leaving.push(root);
      // A newer visible reply can bring back a dossier the feed never loaded.
      // Core keeps its previous hide on the position after the reply lifts it.
      const returnedByReply = position.aside_keep === true && this.newestSeen !== null &&
        position.at.messages > this.newestSeen;
      if (!position.below && (previous.has(root) || returnedByReply)) returning.push(root);
    }
    if (leaving.length || returning.length) return { leaving, returning, didReturn: (section, root) => {
      this.quietReturnFades ??= new WeakMap();
      this.quietReturnFades.set(section, positions.get(root).aside_revision);
    } };
  }

  fadeLandedQuietDossier(section, asideRevision) {
    // A hidden row can load its dossier for the first time, or scroll it into
    // view after arrangement. Only fade here if that arrangement did not.
    if (this.quietReturnFades?.get(section) !== asideRevision) fadeQuietReturn(section);
  }

  // Only the synchronous pass shares this map. Nested passes take their own,
  // and deferred gestures use the ordinary current provider after it returns.
  paintArrangement(reading, firstEntries, arrivals, keepAnchor = true) {
    const messages = this.arrangeMessages ?? this.messages();
    const arrangement = this.arrangement = {};
    this.centerFramePending = null;
    const active = this.doc.activeElement;
    const keyboardFocus = active?.matches?.(':focus-visible');
    const focusedEntry = this.list.contains(active) && (entryOf(this.list, active) ??
      this.entryFor(active?.closest?.('.reply-stack')?.dataset.stack));
    const previousStacks = this.state.stacks;
    const focusedStack = focusedEntry && this.focusOpenHeading ? this.stackFor(focusedEntry.dataset.id) : null;
    const workflow = this.singleDossierWorkflow;
    const outgoing = workflow?.promotingArchive;
    const preview = outgoing ? this.singleDossierRoot : workflow?.pendingPreview;
    // Only the initial selection skips the anchor. A slow clear can still
    // own pendingPreview when the full arrangement runs at landing.
    if (!keepAnchor && !this.noticePage && preview && preview === this.singleDossierRoot && !reading && !arrivals && !firstEntries &&
        (!this.pending.size || outgoing && this.pending.size === 1 && this.pending.has(outgoing)) &&
        this.sameReadingMembers(messages) &&
        repaintStackReading(this.list, [preview], this.shownMessages(), { center: preview, records: messages,
          activateCenter: section => this.releasePreparedLayout(section) })) {
      // Paint the resident destination with the existing reading frame.
      // Restore the full feed projection after it has been shown.
      const current = () => !this.gone && this.list.isConnected &&
        this.arrangement === arrangement && this.singleDossierRoot === preview;
      this.centerFramePending = arrangement;
      const settle = () => {
        if (!current()) return;
        if (this.press.down) void this.press.over().then(settle);
        else this.arrange();
      };
      afterPaint(this.doc.defaultView, () => {
        if (this.centerFramePending === arrangement) this.centerFramePending = null;
        return settle;
      });
      // Retarget Reply before landing measures the new center.
      workflow.changed();
      return;
    }
    const preparedRoot = this.preparedDossier?.dataset.dossier;
    this.prepareDossierLayout(null);
    const paint = () => arrangeStacks(this.list, this.shownMessages(), { singleDossierRoot: this.singleDossierRoot,
      noticePage: this.noticePage, keep: this.keep, unread: this.unread, headerUnread: this.headerUnread, quiet: this.quiet, viewer: this.viewer, nameOf: this.nameOf, actorName: this.actorName, colorOf: this.colorOf, home: this.home, pageEnd: this.pageEnd?.(), coordinationHost: this.filterHost, keepArchivedStarred: this.keepArchivedStarred, unsent: this.unsent, doc: this.doc, reading, firstEntries, arrivals, on: {
      arrange: () => this.arrange(),
      navigate: () => this.navigate(), more: () => this.moreChanged(), rename: stack => this.startRename(stack), renamed: (stack, text, how) => this.rename(stack, text, how), renameFinished: stack => { this.arrange(); this.focusOn(stack.id); }, cancelled: stack => { this.arrange(); this.focusOn(stack.id); },
      coordinationCount: (count, news) => this.paintCoordination(count, news),
      starAvailability: (star, root) => this.paintStarAvailability(star, root),
      star: stack => this.starDossier(stack), nextStar: (stack, ids) => this.nextStar(stack, ids),
      split: item => this.split(item), unplace: stack => this.unplace(stack), unfold: (id, options) => this.unfoldId(id, options), fold: id => this.foldId(id),
      level: (stack, level) => this.setDossierLevel(stack, level),
      centerFold: (stack, level) => this.foldCenterDossier(stack, level),
      folded: (stack, was) => {
        // Explicitly collapsing this dossier handles its loaded arrivals.
        // Expanding or restoring its view must not clear unrelated marks.
        if (was === 'open') {
          for (const item of [stack.head, ...stack.replies]) this.acted(item.id);
        }
      },
      earlier: (stack, count) => this.say(`${count === 1 ? 'The earlier message is' : `${count} earlier messages are`} shown, for this visit`),
      arranged: center => this.arranged(center), acted: id => this.acted(id), newest: (stack, mark) => this.newest(stack, mark),
      landReply: (id, options) => this.landReply(id, options),
      exchangeHref: this.exchangeHref, continueExchange: this.continueExchange,
      exchangeEntry: this.exchangeEntry, entryFor: id => this.entryFor(id),
      floatingEntry: this.floatingEntry,
      openCover: this.openCover, coverSlot: this.coverSlot,
      earlierReplies: this.earlierReplies, chatCount: this.chatCount, paintAwaiting,
      revealChat: paint => this.hold(paint, null, { chatChange: true }),
      readCoverRevisions: this.readCoverRevisions,
      readCoverRevision: this.readCoverRevision,
      focusRecordMessage: id => this.focusOn(id),
      pendingEdit: this.pendingEdit, editPreview: this.editPreview, writingSource: this.writingSource, heldReply: this.heldReply,
      showPendingCard: this.showPendingCard,
      coverRevisionsChanged: root => this.hold(() => this.arrange(), null, { recordReading: root }),
      ...(this.readNamed && { readEditEcho: async ref =>
        checkedView(await this.readNamed('source', { source_ref: ref }), this.instanceId) }),
      // Reply targets the newest loaded message; the menu remains the dossier's.
      reply: stack => {
        const latest = [stack.head, ...stack.replies].reduce((a, b) => b.seq > a.seq ? b : a);
        const entry = this.entryFor(latest.id);
        if (entry) this.reply(latest.id, cardIn(Object.hasOwn(entry.dataset, 'exchangePlaceholder') ? reveal(entry) : entry));
      },
      canReplyToDossier: this.canReplyToDossier?.() !== false,
      replyToDossier: this.replyToDossier && this.canReplyToDossier?.() !== false ? (stack, anchor) => this.replyToDossier(stack.head, anchor) : null,
      aside: (stack, below) => {
        const entry = this.entryFor(stack.id);
        return this.placeDossierAside(stack, below, { at: lineOf(entry && cardIn(entry)) });
      },
      canKeepDossier: stack => this.canKeepDossier(stack),
      keepDossier: stack => this.keepDossier(stack),
      putDossierAway: stack => this.putDossierAway(stack.dossier),
      // The shelf drawn or not decides whether the feed's Archived (N) and Earlier messages show (shownView's shelved).
      // The shelf taking over Archived (N) closes it, so it comes back closed should the shelf go (this arrange then
      // hides what sits below More, as shownView is read after this).
      archived: list => {
        if (!this.list.isConnected) return;
        const shelf = this.archiveShelf(), was = Boolean(this.state.shelved);
        const suppress = new Set(this.state.stacks.filter(stack => !this.state.below.has(stack.id) || positionOf(stack)?.aside_until_ms ||
          (this.keepArchivedStarred && !positionOf(stack)?.aside_done?.ask_id &&
           (positionOf(stack)?.aside_keep || this.state.starred.has(dossierOf(stack))))).map(dossierOf));
        for (const { stack } of list) suppress.delete(dossierOf(stack));
        for (const root of this.state.trashedRoots) suppress.add(root);
        if (this.archiveCounts) shelf?.setDossierCounts(this.archiveCounts(), false);
        shelf?.paint(list, suppress);
        this.state.shelved = Boolean(shelf?.drawn);
        if (this.state.shelved === was) return;
        if (this.state.shelved) this.state.moreOpen = false;
        this.moreChanged();
      },
      menu: (stack, anchor, first) => { const item = this.messages().get(stack.id); if (item) this.menu(item, anchor, first); },
      landedBelow: (id, mark) => this.landedBelow(id, mark),
    } });
    if (keepAnchor) this.hold(paint, null, { openingActs: true });
    else paint();
    if (focusedEntry && this.state.trashed?.has(focusedEntry.dataset.id) &&
        [active, this.doc.body, null].includes(this.doc.activeElement)) {
      if (focusedStack) this.focusAfterDossier(dossierOf(focusedStack), previousStacks, keyboardFocus)();
      else this.focusAfterRemoval(Number(focusedEntry.dataset.seq));
    }
    for (const entry of entries(this.list)) {
      const card = cardIn(entry), item = messages.get(card.dataset.id);
      if (item) { this.paintStar(card.querySelector(':scope > .message-author'), item); this.paintFoldedThumb(card, item); }
    }
    this.readingMembers = new Set(messages.keys());
    this.redrawn();
    this.moreChanged();
    if (preparedRoot && this.singleDossierWorkflow?.preloading === preparedRoot) {
      afterPaint(this.doc.defaultView, () => {
        if (!this.gone && this.singleDossierWorkflow?.preloading === preparedRoot) this.singleDossierWorkflow.prepareLayout(preparedRoot);
      });
    }
  }
  focusAfterRemoval(seq) {
    // Keep the keys in the feed when the focused dossier disappears. Use a
    // nearby drawn message, or the feed itself when all its messages are hidden.
    let nearest = null, distance = Infinity;
    for (const entry of entries(this.list)) {
      if (!drawn(this.list, entry.dataset.id) || !entry.getClientRects().length) continue;
      const away = Math.abs(Number(entry.dataset.seq) - seq);
      if (away < distance) { nearest = entry; distance = away; }
    }
    if (nearest) this.focusOn(nearest.dataset.id);
    else {
      this.list.tabIndex = -1;
      this.list.focus({ preventScroll: true });
    }
  }
  focusAfterDossier(root, stacks = this.state.stacks, keyboard = this.doc.activeElement?.matches?.(':focus-visible')) {
    const at = stacks.findIndex(stack => dossierOf(stack) === root);
    const order = [...stacks.slice(at + 1), ...stacks.slice(0, Math.max(0, at)).reverse()]
      .filter(stack => dossierOf(stack) !== root).map(stack => stack.id);
    return () => {
      if (this.gone) return;
      const shown = new Map(shownStacks(this.state).filter(stack => !this.state.below.has(stack.id))
        .map(stack => [stack.id, stack]));
      const next = order.find(id => shown.has(id));
      if (next) {
        const title = this.state.sections?.get(next)?.querySelector(':scope > .stack-toggle, :scope > .stack-frame-head .stack-name');
        if (title?.getClientRects().length) {
          if (!title.hasAttribute('data-dossier-focus')) {
            const clear = () => {
              title.removeAttribute('data-dossier-focus');
              title.removeEventListener('blur', clear);
              title.removeEventListener('keydown', clear);
            };
            title.addEventListener('blur', clear);
            title.addEventListener('keydown', clear);
          }
          title.dataset.dossierFocus = keyboard ? 'keyboard' : 'pointer';
          title.focus({ preventScroll: true, focusVisible: Boolean(keyboard) });
          revealSelection(title);
        } else this.focusOn(next);
        this.currentDossier?.(dossierOf(shown.get(next)));
      } else if (!this.focusOpenHeading?.()) {
        this.list.tabIndex = -1;
        this.list.focus({ preventScroll: true });
      }
    };
  }
  // A read-only paint must not hide an admission/retirement or current key,
  // place, join or head change. Current records and renderer preflight decide.
  sameReadingMembers(messages) {
    return this.readingMembers?.size === messages.size && [...messages.keys()].every(id => this.readingMembers.has(id));
  }
  updateReading(ids, fallback = () => this.arrange()) {
    if (!this.list.isConnected) return;
    const messages = this.messages(), before = this.arrangeMessages;
    this.arrangeMessages = messages;
    try {
      // Archiving the topic can remove cover waits and change Reply in
      // the same read. A partial paint reuses the last tool callbacks.
      if (this.state.on?.canReplyToDossier !== (this.canReplyToDossier?.() !== false) ||
          !this.sameReadingMembers(messages) || (this.preparedDossier &&
          [...ids].some(id => this.preparedDossier.contains(this.entryFor(id))))) return fallback();
      let painted;
      // A receipt can paint a name that arrived before the acts repaint.
      this.hold(() => { painted = repaintStackReading(this.list, ids, this.shownMessages()); },
        null, { openingActs: ids });
      if (!painted) return fallback();
    } finally { this.arrangeMessages = before; }
  }
  // A 👍 on a folded message's row (item 390), before "Folded": the same
  // thumbs-up as the bar's 👍, pressed once given, with the count once anyone
  // has. A press gives or takes it back and unfolds nothing. It is a part of
  // the card (a button), answering its own press and keys, as the reply arrow is.
  // None on the reader's own message, which takes no thumbs-up from them. In a
  // dossier it shows only once someone has given one (item 471; data-count,
  // stack-look.css).
  paintFoldedThumb(card, item) {
    const row = card.querySelector(':scope > .message-folded');
    let button = row?.querySelector(':scope > .folded-thumb') ?? null;
    if (!row || !this.thumb || !mayThumb(item, this.viewer)) { button?.remove(); return; }
    if (!button) {
      button = this.doc.createElement('span'); button.className = 'folded-thumb'; button.setAttribute('role', 'button'); button.tabIndex = -1;
      const press = () => { const shown = this.cardItem(button); if (shown) this.thumb(shown, !thumbed(shown, this.viewer)); };
      button.onclick = event => { event.stopPropagation(); press(); };
      button.onkeydown = event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); event.stopPropagation(); press(); } };
      row.insertBefore(button, row.querySelector(':scope > .folded-cue'));
    }
    const on = thumbed(item, this.viewer), count = currentThumbs(item).length, words = on ? 'Remove thumbs up' : 'Thumbs up';
    const pending = this.thumbPending?.(item.id) ?? null;
    const suffix = pending !== null ? ' …' : count ? ` ${count}` : '';
    const shown = '👍' + suffix, ungiven = count === 0;
    if (button.textContent !== shown || ungiven !== (button.dataset.count === '0')) {
      if (ungiven) button.replaceChildren(ungivenThumb(this.doc), suffix);
      else button.replaceChildren(shown);
    }
    button.setAttribute('aria-pressed', String(on)); button.setAttribute('aria-label', count ? `${words} (${count})` : words);
    button.dataset.count = String(count);
    paintThumbPending(button, pending);
  }
  // Giving a thumb can only retire New marks. Refresh the affected dossier's
  // existing marks without gathering/arranging all loaded messages.
  paintReactionReading(card) {
    const id = card.dataset.id;
    this.updateReading([id]);
    const item = this.messages().get(id);
    const record = card.querySelector(':scope > .stack-record-row');
    const preview = card.closest('.reply-stack')?.querySelector('.stack-record-preview');
    if (item && record) paintRecordEmoji(record, item, this.nameOf);
    if (item && preview?.dataset.messageId === id && !preview.hidden) paintRecordEmoji(preview, item, this.nameOf);
  }
  // The message a control in a card acts on: its card's. Only the card names
  // its message (data-id), so what finds a message's card finds that alone.
  cardItem(control) { return this.messages().get(control.closest('.message-card')?.dataset.id) ?? null; }
  // Keep the original page and request available for retry if Notices is
  // closed while a single Archive is in flight or awaiting confirmation.
  setNoticeArchive(page, pending) {
    const { root, archive } = page.action;
    if (!root || !archive) return;
    if (!pending && this.archivingNotice !== page) return;
    this.archivingNotice = pending ? page : null;
    const entry = this.entryFor(root);
    this.paintStarAvailability(entry?.querySelector('.card-star'), root);
    this.paintStarAvailability(entry?.closest('.reply-stack')?.querySelector('.stack-star'), root);
  }
  paintStarAvailability(star, id) {
    if (!star) return;
    if (this.archivingNotice?.action.root === id) star.setAttribute('aria-disabled', 'true');
    else star.removeAttribute('aria-disabled');
  }
  // The star in a message's header (item 376), right after who wrote it and
  // when: the same act as Star for me in ⋯. Outline, it shows while the
  // message is lit (under the pointer, chosen by the keys, or tapped) or has
  // the focus; filled, on a message the reader starred, always (stack-look.css).
  // The card is a button, so the star is a part of it, as the reply arrow is
  // (card-reading.mjs): it answers its own press and keys, and the bar's Tab
  // reaches it first (message-menu.mjs). Kept where it is when the line is
  // painted again (author: the card's author line).
  paintStar(author, item) {
    if (!author) return;
    let tail = author.querySelector(':scope > .message-header-tail');
    if (!tail) {
      const last = author.querySelector(':scope > .message-edited') ??
        author.querySelector(':scope > .message-edit-revision-space') ??
        author.querySelector(':scope > .message-time') ?? author.querySelector(':scope > .card-carries');
      if (last) {
        tail = this.doc.createElement('span');
        tail.className = 'message-header-tail';
        author.insertBefore(tail, last);
        tail.append(last);
      }
    }
    tail ??= author;
    let star = tail.querySelector(':scope > .card-star');
    if (!star) {
      star = this.doc.createElement('span'); star.className = 'card-star'; star.setAttribute('role', 'button'); star.tabIndex = -1;
      const press = () => { const shown = this.cardItem(star); if (shown) this.star(shown); };
      star.onclick = event => { event.stopPropagation(); press(); };
      star.onkeydown = event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); event.stopPropagation(); press(); } };
      tail.insertBefore(star, tail.querySelector(':scope > .replied-mark'));
    }
    const starred = Boolean(this.actsOf(item.id, item).starred), words = starred ? 'Unstar' : 'Star for me';
    if (star.textContent !== (starred ? '★' : '☆')) star.textContent = starred ? '★' : '☆';
    star.setAttribute('aria-pressed', String(starred)); star.setAttribute('aria-label', words);
    this.paintStarAvailability(star, item.id);
  }
  paintCoordination(count = this.coordinationCount ?? 0, news = false) {
    this.coordinationCount = count;
    if (!this.filterHost) return;
    let button = this.filterHost.querySelector('button');
    if (!button) {
      button = this.doc.createElement('button'); button.type = 'button'; button.className = 'filter-chip';
      this.filterHost.append(button);
      button.onclick = () => {
        this.coordinationChoice.set(!this.state.showCoordination);
        this.state.showCoordination = this.coordinationChoice.on;
        this.state.coordinationHere.clear();
        this.arrange();
      };
    }
    const words = `Show agent coordination (${count})`;
    if (button.textContent !== words) button.textContent = words;
    button.setAttribute('aria-pressed', String(this.state.showCoordination));
    button.dataset.news = String(news);
    button.setAttribute('aria-label', `Show agent coordination (${count})${news ? ', new messages' : ''}`);
    if (this.filterHost.hidden !== (count === 0)) this.filterHost.hidden = count === 0;
  }
  // Says what just happened, for a screen reader.
  say(words) { this.said.textContent = ''; this.said.textContent = words; }
  remember(undo, { ready, kind } = {}) {
    const entry = { undo, ready, kind };
    this.undos.push(entry);
    if (this.undos.length > 50) this.undos.shift();
    const take = () => this.undo(null, entry);
    entry.dismissNotice = () => take.dismissNotice?.();
    take.discard = () => this.discardUndo(entry);
    return take;
  }
  discardUndo(entry) {
    const index = this.undos.indexOf(entry);
    if (index >= 0) this.undos.splice(index, 1);
  }
  async onceKeptDossier(root, action) {
    this.keptActs ??= new Set();
    if (this.keptActs.has(root) || this.gone) return null;
    this.keptActs.add(root);
    try { return await action(); }
    finally { this.keptActs.delete(root); }
  }
  confirmedAct(kind, item, args, recorded = () => {}, projected = false, placeRevision, starGroup) {
    const envelope = stackActEnvelope({ instanceId: this.instanceId, authority: this.authority(), kind, item, args, placeRevision });
    return new Promise((committed, refused) => {
      // Restoring removed stars (including a rollback) is not another press.
      const starTiming = kind === 'message.star' && args.starred ? null : undefined;
      this.act(kind, item, args, [], { quiet: true, committed, refused, envelope, recorded, projected, starTiming, starGroup }).catch(error => {
        if (!(error instanceof ActFailure)) refused(error);
      });
    });
  }
  undoBatch(kind) {
    const entry = this.undos.at(-1);
    return entry?.kind === kind && this.undo(null, entry);
  }
  undoRailDossier(report) {
    return this.undo(null, this.undos.at(-1), report);
  }
  // ⌘Z, or Undo in ⋯ (at: the line of the message whose menu it was, where a
  // refusal is said when that message is of the dossier the undo acts on). An
  // undo that does nothing gives false: a Bring back's undo on a dossier
  // starred since is held (setAside, item 635), and its note says why, so
  // nothing says it was put back.
  undo(at = null, entry = this.undos.at(-1), report = null) {
    if (!entry) { this.say('Nothing to put back'); return false; }
    const index = this.undos.lastIndexOf(entry);
    if (index < 0) return false;
    const { undo, ready } = entry;
    if (ready?.() === false) return false;
    this.undos.splice(index, 1);
    entry.dismissNotice?.();
    if (undo(at, report) !== false) this.say('Put back');
    return true;
  }
  // Shows an act on the message at once and sends it after the acts before it.
  // Answered, refused or not settled, it is no longer drawn over what Core
  // holds: one not settled shows once Core says it is recorded. also: what
  // else it shows at once, as [message id, acts] (Option's fold, on several).
  act(kind, item, args, also = [], { quiet = false, committed = null, refused = null, envelope = null, recorded = null, projected = false, starTiming, starAnchor, starGroup } = {}) {
    const folding = kind === 'message.fold' && args.folded || kind === 'message.fold_through' ||
      kind === 'stack.level' && (args.level === 'folded' || args.level === 'head');
    const starring = kind === 'message.star' && starTiming !== null;
    const timing = starring ? (starGroup ? starGroup.timing : starTiming ?? timingCall(this, 'beginTiming', 'star'))
      : folding ? timingCall(this, 'beginTiming', 'fold') : null;
    const star = starring && timing ? { timing, anchor: starAnchor ?? item.id,
      reader: !starGroup && !starAnchor && timingCall(this, 'readerStar', item.id) } : null;
    const queued = timingCall(timing, 'span', 'session_queue');
    if (kind === 'stack.place') this.state.replyPlaces.delete(item.stack_position?.root_id ?? item.id);
    if (kind === 'message.star' && this.previewStar) {
      const stack = this.stackFor(item.id);
      const root = stack ? dossierOf(stack) : item.stack_position?.root_id ?? item.id;
      const title = args.starred && !item.withheld && stack && !stack.head.withheld
        ? this.dossierName(item.id) || dossierPreview(stack.head) || 'Untitled dossier' : null;
      const finish = this.previewStar(item.topic_id, root, title);
      if (finish) {
        // The existing replay path carries these callbacks until Core gives a
        // definitive answer. A lost receipt is not a refusal.
        const saved = committed, failed = refused;
        committed = result => { finish(); saved?.(result); };
        refused = error => {
          const shown = finish(error instanceof ActFailure
            ? notSaved(args.starred ? 'starring this message' : 'removing the star', notTaken(error))
            : error.message);
          failed?.(error);
          return shown;
        };
      }
    }
    const shown = shownAct(kind, args, this.viewer, this.clock());
    const shows = [[item.id, shown], ...also];
    if (!quiet && !QUIET.has(kind)) for (const [id] of shows) this.acted(id);
    for (const [id, mark] of shows) this.pending.set(id, [...this.pending.get(id) ?? [], mark]);
    this.made.set(shown, ++this.makes);
    const sent = this.chain.then(() => {
      timingCall(queued, 'call');
      return this.send(kind, item, args, envelope, recorded, projected, timing, star);
    }).finally(() => {
      for (const [id, mark] of shows) {
        const left = (this.pending.get(id) ?? []).filter(each => each !== mark);
        if (left.length) this.pending.set(id, left); else this.pending.delete(id);
      }
      for (const [id] of also) this.settled(id);
      if (starGroup && star?.result) starGroup.saved.set(item.id, star.result.star_revision);
      if (!starGroup && star?.result) {
        this.settled(item.id, () => timingCall(this, 'observeStarDraw', star));
        return;
      }
      this.settled(item.id);
    });
    this.chain = sent.catch(() => {});
    sent.then(result => {
      committed?.(result);
      if (this.gone) timingCall(timing, 'finish', 'incomplete', 'retired');
      else if (folding) finishPaint(timing, 'fold_dom');
      else if (star && !star.result) timingCall(timing, 'finish', 'failed', 'unknown');
    }, error => {
      // A positions read can reject after a matched Star receipt. Its draw
      // still owns the timing. Keep the existing read recovery below.
      if (star && !star.result) {
        const why = error instanceof ActFailure ? notTaken(error).kind : 'unconfirmed';
        timingCall(timing, 'finish', 'failed', timingFailure(why));
      } else if (!star) {
        const unconfirmed = timing && error instanceof ActFailure && waiting(error);
        timingCall(timing, 'finish', unconfirmed ? 'incomplete' : 'failed', unconfirmed ? 'transport' : 'unknown');
      }
      this.failed({ kind, item, args, committed, refused, recorded, projected }, error, true);
    });
    return sent;
  }
  tagDossier(item, tag, applied, { committed, refused, pending }) {
    const kind = 'stack.tag', args = { name: tag.name, applied };
    const envelope = stackActEnvelope({ instanceId: this.instanceId, authority: this.authority(), kind,
      item: { id: item.id, acts: { tag_revision: tag.tag_revision } }, args });
    const sent = this.chain.then(() => this.send(kind, item, args, envelope));
    this.chain = sent.catch(() => {});
    sent.then(committed, error => {
      if (error instanceof ActFailure) {
        if (waiting(error)) pending();
        this.failed({ kind, item, args, committed, refused }, error, true);
      } else refused(error);
    });
  }
  // An act that did not commit (docs/reply-stacks.md, "When an answer is lost").
  // One not settled is kept and said as such, by its act and its card, until
  // Core answers it. The acts are read again the first time, so the card shows
  // what Core holds meanwhile, and again each time no answer came at all: that
  // read is the answer the act waits for, paced as the page's reads are when
  // they fail. A busy or unconfirmed answer waits for Theseus to answer
  // something else. A refusal is said until that read shows the card (answered).
  // A failure after Core recorded the act (reading positions) says itself.
  failed(act, error, first) {
    if (!(error instanceof ActFailure)) {
      const inRail = act.kind === 'message.star' && act.refused?.(error);
      this.paintNotice();
      if (!inRail) this.status(error);
      this.reread(); return;
    }
    const op = error.envelope.operation_id, what = doing(act.kind, act.item, act.args, act.kind.startsWith('stack.') ? this.dossierName(act.item.id) : null), why = waiting(error);
    this.notices.delete(op);
    if (why) {
      this.doubts.set(op, { ...act, envelope: error.envelope, after: contact.answered, out: false }); this.listen();
      if (!QUIET.has(act.kind) && !error.error?.checking) this.notices.set(op, { words: WAITING[why](what) });
      this.paintNotice();
    } else {
      // The rail and Open dossiers can report their own refusal. Do not
      // duplicate it in a toast. Keep the normal page notice on a phone
      // whose drawer is closed.
      const inRail = act.kind === 'message.star' && act.refused?.(error);
      if (inRail) this.paintNotice();
      else if (!QUIET.has(act.kind) && !(act.projected && act.kind === 'stack.aside'))
        this.answered(op, error.foldNotice ?? notSaved(what, notTaken(error)), 'acts',
          act.kind === 'stack.tag');
      if (act.kind !== 'message.star') act.refused?.(error);
    }
    if ((!act.projected || why) && (first || !why || why === 'unreached')) this.reread();
  }
  // Each act not settled goes again, as it was made, once Theseus has answered
  // anything since it failed: at the next answer, never on a timer, so an act
  // that fails again waits for a newer answer. Whatever comes of the ask, what
  // was said of the act goes with it, and only a failure that leaves it not
  // settled, or refused, says it again (failed).
  askAgain(requested = null) {
    for (const [op, doubt] of this.doubts) {
      if (requested) {
        if (requested !== op || doubt.out) continue;
      } else {
        if (doubt.out || !(contact.answered > doubt.after)) continue;
      }
      doubt.out = true;
      const sent = this.chain.then(() => this.send(doubt.kind, doubt.item, doubt.args, doubt.envelope, doubt.recorded, doubt.projected));
      this.chain = sent.catch(() => {});
      const over = () => { this.doubts.delete(op); this.notices.delete(op); };
      sent.then(result => { over(); this.paintNotice({ settling: true }); doubt.committed?.(result); }, error => { over(); this.failed(doubt, error, false); })
        .finally(() => { this.settled(doubt.item.id); if (this.gone && !this.doubts.size) this.deafen(); });
    }
  }
  // A card command the person makes again themselves (a 👍, a go-ahead answer,
  // a mark) that Theseus answered without taking it: said in words of its act
  // and card, as a refused act is. One that reached no Theseus is a connection
  // line instead (lines.mjs), which its maker says. shows: what shows the card
  // (reading).
  notTaken(kind, item, args, failure, shows) {
    this.answered(`${kind}:${item.id}`, notSaved(doing(kind, item, args, kind.startsWith('stack.') ? this.dossierName(item.id) : null), notTaken(failure), AGAIN[kind]), shows);
  }
  // An answer that settles an act, said until a read of what shows its card
  // (shows: 'acts', 'reaction:<message id>' or 'marks'), begun after it was
  // said, has landed: the card then shows what Theseus holds, and the words go
  // (item 547). A read that fails, or one begun before, ends nothing.
  answered(key, words, shows, tagRefusal = false) {
    this.notices.set(key, { words, shows, at: ++this.reads, tagRefusal });
    this.paintNotice();
  }
  // A read of what shows the cards (what) begins: the function it returns is
  // called once it has landed (topic-views.mjs, reactions.mjs, app.mjs marks).
  reading(what) {
    const began = ++this.reads;
    return () => {
      let over = false;
      for (const [key, notice] of this.notices) if (notice.shows === what && notice.at < began) { this.notices.delete(key); over = true; }
      if (over) this.paintNotice({ settling: true });
    };
  }
  // The page's status line says every act not settled and every refusal not
  // over; with none, a line still showing what it last said goes quiet, and one
  // something else has written since is left as it is.
  paintNotice({ settling = false } = {}) {
    // Show identical tag refusals once, even for equal dossier titles. Keep each
    // operation in notices so a read started between attempts clears only the first.
    const lines = new Map();
    for (const notice of this.notices.values()) {
      lines.set(notice.tagRefusal ? notice.words : notice, notice.words);
    }
    const words = [...lines.values()].join(' ');
    // showLine replaces the text node, then appends the page's close button.
    // A new writer owns a new node, even if it used exactly the same words.
    const line = this.line(), text = line?.firstChild ?? line;
    const ours = this.noticeShown && text === this.noticeText && text?.textContent === this.noticeShown;
    // Removing one of several notices must not reclaim another writer's line.
    if (!ours && settling) { this.noticeShown = ''; this.noticeText = null; return; }
    if (ours ? this.noticeShown !== words : words) {
      this.status(words, 'trouble', this);
      const painted = this.line();
      this.noticeText = words ? painted?.firstChild ?? painted : null;
    }
    this.noticeShown = words;
  }
  // The page goes (unloaded, or a move in place ended its run): an act not
  // settled still goes again as Theseus answers, so it is made once whatever
  // the reader does next, and what it says lands on the page it left
  // (app.mjs, retired elements). Once none is left, it listens no more.
  dispose() {
    this.noticePage?.header.remove();
    this.archivingNotice?.retry?.remove();
    this.singleDossierWorkflow?.dispose();
    if (this.dossierKeysFromPage) this.doc.removeEventListener('keydown', this.dossierKeysFromPage);
    this.gone = true; this.starredFoldFeedback?.clear(); this.cancelSwipe();
    for (const dismiss of this.dossierNotices?.values() ?? []) dismiss();
    this.cancelArchiveFlights();
    this.shelf?.leave(); if (!this.doubts.size) this.deafen();
  }
  cancelArchiveFlights() {
    for (const cancel of this.swipeFlights?.values() ?? []) cancel();
    this.swipeFlights?.clear();
    this.shelf?.cancelFlights();
  }
  // Hearing each time Theseus answers anything (api.mjs heard), at most once.
  listen() { this.unheard ??= heard(() => this.askAgain()); }
  deafen() { this.unheard?.(); this.unheard = null; }
  // Draws the stacks again when a message's acts as shown are no longer what
  // they were last drawn with, or when an act on a dossier's unloaded root
  // settles, as its loaded replies show where it is; an answer landing under a
  // press held down waits for it to end, so nothing moves under the pointer.
  // One the page has not loaded (the Reader's, opened alone) is shown too by
  // what else shows its acts.
  observeStarDraw({ result, timing, authority, anchor, reader }) {
    const id = result.message_id;
    const current = !this.gone && samePin(authority, this.authority()) &&
      !this.pending.get(id)?.some(mark => 'starred' in mark);
    const matches = item => item?.id === id && item.acts?.star_revision === result.star_revision && item.acts.starred === result.starred;
    if (reader) {
      const drawn = current && timingCall(reader, 'call');
      if (matches(drawn?.item) && drawn.button?.isConnected && !drawn.button.hidden &&
          drawn.button.getAttribute('aria-pressed') === String(result.starred)) finishPaint(timing, 'star_confirmed_dom');
      else timingCall(timing, 'finish', 'incomplete', 'retired');
      return;
    }
    const actual = this.messages().get(id) ?? this.standIns.get(id), entry = this.cardEntryFor(anchor);
    if (current && this.list.isConnected && entry?.isConnected && entry.dataset.id === anchor && matches(actual)) {
      const card = anchor === id && cardIn(entry);
      const section = entry.closest?.('.reply-stack');
      const root = actual.stack_position?.root_id ?? id;
      const members = this.state.starredMembers?.get(root)?.ids ?? [];
      const header = section?.querySelector('.stack-star');
      if (card?.isConnected && card.dataset.starred === String(result.starred) ||
          (section?.dataset.stack === root && header?.isConnected && header.dataset.starred === String(members.length > 0) &&
            members.includes(id) === result.starred)) {
        finishPaint(timing, 'star_confirmed_dom');
        return;
      }
    }
    timingCall(timing, 'finish', 'incomplete', 'retired');
  }
  settled(id, afterDraw = null) {
    if (this.singleDossierWorkflow?.defer('settled:' + id, () => this.settled(id, afterDraw))) return;
    if (!this.messages().has(id)) this.redrawn();
    const changed = this.messages().has(id) ? this.drawn.get(id) !== JSON.stringify(this.actsOf(id)) : this.standIns.has(id);
    if (changed) this.press.after('stacks', () => this.arrange());
    // The stack repaint coalesces while a pointer is down. Each settled
    // command still needs its own observation after the shared repaint.
    if (afterDraw) this.press.after(afterDraw, afterDraw);
  }
  // Sends an act, or sends again the exact request of one not settled (made).
  async send(kind, item, args, made = null, recorded = null, projected = false, timing = null, star = null) {
    const current = this.messages().get(item.id) ?? item;
    // Trash uses the revision of the choice, including the receipt an Undo
    // reverses. An intervening remote change must reach Core as a conflict.
    const envelope = made ?? stackActEnvelope({ instanceId: this.instanceId, authority: this.authority(), kind,
      item: kind === 'stack.trash' ? item : current, args });
    const clearing = (kind === 'stack.aside' && envelope.args.clear_new === true) ||
      (kind === 'stack.trash' && envelope.args.through !== undefined);
    let finishArchive = null;
    if (clearing) {
      this.archiveReads ??= new Map();
      if (!this.archiveReads.has(envelope.operation_id))
        this.archiveReads.set(envelope.operation_id, this.captureArchive?.(item.id, envelope.args.through, projected) ?? null);
      finishArchive = this.archiveReads.get(envelope.operation_id);
    }
    let receipt, failure;
    try {
      receipt = await this.commandOf(envelope, timing, {
        describe: () => doing(kind, item, args, kind.startsWith('stack.') ? this.dossierName(item.id) : null),
        checkAgain: () => this.askAgain(envelope.operation_id),
      });
    } catch (error) { failure = new ActFailure(envelope, { error }); }
    if (receipt?.status !== 'committed') {
      if (clearing && receipt?.recorded === true && receipt.operation_id === envelope.operation_id)
        this.archiveReads.delete(envelope.operation_id);
      failure ??= new ActFailure(envelope, { receipt });
      if (kind === 'message.fold' && notTaken(failure).kind === 'conflict')
        return this.checkSavedFold(item, current, failure);
      throw failure;
    }
    if (star && savedStar(envelope, receipt)) {
      star.authority = envelope.expected.authority;
      star.result = receipt.result;
    }
    if (kind === 'stack.tag') return receipt.result;
    if (clearing) {
      if (!archiveReadConfirmed(receipt, envelope, item.topic_id))
        throw new ActFailure(envelope, { receipt });
      this.archiveReads.delete(envelope.operation_id);
    }
    const answer = learned(kind, receipt.result, this.viewer, this.clock());
    // The answer goes to the message the page holds now as well: a read that landed while the act was out (a
    // 👍's reactions, a page of messages) can have put a new copy of it in the page (item 433).
    const held = kind === 'stack.trash' ? this.standIns.get(item.id) : null;
    for (const each of new Set([item, current, this.messages().get(item.id), held])) if (each) each.acts = laterActs(each.acts, answer);
    if (clearing && !this.gone) finishArchive?.();
    // Option's fold says each message it folded: one the page holds, or a stand-in for one it has not loaded.
    if (kind === 'message.fold_through') for (const { message_id, fold_revision } of receipt.result.folds) {
      if (!this.messages().has(message_id) && !this.standIns.has(message_id)) this.standIns.set(message_id, { id: message_id, acts: {} });
      const known = this.messages().get(message_id) ?? this.standIns.get(message_id);
      known.acts = laterActs(known.acts, { folded: true, fold_revision });
    }
    if (kind === 'message.star') this.starsChanged();
    // A replay may return the receipt of a pre-change star that did bring
    // its dossier back. Learn the recorded move and its revision as before.
    const back = kind === 'message.star' ? receipt.result.brought_back : null;
    if (back) {
      const known = this.messages().get(back.root_id) ?? this.standIns.get(back.root_id);
      if (known) known.acts = laterActs(known.acts, { aside: null, aside_revision: back.aside_revision });
    }
    // A committed receipt owns the kept row's Undo. A separate positions
    // read can fail after the action is already durable on Core.
    recorded?.(receipt.result);
    const unloadedStar = kind === 'message.star' && !this.messages().has(item.id);
    if (back || unloadedStar || !projected && ['stack.aside', 'stack.name', 'stack.join', 'stack.place', 'stack.level'].includes(kind)) {
      try { await this.refreshPositions(); }
      catch (error) {
        if (!recorded) throw error;
        if (!this.gone) { this.status(error); this.reread(); }
      }
    }
    return receipt.result;
  }
  // A reply or a second tab can have saved this very fold. Check just that
  // message before dropping the optimistic paint or warning. Never resend it.
  async checkSavedFold(item, current, failure) {
    const { topic_id, seq, id } = current, { args, expected } = failure.envelope;
    let row;
    if (!this.gone && this.readNamed && Number.isSafeInteger(seq)) {
      try {
        const page = checkedView(await this.readNamed('message_acts', { topic_id, cursor: seq + 1, limit: 1 }), this.instanceId);
        if (page.topic_id === topic_id) row = page.items?.[0];
      } catch { /* The normal acts refresh still follows a failed check. */ }
    }
    if (row?.message_id !== id || row.seq !== seq || !(row.acts?.fold_revision > expected.fold_revision) ||
        typeof row.acts.folded !== 'boolean') {
      failure.foldNotice = 'Could not check the saved fold. Reading the card again.';
      throw failure;
    }
    const latest = this.messages().get(id) ?? current;
    for (const copy of new Set([item, current, latest])) copy.acts = laterActs(copy.acts, row.acts);
    const { folded, fold_revision, starred } = latest.acts;
    if (args.folded && starred) failure.foldNotice = STARRED_FOLD_REASON;
    else if (folded === args.folded) return { message_id: id, folded, fold_revision };
    throw failure;
  }
  // The message's entry, its stack and its card.
  entryFor(id) { return entries(this.list).find(entry => entry.dataset.id === id) ?? null; }
  cardEntryFor(id) { return this.floatingEntry?.(id) ?? this.entryFor(id); }
  // Puts the keys on a message, and scrolls it into view with room beyond it
  // (reveal.mjs). Where the page's one view does not draw it (drawn: its stack
  // folds it away, or Only new draws other messages of its stack), the keys go
  // to the first message of its stack the view draws, and nowhere when it draws
  // none (below a closed More). above: something over it to bring into view
  // with it where both fit (a join line).
  focusOn(id, { above = null } = {}) {
    const floating = this.floatingEntry?.(id);
    if (floating?.isConnected) {
      cardIn(floating).focus({ preventScroll: true });
      return;
    }
    const found = stackOf(this.list, this.entryFor(id));
    const target = [id, found?.stack.id, ...(found?.stack.replies ?? []).map(item => item.id)]
      .map(each => each && drawn(this.list, each) && this.entryFor(each)).find(Boolean);
    if (!target) return;
    const card = cardIn(target), stop = card.hidden ? target.querySelector?.('.fold-line') ?? card : card;
    stop.focus({ preventScroll: true });
    if (this.acting) return;
    if (above) revealSelection(above);
    revealSelection(shownSelected(target));
  }
  // A star keeps the selected message whole and raises its archived dossier
  // within Archive. It does not change the dossier's place above or below it.
  star(item) {
    if (this.archivingNotice?.action.root === item.id) return;
    return this.cardAct(item.id, () => {
      const on = !this.actsOf(item.id, item).starred;
      this.toggleStar(item, on, this.stackFor(item.id));
      if (on && this.actsOf(item.id, item).folded) { this.state.peeked.delete(item.id); this.act('message.fold', item, { folded: false }); }
      this.arrange(); this.say(on ? 'Starred, for you only' : 'Star taken off');
    });
  }
  nextStar(stack, ids) {
    const root = dossierOf(stack);
    if (!ids.length) { this.lastStar.delete(root); return 0; }
    const previous = this.lastStar.get(root);
    const order = this.state.starredMembers?.get(root)?.readOrder && previous?.order.length === ids.length &&
      previous.order.every(id => ids.includes(id)) ? previous.order : ids;
    return (order.indexOf(previous?.id) + 1) % ids.length;
  }
  async jumpToDossierStar(stack, { ids, readOrder }) {
    const root = dossierOf(stack), topic_id = stack.head.topic_id;
    const wanted = new Set(ids), current = () => {
      const shown = this.state.starredMembers?.get(root)?.ids;
      return !this.gone && shown?.length === wanted.size && shown.every(id => wanted.has(id));
    };
    if (readOrder) {
      // The ID list holds stars outside the page. Their current positions
      // account for joins and edits when two or more starred replies compete.
      const stillReading = this.starReadCurrent();
      const reading = () => stillReading() && current();
      const messages = this.messages(), members = new Map([[root, { id: root }]]);
      for (const id of ids) if (id !== root && messages.has(id)) members.set(id, messages.get(id));
      const missing = ids.filter(id => !members.has(id));
      for (let at = 0; at < missing.length; at += 100) {
        const pages = await readNamedMessagePages(missing.slice(at, at + 100), message_ids =>
          this.readNamed('topic_messages', { topic_id, message_ids }), reading);
        if (!pages || !reading()) return;
        for (const { batch, page } of pages) {
          checkedView(page, this.instanceId);
          if (page.items?.length !== batch.length || new Set(page.items.map(item => item.id)).size !== batch.length ||
            page.items.some(item => !batch.includes(item.id) || item.topic_id !== topic_id || item.withheld ||
              item.stack_position?.root_id !== root || !Number.isSafeInteger(item.seq))) {
            throw Error('These starred messages could not be confirmed in this dossier.');
          }
          if (page.items.some(item => item.acts?.starred !== true)) { this.reread(); return; }
          for (const item of page.items) members.set(item.id, item);
        }
      }
      ids = [...ids].sort((a, b) => compareDossierMembers(members.get(a), members.get(b), root));
    }
    const id = ids[(ids.indexOf(this.lastStar.get(root)?.id) + 1) % ids.length];
    if (await this.landStar(id, root, current) && current()) {
      this.lastStar.set(root, { id, order: ids });
      this.arrange();
    }
  }
  async starDossier(stack) {
    const root = dossierOf(stack), anchor = stack.head.id;
    if (this.gone || this.headerStars.has(root) || this.archivingNotice?.action.root === root) return;
    const starred = this.state.starredMembers?.get(root);
    let timing, cancelPreview;
    if (!starred) this.headerStars.add(root);
    try {
      if (starred) { await this.jumpToDossierStar(stack, starred); return; }
      if ([...this.doubts.values()].some(act => act.kind === 'message.star' && act.item.id === root)) { this.paintNotice(); return; }
      if (this.pending.get(root)?.some(mark => 'starred' in mark)) return;
      timing = timingCall(this, 'beginTiming', 'star');
      if (!stack.head.withheld) cancelPreview = this.previewStar?.(stack.head.topic_id, root,
        this.dossierName(anchor) || dossierPreview(stack.head) || 'Untitled dossier');
      // Read one named message, without inserting it into the loaded page or
      // navigating there. Its identity and revision must both come from Core.
      const page = await this.readNamed('topic_messages', { topic_id: stack.head.topic_id, message_ids: [root] });
      if (this.gone || this.archivingNotice?.action.root === root) return;
      const current = stackOf(this.list, this.entryFor(anchor))?.stack, item = page.items?.[0];
      if (page.instance_id !== this.instanceId || page.items?.length !== 1 || !item || item.withheld || item.id !== root ||
          item.topic_id !== stack.head.topic_id || item.stack_position?.root_id !== root || !current || dossierOf(current) !== root) {
        throw Error('This dossier’s first message is unavailable or its dossier changed. No star was changed.');
      }
      if (this.state.starredMembers?.has(root) || item.stack_position.starred?.length) {
        this.reread(); return;
      }
      if (this.pending.get(root)?.some(mark => 'starred' in mark)) return;
      const known = this.messages().get(root) ?? this.standIns.get(root) ?? item;
      known.acts = laterActs(known.acts, item.acts);
      if (!this.messages().has(root)) this.standIns.set(root, known);
      // Keep this header's New mark, folding and focus. Existing message.star
      // owns the command, revision fence, uncertain-result recovery and More.
      await this.cardAct(anchor, () => {
        const sent = this.toggleStar(known, true, current, { quiet: true, starTiming: timing ?? null, starAnchor: anchor });
        timing = null; // The write owns the observation from here.
        cancelPreview?.(null);
        cancelPreview = null;
        this.arrange(); return sent;
      });
      if (!this.gone) this.say('Starred, for you only');
    } catch (error) {
      if (!this.gone && !(error instanceof ActFailure)) {
        if (!cancelPreview?.(error.message)) this.status(error);
        cancelPreview = null;
      }
    } finally {
      timingCall(timing, 'finish', 'incomplete', this.gone ? 'retired' : 'cancelled');
      cancelPreview?.(null);
      if (!starred) this.headerStars.delete(root);
    }
  }
  toggleStar(item, starred, stack, options = {}) {
    const position = stack && positionOf(stack);
    if (starred || !this.keepArchivedStarred || !position?.below) {
      return this.act('message.star', item, { starred }, [], options);
    }
    const members = [stack.head, ...stack.replies];
    const stillKept = (latest, actsVersion) => {
      if (latest.at?.acts >= actsVersion) return Boolean(latest.starred?.length);
      const stars = new Set(latest.starred);
      for (const member of members) {
        const settled = this.messages().get(member.id) ?? this.standIns.get(member.id);
        if (settled?.acts?.starred) stars.add(member.id);
        else if (settled) stars.delete(member.id);
      }
      return [...stars].some(id => id !== item.id);
    };
    const title = this.dossierName(position.root_id) || dossierPreview(stack.head) || 'Dossier';
    return this.act('message.star', item, { starred }, [], { ...options, committed: result => {
      if (this.gone || !result.changed || result.starred !== false || !Number.isSafeInteger(result.star_revision)) return;
      const latest = this.rootOf(stack)?.position;
      const settled = (this.messages().get(item.id) ?? this.standIns.get(item.id) ?? item).acts;
      if (!latest?.below || latest.trashed || settled?.star_revision !== result.star_revision || stillKept(latest, result.acts_version)) return;
      if (this.dossierInFeed(position.root_id)) return;
      const saved = { ...item, acts: { ...item.acts, starred: false, star_revision: result.star_revision } };
      this.showUnstarUndo(title, position.root_id, () => {
        this.confirmedAct('message.star', saved, { starred: true })
          .catch(error => { if (!this.gone && !(error instanceof ActFailure)) this.status(error); });
        return false;
      });
    } });
  }
  dossierInFeed(root) {
    const state = this.state, view = shownView(state);
    return state.stacks.some(stack => dossierOf(stack) === root && !view.below(stack) && !view.hidden(stack));
  }
  showUnstarUndo(title, root, restore) {
    const undo = this.remember(() => { dismiss?.(); return restore(); }, { kind: 'kept-dossier' });
    const dismiss = this.showDossierUndo(`Unstarred and archived “${title}”`, undo, title, root);
  }
  // The right rail's Unstar, for a message here or in another place: one this
  // page shows takes the star off its card too.
  unstar(star) {
    if (this.archivingNotice?.action.root === star.message_id) return;
    const item = this.messages().get(star.message_id) ?? { id: star.message_id, acts: { starred: true, star_revision: star.star_revision } };
    if (!this.actsOf(item.id, item).starred) return;
    return this.cardAct(item.id, () => {
      this.toggleStar(item, false, this.stackFor(item.id));
      this.arrange(); this.say('Star taken off');
    });
  }
  async unstarDossier(item, stack) {
    try {
      const position = positionOf(stack), source = { ...item, id: position.root_id, stack_position: position };
      const current = () => !this.gone;
      if (this.keepArchivedStarred && position.below) {
        const restore = await timeDossierUnstar(this, source, stack.head.id, current,
          group => this.removeDossierStars(source, current, group));
        if (restore && !this.gone && this.rootOf(stack)?.position.below &&
            !this.state.starred.has(position.root_id) && !this.dossierInFeed(position.root_id)) {
          this.showUnstarUndo(this.dossierName(position.root_id) || dossierPreview(stack.head) || 'Dossier', position.root_id, restore);
        }
      } else {
        await timeDossierUnstar(this, source, stack.head.id, current, starGroup =>
          unstarDossier(source, { instanceId: this.instanceId, read: this.readNamed, current,
            send: member => this.act('message.star', member, { starred: false }, [], { starGroup }) }));
      }
      if (!this.gone) { this.reread(); this.say('Stars taken off this dossier'); }
    } catch (error) { if (!this.gone && !(error instanceof ActFailure)) this.status(error); }
  }
  async unstarKeptDossier(item, current) {
    const restore = await timeDossierUnstar(this, item, item.id, current, group => this.removeDossierStars(item, current, group));
    return restore && this.remember(restore, { kind: 'kept-dossier' });
  }
  async removeDossierStars(item, current, starGroup) {
    const removed = [];
    const restar = () => Promise.all(removed.map(member => this.confirmedAct('message.star', member, { starred: true })));
    try {
      await unstarDossier(item, { instanceId: this.instanceId, read: this.readNamed, current,
        send: async member => {
          const result = await this.confirmedAct('message.star', member, { starred: false }, undefined, false, undefined, starGroup);
          if (result.changed && result.starred === false && Number.isSafeInteger(result.star_revision)) {
            removed.push({ ...member, acts: { ...member.acts, starred: false, star_revision: result.star_revision } });
          }
        } });
    } catch (error) {
      if (removed.length && current()) await restar();
      if (!(error instanceof ActFailure)) throw error;
      return null;
    }
    if (this.gone || !removed.length) return null;
    return () => {
      restar().then(() => this.say('Put back')).catch(error => { if (!this.gone && !(error instanceof ActFailure)) this.status(error); });
      return false;
    };
  }

  railPosition(position) {
    const local = this.railPlacements?.get(position?.root_id);
    if (!local || position.aside_revision >= local.aside_revision ||
        local.aside_done && position.at.messages > local.through) return position;
    return { ...position, through: local.through, aside_until_ms: local.aside_until_ms, aside_keep: local.aside_keep, aside_done: local.aside_done, archived_by: undefined,
      aside_revision: local.aside_revision,
      below: local.through !== null && position.at.messages <= local.through,
      order_key: local.order_key ?? position.order_key };
  }

  async placeRailDossier(item, args, placeRevision) {
    const id = item.id, before = item.stack_position;
    const placements = this.railPlacements ??= new Map();
    const previous = placements.get(id);
    const local = { through: args.through, aside_keep: args.keep === true,
      aside_revision: before.aside_revision + 1,
      order_key: args.key ?? before.order_key };
    placements.set(id, local);
    const settle = this.confirmedAct('stack.aside', item, args, result => {
      local.aside_revision = result.aside_revision;
    }, true, placeRevision);
    this.arrange();
    try {
      return await settle;
    } catch (error) {
      if (previous) placements.set(id, previous);
      else placements.delete(id);
      if (!this.gone) this.arrange();
      return { refused: error instanceof ActFailure ? notSaved(doing('stack.aside', item, args, item.body), notTaken(error)) : error.message };
    }
  }

  async bringBackKeptDossier(item) {
    const { through, order_key, aside_revision, aside_keep } = item.stack_position;
    if (through === null) return { already: true };
    const before = { ...item, acts: { ...item.acts, aside_revision } };
    try {
      let undo;
      const restored = await this.confirmedAct('stack.aside', before, { through: null }, result => {
        if (this.gone || !result.changed) return;
        const saved = { ...before, acts: { ...before.acts, aside_revision: result.aside_revision } };
        undo = this.remember(() => {
          this.confirmedAct('stack.aside', saved, { through, key: order_key, ...(aside_keep && { keep: true }) })
            .then(() => this.say('Put back')).catch(error => { if (!(error instanceof ActFailure)) this.status(error); });
          return false;
        }, { kind: 'kept-dossier' });
      });
      if (this.gone) return null;
      this.shelf?.broughtBack(item.id);
      this.arrange();
      return { ...(undo ? { undo } : { already: true }), hidden: aside_keep === true && restored.changed,
        asideRevision: restored.aside_revision };
    } catch (error) {
      if (!(error instanceof ActFailure)) throw error;
      return null;
    }
  }
  // A stack dealt with folds to its newest reply when the reader comes back.
  deal(item) {
    const found = stackOf(this.list, this.entryFor(item.id));
    if (!found || !found.stack.replies.length || this.actsOf(item.id).dealt) return;
    this.act('message.deal', item, { dealt: true });
  }
  // Messages arrived: the stacks are drawn with them in, then the reader's own
  // reply arriving in a stack deals with the stack up to it, as does their
  // thumbs-up on a reply (thumbed). The page's first messages are none of these.
  // Such a reply also stays in view beside what answers it (it is never
  // unread, so nothing else keeps it), from the first draw it is in, until a
  // change of the stack's state or coming back lets go of it.
  arrived(items, reading, firstEntries, arrivals) {
    const newest = items.reduce((most, item) => Math.max(most, item.seq), 0);
    this.arrivalIds = arrivals;
    if (firstEntries) {
      this.arrange(reading, null, firstEntries);
      this.newestSeen = newest;
      return;
    }
    // An addressed archive can contain the viewer’s earlier answer, newer
    // than any loaded neighbor. Reading it is not a new reply to deal with.
    const view = this.singleDossierWorkflow?.view;
    const mine = this.newestSeen === null ? []
      : items.filter(item => item.author_id === this.viewer &&
        (arrivals?.has(item.id) || item.seq > this.newestSeen &&
          !(view?.pendingJump && view.placement(item.stack_position?.root_id) === 'closed')) &&
        (item.reply_to || this.actsOf(item.id).joined));
    for (const item of mine) this.state.kept.add(item.id);
    this.arrange(reading);
    this.newestSeen = Math.max(this.newestSeen ?? newest, newest);
    for (const item of mine) this.deal(item);
  }
  thumbed(item) { if (stackOf(this.list, this.entryFor(item.id))?.head === false) this.deal(item); }
  // Coming back to the page: what was kept in view only while in front of the
  // reader, and is not on screen now, folds as it now would.
  cameBack(onScreen) { unkeep(this.list, section => !onScreen(section)); }
  startRename(stack) {
    this.acted(stack.id);
    this.state.renaming = stack.id; this.arrange();
    const input = renameInput(this.list, stack.id);
    input?.focus({ preventScroll: Boolean(this.acting) }); input?.select?.();
  }
  // A name is the dossier's: it goes on its first message, loaded or not
  // (item 470), fenced on the name Core holds there. A page whose Core sends no
  // positions names the head it shows. edited: the person typed in the field;
  // one left untouched records nothing, so it never puts back a name another
  // gave the dossier while it was open. The first line shown stands without a
  // name only where it is the first message's.
  rename(stack, text, { edited = true } = {}) {
    const item = this.rootOf(stack)?.item ?? this.messages().get(stack.id) ?? stack.head, typed = this.actsOf(item.id, item).name?.text ?? '';
    // A name is one line, its spaces made single, as Core keeps it.
    const single = words => String(words ?? '').replace(/\s+/g, ' ').trim(), name = single(text);
    this.arrange();
    // Unchanged, or the line its head row shows (headOf's preview of the head,
    // dossierPreview) where that head is the first message: nothing to record.
    const attachmentOpening = stack.head.title_from || stack.head.attachment_name || stack.head.attachments?.length;
    if (attachmentOpening && !typed && name === single(dossierPreview(stack.head)) && item.id === stack.head.id) {
      this.focusOn(stack.id);
      return;
    }
    if (!edited || name === typed || !typed && name === messagePreview(stack.head) && item.id === stack.head.id) {
      if (!attachmentOpening || !edited || name === typed) {
        this.focusOn(stack.id);
        return;
      }
    }
    const saved = this.act('stack.name', item, { name });
    this.remember(() => { this.act('stack.name', item, { name: typed }); this.arrange(); });
    this.arrange(); this.focusOn(stack.id);
    this.say(name ? `Renamed ${name}, for everyone here` : 'Named by its first line again, for everyone here');
    return saved;
  }
  // The stacks a move or a join of found's stack steps among: those shown on
  // its side of More messages (sideOf, shownView).
  sideOf(found) {
    return sideOf(this.state.stacks, found.index, shownView(this.state));
  }
  planRailMove(rows, way) {
    const [picked, ...neighbors] = rows;
    const roots = rows.map(row => row.root_id);
    if (roots.some(root => this.pending.has(root)) ||
        [...this.doubts.values()].some(({ item }) => roots.includes(item.id)))
      return { reason: 'A dossier change is still saving' };
    const load = { reason: 'Open it in the feed to move it.' };
    const byRank = () => {
      if (rows.some(row => !Number.isFinite(row.placement?.order_key))) return load;
      // The Dock has its own bounded page of saved positions. moveFromRail
      // checks those positions with Core before saving changes.
      const stacks = rows.map(row => ({ id: row.root_id, orderKey: row.placement.order_key }));
      if (way === 'up') stacks.reverse();
      const changes = moveOf(stacks, stacks.findIndex(stack => stack.id === picked.root_id), way);
      return changes ? { changes, dockRows: rows } : { reason: 'These positions cannot be reordered' };
    };
    if (rows.some(row => row.kept) || this.state.replyPlaces.size) return byRank();

    const entry = this.entryFor(picked.root_id), found = entry && stackOf(this.list, entry);
    const position = found && positionOf(found.stack);
    if (!position || position.root_id !== picked.root_id || position.below || !drawn(this.list, picked.root_id)) return byRank();
    const side = this.sideOf(found), step = way === 'up' ? -1 : 1;
    // Use the Dock order when the feed cannot represent either of its next rows.
    if ([0, 1].some(index => {
      const stack = side.stacks[side.index + (index + 1) * step];
      return (stack ? positionOf(stack)?.root_id : undefined) !== neighbors[index]?.root_id;
    })) return byRank();
    const changes = moveOf(side.stacks, side.index, way);
    if (!changes) return { reason: 'These positions cannot be reordered' };
    const stacks = changes.map(change => side.stacks.find(stack => stack.id === change.id));
    return { changes, heads: stacks.map(stack => this.placeOn(stack)),
      before: stacks.map(stack => positionOf(stack)?.order_key ?? stack.orderKey ?? stack.placed) };
  }

  // Dock roots need not have a card on this page. Resolve just the two
  // named roots, then fence the join and its inverse on their exact receipts.
  async prepareRailJoin(rows, current, titlesMatch) {
    const topic_id = this.archiveTopic, message_ids = rows.map(row => row.root_id);
    const [id, into] = message_ids;
    const { authority_id, authority_epoch } = this.authority();
    const available = () => {
      if (this.gone || !current() || this.archiveTopic !== topic_id) return false;
      const authority = this.authority();
      return authority.authority_id === authority_id && authority.authority_epoch === authority_epoch &&
        !message_ids.some(root => this.pending.has(root)) &&
        ![...this.doubts.values()].some(act => act.kind === 'stack.join' && message_ids.includes(act.item.id));
    };
    // A refresh can already show the restored row before our own split
    // receipt arrives. Keep Cancel available until its fence has settled.
    if (message_ids.some(root => this.pending.get(root)?.some(mark => mark.joined === null))) await this.chain;
    if (!available() || !topic_id || !id || !into || id === into) throw Error('These dossiers are unavailable to join');

    // Capture the source fence before enabling the question. A join and
    // split can leave both displayed rows and their positions unchanged.
    const changed = () => {
      if (!this.gone && current()) this.reread();
      throw Error('The Dossiers list changed. Open Join again.');
    };
    // Own these reads. An older in-flight view may predate the question.
    const inspect = async () => {
      if (!available()) changed();
      const answer = checkedView(await this.readNamed('stack_positions', { topic_id, message_ids }, { whileBusy: available }), this.instanceId);
      const positions = new Map(answer.items?.map(row => [row.message_id, row.stack_position]));
      if (!available() || answer.topic_id !== topic_id || positions.size !== 2 || rows.some(row => {
        const position = positions.get(row.root_id), place = row.placement;
        return position?.root_id !== row.root_id || position.trashed || Boolean(position.below) !== Boolean(row.kept) ||
          position.name?.text && position.name.text !== row.title ||
          !Number.isSafeInteger(position.join_revision) || position.join_revision < 0 ||
          !Number.isSafeInteger(position.name_revision) || position.name_revision < 0 ||
          place && (position.aside_revision !== place.aside_revision || position.order_key !== place.order_key ||
            place.place_revision !== undefined && position.place_revision !== place.place_revision);
      })) changed();
      return { revision: positions.get(id).join_revision,
        names: rows.map(row => positions.get(row.root_id).name_revision),
        unnamed: rows.filter(row => !positions.get(row.root_id).name?.text) };
    };
    const { revision, names, unnamed } = await inspect();
    const checkFallbacks = async () => {
      if (unnamed.length && (!await titlesMatch(unnamed) || !available())) changed();
    };
    await checkFallbacks();
    const verify = async () => {
      if (!available()) changed();
      // A visible root can already belong to a dossier outside this reader's
      // view. Only a prior split is safe to replace and then undo with null.
      if (revision > 0) {
        const named = checkedView(await this.readNamed('topic_messages', { topic_id, message_ids: [id] }, { whileBusy: available }), this.instanceId);
        const item = named.items?.[0];
        if (named.items?.length !== 1 || item?.id !== id || item.topic_id !== topic_id || item.withheld ||
            item.acts?.join_revision !== revision || item.acts.joined !== null) changed();
      }
      // Read the pair last, including after the extra check for a split.
      await checkFallbacks();
      const fresh = await inspect();
      if (fresh.revision !== revision || names.some((value, i) => value !== fresh.names[i]) ||
          fresh.unnamed.length !== unnamed.length || fresh.unnamed.some((row, i) => row !== unnamed[i])) changed();
    };
    return () => this.joinFromRail({ id, into, topic_id, revision, verify });
  }

  async joinFromRail({ id, into, topic_id, revision, verify }) {
    // Reserve the shortcut now. A slow read or receipt must not let ⌘Z
    // reverse the previous action or jump ahead of a later one.
    const source = join_revision => ({ id, topic_id, acts: { join_revision } });
    let inverse;
    const undo = this.remember(() => {
      this.confirmedAct('stack.join', inverse, { into: null }).then(() => {
        if (!this.gone) { this.arrange(); this.say('Put back'); }
      }).catch(error => { if (!this.gone && !(error instanceof ActFailure)) this.status(error); });
      return false;
    }, { kind: 'dock-move', ready: () => Boolean(inverse) });
    try {
      // Do not queue a verified pair behind a slow act. If another act
      // started during the read, check again once that one has settled.
      let previous;
      do {
        previous = this.chain;
        await previous;
        await verify();
      } while (previous !== this.chain);
      const receipt = await this.confirmedAct('stack.join', source(revision), { into });
      if (this.gone || !receipt.changed) return;
      inverse = source(receipt.join_revision);
      this.arrange();
      return undo;
    } finally {
      if (!inverse) undo.discard();
    }
  }

  async moveFromRail(plan, way) {
    if (!plan.current() || this.gone) return;
    const { changes, dockRows } = plan;
    let { heads, before } = plan;
    if (dockRows) {
      const topic_id = this.archiveTopic, message_ids = dockRows.map(row => row.root_id);
      const answer = checkedView(await this.readNamed('stack_positions', { topic_id, message_ids }), this.instanceId);
      if (this.gone || !plan.current()) return 'The Dossiers list changed. Try again.';
      const positions = new Map(answer.items?.map(row => [row.message_id, row.stack_position]));
      if (answer.topic_id !== topic_id || positions.size !== dockRows.length || dockRows.some(row => {
        const position = positions.get(row.root_id);
        return position?.root_id !== row.root_id || position.trashed || Boolean(position.below) !== Boolean(row.kept) ||
          position.order_key !== row.placement.order_key || position.aside_revision !== row.placement.aside_revision ||
          row.placement.place_revision !== undefined && position.place_revision !== row.placement.place_revision ||
          !Number.isSafeInteger(position.place_revision) || position.place_revision < 0;
      })) {
        this.reread();
        return 'The Dossiers list changed. Try again.';
      }
      heads = changes.map(({ id }) => ({
        id, topic_id, acts: { place_revision: positions.get(id).place_revision },
      }));
      before = changes.map(({ id }) => positions.get(id).order_key);
    }
    const moved = this.placeFromRail(changes, heads, before, way);
    this.arrange();
    return moved;
  }

  move(entry, way) {
    const found = stackOf(this.list, entry);
    if (!found) return;
    const side = this.sideOf(found), changes = moveOf(side.stacks, side.index, way);
    if (!changes) { this.say(way === 'up' ? 'Already at the top' : 'Already at the bottom'); return; }
    const heads = changes.map(change => this.placeOn(side.stacks.find(stack => stack.id === change.id)));
    const before = changes.map(change => {
      const stack = side.stacks.find(each => each.id === change.id);
      return positionOf(stack)?.order_key ?? stack.orderKey ?? stack.placed;
    });
    changes.forEach((change, index) => this.act('stack.place', heads[index], { key: change.key }));
    this.remember(() => {
      heads.forEach((item, index) => this.act('stack.place', item, { key: before[index] }));
      this.arrange();
      this.focusOn(entry.dataset.id);
    });
    this.arrange();
    this.focusOn(entry.dataset.id);
    this.say(`Moved ${way}, placed here by you`);
  }

  // The same writes as a move in the feed. A rail Undo only reverses the
  // writes Core recorded, using each receipt's revision as its fence.
  async placeFromRail(changes, heads, before, way) {
    const planned = changes.map(({ key }, index) => ({
      item: { ...heads[index], acts: { ...heads[index].acts } }, key, previous: before[index],
    }));
    const inverses = [];
    let settled = false;
    const restore = async () => {
      try {
        // A stale reversal of the picked dossier must leave its neighbor where it is.
        for (const { item, key } of inverses) await this.confirmedAct('stack.place', item, { key });
        if (!this.gone) this.say('Put back');
      } catch (error) {
        if (!this.gone && !(error instanceof ActFailure)) this.status(error);
      }
    };
    const undo = this.remember(() => {
      restore();
      return false;
    }, { kind: 'dock-move', ready: () => settled });
    try {
      // A refused first write does not send the neighbor's leg of a swap.
      for (const { item, key, previous } of planned) {
        await this.confirmedAct('stack.place', item, { key }, result => {
          if (result.changed) inverses.push({
            item: { ...item, acts: { ...item.acts, place_revision: result.place_revision } }, key: previous,
          });
        });
      }
      if (!this.gone && inverses.length) this.say(`Moved ${way}, placed here by you`);
    } catch (error) {
      if (!this.gone && !(error instanceof ActFailure)) this.status(error);
      return error.receipt?.error?.message ?? error.message;
    } finally {
      settled = true;
      if (!inverses.length) undo.discard();
    }
  }

  // A place is the dossier's, as its name is (item 550): it goes on its first
  // message, loaded or not, fenced on the place Core holds there, so loading
  // more of the dossier keeps it. A page whose Core sends no positions places
  // the head it shows.
  placeOn(stack) {
    const root = this.rootOf(stack);
    return root && 'place_revision' in root.position ? root.item : this.messages().get(stack.id);
  }
  // Let new replies move it takes away every place the dossier sorts by
  // (stack-order.mjs, gather): the one on its first message, and each one on
  // another of its messages that its position lists (places), set before
  // places went on the first message, loaded or not. ⌘Z puts each back, the
  // one set first first, as the positions list them the most recently set
  // first, so the one set last is set last again and still places the dossier.
  unplace(stack) {
    const position = positionOf(stack), first = this.placeOn(stack), listed = (position?.places ?? []).filter(each => each.message_id !== first.id).reverse();
    const held = listed.map(each => {
      if (!this.messages().has(each.message_id) && !this.standIns.has(each.message_id)) this.standIns.set(each.message_id, { id: each.message_id, acts: {} });
      const item = this.messages().get(each.message_id) ?? this.standIns.get(each.message_id);
      // A stand-in says which dossier it is in, so a place act on it not yet answered shows there (shownPlaces).
      if (!this.messages().has(item.id)) item.dossier = position.root_id;
      item.acts = laterActs(item.acts, { placed: each.placed, place_revision: each.place_revision });
      return item;
    });
    const items = [first, ...held.filter(item => typeof this.actsOf(item.id, item).placed === 'number')];
    const before = items.map(item => this.actsOf(item.id, item).placed ?? null);
    items.forEach(item => this.act('stack.place', item, { key: null }));
    this.remember(() => { items.forEach((item, index) => this.act('stack.place', item, { key: before[index] })); this.arrange(); });
    this.arrange(); this.say('Position reset, for you only');
  }
  // Resolve the exact visible neighbor without changing placement or joining.
  // A new visit retires this feed; a redraw/removal cannot retain its old entry.
  joinChoice(entry, way) {
    if (this.gone || !entry?.isConnected || !this.list.isConnected || !drawn(this.list, entry.dataset.id)) return null;
    const found = stackOf(this.list, entry);
    if (!found) return null;
    const side = this.sideOf(found), target = joinOf(side.stacks, side.index, way);
    if (side.index < 0 || !target) return null;
    const from = found.stack;
    // A proposal must not materialize or merge stand-ins into the feed.
    const root = stack => {
      const position = positionOf(stack), id = position?.root_id ?? stack.id;
      return this.messages().get(id) ?? this.standIns.get(id) ?? { id, acts: { join_revision: position?.join_revision ?? 0 } };
    };
    const source = root(from), destination = root(target);
    const topic = this.messages().get(entry.dataset.id)?.topic_id;
    if (!source || !destination || !topic || from.head.topic_id !== topic || target.head.topic_id !== topic) return null;
    const ids = new Set([source.id, destination.id]);
    if ([...ids].some(id => this.pending.get(id)?.some(mark => 'joined' in mark)) ||
        [...this.doubts.values()].some(act => act.kind === 'stack.join' && ids.has(act.item.id))) return null;
    const authority = this.authority(), acts = this.actsOf(source.id, source);
    const revision = this.messages().has(source.id) ? acts.join_revision ?? 0 : Math.max(acts.join_revision ?? 0, positionOf(from)?.join_revision ?? 0);
    const names = [from, target].map(stack => headOf(stack, { preview: dossierPreview }).name || 'Unnamed dossier');
    return { from: names[0], into: names[1], token: JSON.stringify([this.instanceId, topic, authority.authority_id, authority.authority_epoch,
      entry.dataset.id, source.id, from.id, dossierOf(from), destination.id, target.id, dossierOf(target),
      Boolean(positionOf(from)?.below), revision, acts.joined?.into ?? null, ...names]) };
  }
  join(entry, way, { anchor = this.doc.activeElement } = {}) {
    const choice = this.joinChoice(entry, way);
    if (!choice) { this.say('No current neighboring dossier to join. Read this dossier again.'); return; }
    const visible = node => {
      if (!node?.isConnected || !node.getClientRects?.().length) return false;
      for (let at = node; at; at = at.parentElement) if (at.hidden) return false;
      return true;
    };
    const section = stackOf(this.list, entry)?.section;
    const origin = visible(anchor) && (entry.contains(anchor) || section?.contains(anchor)) ? anchor
      : [entry.querySelector('.fold-line'), cardIn(entry)].find(visible);
    if (!origin) { this.say('Open Join from the visible dossier or message.'); return; }
    return openDossierJoin({ anchor: origin, canRestore: () => visible(origin), choice,
      current: () => visible(origin) ? this.joinChoice(entry, way) : null,
      commit: now => this.joinConfirmed(entry, way, now), say: words => this.say(words), doc: this.doc });
  }
  // The named choice delegates to the existing join owner, after rechecking.
  // A join from the keys, ⋯ or the phone's sheet shows where it went
  // (joinShown): the stack it goes into is drawn open, and the keys stay on the
  // message acted on, brought into view with its join line. ⌘Z puts back how
  // far that stack was folded too. A join from anyone else opens nothing.
  joinConfirmed(entry, way, choice) {
    if (!choice || this.joinChoice(entry, way)?.token !== choice.token) return;
    const found = stackOf(this.list, entry);
    if (!found) return;
    const side = this.sideOf(found), shows = joinShown(side.stacks, side.index, way, entry.dataset.id);
    if (!shows) { this.say(way === 'up' ? 'No stack above to join' : 'No stack below to join'); return; }
    const state = this.state, was = state.levels.get(shows.open), sent = state.sentRows.get(shows.open);
    // A dossier joins as a whole, as it is named and put aside (item 550): one whose first message the page has
    // not loaded is one stack of its branches here, and the join is sent for that first message, its loaded
    // messages shown at once where the stack it joins is, and back where they were at ⌘Z.
    const from = side.stacks[side.index], position = positionOf(from), root = position && position.root_id !== from.id ? this.rootOf(from) : null;
    const item = root?.item ?? this.messages().get(shows.act.id), before = this.actsOf(item.id, item).joined?.into ?? null;
    const members = root ? [from.head, ...from.replies].map(each => [each.id, this.messages().get(each.id)?.stack_position ?? null]) : [];
    const into = root && positionOf(joinOf(side.stacks, side.index, way));
    this.act('stack.join', item, { into: shows.act.into }, into ? members.map(([id]) => [id, { stack_position: into }]) : []);
    this.remember(() => {
      this.act('stack.join', item, { into: before }, members.map(([id, was]) => [id, { stack_position: was }]));
      if (was === undefined) state.levels.delete(shows.open); else state.levels.set(shows.open, was);
      if (sent) state.sentRows.set(shows.open, sent);
      this.arrange(); this.focusOn(item.id);
    });
    state.sentRows.delete(shows.open);
    state.levels.set(shows.open, shows.level);
    this.arrange();
    this.focusOn(shows.select, { above: [...this.list.querySelectorAll('.stack-join-line')].find(line => line.dataset.join === item.id) });
    this.say(`Joined to the stack ${way === 'up' ? 'above' : 'below'}, for everyone here`);
  }
  split(shownItem, { anchorId = null } = {}) {
    const item = this.messages().get(shownItem.id) ?? shownItem;
    // Discovery can read a newer revision than the loaded copy. Keep that
    // exact admitted fact; the existing command/retry owner still fences it.
    item.acts = laterActs(item.acts, shownItem.acts);
    const before = this.actsOf(item.id, item).joined?.into ?? null;
    if (!before) return;
    this.act('stack.join', item, { into: null });
    const focus = () => this.focusOn(this.entryFor(item.id) ? item.id : anchorId ?? item.id);
    this.remember(() => { this.act('stack.join', item, { into: before }); this.arrange(); focus(); });
    this.arrange(); focus();
    this.say('Split back out into its own stack, for everyone here');
  }
  splitSources(item, show) {
    const found = this.entryFor(item.id) && stackOf(this.list, this.entryFor(item.id));
    if (!found || !this.readNamed) return;
    const rootId = dossierOf(found.stack), current = () => {
      const entry = this.entryFor(item.id), now = entry && stackOf(this.list, entry);
      return !this.gone && Boolean(now) && dossierOf(now.stack) === rootId;
    };
    return openSplitSources({ instanceId: this.instanceId, topicId: item.topic_id, rootId, read: this.readNamed,
      current, show, labelOf: source => source.acts?.name?.text ?? dossierPreview(source), say: words => this.status(words),
      split: source => {
        if (!current()) return;
        const known = this.messages().get(source.id), acts = known && this.actsOf(source.id, known);
        if (acts && ((acts.join_revision ?? -1) > source.acts.join_revision ||
            acts.join_revision === source.acts.join_revision && acts.joined?.into !== source.acts.joined.into)) {
          this.status('This join changed. Open its menu again.'); return;
        }
        if (this.pending.get(source.id)?.some(mark => 'joined' in mark) || [...this.doubts.values()].some(act => act.kind === 'stack.join' && act.item.id === source.id)) {
          this.paintNotice(); return;
        }
        this.split(source, { anchorId: item.id });
      } });
  }
  foldCenterDossier(stack, level, focus = false) {
    const state = this.state;
    if (state.only || levelOf(state, stack.id) === level ||
        !stack.replies.length && stack.readerAskSeq == null && !this.earlierReplies?.(stack.dossier)) return false;
    this.hold(() => {
      setLevel(state, stack, level);
      this.arrange();
      if (focus) state.sections.get(stack.id)?.querySelector(':scope > .stack-toggle')?.focus({ preventScroll: true });
    }, null, { centerFold: stack.dossier });
    this.say(level === 'open' ? 'Dossier open' : 'Dossier folded');
    return true;
  }

  // Step its stack's fold. False at either end leaves the key to the panes.
  fold(entry, way) {
    const found = stackOf(this.list, entry);
    if (!found?.section) return false;
    const { stack } = found, state = this.state;
    if (this.singleDossierRoot && stack.dossier === this.singleDossierRoot)
      return this.foldCenterDossier(stack, way === 'fold' ? 'folded' : 'open', true);
    if (!stack.replies.length) return false;
    const now = { level: levelOf(state, stack.id) };
    const hasRecord = hasDossierRecord(state, stack);
    const next = foldStep(hasRecord && now.level === 'head' ? { level: 'folded' } : now, way);
    if (!next) return false;
    const apply = to => {
      setLevel(state, stack, to.level, { save: true });
      this.arrange(); this.focusOn(entry.dataset.id);
    };
    if (way === 'fold') this.acted(entry.dataset.id);
    apply(next);
    this.say(next.level === 'open' ? 'Original message and every reply shown' :
      hasRecord ? 'Dossier closed' : 'Latest and unread replies shown');
    return true;
  }

  dossierToFoldAfterSend(card) {
    const entry = entryOf(this.list, card);
    const stack = entry && this.stackFor(entry.dataset.id);
    if (!stack?.replies.length || this.state.only || this.state.savedLevels?.get(stack.id)?.view === 'chat' ||
        levelOf(this.state, stack.id) !== 'open' ||
        this.state.arrivalFolds.has(stack.id) || this.openedThisVisit?.has(dossierOf(stack))) return null;
    // A dossier that holds a message addressed to the reader stays open through a send.
    if (staysOpenAfterSend(this.state, stack)) return null;
    return dossierOf(stack);
  }

  closedRecordFor(id) {
    const stack = id && this.stackFor(id);
    return stack && stack.dossier !== this.singleDossierRoot && levelOf(this.state, stack.id) !== 'open' &&
      !this.state.recordOpen.has(stack.id) && hasDossierRecord(this.state, stack) ? stack : null;
  }
  keepClosedReplySource(id) {
    if (!this.closedRecordFor(id) || this.state.replySources.has(id) && this.state.peeked.has(id)) return false;
    this.state.replySources.add(id);
    this.state.peeked.add(id);
    return true;
  }
  keepClosedReplyReceipt(source, message) {
    if (!source || message?.reply_to !== source || !this.state.replySources.has(source) || !this.state.peeked.has(source)) return false;
    const stack = this.closedRecordFor(source);
    if (!stack) return false;
    const sent = this.state.sentRows.get(stack.id);
    if (sent === message.id || stack.replies.some(item => item.id === sent && item.seq >= message.seq)) return false;
    this.state.sentRows.set(stack.id, message.id);
    return true;
  }

  foldAfterSend(id, root, restore) {
    const entry = this.entryFor(id);
    if (!entry?.getClientRects().length || this.dossierToFoldAfterSend(entry) !== root) return;
    const stack = this.stackFor(id);
    let anchor = entry;
    foldInMotion(this.doc, () => anchor, () => {
      this.state.sentRows.set(stack.id, id);
      this.arrange();
      const pending = this.state.sections.get(stack.id)?.querySelector(':scope > .stack-pending-question');
      const sentRow = pending?.dataset.pendingQuestion === id ? pending : null;
      anchor = sentRow ?? this.entryFor(id);
      const card = sentRow ?? cardIn(anchor);
      if (!card?.getClientRects().length) return;
      if (sentRow) sentRow.tabIndex = -1;
      restore(card);
      card.focus({ preventScroll: true });
      if (sentRow) {
        if (this.doc.activeElement !== sentRow) {
          sentRow.removeAttribute('tabindex');
          return;
        }
        sentRow.dataset.sentFocus = '';
        const clearSentFocus = () => queueMicrotask(() => {
          // A paint can move the same keyed row and restore its focus.
          if (this.doc.activeElement === sentRow) return;
          delete sentRow.dataset.sentFocus;
          sentRow.removeAttribute('tabindex');
          sentRow.removeEventListener('blur', clearSentFocus);
        });
        sentRow.addEventListener('blur', clearSentFocus);
      }
    }, true);
  }
  replaceDossierReceipt(id) {
    const stack = this.stackFor(id);
    const sent = stack && this.state.sentRows.get(stack.id);
    if (!sent || sent === id) return;
    const receipt = stack.replies.find(item => item.id === id);
    const previous = stack.replies.find(item => item.id === sent);
    if (!receipt || !previous || receipt.seq <= previous.seq) return;
    // Other dossiers can retain receipts. Only a real replacement moves
    // rows and needs to capture and restore the reader's position.
    this.hold(() => {
      if (this.entryFor(sent)?.contains(this.doc.activeElement)) this.state.reading.add(sent);
      this.state.sentRows.set(stack.id, id);
      this.arrange();
    }, null, { incoming: true });
  }

  // Folds a message to its one-line row (on true) or unfolds it, for the
  // reader on every device: their own act in Core (message.fold), shown at
  // once. A starred message is not folded. ⌘Z puts it back; focus: the message
  // takes the focus, so ⌘Z is at hand (not on a phone's swipe).
  setFold(item, on, { focus = true, undoable = true, readerView = null, chatClick = false } = {}) {
    const acts = item && this.actsOf(item.id, item);
    const closeReply = on && item && this.captureEmptyReply?.(item.id);
    const retained = on && item && !readerView && canRetainFold(this, item.id, Boolean(closeReply));
    if (on && acts?.folded && !acts.starred) {
      if (retained) {
        const fold = this.retainExplicitFold(item.id);
        if (undoable) this.remember(() => {
          if (!fold.restore()) return false;
          this.arrange();
        });
        return this.applySavedFold(item, focus, closeReply);
      }
      if (this.hasOpenCardReply(item.id) && this.closeReplyToFold) {
        if (!readerView && canRetainFold(this, item.id, true)) return this.refuseFold('Close the reply before folding the message', item);
        const doc = this.list.ownerDocument, active = doc.activeElement;
        return Promise.resolve(this.closeReplyToFold(item.id, hide => {
          const current = this.actsOf(item.id, item);
          if (!current.folded || current.starred) { hide(); return false; }
          return this.applySavedFold(item, focus && (doc.activeElement === active || doc.activeElement === doc.body), hide);
        })).then(Boolean, error => this.refuseFold(error.message));
      }
      if (this.state.peeked.has(item.id) || this.state.reading?.has(item.id) || this.state.landingPeeks?.has(item.id)) {
        this.captureEmptyReply?.(item.id)?.();
        return this.applySavedFold(item, focus);
      }
    }
    const reason = this.foldReason(item, on);
    if (reason) return this.refuseFold(reason, item, readerView);
    if (Boolean(acts.folded) === on) return false;
    const fold = retained ? this.retainExplicitFold(item.id) : null;
    if (on) this.releaseFoldPeek(item.id);
    else this.state.peeked.delete(item.id);
    let undo;
    const sent = this.act('message.fold', item, { folded: on }, [], {
      committed: () => {
        fold?.commit();
        if (closeReply && this.actsOf(item.id, item).folded && closeReply()) this.arrange();
      },
      refused: () => {
        if (undo) this.discardUndo(undo);
        if (fold?.restore()) this.arrange();
      },
    });
    if (undoable) this.remember(() => { this.setFold(item, !on, { undoable: false }); });
    undo = undoable ? this.undos.at(-1) : null;
    const paintReply = chatClick ? this.prepareReplyFold(item.id) : null;
    if (on) this.paintMessageFold(item.id, focus, null, paintReply);
    else {
      const change = paintReply ? () => this.hold(paintReply, null, { stableRows: true }) : () => this.arrange();
      foldInMotion(this.list.ownerDocument, () => this.cardEntryFor(item.id), change, false);
      if (focus) this.focusOn(item.id);
    }
    this.say(on ? item.yours?.note === true ? NOTE_FOLD : 'Folded to one line, for you only' : 'Unfolded');
    return sent;
  }
  toggleFold(item, { focus = true } = {}) {
    if (!item) return false;
    const acts = this.actsOf(item.id, item);
    const on = !acts.folded || (!acts.starred && (this.hasOpenCardReply(item.id) || this.state.peeked.has(item.id) || canRetainFold(this, item.id)));
    return this.setFold(item, on, { focus });
  }
  // Keep this row for the visit. Undo or a permanent refusal restores the
  // previous presentation only while this gesture still owns it.
  retainExplicitFold(id) {
    const { explicitReplyFolds: folds, peeked, reading, landingPeeks, replySources, pendingPeeks } = this.state;
    const shownBy = [peeked, reading, landingPeeks, replySources, pendingPeeks].filter(set => set?.has(id));
    const mark = { previous: folds.get(id), rolledBack: false };
    folds.set(id, mark);
    return {
      commit: () => { mark.previous = undefined; },
      restore: () => {
        mark.rolledBack = true;
        if (folds.get(id) !== mark) return false;
        let previous = mark.previous;
        while (previous?.rolledBack) previous = previous.previous;
        if (previous) folds.set(id, previous); else folds.delete(id);
        for (const set of shownBy) set.add(id);
        return true;
      },
    };
  }
  hasOpenCardReply(id) { return cardIn(this.cardEntryFor(id))?.getAttribute('data-card-reply') != null; }
  prepareReplyFold(id) {
    const entry = this.entryFor(id), messages = this.messages(), item = messages.get(id);
    if (!entry || !item) return null;
    const current = { ...item, acts: this.actsOf(id, item) };
    const paint = prepareChatBubbleFold(this.list, entry, current, messages);
    if (!paint) return null;
    return () => {
      paint();
      this.drawn.set(id, JSON.stringify(current.acts));
      this.paintFoldedThumb(cardIn(entry), current);
    };
  }
  paintMessageFold(id, focus, hideReply = null, paintReply = null) {
    const floating = this.floatingEntry?.(id)?.isConnected;
    const entry = () => this.cardEntryFor(id);
    const paint = () => {
      if (!floating) stopFoldTranslation(entry());
      hideReply?.();
      if (paintReply) paintReply();
      else this.arrange();
      if (focus && (!paintReply || this.doc.activeElement !== cardIn(entry()))) this.focusOn(id);
    };
    // Restore the acted card's top, with temporary scroll room if the feed
    // shrank past it. The focus transfer inside the hold needs no reveal.
    const change = floating ? paint : () => this.cardAct(id, paint, null, { folding: true, stableRows: Boolean(paintReply) });
    foldInMotion(this.list.ownerDocument, entry, change, true,
      { afterHold: !floating && this.acting });
  }
  releaseFoldPeek(id) {
    this.state.peeked.delete(id);
    this.state.reading?.delete(id);
    this.state.landingPeeks?.delete(id);
  }
  applySavedFold(item, focus, hideReply = null) {
    const timing = timingCall(this, 'beginTiming', 'fold');
    this.releaseFoldPeek(item.id);
    this.paintMessageFold(item.id, focus, hideReply);
    if (item.yours?.note === true) this.say(NOTE_FOLD);
    finishPaint(timing, 'fold_dom');
    return true;
  }
  foldReason(item, on) {
    if (!item) return 'Nothing to fold here';
    if (!on) return null;
    const acts = this.actsOf(item.id, item);
    if (acts.starred) return STARRED_FOLD_REASON;
    if (!acts.folded) return null;
    return item.yours?.note === true ? NOTE_FOLD : 'Already folded.';
  }
  starredFoldSurface(item, readerView, card) {
    if (!item || !this.actsOf(item.id, item).starred) return null;
    if (readerView && !readerView.card) {
      const surface = readerView.sourceBody;
      const source = readerView.source;
      const current = () => !this.gone && readerView.dialog.open && readerView.source === source &&
        source?.source_ref?.id === item.id && !readerView.presentation?.sourceUnavailable &&
        !readerView.presentation?.availabilityUnconfirmed && this.actsOf(item.id, item).starred;
      return { surface, host: surface?.closest('.reading-pane'), star: readerView.$('reader-star'), current };
    }
    const base = card ?? cardIn(this.cardEntryFor(item.id));
    const floatingRoot = base?.hasAttribute?.('data-floating-root') || base?.parentElement?.hasAttribute?.('data-floating-root');
    const surface = floatingRoot ? (base.querySelector(':scope > .designed-card:not([hidden]), :scope > .message-preview') ?? base) : base;
    return { surface, host: base, header: lineOf(base), star: base?.querySelector('.card-star'),
      current: () => !this.gone && base?.isConnected && this.actsOf(item.id, item).starred };
  }
  starredDrag(item, readerView = null, card = null) {
    const target = this.starredFoldSurface(item, readerView, card);
    return target?.current() ? starredFoldDrag(target.surface, target.current) : null;
  }
  starredDragAt(target) {
    if (target?.closest?.('#reader')) return null;
    const entry = entryOf(this.list, target);
    if (!entry || entry.closest('.reply-stack') && target.closest?.('.stack-head,.stack-toggle')) return null;
    return this.starredDrag(this.messages().get(entry.dataset.id), null, cardIn(entry));
  }
  refuseFold(reason, item, readerView) {
    const feedback = this.starredFoldFeedback;
    const target = feedback && reason === STARRED_FOLD_REASON ? this.starredFoldSurface(item, readerView) : null;
    const shown = target && feedback.show({ ...target, unstar: () => this.star(item),
      announcement: readerView ? reason : null });
    if (!shown) {
      this.status(reason);
      readerView?.notice(reason);
    }
    this.say(reason);
    return false;
  }
  // A link, search or Starred drew message id where its dossier sits, though
  // the dossier is put below More (reply-stacks.mjs, reveal; item 426). The
  // page reads Core's places again, and the dossier holds there while Core
  // holds it at the place that read finds, not one the page held from before
  // a move it had not yet heard of. A read that fails leaves the place the
  // page held when the link was followed. A move made here meanwhile (mark
  // no longer the one kept) has ended it already.
  landedBelow(id, mark) {
    this.refreshPositions().then(() => true, () => false).then(read => {
      if (this.state.here.get(id) !== mark) return;
      const found = stackOf(this.list, this.entryFor(id)), position = found && positionOf(found.stack);
      if (read && position?.below) mark.place = placeOf(position);
      mark.pending = false;
      this.arrange();
    });
  }
  // A press on a folded message's row (reply-stacks.mjs).
  unfoldId(id, options) {
    const item = this.messages().get(id);
    if (item) this.setFold(item, false, options);
  }
  // A click on the header of a message a dossier shows whole (reply-stacks.mjs,
  // headerClick, item 471): it folds, as x does; a starred one stays open.
  foldId(id, options) {
    const item = this.messages().get(id);
    if (!item) return;
    this.setFold(item, true, options);
  }
  // Option held with a swipe right (item 472): the message and every message
  // before it in its dossier fold, each for the reader alone as a plain fold
  // does (a starred one stays open), those the page has not loaded too. One
  // command (message.fold_through): Core finds the dossier's messages and says
  // which it folded. The ones in the stack shown fold at once; ⌘Z unfolds every
  // one it folded.
  foldThrough(stack, item) {
    const run = [stack.head, ...stack.replies], upTo = run.findIndex(each => each.id === item.id);
    const shown = [], retained = new Map(), replies = new Map();
    for (const member of run.slice(0, upTo + 1)) {
      const each = this.messages().get(member.id) ?? member, id = each.id;
      const acts = this.actsOf(id, each);
      if (acts.starred) continue;
      const close = this.captureEmptyReply?.(id);
      if (canRetainFold(this, id, Boolean(close))) {
        retained.set(id, this.retainExplicitFold(id));
        this.releaseFoldPeek(id);
      }
      if (!acts.folded) {
        shown.push([id, { folded: true }]);
        this.state.peeked.delete(id);
      }
      if (close && (!acts.folded || retained.has(id))) replies.set(id, { close, saved: acts.folded });
    }
    const restore = () => {
      let changed = false;
      for (const fold of retained.values()) changed = fold.restore() || changed;
      if (changed) this.arrange();
    };
    let finish, refuse, undo;
    const settled = new Promise((resolve, reject) => { finish = resolve; refuse = reject; });
    const committed = result => {
      const folded = new Set(result.folds.map(entry => entry.message_id));
      let closed = false;
      for (const [id, { close, saved }] of replies) {
        if ((saved || folded.has(id)) && this.actsOf(id).folded && close()) closed = true;
      }
      if (closed) this.arrange();
      finish(result);
    };
    this.act('message.fold_through', item, {}, shown, { committed, refused: error => {
      if (undo) this.discardUndo(undo);
      restore();
      refuse(error);
    } });
    const folded = settled
      .then(result => result.folds.map(({ message_id }) => this.messages().get(message_id) ?? this.standIns.get(message_id)));
    folded.then(each => {
      for (const one of each) this.settled(one.id);
      const count = new Set([...each.map(one => one.id), ...retained.keys()]).size;
      this.say(!count ? 'Nothing to fold' : each.some(one => one.yours?.note === true) ?
        'Folds saved; messages with your private notes stay whole' : count === 1 ?
          'Folded to one line, for you only' : `${count} messages folded to one line, for you only`);
    }, () => {});
    if (retained.size) {
      this.remember(() => folded.then(each => {
        for (const one of each) this.setFold(one, false, { focus: false, undoable: false });
        restore();
      }, () => {}));
    } else {
      this.remember(() => folded.then(each => { for (const one of each) this.setFold(one, false, { focus: false, undoable: false }); }, () => {}));
    }
    undo = this.undos.at(-1);
    this.cardAct(item.id, () => {
      stopFoldTranslation(this.entryFor(item.id));
      this.arrange();
    }, null, { folding: true });
    return true;
  }
  // The explicit gesture is saved through the same queue/retry/refusal path
  // as other personal acts. Undo restores the prior stored preference (null
  // means the applicable default), never a temporary link reveal or quiet head.
  setDossierView(stack, view) {
    const root = this.rootOf(stack);
    if (!root || !root.position.view || !('level_revision' in root.position)) {
      this.say('Read this dossier again before changing its saved view');
      this.reread(); return false;
    }
    this.act('stack.level', root.item, { view }, [], { quiet: true });
    this.arrange();
    return true;
  }
  setDossierLevel(stack, level, { undoable = true } = {}) {
    if (stack?.dossier === this.singleDossierRoot && this.singleDossierRoot) return;
    if (level === 'open') (this.openedThisVisit ??= new Set()).add(dossierOf(stack));
    const root = this.rootOf(stack);
    this.state.levels.delete(stack.id);
    if (!root || !('level_revision' in root.position)) {
      this.say('Read this dossier again before changing its saved view');
      this.reread(); return false;
    }
    const before = this.actsOf(root.item.id, root.item).level ?? null;
    this.act('stack.level', root.item, { level }, [], { quiet: true });
    if (undoable) this.remember(() => {
      const current = this.state.stacks.find(each => positionOf(each)?.root_id === root.item.id);
      if (!current) { this.say('Read this dossier again before restoring its saved view'); this.reread(); return false; }
      this.setDossierLevel(current, before, { undoable: false }); this.arrange();
    });
    return true;
  }
  // A dossier's first message, as Core last said where it is, and the
  // dossier's position: the loaded message, else one standing in for it that
  // holds what the position says of its aside and its name. Null where Core
  // sent no position.
  rootOf(stack) {
    const root = positionOf(stack)?.root_id;
    const current = this.state.stacks.find(each => positionOf(each)?.root_id === root) ?? stack;
    const position = positionOf(current);
    if (!position) return null;
    if (!this.messages().has(root) && !this.standIns.has(root)) this.standIns.set(root, { id: root, acts: {} });
    const item = this.messages().get(root) ?? this.standIns.get(root);
    // A stand-in also holds the revisions its join and place are fenced on (item 550): a dossier's first message is
    // joined and placed by it.
    item.acts = laterActs(item.acts, { aside: position.through, aside_keep: position.aside_keep, aside_until_ms: position.aside_until_ms,
      aside_revision: position.aside_revision, archived_by: position.archived_by, aside_done: position.aside_done,
      ...('level_revision' in position ? { level: position.level, level_revision: position.level_revision,
        ...(position.view && { view: position.view }) } : {}),
      ...('name_revision' in position ? { name: position.name, name_revision: position.name_revision } : {}),
      ...(!this.messages().has(root) && 'join_revision' in position ? { join_revision: position.join_revision } : {}),
      ...(!this.messages().has(root) && 'place_revision' in position ? { placed: position.placed, place_revision: position.place_revision } : {}) });
    return { item, position };
  }
  // What the Reader's archive button offers for the dossier a message is in
  // (item 378): Archive, or Bring back once it is there, the same act
  // as ⋯'s (setAside). The act moves Core's whole dossier. A drawn subset
  // never supplies the total on its own.
  asideOffer(id) {
    const stack = this.state.stacks.find(each => each.id === id || each.replies.some(item => item.id === id));
    const position = stack && positionOf(stack);
    if (!position) return null;
    const dossierCount = asideMessageCount(this, position);
    return { stack, below: position.below, count: dossierCount };
  }
  canKeepDossier(stack) {
    const position = !this.gone && (this.keepArchivedStarred || this.dockShortcuts) && stack && positionOf(stack);
    return Boolean(position && !position.below && !position.trashed &&
      !this.pending.get(position.root_id)?.some(mark => 'aside' in mark));
  }
  keepDossier(stack, { keyboard, phoneSwipe, desktopSwipe } = {}) {
    if (!this.canKeepDossier(stack)) return false;
    return this.cardAct(stack.id, () => this.setAside(stack, true, {
      keep: true, keyboard, phoneSwipe, desktopSwipe, noticeWhenKept: Boolean(phoneSwipe),
    }));
  }
  // A hidden structural question still belongs to its surviving dossier.
  // Resolve it from the existing projection, without another record or cache.
  stackFor(id) {
    const holds = stack => stack.head.id === id || stack.replies.some(item => item.id === id);
    return this.state.stacks.find(holds) ?? this.state.stacks.find(stack =>
      stack.dossier === id || stack.sourceStack && holds(stack.sourceStack)) ?? null;
  }
  // A Waiting on you link requests the cover for this visit. Leave the
  // reader's saved level alone, including an explicitly opened Record.
  foldForCover(id) {
    const stack = this.stackFor(id);
    if (!stack || this.state.only) return;
    // A folded dossier may still have temporary peeks or unread holds.
    setLevel(this.state, stack, 'folded');
    this.arrange();
  }
  // A landing keeps an ordinary message's exact card. A structural question
  // omitted by the projection takes the first eligible visible card instead.
  landingEntry(id) {
    const stack = this.stackFor(id);
    if (!stack) return null;
    const items = [stack.head, ...stack.replies], only = shownView(this.state).only;
    const target = items.find(item => item.id === id) ?? items.find(item => !only || only(item));
    return target ? this.entryFor(target.id) : null;
  }
  // The name of the dossier a message is in, as its tab shows it (item 561):
  // the name typed or minted, or, for a dossier nobody named, its first line.
  // Null for a message of its own nobody named (a stack of one, which shows no
  // tab), for one no stack drawn holds, and (item 550) for a dossier nobody
  // named whose first message is not loaded, as no line on the page is its
  // first message's (app.mjs, readerDossierName).
  dossierName(id) {
    const stack = this.stackFor(id);
    if (!stack) return null;
    const head = headOf(stack, { preview: dossierPreview });
    // A projected reply head already has its shown neutral name. Looking up
    // its hidden root would replace that name with the withdrawn words.
    return head.typed?.text || (stack.sourceStack || stack.replies.length && stack.dossier === stack.head.id ? head.name : '') || null;
  }
  // The cover of the dossier a message is in, as its folder shows it (item 624, stackCover: from its place when its
  // first message is not loaded), with the topic its links go to and the dossier's first message (rootId); null for a
  // message on its own unless alone is requested (the Reader), one no stack
  // drawn holds, and a dossier with no cover.
  dossierCover(id, { alone = false } = {}) {
    const stack = this.state.stacks.find(each => each.id === id || each.replies.some(item => item.id === id))
      ?? this.state.stacks.find(each => positionOf(each)?.root_id === id);
    const candidate = stack ? stackCover(stack, { alone: true }) : null;
    const cover = candidate?.items?.length ? candidate : stack ? stackCover(stack, { alone }) : null;
    if (!cover) return null;
    const rootId = positionOf(stack)?.root_id ?? stack.head.id;
    const result = { cover, topicId: stack.head.topic_id, rootId };
    const naming = stackName(stack);
    if (naming?.by) result.namer = naming.by;
    if (naming?.text) result.dossierName = naming.text;
    // An unnamed single message has a feed header but no Reader tab name.
    else if (!stack.replies.length && stack.head.id === rootId && !stack.sourceStack) {
      const title = dossierPreview(stack.head);
      if (title) result.dossierName = title;
    }
    if (stack.head.id === rootId && stack.head.whisper === true) result.privateRoot = true;
    return result;
  }
  // The archive shelf, at the foot of the right rail: none where the page has no right rail, and
  // there the feed keeps its own Archived (N).
  trashChoice(stack, position) {
    return { id: position.root_id, topic_id: stack.head.topic_id, body: stack.head.body,
      acts: { trashed: position.trashed, trash_revision: position.trash_revision } };
  }
  async trashStack(stack, dossierTitle) {
    const position = positionOf(stack);
    if (!position || this.gone) return;
    const id = position.root_id, topic_id = stack.head.topic_id;
    try {
      let item = this.trashChoice(stack, position);
      if (stack.archivedProjection) {
        const page = checkedView(await this.readNamed('topic_messages', { topic_id, message_ids: [id] }), this.instanceId);
        if (this.gone) return;
        item = page.items?.[0];
        if (page.items?.length !== 1 || item?.id !== id || item.topic_id !== topic_id || item.withheld ||
            item.stack_position?.root_id !== id) throw Error('The dossier changed. Open its menu again.');
      }
      const center = stack.archivedProjection ? null : this.singleDossierWorkflow?.dismissal(id);
      this.setTrash(item, true, { through: this.observedThrough(id, position.at.messages), dossierTitle, center });
    } catch (error) { if (!this.gone) this.status(error); }
  }
  setTrash(item, trashed, { undoable = true, through, undoKind, restored, dossierTitle, projected = false, center, settle } = {}) {
    if (this.gone || this.trashPending(item.id, 'stack.trash', 'trashed')) return false;
    if (!this.messages().has(item.id) && !this.standIns.has(item.id)) {
      this.standIns.set(item.id, { id: item.id, acts: {} });
    }
    let saved, dismiss;
    const title = undoable && (dossierTitle || this.dossierName(item.id) || item.stack_position?.name?.text || dossierPreview(item) || 'Dossier');
    const undo = undoable ? this.remember((_at, report) => {
      dismiss?.();
      this.setTrash(saved, !saved.acts.trashed, { undoable: false, projected, restored: result => {
        if (!result.trashed) center?.restored();
        report?.(result.trashed ? `Moved “${title}” to Trash` : `Took “${title}” out of Trash`, title);
      } });
      return false; // Trash announces the reversal on confirmation.
    }, { kind: undoKind, ready: () => Boolean(saved) }) : null;
    const undoEntry = settle && this.undos.at(-1);
    this.act('stack.trash', item, { trashed, ...(through !== undefined && { through }) }, [], {
      quiet: true, projected,
      recorded: undo ? result => {
        if (result.changed && Number.isSafeInteger(result.trash_revision) && !this.gone)
          saved = { ...item, acts: { trashed: result.trashed, trash_revision: result.trash_revision } };
        else undo.discard();
        // Settling the act can remove the section and clear the selection
        // before committed runs. Start from this same durable receipt.
        if (result.trashed && !this.gone) center?.commit(result).catch(this.status);
      } : null,
      refused: () => {
        undo?.discard();
        settle?.(false);
        // A fresh read may have removed the section during the write.
        // Projected refusals do not force a reread to revisit that fallback.
        if (center && !this.gone) this.singleDossierWorkflow?.view.notify();
      },
      committed: result => {
        settle?.(result.trashed);
        if (this.gone) return;
        this.shelf?.trashChanged(result, projected);
        this.press.after('stacks', () => this.arrange());
        this.say(trashed ? 'Moved to Trash' : 'Moved out of Trash');
        if (result.changed) {
          if (saved) {
            const show = () => {
              if (this.gone || undoEntry && !this.undos.includes(undoEntry)) return;
              dismiss = this.showDossierUndo(result.trashed ? `Moved “${title}” to Trash` : `Took “${title}” out of Trash`, undo, title, item.id);
            };
            if (!settle || !this.singleDossierWorkflow?.defer('trash-notice:' + item.id, show)) show();
          }
          restored?.(result);
        }
      },
    }).catch(error => {
      if (!(error instanceof ActFailure)) settle?.(false);
      if (!projected && !this.gone) this.shelf?.trash?.reload();
    });
    return true;
  }
  trashPending(id, kind, field) {
    return this.pending.get(id)?.some(mark => field in mark) ||
      [...this.doubts.values()].some(act => act.kind === kind && act.item.id === id);
  }
  actOnTrash(row, choice) {
    const item = { id: row.message_id, topic_id: this.archiveTopic, body: row.excerpt,
      acts: { trashed: true, trash_revision: row.trash_revision, starred: row.starred, star_revision: row.star_revision } };
    if (choice === 'restore') return this.setTrash(item, false, { dossierTitle: row.name });
    if (this.gone || this.trashPending(item.id, 'message.star', 'starred')) return;
    this.act('message.star', item, { starred: !row.starred }, [], { quiet: true, committed: result => {
      if (this.gone) return;
      this.shelf?.trash?.learnStar(result);
      this.say(result.starred ? 'Starred, for you only' : 'Star taken off');
    } }).catch(() => { if (!this.gone) this.shelf?.trash?.reload(); });
  }
  archiveShelf() {
    // The startup paint can stage an inert feed. Its rail controls open with
    // the rest of the feed once the composer has checked saved writing.
    if (this.list.inert) return null;
    if (!this.shelf && !this.list.ownerDocument.getElementById('things')) return null;
    // Brought back from the shelf, the dossier keeps the keys, as the feed's own Bring back does.
    this.shelf ??= new ArchiveShelf({ doc: this.list.ownerDocument, focusOpenHeading: this.focusOpenHeading,
      unread: this.unread, nameOf: this.nameOf, afterRead: () => this.press.over(),
      readTags: this.archiveTopic && this.readNamed && this.tagSwitches ? async cursor => {
        const topicId = this.archiveTopic;
        const page = checkedView(await this.readNamed('dossier_topic_tags', {
          topic_id: topicId, ...(cursor === null ? {} : { cursor }),
        }), this.instanceId);
        if (page.topic_id !== topicId) throw Error('Could not confirm the topic’s tags.');
        return confirmTagPage(page, { previous: cursor });
      } : null,
      tagFailed: this.status, tagArchived: this.tagArchived, tagSwitches: this.tagSwitches, filingItem: this.archiveFiling,
      readTrash: this.archiveTopic && this.readNamed ? async cursor => {
        const topicId = this.archiveTopic, limit = TRASH_PAGE_SIZE;
        const page = checkedView(await this.readNamed('dossier_trash', {
          topic_id: topicId, limit, ...(cursor === null ? {} : { cursor }),
        }), this.instanceId);
        const next = page.next_cursor;
        if (page.topic_id !== topicId || !Array.isArray(page.items) || page.items.length > limit ||
            page.items.some(item => !item || typeof item.message_id !== 'string' || !item.message_id ||
              typeof item.name !== 'string' || typeof item.excerpt !== 'string' || typeof item.withheld !== 'boolean' ||
              !Number.isSafeInteger(item.trash_revision) || item.trash_revision < 1 ||
              !Number.isSafeInteger(item.star_revision) || item.star_revision < 0 || typeof item.starred !== 'boolean' ||
              item.unread !== undefined && (!Number.isSafeInteger(item.unread) || item.unread < 0)) ||
            next !== null && (!Number.isSafeInteger(next) || next < 1 || cursor !== null && next >= cursor))
          throw Error('Could not confirm the trashed dossiers.');
        return page;
      } : null,
      readTrashCounts: this.archiveTopic && this.readNamed ? async ids => {
        const topicId = this.archiveTopic, requested = new Set(ids);
        const answer = checkedView(await this.readNamed('dossier_trash', { topic_id: topicId, message_ids: ids }), this.instanceId);
        if (answer.topic_id !== topicId || !Array.isArray(answer.items) ||
            answer.items.some(item => !item || !requested.delete(item.message_id) ||
              !Number.isSafeInteger(item.unread) || item.unread < 0))
          throw Error('Could not confirm unread counts for the trashed dossiers.');
        return answer.items;
      } : null,
      read: this.archiveTopic && this.readNamed ? async (cursor, tag, fold) => {
        const topicId = this.archiveTopic;
        const page = checkedView(await this.readNamed(tag ? 'dossier_archive_by_tag' : 'dossier_archive', {
          topic_id: topicId, limit: 24, ...(fold && { fold }), ...(tag ? { name: tag.name } : {}), ...(cursor ? { cursor } : {}),
        }), this.instanceId);
        if (page.topic_id !== topicId || tag && page.key !== tag.key ||
            !Array.isArray(page.items) || page.items.length > 24 ||
            fold && page.items.some(item => Boolean(item.aside_done) !== (fold === 'done')) ||
            page.next_cursor !== null && !Array.isArray(page.next_cursor) ||
            page.remaining !== null && (!Number.isSafeInteger(page.remaining) || page.remaining < 0))
          throw Error('Could not confirm the archived dossiers.');
        if (page.tag_folds !== undefined) confirmTagPage(page.tag_folds, { limit: 6 });
        const count = page.tag_folds?.selected_count;
        if (tag && !cursor && (count?.key !== tag.key || !Number.isSafeInteger(count?.count) ||
            count.count < 0 || count.count > 100 || typeof count.count_more !== 'boolean'))
          throw Error('Could not confirm the selected tag count.');
        return page;
      } : null,
      moveToTrash: (stack, title) => this.trashStack(stack, title),
      replyItem: this.replyToDossier && ((stack, anchor) => {
        const id = dossierOf(stack), item = this.messages().get(id) ?? stack.head;
        if (this.canReplyToDossier() && !item.withheld && !item.removal && !item.withdrawal && !isDismissOnlyMessage(item, this.viewer)) {
          const source = { ...item, id, topic_id: this.archiveTopic, stack_position: positionOf(stack) };
          return dossierReplyMenuItem(() => this.replyToDossier(source, anchor));
        }
      }),
      markDone: (stack, title, focusNode) => this.markDone(stack, { dossierTitle: title, focusNode }),
      trashAction: (row, choice) => this.actOnTrash(row, choice),
      allows: row => {
        const queued = this.pending.get(row.message_id)?.at(-1);
        const held = this.standIns.get(row.message_id)?.acts;
        return queued?.aside !== null && !(held?.aside_revision > row.aside_revision && held.aside === null);
      },
      restore: (stack, dossierTitle) => {
        const committed = stack.archivedProjection || this.shelf?.inPanel() ? () => {
          if (this.gone) return;
          this.shelf?.refresh();
          this.landArchive(dossierOf(stack), !stack.archivedProjection);
        } : null;
        if (!this.setAside(stack, false, { committed, dossierTitle })) return;
        // A new mark on the replica promises the feed's same exact-message
        // read, not just a restored dossier whose unread reply is still folded.
        const mark = this.state.sections?.get(stack.id)?.querySelector('.stack-new-action');
        if (mark) this.newest(stack, mark);
      }, undo: () => this.undo(),
      changed: drawn => { this.state.shelved = drawn; if (drawn) this.state.moreOpen = false; this.arrange(); this.moreChanged(); } });
    this.shelf.setAvailable(this.archiveAvailable !== false);
    return this.shelf;
  }
  observedThrough(root, boundary) {
    return [...this.messages().values()]
      .reduce((newest, each) => (each.stack_position?.root_id === root ? Math.max(newest, each.seq) : newest), boundary);
  }
  // A live read can remove the old section before a positions read can
  // project showingDoneAnswer. The pending choice still owns its Undo.
  holdingDoneChoice(root) {
    const choice = this.centerChoice;
    if (!choice || choice.root !== root) return false;
    const feedback = answerFeedback(this.doc, choice.askId, this.viewer, choice.revision);
    return feedback?.phase === 'sending' || Boolean(feedback?.showingSaved);
  }
  prepareDoneChoice(askId, group, current) {
    const stack = this.stackFor(askId), before = stack && positionOf(stack);
    if (!before || before.trashed) return null;
    const root = before.root_id;
    const center = this.singleDossierWorkflow?.dismissal(root);
    if (before.below && !center) return null;
    if (center) this.centerChoice = { root, askId, revision: this.messages().get(askId)?.revision ?? 1 };
    const focus = this.doc.activeElement;
    const handOff = group?.contains(focus) && this.list.contains(group) ? this.focusAfterDossier(root) : null;
    const departure = this.archiveShelf()?.departing(this.state.sections?.get(stack.id));
    const finishReading = this.captureArchive?.(root, this.observedThrough(root, before.at.messages));
    const commit = result => {
      const { archived, choice, topic_id: topicId } = result;
      if (this.gone || !current() || archived.root_id !== root || topicId !== stack.head.topic_id ||
          !Number.isSafeInteger(archived.aside_revision) || archived.aside_revision <= before.aside_revision ||
          !Number.isSafeInteger(archived.through) || archived.through < before.at.messages) return;
      const done = { ask_id: askId, reply_id: choice.reply_id };
      const latest = this.rootOf(stack)?.position;
      if (!latest || latest.trashed || latest.aside_revision >= archived.aside_revision && !matchesDone(latest, done) ||
          latest.aside_revision < archived.aside_revision && latest.at.messages > archived.through) return;

      const placements = this.railPlacements ??= new Map();
      if (latest.aside_revision < archived.aside_revision) {
        placements.set(root, { ...archived, aside_keep: false, aside_done: done });
      }
      const shelf = this.archiveShelf();
      this.cardAct(stack.id, () => {
        for (const item of this.messages().values()) {
          if (item.stack_position?.root_id !== root) continue;
          this.state.here.delete(item.id);
          this.state.peeked.delete(item.id);
          this.state.landingPeeks.delete(item.id);
        }
        shelf?.putAway(stack.id);
        closeUp(this.list, () => this.arrange());
        if (!center && [focus, this.doc.body].includes(this.doc.activeElement)) handOff?.();
        shelf?.fly(departure, stack.id);
      });
      finishReading?.();
      center?.commit(archived).catch(this.status);
    };
    commit.root = root;
    commit.title = this.dossierName(root) || before.name?.text || dossierPreview(stack.head) || 'Dossier';
    commit.remember = action => this.remember(action);
    commit.restored = (restoredRoot, key, result, focus) => {
      if (this.gone || !current() || root !== restoredRoot || !this.rootOf(stack)) return;
      const placements = this.railPlacements ??= new Map();
      if ((placements.get(root)?.aside_revision ?? 0) > result.aside_revision) return;
      placements.set(root, { through: null, key, aside_revision: result.aside_revision });
      const from = this.shelf?.replicaRect(stack.id);
      this.shelf?.broughtBack(stack.id);
      closeUp(this.list, () => this.arrange());
      if (center) center.restored();
      else if ([focus, this.doc.body].includes(this.doc.activeElement)) this.focusOn(stack.id);
      const section = this.state.sections?.get(stack.id);
      if (from && section) this.shelf.back(from, section);
      this.say('Put back');
      this.reread();
    };
    return commit;
  }

  // A pin or floating card can show a dossier outside the loaded feed.
  // Its own snapshot carries the root and revision for the usual aside and Undo.
  markPanelDone(item, focusNode, dossierTitle) {
    const root = item?.stack_position?.root_id;
    if (!root) return false;
    const stack = this.stackFor(item.id) ?? this.stackFor(root);
    if (stack && stack.dossier !== root) return false;
    return this.markDone(stack ?? { id: root, dossier: root, head: item, replies: [] },
      { focus: false, focusId: item.id, focusNode, dossierTitle });
  }

  markDone(stack, { focusId = stack?.id, focusNode = null, ...options } = {}) {
    const position = stack && this.rootOf(stack)?.position;
    if (this.gone || !position || position.trashed || (position.below && position.aside_done) ||
        this.pending.get(position.root_id)?.some(mark => 'aside' in mark)) return false;
    const returnFocus = () => {
      const target = typeof focusNode === 'function' ? focusNode() : focusNode;
      if (target?.isConnected && target.getClientRects().length) target.focus({ preventScroll: true });
      else if (!position.below) this.focusOn(focusId);
    };
    return this.setAside(stack, true, { ...options, done: true, returnFocus: !position.below || focusNode ? returnFocus : null });
  }

  setAside(stack, below, { done = false, returnFocus = null, observedSeq = 0, undoable = true, restoreThrough, restoreKey, keep = false, focus = true, at = null, committed = null, refused = null, undoRevision, phoneSwipe, desktopSwipe = false, keyboard = phoneSwipe ? false : undefined, dossierTitle, noticeWhenKept = false, restoreCenter, departure, archiveChoice } = {}) {
    const found = this.rootOf(stack);
    if (!found) return false;
    const { item, position } = found, root = item.id;
    // A workflow Archive already owns the advance. Direct actions use the
    // same queue without issuing another write.
    const center = below && (done || !position.below) && !keep && undoable && !restoreCenter
      ? this.singleDossierWorkflow?.dismissal(root) : null;
    if (center) {
      focus = false;
      noticeWhenKept = true;
    }
    const reopen = restoreCenter ?? center?.restored;
    const kept = below && (keep || this.keepArchivedStarred && this.state.starred.has(root));
    const active = focus ? this.doc?.activeElement : null;
    const activeDossier = active?.closest?.('.reply-stack')?.dataset.dossier;
    const keepFocus = undoRevision !== undefined && this.currentDossier && activeDossier && activeDossier !== root;
    const railRow = kept && phoneSwipe ? this.keptDossierRow?.(root) : null;
    const dock = kept && !position.below && restoreThrough === undefined &&
      (!phoneSwipe || (!railRow && (keep || !desktopSwipe)));
    const landInRail = desktopSwipe && railRow && focus && this.keptSwipeArrival;
    const moveFocus = below && focus && !keepFocus && !landInRail && (kept || this.focusOpenHeading)
      ? this.focusAfterDossier(root, this.state.stacks, keyboard) : null;
    const focused = moveFocus || landInRail ? active : null;
    let railArrival = null, displaced = null;
    // Below More through the newest message of the dossier the page has seen.
    const through = restoreThrough !== undefined ? restoreThrough : !below ? null
      : done && position.below ? position.through
      : archiveChoice?.through ?? this.observedThrough(root, Math.max(position.at.messages, observedSeq));
    // The person's own move here ends what a link drew where it sits at once,
    // before Core answers, and also when Core finds the place unchanged (the
    // same through keeps its revision, so drawnBelow's place would hold).
    const messages = this.messages();
    for (const id of this.state.landingPeeks) {
      if (messages.get(id)?.stack_position?.root_id === root) this.state.landingPeeks.delete(id);
    }
    for (const each of messages.values()) if (each.stack_position?.root_id === root) { this.state.peeked.delete(each.id); this.state.here.delete(each.id); }
    // Capture the dossier at release, before the optimistic redraw moves it.
    const section = this.state.sections?.get(stack.id);
    // Archived stars keep their Dock row. A One Dossier drag already
    // captured a clipped copy with the translation applied exactly once.
    const swipeDock = dock && departure?.swipe && this.singleDossierWorkflow;
    const dockFlight = dock && !swipeDock && !departure?.flown ? this.archiveShelf()?.departing(section, { dock: true }) : null;
    const archiving = below && !position.below && !done && !keep && undoable;
    const toShelf = archiving && !kept;
    const flight = departure?.flown ? null : toShelf && !phoneSwipe ? departure ?? this.departSingleDossier(section)
      : below && (!kept || railRow) ? this.archiveShelf()?.departing(section) ?? null : null;
    const fold = toShelf ? this.foldArchive?.(root) : null;
    const swipeFlight = phoneSwipe?.release(dockFlight ?? flight);
    const finishSwipe = () => {
      this.swipeFlights?.get(root)?.();
      this.swipeFlights?.delete(root);
      this.shelf?.land(stack.id);
    };
    if (!below) finishSwipe();
    // Brought back from the shelf: where its replica sits now, for the flight back up.
    const from = !below ? this.shelf?.replicaRect(stack.id) ?? null : null;
    if (!below) this.shelf?.broughtBack(stack.id);
    else if (!(position.below && (done || undoRevision !== undefined))) this.shelf?.putAway(stack.id);
    let asideRevision, doneMark, dismiss;
    const title = undoable && (dossierTitle || this.dossierName(root) || position.name?.text || dossierPreview(item) || 'Dossier');
    const restore = (at, report) => {
      dismiss?.();
      if (!done && (reopen || !report && !landInRail)) return this.setAside(stack, position.through !== null, {
        undoable: false, restoreThrough: position.through, restoreKey: position.order_key,
        keep: position.aside_keep === true, focus: !reopen, at, undoRevision: asideRevision,
        committed: result => {
          if (result.through !== position.through) return;
          fold?.restore(result);
          reopen?.();
        },
      });
      const placement = { through: position.through,
        ...(position.through !== null && position.aside_keep === true && { keep: true }),
        ...(done ? { undo_done: doneMark.operation_id } :
          typeof position.order_key === 'number' && { key: position.order_key }) };
      const undoFocus = (done || landInRail) && this.doc.activeElement;
      const write = revision => this.confirmedAct('stack.aside',
        { ...item, acts: { ...item.acts, aside_revision: revision } }, placement, result => {
        if (!this.gone && result.changed) {
          if (result.through === null) {
            if (landInRail) finishSwipe();
            fold?.restore(result);
            this.shelf?.broughtBack(stack.id);
          } else if (!done) {
            this.shelf?.putAway(stack.id);
            report?.(`Archived “${title}”`, title);
          }
        }
      });
      const restored = done ? restoreDone({ write, revision: asideRevision, root, done: doneMark,
        read: () => readDonePosition(this.readNamed, this.instanceId, stack.head.topic_id, root),
        current: () => !this.gone }) : write(asideRevision);
      restored.then(result => {
        if (done && position.below && !this.gone) this.shelf?.refresh();
        if (done && reopen) {
          if (!this.gone && result?.through === position.through) reopen();
          return;
        }
        if (!undoFocus || this.gone || !result) return;
        if (result.through !== null && !(done && (!position.below || returnFocus))) return;
        const at = this.doc.activeElement;
        if (at === undoFocus || at === this.doc.body && !undoFocus.getClientRects().length) {
          if (returnFocus) {
            if (!position.below) panes.things?.leave();
            returnFocus();
          } else this.focusOn(stack.id);
        }
      }).catch(error => { if (!(error instanceof ActFailure)) this.status(error); });
      return false;
    };
    const undo = undoable ? this.remember(restore, {
      kind: kept ? 'kept-dossier' : undefined, ready: () => asideRevision !== undefined,
    }) : null;
    const args = { through, ...(typeof restoreKey === 'number' ? { key: restoreKey } : {}),
      ...(done && { done: true }),
      ...(below && keep ? { keep: true } : below && restoreThrough === undefined && !(done && position.below) ? { clear_new: true } : {}) };
    // A second Archive can be queued behind the first. Keep the revision
    // chosen at the press even if a newer placement arrives in the meantime.
    // rootOf also knows about a recorded Undo while its position read is in flight.
    const asideFence = undoRevision ?? archiveChoice?.revision ?? (archiving ? item.acts?.aside_revision ?? position.aside_revision
      : phoneSwipe || done ? position.aside_revision : undefined);
    const envelope = asideFence === undefined ? null : stackActEnvelope({
      instanceId: this.instanceId, authority: this.authority(), kind: 'stack.aside',
      item: { id: root, acts: { aside_revision: asideFence } }, args,
    });
    const callbacks = { quiet: true };
    // A recorded Undo restores the view even if the subsequent positions
    // read fails. The original Archive still reserves Undo at that boundary.
    if (undoRevision !== undefined) callbacks.recorded = committed;
    else if (committed) callbacks.committed = committed;
    if (envelope) callbacks.envelope = envelope;
    if (undo) {
      const undoEntry = this.undos.at(-1);
      callbacks.recorded = result => {
        if (result.changed === true && Number.isSafeInteger(result.aside_revision) && !this.gone) {
          asideRevision = result.aside_revision;
          doneMark = result.done;
        } else undo.discard();
      };
      callbacks.committed = result => {
        if (fold) fold.confirmed(result, this.rootOf(stack)?.position);
        railArrival?.confirmed();
        // The existing position refresh can see a star changed after the
        // action. Keep is quiet while the archive leaves the dossier in view.
        if (!this.gone && this.undos.includes(undoEntry) && asideRevision !== undefined) {
          const latest = this.rootOf(stack)?.position;
          const current = latest?.aside_revision === asideRevision && !latest.trashed;
          const unconfirmed = !latest || latest.aside_revision < asideRevision;
          const archived = current && latest.below && !latest.aside_keep &&
            (!this.keepArchivedStarred || !latest.starred?.length);
          if (below && (done ? matchesDone(latest, doneMark) || unconfirmed
                           : archived || noticeWhenKept && current && latest.below ||
                             unconfirmed && (!kept || noticeWhenKept))) {
            // The toast measures the Send button. A quick receipt can
            // enable keyboard Undo now without measuring a moving center.
            const show = () => {
              if (this.gone || !this.undos.includes(undoEntry)) return;
              dismiss = this.showDossierUndo(`${done ? 'Marked done' : keep ? 'Closed' : 'Archived'} “${title}”`, undo, title, root, done, result.wiki_offer);
            };
            if (!(toShelf || swipeDock) || !this.singleDossierWorkflow?.defer('archive-notice:' + root, show)) show();
          } else if (!below) {
            this.dossierNotices?.get(root)?.();
          }
        }
        if (done && position.below && !this.gone) this.shelf?.refresh();
        if (result.through !== null) center?.commit(result).catch(this.status);
        committed?.(result);
      };
    }
    if (undo || moveFocus || landInRail || dock || refused) callbacks.refused = error => {
      if (archiving) this.shelf?.land(stack.id);
      fold?.restore();
      if (archiving) center?.restored();
      refused?.(error);
      undo?.discard();
      const restoreFocus = !landInRail || railArrival?.refused();
      if (phoneSwipe) finishSwipe();
      if (dock) this.shelf?.land(stack.id);
      if (!restoreFocus || this.gone || !focused) return;
      const displacedToBody = landInRail && this.doc.activeElement === this.doc.body && displaced === focused;
      if (this.doc.activeElement !== displaced && !displacedToBody) return;
      if (landInRail) this.arrange();
      if (focused.isConnected && (!landInRail || focused.getClientRects().length)) {
        focused.focus({ preventScroll: true });
        if (activeDossier && this.doc.activeElement === focused) this.currentDossier?.(activeDossier);
      } else if (landInRail && activeDossier === root) this.focusOn(stack.id);
    };
    this.act('stack.aside', item, args, [], callbacks);
    const local = toShelf && !phoneSwipe && section?.isConnected && this.shelf?.addReplica;
    if (local && this.singleDossierRoot === root && (center || restoreCenter)) {
      this.shelf.addReplica(stack, section);
    } else if (local && this.singleDossierRoot === undefined && !this.noticePage && !this.state.moreOpen &&
        !shownView(this.state).only && this.state.stacks.every(other => other === stack || dossierOf(other) !== root)) {
      // One ordinary Feed section can leave in place. Keep the gap slide,
      // then reconcile ordering and More once, unless another paint did it.
      const before = this.arrangement;
      this.shelf.addReplica(stack, section);
      closeUp(this.list, () => { section.hidden = true; });
      afterPaint(this.doc.defaultView, () => () => {
        if (!this.gone && before === this.arrangement) this.press.after('stacks', () => this.arrange());
      });
    } else if (dock || (keep && railRow)) {
      // The swipe already has a flying copy. Suppress the separate fade
      // for a dossier closed by a quiet placement update.
      closeUp(this.list, () => this.arrange(undefined, false));
      if (swipeDock) swipeDock.holdFlight(swipeDock.leaving(root, departure));
      else if (dock && this.shelf && !departure?.flown) queueMicrotask(() => {
        // The containing card action restores the feed's anchor before
        // choosing a visible target, especially the non-sticky phone button.
        const closed = () => !this.gone && this.list.isConnected && !this.list.hidden &&
          ![...this.state.sections.values()].some(section =>
            section.dataset.dossier === root && section.getClientRects().length);
        if (!closed()) return;
        const target = this.keptDossierRow?.(root) ?? this.doc?.getElementById('things-open');
        this.shelf.fly(dockFlight, stack.id, target, null, { dock: closed });
      });
    } else if (below && keep) this.arrange(undefined, { leaving: [root] });
    else if (kept) this.arrange();
    else closeUp(this.list, () => this.arrange(), swipeFlight?.duration ? { holdFor: swipeFlight.duration } : undefined);
    if (swipeFlight) finishSwipe();
    if (landInRail) {
      // The optimistic redraw can restore focus itself. Only later focus
      // changes can supersede the rail handoff.
      railArrival = this.keptSwipeArrival(root);
      displaced = this.doc.activeElement;
    } else if (focus && !keepFocus) {
      // Workspaces without Open dossiers still return focus to their local archive view.
      const shelved = below ? this.shelf?.archiveTarget(stack.id) : null;
      if (moveFocus) { moveFocus(); displaced = this.doc.activeElement; }
      else if (shelved?.isConnected && shelved.getClientRects().length) shelved.focus({ preventScroll: true });
      else if (below && this.state.more?.isConnected && !shownView(this.state).only) this.state.more.focus({ preventScroll: true });
      else this.focusOn(stack.id);
    }
    this.say(done ? 'Marked done, for you only' : below ? keep ? 'Closed' : 'Archived, for you only' : 'Brought back');
    const finishRailArrival = railArrival && (landed => {
      if (landed) displaced = railArrival.land() ?? displaced;
      else railArrival.cancel();
    });
    let finishArchive;
    const landing = toShelf && !phoneSwipe && flight && new Promise(resolve => { finishArchive = resolve; });
    const landed = flight && this.shelf.fly(flight, stack.id, railRow, finishArchive ?? finishRailArrival,
      { allowCorner: toShelf && !phoneSwipe });
    if (landing && landed) {
      holdAfterPaint(this.doc.defaultView, landing);
      this.singleDossierWorkflow?.holdFlight(landing);
    }
    if (archiving) center?.preview(flight);
    if (!landed) finishRailArrival?.(true);
    if (swipeFlight) {
      this.swipeFlights ??= new Map();
      this.swipeFlights.set(root, swipeFlight.start(() => this.swipeFlights.delete(root), landed));
    }
    if (from && this.state.sections?.get(stack.id)) this.shelf.back(from, this.state.sections.get(stack.id));
    return true;
  }
  // What a swipe over target acts on: the dossier as a whole on its title bar
  // (its head row or chevron, item 472), else the message under it.
  gestureTarget(target) {
    if (target?.closest?.('#reader')) return null;
    const entry = entryOf(this.list, target);
    // A shrinking fold slot can be inert, so the hit can also be on
    // the surrounding reply list. Neither is a dossier handle.
    if (target?.closest?.('.record-fold-space,.stack-record-toggle,.stack-earlier') ||
        !entry && target?.closest?.('.stack-replies')) return null;
    const section = target?.closest?.('.reply-stack');
    // A folded head's slot belongs directly to the section, outside the replies.
    if (target === section && section?.querySelector(':scope > .record-fold-space')) return null;
    const found = stackOf(this.list, entry ?? (section && this.entryFor(section.dataset.stack)));
    if (!found) return null;
    const byline = section?.dataset.unframed === 'true' ? dossierHandle(section) : null;
    const control = byline && target.closest('a,button,input,textarea,select,[contenteditable],[role=button]');
    const chrome = !entry || target.closest('.stack-head,.stack-toggle,.dossier-cover') ||
      byline?.contains(target) && !byline.matches('.fold-line') && !byline.contains(control);
    return { found, item: entry && this.messages().get(entry.dataset.id),
      bubble: Boolean(cardIn(entry)?.dataset.chatBubble), whole: Boolean(found.section && chrome) };
  }
  starredDossierSwipe(gesture) {
    // In the full feed a star normally makes the card a dossier handle.
    // An opted-in Chat swipe must reach the same fold guard as Single Dossier.
    if (gesture?.bubble && this.doc.documentElement.dataset.foldOnSwipe === 'on') return false;
    return Boolean(this.keepArchivedStarred && !gesture?.whole && gesture?.found.section && gesture.item &&
      positionOf(gesture.found.stack)?.below === false && this.actsOf(gesture.item.id, gesture.item).starred);
  }
  prepareDossierSwipe(gesture, desktopSwipe = false) {
    if (writing(this.doc.activeElement)) return null;
    if (!gesture?.whole && !this.starredDossierSwipe(gesture)) return null;
    const { stack, section } = gesture.found, position = positionOf(stack);
    const root = position?.root_id;
    if (!root || position.below) return null;
    const dock = this.canKeepDossier(stack);
    const source = gesture.whole ? null : gesture.item;
    const starred = this.keepArchivedStarred && this.state.starred.has(root);
    const current = () => {
      if (this.gone || writing(this.doc.activeElement) || !section.isConnected || this.state.sections.get(stack.id) !== section) return false;
      const drawn = this.state.stacks.find(each => each.id === stack.id);
      const latest = drawn && positionOf(drawn);
      return latest?.root_id === root && !latest.below && !this.singleDossierWorkflow?.view.enabled &&
        latest.aside_revision === position.aside_revision && latest.trash_revision === position.trash_revision &&
        (!source || this.actsOf(source.id).starred &&
          (drawn.head.id === source.id || drawn.replies.some(reply => reply.id === source.id))) &&
        (this.keepArchivedStarred && this.state.starred.has(root)) === starred;
    };
    const drag = feedDossierSwipe(section, starred, current, { dock, trash: !stack.archivedProjection });
    const act = () => {
      if (!current()) return drag.clear();
      if (position.trashed || this.pending.get(root)?.some(mark => 'aside' in mark || 'trashed' in mark) ||
          (drag.action === 'Dock' && !dock)) return drag.end();
      if (drag.action === 'Trash') {
        drag.clear();
        return this.trashStack(stack);
      }
      const options = { phoneSwipe: drag, desktopSwipe };
      if (drag.action === 'Archive') return this.setAside(stack, true, options);
      return this.keepDossier(stack, options);
    };
    return Object.assign(act, { drag, horizontal: true });
  }
  showDossierUndo(words, undo, title, root, dockNotice = false, wikiOffer = null) {
    const notices = this.dossierNotices ??= new Map();
    notices.get(root)?.();
    const whenShown = wikiOffer && this.doneFiling
      ? notice => this.doneFiling({ notice, root, title, wikiOffer, current: () => !this.gone }) : undefined;
    let dismiss;
    const clear = () => dismiss?.();
    notices.set(root, clear);
    const removed = () => {
      if (notices.get(root) === clear) notices.delete(root);
    };
    dismiss = this.dossierNotice
      ? this.dossierNotice(words, undo, title, dockNotice, whenShown, removed)
      : showDossierUndo(this.doc, words, undo, title, undefined, { whenShown, removed });
    if (!dismiss) removed();
    return dismiss;
  }
  feedSwipe(target, gesture, folds, option) {
    if (this.gone || this.noticePage || this.singleDossierWorkflow?.view.enabled) return;
    const folding = folds && gesture?.item && !gesture.whole && this.state.folded?.has(gesture.item.id) === false;
    const acted = this.swipeAct(target, folds, option, gesture);
    if (acted && folding) return { foldedMessage: gesture.item.id, single: false };
  }
  // A short return gets only the original message's unfold action. The
  // list is shared by Feed, Single Dossier and Notices, even across a redraw.
  unfoldSwipe(target, fold) {
    if (this.gone || this.noticePage || Boolean(this.singleDossierWorkflow?.view.enabled) !== fold.single ||
        target?.closest?.('#reader, #message-windows') || scrollsSideways(target, this.list) ||
        this.doc.getSelection()?.isCollapsed === false) return null;
    const gesture = this.gestureTarget(target);
    if (!gesture || gesture.whole || gesture.item?.id !== fold.foldedMessage ||
        !this.state.folded.has(fold.foldedMessage)) return null;
    if (fold.single) return this.singleDossierSwipe(target, false, true);
    return () => {
      if (this.state.folded.has(fold.foldedMessage)) this.feedSwipe(target, gesture, false, false);
    };
  }
  // through: Option was held, so a swipe right folds the message and every one before it (foldThrough).
  swipeAct(target, folds, through = false, started) {
    const gesture = started === null ? null : this.gestureTarget(target);
    if (started && (!gesture || started.whole !== gesture.whole || started.item?.id !== gesture.item?.id ||
        started.found.stack.id !== gesture.found.stack.id || started.found.section !== gesture.found.section)) return;
    if (!gesture) return this.refuseFold('Nothing to fold here');
    if (gesture.whole && folds) return this.keepDossier(gesture.found.stack, { keyboard: false });
    if (gesture.whole && !folds && positionOf(gesture.found.stack)?.below) return this.setAside(gesture.found.stack, false);
    if (!gesture.item) return this.refuseFold('Nothing to fold here');
    if (!folds && this.state.recordRows.has(gesture.item.id)) {
      return foldedClick(this.list, this.entryFor(gesture.item.id), { target });
    }
    return through && folds ? this.foldThrough(gesture.found.stack, gesture.item) : this.setFold(gesture.item, folds, { focus: false });
  }
  installOneDossierWorkflow(workflow) {
    this.singleDossierWorkflow = workflow;
    const { doc } = this;
    this.dossierKeysFromPage = event => {
      const at = doc.activeElement;
      if (!workflow.view.enabled || doc.querySelector('dialog[open]') ||
          !(pageItself(at, doc) || at?.matches('.pinned-dock-button'))) return;
      const action = keyAction(event);
      if (action === 'undo' && this.undos.length) {
        event.preventDefault();
        this.undo();
      } else if ((action === 'open' || archiveDossierKey(event)) && workflow.view.root) {
        const root = workflow.view.root, archived = archiveDossierKey(event);
        if (archived) {
          const stack = this.stackFor(root), position = stack && positionOf(stack);
          if (!position || position.below || position.trashed) return;
        }
        event.preventDefault();
        if (!event.repeat) this.putDossierAway(root, { archived });
      }
    };
    doc.addEventListener('keydown', this.dossierKeysFromPage);
  }

  prepareDossierLayout(root) {
    const section = root ? this.state.sections.get(root) : null;
    if (this.preparedDossier === section) return;
    this.releasePreparedLayout();
    if (!section?.hidden || section.parentElement !== this.list || section.inert ||
        section.hasAttribute('aria-hidden') || this.state.below.has(root)) return;
    if (this.press.down) {
      void this.press.over().then(() => {
        if (!this.gone && this.singleDossierWorkflow?.preloading === root) this.singleDossierWorkflow.prepareLayout(root);
      });
      return;
    }
    const width = this.singleDossierWorkflow?.view.section()?.getBoundingClientRect().width;
    const records = this.messages();
    if (!width || !this.sameReadingMembers(records) ||
        !repaintStackReading(this.list, [root], this.shownMessages(), { prepareCenter: root, records })) return;
    this.preparedDossier = section;
    section.inert = true;
    section.setAttribute('aria-hidden', 'true');
    section.style.setProperty('--prepared-dossier-width', `${width}px`);
    section.setAttribute('data-prepared-dossier', '');
    // Lay the section out before the gesture while inert and visually hidden.
    section.hidden = false;
    afterPaint(this.doc.defaultView, () => {
      if (this.preparedDossier === section && section.isConnected && !this.press.down) section.getBoundingClientRect();
    });
  }

  releasePreparedLayout(active = null) {
    const section = this.preparedDossier;
    if (!section) return;
    this.preparedDossier = null;
    if (section !== active) section.hidden = true;
    section.removeAttribute('data-prepared-dossier');
    section.removeAttribute('aria-hidden');
    section.style.removeProperty('--prepared-dossier-width');
    section.inert = false;
  }

  putDossierAway(root, { archived = false } = {}) {
    const workflow = this.singleDossierWorkflow;
    if (workflow?.view.enabled && workflow.view.root === root) {
      const section = workflow.view.section();
      // Explicit Close stops at the Dock. Archive and swipe triage still advance.
      return workflow.putAway({ archived, advance: archived, departure: section && this.departSingleDossier(section) });
    }
  }

  placeDossierAside(stack, below, options) {
    if (below && !positionOf(stack)?.below) {
      const advancing = this.putDossierAway(stack.dossier, { archived: true });
      if (advancing) return advancing;
    }
    return this.setAside(stack, below, options);
  }

  singleDossierSwipe(target, desktop = false, unfold = false) {
    const workflow = this.singleDossierWorkflow;
    const view = workflow.view, root = view.root, section = view.section();
    if (!section?.contains(target) || writing(target) || target.closest('[contenteditable]')) return null;
    const sameSelection = workflow.sameSelection();
    // Inline Reply can keep the caret after a post or Dock restore.
    // Leave text selections, open sheets and other editors alone.
    const current = () => {
      const focus = this.doc.activeElement;
      if (writing(focus) && (focus.selectionStart !== focus.selectionEnd ||
          !focus.matches('#new-message-sheet:not([open]) #inline-center-dossier-reply textarea[id$="-writing-body"]'))) return false;
      return !this.gone && sameSelection() && view.enabled && view.root === root && view.section() === section &&
        section.isConnected && workflow.pendingRoot !== root && this.doc.getSelection()?.isCollapsed !== false;
    };
    if (!current()) return null;
    if (this.doc.documentElement.dataset.foldOnSwipe === 'on') {
      // Capture the card at gesture start. A swipe on the name bar always
      // moves the dossier, even when the preference is on.
      const gesture = this.gestureTarget(target);
      if (!gesture) return null;
      if (!gesture.whole) {
        if (!gesture.item) return null;
        const { item } = gesture;
        const row = this.state.folded?.has(item.id);
        if (unfold && !row) return null;
        return Object.assign((across, option) => {
          if (!current() || !section.contains(target) || this.doc.documentElement.dataset.foldOnSwipe !== 'on') return;
          const folds = !unfold && (desktop ? swipeFolds(across) : across > 0);
          if (!folds && !(row && this.state.folded.has(item.id))) return;
          const acted = this.swipeAct(target, folds, option, gesture);
          if (acted && folds && !row) return { foldedMessage: item.id, single: true };
        }, { horizontal: true, unfold: row, allowMeta: false });
      }
    }
    if (unfold) return null;
    return oneDossierSwipe(section, {
      current, desktop, prepareTrash: () => this.prepareSingleDossierTrash(root),
      capture: node => {
        const departure = this.departSingleDossier(node);
        if (departure) departure.swipe = node;
        return departure;
      },
      putAway: options => { void workflow.putAway(options); },
    });
  }

  noticeSwipe(target, desktop = false) {
    const page = this.noticePage;
    if (!target?.closest('.notices-page-heading, [data-notice-card]') ||
        target.closest('a, button, input, textarea, select, [contenteditable]') ||
        this.doc.getSelection()?.isCollapsed === false) return null;
    const current = () => !this.gone && this.noticePage === page && !page.busy && !writing(this.doc.activeElement);
    if (!current()) return null;
    return oneDossierSwipe(this.list, { current, desktop, capture: () => null,
      putAway: ({ archived }) => page.putAway(archived) });
  }

  departSingleDossier(section) {
    const departure = this.archiveShelf()?.departing(section, { dock: true, viewport: true });
    if (departure) {
      const content = departure.content ?? departure.ghost;
      delete content.dataset.oneDossierSwipe;
      content.style.removeProperty('--one-dossier-swipe-x');
    }
    return departure;
  }

  prepareSingleDossierTrash(root) {
    // A second swipe may wait for the previous put-away. Capture its
    // revision and read boundary now, before another reply can arrive.
    const stack = this.stackFor(root);
    const position = stack && positionOf(stack);
    if (position?.root_id !== root || position.trashed || stack.archivedProjection) return null;
    const item = this.trashChoice(stack, position);
    const through = this.observedThrough(root, position.at.messages);
    return center => {
      const latest = this.stackFor(root);
      const now = latest && positionOf(latest);
      if (now?.root_id !== root || now.trashed || latest.archivedProjection ||
          now.trash_revision !== item.acts.trash_revision) return false;
      // A busy or interrupted attempt can still commit on replay. Wait
      // for the final callback that also owns the Undo notice.
      let settle;
      const saving = new Promise(resolve => { settle = resolve; });
      return this.setTrash(item, true, { through, center, settle }) && saving;
    };
  }

  prepareSingleDossierArchive(root) {
    const target = () => {
      const stack = this.stackFor(root);
      if (this.gone || !stack || stack.archivedProjection) return null;
      const found = this.rootOf(stack);
      return found?.position.root_id === root && !found.position.trashed ? found : null;
    };
    const found = target();
    if (!found) return null;
    const revisionOf = ({ item, position }) => item.acts?.aside_revision ?? position.aside_revision;
    const revision = revisionOf(found);
    const through = this.observedThrough(root, found.position.at.messages);
    const choice = {
      through, revision,
      save: (departure, restore) => {
        const latest = target();
        if (!latest || revisionOf(latest) !== revision) {
          choice.stale = true;
          return false;
        }
        return this.archiveSingleDossier(root, restore, departure, choice);
      },
    };
    return choice;
  }

  archiveSingleDossier(root, restoreCenter, departure, archiveChoice) {
    const stack = this.stackFor(root);
    if (!stack) return false;
    return new Promise((resolve, reject) => {
      if (!this.setAside(stack, true, { focus: false, noticeWhenKept: true, restoreCenter,
        departure, archiveChoice, committed: resolve, refused: error => {
          // A join may reach Core before the updated stack reaches this page.
          if (archiveChoice && error?.receipt?.error?.code === 'STACK_CHANGED') archiveChoice.stale = true;
          reject(error);
        } }))
        resolve(false);
    });
  }

  // A wheel gesture can fold the feed card where it began.
  wheeled(event) {
    if (this.noticePage) {
      wheelSwipe(this.list, event, target => scrollsSideways(target, this.list) ? null : this.noticeSwipe(target, true),
        across => across < 0, { release: true, strictVertical: true, allowMeta: true, commitAtThreshold: true });
      return;
    }
    if (this.singleDossierWorkflow?.view.enabled) {
      // In the center the gesture commits at its threshold. Wheel momentum
      // remains consumed by wheelSwipe after the next dossier replaces it.
      const unfold = event.deltaX > 0;
      wheelSwipe(this.list, event, target => {
        if (scrollsSideways(target, this.list)) return null;
        const act = this.singleDossierSwipe(target, true, unfold);
        return event.metaKey && act?.allowMeta === false ? null : act;
      }, across => unfold ? across > 0 : across < 0, { release: true, strictVertical: true, allowMeta: true, commitAtThreshold: true,
          unfold: (target, fold) => this.unfoldSwipe(target, fold) });
      return;
    }
    wheelSwipe(this.list, event, target => {
      if (!target || target.closest?.('#reader, #message-windows') || scrollsSideways(target, this.list)) return null;
      const gesture = this.gestureTarget(target);
      if (!gesture && target.closest?.('.reply-stack')) return null;
      const aboveMore = (gesture?.whole && positionOf(gesture.found.stack)?.below === false) ||
        this.starredDossierSwipe(gesture);
      const dossier = aboveMore ? this.prepareDossierSwipe(gesture, true) : null;
      if (!dossier && (aboveMore || event.metaKey)) return null;
      const act = (across, option) => {
        if (this.gone) return;
        const folds = swipeFolds(across);
        if (folds && dossier) dossier();
        else return this.feedSwipe(target, gesture, folds, option);
      };
      act.allowMeta = Boolean(dossier);
      act.drag = dossier ? dossier.drag : this.starredDragAt(target);
      return act;
    }, undefined, { allowMeta: true, strictVertical: true, unfold: (target, fold) => this.unfoldSwipe(target, fold) });
  }
  // Stack keys on a message or its chevron, never in writing. Left takes the
  // visible outline first; Right opens the stack before it crosses panes.
  key(event) {
    const at = this.doc.activeElement;
    if (writing(at) || at?.closest?.('input, textarea, select, [contenteditable]') ||
        event.target?.closest?.('input, textarea, select, [contenteditable]')) return;
    if (event.key === 'Escape' && !event.defaultPrevented && !event.isComposing && this.list.contains(at)) {
      const pendingId = at.dataset?.pendingQuestion;
      const entry = pendingId ? this.entryFor(pendingId) : entryOf(this.list, at);
      const stack = entry && this.stackFor(entry.dataset.id);
      if (stack && this.state.sentRows.get(stack.id) === entry.dataset.id &&
          !this.doc.querySelector('dialog[open]') && this.fold(entry, 'open')) {
        event.preventDefault(); event.stopPropagation();
        return;
      }
    }
    const trash = event.key === 'Backspace' && event.metaKey && !event.altKey && !event.ctrlKey &&
      !event.shiftKey && !event.isComposing && event.keyCode !== 229 && !event.defaultPrevented;
    const extend = event.key === 'ArrowDown' && event.shiftKey && !event.metaKey && !event.altKey &&
      !event.ctrlKey && !event.isComposing && event.keyCode !== 229 && !event.defaultPrevented;
    const archive = archiveDossierKey(event);
    const action = keyAction(event);
    if (this.noticePage && action === 'open' && at?.closest('.notices-page-heading, [data-notice-card]') &&
        !this.doc.querySelector('dialog[open]')) {
      event.preventDefault();
      if (!event.repeat) this.noticePage.putAway(false);
      return;
    }
    const done = action === 'open-all';
    if ((!trash && !archive && !extend && !done && !FEED_ACTIONS.includes(action)) || this.doc.querySelector('dialog[open]:not([data-card-reply])')) return;
    if (!at || !this.list.contains(at)) return;
    if (action === 'undo' && this.noticePage && at.closest?.('.notice-actions, .notices-page-heading') &&
        this.undoBatch('notice-archive')) {
      event.preventDefault();
      return;
    }
    const workflow = this.singleDossierWorkflow;
    if (workflow?.view.enabled) {
      if (action === 'undo' && this.undos.length) {
        event.preventDefault();
        this.undo();
        return;
      }
      const section = workflow.view.section();
      if (action === 'open' && section?.contains(at)) {
        event.preventDefault();
        if (!event.repeat) this.putDossierAway(workflow.view.root);
        return;
      }
    }
    if (extend) {
      const section = at.closest('.reply-stack');
      if (event.target !== at || section?.parentElement !== this.list ||
          !(at === section || at.matches('.stack-head') || section.dataset.unframed === 'true' && at === cardIn(this.entryFor(section.dataset.stack))) ||
          at.closest('[inert]') || !at.getClientRects().length) return;
      const stack = this.state.stacks.find(each => each.id === section.dataset.stack);
      const position = stack && positionOf(stack);
      if (position && panes.things?.extendDossierFromFeed(position.root_id)) event.preventDefault();
      return;
    }
    if (action === 'undo' && (at === this.state.more || at === this.list)) {
      event.preventDefault();
      this.undo(); return;
    }
    const tab = at.classList?.contains('stack-head') && !at.closest('.only-new');
    const cover = (done || archive) && (tab || at.matches?.('.dossier-cover, .stack-frame-head .stack-name'));
    const title = tab || cover || (archive && at.classList?.contains('stack-head')) ||
      at.classList?.contains('stack-toggle') || at.matches?.('.stack-frame-head .stack-name');
    const entry = title ? this.entryFor(at.closest('.reply-stack')?.dataset.stack) : entryOf(this.list, at);
    if (!entry || !(title || at === cardIn(entry) || at.classList?.contains('fold-line'))) return;
    if (archive) {
      if (event.target !== at || !at.getClientRects().length || at.closest('[inert]')) return;
      const found = stackOf(this.list, entry);
      const position = found && positionOf(found.stack);
      if (!position || position.below || position.trashed) return;
      event.preventDefault();
      if (!event.repeat) return this.placeDossierAside(found.stack, true, { keyboard: true });
      return;
    }
    if (done) {
      if (event.target !== at || !at.getClientRects().length || at.closest('[inert]') || !(cover || at === cardIn(entry))) return;
      event.preventDefault();
      if (!event.repeat && event.keyCode !== 229)
        this.markDone(stackOf(this.list, entry)?.stack, { keyboard: true, focusId: entry.dataset.id, focusNode: at });
      return;
    }
    // Deck and editors keep Command-Backspace. In the feed it belongs to
    // the visible stop holding the key press, even if focus moves while Core answers.
    if (trash) {
      if (event.target !== at || !at.getClientRects().length || at.closest('[inert]')) return;
      // During a join or split the stop still owns the key while its position
      // is being read. trashStack requires a current position before writing.
      event.preventDefault();
      if (event.repeat) return;
      const found = stackOf(this.list, entry);
      if (found && !found.stack.archivedProjection) return this.trashStack(found.stack);
      return;
    }
    // These commands change records or their fold, not the reading destination.
    // At a fold boundary the pane owner confirms any navigation separately.
    if (action === 'right' || action === 'left') {
      if (action === 'left' && this.doc.documentElement?.hasAttribute('data-rails') &&
          feedKey(event, this.doc, this.navigate)) return;
      if (this.fold(entry, action === 'right' ? 'open' : 'fold')) event.preventDefault();
      return;
    }
    if (action === 'fold-message') return this.foldKey(event, entry, title);
    event.preventDefault();
    if (action === 'undo') return this.undo();
    // A child message's shortcut acts on its containing dossier.
    if (action === 'open') {
      if (event.repeat) return;
      const found = stackOf(this.list, entry);
      if (!found) return false;
      if (this.dockShortcuts) return this.keepDossier(found.stack, { keyboard: true });
      return this.setAside(found.stack, true, { keyboard: true });
    }
    if (action === 'move-up' || action === 'move-down') return this.move(entry, action.slice(5));
    if (action === 'join-up' || action === 'join-down') return this.join(entry, action.slice(5), { anchor: at });
  }
  // x on a message (item 388): folds it to its row, as Fold in ⋯ does
  // (setFold), and x again unfolds it; the keys stay on its row, and ⌘Z puts
  // it back. A starred message stays open, which is said. On a dossier as a
  // whole (its chevron, or its compact header) x does nothing yet; its first
  // message, shown whole or as its row once the dossier is fully open, folds
  // and unfolds as any message does (item 471).
  foldKey(event, entry, toggle) {
    if (toggle) return;
    const item = this.messages().get(entry.dataset.id);
    if (!item) return;
    if (this.state.recordRows.has(item.id) && foldedClick(this.list, entry, event)) {
      event.preventDefault();
      return;
    }
    const acts = this.actsOf(item.id, item), found = stackOf(this.list, entry);
    if (found?.head && found.stack.replies.length && found.section?.dataset.headOpen === 'false') return;
    event.preventDefault();
    this.setFold(item, !acts.folded || (!acts.starred && (this.hasOpenCardReply(item.id) || canRetainFold(this, item.id))));
  }
  // What ⋯ offers for the stack a message is in, with the keys that do the
  // same and each item's glyph (glyphs.mjs, items 602 and 601); on a phone,
  // the stack's moves and joins sit behind "Move or join…".
  // first: what the message offers; last: its stack's moves and joins.
  menuItems(item, { phone = false, single = false, messageOnly = false, more = () => {}, reader = false, readerView = null, at = null, sourceAnchor = null, rename = act => act() } = {}) {
    // A card can be torn out or shown under a supplemental opening. Its own
    // star and join are still authoritative even without a rendered stack.
    const entry = !messageOnly && this.entryFor(item.id), found = entry && stackOf(this.list, entry);
    const stack = found?.stack, level = stack && levelOf(this.state, stack.id), position = stack && positionOf(stack);
    const centerDossier = Boolean(this.singleDossierRoot && stack?.dossier === this.singleDossierRoot);
    const line = () => at ?? lineOf(this.entryFor(item.id) && cardIn(this.entryFor(item.id)));
    const dossierStarred = !reader && found?.head && position?.starred?.length > 0;
    const acts = this.actsOf(item.id, item);
    const retained = !reader && !messageOnly && canRetainFold(this, item.id);
    const folded = acts.folded && (acts.starred || !this.hasOpenCardReply(item.id) && !retained);
    const asideCount = asideMessageCount(this, position);
    const bringBackCountCurrent = asideCount > 0 ? () => {
      const current = this.messages().get(item.id)?.stack_position;
      return current?.root_id === position.root_id && asideMessageCount(this, current) === asideCount;
    } : null;
    return stackMenuItems({ starred: dossierStarred || Boolean(acts.starred), folded, foldFeedback: Boolean(acts.starred),
      trash: Boolean((found?.head || reader) && position && !position.trashed),
      keepDossier: (reader && centerDossier) || (this.keepArchivedStarred && this.canKeepDossier(stack)),
      dockShortcuts: this.dockShortcuts, dockMoves: sourceAnchor?.matches?.('button[data-open-dossier]'),
      keepOnArchive: reader && this.keepArchivedStarred && Boolean(stack && this.state.starred.has(dossierOf(stack))),
      head: found?.head, centerDossier, view: position?.view,
      asideCount, bringBackCountCurrent,
      hasReplies: Boolean(stack?.replies.length || centerDossier && this.earlierReplies?.(stack.dossier)),
      position, below: position?.below,
      asideDone: position?.aside_done, trashed: position?.trashed,
      hasRecord: Boolean(stack && hasDossierRecord(this.state, stack)),
      found: Boolean(found), reader, phone, single, messageOnly, open: level === 'open', placed: stack?.placed != null,
      joined: messageOnly ? !item.withheld && !item.removal && acts.joined?.into : stack?.joins.has(item.id),
      // The position also sees older sources. The loaded map reflects a local
      // join immediately, before its refreshed position arrives.
      splitSources: Boolean(this.readNamed && (position?.joined_source_id || stack?.joins.size &&
        stack.replies.some(row => stack.joins.has(row.id) && !row.withheld && !row.removal))),
      undo: this.undos.length > 0, foldable: centerDossier ? level === 'open' : stack && foldStep({ level }, 'fold'),
      openable: centerDossier ? level === 'folded' : stack && foldStep({ level }, 'open'),
      cover: found?.head && firstCoverMenuItem(this.list.ownerDocument, stack) }, (key, value) => {
      if (key === 'star') return dossierStarred ? this.unstarDossier(item, stack) : this.star(item);
      if (key === 'rename') return rename(() => this.startRename(stack));
      if (key === 'keep-dossier') return this.keepDossier(stack);
      if (key === 'mark-done') return this.markDone(stack, { at: line(), focus: !reader, focusId: item.id,
        focusNode: reader ? () => readerView?.dialog.open && readerView.source?.source_ref?.id === item.id
          ? sourceAnchor : null : sourceAnchor?.closest?.('.dossier-cover') });
      if (key === 'aside') return found.head && !reader && !at && this.state.on?.aside
        ? toggleDossierArchive(this.state, stack) : this.setAside(stack, value, { at: line(), focus: !reader });
      if (key === 'trash') return this.trashStack(stack);
      if (key === 'fold') return this.setFold(item, value, { focus: !reader, readerView });
      if (key === 'dossier-view') return this.setDossierView(stack, value);
      if (key === 'level') {
        if (this.singleDossierRoot && stack.dossier === this.singleDossierRoot)
          return this.foldCenterDossier(stack, value === 'open' ? 'open' : 'folded', true);
        setLevel(this.state, stack, value, { save: true }); this.arrange(); this.focusOn(stack.id); return;
      }
      if (key === 'split') return this.split(item);
      if (key === 'split-sources') return this.splitSources(item, more);
      if (key === 'move-up' || key === 'move-down') return this.move(entry, value);
      if (key === 'fold-stack' || key === 'open-stack') return this.fold(entry, value);
      if (key === 'join-up' || key === 'join-down') return this.join(entry, value);
      if (key === 'reset') return this.unplace(stack);
      if (key === 'undo') return this.undo(line());
      if (key === 'moves') return more(value);
    });
  }

  // Lands on a message and keeps a closed dossier closed.
  land(id) {
    const entry = this.entryFor(id);
    if (!entry) return null;
    reveal(entry, { full: true, landing: true });
    return this.entryFor(id);
  }
}

function asideMessageCount(feed, position) {
  if (!position?.below || position.trashed || feed.pending?.size || feed.doubts?.size) return null;
  const confirmed = feed.dossierCount?.(position);
  if (!Number.isSafeInteger(confirmed) || confirmed < 1) return null;
  // A partial page can contradict a total, never establish one. Count only
  // the actual loaded rows, even when a filtered stack has a larger source.
  const loaded = feed.state.stacks.reduce((count, each) => each.dossier === position.root_id
    ? count + 1 + each.replies.length : count, 0);
  return confirmed >= loaded ? confirmed : null;
}
