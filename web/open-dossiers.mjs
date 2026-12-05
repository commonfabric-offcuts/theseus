import { makeDossierListRow, paintDossierListRow } from './dossier-list-row.mjs';
import { menuDoor } from './outline-menus.mjs';
import { writing } from './pane-keys.mjs';
import { showLine } from './lines.mjs';
import { landsOnUnread, UNREAD_TIP } from './topic-navigation.mjs';
import { finishRailWheel, touchSwipe, wheelSwipe } from './message-fold-swipe.mjs';
import { closeUp } from './fold-motion.mjs';
import { dossierRailRow } from './dossier-selection.mjs';
import { dossierSwipeBand, foldDossierRow } from './dossier-swipe-band.mjs';
import { dossierUndoNotice, DOSSIER_UNDO_MS } from './dossier-undo-notice.mjs';

const PAGE = 40;
const ROW = 'button[data-open-dossier]';
const EDITOR = 'input, textarea, select, [contenteditable]';

function flashKeptRow(row) {
  const accent = 'color-mix(in srgb, var(--accent) 18%, transparent)';
  row.getAnimations().filter(animation => animation.id === 'kept-row').forEach(animation => animation.cancel());
  const flash = row.animate([
    { backgroundColor: accent, boxShadow: 'inset 0 0 0 2px var(--accent)' },
    { backgroundColor: getComputedStyle(row).backgroundColor, boxShadow: 'inset 0 0 0 2px transparent' },
  ], { duration: 1100, easing: 'ease-out' });
  flash.id = 'kept-row';
}
const noun = count => count === 1 ? 'open dossier' : 'open dossiers';

function element(doc, tag, className) {
  const node = doc.createElement(tag);
  if (className) node.className = className;
  return node;
}

// Read the visible rows before a synchronous fold or refill. Keep the first
// survivor at its reading position and let the scrollport clamp at its edges.
function holdScroll(port, selector, clipTo) {
  if (!port?.getClientRects().length) return null;
  const frame = port.getBoundingClientRect(), clip = clipTo?.getBoundingClientRect();
  const top = Math.max(frame.top + port.clientTop, clip?.top ?? 0, 0);
  const bottom = Math.min(frame.top + port.clientTop + port.clientHeight, clip?.bottom ?? Infinity,
    port.ownerDocument.defaultView.innerHeight);
  const anchors = [], clipped = [];
  for (const row of port.querySelectorAll(selector)) {
    const box = row.getBoundingClientRect();
    if (!box.height || box.bottom <= top || box.top >= bottom) continue;
    const choices = box.top >= top && box.bottom <= bottom ? anchors : clipped;
    choices.push({ row, offset: box.top - frame.top });
  }
  let heldTop = port.scrollTop;
  return {
    restore() {
      if (!port.isConnected) return;
      const survives = ({ row }) => port.contains(row) && row.getClientRects().length;
      const anchor = anchors.find(survives) ?? clipped.find(survives);
      if (anchor) {
        const by = anchor.row.getBoundingClientRect().top - port.getBoundingClientRect().top - anchor.offset;
        if (by) port.scrollTop += by;
      }
      heldTop = port.scrollTop;
    },
    unchanged: () => port.isConnected && port.scrollTop === heldTop,
  };
}

// The two surfaces keep a single count, projection and current dossier.
// Exposed rows are metadata. Only an explicit jump or menu needs a source.
export class OpenDossiers {
  constructor({ title, read, readCurrent, jump, jumpUnread, restore, menu, trash, undo, failed,
    focusKept, doc = title.ownerDocument, win = doc.defaultView }) {
    Object.assign(this, { read, readCurrent, jump, jumpUnread, restore, menu, trash, undo, failed, focusKept, doc, win });
    this.items = new Map();
    this.archivedFromRail = new Set();
    this.archiveFolds = new Map();
    this.swipeSerial = 0;
    this.popupEpoch = 0;
    this.sections = new Map();
    this.atLine = new Set();
    this.countAt = -1;
    this.listCount = undefined;
    this.cursor = null;
    this.moreRequest = null;
    this.epoch = 0;
    this.dirty = true;
    this.media = win.matchMedia('(max-width: 760px)');
    this.button = element(doc, 'button', 'open-dossiers-count');
    this.button.id = 'open-dossiers-count';
    this.button.type = 'button';
    this.button.hidden = true;
    this.button.setAttribute('aria-haspopup', 'dialog');
    this.button.setAttribute('aria-expanded', 'false');
    this.button.setAttribute('aria-controls', 'open-dossiers-popup');
    this.popup = element(doc, 'dialog', 'open-dossiers-popup');
    this.popup.id = 'open-dossiers-popup';
    this.popup.setAttribute('aria-label', 'Open dossiers');
    const heading = this.heading = element(doc, 'h2');
    heading.textContent = 'Open dossiers';
    heading.tabIndex = -1;
    this.popList = this.list();
    this.popup.append(heading, this.popList.box);
    title.after(this.button, this.popup);
    this.button.onclick = () => this.popup.open ? this.close(true) : this.open(heading);
    const cancel = event => { event.preventDefault(); this.close(true); };
    this.popup.addEventListener('cancel', cancel);
    this.onPointer = event => {
      this.finishWheel();
      if (event.isTrusted && event.pointerType === 'mouse') {
        const { clientX, clientY } = event;
        this.mousePosition = { clientX, clientY };
      }
      if (!this.popup.open || this.button.contains(event.target)) return;
      if (!this.popup.contains(event.target) || event.target === this.popup && this.media.matches) this.close(false);
    };
    this.onKey = event => {
      if (event.key === 'Escape' && this.finishWheel(false, true)) {
        event.preventDefault();
        return;
      }
      this.finishWheel();
      if (event.key !== 'Backspace') this.keptKey(event);
    };
    // A hovered kept row can use Command-Backspace after the focused surface
    // has had the key. The feed and Deck each handle their own picked item.
    this.onBackspace = event => {
      if (event.key === 'Backspace') this.keptKey(event);
    };
    this.onEscape = event => {
      if (this.popup.open && !event.defaultPrevented && !event.isComposing && event.key === 'Escape') cancel(event);
    };
    this.onPointerMove = event => {
      const { pointerId, pointerType, clientX, clientY, movementX, movementY } = event;
      const previous = this.pointerPosition;
      this.pointerPosition = { pointerId, clientX, clientY, trusted: event.isTrusted };
      const samePointer = previous && (previous.pointerId === pointerId ||
        (previous.pointerId === undefined && pointerType === 'mouse'));
      // Some browsers report zero movement for real position changes.
      const changedPoint = samePointer && (previous.clientX !== clientX || previous.clientY !== clientY);
      const moved = movementX || movementY;
      let motion = moved || previous?.trusted && changedPoint;
      if (event.isTrusted && pointerType === 'mouse') {
        const mouse = this.mousePosition;
        this.mousePosition = { clientX, clientY };
        // WebKit can also send a zero-delta move when scrolling changes the hit target.
        motion = moved || (mouse ? mouse.clientX !== clientX || mouse.clientY !== clientY
          : !this.pointerRetargetedByScroll);
      }
      this.pointerMovement = event.isTrusted && motion ? event : null;
      if (moved || changedPoint) this.finishWheel();
    };
    this.onScroll = ({ target }) => {
      const box = this.rail?.list.box;
      if (!this.mousePosition && box && target.contains?.(box) && box.matches(':hover'))
        this.pointerRetargetedByScroll = true;
    };
    this.onVisibility = () => {
      if (doc.visibilityState === 'visible') this.shown();
      else this.finishWheel(false);
    };
    this.onFocus = ({ target }) => {
      if (!this.ringedDossier) return;
      const inList = this.popList.box.contains(target) || this.rail?.list.box.contains(target);
      if (inList) this.markRailFocus();
      else this.ringRailDossier(null);
    };
    this.onResize = () => { this.watchSections(); if (this.popup.open && !this.media.matches) this.position(); };
    this.onMedia = () => { if (this.popup.open) this.close(true); };
    doc.addEventListener('pointerdown', this.onPointer, true);
    doc.addEventListener('keydown', this.onKey, true);
    doc.addEventListener('keydown', this.onEscape);
    win.addEventListener('keydown', this.onBackspace);
    doc.addEventListener('pointermove', this.onPointerMove, true);
    doc.addEventListener('scroll', this.onScroll, true);
    doc.addEventListener('focusin', this.onFocus, true);
    doc.addEventListener('visibilitychange', this.onVisibility);
    win.addEventListener('resize', this.onResize);
    this.media.addEventListener('change', this.onMedia);
    this.watchSections();
  }

  list() {
    const box = element(this.doc, 'div', 'open-dossiers-list');
    const list = element(this.doc, 'ul', 'open-dossiers-rows');
    const note = element(this.doc, 'p', 'open-dossiers-status');
    note.setAttribute('role', 'status');
    const more = element(this.doc, 'button', 'open-dossiers-more quiet');
    more.type = 'button';
    more.hidden = true;
    more.onclick = () => {
      if (!this.error) this.moreRequest = { offset: this.items.size, focus: null };
      if (this.moreRequest) this.moreRequest.focus = this.doc.activeElement === more ? { list, more } : null;
      if (this.busy) this.paint();
      else this.load();
    };
    box.append(list, note, more);
    const cancelSwipe = this.listenForSwipe(box);
    const cancelMenu = menuDoor(box, target => target.closest?.(ROW),
      (row, at) => this.openMenu(row, at), { clearSecondarySelection: true });
    return { box, list, note, more, rows: new Map(), cancelMenu, cancelSwipe };
  }

  mountRail(part, open, visible) {
    finishRailWheel(this.rail?.list.box, false);
    this.rail?.list.cancelSwipe();
    this.rail?.list.cancelMenu();
    this.rail = { part, visible, list: this.list() };
    part.body.append(this.rail.list.box);
    part.details.hidden = false;
    part.details.open = open;
    part.paintDisclosure();
    this.paint();
    this.shown();
  }

  open(heading) {
    if (!this.readCurrent()) return;
    this.popupEpoch++;
    if (this.media.matches) this.popup.showModal();
    else { this.popup.show(); this.position(); }
    this.button.setAttribute('aria-expanded', 'true');
    heading.focus({ preventScroll: true });
    this.shown();
  }

  position() {
    const box = this.button.getBoundingClientRect();
    const width = this.popup.offsetWidth;
    this.popup.style.top = `${Math.min(box.bottom + 6, Math.max(8, this.win.innerHeight - this.popup.offsetHeight - 8))}px`;
    this.popup.style.left = `${Math.max(8, Math.min(box.left, this.win.innerWidth - width - 8))}px`;
  }

  focusHeading() {
    const heading = this.popup.open ? this.heading :
      this.rail?.visible() ? this.rail.part.details.querySelector(':scope > summary') : null;
    const focus = { preventScroll: true, focusVisible: true };
    if (heading?.getClientRects().length) heading.focus(focus);
    if (!heading || this.doc.activeElement !== heading) {
      // The last archive can settle before the header's first count arrives.
      if (this.button.hidden) {
        this.button.textContent = 'Open dossiers';
        this.button.setAttribute('aria-label', 'Open dossiers');
        this.button.hidden = false;
      }
      this.button.focus(focus);
      if (this.doc.activeElement !== this.button) return false;
    }
    this.setCurrent(null);
    return true;
  }

  close(focus) {
    if (!this.popup.open) return;
    this.popupEpoch++;
    finishRailWheel(this.popList.box, false);
    this.popList.cancelSwipe();
    if (this.activeMenu && this.popup.contains(this.activeMenu.anchor)) this.activeMenu.close(false);
    this.popList.cancelMenu();
    if (this.toast && this.popup.contains(this.toast)) this.doc.body.append(this.toast);
    this.popup.close();
    this.button.setAttribute('aria-expanded', 'false');
    if (focus && !this.button.hidden) this.button.focus({ preventScroll: true });
  }

  seen() {
    return this.readCurrent() && this.doc.visibilityState === 'visible' &&
      (this.popup.open || this.rail?.part.details.open && this.rail.visible());
  }

  setCount(count, at, hold) {
    if (at < this.countAt) return;
    this.countAt = at;
    this.count = count;
    this.button.hidden = false;
    const words = `(${count})`, label = `${count} ${noun(count)}, show them`;
    if (this.button.textContent !== words) this.button.textContent = words;
    if (this.button.getAttribute('aria-label') !== label) this.button.setAttribute('aria-label', label);
    this.paint(hold);
  }

  invalidate() {
    this.dirty = true;
    this.shown();
  }

  shown() {
    const needsRead = () => this.dirty || this.moreRequest && !this.error;
    if (!needsRead() || this.queued || this.busy || !this.seen()) return;
    this.queued = true;
    this.win.requestAnimationFrame(() => {
      this.queued = false;
      if (needsRead() && this.seen()) this.load();
    });
  }

  load() {
    if (!this.seen()) return;
    if (this.loading) return this.loading;
    const pending = this.readRows().finally(() => {
      if (this.loading === pending) this.loading = null;
    });
    this.loading = pending;
    return pending;
  }

  async currentRows() {
    while (this.seen() && (this.dirty || this.busy)) {
      await this.load();
      if (this.error) return false;
    }
    return this.seen() && !this.error;
  }

  async readRows() {
    const epoch = this.epoch;
    const current = () => epoch === this.epoch && this.readCurrent();
    // A live change replaces the cursor, but the reader still asked for another page.
    const request = this.moreRequest;
    const append = request && !this.dirty && this.cursor !== null;
    const items = new Map(append ? this.items : []);
    const want = request ? request.offset + PAGE : Math.max(this.items.size, PAGE);
    let cursor = append ? this.cursor : null;
    this.error = null;
    this.dirty = false;
    this.busy = true;
    this.paint();
    try {
      let answer;
      do {
        answer = await this.read({ limit: PAGE, ...(cursor && { cursor }) }, current);
        if (!current()) return;
        if (this.dirty) return;
        if (answer.commit_seq < this.countAt) {
          this.dirty = true;
          return;
        }
        for (const row of answer.items) items.set(row.root_id, row);
        cursor = answer.next_cursor;
      } while (cursor !== null && items.size < want && this.seen());
      if (cursor !== null && items.size < want) this.dirty = true;
      if (!this.dirty) {
        // Keep the displayed extent and controls while replaying its pages.
        this.items = items;
        let foldHold;
        for (const [root, fold] of this.archiveFolds) {
          if (fold.settled) {
            // paintList removes the departed row or shows it again if it
            // returned, without exposing it between the fold and the refill.
            foldHold = fold.hold;
            this.archiveFolds.delete(root);
          }
        }
        this.cursor = cursor;
        this.listCount = answer.counts.open_dossiers ?? answer.counts.open;
        if (this.moreRequest === request || cursor === null) this.moreRequest = null;
        // A refill can reopen the scroll range the fold temporarily clamped.
        // Keep the pre-fold anchor unless the reader scrolled or asked for More.
        const refillHold = !request && foldHold?.unchanged() ? foldHold : undefined;
        this.setCount(this.listCount, answer.commit_seq, refillHold);
        const focus = request?.focus;
        if (focus && (this.doc.activeElement === focus.more || this.doc.activeElement === this.doc.body))
          focus.list.children[request.offset]?.firstElementChild?.focus();
      }
    } catch (error) {
      if (current()) {
        this.error = error;
        if (!append) this.dirty = true;
      }
    } finally {
      if (epoch === this.epoch) {
        this.busy = false;
        this.paint();
        if (!this.error) this.shown();
      }
    }
  }

  openMenu(row, at) {
    const id = row.dataset.openDossier;
    const item = this.items.get(id);
    if (!item || !this.readCurrent()) return;
    this.activeMenu?.close(false);
    const request = this.menuRequest = Symbol();
    const focused = this.doc.activeElement;
    const current = () => this.menuRequest === request && this.readCurrent() && row.isConnected &&
      (this.doc.activeElement === focused || this.doc.activeElement === row || this.activeMenu?.anchor === row) &&
      this.items.has(id) && this.items.get(id).kept === item.kept;
    Promise.resolve(this.menu(id, row, at, current, item)).then(menu => {
      if (this.menuRequest === request && this.readCurrent() && row.isConnected) this.activeMenu = menu;
      else menu?.close(false);
    }).catch(this.failed);
  }

  editorsOwnInput(target) {
    const active = this.doc.activeElement;
    return target?.closest?.(EDITOR) || active?.closest?.(EDITOR) ||
      (writing(active) && active.closest('dialog') !== this.popup);
  }

  keptRow(target) {
    const row = target?.closest?.(ROW);
    return row?.isConnected && this.readCurrent() && this.items.get(row.dataset.openDossier)?.kept === true ? row : null;
  }

  keptKey(event) {
    if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
    const active = this.doc.activeElement, undo = event.key.toLowerCase() === 'z';
    const headingUndo = undo && event.target === active &&
      (active === this.button || active === this.heading);
    if (!event.metaKey || event.altKey || event.ctrlKey || event.shiftKey || this.editorsOwnInput(event.target) ||
        writing(event.target) && !event.target.closest(ROW) && !headingUndo) return;
    if (undo) {
      if (!active?.closest('#things, #outline, #notebook-sheet-dialog') && this.undo?.(headingUndo)) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
      return;
    }
    const railRow = dossierRailRow(active);
    if (railRow && (event.key === 'Backspace' ||
        event.key === 'ArrowRight' && (!this.keptRow(railRow) || railRow.getAttribute('aria-selected') === 'true'))) return;
    const focused = active?.closest?.(ROW);
    const hovered = (this.popup.open ? this.popList : this.rail?.list)?.box.querySelector(`${ROW}:hover`);
    const row = this.keptRow(focused ?? hovered);
    if (row && (event.key === 'ArrowRight' || event.key === 'Backspace')) {
      event.preventDefault();
      event.stopImmediatePropagation();
      if (event.repeat) return;
      if (event.key === 'ArrowRight') flashKeptRow(row);
      else Promise.resolve(this.trash(row.dataset.openDossier, row)).catch(this.failed);
    }
  }

  finishWheel(accept = true, caughtOnly = false) {
    return finishRailWheel(this.popList?.box, accept, caughtOnly) ||
      finishRailWheel(this.rail?.list.box, accept, caughtOnly);
  }

  swipeArchive(target) {
    const row = target?.closest?.(ROW), projection = this.items.get(row?.dataset.openDossier);
    if (!row?.isConnected || !projection || projection.kept || !this.archiveRow || this.editorsOwnInput(target) ||
        !this.readCurrent()) return null;
    const swipe = ++this.swipeSerial;
    const promisedKeep = projection.starred;
    const act = () => {
      if (!row.isConnected || !row.getClientRects().length || this.items.get(projection.root_id)?.kept ||
          this.editorsOwnInput(row) || !this.readCurrent()) return;
      const id = projection.root_id, focus = this.doc.activeElement, epoch = this.epoch, popupEpoch = this.popupEpoch;
      const focusFeed = this.focusKept?.(id);
      const alive = () => this.epoch === epoch && this.readCurrent();
      const current = () => alive() && row.isConnected;
      let expectedFocus = focus;
      let foldState;
      const ownsFocus = () => this.swipeSerial === swipe && this.popupEpoch === popupEpoch &&
        this.doc.activeElement === expectedFocus;
      const fold = (moveFocus = true) => {
        const rows = [this.popList, this.rail?.list].map(list => list?.rows.get(id)?.button).filter(Boolean);
        const foldFocus = moveFocus ? focus : null;
        const hadFocus = foldFocus && this.doc.activeElement === foldFocus;
        const hold = this.holdScroll();
        const restores = rows.map(button => foldDossierRow(button, foldFocus));
        hold.restore();
        if (hadFocus) {
          expectedFocus = this.doc.activeElement;
          this.markRailFocus();
        }
        foldState = { hold, restore: restoreFocus => restores.forEach(restore => restore(restoreFocus)) };
        this.archiveFolds.set(id, foldState);
      };
      const restoreRefused = () => {
        if (!foldState || this.archiveFolds.get(id) !== foldState) return;
        this.archiveFolds.delete(id);
        // The original reading position belongs to the person unless they
        // scrolled while the write was out. In that case preserve their new one.
        const hold = foldState.hold.unchanged() ? foldState.hold : this.holdScroll();
        foldState.restore(true);
        if (alive()) this.paint();
        hold.restore();
      };
      this.archiveRow(id, {
        title: projection.title, alive, current, fold, kept: promisedKeep,
        refused: words => { restoreRefused(); if (current()) this.showUndo(words); },
        committed: undo => {
          if (!alive()) return;
          if (foldState && this.archiveFolds.get(id) === foldState) foldState.settled = true;
          const showArchived = () => this.showUndo(`Archived “${projection.title}”`, undo, { dossierTitle: projection.title });
          const notice = promisedKeep ? this.toast : showArchived();
          this.invalidate();
          return kept => {
            if (!alive()) return;
            if (kept !== promisedKeep && this.toast === notice) {
              if (kept) this.dismissUndo();
              else showArchived();
            }
            if (!kept && promisedKeep && current()) {
              fold(ownsFocus());
              foldState.settled = true;
              this.invalidate();
            }
            if (kept && ownsFocus()) {
              this.close(false);
              focusFeed?.();
            }
          };
        },
      }).catch(this.failed);
    };
    act.drag = dossierSwipeBand(row, promisedKeep ? { icon: 'dossier', label: 'Keep' } : undefined);
    return act;
  }

  listenForSwipe(box) {
    box.addEventListener('wheel', event => {
      if (this.editorsOwnInput(event.target)) { this.finishWheel(false); return; }
      wheelSwipe(box, event, target => {
        const row = this.keptRow(target);
        if (!row) return this.swipeArchive(target);
        this.swipeSerial++;
        return () => {
          if (this.keptRow(row) && !this.editorsOwnInput(row)) flashKeptRow(row);
        };
      }, across => across < 0, { release: true });
      // A trackpad wheel can arrive before the first pointermove in this page.
      if (event.isTrusted && event.defaultPrevented)
        this.pointerPosition = { clientX: event.clientX, clientY: event.clientY, trusted: true };
      if (event.isTrusted && !this.mousePosition)
        this.mousePosition = { clientX: event.clientX, clientY: event.clientY };
    }, { passive: false });

    const cancelSwipe = touchSwipe(box, target => this.swipeArchive(target), across => across > 0, { suppressShortClick: true });
    let press = null, swiped = false;
    box.addEventListener('pointerdown', event => {
      if (!event.isPrimary) return;
      swiped = false;
      const row = this.keptRow(event.target);
      press = row && event.button === 0 && !this.editorsOwnInput(event.target) ?
        { row, id: event.pointerId, x: event.clientX, y: event.clientY } : null;
    });
    box.addEventListener('pointermove', event => {
      if (press?.id !== event.pointerId || press.dragged) return;
      const horizontal = Math.abs(event.clientX - press.x), vertical = Math.abs(event.clientY - press.y);
      if (horizontal <= 8 || horizontal <= vertical || vertical >= 40) return;
      press.dragged = true;
      if (!press.row.hasPointerCapture(press.id)) press.row.setPointerCapture(press.id);
    });
    box.addEventListener('pointerup', event => {
      const start = press;
      if (start?.id !== event.pointerId) return;
      press = null;
      const across = event.clientX - start.x;
      // A short, reversed or cancelled drag can still produce a browser click.
      swiped = start.dragged || Math.abs(across) > 8 && Math.abs(across) > Math.abs(event.clientY - start.y);
      if (across < 80 || Math.abs(event.clientY - start.y) > 40 ||
          !this.keptRow(start.row) || this.editorsOwnInput(event.target)) return;
      flashKeptRow(start.row);
    });
    box.addEventListener('pointercancel', event => {
      if (press?.id !== event.pointerId) return;
      swiped = press.dragged;
      press = null;
    });
    box.addEventListener('click', event => {
      if (!swiped || event.detail === 0) return;
      swiped = false;
      event.preventDefault();
      event.stopPropagation();
    }, true);
    return cancelSwipe;
  }

  showUndo(words, undo, { label = 'Undo ⌘Z', persistent = false, dossierTitle,
    host = this.popup.open ? this.popup : this.doc.body } = {}) {
    this.dismissUndo();
    const notice = this.toast = dossierUndoNotice(this.doc, words, undo && (() => { this.dismissUndo(); undo(); }), label, dossierTitle);
    host.append(notice);
    if (host !== this.popup && host.tagName === 'DIALOG') host.addEventListener('close', () => {
      if (this.toast === notice && host.contains(notice)) this.doc.body.append(notice);
    }, { once: true });
    if (!persistent) this.toastTimeout = this.win.setTimeout(() => this.dismissUndo(), DOSSIER_UNDO_MS);
    return notice;
  }

  dismissUndo() {
    this.win.clearTimeout(this.toastTimeout);
    this.toast?.remove();
    this.toast = null;
  }

  async land(row, unread = false) {
    const id = row.dataset.openDossier, projection = this.items.get(id);
    if (!projection || !this.readCurrent()) return;
    if (projection.kept === true) return this.restore(projection, row, unread);
    this.close(false);
    await (unread ? this.jumpUnread(id) : this.jump(id));
  }

  closeRailArchiveGap(ids) {
    for (const id of ids) if (this.rail?.list.rows.has(id)) this.archivedFromRail.add(id);
  }

  holdScroll() {
    const list = this.rail?.visible() ? this.rail.list.box : null;
    const rail = list?.closest('#things');
    const popup = holdScroll(this.popup?.open ? this.popList.box : null, ROW);
    const rows = holdScroll(list, ROW, rail);
    // Keep the list's frame in the outer rail. An inner scroll clamp
    // changes the row's position inside that frame, not the rail's layout.
    const right = holdScroll(rail, `.things-head, .things-sec > summary, .open-dossiers-list, .things-list > li,
      .things-thumbs > a, .archive-shelf-head, .shelf-dossier, .archive-shelf details > summary`);
    const ports = [popup, rows, right].filter(Boolean);
    return {
      restore: () => ports.forEach(port => port.restore()),
      unchanged: () => ports.every(port => port.unchanged()),
    };
  }

  paint(hold = this.holdScroll()) {
    if (this.rail) {
      const { part } = this.rail;
      const count = this.count ?? '';
      if (part.sum.textContent !== String(count)) part.sum.textContent = count;
    }
    this.paintList(this.popList);
    if (this.rail) {
      const view = this.rail.list;
      let closed = false;
      for (const id of this.archivedFromRail) {
        const row = this.items.get(id);
        if (!row || row.kept) this.archivedFromRail.delete(id);
        if (!row && view.rows.has(id)) closed = true;
      }
      const paint = () => { this.paintList(view); hold.restore(); };
      if (closed) closeUp(view.list, paint);
      else paint();
    } else hold.restore();
    if (this.popup.open && !this.media.matches) this.position();
  }

  paintList(view) {
    const { list, rows, note, more } = view;
    const label = `Open dossiers${this.count === undefined ? '' : ', ' + this.count}`;
    if (list.getAttribute('aria-label') !== label) list.setAttribute('aria-label', label);
    // Remove rows that have left the list before ordering the survivors.
    // Moving the newly focused neighbor past an archived row would blur it.
    for (const [id, { item, button }] of rows) {
      if (this.items.has(id)) continue;
      if (this.activeMenu?.anchor === button) this.activeMenu.close(false);
      if (this.doc.activeElement === button) {
        foldDossierRow(button, button, sibling => this.items.has(sibling.querySelector(ROW)?.dataset.openDossier));
        this.markRailFocus();
      }
      item.remove();
      rows.delete(id);
    }
    const active = this.doc.activeElement;
    const focused = list.contains(active) && active?.matches(ROW) ? active : null;
    const ring = focused?.matches(':focus-visible');
    let next = list.firstElementChild;
    for (const row of this.items.values()) {
      const id = row.root_id;
      if (!rows.has(id)) rows.set(id, this.makeRow(id, view === this.rail?.list));
      const controls = rows.get(id);
      controls.item.hidden = this.archiveFolds.has(id);
      controls.button.toggleAttribute('data-kept', row.kept === true);
      paintDossierListRow(controls, row, this.current === row.root_id, { starInTitle: true });
      if (view === this.rail?.list) {
        if (row.unread) controls.unread.dataset.lands = 'unread';
        else delete controls.unread.dataset.lands;
      }
      if (controls.item !== next) list.insertBefore(controls.item, next);
      next = controls.item.nextElementSibling;
    }
    // Moving an existing row with insertBefore can blur it. Restore focus
    // only when this paint displaced the focused row directly to the body.
    if (focused && list.contains(focused) && this.doc.activeElement === this.doc.body)
      focused.focus({ preventScroll: true, ...(ring && { focusVisible: true }) });
    const remaining = Math.max(0, (this.listCount ?? 0) - this.items.size);
    const loadingMore = Boolean(this.moreRequest) && !this.error;
    const loadingFirst = !this.items.size && this.count !== 0 && (this.busy || this.count === undefined);
    const words = this.error ? 'Could not load open dossiers.' : loadingMore ? `Loading ${remaining} more…` :
      loadingFirst ? 'Loading open dossiers…' : !this.items.size && this.count === 0 ? 'No open dossiers.' : '';
    if (view.words !== words) { view.words = words; showLine(note, words); }
    more.hidden = loadingMore || !this.error && this.cursor === null;
    const moreWords = this.error ? 'Try again' : `Show ${remaining} more`;
    if (!more.hidden && more.textContent !== moreWords) more.textContent = moreWords;
  }

  makeRow(id, rail) {
    const item = element(this.doc, 'li');
    const controls = makeDossierListRow(this.doc, 'button', { folder: rail });
    controls.button.type = 'button';
    controls.button.dataset.openDossier = id;
    if (rail) {
      controls.unread.classList.add('unread-count');
      controls.unread.title = UNREAD_TIP;
      controls.button.onkeydown = event => {
        if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.key !== 'Enter' ||
            event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
        event.preventDefault();
        event.stopPropagation();
        this.land(controls.button, Boolean(this.items.get(id)?.unread)).catch(this.failed);
      };
    }
    controls.button.onclick = event => this.land(controls.button, rail && landsOnUnread(event.target, event)).catch(this.failed);
    item.append(controls.button);
    return { item, ...controls };
  }

  setCurrent(id) {
    if (this.current === id) return;
    for (const view of [this.popList, this.rail?.list]) {
      view?.rows.get(this.current)?.button.removeAttribute('aria-current');
      view?.rows.get(id)?.button.setAttribute('aria-current', 'true');
    }
    this.current = id;
  }

  markRailFocus() {
    const id = this.doc.activeElement?.dataset?.openDossier;
    if (id || !this.items.size) this.setCurrent(id ?? null);
    this.ringRailDossier(id);
  }

  ringRailDossier(id) {
    this.ringedDossier = id;
    this.paintRailRing();
  }

  paintRailRing() {
    const section = this.ringedDossier
      ? [...this.sections ?? []].find(([, id]) => id === this.ringedDossier)?.[0] : null;
    if (section === this.ringedSection) return;
    this.ringedSection?.removeAttribute('data-open-dossier-focus');
    this.ringedSection = section;
    section?.setAttribute('data-open-dossier-focus', '');
  }

  observeSections(sections) {
    for (const [node] of this.sections) if (!sections.has(node)) {
      this.observer?.unobserve(node); this.atLine.delete(node);
    }
    for (const [node] of sections) if (!this.sections.has(node)) this.observer?.observe(node);
    this.sections = sections;
    if (this.ringedDossier) this.paintRailRing();
  }

  watchSections() {
    this.observer?.disconnect();
    this.atLine.clear();
    if (!this.win.IntersectionObserver) return;
    const height = this.win.innerHeight, third = Math.round(height / 3);
    this.observer = new this.win.IntersectionObserver(entries => {
      for (const entry of entries) {
        if (entry.isIntersecting && this.sections.has(entry.target)) this.atLine.add(entry.target);
        else this.atLine.delete(entry.target);
      }
      if (this.ringedDossier || this.doc.activeElement?.matches('#messages :is(.stack-toggle, .stack-frame-head .stack-name)')) return;
      for (const [node, id] of this.sections) if (this.atLine.has(node)) {
        this.setCurrent(id);
        break;
      }
    }, { rootMargin: `-${third}px 0px -${Math.max(0, height - third - 2)}px 0px` });
    for (const [node] of this.sections) this.observer.observe(node);
  }

  clear() {
    this.close(false);
    this.activeMenu?.close(false);
    this.finishWheel(false);
    this.rail?.list.cancelSwipe();
    this.dismissUndo();
    this.menuRequest = null;
    this.epoch++;
    this.items.clear();
    this.setCurrent(null);
    this.ringRailDossier(null);
    this.archivedFromRail.clear();
    this.archiveFolds.clear();
    this.cursor = null;
    this.moreRequest = null;
    this.count = undefined;
    this.listCount = undefined;
    this.countAt = -1;
    this.busy = false;
    this.loading = null;
    this.dirty = true;
    this.error = null;
    this.button.hidden = true;
    this.paint();
  }

  dispose() {
    this.clear();
    this.observer?.disconnect();
    this.rail?.list.cancelMenu();
    this.doc.removeEventListener('pointerdown', this.onPointer, true);
    this.doc.removeEventListener('keydown', this.onKey, true);
    this.doc.removeEventListener('keydown', this.onEscape);
    this.win.removeEventListener('keydown', this.onBackspace);
    this.doc.removeEventListener('pointermove', this.onPointerMove, true);
    this.doc.removeEventListener('scroll', this.onScroll, true);
    this.doc.removeEventListener('focusin', this.onFocus, true);
    this.doc.removeEventListener('visibilitychange', this.onVisibility);
    this.win.removeEventListener('resize', this.onResize);
    this.media.removeEventListener?.('change', this.onMedia);
  }
}
