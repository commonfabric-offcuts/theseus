// The archive shelf: the dossiers a reader
// archived in this topic sit at the foot of the right rail as small replicas
// of themselves, each with its title. The feed never shows them: a click
// brings one back, and a right-click or the menu key offers Bring back as a
// menu. Archiving flies
// the dossier down into the shelf, the lower right corner where the rail is
// not drawn.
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

export class ArchiveShelf {
  // restore brings a dossier back; undo is the feed's one-key undo; changed says the shelf began or stopped being
  // drawn (the rail moved beside the page or away), outside any redraw of the feed.
  constructor({ doc, restore, undo = () => {}, changed = () => {}, unread = () => false, read = null, readTrash = null, readTrashCounts = null,
    readTags = null, tagArchived = null, tagSwitches = null, tagFailed = () => {}, nameOf = id => id, filingItem = null,
    allows = () => true, afterRead = () => {}, moveToTrash = null, trashAction = null, markDone = null, replyItem = null }) {
    this.moveToTrash = moveToTrash;
    this.markDone = markDone;
    this.replyItem = replyItem;
    this.tagArchived = tagArchived;
    this.filingItem = filingItem;
    this.nameOf = nameOf;
    this.pickedTag = tagSwitches?.picked() ?? null;
    this.learnTagCount = tagSwitches?.learnCount;
    this.doc = doc; this.restore = restore; this.undo = undo; this.changed = changed; this.unread = unread;
    this.read = read; this.allows = allows; this.afterRead = afterRead; this.projected = new Map(); this.given = [];
    this.suppress = new Set(); this.cursor = null; this.remaining = null; this.epoch = 0;
    this.archiveReady = !read;
    this.replicas = new Map(); this.stacks = new Map(); this.flights = new Map();
    this.returnFlights = new Map();
    // The dossiers archived on this page, the latest last: they go first on the shelf. Any other keeps Core's order.
    this.here = []; this.drawn = false; this.list = [];
    this.root = element(doc, 'section', 'archive-shelf'); this.root.id = 'archive-shelf';
    this.root.setAttribute('aria-label', 'Archived dossiers and Trash'); this.root.hidden = true;
    const head = this.head = element(doc, 'div', 'archive-shelf-head ol-footer-glyphs');
    this.panel = element(doc, 'div', 'archive-panel');
    this.panel.id = 'archive-panel';
    const fold = shelfFold(doc, 'Archived', 'archive', this.panel, open => {
      this.view.trigger.hidden = !open;
      if (!open) { this.view.close(); this.closeMenu?.(false); }
      this.retarget();
    });
    this.toggle = fold.button;
    this.count = fold.count;
    head.append(this.toggle);
    this.row = element(doc, 'div', 'archive-shelf-row'); this.row.setAttribute('role', 'list');
    this.more = element(doc, 'button', 'archive-shelf-more', 'Show more'); this.more.hidden = true;
    this.more.type = 'button'; this.more.onclick = () => this.readPage(Boolean(this.pageError));
    this.more.setAttribute('aria-label', 'Load more archived dossiers');
    this.notice = element(doc, 'span', 'archive-shelf-notice');
    this.notice.setAttribute('role', 'status');
    this.panel.append(this.row, this.more, this.notice);
    this.root.append(head, this.panel);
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
      this.trash = new ArchiveTrash({ doc, read: readTrash, readCounts: readTrashCounts, afterRead, act: trashAction });
      head.append(this.trash.summary);
      this.root.append(this.trash.root);
    }
    this.view = archivedView(doc, head, () => this.showView());
    this.view.trigger.hidden = this.panel.hidden;
    this.viewButtons = this.view.buttons;
    const replicaOf = target => target.closest?.('.shelf-dossier') ?? null;
    this.cancelDoor = menuDoor(this.row, replicaOf, (replica, at) => this.menu(replica, at),
      { touchHold: event => phoneRailSelection(replicaOf(event.target)), clearSecondarySelection: true });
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
    this.cancelDoor(); this.view.close();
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
    this.epoch++;
    this.started = false; this.refreshPending = false; this.pageError = false;
    this.archiveReady = !this.read;
    this.trash?.invalidate();
    this.tags?.learn(null);
    this.projected.clear(); this.cursor = null; this.remaining = null;
    this.paint([], new Set(), true);
  }
  tagChanged(tag) {
    if (tag?.key === this.pickedTag?.key) return;
    this.pickedTag = tag;
    this.epoch++;
    this.readRequest = null;
    this.pending = false;
    this.pageError = false;
    this.archiveReady = !this.read;
    this.projected.clear();
    this.cursor = null;
    this.remaining = null;
    this.refreshPending = true;
    this.tags?.paint?.();
    this.paint(this.given, this.suppress, true);
  }
  removed(id, removal) {
    this.trash?.learnRemoval(id, removal);
    this.epoch++;
    this.projected.delete(id);
    this.remaining = null;
    this.paint(this.given.filter(each => dossierOf(each.stack) !== id), this.suppress, true);
    this.refresh();
  }
  trashChanged({ message_id, trashed }) {
    if (trashed && this.projected.delete(message_id)) this.remaining = null;
    this.refresh();
    this.trash?.reload();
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
    const hasRows = !this.unavailable && Boolean(this.list.length || this.cursor || this.pageError);
    const drawn = hasRows && beside, was = this.drawn;
    const panel = this.inPanel();
    const visible = !this.unavailable && (beside || panel);
    // Even two empty lists have controls. Filtering by tag still hides Trash.
    this.drawn = drawn;
    this.root.hidden = !(visible && (hasRows || this.pickedTag || this.archiveReady && this.trash));
    if (this.root.hidden) {
      this.view.close();
      this.root.style.removeProperty('min-height');
    }
    if (this.tagPanel) {
      this.tagPanel.hidden = !(visible && this.tags.hasRows);
      this.tags.show(visible);
    }
    this.trash?.show(!this.root.hidden && !this.pickedTag);
    if (drawn) this.doc.body.dataset.archiveShelf = 'on'; else delete this.doc.body.dataset.archiveShelf;
    if (notify && drawn !== was) this.changed(drawn);
    if (this.read && !this.unavailable && (beside || panel)) {
      if (!this.started) { this.started = true; this.refreshPending = true; }
      if (this.refreshPending) this.refresh();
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
  setDossierCount(total, paint = true) {
    if (total == null || this.dossierCount === total) return;
    this.dossierCount = total;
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
    this.refreshPending = true;
    if (!this.pending && (this.beside() || this.inPanel())) queueMicrotask(() => {
      if (this.refreshPending && (this.beside() || this.inPanel())) this.readPage(true);
    });
  }
  async readPage(reset) {
    if (!this.read || this.gone || this.pending || this.unavailable) return;
    if (!reset && !this.cursor) return;
    const focusMore = !reset && this.doc.activeElement === this.more;
    let firstAdded = null;
    const epoch = this.epoch;
    const request = this.readRequest = Symbol(), tag = this.pickedTag;
    this.refreshPending = false;
    this.pending = true; this.pageError = false;
    this.paintPaging();
    try {
      const answer = await this.read(reset ? null : this.cursor, tag);
      await this.afterRead();
      if (this.gone || this.refreshPending || epoch !== this.epoch) return;
      if (reset) {
        this.projected.clear();
        this.archiveReady = true;
        this.tags?.learn(answer.tag_folds);
        if (tag && answer.tag_folds?.selected_count) this.learnTagCount?.(answer.tag_folds.selected_count);
        const total = answer.tag_folds?.total;
        const count = Number.isSafeInteger(total) && total >= 0 ? String(total) : '';
        if (this.tagCount && this.tagCount.textContent !== count) this.tagCount.textContent = count;
      }
      for (const item of answer.items) {
        if (!this.projected.has(item.message_id)) firstAdded ??= item.message_id;
        this.projected.set(item.message_id, archivedRow(item, answer.topic_id));
      }
      this.cursor = answer.next_cursor;
      this.remaining = answer.remaining;
    } catch (error) {
      await this.afterRead();
      if (this.gone || this.refreshPending || epoch !== this.epoch) return;
      this.projected.clear(); this.cursor = null; this.remaining = null;
      if (reset && !tag) this.tags?.learn(null);
      this.archiveReady = true;
      if (!tag && error?.details?.error?.code === 'UNKNOWN_VIEW') this.read = null;
      else this.pageError = true;
    } finally {
      if (this.readRequest === request) {
        this.pending = false;
        if (!this.gone) {
          this.paint(this.given, this.suppress, true);
          if (epoch === this.epoch && focusMore &&
              (this.doc.activeElement === this.more || this.doc.activeElement === this.doc.body)) {
            (this.replicas.get(firstAdded) ?? this.more).focus({ preventScroll: true });
          }
        }
      }
    }
  }
  paintPaging() {
    const hideMore = !(this.cursor || this.pageError);
    if (this.more.hidden !== hideMore) this.more.hidden = hideMore;
    this.more.disabled = this.pending === true;
    const count = this.list.every(({ stack }) => this.projected.has(dossierOf(stack))) ? this.remaining : null;
    const more = this.pageError ? 'Retry archives' : count == null ? 'Show more' : `Show ${count} more`;
    if (this.more.textContent !== more) this.more.textContent = more;
    this.more.setAttribute('aria-label', this.pageError ? 'Retry loading archived dossiers'
      : count == null ? 'Show more archived dossiers' : `Show ${count} more archived dossiers`);
    const notice = this.pending ? 'Loading archives…' : this.pageError ? 'Could not load archived dossiers.'
      : this.pickedTag && this.archiveReady && !this.list.length && !this.cursor ? noTagMatches(this.pickedTag) : '';
    if (this.notice.textContent !== notice) this.notice.textContent = notice;
  }
  paint(given, suppress = new Set(), notify = false) {
    if (this.gone) return;
    if (this.unavailable) given = [];
    this.given = given; this.suppress = suppress;
    if (this.pickedTag) given = [];
    this.place();
    if (this.projected.size) {
      const current = new Set(given.map(each => dossierOf(each.stack)));
      const extra = [...this.projected].filter(([id, entry]) => !suppress.has(id) && !current.has(id) && this.allows(entry.projected))
        .map(([, entry]) => entry);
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
    list.forEach(({ stack }, index) => {
      live.add(stack.id); this.stacks.set(stack.id, stack);
      let replica = this.replicas.get(stack.id);
      if (!replica) { replica = this.make(stack.id); this.replicas.set(stack.id, replica); }
      this.dress(replica, looks[index]);
      // Moved only when out of order: moving a replica would drop the focus it holds.
      const item = replica.parentElement, at = this.row.children[index] ?? null;
      if (at !== item) this.row.insertBefore(item, at);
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
    if (lostFocus && (!this.doc.activeElement || this.doc.activeElement === this.doc.body)) {
      const fallback = this.pickedTag ? this.tagPanel?.querySelector('.tag-switch[aria-pressed=true]') ??
        this.root.parentElement?.querySelector('.rail-tag-clear') : this.toggle;
      (this.row.querySelector('.shelf-dossier') ?? fallback)?.focus({ preventScroll: true });
    }
    this.list = list; this.paintPaging(); this.update(notify, beside);
    const fresh = looks.reduce((sum, look) => sum + look.fresh, 0);
    const total = (this.pickedTag ? null : this.dossierCount) ?? (!this.read ? list.length : this.remaining === null ? null :
      [...this.projected.keys()].filter(id => !suppress.has(id)).length + this.remaining);
    const words = [total == null ? '' : String(total), fresh ? `${fresh} new` : ''].filter(Boolean).join(' · ');
    if (this.count.textContent !== words) this.count.textContent = words;
    this.showView();
  }
  // The shelf's two views (1055, Tony): Grid, the replicas as now, and List, one row each like the left rail's topics.
  // Auto, the default, is Grid until the shelf holds more than 18, then List. The choice is the viewer's own.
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
    const done = element(doc, 'span', 'shelf-done', '✓ Done');
    done.hidden = true;
    caption.append(done, element(doc, 'span', 'shelf-title'));
    label.append(caption, attribution);
    replica.append(folder, label, element(doc, 'span', 'shelf-new'), element(doc, 'span', 'shelf-size'));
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
    const attribution = by ? `Archived by ${this.nameOf(by) || by}` : '';
    return { title, starred, attribution, done: Boolean(placed?.aside_done), count: projected?.count ?? 1 + stack.replies.length,
      fresh: projected?.unread ?? [stack.head, ...stack.replies].filter(this.unread).length,
      colours: [['--replica-card', style(card, 'background-color')], ['--replica-edge', style(card, 'border-top-color')],
        ['--replica-folder', style(section, '--stack-folder')], ['--stack-star', style(section, '--stack-star')]] };
  }
  dress(replica, { title, starred, attribution, done, count, fresh, colours }) {
    replica.querySelector('.shelf-title').textContent = title;
    replica.querySelector('.shelf-done').hidden = !done;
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
      // A refresh can replace a loaded archive page with the first page.
      const focusRow = () => this.replicas.get(id) ?? this.row.querySelector('.shelf-dossier');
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
    return replica && this.panel.hidden ? this.toggle : replica;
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
