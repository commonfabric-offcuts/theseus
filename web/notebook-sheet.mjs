// A Notebook page in its own dialog, beside or over the feed (871 + 873).
// Its title, save confirmation and page controls stay fixed. Save recovery
// sits below the page's scroller. The page's writing
// is the full page's own (NotebookPage: the card gestures, the shared body,
// the saving and recovery); this only hosts it over the feed.
//
// The page shown keeps its NotebookPage while the person stays on this page
// of Theseus, so ✕, Escape or a press outside closes the sheet with an
// unfinished card still open, the card picked and the place in the cards as
// they were, and puts the feed back where it was read, the focus on what
// opened the page. Opening another page replaces it: its writing goes on to
// Core and it lets go, and a card box it had open opens again with it.
//
// Opening a page reads it, as the Reader did, and what changed since the
// revision the person last read shows above its cards; a revision that
// reaches it while it shows is read as it comes.
//
// A card's speech bubble with a reply stack sets the sheet aside and opens the
// stack in the Reader; the Reader's header then says "← <page>", and closing
// the Reader brings the page back as it was. A stack in another topic opens
// there, and its way back goes back to this page of Theseus, the feed where it
// was and the page over it with its card box open. One sheet, never a pile.
import { paintChanges } from './page-changes.mjs';
import { glyph } from './glyphs.mjs';
import { timeNode } from './times.mjs';
import { DeckPage } from './deck-page.mjs';
import { panes } from './panes.mjs';
import { departing, railRowFor, land, rowRect, openFrom } from './paper-flight.mjs';
import { notebookSheetSwipe } from './notebook-sheet-swipe.mjs';
import { ActorStarChanges } from './freshness.mjs';

export async function readNotebookChanges(doc, source, since, readSource, live, node, say) {
  let earlier;
  try { earlier = await readSource({ ...source.source_ref, revision: since }); }
  catch (error) { say(`What changed since revision ${since} could not be read. ${error.message}`); return; }
  if (!live()) return;
  const changes = node('details', 'source-changes'); changes.open = false;
  const shown = node('div', 'notebook-sheet-changes-body');
  changes.append(node('summary', '', `What changed since you read revision ${since}`), shown);
  paintChanges(shown, earlier.body ?? '', source.body ?? '', doc);
  return changes;
}

const RETURN = 'notebook-return';
// The card box a page had open when it was let go (another page, a move, a reload), opened again with it.
const WRITING = 'notebook-writing:';
const DOCKED = 'notebook-docked';
const MOVING_KEYS = ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'PageUp', 'PageDown', 'Home', 'End', ' '];
const here = () => globalThis.location.pathname + globalThis.location.search;
const take = key => {
  try { const value = JSON.parse(globalThis.sessionStorage.getItem(key)); globalThis.sessionStorage.removeItem(key); return value; }
  catch { return null; }
};
const keep = (key, value) => { try { globalThis.sessionStorage.setItem(key, JSON.stringify(value)); } catch {} };
// Whether this tab is on its way to or back from a card's reply stack, so a page of Theseus starting up resumes it.
export const returning = () => { try { return Boolean(globalThis.sessionStorage.getItem(RETURN)); } catch { return false; } };

// Read-only layout for an unopened page; no sheet, editor or listener is created.
export function notebookDockWanted() {
  try { const kept = JSON.parse(globalThis.sessionStorage.getItem(DOCKED)); if (typeof kept === 'boolean') return kept; } catch {}
  return true;
}
const mayWriteCards = (sheet, page) => sheet.current === page && sheet.showing && page.mode === 'cards' &&
  Boolean(page.writing?.base) && !page.readOnly && !page.writing.readOnly && !page.writing.reading &&
  !page.writing.deleted && !page.writing.closed && !page.writing.actionPending && !page.writing.actionRunning;

export function notebookSheetMenuItems(sheet, position, page = null) {
  if(position!=='afterImage'||!page)return [];
  return [{key:'fullpage',label:'Open page ›',glyph:'openpage',act:()=>{
    if(sheet.current===page)sheet.goBack(sheet.fullHref(page.item,page.mode));
  }}];
}

export class NotebookSheet {
  // make(id, host, header, suffix, revisionShown): a NotebookPage drawing into host, calling revisionShown after each
  // change to its writing.
  // fullHref(id, mode): the page's full-page address. openStack(topicId, messageId): opens a stack's
  // first message, true when in this page's Reader, false when its topic's page loads instead.
  // goBack(address): opens the page of Theseus at that address again. reads(): the PageReads that
  // records a read and answers the revision read before, or null. source(ref): a page at a revision.
  constructor({ make, fullHref, openStack, goBack, popOut, closeDeleted, read,
    reads = () => null, source = null, feed = null, dockable = Boolean(feed), doc = globalThis.document,
    bootstrap = null, externalStarChanges = () => false, inlineHost = null, dockInline = null, inlineDetached = null, onClose = null }) {
    Object.assign(this, { make, fullHref, openStack, goBack, popOut, closeDeleted, read, reads, source, feed, dockable, doc, bootstrap, externalStarChanges, inlineHost });
    this.inlineDetached = inlineDetached;
    this.onClose = onClose;
    this.listening = new AbortController();
    this.actorStars = bootstrap && read ? new ActorStarChanges({ bootstrap, read: (name, args) => this.read(name, args), current: () => !this.listening.signal.aborted }) : null;
    this.docked = false; this.dockWanted = notebookDockWanted();
    this.wide = globalThis.matchMedia?.('(min-width: 1280px)');
    this.resized = () => this.setDocked((this.beside || this.dockWanted) && this.canDock(), false);
    this.resized = inlineHost ? () => this.paintDock() : this.resized;
    this.wide?.addEventListener('change', this.resized);
    this.messageDialog = doc.getElementById('new-message-sheet');
    const titleId = inlineHost ? `notebook-sheet-title-${doc.defaultView.crypto.randomUUID()}` : 'notebook-sheet-title';
    this.dialog = inlineHost;
    if (!inlineHost) {
      this.dialog = doc.createElement('dialog'); this.dialog.id = 'notebook-sheet-dialog';
      this.dialog.className = 'notebook-sheet-dialog notebook-mode';
      this.dialog.setAttribute('aria-labelledby', titleId);
      doc.body.append(this.dialog);
    }
    this.reader = doc.getElementById('reader');
    // current: the page shown or last shown. leaving: pages let go whose writing is still on its way, by id.
    this.current = null; this.leaving = new Map(); this.showing = false; this.place = null; this.aside = null; this.serial = 0;
    this.boundPages = new WeakSet();
    const node = (tag, className, text) => { const n = doc.createElement(tag); if (className) n.className = className; if (text !== undefined) n.textContent = text; return n; };
    this.node = node;
    this.root = node('section', 'notebook-sheet'); this.root.hidden = true; this.root.setAttribute('aria-labelledby', titleId);
    this.head = node('div', 'notebook-sheet-head');
    this.title = node('h2', 'notebook-sheet-title'); this.title.id = titleId;
    this.status = node('div', 'notebook-sheet-status');
    this.heading = node('div', 'notebook-sheet-heading');
    this.saved = node('span', 'notebook-sheet-saved'); this.saved.setAttribute('role', 'status');
    this.saved.setAttribute('aria-live', 'polite');
    const control = (name, icon, act) => {
      const button = node('button', 'sheet-glyph'); button.type = 'button';
      button.setAttribute('aria-label', name); if (icon) button.append(glyph(icon, doc)); else button.textContent = '+'; button.onclick = act; return button;
    };
    this.renameButton = control('Rename', 'pencil', () => this.pageChoice('rename'));
    this.starButton = control('Star', 'star', () => this.pageChoice('star'));
    this.heading.append(this.title, this.saved, this.renameButton, this.starButton);
    this.newButton = control('New card (Return)', null, () => {
      const page = this.current; if (mayWriteCards(this, page)) page.start();
    });
    this.actions = node('div', 'notebook-sheet-actions');
    this.closer = node('button', 'sheet-glyph notebook-sheet-close', '✕'); this.closer.type = 'button';
    this.closer.setAttribute('aria-label', 'Close, keeping your writing');
    this.closer.onclick = () => this.close();
    this.dockButton = node('button', 'sheet-glyph notebook-sheet-dock'); this.dockButton.type = 'button';
    this.dockButton.append(glyph('layout', doc));
    this.dockButton.onclick = inlineHost ? () => dockInline?.(this.current) : () => this.setDocked(!this.docked);
    this.popButton = control('Pop out into a window', null, () => this.popOut?.(this.current));
    this.popButton.textContent = '⧉';
    this.popButton.classList.add('notebook-sheet-pop');
    this.popButton.addEventListener('mousedown', event => event.preventDefault());
    this.actions.append(this.newButton, this.dockButton, this.popButton, this.closer);
    this.closer.hidden = Boolean(inlineHost);
    this.head.append(this.heading, this.actions);
    this.body = node('div', 'notebook-sheet-pages');
    // Recovery takes space at the bottom so it cannot shift the page's top edge.
    this.body.append(this.status);
    this.root.append(this.head, this.body);
    this.paintDock();
    this.dialog.append(this.root);
    if (typeof ResizeObserver === 'function') {
      this.headingResize = new ResizeObserver(() => this.queueSaveTimeFit());
      this.headingResize.observe(this.heading);
      this.headingResize.observe(this.title);
      this.headingResize.observe(this.saved);
    }
    // A reload or a page that loads reopens the card box the page had open.
    globalThis.addEventListener('pagehide', () => { for (const page of this.pages()) this.keepWriting(page); }, { signal: this.listening.signal });
    if (inlineHost) return;
    this.pane = { host: this.dialog, active: () => this.showing && this.docked,
      focus: () => {
        if (!this.showing || !this.docked || !this.current) return false;
        this.focus(this.current, false);
        if (!this.dialog.contains(this.doc.activeElement)) this.current.more.focus({ preventScroll: true });
        return this.dialog.contains(this.doc.activeElement);
      } };
    panes.notebook = this.pane;
    this.dialog.addEventListener('cancel', event => { if (this.showing) { event.preventDefault(); this.close(); } });
    // The sheet is put away as it closes, not when the browser's close event comes: that comes with the browser's
    // next frame, later still on a slow machine, after a key may have moved the focus on from the opener or opened
    // the next page. The event still puts away a sheet the browser closed itself, and moves no focus.
    // New message owns a different dialog, so closing either never retires the other.
    this.dialog.addEventListener('close', () => { if (!this.dialog.open && this.showing) this.closed(); });
    // Only a press that starts and ends on the backdrop closes it, as every pop-up (on every page, the topic's
    // New message handler or not).
    let outside = false;
    this.dialog.addEventListener('pointerdown', event => { outside = this.showing && event.target === this.dialog; });
    this.dialog.addEventListener('click', event => { if (outside && event.target === this.dialog) this.close(); outside = false; });
    // The keys are the page's while it shows: an arrow, Page Up or Down, Home, End or Space the page did not use
    // moves nothing behind it. Listened for on the window, after the page's own keys (document) have had their turn.
    globalThis.addEventListener('keydown', event => {
      if (!this.showing || event.defaultPrevented) return;
      const modal = this.doc.querySelector?.('dialog:modal');
      if (modal && modal !== this.dialog) return;
      // Unused Escape closes as ✕ does; while docked, keys in the feed belong to the feed.
      if (event.key === 'Escape' && !event.isComposing && (!this.docked || this.dialog.contains(event.target))) {
        event.preventDefault(); this.close(); return;
      }
      if (!this.dialog.contains(event.target) || !MOVING_KEYS.includes(event.key)) return;
      if (event.target.closest?.('textarea, input, select, [contenteditable], button, a[href]') && event.key === ' ') return;
      if (event.target.closest?.('textarea, input, select, [contenteditable]')) return;
      event.preventDefault();
    }, { signal: this.listening.signal });
    // The Reader opened from a card's bubble: closing it, by any way, brings the page back.
    this.reader?.addEventListener('close', () => { if (this.aside) this.back(); });
  }
  pages() { return [...(this.current ? [this.current] : []), ...this.leaving.values()]; }
  applyActorStarBatch(starBatch) {
    if (!starBatch) return;
    const stars = starBatch.stars;
    for (const page of this.pages()) {
      if (stars === null || stars?.statusAll) {
        if (page.notePendingStarVersion) page.notePendingStarVersion(null);
        else page.starUnconfirmed = true;
      }
      if (stars?.has?.(page.item)) {
        const version = stars.get(page.item);
        if (page.notePendingStarVersion) page.notePendingStarVersion(version);
        else if (version > (page.writing?.pageState?.star_revision ?? 0)) {
          page.pendingStarVersion = Math.max(page.pendingStarVersion ?? 0, version);
        }
      }
    }
  }
  observeMemoryStars(stars) {
    if (stars === undefined) return Promise.resolve(true);
    const jobs = [];
    for (const page of this.pages()) {
      const visible = this.showing && this.current === page;
      if (stars === null || stars?.statusAll) {
        if (visible) jobs.push(page.observeStarVersion?.(null));
        else if (page.notePendingStarVersion) page.notePendingStarVersion(null);
        else page.starUnconfirmed = true;
      }
      if (stars?.has?.(page.item)) {
        const version = stars.get(page.item);
        if (visible) jobs.push(page.observeStarVersion?.(version));
        else if (page.notePendingStarVersion) page.notePendingStarVersion(version);
        else if (Number.isSafeInteger(version) && version > (page.writing?.pageState?.star_revision ?? 0)) {
          page.pendingStarVersion = Math.max(page.pendingStarVersion ?? 0, version);
        }
      }
    }
    return Promise.all(jobs).then(() => true);
  }
  canDock() { return Boolean(!this.fullScreen && this.dockable && this.wide?.matches); }
  paintDock() {
    this.dockButton.hidden = !this.canDock(); this.dockButton.setAttribute('aria-pressed', String(this.docked));
    this.popButton.hidden = !this.current || this.fullScreen || !this.popOut;
    const layout = 'Side by side';
    this.dockButton.setAttribute('aria-label', layout);
    this.dialog.classList.toggle('notebook-docked', this.docked);
    if (!this.inlineHost) this.doc.body.classList.toggle('notebook-docked', this.docked);
    this.queueSaveTimeFit();
  }
  setDocked(wanted, remember = true) {
    if (remember) { this.beside = false; this.dockWanted = Boolean(wanted); keep(DOCKED, this.dockWanted); }
    const next = Boolean(this.showing && wanted && this.canDock());
    if (next !== this.docked) {
      this.swipe?.reset();
      const focused = this.doc.activeElement;
      // Reading while docked may move the feed. The new modal freezes that
      // current place, so its eventual close never jumps to the old opener.
      if (this.docked && this.place) Object.assign(this.place, { x: globalThis.scrollX, y: globalThis.scrollY });
      this.docked = next;
      // Reopen the same dialog immediately: delayed close events see it open
      // and cannot retire its NotebookPage or move focus to the opener.
      if (this.dialog.open) this.dialog.close();
      this.paintDock();
      if (this.docked) this.dialog.show(); else this.dialog.showModal();
      if (focused?.isConnected && this.dialog.contains(focused)) focused.focus({ preventScroll: true });
    } else this.paintDock();
  }
  async openInFeed(topicId, messageId) {
    if (!this.docked || !this.feed) return;
    if (topicId !== this.feed.topicId) return this.setAside(topicId, messageId, true);
    try { await this.feed.open(topicId, messageId); }
    catch (error) { this.current?.say?.(`The dossier could not be opened. ${error.message}`, 'attention'); }
  }
  // Whether a box between the target and the sheet would scroll that way, so the wheel is its own.
  scrolls(target, dx, dy) {
    if (!this.dialog.contains(target)) return false;
    for (let at = target; at && at !== this.dialog; at = at.parentElement) {
      const style = globalThis.getComputedStyle(at), field = at.matches('textarea');
      const y = dy && (field || /auto|scroll/.test(style.overflowY)) && (dy < 0 ? at.scrollTop > 0 : at.scrollTop + at.clientHeight < at.scrollHeight - 1);
      const x = dx && (field || /auto|scroll/.test(style.overflowX)) && (dx < 0 ? at.scrollLeft > 0 : at.scrollLeft + at.clientWidth < at.scrollWidth - 1);
      if (y || x) return true;
    }
    return false;
  }
  // Unsaved writing on this device that a load would leave behind (the page's guard).
  holds() {
    return this.pages().some(page => Boolean(page.hasPendingRename || page.writing?.journalPending || page.writing?.journalError));
  }
  async keepRenames() {
    const page = this.current;
    if (page?.hasPendingRename && !await page.endRename(true, { focus: false }))
      throw Error('Keep this page open until the Notebook title is safely saved.');
  }
  // A new commit: the page showing is read again; a page closed or let go is not, but writing of its own that
  // Core has not confirmed still goes (a save that went unanswered goes again once the feed is back).
  async followed(page) {
    // The initial read may precede this commit even while the first draw is
    // still opening. Let the open finish, then catch up the visible page.
    if(this.current===page&&this.showing&&page.openingLoad)await page.openingLoad.catch(()=>{});
    if (this.current === page && this.showing && !this.externalStarChanges?.() && this.actorStars?.enabled) {
      let starBatch = null;
      try {
        starBatch = await this.actorStars.next();
        this.applyActorStarBatch(starBatch);
      } catch { starBatch = null; }
      const ok = await page.load();
      if (ok !== false) starBatch?.accept();
      return ok;
    }
    if (this.current === page && this.showing) return page.load();
    const writing = page.writing;
    if (writing && !writing.closed && !writing.running && (writing.pending || writing.dirty)) await writing.flush({automatic:true});
    return true;
  }

  // Prepare through the same page/writer owner without replacing the composer.
  // Kept in the existing leaving collection until confirmed and opened, so the
  // normal journal guard, reconnect and retirement still own it.
  obtain(id) {
    let page = this.current?.item === id ? this.current : this.leaving.get(id) ?? null;
    if (page && page !== this.current) { this.leaving.delete(id); page.leaving = false; }
    const first = !page;
    if (!page) {
      const host = this.node('section', 'deck-page notebook-sheet-page'); host.setAttribute('aria-label', 'Notebook page');
      const header = { eyebrow: this.node('span'), title: this.node('span'), description: this.node('span') };
      page = this.make(id, host, header, '-sheet', () => this.revised(page));
      page.changes = this.node('div', 'notebook-sheet-changes'); page.changes.hidden = true;
      host.prepend(page.changes);
      this.bindPage(page);
    }
    return { page, first };
  }
  bindPage(page) {
    page.host.classList.remove('notebook-window-page');
    page.more.classList.remove('floating-window-action');
    page.more.onclick = () => page.openPageMenu();
    page.host.insertBefore(page.keys, page.list);
    page.inNotebookSheet = true;
    page.keepOutsideFocus = false;
    if (this.read) page.read = this.read;
    if (this.inlineHost || this.closeDeleted) page.closeDeleted = this.closeDeleted;
    page.menuCurrent = () => this.showing && this.current === page;
    page.starReadDeferred = () => !this.showing || this.current !== page;
    page.menuExtras = position => notebookSheetMenuItems(this, position, page);
    page.surfaceChanged = () => this.paintHeader(page);
    page.viewChanged = null;
    page.presentStatus = (...args) => this.presentStatus(page, ...args);
    page.revisionShown = () => this.revised(page);
    page.retryPageRead = () => this.readPage(page, this.serial);
    page.keyScope = target => (!this.inlineHost && !this.docked) || this.dialog.contains(target);
    page.leavePane = way => this.showing && this.docked && panes.step('notebook', way, this.doc);
    page.sheetTitle = page.header.title;
    if (this.inlineHost) return;
    if (this.boundPages.has(page)) return;
    this.boundPages.add(page);
    // Only the current sheet owns a card's reply link, including after a page moves to a window.
    page.host.addEventListener('click', event => {
      if (!this.showing || this.current !== page) return;
      const link = event.target.closest?.('a.deck-bubble');
      if (!link || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const query = new URL(link.href, globalThis.location.href).searchParams, topicId = query.get('topic'), messageId = query.get('message');
      if (!topicId || !messageId) return;
      event.preventDefault(); event.stopPropagation();
      if (this.docked && this.feed) this.openInFeed(topicId, messageId); else this.setAside(topicId, messageId);
    }, { capture: true, signal: page.listening.signal });
  }
  // A wiki owns the space around the sheet. It loads records and the page
  // together without moving focus from the Notes tab.
  attachInline(id, adopted = null) {
    const page = adopted ?? this.obtain(id).page;
    if (adopted) this.bindPage(page);
    this.body.insertBefore(page.host, this.status);
    this.show(page);
    this.paintDock();
    if (adopted) this.focus(page, false);
    return page;
  }
  restoreInline(page) {
    if (this.current !== page || !this.showing) return;
    this.paintHeader(page);
    const kept = take(WRITING + page.item);
    if (kept) page.reopen?.(kept);
    if (page.readAt === undefined) void this.readPage(page, this.serial);
  }
  async appendNote(id, job) {
    const { page } = this.obtain(id);
    if (page !== this.current) this.leaving.set(id, page);
    try {
      const opening = !page.writing || page.openingLoad;
      if (!await page.load() || this.listening.signal.aborted) throw Error('This Notebook page is no longer available.');
      // The click may already have retried this Note while opening the
      // journal. A new failure needs a separate click, even for a refusal
      // that would otherwise let appendNote start a fresh operation.
      const recovery = page.writing?.recovery;
      if (opening && recovery?.error && recovery.operation === job.saveOperation) throw Error(recovery.error);
      await page.appendNote(job);
    } catch (error) {
      if (!job.applied && page !== this.current) { this.leaving.delete(id); page.close?.(); }
      throw error;
    }
  }

  // opener takes focus back on close. write: 'new' focuses the editor of an empty page.
  async open(id, { opener = null, write = null, mode = null, beside = false, card = null,
    initialSource = null, fullScreen = false, adopted = null } = {}) {
    if (!this.dialog) return false;
    this.swipe?.reset();
    const serial = ++this.serial;
    // The New message sheet, popped up, goes back to its place in the feed first, its writing kept; a page opened from
    // the Reader's words takes the Reader's place, its reply kept, so one window stands over the feed.
    if (!this.showing && this.messageDialog?.open) this.messageDialog.close();
    if (this.reader?.open && !this.aside) this.doc.getElementById('reader-close')?.click();
    if (!this.showing && !this.place) this.place = { x: globalThis.scrollX, y: globalThis.scrollY, opener: opener ?? this.doc.activeElement };
    // Opening from the Notebook shut, the page grows out of its row in the right rail, measured before the
    // Notebook takes the rail's place (prototype, paper-flight.mjs).
    const growFrom = !adopted && !this.dialog.open ? rowRect(this.doc, id) : null;
    const { page, first } = adopted ? { page: adopted, first: false } : this.obtain(id);
    if (adopted) this.bindPage(page);
    this.openId = id;
    if (this.current && this.current !== page) this.letGo(this.current);
    if (!page.host.isConnected) this.body.insertBefore(page.host, this.status);
    this.fullScreen = fullScreen;
    this.actions.append(this.closer);
    this.show(page);
    if (fullScreen) this.head.prepend(this.closer);
    this.dialog.classList.toggle('notebook-full-screen', fullScreen);
    this.closer.textContent = fullScreen ? '‹ Back' : '✕';
    this.closer.setAttribute('aria-label', fullScreen ? 'Back, keeping your writing' : 'Close, keeping your writing');
    this.beside = beside;
    this.setDocked(!fullScreen && (this.beside || this.dockWanted) && this.canDock(), false);
    if (!this.dialog.open) this.dialog.showModal();
    if (growFrom && !fullScreen) openFrom(this.doc, growFrom);
    if (adopted) {
      if (!this.externalStarChanges?.() && this.actorStars?.enabled && !this.actorStars.cursor) {
        void this.actorStars.baseline().catch(() => {});
      }
      if (page.hasPendingStarRefresh?.() ?? (page.starUnconfirmed || (page.pendingStarVersion ?? 0) > (page.writing?.pageState?.star_revision ?? 0))) {
        await page.refreshStar?.().catch(() => {});
        if (serial !== this.serial || this.current !== page || !this.showing) return true;
        this.paintHeader(page);
      }
      this.focus(page, false);
      this.restoreScroll(page);
      if (page.readAt === undefined) this.readPage(page, serial, false);
      else this.revised(page);
      return true;
    }
    const kept = first ? take(WRITING + id) : null;
    page.readAt = undefined;
    let starBatch = null;
    if (!this.externalStarChanges() && this.actorStars?.enabled) {
      if (first && !this.actorStars.cursor) {
        void this.actorStars.baseline().catch(() => {});
      } else if (!first) {
        try {
          starBatch = await this.actorStars.next();
          this.applyActorStarBatch(starBatch);
        } catch { starBatch = null; }
      }
    }
    let loaded = false;
    try {
      loaded = await page.load(initialSource);
      if (loaded !== false) starBatch?.accept();
    } catch (error) { page.say?.(`${error.message} The page could not be read.`, 'attention'); }
    if (serial !== this.serial || this.current !== page || !this.showing) return loaded;
    this.paintHeader(page);
    if (mode) page.switchView(mode);
    if (mode === 'cards') { page.picked = 0; page.paint(); }
    if (card && loaded) page.pickCardId(card);
    if (kept && page.reopen?.(kept)) { /* the card box it had open, open again */ }
    else if (write === 'first' && loaded) page.focusAfterRename();
    else if (write === 'new' && page.base && !page.base.body && !page.readOnly && !page.editing) page.focusAfterRename();
    else this.focus(page, first);
    if (loaded) this.readPage(page, serial);
    return loaded;
  }
  detach(page) {
    if (this.current !== page) return false;
    if (this.showing) this.keep(page);
    this.current = null;
    this.serial++;
    if (this.inlineHost) {
      this.showing = false;
      this.root.hidden = true;
      this.inlineDetached?.();
    } else {
      this.dialog.close();
      this.closed();
    }
    this.status.replaceChildren();
    page.host.remove();
    page.more.remove();
    return true;
  }
  async release(id) {
    const page = this.current?.item === id ? this.current : this.leaving.get(id);
    if (!page) return;
    if (page === this.current) {
      this.close();
      this.current = null;
    }
    this.leaving.delete(id);
    page.leaving = false;
    page.host.hidden = true;
    page.host.remove();
    page.more.remove();
    try {
      await page.openingLoad;
      page.save(); page.textEdited();
      await page.writing?.flush({automatic:true});
    } finally { page.close(); }
    await page.writing?.serial;
  }
  show(page) {
    if (this.current && this.current !== page) { this.keep(this.current); this.current.more.remove(); }
    this.current = page;
    if (!this.inlineHost) panes.things?.setNotebookPage?.(page.item);
    this.title.replaceChildren(page.sheetTitle);
    page.more.classList.add('sheet-glyph'); this.actions.insertBefore(page.more, this.closer);
    this.status.replaceChildren(page.status);
    page.host.prepend(page.pageNotice);
    const tools = page.host.querySelector('.notebook-tools');
    if (tools) tools.hidden = !this.fullScreen;
    // Keep notices below visible controls. Save recovery stays in the separate footer.
    if (tools && !tools.hidden) page.host.prepend(tools);
    page.addImage?.remove();
    page.bar?.replaceChildren(page.count);
    this.paintHeader(page);
    this.paintSaved(page);
    const wasShowing = this.showing;
    this.root.hidden = false; this.showing = true;
    if (!wasShowing && !this.inlineHost) {
      // Nor does a wheel, a trackpad or a finger: over the backdrop or the sheet's head, and past the end of what
      // scrolls in the sheet, it moves nothing behind (overscroll-behavior holds a box that scrolls, not one that
      // cannot, nor the backdrop). Each is the sheet's own only where a box in the sheet would scroll that way: a
      // finger's way is from where it touched down, so a drag on the head, a chip or a card that cannot scroll is
      // held as a wheel there is, and a swipe through the cards is not. Listened for on the window while the sheet
      // shows: a browser hands a wheel over the backdrop, outside the dialog's own box, to the page uncancelable
      // when only the dialog listens. Two fingers are a pinch, left to the browser.
      this.still = new AbortController();
      const options = { passive: false, signal: this.still.signal };
      const passive = { ...options, passive: true };
      const swipe = this.swipe = notebookSheetSwipe(this.dialog, this.root, {
        signal: this.still.signal,
        current: () => this.showing && this.dialog.open &&
          ![...(this.doc.querySelectorAll?.('dialog:modal') ?? [])].some(modal => modal !== this.dialog),
        scrolls: (target, dx, dy) => this.scrolls(target, dx, dy),
        localEscape: () => Boolean(this.current?.escapeAction(this.doc.activeElement)),
        dismiss: () => this.dismissBySwipe(),
      });
      let down = null;
      globalThis.addEventListener('wheel', event => {
        if (this.docked && !this.dialog.contains(event.target)) return;
        swipe.onWheel(event);
        if (event.defaultPrevented) return;
        if (!this.scrolls(event.target, event.deltaX, event.deltaY)) event.preventDefault();
      }, options);
      globalThis.addEventListener('touchstart', event => {
        const at = event.touches[0];
        down = event.touches.length === 1 ? { x: at.clientX, y: at.clientY } : null;
        swipe.onTouchStart(event);
      }, passive);
      globalThis.addEventListener('touchmove', event => {
        swipe.onTouchMove(event);
        const at = event.touches[0];
        if (event.defaultPrevented || !down || event.touches.length !== 1 || !event.cancelable ||
            this.docked && !this.dialog.contains(event.target)) return;
        const dx = down.x - at.clientX, dy = down.y - at.clientY;
        if ((dx || dy) && !this.scrolls(event.target, dx, dy)) event.preventDefault();
      }, options);
      globalThis.addEventListener('touchend', swipe.onTouchEnd, options);
      globalThis.addEventListener('touchcancel', swipe.cancelTouch, passive);
    }
    page.host.hidden = false;
    // The cards' and the writing's own scroll places, kept while the page was closed.
    this.restoreScroll(page);
  }
  pageChoice(key) {
    const page = this.current, w = page?.writing;
    if (!this.showing || !w || w.closed || w.actionRunning || w.actionPending) return;
    if(key==='rename'){if(!page.readOnly&&!w.readOnly&&!w.reading&&!w.deleted)page.rename();return;}
    const item = page.menuItems().find(item => item.key === key);
    if (item && !item.disabled) return item.act();
  }
  paintHeader(page) {
    if (this.current !== page) return;
    const w = page.writing, available = Boolean(w?.pageState) && !w.closed && !w.deleted;
    this.popButton.disabled = !available || Boolean(page.openingLoad);
    if (this.inlineHost) this.dockButton.disabled = this.popButton.disabled;
    this.renameButton.hidden = this.fullScreen || !available || page.readOnly;
    this.newButton.hidden = !available || page.mode !== 'cards' || page.readOnly;
    this.newButton.disabled = Boolean(w?.actionRunning || w?.actionPending);
    this.renameButton.disabled = this.newButton.disabled;
    this.starButton.hidden = this.fullScreen || !available;
    this.starButton.disabled = this.newButton.disabled;
    const starred = Boolean(w?.pageState?.starred), name = starred ? 'Unstar' : 'Star';
    this.starButton.setAttribute('aria-label', name);
    this.starButton.setAttribute('aria-pressed', String(starred));
    this.starButton.replaceChildren(glyph(starred ? 'starred' : 'star', this.doc));
    this.queueSaveTimeFit();
  }
  presentStatus(page, words, state, again) {
    // The timestamp is the confirmation observed this visit, as on the full page.
    // Repainting the same confirmed revision must not advance it.
    if (state === 'saved' && page.writing?.base && page.lastSavedRevision !== page.writing.base.revision) {
      page.lastSavedRevision = page.writing.base.revision; page.lastSavedAt = Date.now();
    }
    page.saveState = state;
    const compact = state === 'saved' || state === 'saving';
    DeckPage.prototype.say.call(page, compact ? '' : words, compact ? null : state, again);
    this.paintSaved(page);
  }
  paintSaved(page) {
    if (this.current !== page) return;
    const state = page.saveState;
    const nodes = [];
    if (state === 'saving' || state === 'saved' && page.lastSavedAt != null) {
      const dot = this.node('span', 'notebook-save-dot'); dot.dataset.save = state; dot.setAttribute('role', 'img');
      const time = page.lastSavedAt == null ? null : timeNode(page.lastSavedAt, this.doc);
      dot.setAttribute('aria-label', state === 'saved' ? `Saved at ${time.textContent}` : 'Saving');
      nodes.push(dot);
      if (time) { time.classList.add('save-time'); nodes.push(time); }
    }
    // When recovery replaces confirmation, keep the exact space it had
    // here, including the dock's decision to hide a crowded timestamp.
    if (nodes.length || this.savedItem !== page.item) this.saved.style.removeProperty('width');
    else if (this.saved.childElementCount) {
      this.reservedAt = this.heading.clientWidth;
      this.saved.style.width = `${this.saved.getBoundingClientRect().width}px`;
    }
    this.savedItem = page.item;
    this.saved.replaceChildren(...nodes);
    this.queueSaveTimeFit();
  }
  queueSaveTimeFit() {
    if (this.saveTimeFrame != null || this.listening.signal.aborted) return;
    this.saveTimeFrame = globalThis.requestAnimationFrame?.(() => {
      this.saveTimeFrame = null;
      this.fitSaveTime();
    });
  }
  fitSaveTime() {
    const time = this.saved.querySelector('time');
    if (!time) {
      // A dock or resize invalidates the old title's available width.
      if (this.saved.style.width && this.reservedAt !== this.heading.clientWidth) this.saved.style.removeProperty('width');
      return;
    }
    time.hidden = false;
    const words = this.current?.titleControl;
    if (!this.showing || !this.docked || !words || !this.title.contains(words)) return;
    // Reserve the whole short title, or about sixteen average-width letters.
    const reserve = 8 * parseFloat(globalThis.getComputedStyle(this.title).fontSize);
    time.hidden = words.clientWidth < Math.min(words.scrollWidth, reserve);
  }
  keep(page) { page.kept = { host: page.host.scrollTop, text: page.text.scrollTop }; }
  restoreScroll(page) {
    if (page.kept) { page.host.scrollTop = page.kept.host; page.text.scrollTop = page.kept.text; }
  }
  // A page replaced by another: out of the sheet at once, its card box kept for its next opening, and closed once
  // its writing has gone to Core (or failed to, the device copy holding it). Opened again before that, it is the same.
  letGo(page) {
    this.keepWriting(page);
    page.host.hidden = true; page.host.remove(); page.leaving = true;
    this.leaving.set(page.item, page);
    const saved=page.openingLoad
      ? page.openingLoad.then(()=>{if(page.leaving)return page.writing?.flush({automatic:true});})
      : page.writing?.flush({automatic:true});
    Promise.resolve(saved).catch(() => {}).finally(() => {
      if (!page.leaving || this.leaving.get(page.item)!==page) return;
      this.leaving.delete(page.item); page.close?.();
    });
  }
  keepWriting(page) {
    const editing = page.editing;
    if (editing && /\S/.test(editing.field.value)) keep(WRITING + page.item, { value: editing.field.value, near: editing.near, selection: [editing.field.selectionStart, editing.field.selectionEnd] });
  }
  // What has the focus on opening: the card being written or the ask, as they were; else the picked card,
  // or the Text view's writing where its cursor was.
  focus(page, first) {
    if (page.editing) { page.editing.field.focus({ preventScroll: true }); return; }
    if (page.asking) { page.asking.field.focus({ preventScroll: true }); return; }
    if (page.mode === 'text') { page.text.focus({ preventScroll: true }); return; }
    if (first) page.paint();
    page.show(true);
  }
  // A revision that reaches the page while it shows, after the one opening it read (a commit elsewhere, taken in
  // as the page is read again, after its own save or as the person chooses the saved version), is read too, so
  // watching an agent revise a page leaves no light on it. It shows on the cards as it comes, so nothing is drawn
  // above them for it. The person's own revisions Core counts as read already.
  revised(page) {
    this.paintHeader(page);
    const base = page.writing?.base;
    if (!this.showing || this.current !== page || page.readAt === undefined || !base?.source || base.own || base.revision <= page.readAt) return;
    this.readPage(page, this.serial, false);
  }
  // Opening a page reads it, once the person can see it, as the Reader read it; what changed since the revision
  // they last read shows above the cards. A read Core did not record says so there, and the page keeps its light.
  async readPage(page, serial, opening = true) {
    const reads = this.reads(), source = page.writing?.base?.source;
    // A read started on this sheet still belongs to the same page after a handoff.
    const live = () => {
      const sameSource = page.writing?.base?.source === source;
      return serial === this.serial && this.current === page && this.showing && (opening || sameSource) ||
        page.menuCurrent?.() && sameSource && page.readAt === source?.source_ref.revision;
    };
    if (opening) { page.changes.hidden = true; page.changes.replaceChildren(); }
    if (!reads || !source) return;
    page.readAt = source.source_ref.revision;
    while (this.doc.visibilityState !== 'visible' || !this.doc.hasFocus()) {
      await new Promise(resolve => {
        const go = () => { globalThis.removeEventListener('focus', go); this.doc.removeEventListener('visibilitychange', go); resolve(); };
        globalThis.addEventListener('focus', go); this.doc.addEventListener('visibilitychange', go);
      });
      if (!live()) return;
    }
    const say = words => { if (!live()) return; const line = this.node('p', 'notice', words); line.setAttribute('role', 'status'); page.changes.replaceChildren(line); page.changes.hidden = false; };
    let since;
    try { since = await reads.opened(source); } catch (error) { say(error.message); return; }
    if (!opening || since === null || !live()) return;
    const changes = await readNotebookChanges(this.doc, source, since, this.source, live, this.node, say);
    if (!changes || !live()) return;
    page.changes.replaceChildren(changes); page.changes.hidden = false;
  }
  dismissBySwipe() {
    const page = this.current;
    const target = this.doc.activeElement;
    const editor = page?.editing;
    // Swipes bypass the input method, so settle any composition before finishing the card.
    if (editor?.history?.composing && target === editor.field) target.blur();
    // A swipe finishes writing. Only an explicit Cancel or Escape discards it.
    if (editor?.tools && target === editor.field) { target.blur(); page.finishCard(false); return; }
    if (page?.textTools && target === page.text) { target.blur(); page.finishText(false); return; }
    if (!page?.handleEscape(target)) this.close();
  }
  close() {
    if (!this.showing) return;
    // Closing flies the page back to its own row in the right rail (prototype): its title and opening words on
    // a sheet of paper, from where the page was.
    const title = this.doc.getElementById('notebook-sheet-title')?.textContent?.trim() ?? '';
    const words = this.current?.host?.querySelector?.('.deck-opening')?.textContent?.trim() ?? '';
    const flight = this.fullScreen ? null : departing(this.dialog.querySelector('.notebook-sheet') ?? this.dialog, `${title}\n${words.startsWith(title) ? words.slice(title.length) : words}`);
    this.dialog.close();
    this.closed();
    land(flight, railRowFor(this.doc, this.openId));
  }
  closed() {
    if (!this.showing) return;
    this.still?.abort(); this.swipe = null;
    const wasDocked = this.docked; this.docked = false; this.paintDock();
    const page = this.current;
    if (page) { this.keep(page); page.host.hidden = true; }
    this.root.hidden = true; this.showing = false;
    panes.things?.setNotebookPage?.(null);
    if (this.aside) return;
    this.onClose?.();
    // Back where the person was reading: the modal, keys, wheel and finger keep the feed still, and
    // should anything else have moved it while the sheet was up (its scrollbar, say), it goes back; the focus goes
    // back to what opened the page.
    const place = this.place; this.place = null;
    if (!place) return;
    if (!wasDocked && (globalThis.scrollX !== place.x || globalThis.scrollY !== place.y)) globalThis.scrollTo({ left: place.x, top: place.y, behavior: 'instant' });
    if (place.opener?.isConnected) place.opener.focus({ preventScroll: true });
  }

  // A card's reply stack: the page closes, kept as it is, and the stack opens. Should the stack be in another
  // topic, its page loads with the way back kept for this tab: this address, the feed's place and the page.
  async setAside(topicId, messageId, land = false) {
    const page = this.current;
    if (!page) return;
    this.aside = { id: page.item, title: page.sheetTitle.textContent || 'Notebook page' };
    keep(RETURN, { ...this.aside, land, from: here(), x: this.place?.x ?? globalThis.scrollX, y: this.place?.y ?? globalThis.scrollY });
    this.close();
    // here: the stack opened in this page's Reader; otherwise its topic's page is loading.
    let opened = false;
    try { opened = await this.openStack(topicId, messageId, land); } catch { opened = true; }
    if (!opened) return;
    take(RETURN);
    if (this.reader?.open) this.showBack(); else if (this.aside) this.back();
  }
  // A selected page passage uses the same kept-page/back owner as a card's
  // reply stack, with the existing Reader opening the exact page revision.
  async quoteWith(open) {
    const page = this.current;
    if (!page) return;
    this.aside = { id: page.item, title: page.sheetTitle.textContent || 'Notebook page' };
    this.close();
    try { await open(); }
    finally { if (this.reader?.open) this.showBack(); else if (this.aside) this.back(); }
  }
  // On a page of Theseus as it starts: the stack's topic, its Reader open, shows the way back; the page the stack
  // was left from, reached again by that way back, has its feed where it was and the page open over it.
  resume() {
    const aside = take(RETURN);
    if (!aside?.id) return;
    if (aside.land) { this.open(aside.id); return; }
    if (aside.back) {
      if (aside.from !== here()) return;
      globalThis.scrollTo(aside.x, aside.y);
      this.place = { x: aside.x, y: aside.y, opener: null };
      this.open(aside.id);
      return;
    }
    if (!this.reader?.open) return;
    this.aside = aside;
    this.showBack();
  }
  // "← <page>" in the Reader's header, in the place of its way back to the topic.
  showBack() {
    if (!this.reader) return;
    const header = this.reader.querySelector('.reader-header'), parent = this.doc.getElementById('reader-parent');
    if (!this.backButton) {
      this.backButton = this.node('button', 'notebook-back quiet');
      this.backButton.type = 'button';
      this.backButton.onclick = () => this.doc.getElementById('reader-close')?.click();
    }
    const title = this.aside?.title ?? 'Notebook page';
    this.backButton.textContent = `← ${title}`;
    this.backButton.setAttribute('aria-label', `Back to the Notebook page ${title}`);
    if (parent) { parent.hidden = true; parent.before(this.backButton); } else header?.prepend(this.backButton);
    this.backButton.hidden = false;
  }
  back() {
    const aside = this.aside;
    this.aside = null;
    if (this.backButton) this.backButton.hidden = true;
    const parent = this.doc.getElementById('reader-parent'); if (parent) parent.hidden = false;
    if (!aside) return;
    // From the stack's own topic: back to the page it was left from, which opens the page again (resume).
    if (aside.from && aside.from !== here()) { keep(RETURN, { ...aside, back: true }); this.goBack(aside.from); return; }
    this.open(aside.id);
  }
  // The run ends without a pagehide (an in-place move): each page's card box is kept for its next opening, and its
  // writing closes as on pagehide.
  retire() {
    if (panes.notebook === this.pane) panes.notebook = null;
    if (this.showing && !this.inlineHost) panes.things?.setNotebookPage?.(null);
    this.listening.abort(); this.showing = false;
    this.headingResize?.disconnect();
    if (this.saveTimeFrame != null) globalThis.cancelAnimationFrame(this.saveTimeFrame);
    this.wide?.removeEventListener('change', this.resized); this.still?.abort();
    this.docked = false; this.paintDock();
    if (this.inlineHost) this.root.remove();
    else {
      if (this.dialog.open) this.dialog.close();
      this.dialog.remove();
    }
    return Promise.allSettled(this.pages().map(page => {
      this.keepWriting(page);
      return page.close?.();
    }));
  }
}
