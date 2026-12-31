import { railLink } from './rail-links.mjs';
import { PeopleRail } from './person-pages.mjs';
import { RailForYou } from './rail-for-you.mjs';
import { SoftMonograms, startMonograms, homeMonograms } from './soft-monograms.mjs';
import { swipeLanding } from './after-paint.mjs';
import { validWaitCounts, waitTotal, waitWords, askTitle, paintAskBadge } from './dossier-waits.mjs';
import { nameForId } from './actor-names.mjs';
import { outcomeColors, validOutcomeColor } from './outcome-colors.mjs';
import { OutlineMenus } from './outline-menus.mjs';
import { displayRead } from './read-notices.mjs';
// The outline on the left of a topic (pipeline
// items 272 and 902; docs/rails.md): every outcome, with its own remembered
// disclosure. The chevron always toggles topics. The name opens the page
// and unfolds its topics, or toggles them if the page is already open.
// Folded, it carries the count of everything new inside it; open, it has no unread
// badge (item 1164). Each topic row shows its own; Build topics and their
// counts belong to the right rail. The topic rows are today's
// (TopicRail): unread counts, the work ring, Waiting on you and Ready for
// review, Done (N) and Archived (N), in the server's order; an outcome's Build
// topics not yet Done are the right rail's, never listed here too (item 297).
// A quiet pencil beside an outcome's name starts a new topic there, and one
// beside the Outcomes heading a new outcome (item 305): each shows while the
// pointer is on its row or the keys are on it, and always on a phone. At the
// top, "N new" shows only what is new; "N waiting on you" dims other rows
// without replacing the person's disclosure choices or saved dim sets.
//
// The outline is the shell's (in-place-navigation.mjs): it stays the same
// element across moves, with its scroll and the keys' place. It reads what Core
// already serves (workspaces, workspace_topics, conversation) through the
// page that is up, and again on relevant commits (scoped on outcome homes). It
// never moves anything by itself: outcomes keep their order, a new message
// changes only counts and lights, and topics keep the order their list gives.
// Only the person moves a row (⌘↑ ⌘↓): the order they place is theirs, kept
// by Core and read back on every device (outline-order.mjs).
//
// The keys move through it as one tree (key-tree.mjs, pane-keys.mjs): ↑ ↓
// between the rows, Return opens one, ⌘→ ⌘← open and fold an outcome, → and
// ← take the tree's steps and then move to the messages (panes.mjs): → on a
// folded outcome opens it, the next lands on its pencil, the first row under
// it, and the next goes on into the messages. ↑ from the first outcome lands
// on the Outcomes heading's pencil. ⌘Return starts a new message in the
// row's topic, or in the outcome's Conversation. A click or a tap on a row
// keeps the keys on it without drawing a keyboard ring as its place opens.
//
// Which outcome is being read, which topic is open and whose list sits under
// it come from the run of the page that is up, and from nothing before it.
// Each run's reads and drawing are its own: what a run read lands only while
// it is still the page, and a run that has gone draws nothing.
import { readTopicList, revealTopicGroup, bindPencilLink, isPencilClick, pencilTarget, TopicRail, TopicPages,
  WorkspacePages, reread, routeHref, topicTarget, paintRailPip, paintRailMarks, landsOnUnread, landsOnReply,
  railBadges, validRailBadges, topicAskSnapshot, readOutcomeUnread as readFlatUnread, findOutcomeUnread, UNREAD_LOOKUP_ERROR,
  hasReaderWait, arrange, hasPlacement, PAGE } from './topic-navigation.mjs';
import { paintRowLight } from './outcome-light.mjs';
import { OneLine, OutcomeStart, TopicStart, lineFromButton } from './quick-create.mjs';
import { Superseded } from './in-place-navigation.mjs';
import { readFailure, supportsAdmission } from './freshness.mjs';
import { refreshesContent, refreshesReading, reloader } from './live.mjs';
import { KeyTree } from './key-tree.mjs';
import { keyAction } from './pane-keys.mjs';
import { arrangeItems, book, entriesOf, levelArgs, moved, movedWords, orderOf, rowKey, scopeOf, toSave } from './outline-order.mjs';
import { panes } from './panes.mjs';
import { presses, questionTarget } from './waiting-questions.mjs';
import { OutlineDossiers, OutlineStarPages } from './outline-dossiers.mjs';
import { glyph } from './glyphs.mjs';
import { topicWaitFeedback, watchAnswerFeedback } from './answer-feedback.mjs';
import { RailDimming } from './rail-dimming.mjs';
import { OutcomeFollowing } from './outcome-following.mjs';
import { handoverSheet, questionHandover } from './question-handover.mjs';
import { RailTopicFold } from './rail-topic-fold.mjs';
import { OutlineReturn } from './outline-return.mjs';
import { SidebarChanges, mergeSidebarDirty, sidebarReloader } from './sidebar-refresh.mjs';
import { reportScriptFault } from './page-notices.mjs';
import { clearOutlineSnapshot, outlineSnapshotKey, readOutlineSnapshot, snapshotPage, writeOutlineSnapshot } from './outline-snapshot.mjs';
import { waitingFavicon } from './waiting-favicon.mjs';
import { OutlineFolders, canFileCurrent, folderCounts, validFolderTree } from './outline-folders.mjs';
import { FolderSelection, leavesPlacement } from './folder-selection.mjs';
import { FolderDrag } from './folder-drag.mjs';
import { FolderMoves } from './folder-move.mjs';
import { RailRenameClick, RailTopicRename } from './rail-rename.mjs';

const count = value => Number.isSafeInteger(value) && value > 0 ? value : 0;
// The questions waiting on the reader in one outcome, as its light counts them.
export const asksIn = item => item?.light?.light === 'waiting' && item.light.short?.kind === 'asks' ? count(item.light.short.count) : 0;
// Older retained outline snapshots predate the reader's shared dossier count.
export const waitingIn = item => validWaitCounts(item?.wait_counts)
  ? waitTotal(item.wait_counts) : asksIn(item) + count(item?.cover_waiting);
// Count the links actually drawn, including held rows and visible aliases.
// Match the New filter in rails.css without forcing a style or layout read.
function visibleTopicAsks(topics, onlyNew, feedback) {
  const latest = new Map(), visible = new Map();
  for (const link of topics.querySelectorAll('a[data-topic-id]')) {
    const copy = topicAskSnapshot(link);
    if (!copy) continue;
    const id = link.dataset.topicId, prior = latest.get(id);
    // A fresh zero can invalidate an old Ask even if New hides the home row.
    // Some list responses have no watermark. Compare read order in that case.
    const byVersion = prior?.version && copy.version && copy.version !== prior.version;
    if (!prior || (byVersion ? copy.version > prior.version : copy.order > prior.order)) latest.set(id, copy);
    if (!copy.asks || onlyNew && !link.querySelector('.rail-pip[data-lands],.unread-count')) continue;
    let node = link;
    while (node && node !== topics && !node.hidden &&
        !(node.tagName === 'DETAILS' && (!node.open || onlyNew))) node = node.parentElement;
    if (node === topics) visible.set(id, Math.max(visible.get(id) ?? 0, copy.asks));
  }
  let total = 0;
  for (const [id, shown] of visible) {
    // Never subtract more than a visible row shows or the latest read confirms.
    const pending = feedback?.topicId === id ? feedback.remaining : Infinity;
    total += Math.min(shown, latest.get(id).asks, pending);
  }
  return total;
}

// Topic pages, folders and the local fold can change independently of the
// outline total. Repaint just this balloon from the last projected total.
function paintConversationAsks(outcome, filter, feedback) {
  const { item, topics, balloon, waitingBadge, askTotal } = outcome;
  if (askTotal === undefined) return;
  const number = askTotal && !topics.hidden
    ? Math.max(0, askTotal - visibleTopicAsks(topics, filter === 'new', feedback)) : askTotal;
  const label = `${item.title}, its page${number ? ', ' + askTitle(number) : ''}`;
  if (balloon.getAttribute('aria-label') !== label) balloon.setAttribute('aria-label', label);
  const hideBadge = !number || topics.hidden;
  if (waitingBadge.hidden !== hideBadge) waitingBadge.hidden = hideBadge;
  paintAskBadge(waitingBadge, hideBadge ? 0 : number);
}

// Speak the total and enable the oldest-unread destination only when
// folded. An expanded outcome leaves that detail to its topics.
export function rowCount(item, { open = false } = {}) {
  if (open) return { unread: 0, addressed: 0 };
  return { unread: count(item?.unread), addressed: count(item?.addressed) };
}
// Everything new and every question waiting, across every outcome listed.
export function totals(items) {
  let fresh = 0, waiting = 0;
  for (const item of items ?? []) { fresh += count(item.unread); waiting += waitingIn(item); }
  return { fresh, waiting };
}
// What is new outside the outcome being read: how much, in how many outcomes,
// and how many questions wait there. The line under a phone's header says it.
export function elsewhere(items, here) {
  let fresh = 0, where = 0, waiting = 0;
  for (const item of items ?? []) {
    if (item.id === here) continue;
    if (count(item.unread)) { fresh += count(item.unread); where += 1; }
    waiting += waitingIn(item);
  }
  return { fresh, where, waiting };
}
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
export function elsewhereWords({ fresh, where, waiting }) {
  return [fresh ? `${fresh} new in ${plural(where, 'other outcome', 'other outcomes')}` : '', waiting ? `${waiting} waiting on you` : ''].filter(Boolean).join(' · ');
}
// Only New hides outcomes. Waiting uses the existing row marks as a dim layer.
export function shownUnder(filter, item, following) {
  if (filter === 'new') return count(item?.unread) > 0 && (!following || following.has(item.id) === false);
  return true;
}

// One fold per outcome, kept for this reader and instance in this tab.
// Before an all command, new outcomes start folded except the current one.
// Filters open matching outcomes without replacing remembered choices.
const disclosureKey = (instance, actor) => `aim-next.outline-open.${JSON.stringify([instance, actor])}`;

export class Opened {
  constructor(storage = null, key = null) {
    Object.assign(this, { storage, key }); this.marks = new Map(); this.every = null;
    this.unsaved = new Map(); this.unsavedAll = null;
    this.read();
  }
  read() {
    try {
      const saved = JSON.parse(this.storage?.getItem(this.key) ?? '{}');
      if (saved && typeof saved === 'object' && !Array.isArray(saved)) {
        // The old flat boolean map is still admitted. Keep the default outside
        // the marks so no valid outcome id becomes a reserved preference key.
        const marks = saved.marks && typeof saved.marks === 'object' && !Array.isArray(saved.marks) ? saved.marks : saved;
        this.every = marks !== saved && typeof saved.every === 'boolean' ? saved.every : null;
        this.marks = new Map(Object.entries(marks).filter(([, open]) => typeof open === 'boolean'));
      }
    } catch { /* unavailable or invalid disclosure: use the defaults */ }
    // Failed writes still hold on this page, and merge when storage recovers.
    if (this.unsavedAll !== null) { this.every = this.unsavedAll; this.marks.clear(); }
    for (const [id, open] of this.unsaved) this.marks.set(id, open);
  }
  isOpen(id, here = null, filter = null) {
    if (filter) return true;
    if (this.marks.has(id)) return this.marks.get(id);
    return this.every ?? id === here;
  }
  save() {
    try {
      if (this.key === null || !this.storage) return;
      this.storage.setItem(this.key, JSON.stringify({ every: this.every, marks: Object.fromEntries(this.marks) }));
      this.unsaved.clear(); this.unsavedAll = null;
    }
    catch { /* the choices still hold in this page */ }
  }
  set(id, open) {
    this.read(); // Home and the retained outline share this tab’s choices.
    this.marks.set(id, open); this.unsaved.set(id, open); this.save();
  }
  // Every outcome, including those not loaded yet; later choices are exceptions.
  all(open) {
    this.marks.clear(); this.every = open;
    this.unsaved.clear(); this.unsavedAll = open;
    this.save();
  }
}

const starRetryDelays = [2000, 8000, 30000];
const element = (doc, tag, props = {}, ...children) => {
  const node = Object.assign(doc.createElement(tag), props);
  node.append(...children); return node;
};
function closedTopicGroup(doc, name, where) {
  const title = name === 'done' ? 'Done' : 'Archived';
  const details = element(doc, 'details', { className: 'topic-group', hidden: true });
  const label = element(doc, 'summary', { textContent: title });
  const host = element(doc, 'div', { className: 'topic-list' });
  const more = element(doc, 'button', { type: 'button', textContent: `More ${name} topics`, hidden: true });
  host.setAttribute('aria-label', `${title} topics in ${where}`);
  details.append(label, host, more);
  return { details, label, host, more };
}
function footerControl(doc, title, icon) {
  const badge = element(doc, 'span', { className: 'ol-footer-count', hidden: true });
  badge.setAttribute('aria-hidden', 'true');
  const control = element(doc, 'button', { type: 'button', className: 'ol-footer-control', tabIndex: -1 },
    glyph(icon, doc, 17), badge);
  control.setAttribute('aria-label', title);
  return { control, badge };
}
function topicFooter(doc, done, archived, pick) {
  const controls = element(doc, 'div', { className: 'ol-footer-glyphs' });
  const entries = [];
  for (const [group, title, icon] of [[done, 'Done', 'topics-done'], [archived, 'Archived', 'archive']]) {
    Object.assign(group, footerControl(doc, title, icon));
    group.label.hidden = true;
    group.control.hidden = true;
    group.control.setAttribute('aria-expanded', 'false');
    group.control.addEventListener('click', () => { group.details.open = !group.details.open; });
    entries.push(group);
  }
  controls.append(...entries.map(entry => entry.control));
  const row = {
    controls,
    visible: () => entries.map(entry => entry.control).filter(control => control.getClientRects().length),
    current() {
      const visible = this.visible();
      return visible.includes(this.selected) ? this.selected : visible[0];
    },
  };
  for (const { control } of entries) {
    // A press selects the tree row. The footer only shows the ring for keys.
    const clearPointerFocus = () => { delete control.dataset.pointerFocus; };
    control.addEventListener('keydown', clearPointerFocus);
    control.addEventListener('blur', clearPointerFocus);
    control.addEventListener('click', event => {
      if (!plainClick(event)) return;
      pick(row, control);
      control.toggleAttribute('data-pointer-focus', event.detail > 0);
    });
  }
  controls.railFooter = row;
  done.details.railFooter = row;
  archived.details.railFooter = row;
  return controls;
}
// A creation control borrows its drawing from the page's New message button.
function creationButton(doc, { id, className, label }, glyph) {
  const button = element(doc, 'button', { type: 'button', className: 'ol-pencil ' + className, id, tabIndex: -1 });
  button.setAttribute('aria-label', label);
  button.append(glyph);
  return button;
}
// Saving a move in a flat list must not copy completion order into saved
// ranks. toSave retains previously placed Done topics as it does unloaded rows.
function placedTopics(box) {
  const links = [...box.querySelectorAll('a[data-topic-id]')];
  return [...new Set(links.filter(link => link.parentElement?.dataset?.topicGroup !== 'done')
    .map(link => link.dataset.topicId))];
}

// A topic row's title, without its count and the words read out for it.
function rowTitle(link) {
  const copy = link.cloneNode(true);
  for (const part of copy.querySelectorAll('.sr-only, .unread-count, .rail-need, .rail-reply, .topic-state, .topic-work, .rail-hotkeycap, .ol-alias-arrow, .ol-unfollowed')) part.remove();
  return copy.textContent.replace(/\s+/g, ' ').trim();
}
const plainClick = event => event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;

export class OutlineRail {
  // host: the outline's element (the shell's). open(target, title): through
  // the page's guard (shell.open). read(name, args, readClass): a read for the
  // outline's own lists, through whichever run is up (shell.view).
  // Device preferences use storage. Navigation and snapshots use tabStorage.
  constructor({ host, open, read, listen, storage = null, tabStorage = null, sessionMarker = () => undefined,
    sessionFenced = () => false, doc = host.ownerDocument }) {
    Object.assign(this, { host, open, read, storage, tabStorage, sessionMarker, sessionFenced, doc });
    this.handles = null; this.filter = null; this.outcomes = new Map(); this.unlisten = null; this.started = false;
    this.pages = null; this.opened = new Opened(); this.failed = false; this.listRead = false; this.run = 0; this.badgeChoice = 0; this.watch = null; this.watched = null;
    const reload = sidebarReloader(async dirty => {
      const handles = this.handles;
      // Only this pass can share the opening's viewport reads. A queued
      // full reload (including a return after a gap) needs a new baseline.
      try { return await this.load(dirty); }
      finally { if (handles === this.handles) this.openingStarReads = null; }
    });
    this.reload = (dirty = null) => {
      // A real star can arrive alongside draft saves or counts. Start its own
      // authorized read now. The normal refresh still owns the change cursor.
      const id = this.handles?.topic?.id;
      if (id && dirty?.has('stars') && (!dirty.starTopics || dirty.starTopics.has(id)))
        this.dossiers.refreshCurrent(id);
      return reload(dirty);
    };
    this.paintWaitingFavicon = waitingFavicon(doc);
    this.build();
    // Navigation Timing describes the document, not later in-place arrivals.
    const navigation = doc.defaultView.performance?.getEntriesByType?.('navigation')?.[0]?.type ?? 'navigate';
    this.monogramNavigation = this.oneOutcome ? navigation : null;
    this.firstLink = navigation === 'navigate';
    // The outline survives in-place moves, but the Prefs panel does not.
    // Observe the same switch for a press, Reset, and Undo.
    const Observer = doc.defaultView.MutationObserver;
    if (Observer) new Observer(() => {
      this.monogramNavigation = this.monogramStart = null;
      if (!this.handles) return;
      this.filter = null;
      this.paint();
      this.reload(new Set(['topics']));
    }).observe(doc.documentElement, { attributes: true, attributeFilter: ['data-one-outcome'] });
    this.folderSelection = new FolderSelection(this);
    this.topicRename = new RailTopicRename(this);
    this.renameClick = new RailRenameClick(doc, target => this.topicRename.cancelPending(target));
    this.phoneMedia = doc.defaultView.matchMedia('(max-width: 760px)');
    this.drawerMedia = doc.defaultView.matchMedia('(max-width: 760px), (pointer: coarse)');
    this.drawerMedia.addEventListener?.('change', () => { this.syncForYou(); this.paint(); });
    this.folderMoves = new FolderMoves(this);
    this.folderDrag = new FolderDrag(this);
    this.listen = listen;
    this.phoneMedia.addEventListener?.('change', () => {
      for (const outcome of this.outcomes.values()) {
        for (const row of outcome.folders.rows.values()) row.button.draggable = !this.phone;
      }
      this.paint();
    });
    const scrollport = host.closest('.rail');
    if (scrollport) {
      const ownScroll = () => { this.savedScrollTop = null; this.linkedOutcome = null; };
      for (const type of ['pointerdown', 'wheel', 'keydown']) {
        scrollport.addEventListener(type, ownScroll, { capture: true, passive: true });
      }
    }
    this.dimming = new RailDimming({ host, storage, doc, enabled: () => {
      const home = this.menus?.home?.handles;
      return Boolean(this.handles || home?.bootstrap.actor_kind === 'human' && home.current());
    } });
    this.menus = new OutlineMenus(this);
    this.starMove = 0;
    this.starPages = new OutlineStarPages(this);
    this.dossiers = new OutlineDossiers(this);
    this.notebookStars = new OutlineDossiers(this,{pages:true});
    this.imageStars = new OutlineDossiers(this, { pictures: true });
    this.starLists = [this.dossiers, this.notebookStars, this.imageStars];
    // ↑ above its first row (New outcome, the heading's pencil) and ↓ below its last go on in the side rail: up to the
    // chips and the logo block, down to the account tile (arrow-reach.mjs).
    this.tree = new KeyTree({ root: this.list, doc: this.doc, column: this.host.closest('.rail') ?? this.host, rows: () => this.treeRows(), act: (action, row, rows) => this.act(action, row, rows), selectOnPress: true, also: [this.newOutcome] });
    // ⇧⌘→ and ⇧⌘← open and fold every outcome from anywhere in the outline:
    // its rows (the tree hears those), its chips or New outcome.
    this.host.addEventListener('keydown', event => {
      const action = keyAction(event);
      if (action !== 'open-all' && action !== 'fold-all') return;
      event.preventDefault();
      this.setAll(action === 'open-all');
    });
    // Undo is for the moves just made: once the keys leave the outline, they are kept as they are.
    this.list.addEventListener('focusout', event => { if (event.relatedTarget && !this.tree.holds(event.relatedTarget)) book.forget(); });
    // The person's order, as it is now: moved here, on another device, or put back.
    book.listen(scope => { if (scope === scopeOf(null)) this.paint(); });
  }
  build() {
    const doc = this.doc;
    this.newCount = element(doc, 'span', { className: 'n' });
    this.waitingCount = element(doc, 'span', { className: 'n' });
    this.onlyNew = element(doc, 'button', { type: 'button', className: 'chip ol-only', id: 'outline-only-new' }, this.newCount, ' new');
    const lamp = element(doc, 'span', { className: 'outcome-light' }); lamp.dataset.light = 'waiting'; lamp.setAttribute('aria-hidden', 'true');
    this.onlyWaiting = element(doc, 'button', { type: 'button', className: 'chip ol-only', id: 'outline-only-waiting' }, lamp, this.waitingCount, ' waiting on you');
    for (const [chip, filter] of [[this.onlyNew, 'new'], [this.onlyWaiting, 'waiting']]) {
      chip.setAttribute('aria-pressed', 'false');
      chip.onclick = () => this.setFilter(this.filter === filter ? null : filter);
    }
    const sums = element(doc, 'div', { className: 'ol-sums' }, this.onlyNew, this.onlyWaiting);
    watchAnswerFeedback(this.waitingCount, () => this.paintWaitingCount());
    sums.setAttribute('role', 'group'); sums.setAttribute('aria-label', 'Across outcomes and Messages');
    // New outcome is the heading's pencil, the first row of the outline's keys.
    this.newOutcome = creationButton(doc, { id: 'outline-new-outcome', className: 'ol-new-outcome', label: 'New outcome' }, glyph('pencil', doc));
    const heading = element(doc, 'div', { className: 'rail-heading ol-heading' }, element(doc, 'h2', { textContent: 'Outcomes', id: 'outline-heading' }),
      element(doc, 'span', { className: 'ol-heading-tools' }, this.newOutcome));
    this.list = element(doc, 'ul', { className: 'ol-list' });
    this.list.setAttribute('aria-labelledby', 'outline-heading');
    this.empty = element(doc, 'p', { className: 'empty ol-empty', hidden: true });
    this.message = element(doc, 'p', { className: 'notice', hidden: true }); this.message.setAttribute('role', 'status');
    this.retry = element(doc, 'button', { type: 'button', textContent: 'Retry outcomes', hidden: true });
    this.retry.onclick = () => this.reload();
    this.more = element(doc, 'button', { type: 'button', textContent: 'More outcomes', hidden: true });
    this.more.onclick = () => this.loadMore();
    const key = element(doc, 'p', { className: 'topics-key muted ol-key' }, element(doc, 'span', { className: 'topic-work' }), ' Posted in or worked on in the last hour, or waiting on an answer');
    key.setAttribute('aria-hidden', 'true');
    this.peopleRail = new PeopleRail(this);
    this.host.replaceChildren(sums, this.peopleRail.wide, heading, this.peopleRail.column,
      this.list, this.empty, this.message, this.retry, this.more, key);
    this.host.hidden = true;
  }
  // A run of the page starts (in-place-navigation.mjs): the outline shows on
  // a topic and a Conversation, and stays put while the run reads. The place
  // before is no longer current; its loaded rows stay while the next run reads.
  begin(feed, route) {
    if (this.topicVisit?.id !== route?.id || route?.kind !== 'topic') this.finishTopicVisit();
    else if (this.topicVisit) this.topicVisit.priorId = null;
    this.forYou?.dispose();
    this.forYou = null;
    this.topicRename?.begin(feed);
    if (!feed) {
      this.renameClick?.clear();
      this.topicRename?.closeIdle();
    }
    this.savedScrollTop = null;
    this.linkedOutcome = null;
    this.menus.reset();
    this.handover?.close();
    this.handover = null;
    this.folderDrag?.clear();
    this.single?.cancelGestures();
    this.monogramChoice = null;
    this.folderSelection?.begin();
    this.host.hidden = !feed || !this.started;
    this.starFailure = null;
    // topicsFor can initialize a different identity before ready. Associate
    // the checkpoints with the projection they actually describe, here.
    if (!feed || this.sidebarChanges) {
      const snapshot = feed && this.sidebarChanges?.snapshot();
      this.retainedSidebar = snapshot ? { snapshot, identity: this.identity, ...this.openLists() } : null;
    }
    this.replayTopic = null;
    this.dossiers.begin(Boolean(this.retainedSidebar));
    this.notebookStars.begin(Boolean(this.retainedSidebar));
    this.imageStars.begin(Boolean(this.retainedSidebar));
    this.run += 1; this.handles = null;
    this.sidebarChanges = null;
    this.resumeOutline = null;
    this.warmOutlineScopes = null;
    this.unlisten?.(); this.unlisten = null;
    this.colorUnlisten?.(); this.colorUnlisten = null;
    for (const outcome of this.outcomes.values()) { outcome.rail?.invalidate(); outcome.folders?.invalidate(); }
    this.folderRefresh = this.folderRefreshReading = null;
    this.clearCardRail();
    if (!feed) return;
    // Under the page's header on a phone: how much is new in the other
    // outcomes, which opens the outline (rail-drawer.mjs opens on data-opens-rail).
    const header = this.doc.querySelector('#main > .topic-header');
    if (header && !this.doc.getElementById('outline-elsewhere')) {
      const line = element(this.doc, 'button', { type: 'button', id: 'outline-elsewhere', className: 'outline-elsewhere', hidden: true });
      line.dataset.opensRail = ''; line.setAttribute('aria-controls', 'rail');
      header.after(line);
    }
    this.paintHeader();
  }
  openLists() {
    const open = new Set(), folders = new Set();
    for (const [id, outcome] of this.outcomes) {
      const rail = outcome.rail;
      if (!this.isOpen(id) || outcome.li.hidden || !rail?.pages.started || rail.denied ||
          rail.loading || rail.retry?.hidden === false) continue;
      open.add(id);
      // A direct folder expansion can also be interrupted, independently
      // of a scheduled folder refresh. Keep the settled root in either case.
      if (this.folderRefresh?.has(outcome) || this.folderRefreshReading?.has(outcome.folderRefreshToken) ||
          [...outcome.folders.rows.values()].some(row => !row.body.hidden && row.rail?.loading)) folders.add(id);
    }
    return { open, folders };
  }
  // The topic's OutcomeScope normally reads its own list before ready().
  // Where that row is already known, let the retained window cover the gap
  // between the old list and the new page's first recorded-action checkpoint.
  resumeTopicList(rail, bootstrap) {
    const kept = this.retainedSidebar, id = rail.pages.workspaceId;
    if (!kept || kept.identity !== this.identity || !supportsAdmission(bootstrap) || !kept.open.has(id)) return false;
    const outcome = this.outcomes.get(id), topic = rail.selected?.id;
    if (outcome?.rail !== rail || !topic) return false;
    // An alias alone cannot establish which row should own the highlight.
    // Let the normal root read confirm missing or truncated placement.
    const root = rail.pages.loaded.get(topic), placement = rail.pages.selectedHome;
    const knownRoot = root && (rail.pages.outlineScope !== 'root' ||
      (placement?.topic_id === topic ? placement.home === null : hasPlacement(root) && root.home === null));
    if (!knownRoot && ![...outcome.folders.rows].some(([id, row]) => {
      const item = row.rail?.pages.loaded.get(topic);
      return !row.body.hidden && !row.rail?.denied && hasPlacement(item) && item.home === id;
    })) return false;
    this.replayTopic = rail;
    return true;
  }
  // The run is up: from now on the outline reads through it and follows its
  // live feed. handles: { view(name, args), live, api, bootstrap, workspaceId,
  // topic (the open topic, or null on a Conversation), route }.
  ready(handles) {
    const firstLink = this.firstLink;
    this.firstLink = false;
    if (this.monogramNavigation) {
      this.monogramStart = startMonograms(this, handles, this.monogramNavigation);
      this.monogramNavigation = null;
    }
    if (handles.route?.kind === 'root' && handles.homeOutcomes) {
      const { instance_id, actor } = handles.bootstrap;
      const opened = new Opened(this.tabStorage, disclosureKey(instance_id, actor));
      this.menus.bindHome(handles, opened);
      return;
    }
    if (!['topic', 'conversation', 'workspace', 'person'].includes(handles.route?.kind)) return;
    this.handles = handles;
    this.syncForYou();
    this.starsPaused = Boolean(handles.deferOutlineStars);
    this.outcomesKey = handles.live?.outcomes ?? null; this.readOutcomesKey = null;
    this.starting = handles.route?.kind === 'workspace';
    const { bootstrap } = handles;
    outcomeColors.bind({ api: handles.api, bootstrap });
    this.colorUnlisten?.(); this.colorUnlisten = outcomeColors.listen(() => this.paint());
    this.dimming.bind(bootstrap.instance_id, bootstrap.actor, handles);
    // What a move of the person's order is sent through, kept for the moments between runs.
    this.sender = { api: handles.api, bootstrap };
    this.initialize(bootstrap, handles.pageMax ?? PAGE);
    this.folderSelection?.bind(handles);
    // Start a fresh linked tab on its destination. Later desktop moves and
    // reloads keep all manual choices, including a folded current outcome.
    if (this.oneOutcome) {
      this.single?.arrive();
      if (this.here) this.filter = null;
    } else {
      this.opened.read();
      const fresh = firstLink && this.opened.every === null && !this.opened.marks.size;
      if (this.here && (this.phone || fresh)) this.opened.set(this.here, true);
      // The drawer and monogram strip already reveal their own selection.
      // A retained tab's scroll belongs to its reader, even on a direct link.
      if (fresh && this.here && handles.route.kind === 'topic' && !this.restored && !this.drawerMedia.matches)
        this.linkedOutcome = this.here;
    }
    this.folderOpened.read();
    this.finishTopicArrival();
    for (const outcome of this.outcomes.values()) {
      if (outcome.folders.paint()) this.refreshFolders(outcome);
    }
    this.unlisten?.();
    const run = this.run, current = () => this.handles === handles && this.run === run;
    this.sidebarChanges = new SidebarChanges({ live: handles.live, bootstrap, current, invalidatePreview: handles.invalidatePreview,
      read: (name, args, readClass) => handles.view(name, args, readClass), context: () => this.changeContext(),
      outcomesKey: this.outcomesKey, actorCheckpoint: handles.outlineActorCheckpoint,
      workspaceCheckpoint: handles.outlineWorkspaceCheckpoint, onMemoryStars: handles.onMemoryStars });
    const kept = this.retainedSidebar;
    this.retainedSidebar = null;
    const resumed = kept && kept.identity === this.identity && this.sidebarChanges.resume(kept.snapshot);
    this.openingStarReads = handles.deferOutlineStars && !resumed && !handles.outcomeChanges ? new WeakMap() : null;
    if (resumed) this.readOutcomesKey = kept.snapshot.readOutcomesKey;
    const returns = this.sidebarChanges.enabled && handles.live && 'seq' in handles.live
      ? new OutlineReturn(handles.live, this.doc.visibilityState === 'visible') : null;
    let full = !resumed;
    let accepted = false, pending = new Set(), returnRead;
    const changed = reloader(async () => {
      if (!current()) return true;
      const seq = returns?.heard;
      const force = full; full = false;
      const requested = pending; pending = new Set();
      try {
        const batch = await this.sidebarChanges.next();
        if (!current()) return true;
        const dirty = force ? null : batch.dirty;
        if (dirty && requested.size) mergeSidebarDirty(dirty, requested);
        const okay = dirty && !dirty.size ? true : await this.reload(dirty);
        if (!current()) return true;
        accepted = okay !== false;
        if (accepted) {
          batch.accept();
          this.replayTopic = null;
          if (returns) returns.read = seq;
          // Initial projection reads can reveal more authorized scopes. Warm
          // those at opening, before a first unrelated send has to do it.
          if (this.sidebarChanges.hasNewScopes()) changed();
        } else {
          full ||= force;
          if (requested.size) mergeSidebarDirty(pending, requested);
        }
        return okay;
      } catch {
        if (!current()) return true;
        accepted = false;
        try {
          const pendingChange = this.sidebarChanges.pendingChange;
          accepted = await this.reload() !== false;
          // The full read covers the last number we heard. The failed window
          // supplies no checkpoint for the next scoped read to accept.
          if (accepted && current()) this.sidebarChanges.confirmRows(pendingChange);
          if (accepted && returns) returns.read = seq;
          return accepted;
        } finally {
          full ||= !accepted;
        }
      }
    });
    this.resumeOutline = returns ? () => {
      const refresh = returns.visibility(this.doc.visibilityState === 'visible');
      if (refresh === 'full') {
        handles.api?.invalidateViews?.();
        full = true;
      }
      if (!refresh) return;
      if (handles.outcomeChanges) handles.outcomeChanges.outlineReturn = true;
      else returnRead = changed();
    } : null;
    let warming = false;
    this.warmOutlineScopes = returns ? () => {
      if (warming) return;
      warming = true;
      // The whole star page is painted together. Learn its visible Notebook
      // scopes once, after the children have taken their place in the rail.
      this.doc.defaultView.requestAnimationFrame(() => setTimeout(() => {
        warming = false;
        if (current() && this.doc.visibilityState === 'visible' && this.sidebarChanges.hasNewScopes()) changed();
      }, 0));
    } : null;
    let openingHome = resumed && handles.route.kind === 'workspace';
    const unlistenOutcome = handles.outcomeChanges?.listen(async (dirty, outlineReturn) => {
      if (!current()) return true;
      if (!returns) return this.reload(dirty);
      // The home's first notification requests every page section. Its
      // cards are new, but the mounted outline has its own change window.
      if (!outlineReturn && !openingHome) mergeSidebarDirty(pending, dirty);
      openingHome = false;
      await changed();
      return accepted;
    });
    const unlistenLive = (returns || !handles.outcomeChanges) ? handles.live?.listen(event => {
      if (!current()) return;
      const refreshed = returns?.observe(event);
      if (typeof event.outcomes === 'string') this.outcomesKey = event.outcomes;
      this.sidebarChanges.observe(event);
      if (this.doc.visibilityState !== 'visible' || handles.outcomeChanges) return;
      if (!refreshesContent(event) && !refreshesReading(event)) return;
      if (!this.sidebarChanges.enabled) {
        // Older servers lack scoped changes. Preserve their immediate load
        // and opaque-key list caching, including folded-outcome counts.
        if (event.state === 'live') this.reload();
        else if (event.kind === 'commit') {
          const dirty = new Set(['topics', 'stars', 'pages', 'counts']);
          if (this.outcomesKey === null || this.outcomesKey !== this.readOutcomesKey) dirty.add('outcomes');
          this.reload(dirty);
        }
      } else if (event.state === 'live') {
        if (refreshed && returnRead) {
          // A reconnect can arrive before the full return read settles.
          // Consult that read before deciding whether the outline still owes work.
          const returning = returnRead, pendingChange = this.sidebarChanges.pendingChange;
          const reconnected = () => {
            if (returnRead !== returning || !current() || this.doc.visibilityState !== 'visible') return;
            if (full || returns.sequence() !== returns.read) changed();
            else if (accepted && returns.read != null) this.sidebarChanges.confirmRows(pendingChange);
          };
          returning.then(reconnected, reconnected);
        } else {
          full = true;
          changed();
        }
      }
      else if (event.kind === 'commit') changed();
    }) : null;
    this.unlisten = () => { unlistenOutcome?.(); unlistenLive?.(); };
    this.updateCurrentRows();
    this.doc.getElementById('rail')?.setAttribute('aria-label', 'Outcomes');
    this.paint();
    if (resumed) {
      this.peopleRail?.resume(handles);
      const targets = new Set();
      for (const [id, outcome] of this.outcomes) {
        if (!this.isOpen(id) || outcome.li.hidden) continue;
        if (kept.open.has(id)) {
          if (kept.folders.has(id)) this.refreshFolders(outcome);
          continue;
        }
        targets.add(id);
        // Borrow the pending topic's space, leaving the error notice for failures.
        if (!outcome.loadingRow && outcome.parts?.message.hidden && !outcome.rail?.pages.started &&
            !outcome.rail?.pages.items?.length) {
          const label = element(this.doc, 'div', { className: 'rail-topic-pending', textContent: 'Loading…' });
          outcome.loadingRow = element(this.doc, 'div', { className: 'rail-topic-line' }, label);
          outcome.loadingRow.setAttribute('role', 'status');
          outcome.parts.host.before(outcome.loadingRow);
        }
      }
      // A direct link can reach a provisional row beyond the loaded page.
      // Discover its real counts and workspace scope even on a quiet switch.
      const findHere = this.here && this.pages?.next != null && !this.pages.loaded.has(this.here);
      if (openingHome || targets.size || findHere) {
        const routeReads = new Set();
        if (findHere) routeReads.add('outcomes');
        if (openingHome) routeReads.add('cards');
        if (targets.size) routeReads.add('topics');
        mergeSidebarDirty(pending, Object.assign(routeReads, { sidebar: true, topicWorkspaces: targets,
          starTopics: new Set(), pageTopics: new Set(), pictureTopics: new Set() }));
      }
    }
    if (!handles.outcomeChanges) {
      const projection = this.sidebarChanges.enabled ? changed() : this.reload();
      // The first lists can reveal the topic rows that supply the star loads.
      if (handles.deferOutlineStars) handles.api?.openingTiming?.trackStarWork(projection);
    }
    this.refreshCreatedLists();
    this.topicRename?.resume(handles);
  }
  startStars(handles) {
    if (this.handles !== handles || !this.starsPaused) return;
    this.starsPaused = false;
    this.dossiers.sync();
    this.notebookStars.sync();
    this.imageStars.sync();
  }
  // Watch the authorized open workspace lists and only Notebook topics whose
  // starred pages are displayed. Personal changes cover stars/counts globally.
  changeContext() {
    const topics = new Map(), scopes = [], starredTopics = new Set(), pages = new Map();
    for (const [id, outcome] of this.outcomes) {
      // Folded outcomes still show live counts. Their workspace keys must be
      // watched too, while actual topic lists are read only when open.
      if (this.pages?.loaded.has(id) || this.handles?.route?.kind === 'workspace' && id === this.here) scopes.push({ kind: 'workspace', id });
      for (const rail of [outcome.rail, ...[...(outcome.folders?.rows.values() ?? [])].map(row => row.rail)]) {
        for (const list of rail?.lists ?? []) for (const item of list.pages.items) topics.set(item.id, id);
      }
      if (outcome.conversation?.topic_id) topics.set(outcome.conversation.topic_id, id);
    }
    const current = this.handles?.currentTopic?.() ?? this.handles?.topic;
    if (current) {
      topics.set(current.id, current.workspace_id);
      if (!this.pages?.loaded.has(current.workspace_id)) scopes.push({ kind: 'topic', id: current.id });
    }
    for (const [id, state] of this.dossiers.states) if (state.visible !== false && state.stars.length) starredTopics.add(id);
    const pictureTopics = new Set();
    for (const [id, state] of this.imageStars.states) if (state.visible !== false && state.stars.length) pictureTopics.add(id);
    for (const [id, state] of this.notebookStars.states) if (state.visible !== false && state.inViewport !== false && state.stars.length) {
      pages.set(id, new Set(state.stars.map(item => item.item_id)));
      scopes.push({ kind: 'topic', id });
    }
    const people = this.handles?.bootstrap?.actor_kind === 'human' && Boolean(this.peopleRail);
    return { scopes, topics, starredTopics, pages, pictureTopics, people };
  }
  confirmSnapshot(bootstrap) {
    const key = this.sessionFenced() ? null : outlineSnapshotKey(bootstrap, this.sessionMarker());
    if (key === this.snapshotKey) return;
    const saved = readOutlineSnapshot(this.tabStorage, key, bootstrap.instance_id, bootstrap.outline_version);
    this.snapshotKey = key;
    this.savedProjection = saved;
  }
  clearSnapshot() {
    this.forYou?.clear();
    clearOutlineSnapshot(this.tabStorage);
    this.paintWaitingFavicon?.(false);
    this.snapshotKey = null;
    this.savedProjection = null;
    this.savedTopicPages = null;
    this.savedScrollTop = null;
    this.dossiers.saved = null;
    this.notebookStars.saved = null;
  }
  clearRows() {
    this.peopleRail?.clear();
    this.single?.dispose();
    this.single = null;
    this.topicRename?.clear();
    this.clearCardRail();
    this.createdLists?.clear();
    this.closeOutcomeLine?.(false);
    for (const outcome of this.outcomes.values()) {
      outcome.closeTopicLine?.(false);
      outcome.rail?.invalidate();
      outcome.folders?.dispose();
      outcome.fold.dispose();
      outcome.li.remove();
    }
    this.outcomes.clear();
    this.dossiers.reset();
    this.notebookStars.reset();
    this.imageStars.reset();
    this.savedTopicPages = null;
    this.restored = false;
  }
  scheduleSnapshot() {
    if (!this.tabStorage || !this.snapshotKey || !this.listRead) return;
    clearTimeout(this.snapshotTimer);
    this.snapshotTimer = setTimeout(() => this.saveSnapshot(), 150);
  }
  saveSnapshot() {
    if (!this.tabStorage) return;
    clearTimeout(this.snapshotTimer);
    if (!this.handles || !(this.listRead || this.restored) || !this.pages.started || this.failed) return;
    if (this.sessionFenced() || this.snapshotKey !== outlineSnapshotKey(this.bootstrap, this.sessionMarker())) {
      this.clearSnapshot();
      return;
    }
    if (!this.snapshotKey) return;
    const topics = [];
    const known = new Set();
    for (const [id, { rail }] of this.outcomes) {
      if (!rail || rail.denied || !this.pages.loaded.has(id)) continue;
      for (const { name, pages } of rail.lists) {
        if (!pages.started) continue;
        const page = snapshotPage(pages);
        topics.push({ id, name, page, readAt: pages.readAt });
        for (const item of page.items) known.add(item.id);
        if (page.conversation_topic) known.add(page.conversation_topic.id);
      }
    }
    writeOutlineSnapshot(this.tabStorage, this.snapshotKey, this.readOutcomesKey ?? this.bootstrap.outline_version,
      { outcomes: snapshotPage(this.pages), topics,
        dossiers: this.dossiers.snapshot(known), pages: this.notebookStars.snapshot(known),
        scrollTop: this.phone || this.oneOutcome ? undefined : this.savedScrollTop ?? this.host.closest('.rail')?.scrollTop });
  }
  railIdentity(bootstrap) {
    return JSON.stringify([bootstrap.instance_id, bootstrap.actor, bootstrap.authority?.authority_id,
      bootstrap.authority?.authority_epoch, this.snapshotKey]);
  }
  // The admitted topic can paint before its workspace read. Only borrow a
  // label from this session's outline, never a link or a provisional ID.
  knownOutcomeTitle(bootstrap, id) {
    if (this.sessionFenced() || !this.snapshotKey ||
        this.snapshotKey !== outlineSnapshotKey(bootstrap, this.sessionMarker())) return;
    const current = this.identity === this.railIdentity(bootstrap);
    const item = (current ? this.pages : this.savedProjection?.outcomes)?.loaded.get(id);
    if (item?.title && !item.provisional) return item.title + (item.title_truncated ? '…' : '');
  }
  initialize(bootstrap, pageMax = PAGE) {
    this.confirmSnapshot(bootstrap);
    const identity = this.railIdentity(bootstrap);
    if (this.started && this.identity === identity) return;
    this.retainedSidebar = null;
    if (this.started) this.clearRows();
    this.started = true; this.bootstrap = bootstrap; this.pageMax = pageMax; this.identity = identity;
    this.following = bootstrap.actor_kind === 'human' ? new OutcomeFollowing() : null;
    this.listRead = false; this.failed = false;
    this.opened = new Opened(this.tabStorage, disclosureKey(bootstrap.instance_id, bootstrap.actor));
    this.folderOpened = new Opened(this.tabStorage, `aim-next.folder-open.${JSON.stringify([bootstrap.instance_id, bootstrap.actor])}`);
    this.restored = Boolean(this.savedProjection);
    this.pages = this.savedProjection?.outcomes ?? new WorkspacePages(bootstrap.instance_id);
    this.savedTopicPages = this.savedProjection?.topics;
    this.savedScrollTop = this.oneOutcome ? null : this.savedProjection?.scrollTop ?? null;
    if (this.savedProjection) {
      book.learn(scopeOf(null), this.pages.order);
      const known = new Set();
      for (const lists of this.savedTopicPages.values()) for (const pages of lists.values()) {
        for (const item of pages.items) known.add(item.id);
      }
      this.dossiers.restore(this.savedProjection.dossiers, known);
      this.notebookStars.restore(this.savedProjection.pages, known);
      this.savedProjection = null;
    }
    this.newOutcomeLine();
  }
  // Names for feed links come only from the current reader's retained
  // outline. Never open a fold or create a list to find one.
  listedTopicName(id, reader) {
    if (!reader || this.sessionFenced() || this.bootstrap?.actor !== reader.actor ||
        this.bootstrap?.instance_id !== reader.instance_id) return null;
    const listed = rail => {
      if (!rail || rail.denied) return null;
      for (const { pages } of rail.lists) {
        const item = pages.started && pages.loaded.get(id);
        if (item?.title) return item.title;
      }
    };
    for (const outcome of this.outcomes.values()) {
      if (outcome.rail?.denied || !this.pages?.loaded.has(outcome.id)) continue;
      if (this.conversationTopicId(outcome) === id) return outcome.item.title;
      const title = listed(outcome.rail);
      if (title) return title;
      for (const row of outcome.folders.rows.values()) {
        const name = listed(row.rail);
        if (name) return name;
      }
    }
    return null;
  }
  // The topic page consumes the same retained rail as its outcome home.
  topicsFor(bootstrap, topic, pageMax) {
    this.initialize(bootstrap, pageMax);
    const outcome = this.outcome({ id: topic.workspace_id, title: 'This outcome', provisional: true });
    const rail = this.ownRail(outcome); rail.updateCurrent(topic); return rail;
  }
  // Set deadlines together after a batch settles. A single wake-up puts
  // every due projection back in the normal twenty-topic queue.
  scheduleStarRecovery() {
    if (this.starRecoveryScheduled) return;
    this.starRecoveryScheduled = true;
    queueMicrotask(() => {
      this.starRecoveryScheduled = false;
      this.recoverStars();
    });
  }
  recoverStars(foreground = false) {
    clearTimeout(this.starRetryTimer);
    this.starRetryTimer = null;
    const now = Date.now();
    let next = Infinity, parent = null;
    for (const list of this.starLists) {
      for (const [state, pending] of list.recoveries ?? []) {
        if (pending.attempt === undefined) {
          // A manual retry can include lost contact, never a refused session.
          if (foreground && !pending.more && state.error?.kind === 'retry' && state.inViewport && pending.current())
            list.load(state, false, pending.current, { foreground });
          continue;
        }
        if (!pending.current()) {
          list.deferRecovery(state);
          continue;
        }
        if (pending.attempt >= starRetryDelays.length) parent ??= state.parent;
        pending.due ??= now + (starRetryDelays[pending.attempt] ?? 60000);
        // A press can land while the minute read still owns this row.
        // Keep one request on that recovery, never on the reusable row.
        if (foreground) pending.requested = true;
        if (!state.busy && (pending.requested || pending.due <= now)) {
          pending.due = Infinity;
          list.load(state, false, null, { foreground: Boolean(pending.requested), retry: pending });
        }
        next = Math.min(next, pending.due);
      }
    }
    if (next < Infinity) this.starRetryTimer = setTimeout(() => this.recoverStars(), Math.max(0, next - now));
    this.paintStarRetry(parent);
  }
  paintStarRetry(parent) {
    const topics = parent?.closest('.ol-topics');
    if (!topics) {
      if (this.starRetry?.contains(this.doc.activeElement)) this.starRetryParent?.focus({ preventScroll: true });
      this.starRetry?.remove();
      this.starRetry = this.starRetryParent = null;
      return;
    }
    this.starRetryParent = parent.dataset.starTopicId
      ? parent.closest('.ol-outcome')?.querySelector('.ol-conversation-control') : parent;
    if (!this.starRetry) {
      const words = "Starred items didn't load";
      const retry = element(this.doc, 'button', { type: 'button', tabIndex: -1, textContent: 'Retry' });
      retry.onclick = () => this.recoverStars(true);
      this.starRetry = element(this.doc, 'div', { className: 'ol-star-retry muted' }, words + ' · ', retry);
      this.tree.say(words + ' · Retry');
    }
    if (!topics.contains(this.starRetry)) topics.append(this.starRetry);
  }
  // The person came back to the page: what changed meanwhile shows.
  shown() {
    if (this.doc.visibilityState === 'hidden') {
      if (this.starLists) this.recoverStars();
    } else {
      for (const list of this.starLists ?? []) {
        for (const state of list.states.values()) {
          if (state.visible && state.inViewport && state.stale && state.error?.kind === 'retry') list.reveal(state);
        }
      }
    }
    if (this.resumeOutline) this.resumeOutline();
    else if (this.handles && this.doc.visibilityState === 'visible') {
      this.handles.api?.invalidateViews?.();
      this.reload();
    }
  }
  topicChanged() {
    this.folderSelection?.resumeCompleted();
    const item = this.currentTopicIn(this.here), outcome = this.outcomes.get(this.here);
    const before = outcome?.rail?.selected;
    this.updateCurrentRows();
    this.paint();
    if (item && before?.id === item.id && (before.state !== item.state || before.archived !== item.archived))
      this.refreshFolders(outcome);
  }
  updateCurrentRows() {
    for (const outcome of this.outcomes.values()) {
      const item = this.currentTopicIn(outcome.id);
      outcome.rail?.updateCurrent(item);
      for (const row of outcome.folders.rows.values()) row.rail?.updateCurrent(item);
    }
  }
  paintActorNames() {
    for (const outcome of this.outcomes.values()) {
      this.paintStandIn(outcome);
      outcome.rail?.paintActorNames();
      for (const row of outcome.folders.rows.values()) row.rail?.paintActorNames();
    }
  }

  get oneOutcome() { return this.doc.documentElement?.dataset?.oneOutcome === 'on'; }
  get here() { return this.handles?.personPage ? null : this.handles?.workspaceId ?? null; }
  get phone() { return this.doc.defaultView.matchMedia('(max-width: 760px)').matches; }
  currentTopicIn(id) { const topic = this.handles?.route?.kind === 'topic' ? (this.handles.currentTopic?.() ?? this.handles.topic) : null; return topic && topic.workspace_id === id ? topic : null; }
  // Whether an outcome shows its topics (Opened): the one being read, a peek, or every one a chip shows.
  isOpen(id) {
    if (this.single) return this.single.open.has(id);
    return this.opened.isOpen(id, this.phone ? this.here : null, this.filter === 'new' ? 'new' : null);
  }
  // The outline is how a person moves, so it reads in the foreground lane, as
  // the side rail did. A run's own reads go through that run (handles.view):
  // one still waiting for its turn when the run goes is never sent.
  own(handles) {
    return (name, args) => displayRead(handles.api, name, args,
      (_, openingRetry) => handles.view(name, args, 'foreground', undefined, undefined, undefined, openingRetry),
      { whileBusy: () => handles === this.handles });
  }
  followedItems() {
    const items = this.pages?.items ?? [];
    return this.following?.included(items) ?? items;
  }
  paintStandIn({ id, unfollowedMark }) {
    const off = this.following?.has(id), agent = this.following?.standIns.get(id);
    const label = agent ? 'Unfollowed · ' + (this.handles?.displayPerson?.(agent) ?? nameForId(agent)) : 'Unfollowed';
    if (unfollowedMark.hidden !== !off) unfollowedMark.hidden = !off;
    if (unfollowedMark.textContent !== (off ? label : '')) unfollowedMark.textContent = off ? label : '';
  }
  async chooseStandIn({ id, title }, changing) {
    const handles = this.handles, following = this.following;
    if (!handles || following?.has(id) !== changing || this.handover) return;
    const preview = await handles.view('unfollow_preview', { workspace_id: id }, 'foreground');
    if (this.handles !== handles || this.handover) return;
    const options = questionHandover(preview, handles.bootstrap.instance_id, id);
    // The open picker must never overwrite a newer choice from another device.
    if (following.revision !== preview.unfollow_revision || following.has(id) !== changing) {
      await this.reload(new Set(['following']));
      throw Error('Your followed outcomes changed. Open the menu and choose again.');
    }
    const { dialog, choice } = handoverSheet(this.doc, title, changing, options);
    this.handover = dialog;
    const answer = await choice;
    if (this.handover !== dialog) return;
    this.handover = null;
    if (!answer || this.handles !== handles || handles.readable?.() === false) return;
    await this.setUnfollowed(id, true, preview.unfollow_revision, answer.selected);
  }
  async setUnfollowed(id, unfollowed, revision, standIn) {
    const handles = this.handles;
    if (!handles || !this.following || (this.following.has(id) === unfollowed &&
        (!unfollowed || this.following.standIns.get(id) === standIn))) return;
    if (revision !== this.following.revision) {
      await this.reload(new Set(['following']));
      throw Error('Your followed outcomes changed. Open the menu and choose again.');
    }
    const request = this.following.request(handles.bootstrap, id, unfollowed, standIn);
    let conflict = false;
    try { await this.menus.commands.send(handles, request); }
    catch (error) {
      if (error.receipt?.error?.code !== 'REVISION_CONFLICT') throw error;
      conflict = true;
    }
    if (this.handles !== handles) return;
    // The revision fences the entire list. Recover other devices' changes,
    // including on conflict, without inverting the newer setting.
    handles.followingChanged?.();
    await this.reload(new Set(['following']));
    if (conflict && this.handles === handles && (this.following.has(id) !== unfollowed ||
        (standIn && this.following.standIns.get(id) !== standIn)))
      throw Error('Your followed outcomes changed on another device. Open the menu and choose again.');
  }
  // The current outcome's cards first, then the outcomes and open rail lists,
  // for the run that is up. Settles false when any of them could not be read;
  // what it read lands only while its run is still the page.
  async load(dirty = null) {
    const handles = this.handles, run = this.run, outcomesKey = this.outcomesKey, mine = () => run === this.run;
    if (!handles) return true;
    // Directory edits can arrive on their own while a switch retains the lists.
    // Keep them independent of outcome reads, including any pending list error.
    if (dirty?.size === 1 && dirty.has('people')) {
      this.peopleRail?.refresh(handles);
      return true;
    }
    const openBefore = this.single?.open;
    const starReads = new Set([...this.dossiers.states.values(), ...this.notebookStars.states.values(), ...this.imageStars.states.values()].map(state => state.busy).filter(Boolean));
    const view = this.own(handles), read = args => view('workspaces', args), here = this.here, max = handles.pageMax ?? PAGE;
    const wants = key => !dirty || dirty.has(key);
    const previewVersion = this.forYou?.version;
    // Keep the card list on the outcome home even when the rail is folded.
    const wantsHere = handles.route?.kind === 'workspace' &&
      (wants('cards') || wants('topics') && (!dirty?.topicWorkspaces || dirty.topicWorkspaces.has(here)));
    const first = wantsHere ? this.outcomes.get(here) : null;
    // Only these two loads can share a root page. The cards normally finish
    // before the outline starts, so sharing just pending requests is insufficient.
    const sharedRoot = wantsHere && handles.outcomeTopics ? {} : null;
    const loadCards = outcome => this.cardsFor(outcome).load(false, false, 'initial', sharedRoot);
    const firstRead = first ? await (handles.outcomeTopics ? loadCards(first) : this.loadTopics(first)) : true;
    if (!mine()) return true;
    this.starting = false;
    const following = this.following, previous = following?.ids;
    let preferenceError = null;
    try {
      // A membership change can alter the readable subset at the same revision.
      if (following && (wants('following') || wants('outcomes') || following.revision === null)) {
        try {
          const preference = await view('unfollowed_outcomes', {});
          if (!mine()) return true;
          following.accept(preference, handles.bootstrap.instance_id);
        } catch (error) {
          // An older Core has no setting. Never drop a confirmed preference
          // because a later request failed.
          if (!mine()) return true;
          if (following.revision === null && readFailure(error).code === 'UNKNOWN_VIEW') this.following = null;
          else preferenceError = error;
        }
      }
      if (wants('outcomes')) await reread(this.pages, read, max);
      // Learning a new order can synchronously repaint the rail.
      const beforeOrder = swipeLanding(this.doc?.defaultView);
      if (beforeOrder) await beforeOrder;
      if (!mine()) return true;
      book.learn(scopeOf(null), this.pages.order);
      // The outcome being read is in the outline, however far down the list it is.
      while (!handles.personPage && wants('outcomes') && mine() && !this.pages.loaded.has(here) && this.pages.next !== null) this.pages.accept(await read({ limit: max, cursor: this.pages.next }), this.pages.next);
      if (!mine()) return true;
      // A list read already carries these facts. Ordinary commits refresh only
      // the loaded rows' counts, leaving list metadata and paging untouched.
      if (!wants('outcomes') && (wants('counts') || wants('following'))) await this.loadCounts(view, handles, mine);
      if (!mine()) return true;
      const landing = swipeLanding(this.doc?.defaultView);
      if (landing) {
        await landing;
        if (!mine()) return true;
      }
      if (wants('outcomes')) this.readOutcomesKey = outcomesKey;
      this.failed = preferenceError || false;
    }
    catch (error) {
      if (!mine()) return true;
      if (reportScriptFault(error)) return false;
      if (readFailure(error).kind === 'forbidden') {
        this.clearSnapshot();
        this.clearRows();
        this.pages = this.pages.empty();
      }
      this.failed = error; this.listRead = true; this.paint(); this.restoreSnapshotScroll(true); return false;
    }
    if (wants('people') || wants('outcomes') || (wants('counts') && !dirty?.agentPostsOnly) || wants('following')) this.peopleRail?.refresh(handles);
    this.listRead = true;
    this.restored = false;
    this.paint();
    if (this.linkedOutcome && !this.linkedFrame) {
      // The provisional row can be first until the ordered list arrives.
      // A background tab may not get this frame until the reader opens it.
      this.linkedFrame = this.doc.defaultView.requestAnimationFrame(() => {
        this.linkedFrame = null;
        this.revealLinkedOutcome();
      });
    }
    // Counts can remove the selected outcome from New. Its replacement
    // needs its own topics even if the change named only the old outcome.
    const newlyOpen = id => this.filter === 'new' && this.single?.open.has(id) && !openBefore?.has(id);
    const reads = [];
    // A restored snapshot may omit this outcome until the workspace list arrives.
    const revealed = wantsHere && !first && handles.outcomeTopics ? this.outcomes.get(here) : null;
    if (revealed) reads.push(loadCards(revealed));
    // A directly reached outcome can be readable without being in the
    // person's workspaces list. Its provisional outline row owns its topics too.
    for (const item of this.shownItems()) {
      const newlyShown = this.filter === 'new' && previous?.has(item.id) && !this.following?.has(item.id);
      if (!newlyShown && !newlyOpen(item.id) && (!wants('topics') || dirty?.topicWorkspaces && !dirty.topicWorkspaces.has(item.id))) continue;
      // A newly folded or filtered selection still owes any update skipped
      // by OutcomeScope. Later disclosures rely on the page-owned list.
      const replay = this.replayTopic && item.id === here;
      if (!replay && (!this.isOpen(item.id) || !shownUnder(this.filter, item, this.following))) continue;
      const outcome = this.outcome(item);
      if (outcome === first && !handles.outcomeTopics) continue;
      reads.push(this.loadTopics(outcome, item.id === here ? sharedRoot : null));
    }
    const settled = await Promise.all(reads.map(read => Promise.resolve(read).catch(() => false)));
    const landing = swipeLanding(this.doc?.defaultView);
    if (landing) await landing;
    if (!mine()) return true;
    this.paint();
    // A changed count already requested a fresh preview during paint.
    if (this.forYou && this.forYou.version === previewVersion &&
        (wants('counts') || wants('outcomes') || wants('topics'))) this.forYou.refresh();
    // A full baseline can already include a read-through or archive
    // that the retained folder rows haven't seen.
    for (const outcome of this.outcomes.values()) {
      const changed = (wants('topics') || wants('counts')) &&
        (!dirty?.topicWorkspaces?.size || dirty.topicWorkspaces.has(outcome.id));
      if (changed || newlyOpen(outcome.id) || !outcome.folders.projected && this.pages.loaded.has(outcome.id))
        this.refreshFolders(outcome, false, !dirty?.agentPostsOnly);
    }
    // Share a sync read begun during this pass, but follow any older read
    // (including More/visible-row sync) which may predate the changed window.
    const needsStars = wants('stars') || !dirty?.sidebar && wants('topics');
    const pictures = needsStars ? this.imageStars.refresh(starReads, dirty?.pictureTopics) : [];
    const dossiers = needsStars ? this.dossiers.refresh(starReads, dirty?.starTopics) : [];
    // A change during opening can require another batch. Queue the visible
    // Notebook rows with it, keeping the usual order for individual reads.
    if (!this.openingStarReads || !handles.bootstrap.read_formats?.outline_star_pages?.includes('outline-star-pages-v1'))
      await dossiers;
    const pages = wants('pages') || !dirty?.sidebar && wants('topics') ? this.notebookStars.refresh(starReads, dirty?.pageTopics) : [];
    const stars = (await Promise.all([dossiers, pages, pictures])).flat();
    if (mine()) this.restoreSnapshotScroll(true);
    return !preferenceError && firstRead !== false && settled.every(read => read !== false) && stars.every(Boolean);
  }
  async loadCounts(view, handles, mine) {
    const ids = [...this.pages.loaded.keys()], updates = [];
    const max = handles.bootstrap.limits?.page_max ?? PAGE;
    const validCount = value => Number.isSafeInteger(value) && value >= 0;
    const fields = ['id', 'unread', 'addressed', 'build', 'cover_waiting', 'light'];
    const allowed = new Set([...fields, 'needs_you', 'wait_counts', 'rail_badges', 'uncovered_waiting', 'color', 'color_revision']);
    const fail = () => { throw Error('The outcome counts could not be confirmed. Retry outcomes.'); };
    for (let start = 0; start < ids.length; start += max) {
      const wanted = new Set(ids.slice(start, start + max));
      const answer = await view('workspace_counts', { workspace_ids: [...wanted] });
      if (!mine()) return;
      if (answer?.instance_id !== handles.bootstrap.instance_id || !Array.isArray(answer.items) || answer.items.length !== wanted.size) fail();
      for (const item of answer.items) {
        if (!item || !Object.keys(item).every(key => allowed.has(key)) || !fields.every(key => Object.hasOwn(item, key)) || !wanted.delete(item.id) ||
          ![item.unread, item.addressed, item.cover_waiting, item.build?.unread, item.build?.addressed].every(validCount) ||
          (Object.hasOwn(item, 'needs_you') && !validCount(item.needs_you)) ||
          (Object.hasOwn(item.build, 'needs_you') && !validCount(item.build.needs_you)) ||
          (Object.hasOwn(item, 'wait_counts') && !validWaitCounts(item.wait_counts)) ||
          !validRailBadges(item.rail_badges) ||
          (Object.hasOwn(item, 'uncovered_waiting') && !validCount(item.uncovered_waiting)) ||
          !(item.light === null || typeof item.light === 'object' && typeof item.light.light === 'string')) fail();
        // Never pair an incomplete color with an older row's revision.
        const color = validOutcomeColor(item);
        updates.push({ ...structuredClone(item), color: color ? item.color : undefined, color_revision: color ? item.color_revision : undefined });
      }
    }
    if (!mine()) return;
    // All chunks succeeded. A failed or retired read publishes no partial sum.
    for (const item of updates) {
      const current = this.pages.loaded.get(item.id);
      if (current) {
        const row = { ...current, ...item };
        if (!Object.hasOwn(item, 'needs_you')) delete row.needs_you;
        if (!Object.hasOwn(item, 'rail_badges')) delete row.rail_badges;
        if (!Object.hasOwn(item, 'uncovered_waiting')) delete row.uncovered_waiting;
        this.pages.loaded.set(item.id, row);
      }
    }
  }
  async loadMore() {
    const handles = this.handles, run = this.run;
    if (!handles || this.pages.next === null) return;
    let failed = null;
    try { this.pages.accept(await this.own(handles)('workspaces', { limit: PAGE, cursor: this.pages.next }), this.pages.next); }
    catch (error) { failed = error; }
    if (run !== this.run) return;
    if (reportScriptFault(failed)) return;
    if (failed) this.failed = failed;
    this.paint();
  }
  // An outcome's conversation, for the write shortcut. view: the run's own
  // reads, or by default the outline's, through whichever run is up.
  async readConversation(outcome, view = (name, args) => this.read(name, args, 'foreground')) {
    try {
      const answer = await view('conversation', { workspace_id: outcome.id });
      outcome.conversation = answer.conversation ?? null; outcome.conversationRead = true;
      return true;
    } catch { return false; }
  }
  // One outcome's parts, made once: its row with its pencil, and under it its
  // topic lists (TopicRail, as the side rail drew them).
  outcome(item) {
    let outcome = this.outcomes.get(item.id);
    if (outcome) { outcome.item = item; return outcome; }
    const doc = this.doc, id = item.id;
    const title = element(doc, 'span', { className: 'ol-title' }), standing = element(doc, 'small', { className: 'standing' });
    const unreadMark = element(doc, 'span', { className: 'ol-outcome-unread', hidden: true });
    const unfollowedMark = element(doc, 'span', { className: 'ol-unfollowed', hidden: true });
    const name = element(doc, 'a', { className: 'ol-name' },
      element(doc, 'span', { className: 'ol-name-line' }, title, unreadMark), unfollowedMark, standing);
    name.dataset.workspaceId = id;
    const disclosure = element(doc, 'button', { type: 'button', className: 'ol-disclosure', tabIndex: 0 }, glyph('chevron', doc));
    const balloon = element(doc, 'a', { className: 'ol-conversation-control', tabIndex: -1 }, glyph('conversation', doc, 17));
    const waitingBadge = element(doc, 'span', { className: 'ol-conversation-waiting', hidden: true });
    waitingBadge.setAttribute('aria-hidden', 'true');
    balloon.append(waitingBadge);
    const newFolder = creationButton(doc, { id: `ol-folder-plus-${id}`, className: 'ol-new-folder',
      label: `New folder in ${item.title}` }, glyph('folder-plus', doc));
    const newTopic = creationButton(doc, { id: `ol-pencil-${id}`, className: 'ol-new-topic',
      label: `New topic in ${item.title}` }, glyph('pencil', doc));
    const row = element(doc, 'div', { className: 'ol-row' }, disclosure, name, balloon, newFolder, newTopic);
    // The tree's rows are the names and the topics (key-tree.mjs); what holds them is no list of its own.
    row.setAttribute('role', 'none');
    const topics = element(doc, 'div', { className: 'ol-topics', id: `ol-topics-${id}` });
    topics.setAttribute('role', 'group');
    name.setAttribute('aria-controls', topics.id);
    disclosure.setAttribute('aria-controls', topics.id);
    const li = element(doc, 'li', { className: 'ol-outcome' }, row, topics);
    li.setAttribute('role', 'none');
    li.dataset.workspaceId = id;
    // Attached before its lists are made, so every listener they add is the outline's (in-place-navigation.mjs).
    this.list.append(li);
    const part = (tag, props) => element(doc, tag, props);
    const host = part('div', { className: 'topic-list ol-topic-list ol-folder-list' }), more = part('button', { type: 'button', className: 'ol-core-more', textContent: 'More topics', hidden: true });
    const retry = part('button', { type: 'button', textContent: 'Retry topics', hidden: true }), message = part('div', { className: 'notice', hidden: true });
    message.setAttribute('role', 'status');
    const done = closedTopicGroup(doc, 'done', item.title), archived = closedTopicGroup(doc, 'archived', item.title);
    const own = part('div', { className: 'ol-own' });
    const conversationStars = part('div', { className: 'ol-conversation-stars' });
    const foldButton = part('button', { type: 'button', className: 'ol-topic-more', hidden: true });
    foldButton.dataset.foldToggle = 'true';
    const footer = part('div', { className: 'ol-topic-foot' });
    const glyphs = topicFooter(doc, done, archived, (row, control) => this.pickFooter(row, control));
    footer.append(more, retry, glyphs, done.details, archived.details);
    own.append(message, conversationStars, host, foldButton, footer);
    topics.append(own);
    outcome = { id, item, li, row, disclosure, name, title, unreadMark, unfollowedMark, standing, waiting: null, topics, own, newFolder, newTopic, conversation: null, conversationRead: false, rail: null,
      parts: { host, foldButton, more, retry, message, done, archived }, balloon, waitingBadge, conversationStars };
    const composeConversation = (opener = balloon) => {
      const id = this.conversationTopicId(outcome);
      if (id) this.handles?.compose?.(pencilTarget(outcome.item, { id, kind: 'conversation' }), opener);
      else this.tree.say('This Conversation is unavailable.');
    };
    bindPencilLink(balloon, composeConversation, () => Boolean(this.handles?.compose));
    balloon.addEventListener('click', event => {
      if (this.handles?.compose && isPencilClick(event)) {
        event.preventDefault();
        return composeConversation();
      }
      if (!plainClick(event)) return;
      event.preventDefault();
      ++this.badgeChoice;
      this.open(this.conversationTarget(outcome), outcome.item.title);
    });
    outcome.folders = new OutlineFolders({ host, opened: this.folderOpened,
      selectFolder: (row, event) => this.folderSelection?.click(outcome, row.folder, row.button, event, { folder: true }),
      makeRail: row => this.folderRail(outcome, row),
      openReply: (row, title) => this.openRailReply(row, title),
      activate: (row, event, toggle) => {
        const open = !row.body.hidden;
        const name = !event.target.closest('.ol-folder-marks,.glyph');
        return this.renameClick.choose(row.button, event, {
          eligible: !this.phone && this.folderSelection.ready(this.handles),
          activate: toggle,
          rename: () => {
            outcome.folders.setOpen(row, open);
            if (name) this.folderSelection.changeFolder('rename', outcome, row);
          },
        });
      },
      changed: row => {
        paintConversationAsks(outcome, this.filter, this.waitCountAtPress);
        this.tree.soon();
        const run = this.run;
        if (row && this.handles) void outcome.folders.load(row, () => run === this.run);
      },
      outcomeTitle: () => outcome.item.title, dragEnabled: () => !this.phone });
    outcome.folders.createActions = row => this.folderCreationActions(outcome, row);
    outcome.fold = new RailTopicFold({ area: own, host, footer, button: foldButton, workspaceId: id,
      scope: () => this.bootstrap ? JSON.stringify([this.bootstrap.instance_id, this.bootstrap.actor]) : null,
      storage: this.tabStorage, doc, listen: this.listen, afterMeasure: () => {
        paintConversationAsks(outcome, this.filter, this.waitCountAtPress);
        this.finishPendingTopicName(outcome);
        if (this.single?.id === id) this.single.restore();
      } });
    disclosure.onclick = event => {
      if (!plainClick(event)) return;
      event.preventDefault(); event.stopPropagation();
      if (this.handles) this.setOpen(outcome, !this.isOpen(id));
    };
    disclosure.onkeydown = event => {
      const action = keyAction(event);
      if (!['right', 'left', 'open', 'fold'].includes(action)) return;
      event.preventDefault(); event.stopPropagation();
      if (this.handles) this.setOpen(outcome, action === 'right' || action === 'open');
    };
    // The first outcome still leads up to New outcome when the heading
    // pencil gives way to the strip. The tile keeps its native Tab stop.
    name.onkeydown = event => {
      if (!this.single || keyAction(event) !== 'up' || this.tree.list()[0]?.el !== name) return;
      event.preventDefault(); event.stopPropagation();
      this.single.plus.focus();
    };
    // Return activates this same link. Let only navigation reach the phone
    // drawer's link handler so it stays open for an in-place fold.
    name.onclick = event => {
      if (!plainClick(event)) return;
      event.preventDefault();
      if (landsOnReply(event.target) && this.openRailReply(outcome.item, outcome.item.title)) return;
      const choice = ++this.badgeChoice, unread = landsOnUnread(event.target);
      if (!unread) {
        if (!this.handles) return event.stopPropagation();
        if (!this.onOutcomePage(outcome)) {
          const target = this.conversationTarget(outcome);
          this.setOpen(outcome, true);
          return this.open(target, outcome.item.title);
        }
        if (!this.isOpen(outcome.id)) {
          // This link expanded in place: the drawer must stay open.
          event.stopPropagation();
          this.setOpen(outcome, true);
          return;
        }
        event.stopPropagation();
        this.setOpen(outcome, false);
        return;
      }
      const rail = this.handles ? this.ownRail(outcome) : outcome.rail;
      if (rail?.pages.started && !rail.denied) {
        const { topic, more } = rail.unreadDestination();
        if (!more && (topic || !outcome.folders.rows.size)) return this.openOutcomeUnread(outcome, topic);
      }
      // The shell closes the phone drawer when the actual move begins.
      event.stopPropagation();
      if (this.handles) return this.readOutcomeUnread(outcome, rail, choice);
    };
    newFolder.onclick = () => this.createFolder(outcome.id);
    this.topicLine(outcome);
    this.outcomes.set(id, outcome);
    return outcome;
  }
  openOutcomeUnread(outcome, topic) {
    if (topic) return this.open(topicTarget(topic.id, null, 'unread'), topic.title);
    return this.open(this.nameTarget(outcome), outcome.item.title);
  }
  openRailReply(row, title) {
    const { oldest_reply_id: message, oldest_reply_topic_id: topic } = railBadges(row);
    if (!this.handles || !message || !topic) return false;
    ++this.badgeChoice;
    this.open(topicTarget(topic, message), title);
    return true;
  }
  async readOutcomeUnread(outcome, rail, choice) {
    const run = this.run, navigationCurrent = this.handles.navigationCurrent?.();
    const current = () => run === this.run && choice === this.badgeChoice && (navigationCurrent?.() ?? true);
    try {
      if ((!rail.pages.started || rail.denied) &&
          !await (rail.lists[0].reading ? rail.loading : rail.load(false, true))) throw Error(UNREAD_LOOKUP_ERROR);
      if (outcome.folders.rows.size) {
        const topic = await readFlatUnread(this.own(this.handles), this.bootstrap.instance_id, outcome.id, current);
        return current() ? this.openOutcomeUnread(outcome, topic) : null;
      }
      return await findOutcomeUnread(() => {
        if (!rail.pages.started || rail.denied) throw Error(UNREAD_LOOKUP_ERROR);
        return rail.unreadDestination();
      }, more => rail.load(more), current, topic => this.openOutcomeUnread(outcome, topic));
    } catch (error) {
      if (current()) this.tree.say(UNREAD_LOOKUP_ERROR);
      return;
    }
  }

  // The phone drawer keeps its question cycle. Desktop uses the waiting pill
  // and topic rows; it carries neither a hidden cycle button nor its handler.
  phoneQuestionControl(outcome) {
    if (this.phone && !outcome.waiting) {
      const waiting = element(this.doc, 'button', { type: 'button', className: 'ol-waiting', hidden: true });
      waiting.onclick = () => this.openPhoneQuestion(outcome);
      outcome.row.append(waiting); outcome.waiting = waiting; outcome.said = null;
    } else if (!this.phone && outcome.waiting) {
      if (this.doc.activeElement === outcome.waiting) outcome.name.focus({ preventScroll: true, focusVisible: false });
      outcome.name.append(outcome.standing);
      outcome.waiting.remove(); outcome.waiting = null; outcome.said = null;
    }
  }
  async openPhoneQuestion(outcome) {
    if (!this.phone) return;
    // One read at a time. A busy flag, not disabled: disabling the button would
    // take the focus off it, and the Reader the question opens in gives the
    // focus back to what had it (item 462: the keys stay on the row pressed).
    if (outcome.asking) return;
    outcome.asking = true;
    const run = this.run;
    try {
      const answer = await this.read('outcome_light', {workspace_id:outcome.id}, 'foreground');
      if (run !== this.run) return;
      // The oldest question first, and each press after it the next (waiting-questions.mjs).
      const ask = presses.next('outcome:' + outcome.id, (answer.facts ?? []).filter(fact => fact.kind === 'ask'));
      if (!ask) {
        this.message.textContent = 'Nothing is waiting on you in this outcome now.';
        this.message.hidden = false; this.reload(); return;
      }
      await this.open(questionTarget(ask), ask.title);
    } catch (error) {
      if (run !== this.run || reportScriptFault(error)) return;
      this.message.textContent = readFailure(error).message; this.message.hidden = false;
    } finally { outcome.asking = false; }
  }
  setFilter(filter) {
    const leavingNew = this.filter === 'new';
    this.filter = filter;
    this.paint();
    if (filter === 'new') this.reload();
    else if (leavingNew && this.following?.ids?.size) {
      // These expanded rows skipped topic refreshes while New hid them.
      this.reload(Object.assign(new Set(['topics']), { topicWorkspaces: this.following.ids, sidebar: true }));
    }
  }
  outcomeVisibility(id, home = null) {
    const item = this.outcomes.get(id);
    const order = home?.handles.homeOutcomes.pages.items.map(row => row.id);
    if (this.oneOutcome) {
      const selection = home ? homeMonograms(this, home.handles.bootstrap, order) : this.single;
      const shown = selection ? selection.open.has(id) : Boolean(item && !item.li.hidden);
      const available = home ? order.includes(id) : selection?.order.includes(id);
      return { key: shown ? 'hide-rail' : 'show-rail', label: shown ? 'Hide from rail' : 'Show in rail',
        glyph: 'layout', disabled: !available || shown && selection.open.size === 1,
        act: () => home ? selection.toggle(id) : this.pressMonogram(id, 'toggle') };
    }
    if (home) home.opened.read();
    const expanded = home ? home.opened.isOpen(id) : this.isOpen(id);
    return { key: expanded ? 'collapse' : 'expand', label: expanded ? 'Collapse' : 'Expand',
      glyph: expanded ? 'fold' : 'unfold', disabled: home ? !order.includes(id) : !item,
      act: () => home ? home.opened.set(id, !expanded) : this.setOpen(item, !expanded) };
  }
  async pressMonogram(id, mode) {
    const strip = this.single;
    let move = null;
    if (mode === 'only') {
      ++this.badgeChoice;
      const outcome = this.outcomes.get(id);
      if (!outcome || !strip.order.includes(id)) return;
      if (!this.onOutcomePage(outcome)) {
        // Another plain press may queue while the first move is waiting for
        // its final guard. The selection it sees is still provisional. Only
        // the newest move can restore the choice from before the first one.
        const prior = this.monogramChoice;
        move = this.monogramChoice = { strip, undo: prior?.strip === strip ? prior.undo : null };
        const restore = () => {
          if (this.monogramChoice !== move || this.single !== strip || this.sessionFenced()) return false;
          this.monogramChoice = null;
          move.undo?.();
          return true;
        };
        const moved = await this.open(this.conversationTarget(outcome), outcome.item.title, restore);
        if (!moved) { restore(); return; }
        if (this.monogramChoice !== move || this.single !== strip) return;
        if (!move.undo) {
          const selection = strip.rememberSelection(), filter = this.filter;
          move.undo = () => { selection(); this.setFilter(filter); };
        }
      }
    }
    const previous = strip.open;
    if (!strip.select(id, mode)) return;
    // A rail-only choice takes precedence only when the strip accepted it.
    if (!move) this.monogramChoice = null;
    this.setFilter(null);
    for (const shown of strip.open) {
      if (!previous.has(shown)) this.loadOpened(this.outcomes.get(shown));
    }
  }
  // Opens or folds one outcome, from its disclosure or the existing keys.
  setOpen(outcome, open, { load = true } = {}) {
    if (this.isOpen(outcome.id) === open && !this.filter) return;
    if (this.single) {
      if (!open) return;
      // A folder move or keyboard jump can target an outcome hidden by
      // the current filter. Resolve it once the full list is showing.
      this.single.destination = outcome.id;
    } else this.opened.set(outcome.id, open);
    this.setFilter(null);
    if (open && load) this.loadOpened(outcome);
  }
  loadOpened(outcome) {
    const run = this.run;
    Promise.resolve(this.loadTopics(outcome)).then(() => {
      if (run !== this.run) return;
      this.paint();
      this.refreshFolders(outcome);
    });
  }
  // Opens or folds every outcome (⇧⌘→ ⇧⌘←), including those loaded later.
  // Folded, the keys that were on a topic go to its outcome.
  setAll(open, row = null) {
    if (this.single) return;
    const run = this.run;
    this.opened.all(open); this.filter = null;
    this.paint();
    if (row && row.level > 1) this.tree.go(this.tree.list().find(each => each.el === row.outcome.name));
    if (!open) return;
    for (const outcome of this.outcomes.values()) {
      Promise.resolve(this.loadTopics(outcome)).then(() => {
        if (run !== this.run) return;
        this.paint();
        this.refreshFolders(outcome);
      });
    }
  }
  // The rows the keys move through, in order: the Outcomes heading's pencil,
  // each outcome's name, and under an open one its pencil, then everything
  // that can be pressed there (its topics, Done (N) and Archived (N) with the
  // topics of one open, More and Retry). The outcome's Notebook is the right
  // rail's, never a row here. A folded outcome's pencil is a row too while it
  // holds the focus or its title line. A title line being typed in is
  // writing, not a row.
  conversationTopicId(outcome) {
    return outcome.rail?.pages.conversation?.id ?? outcome.conversation?.topic_id ?? outcome.item.conversation_id;
  }
  conversationTarget(outcome) {
    const topic = outcome.rail?.pages.conversation;
    const id = this.conversationTopicId(outcome);
    if (!id) return outcome.conversationRead || outcome.item.conversation_id === null
      ? this.nameTarget(outcome) : { kind: 'conversation', id: outcome.id };
    if (count(topic?.unread)) return topicTarget(id, null, 'unread');
    // Resolve this reader’s wait on arrival. A cached message may by then
    // be waiting only on someone else, especially in a new tab.
    return topicTarget(id, null, hasReaderWait(topic, this.bootstrap.actor) ? 'waiting' : null);
  }
  onOutcomePage(outcome) {
    const route = this.handles?.route;
    if (route?.kind === 'topic') return this.currentTopicIn(outcome.id)?.kind === 'conversation' ||
      route.id === this.conversationTopicId(outcome);
    return (route?.kind === 'workspace' || route?.kind === 'conversation') && route.id === outcome.id;
  }
  paintConversation(outcome) {
    const { name, balloon, conversationStars } = outcome;
    const target = this.conversationTarget(outcome);
    const denied = outcome.rail?.denied === true;
    if (balloon.hidden !== denied) balloon.hidden = denied;
    const href = routeHref(target);
    railLink(name, href, true);
    railLink(balloon, href, true);
    const topicId = this.conversationTopicId(outcome);
    const showStars = this.filter !== 'new' || count(outcome.rail?.pages.conversation?.unread) > 0;
    if (topicId && !balloon.hidden && showStars) {
      if (conversationStars.dataset.starTopicId !== topicId) conversationStars.dataset.starTopicId = topicId;
    } else if (conversationStars.dataset.starTopicId) delete conversationStars.dataset.starTopicId;
    const selected = this.onOutcomePage(outcome);
    if (selected && name.getAttribute('aria-current') !== 'page') name.setAttribute('aria-current', 'page');
    else if (!selected && name.hasAttribute('aria-current')) name.removeAttribute('aria-current');
    const conversation = selected && this.handles.route.kind !== 'workspace';
    if (conversation && balloon.getAttribute('aria-current') !== 'page') balloon.setAttribute('aria-current', 'page');
    else if (!conversation && balloon.hasAttribute('aria-current')) balloon.removeAttribute('aria-current');
  }
  pickFooter(footer, control, ring = false) {
    footer.selected = control;
    const row = this.tree.list().find(each => each.el === control);
    if (row) this.tree.go(row, { ring });
  }
  treeRows() {
    const rows = [{ el: this.newOutcome, level: 1, set: this.list, key: 'new-outcome', parent: null, outcome: null, aside: true }];
    for (const li of this.list.children) {
      const outcome = this.outcomes.get(li.dataset.workspaceId);
      if (!outcome || li.hidden) continue;
      // Open as drawn: between two runs the outline knows no place, and stays as the run before drew it.
      const open = li.hasAttribute('data-open'), id = outcome.id;
      rows.push({ el: outcome.name, level: 1, set: this.list, key: 'outcome:' + id, parent: null, expanded: open, outcome });
      const pen = outcome.newTopic;
      const fields = { level: 2, set: outcome.li, parent: outcome.name, outcome, byRight: true };
      rows.push({ ...fields, el: outcome.balloon, key: 'conversation:' + id, byRight: false });
      if (open || pen === this.doc.activeElement || pen.getAttribute('aria-expanded') === 'true') rows.push(
        { ...fields, el: pen, key: 'pencil:' + id, create: 'topic' });
      if (rows.at(-1).el === pen || outcome.newFolder === this.doc.activeElement) {
        rows.push({ ...fields, el: outcome.newFolder, key: 'folder-plus:' + id, create: 'folder' });
      }
      if (outcome.waiting && !outcome.waiting.hidden && outcome.waiting.getClientRects().length) rows.push({el:outcome.waiting, level:2, set:outcome.li, key:'waiting:'+id, parent:outcome.name, outcome});
      if (!open) continue;
      // Removed pictures have no link destination, but still offer Unstar via Shift+F10.
      for (const el of outcome.topics.querySelectorAll('a[data-href], a[href], a.ol-image[data-image-key], button, summary')) {
        if (el.closest('.one-line, .ol-folder-actions')) continue;
        const footer = el.parentElement.classList.contains('ol-footer-glyphs') ? el.parentElement.railFooter : null;
        if (footer && el !== footer.current()) continue;
        const group = el.closest('details.topic-group');
        const summary = group?.querySelector(':scope > summary') ?? null;
        if (group && el !== summary && !group.open) continue;
        const deep = Boolean(group) && el !== summary;
        if(el.hidden||el.closest('[inert]')||!el.getClientRects().length)continue;
        const said = el.dataset.foldToggle ? 'topic-fold' : el.dataset.pageId ? 'page:'+el.dataset.pageId : el.dataset.topicId ? 'topic:' + el.dataset.topicId : el.dataset.href ?? el.textContent.replace(/\(\d+\)/g, '').trim();
        const dossiers = el.closest('.ol-dossiers');
        let parent = null;
        if (dossiers) {
          parent = dossiers.previousElementSibling;
          while (parent?.classList.contains('ol-dossiers')) parent = parent.previousElementSibling;
          if (parent === outcome.conversationStars) parent = outcome.balloon;
        }
        const folder = el.closest('.ol-folder'), folderName = folder?.firstElementChild;
        const isFolder = el === folderName;
        const parentFolder = isFolder ? folder.parentElement.closest('.ol-folder') : folder;
        let depth = 0;
        for (let branch = parentFolder; branch; branch = branch.parentElement.closest('.ol-folder')) depth++;
        const branchKey = folder ? `folder:${folder.dataset.folderId}` : 'root';
        const rowKey = footer ? 'footer' : isFolder ? 'name' : dossiers ? (el.dataset.imageKey ? 'image:' : el.dataset.pageId ? 'page:' : 'dossier:') +
          (el.dataset.imageKey ?? el.dataset.pageId ?? el.dataset.dossierId ?? el.textContent) : said;
        const level = 2 + depth + Number(deep) + Number(Boolean(dossiers));
        const folderRow = isFolder ? outcome.folders.rows.get(folder.dataset.folderId) : null;
        rows.push({ el, level,
          set: dossiers ?? (deep ? group : parentFolder ?? li),
          key: folder ? `${id}|${branchKey}|${rowKey}` : `${id}|${rowKey}`,
          parent: parent ?? (deep ? group.railFooter?.current() ?? summary : parentFolder?.firstElementChild ?? outcome.name),
          expanded: isFolder ? !folder.lastElementChild.hidden : el === summary ? group.open : undefined,
          footer, folder: folderRow, outcome });
        if (folderRow) {
          const prefix = `${id}|${branchKey}|`;
          const fields = { level: level + 1, set: folder, parent: el, outcome, byRight: true };
          rows.push({ ...fields, el: folderRow.newTopic, key: prefix + 'pencil', create: 'topic' },
            { ...fields, el: folderRow.newFolder, key: prefix + 'folder-plus', create: 'folder' });
        }
      }
    }
    return rows;
  }
  // What a key does on a row, beyond moving between rows (key-tree.mjs).
  act(action, row, rows) {
    const open = each => (each.level === 1 ? this.setOpen(each.outcome, true) : each.el.parentElement.open = true);
    const fold = each => (each.level === 1 ? this.setOpen(each.outcome, false) : each.el.parentElement.open = false);
    if (row.footer && (action === 'left' || action === 'right')) {
      const controls = row.footer.visible();
      const current = controls.indexOf(row.el);
      const next = controls[current + (action === 'left' ? -1 : 1)];
      if (next) this.pickFooter(row.footer, next, true);
      return;
    }
    if (row.folder && (action === 'open' || action === 'fold' ||
        (action === 'right' && !row.expanded) || (action === 'left' && row.expanded))) {
      row.outcome.folders.setOpen(row.folder, action === 'open' || action === 'right');
      return;
    }
    if (action === 'right' && row.create) {
      const next = rows.find(each => each.parent === row.parent &&
        (row.create === 'topic' ? each.create === 'folder' : !each.create && each.el !== row.outcome.balloon));
      if (next) { this.tree.go(next); return; }
    }
    if (action === 'right' && row.el === row.outcome?.balloon && this.isOpen(row.outcome.id)) {
      const pencil = rows.find(each => each.el === row.outcome.newTopic);
      if (pencil) { this.tree.go(pencil); return; }
    }
    // → opens a folded outcome, goes from an open one to its first row (its
    // pencil), and from a row with nothing under it on into the messages.
    if (action === 'right') { if (!this.tree.stepIn(row, rows, open)) panes.step('outline', 'right', this.doc); return; }
    if (action === 'left') { this.tree.stepOut(row, rows, fold); return; }
    // The heading's pencil belongs to no outcome, so nothing opens, folds or moves one from it.
    if (!row.outcome && ['open', 'fold', 'move-up', 'move-down'].includes(action)) return;
    if (action === 'open') { this.setOpen(row.outcome, true); return; }
    if (action === 'fold') { this.setOpen(row.outcome, false); this.tree.go(this.tree.list().find(each => each.el === row.outcome.name)); return; }
    if (action === 'open-all' || action === 'fold-all') { this.setAll(action === 'open-all', row); return; }
    if (action === 'move-up' || action === 'move-down') { this.reorder(row, action === 'move-up' ? -1 : 1); return; }
    if (action === 'undo') this.undo();
    if (action === 'write') this.write(row);
  }
  // ⌘Return: a new message in the topic the keys are on, or in the
  // Conversation of the outcome they are on; on any other row, in the page's own place.
  write(row) {
    if (row.el === row.outcome?.balloon) {
      const id = this.conversationTopicId(row.outcome);
      if (id) panes.write?.({ kind: 'topic', id }, 'Conversation');
      return;
    }
    if (row.el.dataset.topicId) { panes.write?.({ kind: 'topic', id: row.el.dataset.topicId }, rowTitle(row.el) || 'the topic'); return; }
    if (row.level !== 1 || !row.outcome) { panes.write?.(null); return; }
    const id = this.conversationTopicId(row.outcome);
    if (id) panes.write?.({kind:'topic', id}, row.outcome.item.title);
  }
  // The active list holds both kinds of row. Archived topics use the same
  // saved order among their visible siblings. Done follows completion time.
  orderGroup(outcome, el) {
    const node = el.matches('.ol-folder-name') ? el.closest('.ol-folder') : el;
    const host = node.parentElement, parent = host?.closest('.ol-folder')?.dataset.folderId;
    const rail = parent ? outcome.folders.rows.get(parent)?.rail : outcome.rail;
    if (!rail?.pages.order?.level || !rail.lists.some(list => list.host === host)) return null;
    const rows = this.orderRows(outcome, host);
    const key = [...rows].find(([, row]) => row === el)?.[0];
    return { scope: rail.scope, host, rows, key };
  }
  orderRows(outcome, host) {
    const rows = new Map();
    for (const child of host.children) {
      const folder = outcome.folders.rows.get(child.dataset.folderId);
      let id;
      if (folder?.box === child) id = rowKey('folder', folder.folder.id);
      else {
        const item = child.dataset.topicId ? this.loadedTopic(child) : null;
        if (!hasPlacement(item)) continue;
        id = rowKey('topic', item.id);
      }
      rows.set(id, folder?.button ?? child);
    }
    return rows;
  }
  creationAnchors(outcome, source) {
    const group = source && this.orderGroup(outcome, source);
    if (!group?.key || group.host !== outcome.parts.host) return [];
    const rows = [...group.rows.keys()];
    return rows.slice(0, rows.indexOf(group.key) + 1).reverse();
  }
  async placeBeside(outcome, parent, kind, id, { after = [], before = null, alreadyRead = false, current, force = false } = {}, retry = true) {
    const handles = this.handles;
    if (!handles || handles.current?.() === false) return;
    const folder = parent === null ? null : outcome.folders.rows.get(parent);
    const rail = parent === null ? this.ownRail(outcome) : folder && (folder.rail ??= this.folderRail(outcome, folder));
    if (!rail || rail.pages.started && !rail.pages.order?.level) return;
    if (!alreadyRead && !await rail.load(false, true)) return;
    if (handles !== this.handles || handles.current?.() === false || !rail.pages.order?.level || current?.() === false) return;
    const key = rowKey(kind, id);
    const shown = [...rail.host.children].flatMap(node => {
      const el = node.matches('.ol-folder') ? node.firstElementChild : node;
      return el.matches('a[data-topic-id], .ol-folder-name') ? [el] : [];
    });
    const firstRow = shown.find(row => !row.closest('.ol-folder[data-folder-draft]:not([data-folder-id])'));
    const first = firstRow && this.orderGroup(outcome, firstRow);
    if (!first?.rows.has(key)) return;
    const rows = [...first.rows.keys()];
    const next = rows.filter(entry => entry !== key);
    if (before && !next.includes(before)) return;
    const anchor = after.find(entry => next.includes(entry));
    const to = before ? next.indexOf(before) : anchor ? next.indexOf(anchor) + 1 : 0;
    if (!force && rows[to] === key && !rail.creating.get(id)?.needsPlacement) return;
    next.splice(to, 0, key);
    const result = await this.save(first.scope, next, null, { rereadOnConflict: !retry });
    if (result?.conflict && retry && handles === this.handles && current?.() !== false) {
      // The item exists already. Refresh and place only that item among the
      // new siblings, preserving the order another device just committed.
      await this.placeBeside(outcome, parent, kind, id, { after, before, current, force }, false);
    }
  }
  // ⌘↑ ⌘↓: an outcome among the outcomes shown, a topic within the list that
  // holds it in its outcome. The row keeps the focus; a screen reader hears
  // where it went.
  reorder(row, delta) {
    if (this.folderSelection?.moves?.attention(row.el)) return;
    if (row.el.parentElement?.dataset?.topicGroup === 'done') {
      this.tree.say('Done topics are sorted by completion time.');
      return;
    }
    if (row.folder && this.folderMoves.waitingForProjection(row.outcome)) {
      this.tree.say('Wait for the folder move to finish.');
      return;
    }
    const group = row.level !== 1 && (row.folder || row.el.dataset.topicId) ? this.orderGroup(row.outcome, row.el) : null;
    if (row.folder && !group) {
      this.folderMoves.move(row.outcome, row.folder, this.folderMoves.targets(row.outcome, row.folder)?.step(delta));
      return;
    }
    let scope, shown, visible, title, id;
    if (row.level === 1) {
      // Only outcomes the reader is on can be placed: one shown only because it is being read stands where it is.
      if (row.outcome.item.provisional) { this.tree.say('Only the outcomes you are on can be moved'); return; }
      const placeable = this.placeableOutcomes();
      scope = scopeOf(null);
      shown = placeable.map(li => li.dataset.workspaceId);
      visible = new Set(placeable.filter(li => !li.hidden).map(li => li.dataset.workspaceId));
      title = row.outcome.item.title;
      id = row.outcome.id;
    } else if (group) {
      id = group.key;
      if (!id) return;
      const { fold, parts } = row.outcome;
      if (group.host === parts.host && !fold.expanded && !fold.button.hidden) fold.setExpanded(true);
      scope = group.scope;
      shown = [...group.rows.keys()];
      visible = new Set([...group.rows].filter(([, el]) => el.getClientRects().length).map(([key]) => key));
      title = row.folder?.folder.name ?? (rowTitle(row.el) || 'The topic');
    } else if (row.el.dataset.topicId) {
      if (row.outcome.fold && !row.outcome.fold.expanded && row.outcome.fold.button && !row.outcome.fold.button.hidden) {
        row.outcome.fold.setExpanded(true);
      }
      scope = scopeOf(row.outcome.id);
      // The list the row is drawn in: the page's own under the outcome being read, else the outline's.
      shown = placedTopics(row.outcome.own);
      visible = new Set([...row.el.parentElement.children].filter(link => link.dataset.topicId && link.getClientRects().length).map(link => link.dataset.topicId));
      title = rowTitle(row.el) || 'The topic';
      id = row.el.dataset.topicId;
    } else return;
    const next = moved(shown, id, delta, visible);
    if (!next) { this.tree.say(`${title} is already ${delta < 0 ? 'first' : 'last'}`); return; }
    if (book.lastUndoFor(scope)?.matches && book.entry(scope).sending) {
      this.tree.say('Wait for the current order to save.');
      return;
    }
    if (this.save(scope, next, shown) === false) return;
    const order = next.filter(each => visible.has(each));
    this.tree.say(movedWords(title, order.indexOf(id) + 1, order.length));
  }
  moveOutcome(id, delta) {
    const outcome = this.outcomes.get(id);
    if (outcome && this.handles) this.reorder({ level: 1, outcome, el: outcome.name }, delta);
  }
  moveTopic(id, delta, link = null) {
    const row = this.treeRows().find(row => (!link || row.el === link) && row.el.dataset.topicId === id);
    if (!row || !this.handles) { this.tree.say('Open this topic in the outline to move it.'); return false; }
    this.reorder(row, delta); return true;
  }
  placeableOutcomes() {
    return [...this.list.children].filter(li => !this.outcomes.get(li.dataset.workspaceId)?.item.provisional);
  }
  // A null parent denotes the outcome list. As with arrow moves, reorder
  // only the visible subset and leave filtered outcomes in their slots.
  async reorderDrop(outcome, group, ids, anchor, beforeAnchor, level = null) {
    const selection = this.folderSelection, handles = this.handles;
    if (!selection?.admits(handles)) return;
    const root = outcome === null;
    const scope = level?.scope ?? scopeOf(root ? null : outcome.id), order = book.entry(scope);
    if (order.sending) { this.tree.say('Wait for the current order to save.'); return; }
    const identity = selection.identity;
    const confirm = envelope => selection.confirmOrder(envelope, identity);
    const previous = [...order.ids], kept = group.filter(id => ids.includes(id));
    const rest = group.filter(id => !ids.includes(id));
    const at = rest.indexOf(anchor);
    if (kept.length !== ids.length || at < 0) return;
    rest.splice(at + Number(!beforeAnchor), 0, ...kept);
    if (rest.every((id, index) => id === group[index])) return;
    const loaded = root ? this.placeableOutcomes().map(li => li.dataset.workspaceId) : level ? [...level.rows.keys()] :
      placedTopics(outcome.own);
    const groupIds = new Set(group);
    if (root) {
      const current = loaded.filter(id => groupIds.has(id));
      if (current.length !== group.length || current.some((id, i) => id !== group[i])) return;
    }
    let next = 0;
    const before = root || level ? loaded : arrangeItems(loaded.map(id => ({ id })), previous).map(({ id }) => id);
    const shown = before.map(id => groupIds.has(id) ? rest[next++] : id);
    const written = toSave(previous, shown);
    let consumed = false;
    const undoDrop = () => {
      if (consumed) return;
      if (order.sending || selection.pending || selection.busy) {
        this.tree.say('Wait for the current order to save.');
        return false;
      }
      const latest = book.lastUndoFor(scope);
      if (latest && latest !== action) {
        this.tree.say('Undo the later order change first.');
        return false;
      }
      consumed = true;
      selection.clearUndo(undoDrop);
      if (selection.identity !== identity || !selection.admits(this.handles) ||
          order.revision !== action.revision || !action.matches(order.ids)) {
        book.forgetThrough(action);
        this.tree.say('Your order changed after this drop.');
        return;
      }
      book.forgetUndo(action);
      const older = book.lastUndoFor(scope);
      void this.saveUndo(action, previous, { exact: true, confirm }).then(result => {
        if (result?.saved) this.tree.say('Put back as it was');
        else if (older) book.forgetThrough(older);
      });
    };
    const action = { scope, apply: undoDrop };
    book.rememberUndo(action, written);
    const revision = action.revision;
    const saved = await this.save(scope, shown, null, { confirm });
    if (!saved?.saved || selection.identity !== identity || order.revision < revision) {
      book.forgetUndo(action);
      return;
    }
    if (order.revision !== revision || !action.matches(order.ids)) return;
    if (!root && this.handles === handles) selection.clear();
    const words = root ? 'Reordered outcome' : level && kept[0].startsWith('folder:') ? 'Reordered folder'
      : kept.length === 1 ? 'Reordered 1 topic' : `Reordered ${kept.length} topics`;
    selection.offerUndo(words, undoDrop, { preserveFocus: true });
  }
  // ⌘Z: the last move put back.
  undo() {
    const action = book.lastUndo;
    if (action && this.folderSelection?.pending?.orderScope === action.scope) {
      this.tree.say('Wait for the folder placement to finish.');
      return;
    }
    if (action?.apply) { action.apply(); return; }
    if (this.folderSelection?.pending?.complete) {
      this.tree.say('Wait for the current order to save.');
      return;
    }
    if (action?.matches) {
      const order = book.entry(action.scope);
      if (order.sending) { this.tree.say('Wait for the current order to save.'); return; }
      if (order.revision !== action.revision || !action.matches(order.ids)) {
        book.forgetThrough(action);
        this.tree.say('Your order changed after this move.');
        return;
      }
    }
    const last = book.undo();
    if (!last) { this.tree.say('Nothing to put back'); return; }
    void this.saveUndo(last, last.ids);
    this.tree.say('Put back as it was');
  }
  async saveUndo(action, ids, options = {}) {
    const { scope, previous } = action;
    const order = book.entry(scope), revision = order.revision;
    let restored;
    if (!action.matches) return this.save(scope, ids, null);
    const result = await this.save(scope, ids, null, {
      ...options,
      atRevision: action.revision,
      onCommit: (from, receipt) => {
        if (from === revision && receipt.order_revision === revision + 1) restored = receipt;
      },
    });
    if (result?.saved && previous && restored?.order_revision === order.revision &&
        previous === book.lastUndoFor(scope) && previous.matches(restored.ids)) {
      previous.revision = order.revision;
    }
    return result;
  }
  // Shows the order at once and sends it; says what went wrong, if anything did.
  save(scope, shown, before, options) {
    const sender = this.sender;
    if (!sender) return;
    if (this.folderSelection?.pending?.orderScope === scope) {
      this.tree.say('Wait for the folder placement to finish.');
      return false;
    }
    const level = scope.startsWith('level:');
    const target = level ? levelArgs(...JSON.parse(scope.slice('level:'.length)))
      : scope === scopeOf(null) ? {} : { workspace_id: scope.slice('topics:'.length) };
    let atRevision = options?.atRevision;
    const send = ({ ids, revision, operation }) => {
      if (atRevision !== undefined && atRevision !== revision) return { error: { code: 'REVISION_CONFLICT' } };
      atRevision = undefined;
      const { authority_id, authority_epoch } = sender.bootstrap.authority;
      const envelope = { v: 1, instance_id: sender.bootstrap.instance_id, operation_id: operation, kind: 'outline.order_set',
        target, expected: { authority: { authority_id, authority_epoch }, order_revision: revision },
        args: level ? { entries: entriesOf(ids) } : { ids } };
      const answer = options?.confirm ? options.confirm(envelope) : sender.api.command(envelope);
      if (!level && !options?.onCommit) return answer;
      return Promise.resolve(answer).then(receipt => {
        if (receipt?.status === 'committed') {
          if (level) {
            const result = receipt.result;
            const order = orderOf({ order: { entries: result.entries, revision: result.order_revision } }, true);
            receipt = { ...receipt, result: { ...result, ids: order.ids } };
          }
          options?.onCommit?.(revision, receipt.result);
        }
        return receipt;
      });
    };
    return book.place(scope, shown, send, before, options).then(result => {
      if (result.conflict && options?.rereadOnConflict !== false) {
        this.tree.say('Your order changed on another device; this shows it now.');
        this.readOrder(scope, target, level);
      }
      else if (result.failed && !result.failed.checking && !reportScriptFault(result.failed))
        this.tree.say(`Your order could not be saved, so it is back as it was: ${result.failed.message}`);
      return result;
    });
  }
  // The order as Core holds it now, read with the first page of its list: the
  // book tells every list that draws it, the page's own and the outline's.
  readOrder(scope, target, level) {
    const args = { ...target, limit: 1, ...(level ? { order_scope: 'level' } : {}) };
    return Promise.resolve(this.read(target.workspace_id ? 'workspace_topics' : 'workspaces', args, 'foreground'))
      .then(answer => book.learn(scope, orderOf(answer, level))).catch(() => false);
  }
  // The keys come to the outline, on the row they were last on; coming back
  // from the messages (reading), on the row of the place being read.
  focus({ reading = false } = {}) {
    if (reading) {
      const topic = this.currentTopicIn(this.here), outcome = topic && this.outcomes.get(topic.workspace_id);
      if (outcome) {
        // Coming from the feed chooses its Topic, even after folding this
        // outcome or filtering it away. Keep the other outcomes as they are.
        if (!this.isOpen(outcome.id) || outcome.li.hidden) this.setOpen(outcome, true, { load: false });
        const current = outcome.folders?.currentButton;
        if (current && outcome.folders.selectedHome?.id === topic.id)
          return this.tree.focus(each => each.el === current, { ring: true });
        const matches = [...outcome.topics.querySelectorAll('a[data-topic-id]')].filter(el => el.dataset.topicId === topic.id);
        const row = matches.find(el => !el.closest('[hidden]')) ?? matches[0];
        revealTopicGroup(row?.closest('details.topic-group'));
        // A filed row may be kept behind a folded ancestor. Focus that
        // ancestor while preserving the reader's disclosure choice.
        let folded = row?.closest('.ol-folder-body[hidden]')?.parentElement.firstElementChild;
        for (let ancestor = folded?.closest('.ol-folder-body[hidden]'); ancestor; ancestor = folded.closest('.ol-folder-body[hidden]'))
          folded = ancestor.parentElement.firstElementChild;
        if (folded) return this.tree.focus(each => each.el === folded, { ring: true });
      }
    }
    return this.tree.focus(reading ? row => row.el.getAttribute('aria-current') === 'page' : null, { ring: reading });
  }
  // The drawer restores the outline's place, keeping taps free of keyboard rings.
  drawerOpened(pointer) {
    this.forYou?.refresh();
    if (!this.tree.show(pointer)) return false;
    const row = this.doc.activeElement;
    if (row?.matches('.ol-footer-control')) row.toggleAttribute('data-pointer-focus', pointer === true);
    return true;
  }
  // A move begins (in-place-navigation.mjs): one begun from elsewhere than the
  // outline (from: what a press was on, the focus for a key, null for back and
  // forward) leaves the row chosen there no longer the person's last choice.
  leaving(from) {
    this.starMove++;
    this.badgeChoice++;
    if (!this.host.contains(from)) this.tree.away();
  }
  // The outline's own topic lists for an outcome (TopicRail, as the side rail
  // drew them), made the first time they are wanted.
  folderRail(outcome, folder) {
    const doc = this.doc;
    const host = folder.children;
    const more = element(doc, 'button', { type: 'button', className: 'ol-folder-more', textContent: 'More topics', hidden: true });
    const retry = element(doc, 'button', { type: 'button', textContent: 'Retry topics', hidden: true });
    const message = element(doc, 'div', { className: 'notice', hidden: true });
    message.setAttribute('role', 'status');
    const done = closedTopicGroup(doc, 'done', folder.folder.name), archived = closedTopicGroup(doc, 'archived', folder.folder.name);
    const glyphs = topicFooter(doc, done, archived, (row, control) => this.pickFooter(row, control));
    const footer = element(doc, 'div', { className: 'ol-folder-foot ol-topic-foot' }, glyphs, done.details, archived.details);
    const loadingRow = element(doc, 'div', { className: 'nav-item muted ol-folder-loading', hidden: true, textContent: 'Loading…' });
    loadingRow.setAttribute('role', 'status');
    const area = element(doc, 'div', { className: 'ol-folder-topics' }, message, loadingRow, host, more, retry, footer);
    folder.body.append(area);
    const pages = new TopicPages(this.bootstrap.instance_id, outcome.id, this.currentTopicIn(outcome.id), 'active', true,
      undefined, folder.folder.id, topic => outcome.folders.homeOf(topic));
    return this.makeRail(outcome, { pages, host, more, retry, message, loadingRow, done, archived }, area);
  }
  createFolder(workspaceId) {
    return this.folderSelection.createFolder(this.outcomes.get(workspaceId));
  }
  folderCreationRail(outcome, parent) {
    if (!this.isOpen(outcome.id)) this.setOpen(outcome, true, { load: false });
    const root = this.ownRail(outcome);
    if (!parent) return root;
    outcome.folders.setOpen(parent, true);
    return (parent.rail ??= this.folderRail(outcome, parent));
  }
  folderCreationActions(outcome, row) {
    const { doc } = this, { id, name } = row.folder;
    row.newFolder = creationButton(doc, { id: `ol-folder-plus-${id}`, className: 'ol-new-folder',
      label: `New folder inside ${name}` }, glyph('folder-plus', doc));
    row.newTopic = creationButton(doc, { id: `ol-pencil-${id}`, className: 'ol-new-topic',
      label: `New topic in ${name}` }, glyph('pencil', doc));
    const buttons = element(doc, 'div', { className: 'ol-folder-create-buttons' }, row.newFolder, row.newTopic);
    row.button.after(element(doc, 'div', { className: 'ol-folder-actions' }, buttons));
    row.newFolder.onclick = () => this.folderSelection.createFolder(outcome, row);
    row.newTopic.setAttribute('aria-expanded', 'false');
    row.newTopic.onclick = () => {
      this.topicLine(outcome, row);
      row.newTopic.onclick();
    };
  }
  renameRowCurrent(row) {
    const handles = this.handles;
    return () => this.handles === handles && row.isConnected && row.getClientRects().length > 0;
  }

  renameFolderShown(outcome, folder) {
    const current = this.outcomes.get(outcome.id), rail = current?.rail;
    const held = current?.folders.rows.get(folder.id)?.folder;
    if (!held || held.revision >= folder.revision || !rail?.pages.folders) return;
    rail.invalidate();
    rail.pages.folders = rail.pages.folders.map(each => each.id === folder.id ? folder : each);
    rail.paint();
  }

  renameTopicShown(outcome, result) {
    this.handles?.topicTitleSaved?.(result);
    outcome.rail?.renameTopic(result);
    for (const row of outcome.folders.rows.values()) row.rail?.renameTopic(result);
    if (this.cardRail?.pages.workspaceId === outcome.id) this.cardRail.renameTopic(result);
  }

  makeRail(outcome, { pages, ...parts }, area, cards = false) {
    const folderId = pages.folderId, cardRun = cards ? this.run : null;
    const readOwner = () => {
      const run = cardRun ?? this.run;
      let handles = this.handles;
      return () => {
        if (run !== this.run) return false;
        // The first topic list can wait for readiness. Keep that run's
        // handles once available, since the shell retires them before begin().
        handles ??= this.handles;
        return handles?.current?.() !== false;
      };
    };
    return new TopicRail({ reader: this.bootstrap.actor, nameOf: id => this.handles?.displayPerson?.(id) ?? nameForId(id), pageMax: this.pageMax,
      pages, ...parts, titleLimit: this.bootstrap.limits?.topic_list_title_chars, storage: this.tabStorage, area, outline: !cards,
      rootScope: !folderId, readOwner, levelOrder: true,
      foldersAtLevel: cards ? null : (pages, asked) => {
        if (!folderId && outcome.folders.project(pages.folders ?? null, asked)) {
          if (Array.isArray(pages.folders)) this.folderSelection?.foldersChanged(outcome);
          this.refreshFolders(outcome);
        }
        if (!folderId) outcome.folders.selectTopicHome(outcome.rail?.selected, pages.selectedHome);
        return outcome.folders.atLevel(folderId);
      },
      placeLocalFolders: cards ? null : nodes => this.folderSelection?.placeLocalFolders?.(outcome, folderId, nodes) ?? nodes,
      orderHost: cards ? null : parts.host,
      aliasOf: folderId ? item => outcome.folders.aliasOf(item, folderId) : null,
      canCompose: () => Boolean(this.handles?.compose),
      compose: (item, opener) => this.handles?.compose?.(pencilTarget(outcome.item, item), opener),
      selectTopic: cards ? null : (item, link, event) => this.folderSelection?.click(outcome, item, link, event),
      activateTopic: cards ? null : (item, link, event, open) => this.renameClick.choose(link, event, {
        eligible: !this.phone && this.topicRename.allows(outcome, item) && !event.target.closest('.unread-count,.rail-pip,.rail-need,.rail-reply,.topic-state'),
        activate: open,
        rename: () => this.topicRename.request(outcome, item, link),
      }),
      denied: error => {
        const denied = readFailure(error).kind === 'forbidden';
        if (denied) {
          this.handles?.invalidatePreview?.();
          clearOutlineSnapshot(this.tabStorage);
        }
        return denied;
      },
      painted: () => {
        if (cards) { this.publishTopics(); return; }
        const level = folderId ? outcome.folders.rows.get(folderId) : outcome;
        const marker = this.createdLists?.get(folderId ? level : outcome.id);
        if (marker?.retry && level.rail?.pages.readAt !== marker.readAt) this.refreshCreatedLists();
        if (!folderId) {
          if (outcome.loadingRow && (pages.started || !parts.retry.hidden)) {
            outcome.loadingRow.remove();
            outcome.loadingRow = null;
          }
          this.paintConversation(outcome);
          if (outcome.pendingTopic || this.topicVisit?.fold === outcome.fold) outcome.fold.measure();
          else outcome.fold.soon();
          if (outcome.rail?.denied) {
            outcome.folders.dispose();
          }
        }
        paintConversationAsks(outcome, this.filter, this.waitCountAtPress);
        this.folderSelection?.moves?.paint(outcome.id, level?.rail);
        if (this.folderSelection?.outcome === outcome) this.folderSelection.paint();
        this.topicRename?.position();
        this.tree.soon();
        this.scheduleSnapshot();
      },
      read: async (args, openingTrigger, current, sharedRoot) => {
        let conversation;
        const rootQuery = query => query.workspace_id === outcome.id && query.scope === 'root' &&
          query.order_scope === 'level' && query.build === false && query.limit > 0 && Object.keys(query).length === 5;
        const view = async (name, query) => {
          if (!current()) throw new Superseded();
          let handles = this.handles;
          if (handles?.topicRail === outcome.rail && handles?.topicReadAllowed?.() === false) throw Error('The runtime changed. Review saved writing before reloading.');
          // Only cards consume the opening. The matching outline read still
          // validates Conversation, folder structure and paging for itself.
          if (name === 'workspace_topics' && rootQuery(query)) {
            if (cards && query.limit === PAGE) {
              const opening = handles?.takeOpeningTopics?.(query.workspace_id);
              if (opening) return opening;
            } else if (!cards && sharedRoot && !outcome.rail?.selected) {
              const page = sharedRoot.match?.(outcome, query.limit);
              if (page) return page;
            }
          }
          const background = openingTrigger === 'folder-sync';
          const answer = await displayRead(() => (handles ??= this.handles)?.api, name, query,
            (_, openingRetry) => this.read(name, query, background ? 'background' : 'foreground', current,
              background ? undefined : openingTrigger, openingRetry),
            { whileBusy: () => handles === this.handles && current(), foreground: () => !background });
          if (!current()) throw new Superseded();
          return answer;
        };
        const read = query => readTopicList(view, query, value => { conversation = value; });
        const firstRoot = args.scope === 'root' && !args.cursor && !args.done && !args.archived;
        const selected = firstRoot && !cards && outcome.rail?.selected;
        const page = read(canFileCurrent(selected) ? { ...args, selected_topic_id: selected.id } : args);
        if (cards && sharedRoot && rootQuery(args) && !outcome.rail?.loading && !outcome.rail?.selected) {
          // Keep the full first response, including a legacy Conversation lookup.
          // A disclosure, edit or replacement in between needs its own read.
          const rail = outcome.rail, epoch = rail?.epoch ?? 0, serial = rail?.serial ?? 0;
          const card = this.cardRail, cardAttempt = card.readAttempt, nextRead = card.serial + 1;
          const nextAttempt = (rail?.readAttempt ?? 0) + 1;
          sharedRoot.match = (owner, limit) => {
            if (owner !== outcome || args.limit !== limit || !current() || card !== this.cardRail) return null;
            if (rail && owner.rail !== rail || card.pages.readAt > nextRead) return null;
            if (card.denied || owner.rail.denied) return null;
            if (card.readAttempt !== cardAttempt || owner.rail.readAttempt !== nextAttempt) return null;
            return owner.rail.epoch === epoch && owner.rail.serial === serial ? page : null;
          };
        }
        let answer = await page;
        if (firstRoot) {
          if (answer.folders_truncated === true) {
            const { scope, order_scope, ...flat } = args;
            answer = { ...await read(flat), outline_scope: 'flat' };
          } else if (answer.folders === undefined) {
            // Retained legacy list responses have flat rows and no tree.
            answer = { ...answer, outline_scope: 'flat' };
          } else if (!validFolderTree(answer.folders)) {
            throw Error('The folder tree could not be confirmed. Retry topics.');
          }
        }
        // The child rail paints its own result before loadTopics returns.
        const landing = swipeLanding(this.doc?.defaultView);
        if (landing) await landing;
        if (!current()) throw new Superseded();
        if (conversation !== undefined) { outcome.conversation = conversation; outcome.conversationRead = true; }
        return answer;
      }, open: (topicId, topicTitle, message, at) => this.open(topicTarget(topicId, message, at), topicTitle) });
  }
  ownRail(outcome) {
    if (outcome.rail) return outcome.rail;
    outcome.rail = this.makeRail(outcome, {
      // Build topics belong to the right rail.
      pages: new TopicPages(this.bootstrap.instance_id, outcome.id, this.currentTopicIn(outcome.id), 'active', true), ...outcome.parts,
    }, outcome.own);
    const saved = this.savedTopicPages?.get(outcome.id);
    if (saved) {
      this.savedTopicPages.delete(outcome.id);
      for (const list of outcome.rail.lists) {
        const pages = saved.get(list.name);
        if (!pages) continue;
        const { current, extent, titleLimit } = list.pages;
        Object.assign(list.pages, pages, { current, extent, titleLimit });
        outcome.rail.serial = Math.max(outcome.rail.serial, pages.readAt);
        book.learn(outcome.rail.orderScope(pages.order), pages.order);
      }
      outcome.rail.matchOutlineScope();
      outcome.rail.paint();
    }
    return outcome.rail;
  }
  // Folder reads follow the primary outline paint on the background lane.
  // A route change retires this work along with all other outline reads.
  async reloadTopicPlacements(outcome, receipt) {
    const cards = this.cardRail?.pages.workspaceId === outcome.id ? this.cardRail : null;
    const rails = [outcome.rail, cards, ...Array.from(outcome.folders.rows.values(), row => row.rail)];
    const restored = [];
    // A topic can return via Undo, a second move or a new alias.
    // Reverse the changes to detect arrivals with the same membership rule.
    const reversed = receipt?.changes.map(({ topic_id, before, after }) =>
      ({ topic_id, before: after, after: before }));
    if (receipt?.workspace_id === outcome.id) for (const rail of rails) {
      if (!rail || !rail.pages.folderId && (!rail.rootScope || rail.pages.outlineScope === 'flat')) continue;
      const scope = rail.pages.folderId;
      rail.removePlacements(receipt.changes.filter(change => leavesPlacement(change, receipt.dest, scope))
        .map(change => change.topic_id));
      const ids = reversed.filter(change => leavesPlacement(change, receipt.dest, scope)).map(change => change.topic_id);
      if (ids.length) rail.restorePlacements(ids);
      if (!ids.length && !(receipt.order && receipt.dest === scope)) continue;
      // The root and cards already reload below. Read an open receiving
      // folder explicitly for arrivals and changes to its mixed order.
      const row = scope && outcome.folders.rows.get(scope);
      if (row && !row.body.hidden && !row.box.closest('[hidden]') && this.isOpen(outcome.id))
        restored.push(rail.load(false, true));
    }
    await Promise.all([outcome.rail?.load(false, true), cards?.load(false, true), ...restored]);
    this.refreshFolders(outcome, true);
  }
  refreshFolders(outcome, asked = false, refreshPeople = true) {
    if (!this.handles || !this.isOpen(outcome.id) || !outcome.folders.rows.size) return;
    if (this.folderRefresh) {
      this.folderRefresh.refreshPeople ||= refreshPeople;
      this.folderRefresh.set(outcome, asked || this.folderRefresh.get(outcome));
      return;
    }
    const pending = this.folderRefresh = new Map([[outcome, asked]]);
    pending.refreshPeople = refreshPeople;
    const handles = this.handles, run = this.run;
    const current = () => run === this.run && handles.current?.() !== false;
    this.doc.defaultView.requestAnimationFrame(() => setTimeout(async () => {
      if (this.folderRefresh !== pending) return;
      this.folderRefresh = null;
      if (!current()) return;
      const visible = [...pending.keys()].filter(each => this.isOpen(each.id) && !each.li.hidden && each.folders.rows.size);
      const countable = visible.filter(each => this.pages.loaded.has(each.id));
      const reading = this.folderRefreshReading ??= new Set();
      reading.add(pending);
      for (const each of visible) each.folderRefreshToken = pending;
      const owns = each => current() && each.folderRefreshToken === pending;
      const counted = new Set();
      const max = handles.bootstrap.limits?.page_max ?? PAGE;
      const read = workspace_ids => {
        const args = { workspace_ids, folder_counts: true };
        return displayRead(handles.api, 'workspace_counts', args,
          (_, openingRetry) => handles.view('workspace_counts', args, 'background', undefined, undefined, undefined, openingRetry),
          { whileBusy: current, foreground: () => false });
      };
      if (countable.length && pending.refreshPeople) this.peopleRail?.refresh(handles);
      try {
        // Closed-folder totals and open topic lists have independent answers.
        // Let the active outcome enter the shared background queue first.
        const active = visible.findIndex(each => each.id === this.here);
        if (active > 0) visible.unshift(...visible.splice(active, 1));
        const lists = visible.map(async each => {
          try { return await each.folders.load(null, () => owns(each), pending.get(each)); }
          catch (error) { if (owns(each)) reportScriptFault(error); return false; }
        });
        for (let start = 0; start < countable.length && current(); start += max) {
          const outcomes = countable.slice(start, start + max);
          try {
            const answer = await read(outcomes.map(each => each.id));
            for (const each of outcomes) {
              if (!current()) return;
              if (!owns(each)) continue;
              let counts = folderCounts(answer, each.id, handles.bootstrap.instance_id);
              if (!counts && outcomes.length > 1) counts = folderCounts(await read([each.id]), each.id, handles.bootstrap.instance_id);
              if (!current()) return;
              if (!owns(each) || !each.folders.rows.size) continue;
              if (counts) counted.add(each);
              each.folders.counts = counts;
              each.folders.paint();
            }
          } catch (error) { if (current()) reportScriptFault(error); }
        }
        const loaded = await Promise.all(lists);
        visible.forEach((each, index) => {
          if (owns(each)) each.folders.projected = loaded[index] && counted.has(each);
        });
      } finally {
        if (current()) {
          reading.delete(pending);
          if (!reading.size) this.folderRefreshReading = null;
          this.restoreSnapshotScroll(true);
        }
      }
    }, 0));
  }
  // The cards list the outcome’s top-level topics with their own paging and
  // closed groups. The rail holds the folder tree.
  cardsFor(outcome) {
    if (this.cardRail?.pages.workspaceId === outcome.id) return this.cardRail;
    this.clearCardRail();
    const doc = this.doc;
    const host = element(doc, 'div'), more = element(doc, 'button', { hidden: true });
    const retry = element(doc, 'button', { hidden: true }), message = element(doc, 'div', { hidden: true });
    const done = closedTopicGroup(doc, 'done', outcome.item.title), archived = closedTopicGroup(doc, 'archived', outcome.item.title);
    const area = element(doc, 'div', {}, host, more, retry, message, done.details, archived.details);
    const pages = new TopicPages(this.bootstrap.instance_id, outcome.id, null, 'active', true);
    this.cardRail = this.makeRail(outcome, { pages, host, more, retry, message, done, archived }, area, true);
    return this.cardRail;
  }
  clearCardRail() {
    this.cardRail?.invalidate();
    this.cardRail?.disposeProjection();
    this.cardRail = null;
  }
  publishTopics() {
    if (this.handles?.route?.kind !== 'workspace') return;
    const readable = this.handles.readable?.() !== false;
    this.handles.outcomeTopics?.(readable ? this.cardRail?.presentation() ?? null : null);
    const selection = this.folderSelection;
    if (!selection?.surface) return;
    if (readable && !this.cardRail?.denied) {
      selection.refreshCards();
      selection.recover();
    } else selection.clear();
  }
  selectCardTopic(surface, item, card, event, gesture) {
    const handles = this.handles;
    if (handles?.centerPane !== surface || handles.route?.kind !== 'workspace') return false;
    const outcome = this.outcomes.get(handles.workspaceId);
    return outcome ? this.folderSelection.click(outcome, item, card, event, { surface, ...gesture }) : false;
  }
  // A topic page already requested this exact rail through OutcomeScope.
  // Other open outcomes (and outcome homes) refresh their own retained owner.
  loadedTopic(row) {
    const owner = row.closest('.ol-outcome');
    const outcome = this.outcomes.get(owner?.dataset.workspaceId);
    const folder = row.closest('.ol-folder')?.dataset.folderId;
    const rail = folder ? outcome?.folders.rows.get(folder)?.rail : outcome?.rail;
    return rail?.rowItems.get(row);
  }
  loadTopics(outcome, sharedRoot = null) {
    const rail = this.ownRail(outcome);
    return this.handles?.topicRail === rail && this.replayTopic !== rail ? Promise.resolve(true) : rail.load(false, false, 'initial', sharedRoot);
  }
  // The outcomes in the outline: those listed, and the outcome being read
  // even before the list is read, or when it is not one the list holds (a
  // reached outcome, or one the reader is not on the team of), in its place by
  // id, so its topics are in reach from the page's first paint.
  shownItems() {
    const items = this.pages?.items ?? [];
    if (!this.here || items.some(item => item.id === this.here)) return items;
    if ((this.restored && !this.listRead) || (this.failed && readFailure(this.failed).kind === 'forbidden')) return items;
    const here = { id: this.here, title: this.handles?.workspaceTitle || 'This outcome', title_truncated: false, unread: 0, addressed: 0, light: null, provisional: true };
    return [...items, here].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  }
  // The old outcome page is still the destination for legacy outcomes.
  nameTarget(outcome) {
    return { kind: 'workspace', id: outcome.id };
  }
  // A creation can finish as another page takes over the outline. Keep one
  // refresh per level until the current run confirms the post-publish list.
  refreshAfterCreation(workspace, id, folder = null) {
    this.createdLists ??= new Map();
    this.createdLists.set(folder ?? workspace, { workspace, id, folder });
    this.refreshCreatedLists();
  }
  refreshCreatedLists() {
    const handles = this.handles;
    if (!handles || !this.createdLists?.size) return;
    for (const [key, marker] of this.createdLists) {
      if (marker.reading === handles) continue;
      const { workspace, id, folder } = marker;
      const outcome = this.outcomes.get(workspace);
      if (workspace !== null && (!outcome || folder && outcome.folders.rows.get(folder.folder.id) !== folder)) {
        this.createdLists.delete(key);
        continue;
      }
      const rail = folder ? folder.rail : outcome && this.ownRail(outcome);
      const readAt = rail?.pages.readAt, epoch = rail?.epoch;
      const current = () => this.handles === handles && handles.current?.() !== false && this.createdLists.get(key) === marker;
      marker.reading = handles;
      marker.retry = false;
      const refresh = workspace === null ? this.reload(new Set(['outcomes'])) : rail.load(false, true, 'folder-sync');
      void Promise.resolve(refresh).then(async ok => {
        if (!current()) return;
        if (rail && rail.epoch !== epoch) {
          marker.reading = null;
          this.refreshCreatedLists();
          return;
        }
        if (rail && !rail.denied && (ok === false || rail.pages.readAt === readAt)) {
          // Retry or the next live read will resume the placement. A read
          // failure alone is not evidence that the new topic moved away.
          Object.assign(marker, { reading: null, retry: true, readAt: rail.pages.readAt });
          return;
        }
        if (rail?.pages.order?.level && !rail.denied && rail.pages.loaded.has(id)) {
          try { await this.placeBeside(outcome, folder?.folder.id ?? null, 'topic', id, { alreadyRead: true, current }); }
          catch (error) {
            if (current() && !reportScriptFault(error)) this.tree.say('The topic was created. Its rail position could not be saved.');
          }
        }
        if (!current()) return;
        this.createdLists.delete(key);
        if (!rail) return;
        for (const [topic, entry] of rail.creating) if (entry.confirmed) rail.creating.delete(topic);
        rail.paint(true);
      });
    }
  }
  // An outside click holds the visible seven under the pointer. Keep the
  // saved title in its slot until its real link can take over that slot.
  finishPendingTopicName(outcome) {
    const pending = outcome.pendingTopic;
    if (!pending) return;
    const link = outcome.rail.links.get(pending.id);
    if (link?.dataset.railFold === 'folded' && (outcome.fold.pointed || outcome.fold.focusInside())) {
      outcome.fold.owed = true;
      return;
    }
    pending.done();
  }
  // open() can return before the shell has checked the departure guard
  // for the last time. The saved slot lasts until arrival or refusal.
  finishTopicArrival(id = this.arrivalFold?.arriving) {
    const fold = this.arrivalFold;
    if (!fold || fold.arriving !== id) return;
    this.arrivalFold = null;
    fold.arriving = null;
    fold.invalidate?.();
  }
  startTopicVisit(outcome, id) {
    if (!outcome.fold.host || this.phone) return;
    const previous = this.handles?.currentTopic?.() ?? this.handles?.topic;
    const fold = outcome.fold;
    // Successive creations share the visit. The original current row can
    // lie beyond the loaded page. Releasing it even for one paint removes
    // its link before the next title can take the editor's place.
    if (this.topicVisit?.fold === fold && this.topicVisit.id === previous?.id) {
      this.topicVisit.priorId = previous.id;
      this.topicVisit.id = id;
      fold.visitRows = new Set([...(fold.visibleIds ?? []), previous.id, id]);
      return;
    }
    this.finishTopicVisit();
    const oldOutcome = this.outcomes.get(previous?.workspace_id);
    const oldRail = oldOutcome && [oldOutcome.rail, ...[...oldOutcome.folders.rows.values()].map(row => row.rail)]
      .find(rail => rail?.links.get(previous.id)?.getAttribute('aria-current') === 'page');
    oldRail?.retainForVisit(previous.id);
    fold.visitRows = new Set([...(fold.visibleIds ?? []), id]);
    if (oldOutcome === outcome && previous) fold.visitRows.add(previous.id);
    this.topicVisit = { id, fold, oldRail };
  }
  // A refusal names its attempted destination. Stay on the current visit
  // even if the shell refused after open() returned. A departure ends it.
  finishTopicVisit(refusedId) {
    const visit = this.topicVisit;
    if (!visit || (refusedId && visit.id !== refusedId)) return;
    if (refusedId && visit.priorId) {
      // Only navigation failed. The published link still fills the editor slot.
      visit.id = visit.priorId;
      visit.priorId = null;
      return;
    }
    this.topicVisit = null;
    visit.fold.visitRows = null;
    visit.fold.invalidate();
    if (visit.oldRail) {
      visit.oldRail.visitPrevious = null;
      visit.oldRail.paint();
    }
  }
  // The rename field overlays its row. A creation field sits between
  // rows. Follow the tree's visible order, skipping side buttons in both.
  leaveTopicName(anchor, up) {
    const rows = this.tree.list().filter(row => !row.byRight && row.el !== row.outcome?.balloon);
    const side = up ? Node.DOCUMENT_POSITION_PRECEDING : Node.DOCUMENT_POSITION_FOLLOWING;
    const next = (up ? rows.reverse() : rows).find(row => anchor.compareDocumentPosition(row.el) & side);
    if (next) this.tree.go(next);
    else this.doc.activeElement.blur();
  }
  // Both pencils share the same creation and departure guards. The editor
  // sits immediately before its visible list, or below the folded heading.
  topicLine(outcome, folder = null) {
    const owner = folder ?? outcome, button = owner.newTopic, heading = folder?.button ?? outcome.row;
    const folderId = folder?.folder.id ?? null;
    const label = () => `Title of the new topic in ${folder ? folder.folder.name : outcome.item.title}`;
    let starter = null, choice = 0, edits = 0, latest = null;
    const line = new OneLine({ id: `ol-new-topic-${folderId ?? outcome.id}`, label: label(), placeholder: 'New topic title',
      className: 'rail-line rail-topic-line', listen: this.listen,
      leaveTopic: up => this.leaveTopicName(line.root, up),
      // In the phone drawer the outcome field belongs directly under
      // its heading. Desktop editors line up with the first visible link.
      beforeList: () => !outcome.topics.hidden &&
        (folder ? !folder.body.hidden && folder.children : !this.phone && outcome.parts.host),
      submit: async (title, inBackground, keepOpen) => {
        const handles = this.handles, run = this.run, selected = choice, submittedEdit = edits;
        const navigationCurrent = handles?.navigationCurrent?.() ?? (() => false);
        const sameLine = () => selected === choice && edits === submittedEdit && line.root.isConnected;
        const current = () => sameLine() && (inBackground || this.doc.activeElement === line.input) &&
          this.handles === handles && handles?.current?.() !== false &&
          this.run === run && navigationCurrent();
        if (this.sessionFenced()) return false;
        if (folder && (!handles || outcome.folders.rows.get(folderId) !== folder)) throw Error('This folder is no longer available.');
        const rail = folder ? folder.rail ??= this.folderRail(outcome, folder) : this.ownRail(outcome);
        if (folder) starter ??= new TopicStart({ api: handles.api, bootstrap: handles.bootstrap, workspace: outcome.id, folderId });
        else if (this.handles) starter ??= new TopicStart({ api: this.handles.api, bootstrap: this.handles.bootstrap, workspace: outcome.id });
        else starter ??= new TopicStart({ ...this.sender, workspace: outcome.id });
        const entry = { title: title.trim(), confirmed: false };
        line.awaitingFocus = false;
        const submittedId = starter.topic;
        rail.creating.set(submittedId, entry);
        if (inBackground) {
          line.showPendingTopic(title);
          button.setAttribute('aria-expanded', 'false');
        }
        let id;
        try { id = await starter.start(title); }
        catch (error) {
          rail.creating.delete(submittedId);
          if (!sameLine()) return false;
          if (inBackground) {
            line.clearPendingTopic();
            button.setAttribute('aria-expanded', 'true');
          }
          // The outside click may have folded this list. Keep the error
          // and draft beside its heading without reversing that choice.
          if (line.root.closest?.('[hidden]')) {
            heading.after(line.root);
            line.awaitingFocus = true;
          }
          if (current() || inBackground) throw error;
          line.show(error.message, error.links ?? []);
          return false;
        }
        rail.creating.delete(submittedId);
        starter = null;
        const open = !inBackground && !keepOpen && current();
        const stay = line.staying && current();
        if (open) this.startTopicVisit(outcome, id);
        if (sameLine()) {
          if (!folder && !stay) outcome.fold.editing = null;
          line.input.value = '';
          line.show('');
          if (stay) this.setOpen(outcome, true, { load: false });
          else if (inBackground && !folder) outcome.pendingTopic = { id, done: () => close(false) };
          else close(false);
        }
        if (this.outcomes.get(outcome.id) !== outcome || folder && outcome.folders.rows.get(folderId) !== folder) return false;
        entry.confirmed = true;
        rail.creating.set(id, entry);
        rail.paint(true);
        // Keep the latest link visible beside the editor even when every
        // normal slot is already taken by an unread or current topic.
        if ((open || stay) && !folder) {
          this.finishTopicArrival();
          if (stay) latest = id;
          this.arrivalFold = outcome.fold;
          outcome.fold.arriving = id;
        }
        if (!folder && !inBackground) outcome.fold.measure(true);
        // Start navigation before any reconciliation. A new run invalidates
        // old reads and resumes outstanding levels in ready().
        let accepted = false;
        try {
          const opening = open && this.open({ kind: 'topic', id, act: 'topic-write' }, title);
          this.refreshAfterCreation(outcome.id, id, folder);
          accepted = await opening;
        } finally {
          if (!accepted && open) {
            this.finishTopicArrival(id);
            this.finishTopicVisit(id);
          }
        }
        return false;
      } });
    line.input.addEventListener('focus', () => { line.awaitingFocus = false; });
    line.input.addEventListener('input', () => { edits++; line.awaitingFocus = false; line.show(''); });
    const closeLine = folder ? lineFromButton({ button, after: heading, line })
      : lineFromButton({ button: outcome.newTopic, after: outcome.row, line });
    const close = restoreFocus => {
      const arriving = latest;
      if (arriving) { this.finishTopicArrival(arriving); latest = null; }
      owner.pendingTopic = null;
      closeLine(restoreFocus);
      if (!folder && outcome.fold.editing === line.root) {
        outcome.fold.editing = null;
        // During focusout the browser has not yet focused the next row.
        // Let it land before retiring the latest topic's borrowed slot.
        if (arriving) queueMicrotask(() => outcome.fold.measure(true));
        else outcome.fold.measure(true);
      }
    };
    const toggle = button.onclick;
    button.onclick = () => {
      if (line.root.isConnected && line.awaitingFocus) {
        line.awaitingFocus = false;
        line.focus();
        return;
      }
      // The old page can still be finishing its departure guard. A new
      // name must not share its busy flag or any late focus restoration.
      if (!line.root.isConnected && line.busy) {
        this.topicLine(outcome, folder);
        return button.onclick();
      }
      line.input.setAttribute('aria-label', label());
      const opening = !line.root.isConnected;
      if (opening) {
        choice++;
        if (folder) outcome.folders.setOpen(folder, true);
      }
      toggle();
      if (!folder && opening && line.root.isConnected) {
        outcome.fold.editing = line.root;
        outcome.fold.measure(true);
      }
    };
    owner.closeTopicLine = close;
    line.cancel = (restoreFocus = true) => { choice++; close(restoreFocus); };
  }
  // New outcome, the heading's pencil: one title line under the heading; Return creates it and opens its page.
  newOutcomeLine() {
    let start = null;
    const line = new OneLine({ id: 'outline-new-outcome-title', label: 'Title of the new outcome', placeholder: 'New outcome title', className: 'rail-line', listen: this.listen,
      submit: async (title, inBackground) => {
        if (this.sessionFenced()) return;
        start ??= new OutcomeStart(this.sender);
        if (inBackground) {
          const id = await start.create(title);
          start = null; line.input.value = ''; close(false);
          if (line === this.outcomeNameLine) this.refreshAfterCreation(null, id);
          return;
        }
        const id = await start.create(title);
        start = null; line.input.value = ''; close();
        await this.open({ kind: 'workspace', id }, title);
      } });
    const close = lineFromButton({ button: this.newOutcome, after: this.newOutcome.closest('.ol-heading'), line,
      trigger: () => this.single?.plus ?? this.newOutcome });
    this.outcomeNameLine = line;
    this.closeOutcomeLine = close;
  }
  revealLinkedOutcome() {
    const id = this.linkedOutcome;
    this.linkedOutcome = null;
    if (!id || id !== this.here || this.oneOutcome || this.drawerMedia.matches) return;
    const outcome = this.outcomes.get(id), rail = this.host.closest('.rail');
    if (!rail || !outcome || outcome.li.hidden || outcome.topics.hidden || !outcome.row.isConnected) return;
    // Scroll only the rail. Leave the feed, its keyboard focus and any
    // message landing untouched, with room below the heading for topics.
    const box = rail.getBoundingClientRect(), row = outcome.row.getBoundingClientRect();
    const notices = this.doc.getElementById('page-notices');
    const top = box.top + (notices?.offsetHeight ?? 0);
    rail.scrollTop += row.top - top;
  }
  restoreSnapshotScroll(settled = false) {
    const saved = this.savedScrollTop;
    if (saved == null) return;
    const rail = this.phone ? null : this.host.closest('.rail');
    // Early paints can have only part of the rail mounted. Writing too soon
    // clamps the offset. Allow a clamp once the first refresh has settled.
    if (rail && (!settled || this.folderRefresh || this.folderRefreshReading) &&
        (!rail.clientHeight || rail.scrollHeight - rail.clientHeight < saved)) return;
    if (rail) rail.scrollTop = saved;
    this.savedScrollTop = null;
  }
  // Everything the outline says, as it now stands. Rows are kept and only
  // their words change; an outcome's place is its place in the list Core gives.
  paint() {
    // Between runs there is no place to draw for: the next run draws.
    if (!this.handles) return;
    // In the person's own order, what they never placed where Core lists it (outline-order.mjs).
    const items = arrangeItems(this.shownItems(), book.ids(scopeOf(null)));
    const shown = new Set();
    // Keep the ordinary rail for a single outcome. A filter can narrow a
    // larger list to one or zero without changing the remembered folds.
    const available = this.oneOutcome && (items.length > 1 || this.peopleRail?.items.length)
      ? items.filter(item => shownUnder(this.filter, item, this.following)) : null;
    if (available) {
      this.single ??= new SoftMonograms(this, this.monogramStart);
      this.single.prepare(available);
    } else if (this.single) {
      this.single.dispose();
      this.single = null;
    }
    if (this.single || this.listRead) this.monogramStart = null;
    // The outcome that holds the focus stays where it is, and the others move around it, so the focus stays.
    const focused = [...this.list.children].find(li => li.contains(this.doc.activeElement)) ?? null;
    const expanded = [];
    items.forEach(item => {
      const outcome = this.outcome(item), open = this.isOpen(item.id);
      const visible = this.single ? open : shownUnder(this.filter, item, this.following);
      if (item.id === this.here || (open && visible)) expanded.push({ id: item.id, title: item.title });
      const unfollowed = this.following?.has(item.id);
      const showActivity = !this.following || unfollowed === false;
      this.paintStandIn(outcome);
      this.phoneQuestionControl(outcome);
      const choice = outcomeColors.forDisplay(item);
      if (choice?.color) outcome.li.dataset.color = choice.color; else delete outcome.li.dataset.color;
      shown.add(item.id);
      if (outcome.li.hidden !== !visible) outcome.li.hidden = !visible;
      outcome.li.toggleAttribute('data-open', open);
      outcome.li.toggleAttribute('data-fresh', showActivity && count(item.unread) > 0);
      outcome.li.toggleAttribute('data-waiting', showActivity ? waitingIn(item) > 0 : unfollowed && count(item.uncovered_waiting) > 0);
      if (outcome.topics.hidden !== !open) outcome.topics.hidden = !open;
      outcome.disclosure.setAttribute('aria-expanded', String(open));
      outcome.disclosure.hidden = Boolean(this.single);
      outcome.disclosure.setAttribute('aria-label', `${open ? 'Fold' : 'Open'} topics in ${item.title}`);
      // The same outline owner keeps these rows between topic and outcome pages.
      if (outcome.own.hidden) outcome.own.hidden = false;
      const topicLabel = `Topics in ${item.title}`;
      if (outcome.topics.getAttribute('aria-label') !== topicLabel) outcome.topics.setAttribute('aria-label', topicLabel);
      if (open && this.savedTopicPages?.has(item.id)) this.ownRail(outcome);
      // The words only when they change, so the pointer's hover stays on what it was on.
      const said = JSON.stringify([item.title, item.title_truncated, item.light, open, showActivity]);
      if (outcome.said !== said) {
        outcome.said = said;
        outcome.title.textContent = item.title + (item.title_truncated ? '…' : '');
        if (item.provisional || !showActivity) outcome.standing.replaceChildren(); else paintRowLight(outcome.standing, item.light);
        outcome.standing.querySelector('.outcome-light')?.remove();
        // A separate control reaches the question.
        const waits = showActivity && asksIn(item) > 0;
        if (outcome.waiting) {
          outcome.waiting.hidden = !waits;
          outcome.waiting.setAttribute('aria-label', `Open a question waiting on you in ${item.title}`);
        }
        outcome.newTopic.setAttribute('aria-label', `New topic in ${item.title}`);
        outcome.newFolder.setAttribute('aria-label', `New folder in ${item.title}`);
        (waits && outcome.waiting ? outcome.waiting : outcome.name).append(outcome.standing);
      }
    });
    for (const [id, outcome] of this.outcomes) if (!shown.has(id)) {
      outcome.closeTopicLine?.(false);
      outcome.folders.dispose(); outcome.fold.dispose(); outcome.li.remove(); this.outcomes.delete(id);
    }
    arrange(this.list, items.map(item => this.outcomes.get(item.id).li), focused);
    this.single?.paint(available);
    this.peopleRail?.paint();
    const sum = totals(this.followedItems());
    if (this.newCount.textContent !== String(sum.fresh)) this.newCount.textContent = String(sum.fresh);
    this.onlyNew.setAttribute('aria-pressed', String(this.filter === 'new'));
    this.onlyWaiting.setAttribute('aria-pressed', String(this.filter === 'waiting'));
    this.onlyNew.disabled = !sum.fresh && this.filter !== 'new';
    this.host.dataset.only = this.filter ?? '';
    const anyShown = items.some(item => shownUnder(this.filter, item, this.following));
    const hideEmpty = !this.pages?.started || anyShown ||
      this.filter === 'waiting' && count(this.peopleRail?.dmWaiting) > 0;
    if (this.empty.hidden !== hideEmpty) this.empty.hidden = hideEmpty;
    const empty = this.filter === 'waiting' ? 'Nothing is waiting on you.' : this.filter === 'new' ? 'Nothing new anywhere.' : 'No outcomes are available yet.';
    if (this.empty.textContent !== empty) this.empty.textContent = empty;
    const failure = this.failed;
    const notice = failure || this.starFailure;
    if (this.message.hidden !== !notice) this.message.hidden = !notice;
    if (!failure && this.starFailure) this.message.textContent = this.starFailure;
    if (this.retry.hidden !== !failure) this.retry.hidden = !failure;
    if (failure) this.message.textContent = `${failure.message ?? 'The outcomes could not be read.'} Retry outcomes.`;
    const hideMore = !this.pages || this.pages.next === null;
    if (this.more.hidden !== hideMore) this.more.hidden = hideMore;
    this.paintHeader();
    // Restore rows before revealing the host. Cold workspace arrival still
    // gives the current topic list its foreground reads before any stars.
    if (this.host.hidden) this.host.hidden = false;
    for (const outcome of this.outcomes.values()) outcome.fold.syncInitial?.(Boolean(this.single));
    if (!this.starting || this.restored) { this.dossiers.sync(); this.notebookStars.sync(); this.imageStars.sync(); }
    if (this.pages?.started || this.failed) this.handles.outcomeList?.(this.followedItems(), this.failed || null, () => this.reload());
    this.forYouOutcomes = expanded;
    this.handles.forYouOutcomes?.(expanded);
    this.publishTopics();
    this.dimming.paintRows();
    for (const outcome of this.outcomes.values()) outcome.fold.soon();
    this.single?.restore();
    this.restoreSnapshotScroll();
    this.scheduleSnapshot();
  }
  syncForYou() {
    if (this.drawerMedia?.matches && this.handles?.openRailForYou) {
      this.forYou ??= new RailForYou(this);
    } else {
      this.forYou?.dispose();
      this.forYou = null;
    }
  }
  waitingCountFor(items) {
    const total = totals(items).waiting;
    const topic = this.handles?.currentTopic?.() ?? this.handles?.topic;
    if (this.following?.has(topic?.workspace_id)) { this.waitCountAtPress = null; return total; }
    const projected = topicWaitFeedback(this.doc, topic, this.bootstrap?.actor,
      this.handles?.askRevision, this.handles?.askDossier);
    const pending = projected === topic ? 0 : validWaitCounts(topic.wait_counts)
      ? waitTotal(topic.wait_counts) - waitTotal(projected.wait_counts)
      : topic.asks.length - projected.asks.length;
    if (!pending) { this.waitCountAtPress = null; return total; }
    const reported = waitingIn(items.find(item => item.id === topic.workspace_id));
    const scope = JSON.stringify([topic.id, topic.asks.filter(ask => !projected.asks.includes(ask)).map(ask => ask.message_id)]);
    if (this.waitCountAtPress?.scope !== scope) this.waitCountAtPress = { scope, reported, topicId: topic.id };
    this.waitCountAtPress.remaining = validWaitCounts(projected.wait_counts) ? waitTotal(projected.wait_counts) : projected.asks.length;
    // The outline's count can reread before the topic's exact Asks do.
    const visible = Math.min(reported, Math.max(0, this.waitCountAtPress.reported - pending));
    return total - reported + visible;
  }

  paintWaitingCount() {
    const items = this.followedItems(), outcomeWaiting = this.waitingCountFor(items);
    const waiting = outcomeWaiting + count(this.peopleRail?.dmWaiting);
    this.forYou?.count(waiting);
    const sum = totals(items);
    const topic = this.handles?.currentTopic?.() ?? this.handles?.topic;
    for (const outcome of this.outcomes.values()) {
      this.paintConversation(outcome);
      const { item } = outcome;
      const quiet = this.following && this.following.has(item.id) !== false;
      const facts = railBadges(item, waitingIn(item));
      const number = quiet ? 0 : Math.max(0, facts.asks +
        (item.id === topic?.workspace_id ? outcomeWaiting - sum.waiting : 0));
      const fresh = quiet ? 0 : count(item.unread);
      this.single?.counts(item, fresh, number, quiet ? 0 : facts.replies);
      // An expanded outcome still signals activity, but only a folded
      // outcome's pip takes a press to its oldest unread message.
      const open = this.isOpen(item.id);
      const badges = open || quiet ? null : { ...facts, asks: number };
      const marked = Boolean(fresh || number || badges?.asks || badges?.replies);
      const counted = rowCount(item, { open: open || quiet });
      const mark = JSON.stringify([marked, counted, badges]);
      if (outcome.mark !== mark) {
        outcome.mark = mark;
        outcome.unreadMark.replaceChildren();
        outcome.unreadMark.hidden = !marked;
        if (marked) {
          if (badges?.asks || badges?.replies) paintRailMarks(outcome.unreadMark, { ...counted, wait_counts: item.wait_counts }, badges);
          else paintRailPip(outcome.unreadMark, counted);
        }
      }
      outcome.askTotal = number;
      paintConversationAsks(outcome, this.filter, this.waitCountAtPress);
    }
    this.paintWaitingFavicon?.(waiting > 0 && !this.sessionFenced());
    const split = { questions: 0, to_accept: 0 };
    for (const item of items) {
      if (!validWaitCounts(item.wait_counts)) continue;
      split.questions += item.wait_counts.questions;
      split.to_accept += item.wait_counts.to_accept;
    }
    const detail = waitTotal(split) === waiting ? waitWords(split) : '';
    if (detail) this.onlyWaiting.setAttribute('aria-description', detail);
    else this.onlyWaiting.removeAttribute('aria-description');
    const words = String(waiting);
    if (this.waitingCount.textContent !== words) this.waitingCount.textContent = words;
    this.onlyWaiting.disabled = !waiting && this.filter !== 'waiting';
    const control = this.doc.getElementById('rail-open'), lamp = control?.querySelector('.outcome-light');
    if (!lamp) return;
    lamp.hidden = !waiting;
    if (lamp.dataset.count !== words) lamp.dataset.count = words;
    const { fresh } = sum;
    const phone = control.parentElement?.classList.contains('phone-header-controls');
    const label = phone ? 'Outcomes and topics' : 'Outcomes';
    const wait = waiting ? `${waiting} waiting on you` : '';
    control.setAttribute('aria-label', [label, fresh ? `${fresh} new` : '', wait].filter(Boolean).join(', '));
  }

  // The phone button shows one mark. The line below the header keeps the
  // separate counts from other outcomes. Navigation can replace either node.
  paintHeader() {
    const doc = this.doc, items = this.followedItems(), sum = totals(items);
    const control = doc.getElementById('rail-open');
    if (control) {
      let badge = control.querySelector('.unread-count'), lamp = control.querySelector('.outcome-light');
      if (!badge) {
        badge = element(doc, 'span', { className: 'unread-count' }); badge.setAttribute('aria-hidden', 'true');
        lamp = element(doc, 'span', { className: 'outcome-light' }); lamp.dataset.light = 'waiting'; lamp.setAttribute('aria-hidden', 'true');
        control.replaceChildren(element(doc, 'span', { className: 'rail-open-glyph', textContent: '☰' }),
          element(doc, 'span', { className: 'rail-open-label', textContent: ' Outcomes' }), badge, lamp);
        control.firstChild.setAttribute('aria-hidden', 'true');
      }
      if (badge.textContent !== String(sum.fresh)) badge.textContent = String(sum.fresh);
      if (badge.hidden !== !sum.fresh) badge.hidden = !sum.fresh;
    }
    this.paintWaitingCount();
    // "Pipeline & pages" (the right rail's, things-rail.mjs) carries what is new in
    // the outcome's Build topics, which only the right rail lists (item 297).
    const things = doc.getElementById('things-open');
    if (things) {
      const fresh = count(this.pages?.items.find(item => item.id === this.here)?.build?.unread);
      let badge = things.querySelector('.unread-count');
      if (!badge) { badge = element(doc, 'span', { className: 'unread-count' }); badge.setAttribute('aria-hidden', 'true'); things.append(badge); }
      if (badge.textContent !== String(fresh) || badge.hidden !== !fresh) {
        badge.textContent = String(fresh); badge.hidden = !fresh;
      }
      things.setAttribute('aria-label', fresh ? `Pipeline & pages, ${fresh} new in Build topics` : 'Pipeline & pages');
    }
    const line = doc.getElementById('outline-elsewhere');
    if (line) {
      const away = elsewhere(items, this.here), words = elsewhereWords(away);
      if (line.hidden ? !words : line.children[1]?.textContent === words) return;
      const paint = () => {
        line.hidden = !words;
        if (!words) return;
        const lamp = element(doc, 'span', { className: 'outcome-light' }); lamp.dataset.light = 'waiting'; lamp.setAttribute('aria-hidden', 'true'); lamp.hidden = !away.waiting;
        const arrow = element(doc, 'span', { className: 'ol-go', textContent: '›' }); arrow.setAttribute('aria-hidden', 'true');
        line.replaceChildren(lamp, element(doc, 'span', { textContent: words }), arrow);
      };
      // Workspace totals can arrive after the reader has aimed at a card.
      // This phone row grows above the feed just like Pins and the summary.
      if (this.handles?.holdFeedPanel && this.phone) this.handles.holdFeedPanel(line, paint);
      else paint();
    }
  }
}
