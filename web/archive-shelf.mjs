// The archive shelf: the dossiers a reader
// archived in this topic sit at the foot of the right rail as small replicas
// of themselves, each with its title. The feed never shows them: a click
// brings one back, and a right-click or the menu key offers Bring back as a
// menu. Archiving flies
// the dossier down into the shelf, the lower right corner where the rail is
// not drawn.
import { glyph } from './glyphs.mjs';
import { markDoneMenuItem } from './stack-menu-items.mjs';
import { openMessageMenu } from './message-menu.mjs';
import { archiveOrder, dossierOf, keyOf, positionOf } from './stack-order.mjs';
import { keyAction } from './pane-keys.mjs';
import { archivedView, shelfFold, AUTO_LIST } from './archive-controls.mjs';
import { ArchiveTrash } from './archive-trash.mjs';
import { DossierTagPanel, noTagMatches } from './dossier-tag-panel.mjs';
import { menuDoor } from './menu-door.mjs';
import { flashKeptRow, phoneRailSelection } from './dossier-selection.mjs';
import { scrollPadding } from './reveal.mjs';

const element = (doc, tag, className, text) => {
  const node = doc.createElement(tag); if (className) node.className = className;
  if (text !== undefined) node.textContent = text; return node;
};
const SHEETS = 3;
// Where the page lays a node out, or null for a node it does not draw (a replica on a rail not shown, a dossier hidden).
const box = node => node?.isConnected && node.getClientRects().length ? node.getBoundingClientRect() : null;
// A copy of a dossier to fly: no ids of its own, so nothing on the page is found twice while it flies.
const copyOf = (node, deep = true) => { const copy = node.cloneNode(deep); copy.removeAttribute?.('id'); for (const each of copy.querySelectorAll?.('[id]') ?? []) each.removeAttribute('id'); return copy; };

function copyDossierViewport(section, top, bottom) {
  const content = copyOf(section, false);
  for (const child of section.children) {
    if (!child.classList.contains('stack-replies')) {
      content.append(copyOf(child));
      continue;
    }
    const frame = child.getBoundingClientRect();
    const replies = copyOf(child, false);
    replies.style.flex = `0 0 ${frame.height}px`;
    for (const reply of child.children) {
      const rect = reply.getBoundingClientRect();
      if (!rect.height || rect.bottom <= top || rect.top >= bottom) continue;
      const copy = copyOf(reply);
      Object.assign(copy.style, { position: 'absolute', boxSizing: 'border-box', margin: '0',
        left: `${rect.left - frame.left}px`, top: `${rect.top - frame.top}px`,
        width: `${rect.width}px`, height: `${rect.height}px` });
      replies.append(copy);
    }
    if (frame.height && !replies.childElementCount) replies.style.display = 'block';
    content.append(replies);
  }
  return content;
}

function archivedRow(item, topicId) {
  const id = item.message_id;
  const position = { root_id: id, through: item.through, aside_revision: item.aside_revision, below: true,
    order_key: item.order_key, order_tie: item.order_tie, order_entry_key: item.order_entry_key, aside_done: item.aside_done,
    at: { messages: item.latest, acts: 0 } };
  const head = { id, topic_id: topicId, seq: item.seq, author_id: item.author_id, author_kind: item.author_kind,
    body: item.excerpt, stack_position: position };
  return { stack: { id, head, replies: [], orderKey: item.order_key, orderTie: item.order_tie, archivedProjection: true },
    section: null, starred: item.starred, projected: item };
}

// The arc down: from where the dossier sat to its end, shrinking as it goes.
const path = (rect, end, tabShift) => {
  const dx = end.left - rect.left, dy = end.top - rect.top, sx = end.width / rect.width, sy = end.height / rect.height;
  const frames = [
    { transform: 'translate(0,0) scale(1,1)', opacity: 1, borderRadius: '10px' },
    { transform: `translate(${dx * 0.35}px,${dy * 0.18}px) scale(${0.62 + sx * 0.2},${0.62 + sy * 0.2})`, opacity: 0.95, offset: 0.35 },
    { transform: `translate(${dx}px,${dy}px) scale(${sx},${sy})`, opacity: 0.35, borderRadius: '24px' },
  ];
  if (tabShift) {
    frames[0]['--feed-swipe-x'] = tabShift;
    frames[2]['--feed-swipe-x'] = '0px';
  }
  return frames;
};

// The two lists share layout, selection and flights, but never a cursor or
// pending read. A new request invalidates only that list's previous request.
function resetPage(fold) {
  fold.request = null;
  fold.projected.clear();
  fold.cursor = fold.remaining = null;
  fold.error = false;
  fold.dirty = true;
}

export class ArchiveShelf {
  makeFold(key, title, icon, panelId) {
    const doc = this.doc;
    const panel = element(doc, 'div', 'archive-panel');
    panel.id = panelId;
    panel.dataset.fold = key;
    const control = shelfFold(doc, title, icon, panel, open => {
      if (!open) {
        this.view.close();
        this.closeMenu?.(false);
        if (this.split) resetPage(fold);
      }
      if (!open && this.split) this.paint(this.given, this.suppress);
      else {
        this.view.trigger.hidden = this.folds.every(other => other.panel.hidden);
        this.retarget();
        this.scheduleReads();
      }
    });
    const row = element(doc, 'div', 'archive-shelf-row');
    row.setAttribute('role', 'list');
    row.setAttribute('aria-label', title);
    const more = element(doc, 'button', 'archive-shelf-more', 'Show more');
    more.hidden = true;
    more.type = 'button';
    more.onclick = () => this.readPage(fold.error, fold);
    const notice = element(doc, 'span', 'archive-shelf-notice');
    notice.setAttribute('role', 'status');
    panel.append(row, more, notice);
    const fold = { key, control, toggle: control.button, count: control.count, panel, row, more, notice,
      projected: new Map(), list: [] };
    resetPage(fold);
    return fold;
  }
  // restore brings a dossier back; undo is the feed's one-key undo; changed says the shelf began or stopped being
  // drawn (the rail moved beside the page or away), outside any redraw of the feed.
  constructor({ doc, restore, undo = () => {}, changed = () => {}, unread = () => false, read = null, readTrash = null, readTrashCounts = null,
    readTags = null, tagArchived = null, tagSwitches = null, tagFailed = () => {}, nameOf = id => id, filingItem = null,
    allows = () => true, afterRead = () => {}, moveToTrash = null, trashAction = null, focusOpenHeading = null, markDone = null, replyItem = null }) {
    this.moveToTrash = moveToTrash;
    this.focusOpenHeading = focusOpenHeading;
    this.markDone = markDone;
    this.replyItem = replyItem;
    this.tagArchived = tagArchived;
    this.filingItem = filingItem;
    this.nameOf = nameOf;
    this.pickedTag = tagSwitches?.picked() ?? null;
    this.learnTagCount = tagSwitches?.learnCount;
    this.doc = doc; this.restore = restore; this.undo = undo; this.changed = changed; this.unread = unread;
    this.read = read; this.allows = allows; this.afterRead = afterRead; this.given = [];
    this.readTagCounts = tagSwitches?.readCounts;
    this.suppress = new Set();
    this.archiveReady = !read;
    this.replicas = new Map(); this.stacks = new Map(); this.flights = new Map();
    this.returnFlights = new Map();
    // The dossiers archived on this page, the latest last: they go first on the shelf. Any other keeps Core's order.
    this.here = []; this.drawn = false; this.list = [];
    this.root = element(doc, 'section', 'archive-shelf'); this.root.id = 'archive-shelf';
    this.root.setAttribute('aria-label', 'Done and archived dossiers and Trash'); this.root.hidden = true;
    const head = this.head = element(doc, 'div', 'archive-shelf-head ol-footer-glyphs');
    this.done = this.makeFold('done', 'Done', 'topics-done', 'done-panel');
    this.archived = this.makeFold('archived', 'Archived', 'archive', 'archive-panel');
    this.folds = [this.done, this.archived];
    this.done.control.show(false);
    head.append(this.done.toggle, this.archived.toggle);
    this.root.append(head, this.done.panel, this.archived.panel);
    if (readTags && tagSwitches) {
      this.tags = new DossierTagPanel({ doc, read: readTags, ...tagSwitches, failed: tagFailed, afterRead });
      this.tagPanel = element(doc, 'section', 'tag-shelf');
      this.tagPanel.hidden = true;
      const tagHead = element(doc, 'div', 'tag-shelf-head');
      const tagHeading = element(doc, 'h2', '', 'Tags');
      tagHeading.id = 'tag-shelf-heading';
      this.tagPanel.setAttribute('aria-labelledby', tagHeading.id);
      this.tagCount = element(doc, 'span', 'tag-shelf-count');
      tagHead.append(tagHeading, this.tagCount);
      this.tagPanel.append(tagHead, this.tags.root);
    }
    if (readTrash) {
      this.trashDeltas = new Map();
      this.trash = new ArchiveTrash({ doc, read: readTrash, readCounts: readTrashCounts, afterRead, act: trashAction });
      head.append(this.trash.summary);
      this.root.append(this.trash.root);
    }
    this.view = archivedView(doc, head, () => this.showView(), () => this.split ? 'list' : 'auto');
    this.view.trigger.hidden = true;
    this.viewButtons = this.view.buttons;
    const replicaOf = target => target.closest?.('.shelf-dossier') ?? null;
    for (const fold of this.folds) {
      fold.cancelDoor = menuDoor(fold.row, replicaOf, (replica, at) => this.menu(replica, at),
        { touchHold: event => phoneRailSelection(replicaOf(event.target)), clearSecondarySelection: true });
    }
    this.root.addEventListener('keydown', event => {
      // The undo that worked at More works at the replica the focus went to after Archive.
      if (keyAction(event) === 'undo' && (replicaOf(event.target) || event.target.closest?.('.archive-trash, .archive-shelf-head'))) {
        event.preventDefault(); this.undo();
      }
    });
    // The right rail outlives a page moved to in place (in-place-navigation.mjs keeps #things), but this
    // shelf is its topic's: it leaves with the page, which hears pagehide as on an unload.
    doc.defaultView?.addEventListener('pagehide', () => this.leave(), { once: true });
  }
  // Gone with its page: a feed left behind that still hears Core draws nothing in the rail.
  leave() {
    for (const fold of this.folds) fold.cancelDoor();
    this.view.close();
    this.root.style.removeProperty('min-height');
    this.tags?.show(false);
    this.tagPanel?.remove();
    this.trash?.show(false); this.closeMenu?.(false);
    this.gone = true; this.root.remove(); this.watching?.disconnect(); this.panelWatching?.disconnect(); this.wide?.removeEventListener?.('change', this.recheck);
    this.watched?.removeEventListener('scroll', this.flightGeometry, true);
    this.doc.defaultView?.removeEventListener('scroll', this.flightGeometry);
    this.doc.defaultView?.removeEventListener('resize', this.flightGeometry);
    this.cancelFlights();
    if (this.drawn) delete this.doc.body.dataset.archiveShelf;
  }
  setAvailable(available) {
    if (available === !this.unavailable) return;
    this.unavailable = !available;
    if (!available) this.cancelFlights();
    this.started = false;
    this.resetLists();
    this.trash?.invalidate();
    this.tags?.learn(null);
    this.paint([], new Set(), true);
  }
  resetLists() {
    this.undoFocus = null;
    this.summaryDirty = false;
    this.summaryRequest = null;
    if (this.tags) this.tags.retry = null;
    this.tagCounts = null;
    this.archiveReady = !this.read;
    for (const fold of this.folds) resetPage(fold);
  }
  get split() {
    return this.counts?.done !== undefined && (!this.tagCounts || this.tagCounts.done !== undefined);
  }
  get totals() { return this.pickedTag ? this.tagCounts : this.counts; }
  tagChanged(tag) {
    if (tag?.key === this.pickedTag?.key) return;
    this.pickedTag = tag;
    this.resetLists();
    this.tags?.paint?.();
    this.paint(this.given, this.suppress, true);
    this.refresh();
  }
  removed(id, removal) {
    this.trash?.learnRemoval(id, removal);
    for (const fold of this.folds) {
      fold.request = null;
      fold.projected.delete(id);
      fold.remaining = null;
    }
    this.paint(this.given.filter(each => dossierOf(each.stack) !== id), this.suppress, true);
    this.refresh();
  }
  trashChanged({ message_id, trashed, changed, trash_commit_seq: commit }, projected = false) {
    const wasOpen = this.trash && !this.trash.root.hidden;
    // Counts can arrive before the corresponding receipt, including on a retry.
    if (changed && this.trash && !(commit <= this.reportedCounts?.commit_seq || this.trashDeltas.has(commit))) {
      const delta = trashed ? 1 : -1;
      if (Number.isSafeInteger(commit)) this.trashDeltas.set(commit, delta);
      this.counts = { ...this.counts, trashed: Math.max(0, (this.counts?.trashed ?? 0) + delta) };
      this.update(false);
    }
    // A saved open preference already started the first read in show().
    if (wasOpen) this.trash.reload();
    if (projected) return;
    if (trashed) for (const fold of this.folds) {
      if (fold.projected.delete(message_id)) fold.remaining = null;
    }
    this.refresh();
  }
  // The rail is drawn again by the page as it moves; the shelf goes back in at its foot.
  place() {
    const things = this.doc.getElementById('things');
    if (!things) return false;
    // One shelf in the rail: another page's, if any were left, goes. It is put in once: moving a node
    // drops the focus inside it, so its place at the rail's foot is the stylesheet's (order).
    for (const other of things.querySelectorAll('.archive-shelf, .tag-shelf')) {
      if (other !== this.root && other !== this.tagPanel) other.remove();
    }
    if (this.root.parentElement !== things) things.append(this.root);
    if (this.tagPanel && this.tagPanel.parentElement !== things) things.insertBefore(this.tagPanel, this.root);
    this.watch(things);
    return true;
  }
  // Whether the right rail stands beside the page, as the page draws it now: laid out (not hidden, as on an outcome's
  // Conversation, nor display:none, as with the Notebook docked), visible, and in the page's flow, not the panel that
  // slides over it at middle widths or the phone's sheet (both fixed). Read from the drawing, not the window's width.
  beside() {
    const things = this.root.parentElement ?? this.doc.getElementById('things'), view = this.doc.defaultView;
    if (!things?.getClientRects?.().length || typeof view?.getComputedStyle !== 'function') return false;
    const look = view.getComputedStyle(things);
    return look.visibility === 'visible' && look.display !== 'none' && look.position !== 'fixed';
  }
  // The shelf is drawn and the feed's Archived (N) hidden only where the rail is beside the page;
  // everywhere else the feed keeps Archived (N), as before the shelf.
  inPanel() { return Boolean(this.read && this.doc.documentElement?.hasAttribute?.('data-things-open')); }
  update(notify, beside = this.beside()) {
    const hasRows = !this.unavailable && (this.split && this.totals ? this.totals.archived > 0 :
      Boolean(this.list.length || this.totals?.archived || this.folds.some(f => f.cursor || f.error)));
    const drawn = hasRows && beside, was = this.drawn;
    const panel = this.inPanel();
    const visible = !this.unavailable && (beside || panel);
    // Filtering by tag hides Trash without changing its stored preference.
    this.drawn = drawn;
    const showEmpty = this.pickedTag && !this.split;
    const showTrash = Boolean(this.trash && !this.pickedTag && this.counts?.trashed > 0);
    // Whichever arrives first, hand off once as the open fold actually empties.
    const closing = visible && !this.pickedTag && this.counts?.trashed === 0 && this.trash && !this.trash.root.hidden;
    const handoff = closing && (this.doc.activeElement === this.doc.body || this.root.contains(this.doc.activeElement));
    if (closing) this.trash.fold.close();
    this.root.hidden = !(visible && (hasRows || showEmpty || showTrash));
    if (this.root.hidden) {
      this.view.close();
      this.root.style.removeProperty('min-height');
    }
    if (this.tagPanel) {
      this.tagPanel.hidden = !(visible && this.tags.hasRows);
      this.tags.show(visible);
    }
    this.trash?.show(visible && showTrash, this.counts?.trashed);
    if (handoff) {
      const target = this.folds.find(fold => !fold.toggle.hidden)?.toggle;
      if (!this.root.hidden && target) target.focus({ preventScroll: true });
      else this.focusOpenHeading?.();
    }
    if (drawn) this.doc.body.dataset.archiveShelf = 'on'; else delete this.doc.body.dataset.archiveShelf;
    if (notify && drawn !== was) this.changed(drawn);
    if (this.read && !this.unavailable && (beside || panel)) {
      if (!this.started) { this.started = true; this.refresh(); }
      else this.scheduleReads();
    }
  }
  // Drawn again as the rail moves beside the page or away: a resize across the wide rail's width, the Notebook
  // docking or undocking, the rail hidden or shown.
  watch(things) {
    if (this.watched === things) return;
    this.watched?.removeEventListener('scroll', this.flightGeometry, true);
    this.watched = things; this.watching?.disconnect();
    const view = this.doc.defaultView;
    this.flightGeometry ??= event => {
      if (event.target === this.watched && this.watched.scrollTop <= 0 && this.root.style.minHeight)
        this.root.style.removeProperty('min-height');
      this.retarget();
    };
    this.recheck ??= () => { if (!this.gone) { this.update(true); this.retarget(); } };
    things.addEventListener('scroll', this.flightGeometry, { capture: true, passive: true });
    view?.addEventListener('scroll', this.flightGeometry, { passive: true });
    view?.addEventListener('resize', this.flightGeometry);
    if (typeof view?.ResizeObserver === 'function') { this.watching = new view.ResizeObserver(this.recheck); this.watching.observe(things); }
    if (!this.wide && typeof view?.matchMedia === 'function') { this.wide = view.matchMedia('(min-width: 1181px)'); this.wide.addEventListener?.('change', this.recheck); }
    if (this.read && !this.panelWatching && typeof view?.MutationObserver === 'function') {
      this.panelWatching = new view.MutationObserver(changes => {
        if (changes.some(change => change.attributeName === 'data-things-open')) this.recheck();
        else if (this.flights.size) this.retarget();
      });
      this.panelWatching.observe(this.doc.documentElement, { attributes: true, attributeFilter: ['data-things-open'] });
      const main = this.doc.getElementById('main');
      if (main) this.panelWatching.observe(main, { attributes: true, attributeFilter: ['inert'] });
    }
  }
  setDossierCounts(counts, paint = true) {
    // Arranging the feed replays the same snapshot. Keep receipt feedback
    // until a fresh counts read confirms or corrects it.
    if (!counts || counts === this.reportedCounts) return;
    this.reportedCounts = counts;
    // A read may include some but not all of the confirmed moves.
    let delta = 0;
    for (const [commit, change] of this.trashDeltas ?? []) {
      if (commit <= counts.commit_seq) this.trashDeltas.delete(commit);
      else delta += change;
    }
    if (delta) counts = { ...counts, trashed: Math.max(0, (counts.trashed ?? 0) + delta) };
    if (this.counts?.archived === counts.archived && this.counts?.done === counts.done &&
        this.counts?.trashed === counts.trashed) return;
    const previous = this.counts;
    this.counts = counts;
    if ((previous?.done === undefined) !== (counts.done === undefined)) {
      this.resetLists();
      this.started = false;
    } else if (this.split && !this.pickedTag) {
      if (previous.done !== counts.done) this.done.dirty = true;
      if (previous.archived - previous.done !== counts.archived - counts.done) this.archived.dirty = true;
    }
    if (paint) this.paint(this.given, this.suppress);
  }
  // Archived here, now: first on the shelf. Brought back: it leaves the list.
  putAway(id) { this.here = [...this.here.filter(each => each !== id), id]; }
  // The outgoing section already has everything needed for its replica.
  // The next feed arrangement will supply the complete projection again.
  addReplica(stack, section) {
    const suppress = new Set(this.suppress);
    suppress.delete(dossierOf(stack));
    this.paint([{ stack, section, starred: false }, ...this.given.filter(row => row.stack.id !== stack.id)], suppress);
  }
  broughtBack(id) { this.here = this.here.filter(each => each !== id); }
  // Latest on top: a dossier archived while the page is open goes first on the shelf, before those already on it,
  // so the flight down always lands where the shelf begins. The first drawing keeps Core's order.
  refresh() {
    if (!this.read || !this.started || this.gone || this.unavailable) return;
    if (!this.pickedTag) this.trash?.invalidate();
    this.summaryDirty = this.split && Boolean(this.tags);
    for (const fold of this.folds) fold.dirty = true;
    this.scheduleReads();
  }
  wants(fold) {
    return this.split ? !fold.panel.hidden : fold === this.archived;
  }
  scheduleReads() {
    if (this.scheduled || !this.read || !this.started || this.gone || this.unavailable) return;
    if (!this.summaryDirty && !this.folds.some(f => f.dirty && !f.request && this.wants(f))) return;
    this.scheduled = true;
    queueMicrotask(() => {
      this.scheduled = false;
      if (!this.started || this.gone || this.unavailable || !(this.beside() || this.inPanel())) return;
      if (this.summaryDirty && !this.summaryRequest) this.readSummary();
      for (const fold of this.folds) {
        if (fold.dirty && !fold.request && this.wants(fold)) this.readPage(true, fold);
      }
    });
  }
  // Tags used to arrive with the mixed archive page. Keep them available
  // without fetching rows for a folded list.
  async readSummary() {
    const request = this.summaryRequest = Symbol(), tag = this.pickedTag;
    this.summaryDirty = false;
    const current = () => !this.gone && this.summaryRequest === request && !this.summaryDirty;
    const receive = async (read, apply) => {
      const value = await read();
      await this.afterRead();
      if (current()) apply(value);
    };
    // The selected total can require later tag pages. Apply the Dock counts
    // as soon as they arrive, even if the tag list is slow or fails.
    const results = await Promise.allSettled([
      receive(() => this.tags.summary(tag, current), page => this.learnTags(page)),
      tag && receive(() => this.readTagCounts(tag), counts => {
        const split = this.split;
        this.tagCounts = counts;
        if (split !== this.split) for (const fold of this.folds) resetPage(fold);
        this.paint(this.given, this.suppress, true);
      }),
    ]);
    if (this.gone || this.summaryRequest !== request) return;
    this.summaryRequest = null;
    if (!this.summaryDirty) {
      const failure = results.find(result => result.status === 'rejected');
      this.tags.retry = failure ? () => {
        if (this.summaryRequest) return;
        this.summaryDirty = true;
        this.scheduleReads();
      } : null;
      if (failure) this.tags.failed(failure.reason);
      this.tags.paint();
    }
    this.paint(this.given, this.suppress, true);
  }
  learnTags(page) {
    this.tags?.learn(page);
    const selected = this.pickedTag;
    if (selected) {
      const count = page?.selected_count ?? page?.items.find(item => item.key === selected.key);
      if (count) this.learnTagCount?.(count);
    }
    const total = page?.total;
    const count = Number.isSafeInteger(total) && total > 0 ? String(total) : '';
    if (this.tagCount && this.tagCount.textContent !== count) this.tagCount.textContent = count;
  }
  async readPage(reset, fold = this.archived) {
    if (!this.read || this.gone || fold.request || this.unavailable || !reset && !fold.cursor) return;
    const focusMore = !reset && this.doc.activeElement === fold.more;
    let firstAdded = null;
    const request = fold.request = Symbol(), tag = this.pickedTag;
    fold.dirty = fold.error = false;
    this.paintPaging(fold);
    try {
      const answer = await this.read(reset ? null : fold.cursor, tag, this.split ? fold.key : undefined);
      await this.afterRead();
      if (this.gone || fold.request !== request || fold.dirty) return;
      if (reset) {
        fold.projected.clear();
        this.archiveReady = true;
        if (!this.split) this.learnTags(answer.tag_folds);
        else if (tag && answer.tag_folds?.selected_count) this.learnTagCount?.(answer.tag_folds.selected_count);
      }
      for (const item of answer.items) {
        if (!fold.projected.has(item.message_id)) firstAdded ??= item.message_id;
        fold.projected.set(item.message_id, archivedRow(item, answer.topic_id));
      }
      fold.cursor = answer.next_cursor;
      fold.remaining = answer.remaining;
    } catch (error) {
      await this.afterRead();
      if (this.gone || fold.request !== request || fold.dirty) return;
      fold.projected.clear(); fold.cursor = null; fold.remaining = null;
      if (reset && !tag && !this.split) this.tags?.learn(null);
      this.archiveReady = true;
      if (!tag && error?.details?.error?.code === 'UNKNOWN_VIEW') this.read = null;
      else fold.error = true;
    } finally {
      if (fold.request === request) {
        fold.request = null;
        if (!this.gone) {
          this.paint(this.given, this.suppress, true);
          if (focusMore && (this.doc.activeElement === fold.more || this.doc.activeElement === this.doc.body))
            (this.replicas.get(firstAdded) ?? fold.more).focus({ preventScroll: true });
        }
      }
    }
  }
  paintPaging(fold) {
    const hideMore = !(fold.cursor || fold.error);
    if (fold.more.hidden !== hideMore) fold.more.hidden = hideMore;
    if (fold.more.disabled !== Boolean(fold.request)) fold.more.disabled = Boolean(fold.request);
    const count = fold.list.every(({ stack }) => fold.projected.has(dossierOf(stack))) ? fold.remaining : null;
    const label = fold === this.done ? 'done' : 'archived';
    const more = fold.error ? 'Retry' : count == null ? 'Show more' : `Show ${count} more`;
    if (fold.more.textContent !== more) fold.more.textContent = more;
    const description = fold.error ? `Retry loading ${label} dossiers` : `${more} ${label} dossiers`;
    if (fold.more.getAttribute('aria-label') !== description) fold.more.setAttribute('aria-label', description);
    const notice = fold.request ? (fold === this.done ? 'Loading done dossiers…' : 'Loading archives…') : fold.error ? `Could not load ${label} dossiers.`
      : !this.split && this.pickedTag && this.archiveReady && !fold.list.length && !fold.cursor ? noTagMatches(this.pickedTag) : '';
    if (fold.notice.textContent !== notice) fold.notice.textContent = notice;
  }
  paint(given, suppress = new Set(), notify = false) {
    if (this.gone) return;
    if (this.unavailable) given = [];
    this.given = given; this.suppress = suppress;
    if (this.pickedTag) given = [];
    this.place();
    const totals = this.totals;
    if (this.split && totals) {
      for (const fold of this.folds) {
        const empty = fold === this.done ? totals.done === 0 : totals.archived === totals.done;
        if (empty && (fold.request || fold.projected.size || fold.error)) resetPage(fold);
      }
    }
    if (this.folds.some(fold => fold.projected.size)) {
      const current = new Set(given.map(each => dossierOf(each.stack)));
      const extra = [];
      for (const fold of this.folds) for (const [id, entry] of fold.projected) {
        if (!suppress.has(id) && !current.has(id) && this.allows(entry.projected)) {
          current.add(id);
          extra.push(entry);
        }
      }
      given = [...given, ...extra].sort((a, b) => keyOf(b.stack) - keyOf(a.stack) ||
        (b.stack.orderTie ?? b.stack.lifted) - (a.stack.orderTie ?? a.stack.lifted) || b.stack.head.seq - a.stack.head.seq);
    }
    const byId = new Map(given.map(each => [each.stack.id, each]));
    const mine = this.here.filter(id => byId.has(id)).reverse().map(id => byId.get(id));
    const local = new Set(mine);
    const ordered = [...mine, ...given.filter(each => !local.has(each))];
    const list = archiveOrder(ordered, each => each.starred);
    const live = new Set();
    // Every look read before any is written, so the page lays out once.
    const beside = this.beside();
    const looks = list.map(({ stack, section, starred, projected }) => this.look(stack, section, starred, projected));
    for (const fold of this.folds) { fold.list = []; fold.fresh = 0; }
    list.forEach(({ stack }, index) => {
      const fold = this.split && looks[index].done ? this.done : this.archived;
      const offset = fold.list.length;
      fold.list.push(list[index]);
      fold.fresh += looks[index].fresh;
      live.add(stack.id); this.stacks.set(stack.id, stack);
      let replica = this.replicas.get(stack.id);
      if (!replica) { replica = this.make(stack.id); this.replicas.set(stack.id, replica); }
      this.dress(replica, looks[index]);
      // Moved only when out of order: moving a replica would drop the focus it holds.
      const item = replica.parentElement, at = fold.row.children[offset] ?? null;
      if (at !== item) fold.row.insertBefore(item, at);
    });
    // A replica leaving the shelf (brought back, or the archive undone) takes its flight, if still in the air, with it.
    // Its copy goes at once, before a flight back can start from the same spot.
    const active = this.doc.activeElement;
    let lostFocus = false;
    for (const [id, replica] of this.replicas) if (!live.has(id)) {
      this.land(id);
      lostFocus ||= replica.parentElement.contains(active);
      replica.parentElement.remove(); this.replicas.delete(id); this.stacks.delete(id);
    }
    if (this.menuOn && !this.menuOn.isConnected) {
      const held = active?.closest?.('.message-menu-list');
      this.closeMenu?.(false);
      lostFocus ||= Boolean(held && !held.isConnected);
    }
    this.list = list;
    for (const fold of this.folds) {
      const exact = this.split ? (fold === this.done ? totals?.done : totals && totals.archived - totals.done) : totals?.archived;
      const total = exact ?? (!this.read ? fold.list.length : fold.remaining === null ? null :
        [...fold.projected.keys()].filter(id => !suppress.has(id)).length + fold.remaining);
      const show = this.split ? total > 0 : fold === this.archived;
      if (fold.toggle.hidden === show) fold.control.show(show);
      const words = [total ? String(total) : '', !this.split && fold.fresh ? `${fold.fresh} new` : ''].filter(Boolean).join(' · ');
      if (fold.count.textContent !== words) fold.count.textContent = words;
      const description = total ? `${total} dossier${total === 1 ? '' : 's'}${fold.fresh ? `, ${fold.fresh} new` : ''}` : '';
      if (fold.toggle.getAttribute('aria-description') !== description) fold.toggle.setAttribute('aria-description', description);
      this.paintPaging(fold);
    }
    const hideView = this.folds.every(fold => fold.panel.hidden);
    if (this.view.trigger.hidden !== hideView) this.view.trigger.hidden = hideView;
    if (hideView) this.view.close();
    this.update(notify, beside);
    if (this.undoFocus) {
      const { id, from } = this.undoFocus;
      if (this.root.hidden || this.doc.activeElement !== from) this.undoFocus = null;
      else this.undoTarget(id)?.focus({ preventScroll: true });
    }
    if (lostFocus && (!this.doc.activeElement || this.doc.activeElement === this.doc.body)) {
      const fallback = this.pickedTag ? this.tagPanel?.querySelector('.tag-switch[aria-pressed=true]') ??
        this.root.parentElement?.querySelector('.rail-tag-clear') : this.folds.find(f => !f.toggle.hidden)?.toggle ??
        (this.trash?.visible ? this.trash.summary : null);
      (this.folds.find(f => !f.panel.hidden && f.list.length)?.row.querySelector('.shelf-dossier') ?? fallback)?.focus({ preventScroll: true });
    }
    this.showView();
    if (this.root.style.minHeight && this.root.offsetHeight > parseFloat(this.root.style.minHeight))
      this.root.style.removeProperty('min-height');
  }
  // Undo can move a row back before the exact count reveals Archived.
  // Wait for the destination without undoing a later choice of focus.
  undoTarget(id) {
    const { row, panel, toggle, dirty, request } = this.archived;
    const replica = this.replicas.get(id);
    const target = toggle.hidden ? null : panel.hidden ? toggle :
      replica && row.contains(replica) ? replica :
      dirty || request || this.summaryRequest || this.summaryDirty ? null : row.querySelector('.shelf-dossier') ?? toggle;
    this.undoFocus = target ? null : { id, from: this.doc.activeElement };
    return target;
  }
  // The shelf's two views (1055, Tony): Grid, the replicas as now, and List, one row each like the left rail's topics.
  // Split shelves default to List. Auto uses Grid up to 18 visible replicas.
  showView() {
    const mode = this.view.mode;
    const view = mode === 'auto' ? (this.list.length > AUTO_LIST ? 'list' : 'grid') : mode;
    if (this.root.dataset.view !== view) this.root.dataset.view = view;
    this.retarget();
  }
  make(id) {
    const doc = this.doc, item = element(doc, 'div', 'shelf-item'), replica = element(doc, 'button', 'shelf-dossier'); replica.type = 'button';
    item.setAttribute('role', 'listitem'); item.append(replica);
    if (this.moveToTrash) {
      const action = element(doc, 'button', 'shelf-menu', '⋯'); action.type = 'button';
      action.setAttribute('aria-haspopup', 'menu');
      action.onclick = () => this.menu(replica, null, action);
      item.append(action);
    }
    replica.dataset.id = id;
    const folder = element(doc, 'span', 'shelf-folder'); folder.setAttribute('aria-hidden', 'true');
    for (let index = 0; index < SHEETS; index += 1) {
      const sheet = element(doc, 'span', 'shelf-sheet');
      if (index === SHEETS - 1) for (let line = 0; line < 3; line += 1) sheet.append(element(doc, 'span', 'shelf-line'));
      folder.append(sheet);
    }
    const label = element(doc, 'span', 'shelf-label');
    const attribution = element(doc, 'span', 'shelf-attribution');
    attribution.hidden = true;
    const caption = element(doc, 'span', 'shelf-caption');
    caption.append(element(doc, 'span', 'shelf-title'));
    label.append(caption, attribution);
    const mark = glyph('dossier-closed', doc, 14);
    mark.classList.add('shelf-list-icon');
    replica.append(folder, mark, label, element(doc, 'span', 'shelf-new'), element(doc, 'span', 'shelf-size'));
    // One dossier per press: the second click of a double-click lands where the next replica has closed up, and
    // brings nothing back.
    replica.onclick = event => {
      if (event.detail > 1) return;
      const stack = this.stacks.get(id);
      if (stack) this.restore(stack, replica.querySelector('.shelf-title').textContent);
    };
    return replica;
  }
  // A replica takes the look of its original: its folder's colour, its first
  // card's colour and edge, one sheet behind for each further message (to three).
  look(stack, section, starred, projected) {
    const title = section?.querySelector('.stack-name')?.textContent?.trim() || projected?.name || (stack.head.body ?? '').split('\n')[0].slice(0, 80) || 'Dossier';
    const card = section?.querySelector('.message-card'), view = this.doc.defaultView;
    const style = (node, name) => node && view ? view.getComputedStyle(node).getPropertyValue(name).trim() : '';
    const position = positionOf(stack);
    const acts = stack.head.acts;
    const placed = projected ?? ((position?.aside_revision ?? -1) >= (acts?.aside_revision ?? -1) ? position : acts);
    const by = placed?.archived_by;
    const done = Boolean(placed?.aside_done);
    const attribution = by ? `${done ? 'Done' : 'Archived'} by ${this.nameOf(by) || by}` : '';
    return { title, starred, attribution, done, count: projected?.count ?? 1 + stack.replies.length,
      fresh: projected?.unread ?? [stack.head, ...stack.replies].filter(this.unread).length,
      colours: [['--replica-card', style(card, 'background-color')], ['--replica-edge', style(card, 'border-top-color')],
        ['--replica-folder', style(section, '--stack-folder')], ['--stack-star', style(section, '--stack-star')]] };
  }
  dress(replica, { title, starred, attribution, done, count, fresh, colours }) {
    replica.querySelector('.shelf-title').textContent = title;
    const by = replica.querySelector('.shelf-attribution');
    by.hidden = !attribution;
    by.textContent = attribution;
    replica.dataset.delegatedArchive = String(Boolean(attribution));
    replica.parentElement.querySelector('.shelf-menu')?.setAttribute('aria-label', 'Actions for ' + title);
    const replies = Math.max(0, count - 1), replyWords = replies === 1 ? '1 reply' : `${replies} replies`;
    const size = replica.querySelector('.shelf-size');
    if (size) {
      size.textContent = replies ? String(replies) : '';
      if (replies) size.setAttribute('aria-label', replyWords);
      else size.removeAttribute('aria-label');
    }
    const mark = replica.querySelector('.shelf-new'); mark.hidden = !fresh; mark.textContent = fresh ? `${fresh} new` : '';
    const words = `${replyWords}${fresh ? `, ${fresh} new` : ''}${attribution ? `, ${attribution}` : ''}`;
    replica.setAttribute('aria-label', `${done ? 'Done, ' : ''}${title}${starred ? ', starred' : ''}, ${words}`);
    replica.dataset.archiveStarred = String(Boolean(starred));
    replica.dataset.sheets = String(Math.min(count, SHEETS));
    replica.dataset.folder = String(count > 1);
    for (const [property, value] of colours) if (value && replica.style.getPropertyValue(property) !== value) replica.style.setProperty(property, value);
  }
  menu(replica, at, anchor = replica) {
    const id = replica.dataset.id, stack = this.stacks.get(id); if (!stack) return;
    const win = this.doc.defaultView;
    const title = replica.querySelector('.shelf-title').textContent;
    const reply = this.replyItem?.(stack, anchor);
    const items = [
      ...(reply ? [reply] : []),
      { label: 'Bring back', glyph: 'back', act: () => this.restore(stack, title) },
    ];
    if (this.markDone && !positionOf(stack)?.aside_done) {
      const focusRow = () => this.undoTarget(id);
      items.push(markDoneMenuItem(() => this.markDone(stack, title, focusRow)));
    }
    const tags = this.tagArchived?.(id, replica);
    if (tags) items.push(tags);
    const filing = this.filingItem?.(stack.head, anchor, title);
    if (filing) items.push(filing);
    if (this.moveToTrash) items.push({ label: 'Move to trash', glyph: 'trash', act: () => this.moveToTrash(stack, title) });
    const menu = openMessageMenu({ anchor, at, items, label: 'Archived dossier', sheet: true, doc: this.doc, win });
    if (!menu?.root) return;
    // It goes away with any other action, as a menu on the Mac does (1027): a pointer press outside it closes it
    // already; so does a wheel or trackpad swipe anywhere else (swiping a dossier away, scrolling the feed), the
    // window losing focus, and the shelf redrawing under it.
    const close = menu.close.bind(menu), wheel = event => { if (!menu.root.contains(event.target)) menu.close(false); };
    const blur = () => menu.close(false);
    this.menuOn = replica;
    menu.close = restore => { this.doc.removeEventListener('wheel', wheel, true); win?.removeEventListener('blur', blur); if (this.closeMenu === menu.close) { this.closeMenu = null; this.menuOn = null; } close(restore); };
    this.doc.addEventListener('wheel', wheel, { capture: true, passive: true }); win?.addEventListener('blur', blur);
    this.closeMenu = menu.close;
  }
  // When folded the replicas have no layout. Archive and its Undo
  // use the tray without changing the reader's fold preference.
  archiveTarget(id) {
    const replica = this.replicas.get(id);
    if (!replica) return null;
    const fold = replica.parentElement.parentElement === this.done.row ? this.done : this.archived;
    return fold.panel.hidden ? fold.toggle : replica;
  }
  replicaRect(id) { return box(this.archiveTarget(id)); }
  // A flight ended early: its copy gone now, not when the cancelled animation settles.
  land(id) {
    this.returnFlights.get(id)?.();
    const flying = this.flights.get(id);
    if (!flying) return;
    this.flights.delete(id);
    if (flying.frame != null) this.doc.defaultView.cancelAnimationFrame(flying.frame);
    flying.flight?.cancel();
    flying.ghost.remove();
    flying.replica?.classList.remove('shelf-landing');
    flying.arrived?.(false);
  }
  cancelFlights() {
    for (const id of this.returnFlights.keys()) this.land(id);
    for (const id of this.flights.keys()) this.land(id);
  }
  visibleReplica(replica) {
    if (!replica || !this.beside()) return null;
    const rail = replica.closest?.('.open-dossiers-popup') ?? this.root.parentElement ?? this.doc.getElementById('things');
    const at = box(replica), view = this.doc.defaultView;
    if (!at?.height || !at.width) return null;
    const list = replica.closest?.('.open-dossiers-list');
    for (const panel of list ? [rail, list] : [rail]) {
      const frame = box(panel);
      if (!frame) return null;
      const left = frame.left + panel.clientLeft, top = frame.top + panel.clientTop;
      if (at.left < Math.max(left, 0) - 1 || at.right > Math.min(left + panel.clientWidth, view.innerWidth) + 1 ||
          at.top < Math.max(top, 0) - 1 || at.bottom > Math.min(top + panel.clientHeight, view.innerHeight) + 1) return null;
    }
    return at;
  }
  dockDestination(destination, viewport = false) {
    const view = this.doc.defaultView;
    if (!destination || !view || destination.closest('[inert]') ||
        view.getComputedStyle(destination).visibility !== 'visible') return null;
    if (!viewport && destination.id !== 'things-open') return this.visibleReplica(destination);
    if (!viewport && !view.matchMedia('(max-width: 760px)').matches) return null;
    const at = box(destination);
    return at?.width && at.height && at.left >= 0 && at.right <= view.innerWidth &&
      at.top >= 0 && at.bottom <= view.innerHeight ? at : null;
  }
  corner() {
    const view = this.doc.defaultView;
    return { left: view.innerWidth - 72, top: view.innerHeight - 56, width: 56, height: 40 };
  }
  // A dossier archived while another still flies goes first, and the replicas move along: each flight still in the
  // air turns toward where its replica stands now (one bound for the window's corner keeps its course).
  retarget() {
    for (const [id, flying] of this.flights) {
      if (flying.fixed) continue;
      const at = flying.dock ? flying.dock() && this.dockDestination(flying.replica, flying.viewport) : this.visibleReplica(flying.replica);
      if (flying.dock && !at) { this.land(id); continue; }
      if (Boolean(at) !== flying.shown) {
        flying.shown = Boolean(at);
        flying.replica.classList.toggle('shelf-landing', flying.shown);
      }
      flying.flight.effect?.setKeyframes?.(path(flying.rect, at ?? this.corner(), flying.tabShift));
    }
  }
  // The dossier as it sits in the feed, before it moves: where, and a copy to fly.
  // Taken before the arrange that draws the replica, so it asks whether the rail stands beside the page, not whether the
  // shelf is drawn yet: the first archive into an empty shelf flies too (fly checks the replica after the arrange).
  departing(section, { dock = false, viewport = false } = {}) {
    const rect = box(section);
    if (!rect?.height) return null;
    if (dock) {
      const view = this.doc.defaultView;
      if (!view || view.matchMedia?.('(prefers-reduced-motion: reduce)').matches ||
          !rect.width || rect.bottom <= 0 || rect.top >= view.innerHeight) return null;
      if (viewport) {
        const visual = view.visualViewport;
        const viewTop = visual?.offsetTop ?? 0, viewLeft = visual?.offsetLeft ?? 0;
        const style = view.getComputedStyle(this.doc.documentElement);
        const top = Math.max(viewTop + scrollPadding(style, 'Top'), rect.top);
        const bottom = Math.min(viewTop + (visual?.height ?? view.innerHeight), rect.bottom);
        const left = Math.max(viewLeft, rect.left), right = Math.min(viewLeft + (visual?.width ?? view.innerWidth), rect.right);
        if (bottom <= top || right <= left) return null;
        if (top !== rect.top || bottom !== rect.bottom || left !== rect.left || right !== rect.right) {
          // Keep the visible cards at their original offsets without asking
          // the compositor to lay out every reply above and below them.
          const ghost = element(this.doc, 'div', 'shelf-viewport-ghost'), content = copyDossierViewport(section, top, bottom);
          ghost.style.contain = 'layout paint';
          Object.assign(content.style, { position: 'absolute', left: `${rect.left - left}px`, top: `${rect.top - top}px`,
            width: `${rect.width}px`, height: `${rect.height}px`, margin: '0' });
          ghost.append(content);
          return { rect: { left, top, width: right - left, height: bottom - top }, ghost, content };
        }
      }
    } else if (!this.beside()) return null;
    return { rect, ghost: copyOf(section) };
  }
  // The flight back, quicker than the one down: the dossier, in its place in
  // the feed again, grows out of where its replica sat.
  back(from, section, { scroll = true } = {}) {
    const view = this.doc.defaultView;
    // Where the page cannot animate (reduced motion, or no Web Animations), it is simply back.
    if (!view || view.matchMedia?.('(prefers-reduced-motion: reduce)').matches || typeof section.animate !== 'function' || !box(section)) return;
    const id = section.dataset.dossier ?? section.dataset.stack;
    this.returnFlights.get(id)?.();
    if (scroll) section.scrollIntoView({ block: 'nearest' });
    const rect = box(section); if (!rect?.height || !rect.width) return;
    const ghost = copyOf(section);
    Object.assign(ghost.style, { position: 'fixed', left: `${rect.left}px`, top: `${rect.top}px`, width: `${rect.width}px`,
      height: `${rect.height}px`, margin: '0', zIndex: '2000', pointerEvents: 'none', transformOrigin: '0 0', overflow: 'hidden' });
    ghost.classList.add('shelf-ghost'); ghost.setAttribute('aria-hidden', 'true'); ghost.inert = true;
    // Unseen while its copy grows, but still the focus's place: hidden by opacity, not visibility, which drops focus.
    this.doc.body.append(ghost); section.style.opacity = '0';
    const dx = from.left - rect.left, dy = from.top - rect.top, sx = from.width / rect.width, sy = from.height / rect.height;
    const flight = ghost.animate([
      { transform: `translate(${dx}px,${dy}px) scale(${sx},${sy})`, opacity: 0.35, borderRadius: '24px' },
      { transform: `translate(${dx * 0.18}px,${dy * 0.35}px) scale(${0.62 + sx * 0.2},${0.62 + sy * 0.2})`, opacity: 0.95, offset: 0.65 },
      { transform: 'translate(0,0) scale(1,1)', opacity: 1, borderRadius: '10px' },
    ], { duration: 300, easing: 'cubic-bezier(.2,.7,.3,1)', fill: 'forwards' });
    const clear = () => {
      if (this.returnFlights.get(id) !== cancel) return;
      this.returnFlights.delete(id);
      ghost.remove();
      section.style.opacity = '';
    };
    const cancel = () => { flight.cancel(); clear(); };
    this.returnFlights.set(id, cancel);
    flight.finished.then(clear, clear);
    return cancel;
  }
  // The flight: a copy of the dossier as it sat in the feed shrinks along a
  // short arc into its replica (or the lower right corner should the replica
  // still be out of the window), and the replica settles in as it lands.
  fly(departure, id, railRow = null, arrived = null, { dock = null, viewport = false, allowCorner = false } = {}) {
    const view = this.doc.defaultView;
    if (!view) return false;
    const replica = dock ? railRow : railRow ?? this.archiveTarget(id);
    const reduced = view.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    let at;
    if (dock) {
      at = dock() && this.dockDestination(replica, viewport);
      if (!at && !departure?.swipe) return false;
      if (at && reduced && typeof replica.animate === 'function') flashKeptRow(replica);
    } else {
      // Explicit Archive also flies on a phone, where the shelf is tucked
      // away. Use the same corner as an offscreen replica.
      const phone = allowCorner && view.matchMedia?.('(max-width: 760px)').matches;
      if (reduced || !phone && (!this.beside() || !railRow && !this.drawn || !box(replica))) return false;
      at = this.visibleReplica(replica);
    }
    if (reduced || typeof departure?.ghost?.animate !== 'function') return false;
    const { rect, ghost, tabShift } = departure;
    this.land(id);
    const end = at ?? this.corner();
    if (at) replica.classList.add('shelf-landing');
    Object.assign(ghost.style, { position: 'fixed', left: `${rect.left}px`, top: `${rect.top}px`, width: `${rect.width}px`,
      height: `${rect.height}px`, margin: '0', zIndex: '2000', pointerEvents: 'none', transformOrigin: '0 0',
      overflow: tabShift ? 'visible' : 'hidden' });
    ghost.classList.add('shelf-ghost'); ghost.setAttribute('aria-hidden', 'true'); ghost.inert = true;
    this.doc.body.append(ghost);
    // Single Dossier swipes and explicit Archive use the target at lift.
    // Recomputing on scroll or resize forces layout and jumps the copy.
    const fixed = Boolean(departure.swipe || allowCorner);
    const frames = path(rect, end, tabShift);
    if (fixed) {
      for (const frame of frames) delete frame.borderRadius;
      ghost.style.contain = 'layout paint';
      ghost.style.willChange = 'transform, opacity';
    }
    const flying = { rect, ghost, replica, tabShift, shown: Boolean(at), arrived, dock, viewport, fixed };
    this.flights.set(id, flying);
    const finish = () => {
      if (this.flights.get(id) !== flying) return;
      this.flights.delete(id);
      ghost.remove();
      if (flying.shown && replica.isConnected) {
        replica.classList.remove('shelf-landing');
        if (!dock || dock() && this.dockDestination(replica, viewport))
          replica.animate([{ transform: 'scale(.6)', opacity: .4 }, { transform: 'scale(1.08)', opacity: 1, offset: .6 }, { transform: 'scale(1)', opacity: 1 }],
            { duration: 220, easing: 'ease-out' });
      }
      arrived?.(true);
    };
    const start = () => {
      if (this.flights.get(id) !== flying) return;
      flying.flight = ghost.animate(frames, { duration: 440, easing: 'cubic-bezier(.45,0,.25,1)', fill: 'forwards' });
      flying.flight.finished.then(finish, () => { if (this.flights.get(id) === flying) this.land(id); });
    };
    if (departure.swipe) {
      // Let the browser paint the copy at its release position first. The
      // lift and its layout must not steal the first frame of the curve.
      flying.frame = view.requestAnimationFrame(() => {
        flying.frame = null;
        view.setTimeout(start, 0);
      });
    } else start();
    return true;
  }
}
