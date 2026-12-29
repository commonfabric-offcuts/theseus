import { RailPins } from './rail-pins.mjs';
import { openDossierJoin } from './dossier-join.mjs';
import { watchAnswerFeedback } from './answer-feedback.mjs';
import { afterPaint, onLayout } from './after-paint.mjs';
import { makeDossierListRow, paintDossierListRow } from './dossier-list-row.mjs';
import { menuDoor } from './outline-menus.mjs';
import { writing } from './pane-keys.mjs';
import { showLine } from './lines.mjs';
import { landsOnUnread, UNREAD_TIP } from './topic-navigation.mjs';
import { commitTouchSwipe, consumeTail, finishRailWheel, touchSwipe, wheelSwipe } from './message-fold-swipe.mjs';
import { closeUp } from './fold-motion.mjs';
import { dossierRailRow, flashKeptRow } from './dossier-selection.mjs';
import { dossierSwipeBand, foldDossierRow } from './dossier-swipe-band.mjs';
import { dossierUndoNotice, showDossierUndo, DOSSIER_UNDO_MS } from './dossier-undo-notice.mjs';
import { mountToast } from './toast-tray.mjs';
import { noTagMatches } from './dossier-tag-panel.mjs';
import { revealSelection } from './reveal.mjs';
import { glyph } from './glyphs.mjs';
import { clock, dayStart, nextDayStart } from './times.mjs';
import { moveTearGhost, outsideTearBounds, tearPoint } from './window-tear.mjs';
import { attachmentTitle } from './message-preview.mjs';
import { dossierCalendarRows, makeCalendarHeading, DOSSIER_CALENDAR_THRESHOLD } from './dossier-calendar.mjs';

const PAGE = 40;
const rowCursors = new WeakMap();
export const NOTICE_DOCK_ROOT = '@notices';
const ROW = 'button[data-open-dossier]';
const SLEEPING = 'button[data-snoozed-dossier]';
const DOCK_STOP = `${ROW}, ${SLEEPING}, button[data-open-notices], button[data-rail-pin]`;
const ROW_CONTROL = `${ROW}, button[data-open-dossier-unread]`;
const EDITOR = 'input, textarea, select, [contenteditable]';
const refillReleases = (fold, page) => fold.settled && fold.page === page;
const unloadedCount = page => Math.max(0, (page.listCount ?? 0) - page.items.size);

const dockLabel = count => count === undefined ? 'Dossiers' : `Dossiers, ${count} ${count === 1 ? 'dossier' : 'dossiers'}`;

function element(doc, tag, className) {
  const node = doc.createElement(tag);
  if (className) node.className = className;
  return node;
}

// Read the visible rows before a synchronous fold or refill. Keep the first
// survivor at its reading position and let the scrollport clamp at its edges.
function holdScroll(port, selector, clipTo, guardScroll) {
  const candidates = port?.querySelectorAll(selector);
  if (!candidates?.length || !port.getClientRects().length) return null;
  const frame = port.getBoundingClientRect(), clip = clipTo?.getBoundingClientRect();
  const top = Math.max(frame.top + port.clientTop, clip?.top ?? 0, 0);
  const bottom = Math.min(frame.top + port.clientTop + port.clientHeight, clip?.bottom ?? Infinity,
    port.ownerDocument.defaultView.innerHeight);
  const anchors = [], clipped = [];
  for (const row of candidates) {
    const box = row.getBoundingClientRect();
    if (!box.height || box.bottom <= top || box.top >= bottom) continue;
    const choices = box.top >= top && box.bottom <= bottom ? anchors : clipped;
    choices.push({ row, offset: box.top - frame.top });
  }
  if (!anchors.length && !clipped.length) return null;
  const measuredTop = guardScroll ? port.scrollTop : null;
  let heldTop;
  return {
    stillAtMeasuredTop: () => port.isConnected && port.scrollTop === measuredTop,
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

function movingPage(answer) {
  const { moving, notice_count: notices } = answer;
  const items = moving?.items;
  const grouped = notices > 1 ? notices : 0;
  if (!Array.isArray(items) || !Number.isSafeInteger(moving.total) || moving.total < 0 ||
      !Number.isSafeInteger(moving.more) || moving.more < 0 ||
      moving.total + moving.more + grouped !== answer.counts.open ||
      items.length !== Math.min(moving.total, PAGE) ||
      items.some(row => typeof row?.root_id !== 'string' || typeof row.title !== 'string' ||
        !Number.isSafeInteger(row.unread) || row.unread < 0 || (!row.unread && row.stage !== 'Working')) ||
      new Set(items.map(row => row.root_id)).size !== items.length)
    throw Error('The moving dossier list could not be confirmed.');
  return { ...moving, commit_seq: answer.commit_seq };
}

export function dossierWakeTime(ms, now = clock.now()) {
  const when = new Date(ms);
  const today = dayStart(ms) === dayStart(now);
  const time = when.toLocaleTimeString('en-US', { hour: 'numeric',
    ...(today || when.getMinutes() ? { minute: '2-digit' } : {}) });
  if (today) return time;
  if (dayStart(ms) === nextDayStart(now)) return 'Tomorrow ' + time;
  return when.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) + ' ' + time;
}

function dossierPage(tag = null) {
  return { tag, items: new Map(), snoozed: [], cursor: null, moreRequest: null, dirty: true };
}

// The popup and rail share the unfiltered page. A selected tag gives only the
// rail its own page. Exposed rows are metadata until an explicit jump or menu.
export class OpenDossiers {
  constructor({ title, newMessage, read, readCurrent, projectWait = null, jump, jumpUnread, restore, menu, snoozeMenu, trash, undo, failed,
    mayMove, planMove, writeMove, prepareJoin,
    focusKept, headerVisible, quietDossier, centeredDossier, currentChanged, tearLayer, openWindow, openLink, inWindow, chooseView, rowsChanged, feedInvalidated, openNotices,
    calendarKey = null, railView = 'automatic', doc = title.ownerDocument, win = doc.defaultView }) {
    Object.assign(this, { read, readCurrent, jump, jumpUnread, restore, menu, snoozeMenu, trash, undo, failed, mayMove, planMove, writeMove, prepareJoin, focusKept, headerVisible, quietDossier, centeredDossier, currentChanged, tearLayer, openWindow, inWindow, chooseView, rowsChanged, doc, win });
    this.unfiltered = dossierPage();
    this.openNotices = openNotices;
    this.railView = railView;
    this.calendarKey = calendarKey;
    if (calendarKey) {
      try {
        const saved = win.localStorage.getItem(calendarKey);
        if (saved === 'calendar' || saved === 'list') this.calendarChoice = saved === 'calendar';
      } catch { /* The view still works when browser storage is unavailable. */ }
    }
    this.feedInvalidated = feedInvalidated;
    this.openLink = openLink;
    this.archivedFromRail = new Set();
    this.archiveFolds = new Map();
    this.undoNotices = new Map();
    this.placements = new Map();
    this.swipeSerial = 0;
    this.popupEpoch = 0;
    this.sections = new Map();
    this.atLine = new Set();
    this.countAt = -1;
    this.epoch = 0;
    this.media = win.matchMedia('(max-width: 760px)');
    this.desktopPointer = win.matchMedia('(any-pointer: fine)');
    this.pointerListeners = new AbortController();
    const gesture = { signal: this.pointerListeners.signal, capture: true };
    doc.addEventListener('pointermove', event => this.movePointerSwipe(event), gesture);
    doc.addEventListener('pointerup', event => this.endPointerSwipe(event), gesture);
    doc.addEventListener('pointercancel', event => this.endPointerSwipe(event), gesture);
    doc.addEventListener('lostpointercapture', event => {
      if (this.pointerSwipe?.row === event.target) this.endPointerSwipe(event);
    }, gesture);
    win.addEventListener('blur', () => this.cancelPointerSwipe(), { signal: this.pointerListeners.signal });
    this.projectWait = projectWait;
    this.button = element(doc, 'button', 'open-dossiers-count');
    this.button.id = 'open-dossiers-count';
    this.button.type = 'button';
    this.button.hidden = true;
    this.button.setAttribute('aria-haspopup', 'dialog');
    this.button.setAttribute('aria-expanded', 'false');
    this.button.setAttribute('aria-controls', 'open-dossiers-popup');
    this.popup = element(doc, 'dialog', 'open-dossiers-popup');
    this.popup.id = 'open-dossiers-popup';
    this.popup.setAttribute('aria-label', 'Dossiers');
    const heading = this.heading = element(doc, 'h2', 'dock-heading');
    heading.append(glyph('dossier', doc, 13), 'Dossiers');
    heading.tabIndex = -1;
    this.popList = this.list();
    this.said = this.speech();
    this.popupSaid = this.speech();
    this.popupHead = element(doc, 'div', 'open-dossiers-head');
    this.popupControls = element(doc, 'span', 'dossier-dock-controls');
    this.popupHead.append(heading, this.popupControls);
    if (newMessage) {
      // Keep the original composer trigger (and its two borrowed drawings)
      // with this page while the rail itself survives navigation.
      this.newMessage = newMessage;
      newMessage.dataset.pagePart = '';
      newMessage.className = 'floating-window-action new-dossier-action';
      newMessage.setAttribute('aria-label', 'New dossier');
      const create = this.popupCreate = element(doc, 'button', newMessage.className);
      create.type = 'button';
      create.setAttribute('aria-label', 'New dossier');
      create.setAttribute('aria-haspopup', 'dialog');
      create.setAttribute('aria-controls', 'new-message-sheet');
      create.append(glyph('new-dossier', doc));
      this.popupControls.append(create);
    }
    if (this.calendarKey) {
      this.popupCalendar = this.calendarButton();
      this.popupControls.append(this.popupCalendar);
    }
    this.popup.append(this.popupHead, this.popList.box, this.popupSaid);
    title.after(this.button, this.popup, this.said);
    this.button.onclick = () => this.popup.open ? this.close(true) : this.open(heading);
    const cancel = event => { event.preventDefault(); this.close(true); };
    this.popup.addEventListener('cancel', cancel);
    this.popup.addEventListener('keydown', event => {
      const row = event.target.closest?.(ROW);
      if (row) this.moveShortcut(event, row);
    }, true);
    this.onPointer = event => {
      if (this.keptSwipe) this.keptSwipe.focus = false;
      this.finishWheel();
      if (event.isTrusted && event.pointerType === 'mouse') {
        const { clientX, clientY } = event;
        this.mousePosition = { clientX, clientY };
      }
      if (!this.popup.open || (this.button.contains(event.target) || this.pinnedButton?.contains(event.target))) return;
      if (!this.popup.contains(event.target) || event.target === this.popup && this.media.matches) this.close(false);
    };
    this.onKey = event => {
      if (this.keptSwipe) this.keptSwipe.focus = false;
      if (event.key === 'Escape' && this.pointerSwipe?.dragged) {
        this.cancelPointerSwipe();
        event.preventDefault();
        event.stopImmediatePropagation();
        return;
      }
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
      const swipe = this.keptSwipe;
      if (swipe && target !== swipe.row && !(swipe.pending && target === swipe.startFocus)) swipe.focus = false;
      if (!this.ringedDossier) return;
      const inList = this.popList.box.contains(target) || this.rail?.list.box.contains(target);
      if (inList) this.markRailFocus();
      else this.ringRailDossier(null);
    };
    this.onResize = () => { this.watchSections(); if (this.popup.open && !this.media.matches) this.position({ force: true }); };
    this.onMedia = () => {
      this.cancelPointerSwipe();
      if (this.popup.open) this.close(true);
    };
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
    // The reading line needs the viewport height only when the first
    // sections can be intersected. Include any added during construction.
    if (win.IntersectionObserver && win.requestAnimationFrame) {
      this.firstWatch = onLayout(win, () => this.watchSections());
    }
  }

  speech() {
    const status = element(this.doc, 'span', 'sr-only');
    status.setAttribute('role', 'status');
    return status;
  }

  announce(words) {
    showLine(this.popup.open ? this.popupSaid : this.said, words);
  }

  hideQuietButton() {
    const button = element(this.doc, 'button', 'open-dossiers-hide');
    button.hidden = true;
    const answer = element(this.doc, 'span', 'open-dossiers-hide-answer');
    button.type = 'button';
    button.setAttribute('aria-label', 'Hide quiet');
    answer.setAttribute('aria-hidden', 'true');
    button.append(glyph('quiet', this.doc, 16), answer);

    const report = (words, spoken = words) => {
      if (!button.isConnected || !this.readCurrent()) return;
      this.clearHideFeedback();
      this.hideFeedbackButton = button;
      answer.textContent = words;
      button.dataset.answered = '';
      this.announce(spoken);
      this.hideFeedbackTimer = this.win.setTimeout(() => this.clearHideFeedback(), 2000);
    };
    button.onclick = async event => {
      event.preventDefault();
      event.stopPropagation();
      if (!this.readCurrent() || button.getAttribute('aria-disabled') === 'true') return;
      button.setAttribute('aria-disabled', 'true');
      try {
        await this.hideDossiers({ quiet: true }, {
          committed: ({ hidden }) => report(hidden ? `${hidden} hidden` : 'Nothing quiet'),
          failed: words => report('Try again', words),
        });
      } catch (error) { this.failed(error); }
      finally { button.removeAttribute('aria-disabled'); }
    };
    return button;
  }

  clearHideFeedback() {
    this.win.clearTimeout(this.hideFeedbackTimer);
    this.hideFeedbackButton?.removeAttribute('data-answered');
    this.hideFeedbackButton = null;
  }

  get calendarDefault() {
    return this.railView === 'calendar' || (this.railView !== 'list' && Boolean(this.automaticCalendar));
  }

  setRailView(view) {
    const before = this.calendarEnabled;
    this.railView = view;
    if (this.calendarEnabled !== before) this.paint();
  }

  get calendarEnabled() {
    return Boolean(this.calendarKey && (this.calendarChoice ?? this.calendarDefault));
  }

  calendarButton() {
    const button = element(this.doc, 'button', 'open-dossiers-calendar');
    button.type = 'button';
    button.setAttribute('aria-label', 'Calendar');
    button.append(glyph('calendar', this.doc, 16));
    button.onclick = event => {
      event.preventDefault();
      event.stopPropagation();
      if (!this.readCurrent()) return;
      const enabled = !this.calendarEnabled;
      this.calendarChoice = enabled === this.calendarDefault ? undefined : enabled;
      try {
        if (this.calendarChoice === undefined) this.win.localStorage.removeItem(this.calendarKey);
        else this.win.localStorage.setItem(this.calendarKey, enabled ? 'calendar' : 'list');
      } catch { /* Keep the choice in this view. */ }
      this.paint();
    };
    return button;
  }

  list(rail = false) {
    const box = element(this.doc, 'div', 'open-dossiers-list');
    const list = element(this.doc, 'ul', 'open-dossiers-rows');
    const note = element(this.doc, 'p', 'open-dossiers-status');
    note.setAttribute('role', 'status');
    const more = element(this.doc, 'button', 'open-dossiers-more quiet');
    more.type = 'button';
    if (rail) more.tabIndex = -1;
    more.hidden = true;
    more.onclick = () => {
      const page = this.pageFor(list);
      if (!page.error) page.moreRequest = { offset: page.items.size, focus: null };
      else page.fullRetries = 0;
      if (page.moreRequest) {
        view.calendarMore = this.calendarEnabled;
        page.moreRequest.focus = this.doc.activeElement === more ? {
          list, more, prior: new Set(page.items.keys()),
        } : null;
      }
      if (page.busy) this.paint();
      else this.load(page);
    };
    box.append(list, note, more);
    const cancelSwipe = this.listenForSwipe(box);
    const cancelMenu = menuDoor(box, target => target.closest?.(`${ROW}, ${SLEEPING}`),
      (row, at) => {
        if (!row.dataset.snoozedDossier) return this.openMenu(row, at);
        this.activeMenu?.close(false);
        if (this.readCurrent()) this.activeMenu = this.snoozeMenu(row, at, row.snooze);
      }, { clearSecondarySelection: true });
    const view = { box, list, note, more, rows: new Map(), cancelMenu, cancelSwipe, pointerOver: false, orderDeferred: false };
    view.applyOrder = () => queueMicrotask(() => {
      if (!box.isConnected || !this.readCurrent() || this.holdsRowOrder(view)) return;
      if (view.orderDeferred) this.paint();
      else if (!rail && this.popup.open && !this.media.matches) this.position();
    });
    const pointerArea = rail ? box : this.popup;
    pointerArea.addEventListener('pointerenter', event => {
      view.pointerOver = event.pointerType !== 'touch';
    });
    pointerArea.addEventListener('pointerleave', () => { view.pointerOver = false; view.applyOrder(); });
    list.addEventListener('focusout', view.applyOrder);
    return view;
  }

  setRailPins(options) {
    this.pins = new RailPins({ ...options, doc: this.doc, failed: this.failed,
      changed: () => this.rail?.list.below.pinsChanged(),
    });
    if (this.rail) this.rail.list.box.prepend(this.pins.section);
    return this.pins;
  }

  mountRail(part, open, visible) {
    finishRailWheel(this.rail?.list.box, false);
    this.rail?.list.cancelSwipe();
    this.rail?.list.cancelMenu();
    this.rail?.list.below.dispose();
    this.rail?.hideQuiet?.remove();
    this.rail?.viewSwitch?.remove();
    this.rail?.controls?.remove();
    const view = this.list(true);
    if (this.pins) view.box.prepend(this.pins.section);
    view.below = this.watchRowsBelow(view, part.disclosure, true);
    const controls = element(this.doc, 'span', 'dossier-dock-controls');
    this.rail = { part, visible, list: view, controls };
    if (this.newMessage) controls.append(this.newMessage);
    if (this.calendarKey) {
      this.rail.calendar = this.calendarButton();
      controls.append(this.rail.calendar);
    }
    part.sum.before(controls);
    if (this.hideDossiers) {
      if (!this.popupHide) {
        this.popupHide = this.hideQuietButton();
        this.popupControls.append(this.popupHide);
      }
      this.rail.hideQuiet = this.hideQuietButton();
      controls.append(this.rail.hideQuiet);
    }
    part.body.append(view.box, view.below.button);
    part.details.hidden = false;
    part.details.open = open || Boolean(this.narrowed);
    part.paintDisclosure();
    this.paintViewMode();
    this.paint(this.holdScroll({ includeRail: false }));
    this.shown({ deferVisibility: true });
  }

  watchRowsBelow({ box, list, more }, fallback, rail = false) {
    const button = element(this.doc, 'button', 'open-dossiers-below quiet');
    button.type = 'button';
    if (rail) button.tabIndex = -1;
    button.hidden = true;
    let cancelUpdate = null, rows = null;
    const measure = () => {
      if (!box.clientHeight) return null;
      const top = box.getBoundingClientRect().top + box.clientTop;
      const edge = top + box.clientHeight + .5;
      rows ??= [...(rail && this.pins ? this.pins.list.children : []), ...list.children, ...(box.querySelector('.snoozed-dossier-rows')?.children ?? [])]
        .filter(row => !row.hidden && !row.matches('.dossier-calendar-heading'));
      // Search ordered row bottoms, including any row clipped at the edge.
      let first = 0, last = rows.length;
      while (first < last) {
        const middle = Math.floor((first + last) / 2);
        if (rows[middle].getBoundingClientRect().bottom <= edge) first = middle + 1;
        else last = middle;
      }
      const row = rows[first];
      if (row) return { top, target: row, focus: row.querySelector(DOCK_STOP), words: `${rows.length - first} more below ↓` };
      if (!more.hidden && more.getBoundingClientRect().bottom > edge) {
        const page = this.pageFor(list);
        const words = page.error ? 'Try again below ↓' : `${unloadedCount(page)} more to show ↓`;
        return { top, target: more, focus: more, words };
      }
      return null;
    };
    const update = () => {
      if (!button.isConnected) { cancelUpdate = null; return; }
      const next = measure();
      const focused = !next && this.doc.activeElement === button;
      const last = focused && box.clientHeight ? (!more.hidden ? more : rows?.at(-1)?.querySelector(ROW)) : null;
      return () => {
        cancelUpdate = null;
        if (!button.isConnected) return;
        if (next && button.textContent !== next.words) button.textContent = next.words;
        if (focused && this.doc.activeElement === button) (last ?? fallback)?.focus({ preventScroll: true });
        if (button.hidden === Boolean(next)) {
          button.hidden = !next;
          if (box === this.popList.box && this.popup.open && !this.media.matches) this.position();
        }
        box.toggleAttribute('data-rows-below', Boolean(next));
      };
    };
    const schedule = () => {
      cancelUpdate ??= afterPaint(this.win, update);
    };
    button.onclick = () => {
      const next = measure();
      if (!next) return;
      const heading = list.querySelector('.dossier-calendar-heading');
      const inset = next.target === more ? 0 : (heading?.offsetHeight ?? 0);
      box.scrollBy({ top: next.target.getBoundingClientRect().top - next.top - inset, behavior: 'instant' });
      next.focus?.focus({ preventScroll: true });
    };
    const size = new this.win.ResizeObserver(schedule);
    size.observe(box);
    size.observe(list);
    const changes = new this.win.MutationObserver(records => {
      if (records.some(({ target }) => target === list || target.parentElement === list)) {
        rows = null;
        schedule();
      }
    });
    changes.observe(list, { childList: true, subtree: true, attributes: true, attributeFilter: ['hidden'] });
    box.addEventListener('scroll', schedule, { passive: true });
    const dispose = () => {
      size.disconnect();
      changes.disconnect();
      box.removeEventListener('scroll', schedule);
      cancelUpdate?.();
      box.removeAttribute('data-rows-below');
      button.remove();
    };
    return { button, schedule, dispose, pinsChanged() { rows = null; schedule(); } };
  }

  open(heading, opener = this.button) {
    if (!this.readCurrent()) return;
    this.popupEpoch++;
    this.popupOpener = opener;
    if (!this.popList.below) {
      const below = this.popList.below = this.watchRowsBelow(this.popList, heading);
      this.popupSaid.before(below.button);
    }
    if (this.media.matches) this.popup.showModal();
    else { this.popup.show(); this.position({ force: true }); }
    this.button.setAttribute('aria-expanded', 'true');
    this.pinnedButton?.setAttribute('aria-expanded', 'true');
    heading.focus({ preventScroll: true });
    this.shown();
  }

  position({ force = false } = {}) {
    // The feed can scroll to preserve what the reader is looking at. Keep the
    // Dock at the same screen position while the reader is using its rows.
    if (!force && this.holdsRowOrder(this.popList)) return;
    const box = (this.popupOpener ?? this.button).getBoundingClientRect();
    const width = this.popup.offsetWidth;
    this.popup.style.top = `${Math.max(8, Math.min(box.bottom + 6, this.win.innerHeight - this.popup.offsetHeight - 8))}px`;
    this.popup.style.left = `${Math.max(8, Math.min(box.left, this.win.innerWidth - width - 8))}px`;
  }

  visibleRailRow(id) {
    if (!this.rail?.part.details.open || !this.rail.visible()) return null;
    const row = this.rail.list.rows.get(id)?.button;
    return row?.getClientRects().length ? row : null;
  }

  // The rail owns the current row at release. Only the most recent swipe can
  // give it focus at landing, and a newer interaction keeps its own focus.
  beginKeptSwipe(root) {
    const previous = this.keptSwipe ?? { root: this.current };
    this.setCurrent(root);
    const swipe = this.keptSwipe = { root, previous, pending: true, focus: true, startFocus: this.doc.activeElement };
    const endFlight = () => {
      swipe.pending = false;
      swipe.pageY = this.win.scrollY;
    };
    return {
      land: () => {
        endFlight();
        const row = this.keptSwipe === swipe && swipe.focus && this.readCurrent() && this.visibleRailRow(root);
        if (!row) return;
        swipe.row = row;
        row.focus({ preventScroll: true, focusVisible: true });
        if (this.doc.activeElement !== row) return;
        this.markRailFocus();
        const list = this.rail.list.box, rail = list.closest('#things');
        const { top, height } = list.getBoundingClientRect();
        // Set the inner scroll first, even when the outer rail clips the list.
        revealSelection(row, { margin: 0, scroller: list, viewport: { offsetTop: top, height } });
        if (rail) revealSelection(row, { margin: 0, scroller: rail });
        return row;
      },
      cancel: () => { endFlight(); swipe.focus = false; },
      confirmed: () => { swipe.previous = null; },
      refused: () => {
        swipe.refused = true;
        if (this.keptSwipe !== swipe) return false;
        // An older swipe may have been refused while this one was flying.
        let fallback = swipe.previous;
        while (fallback?.refused) fallback = fallback.previous;
        this.keptSwipe = null;
        this.setCurrent(fallback?.root ?? null);
        return swipe.focus;
      },
    };
  }

  focusHeading() {
    const heading = this.popup.open ? this.heading :
      this.rail?.visible() ? this.rail.part.details.querySelector(':scope > summary') : null;
    const focus = { preventScroll: true, focusVisible: true };
    if (heading?.getClientRects().length) heading.focus(focus);
    if (!heading || this.doc.activeElement !== heading) {
      // The last archive can settle before the header's first count arrives.
      if (this.button.hidden) {
        this.button.textContent = 'Dossiers';
        this.button.setAttribute('aria-label', 'Dossiers');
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
    const opener = this.popupOpener;
    this.popupOpener = null;
    this.popupEpoch++;
    finishRailWheel(this.popList.box, false);
    this.popList.cancelSwipe();
    if (this.activeMenu && this.popup.contains(this.activeMenu.anchor)) this.activeMenu.close(false);
    this.popList.cancelMenu();
    this.popup.close();
    this.popList.pointerOver = false;
    this.popList.below?.dispose();
    this.popList.below = null;
    this.button.setAttribute('aria-expanded', 'false');
    this.pinnedButton?.setAttribute('aria-expanded', 'false');
    if (focus) {
      const control = [opener, this.pinnedButton, this.button].find(button => button?.getClientRects().length);
      control?.focus({ preventScroll: true });
    }
  }

  get railPage() { return this.singleDossier ? this.unfiltered : this.narrowed ?? this.unfiltered; }

  // An empty Map is also the initial state while the first list is in flight.
  get hasFullRows() { return this.unfiltered.listCount !== undefined; }

  // Share the unfiltered Dock's first page, including a refresh already
  // in flight. A closed or filtered rail may never request that page.
  async feedSummary(current) {
    const page = this.unfiltered;
    if (page.loading) await page.loading;
    else if (page.dirty && this.seen(page)) await this.load(page);
    if (!current() || page !== this.unfiltered) return [];
    if (!page.dirty && !page.error && page.listCount !== undefined) {
      if (!page.cursor && page.items.size === page.listCount) return this.fullRows();
      if (page.moving) return page.moving;
    }
    const answer = await this.read({ limit: PAGE, include_moving: true }, current);
    if (!current() || page !== this.unfiltered) return [];
    if (answer.commit_seq < this.countAt) throw Error('The dossier summary has changed.');
    const items = new Map(answer.items.map(row => [row.root_id, row]));
    if (!answer.next_cursor && items.size === (answer.counts.open_dossiers ?? answer.counts.open))
      return this.fullRows(items);
    return movingPage(answer);
  }

  // Only an explicit Show all can request more titles than the summary holds.
  // Never change the reader's filter, position or loaded extent here.
  async wheelhouseRows(current) {
    const page = this.unfiltered;
    // Feed rows can summarize several questions as one. Use the same
    // question counts as the whole card on the caught-up page.
    if (!page.dirty && !page.busy && !page.error && !page.cursor && page.items.size === page.listCount &&
        ![...page.items.values()].some(row => row.wait_counts?.questions)) return this.fullRows();
    const items = new Map();
    let cursor;
    while (current()) {
      const answer = await this.read({ limit: PAGE, one_dossier: true, ...(cursor && { cursor }) }, current);
      if (!current()) break;
      const before = items.size;
      for (const row of answer.items) items.set(row.root_id, row);
      cursor = answer.next_cursor;
      if (!cursor && items.size === (answer.counts.open_dossiers ?? answer.counts.open))
        return this.fullRows(items);
      if (!cursor || items.size === before) throw Error('The full dossier list could not be confirmed.');
    }
    return [];
  }

  queueRows(items, { firstPage = false } = {}) {
    const rows = [];
    for (const row of items) {
      // A new question can reopen a confirmed Archive during the refill.
      // Predict the fold removal for selection only. The rail still waits.
      const fold = this.archiveFolds.get(row.root_id);
      if (fold && !(firstPage && refillReleases(fold, this.unfiltered))) continue;
      rows.push(this.projectWait?.(row) ?? row);
    }
    return rows;
  }

  fullRows(items = this.unfiltered.items) {
    const rows = this.queueRows(items.values());
    const notices = this.openNotices ? this.noticeRows(items) : [];
    if (notices.length < 2) return rows;
    const grouped = new Set(notices.map(row => row.root_id));
    const unread = notices.reduce((count, row) => count + row.unread, 0);
    const unreadThrough = notices.find(row => row.unread)?.notice.seq;
    return [...rows.filter(row => !grouped.has(row.root_id)),
      { root_id: NOTICE_DOCK_ROOT, title: 'Notices', unread, unread_through: unreadThrough, waits: false }];
  }

  noticeRows(items = this.unfiltered.items) {
    return [...items.values()].filter(row => row.notice && !this.archiveFolds.has(row.root_id) &&
      !this.projectPlacement(row).kept).sort((a, b) => b.notice.seq - a.notice.seq);
  }

  noticeCount() {
    return this.unfiltered.noticeCount ?? this.noticeRows().length;
  }

  async loadNoticeRows() {
    this.finishAddress();
    const page = this.unfiltered;
    if (!this.singleDossier) this.noticesExtent ??= Math.max(page.items.size, PAGE);
    this.noticesLoading = true;
    try {
      while (page === this.unfiltered && this.seen(page) && (page.dirty || page.cursor || page.loading)) {
        await this.load(page);
        if (page.error) throw page.error;
      }
      return this.noticeRows();
    } finally { this.noticesLoading = false; }
  }

  setNoticesOpen(open) {
    this.noticesOpen = open;
    if (!open) {
      const extent = this.noticesExtent, page = this.unfiltered;
      this.noticesExtent = undefined;
      if (!this.singleDossier && extent && page.items.size > extent) {
        page.items = new Map([...page.items].slice(0, extent));
        page.dirty = true;
        this.shown();
      }
    }
    this.paint();
  }

  // A sidebar link can name a question whose root is not held. Its
  // member read and writing recovery run independently of the Dock. Keep
  // the first page available until the address can make its selection.
  holdForAddress(root = null) {
    const page = this.unfiltered;
    if (this.hasFullRows || page.address) return page.address?.release;
    let resolve;
    const ready = new Promise(done => { resolve = done; });
    const address = page.address = { root, ready, release: () => {
      if (page.address === address) page.address = null;
      resolve();
    } };
    return address.release;
  }

  // Restoring a held folder can still need an older, named reply.
  async openBeforeRail(open) {
    const release = this.holdForAddress();
    let opened = false;
    try {
      opened = await open();
      return opened;
    } finally {
      if (release && opened) afterPaint(this.win, release);
      else release?.();
    }
  }

  finishAddress() { this.unfiltered.address?.release(); }

  // A saved message can wait indefinitely on Try again. Keep the
  // selection alive but let the reader choose another row meanwhile.
  releaseForMemberRetry() {
    this.finishAddress();
    this.unfiltered.openFirst?.release?.();
  }

  // Only the opening selection can consume a prefix. The visible Dock,
  // swipes, Notices and subsequent queue choices still share one complete
  // snapshot, including the existing cursor replay and retry checks.
  async loadForCenter(openFirst) {
    if (this.hasFullRows) return this.loadFullRows();
    const page = this.unfiltered;
    let select, opening;
    // This promise reports the center choice. The list read keeps its
    // own lifetime and error display even when the choice is ready early.
    const selection = new Promise((resolve, reject) => {
      const choose = async (answer, current) => {
        try {
          if (!await openFirst(answer, current)) return;
          resolve(null);
          await new Promise(painted => afterPaint(this.win, painted));
        } catch (error) {
          // A live refill can cancel the suspended read before Try again.
          // Let the full list recheck the saved root in that case.
          if (error?.name !== 'AbortError' || current()) reject(error);
        }
      };
      select = page.openFirst = (answer, current) => {
        if (opening) return;
        // Only the rail waits on this latch. The read keeps its own
        // deadline and can continue through retry after the rail resumes.
        return new Promise(release => {
          select.release = release;
          opening = choose(answer, current).finally(() => {
            opening = null;
            release();
          });
        });
      };
      // Finishing the list during a retry must not start a second restore.
      this.loadFullRows().then(async rows => {
        if (!opening) return rows;
        await opening;
        if (page.openFirst !== select || page !== this.unfiltered) return null;
        return this.loadFullRows();
      }).then(resolve, reject);
    });
    try { return await selection; }
    finally { if (page.openFirst === select) page.openFirst = null; }
  }

  async loadFullRows() {
    this.finishAddress();
    while (this.singleDossier && this.seen(this.unfiltered) &&
           (this.unfiltered.dirty || this.unfiltered.loading)) {
      await this.load(this.unfiltered);
      if (this.unfiltered.error) throw this.unfiltered.error;
    }
    return this.fullRows();
  }

  setSingleDossierMode({ available, enabled }) {
    this.viewSwitchAvailable = available;
    const changed = Boolean(this.singleDossier) !== enabled;
    // Even the first Feed paint needs an explicit false. Passing undefined
    // to toggleAttribute would invert the Dock marker on each repaint.
    this.singleDossier = enabled;
    if (changed) {
      this.finishAddress();
      this.unfiltered = dossierPage();
      if (this.narrowed) this.narrowed = dossierPage(this.narrowed.tag);
      for (const fold of this.archiveFolds.values()) fold.page = fold.rail ? this.railPage : this.unfiltered;
      this.setCurrent(null, true);
      this.ringRailDossier(null);
    }
    this.paintViewMode();
    this.invalidate();
    this.paint();
  }

  makeViewSwitch() {
    const group = element(this.doc, 'span', 'dock-view-switch');
    group.setAttribute('role', 'group');
    group.setAttribute('aria-label', 'Dossier view');
    for (const [enabled, name] of [[true, 'One dossier at a time'], [false, 'Every dossier in the feed']]) {
      const button = element(this.doc, 'button', 'dock-view-button');
      button.type = 'button';
      button.setAttribute('aria-label', name);
      button.dataset.view = enabled ? 'one' : 'feed';
      button.append(element(this.doc, 'span', 'dock-view-icon'));
      button.onclick = event => {
        event.preventDefault();
        event.stopPropagation();
        if (!this.viewChanging && Boolean(this.singleDossier) !== enabled)
          Promise.resolve(this.chooseView(enabled)).catch(this.failed);
      };
      group.append(button);
    }
    return group;
  }

  paintViewMode() {
    for (const button of [this.popupCalendar, this.rail?.calendar]) {
      if (button && button.getAttribute('aria-pressed') !== String(this.calendarEnabled))
        button.setAttribute('aria-pressed', String(this.calendarEnabled));
    }
    // A switchable Dock waits for the reader's preference. A Feed-only
    // Dock has no switch and never receives a mode change.
    const feed = !this.singleDossier && (!this.chooseView || this.viewSwitchAvailable);
    for (const button of [this.popupHide, this.rail?.hideQuiet]) if (button && button.hidden !== !feed) button.hidden = !feed;
    if (!this.viewSwitchAvailable && !this.popViewSwitch) return;
    this.popup.toggleAttribute('data-single-dossier-dock', this.singleDossier);
    this.rail?.part.details.toggleAttribute('data-single-dossier-dock', this.singleDossier);
    if (this.viewSwitchAvailable && !this.popViewSwitch) {
      this.popViewSwitch = this.makeViewSwitch();
      this.popCount = element(this.doc, 'span', 'dock-popup-count');
      this.popupControls.insertBefore(this.popViewSwitch, this.popupCalendar ?? this.popupHide ?? null);
      this.popupHead.append(this.popCount);
    }
    if (this.viewSwitchAvailable && this.rail && !this.rail.viewSwitch) {
      this.rail.viewSwitch = this.makeViewSwitch();
      this.rail.controls.insertBefore(this.rail.viewSwitch, this.rail.calendar ?? this.rail.hideQuiet ?? null);
    }
    for (const group of [this.popViewSwitch, this.rail?.viewSwitch]) {
      if (!group) continue;
      if (group.hidden !== !this.viewSwitchAvailable) group.hidden = !this.viewSwitchAvailable;
      for (const button of group.children) {
        button.setAttribute('aria-pressed', String((button.dataset.view === 'one') === Boolean(this.singleDossier)));
        button.setAttribute('aria-disabled', String(Boolean(this.viewChanging)));
      }
    }
    if (this.popCount) {
      if (this.popCount.hidden !== !this.viewSwitchAvailable) this.popCount.hidden = !this.viewSwitchAvailable;
      const count = this.displayCount(this.count) ?? '';
      if (this.popCount.textContent !== String(count)) this.popCount.textContent = count;
    }
    this.paintPinnedButton();
  }

  mountPinnedButton(host) {
    if (!host || this.pinnedButton) return;
    const button = this.pinnedButton = element(this.doc, 'button', 'pinned-dock-button');
    button.type = 'button';
    button.hidden = true;
    button.setAttribute('aria-haspopup', 'dialog');
    button.setAttribute('aria-controls', this.popup.id);
    button.setAttribute('aria-expanded', 'false');
    button.append(glyph('dossier', this.doc, 18));
    button.onclick = () => this.popup.open ? this.close(true) : this.open(this.heading, button);
    host.append(button);
    this.paintPinnedButton();
  }

  paintPinnedButton() {
    const button = this.pinnedButton;
    if (!button) return;
    if (button.hidden !== !this.singleDossier) button.hidden = !this.singleDossier;
    const words = dockLabel(this.displayCount(this.count));
    if (button.getAttribute('aria-label') !== words) button.setAttribute('aria-label', words);
    button.toggleAttribute('data-new', Boolean(this.unfiltered.noticeUnread) ||
      [...this.unfiltered.items.values()].some(row => row.unread));
  }
  get dirty() { return this.railPage.dirty; }
  get busy() { return this.railPage.busy; }
  get error() { return this.railPage.error; }
  get cursor() { return this.railPage.cursor; }

  titleOf(root) {
    const rail = this.railPage.items.get(root), original = this.unfiltered.items.get(root);
    return attachmentTitle(rail) || rail?.title || attachmentTitle(original) || original?.title;
  }

  pageFor(node) {
    return this.rail?.list.box.contains(node) ? this.railPage : this.unfiltered;
  }

  rowProjection(row) {
    return this.projectPlacement(this.pageFor(row).items.get(row?.dataset.openDossier));
  }

  isLinkClick(event) {
    if (!this.openLink || event.defaultPrevented || event.button !== 0 || !event.detail ||
        !event.metaKey || event.altKey || event.ctrlKey || event.shiftKey) return false;
    const row = event.target.closest?.(ROW);
    return Boolean(row && this.rowProjection(row));
  }

  projectPlacement(row) {
    const title = attachmentTitle(row);
    if (title) row = { ...row, title };
    if (!row?.placement) return row;
    const local = this.placements.get(row.root_id);
    if (!local || row.placement.aside_revision >= local.aside_revision) return row;
    return { ...row, kept: local.through !== null && row.placement.observed_through <= local.through ? true : undefined,
      placement: { ...row.placement, ...local } };
  }

  setTag(tag) {
    if (tag?.key === this.narrowed?.tag.key) return;
    finishRailWheel(this.rail?.list.box, false);
    this.narrowed = tag ? dossierPage(tag) : null;
    // A pending rail fold follows the active page, including the first tag.
    for (const fold of this.archiveFolds.values()) if (fold.rail) fold.page = this.railPage;
    if (!this.singleDossier && !this.popup.open) {
      this.unfiltered.request = null;
      this.unfiltered.loading = null;
      this.unfiltered.busy = false;
      this.unfiltered.moreRequest = null;
      this.unfiltered.dirty = true;
    }
    if (tag && this.rail) {
      this.rail.part.details.open = true;
      this.rail.part.paintDisclosure();
    }
    this.paint();
    this.shown();
  }

  seen(page, measuredRail = null) {
    if (!this.readCurrent() || this.doc.visibilityState !== 'visible') return false;
    return page === this.unfiltered && (this.singleDossier || this.noticesOpen || this.noticesLoading || this.popup.open) ||
      page === this.railPage && this.rail?.part.details.open && (this.rail === measuredRail || this.rail.visible());
  }

  setCount(count, at, hold) {
    if (at < this.countAt) return;
    this.countAt = at;
    this.count = count;
    if (this.calendarKey && count >= DOSSIER_CALENDAR_THRESHOLD) this.automaticCalendar = true;
    if (this.button.hidden) this.button.hidden = false;
    const display = this.displayCount(count);
    const words = `(${display})`, label = dockLabel(display);
    if (this.button.textContent !== words) this.button.textContent = words;
    if (this.button.getAttribute('aria-label') !== label) this.button.setAttribute('aria-label', label);
    this.paint(hold);
  }

  displayCount(count) {
    if (count == null || !this.openNotices) return count;
    const grouped = this.noticeCount();
    if (grouped < 2) return count;
    const ordinary = [...this.unfiltered.items.values()].filter(row => !row.notice).length;
    return Math.max(ordinary + 1, count - grouped + 1);
  }

  invalidate() {
    this.localArchive = null;
    this.unfiltered.dirty = true;
    if (this.narrowed) this.narrowed.dirty = true;
    this.shown();
    // A closed phone rail may never refill its own page.
    if (!this.singleDossier) this.feedInvalidated?.();
  }

  // A live act can beat the HTTP receipt. Hold just one candidate echo
  // for a single center Archive. Other changes still refresh immediately.
  archivedChange(topic, version) {
    const saved = this.localArchive;
    if (saved && topic === saved.topic_id && version === saved.acts_version) return true;
    if (!topic || !Number.isSafeInteger(version) || version <= 0 || this.narrowed ||
        this.archiveFolds.size !== 1) return false;
    const [[id, fold]] = this.archiveFolds;
    if (!fold.center || fold.settled) return false;
    if (fold.echo) return fold.echo.topic === topic && fold.echo.version === version;
    fold.echo = { topic, version };
    // A slow or lost reply must not suppress another device's edit.
    this.win.setTimeout(() => {
      if (this.archiveFolds.get(id) === fold && !fold.settled && this.readCurrent()) this.invalidate();
    }, 1000);
    return true;
  }

  archiveReadingCurrent(answer, trigger, windows) {
    if (windows) {
      let echo;
      for (const { scope, items } of windows) for (const item of items) {
        if (scope.kind !== 'actor' || !['acts', 'waiting'].includes(item.resource_kind) ||
            echo && (echo.resource_id !== item.resource_id || echo.version !== item.version)) return false;
        echo = item;
      }
      return Boolean(echo && this.archivedChange(echo.resource_id, echo.version));
    }
    if (!this.localArchive) return false;
    // A reading-only notification can follow the Archive even when the
    // changes cursor was just opened. An all-read topic has no unread dots
    // to reconcile. Live content, membership and forced reads stay separate.
    return (trigger === 'reading' || trigger === 'commit') &&
      answer.oldest_unread === null && answer.commit_seq >= this.countAt && !this.narrowed &&
      this.count === this.unfiltered.items.size && ![...this.unfiltered.items.values()].some(row => row.unread);
  }

  shown({ deferVisibility = false } = {}) {
    this.queuePage(this.unfiltered, deferVisibility);
    if (this.narrowed && !this.singleDossier) this.queuePage(this.narrowed, deferVisibility);
  }

  queuePage(page, deferVisibility) {
    const needsRead = () => page.dirty || page.moreRequest && !page.error;
    if (!needsRead() || page.queued || page.busy || (!deferVisibility && !this.seen(page))) return;
    page.queued = true;
    afterPaint(this.win, () => {
      page.queued = false;
      if (!needsRead() || page.loading || !this.seen(page)) return;
      const rail = page === this.unfiltered && this.popup.open ? null : this.rail;
      const loadingHold = this.holdLoading(page, { rail, guardScroll: true });
      return () => {
        if (!needsRead()) return;
        // A previous write may have scrolled to reveal the keyboard selection.
        loadingHold?.discardMovedPorts();
        this.load(page, rail, loadingHold);
      };
    });
  }

  load(page, measuredRail = null, loadingHold) {
    if (!this.seen(page, measuredRail)) return;
    if (page.loading) return page.loading;
    const pending = this.readRows(page, loadingHold).finally(() => {
      if (page.loading === pending) page.loading = null;
    });
    page.loading = pending;
    return pending;
  }

  async currentRows() {
    const page = this.railPage;
    while (page === this.railPage && this.seen(page) && (page.dirty || page.busy)) {
      await this.load(page);
      if (page.error) return false;
    }
    return page === this.railPage && this.seen(page) && !page.error;
  }

  async focusFirstKept(still) {
    const rail = this.rail, focus = this.doc.activeElement;
    if (!rail?.visible()) return;
    rail.part.details.open = true;
    rail.part.paintDisclosure();
    const page = this.railPage;
    const current = () => still() && this.rail === rail && this.railPage === page &&
      this.doc.activeElement === focus && this.seen(page);
    while (current() && await this.currentRows() && current()) {
      const row = [...rail.list.list.querySelectorAll(`${ROW}[data-kept]`)]
        .find(button => button.getClientRects().length);
      if (row) {
        row.focus({ preventScroll: true, focusVisible: true });
        revealSelection(row);
        return;
      }
      const cursor = page.cursor;
      if (cursor === null) break;
      page.moreRequest = { offset: page.items.size, focus: null };
      await this.load(page);
      if (page.error || page.cursor === cursor) break;
    }
    if (current()) this.focusHeading();
  }

  holdLoading(page, { rail, guardScroll = false } = {}) {
    // Only the loading note or pager changes before the request resolves.
    // If it will change, take the scroll hold before the batch writes.
    const { words, hideMore, moreWords } = this.listStatus(page, { busy: true, error: null });
    const changes = [this.popList, this.rail?.list].some(view => view && this.pageFor(view.list) === page &&
      (view.words !== words || view.more.hidden !== hideMore || (!hideMore && view.more.textContent !== moreWords)));
    if (changes) return this.holdScroll({ includeRail: rail ? true : undefined, guardScroll });
    return null;
  }

  async readRows(page, loadingHold = this.holdLoading(page)) {
    const requestId = page.request = Symbol();
    const ownsRequest = () => page.request === requestId && (page === this.unfiltered || page === this.narrowed);
    const current = () => ownsRequest() && this.readCurrent();
    // A live change replaces the cursor, but the reader still asked for another page.
    const request = page.moreRequest;
    const append = request && !page.dirty && page.cursor !== null;
    const items = new Map(append ? page.items : []);
    let snoozed = append ? page.snoozed ?? [] : [];
    const full = Boolean((this.singleDossier || this.noticesOpen || this.noticesLoading) && page === this.unfiltered);
    const want = full ? Infinity : request ? request.offset + PAGE : Math.max(page.items.size, PAGE);
    let cursor = append ? page.cursor : null;
    page.error = null;
    page.dirty = false;
    page.busy = true;
    if (loadingHold) this.paint(loadingHold);
    try {
      let answer;
      let noticeCount = page.noticeCount, noticeUnread = page.noticeUnread;
      let moving = append ? page.moving : null;
      do {
        const summary = !cursor && !full && !page.tag && this.feedInvalidated;
        answer = await this.read({ limit: PAGE, ...(cursor && { cursor }),
          ...(summary && { include_moving: true }) }, current, page.tag);
        if (!current()) return;
        if (page.dirty) return;
        if (answer.commit_seq < this.countAt) {
          page.dirty = true;
          return;
        }
        if (!cursor) snoozed = answer.snoozed ?? [];
        if (summary && answer.next_cursor) moving = movingPage(answer);
        for (const row of answer.items) {
          rowCursors.set(row, cursor);
          items.set(row.root_id, row);
        }
        if (Number.isSafeInteger(answer.notice_count)) {
          noticeCount = answer.notice_count;
          noticeUnread = answer.notice_unread;
        }
        if (full && answer.next_cursor && answer.next_cursor.every((value, i) => value === cursor?.[i]))
          throw Error('The Dossiers cursor did not advance.');
        // A short list can beat a slower addressed lookup too. But
        // a known target outside this page, kept or grouped as a Notice
        // needs the normal full-list landing. Don't delay it for marks.
        const address = page.address;
        if (full && !cursor && address && ((!address.root && answer.next_cursor) ||
            answer.items.some(row => (!address.root || row.root_id === address.root) && !row.kept && !row.notice))) {
          await address.ready;
          if (!current() || page.dirty) return;
          if (answer.commit_seq < this.countAt) { page.dirty = true; return; }
        }
        if (full && !cursor && page.openFirst &&
            (answer.next_cursor || items.size === (answer.counts.open_dossiers ?? answer.counts.open))) {
          const valid = () => current() && !page.dirty && answer.commit_seq >= this.countAt;
          await page.openFirst(answer, valid);
          if (!current()) return;
          if (!valid()) { page.dirty = true; return; }
        }
        cursor = answer.next_cursor;
      } while (cursor !== null && items.size < want && this.seen(page));
      if (cursor !== null && items.size < want) page.dirty = true;
      const count = answer.counts.open_dossiers ?? answer.counts.open;
      // A move across a cursor can repeat one root and skip another. Replay
      // the full read before publishing a snapshot that is missing rows.
      if (full && cursor === null && items.size !== count) {
        page.fullRetries = (page.fullRetries ?? 0) + 1;
        if (page.fullRetries > 2) throw Error('The Dossiers list changed while it was being read.');
        page.dirty = true;
      }
      if (!page.dirty) {
        if (full) page.fullRetries = 0;
        // Keep the displayed extent and controls while replaying its pages.
        page.items = items;
        // A snoozed root is never a candidate for the center or Moving.
        page.snoozed = snoozed.filter(row => !items.has(row.root_id));
        const notices = cursor === null ? [...items.values()].filter(row => row.notice) : null;
        page.noticeCount = notices?.length ?? noticeCount;
        page.noticeUnread = notices ? notices.reduce((count, row) => count + row.unread, 0) : noticeUnread;
        let foldHold;
        for (const [root, fold] of this.archiveFolds) {
          if (refillReleases(fold, page)) {
            // paintList removes the departed row or shows it again if it
            // returned, without exposing it between the fold and the refill.
            foldHold = fold.hold;
            this.archiveFolds.delete(root);
          }
        }
        page.cursor = cursor;
        page.moving = cursor ? moving : null;
        page.listCount = count;
        if (page.tag) page.counts = answer.counts;
        if (page.moreRequest === request || cursor === null) page.moreRequest = null;
        // A refill can reopen the scroll range the fold temporarily clamped.
        // Keep the pre-fold anchor unless the reader scrolled or asked for More.
        const refillHold = !request && foldHold?.unchanged() ? foldHold : undefined;
        if (page.tag) this.paint(refillHold);
        else {
          this.setCount(page.listCount, answer.commit_seq, refillHold);
          if (full && (this.noticesOpen || this.singleDossier)) this.rowsChanged?.();
        }
        const focus = request?.focus;
        if (focus && (this.doc.activeElement === focus.more || this.doc.activeElement === this.doc.body)) {
          const next = [...focus.list.querySelectorAll(ROW)].find(row => !focus.prior.has(row.dataset.openDossier));
          next?.focus();
        }
      }
    } catch (error) {
      if (current()) {
        page.error = error;
        if (!append) page.dirty = true;
      }
    } finally {
      if (ownsRequest()) {
        page.busy = false;
        this.paint();
        if (!page.error) this.shown();
      }
    }
  }

  openMenu(row, at) {
    this.cancelPointerSwipe();
    const id = row.dataset.openDossier;
    const item = this.rowProjection(row);
    if (!item || !this.readCurrent()) return;
    this.activeMenu?.close(false);
    const request = this.menuRequest = Symbol();
    const focused = this.doc.activeElement;
    const current = () => this.menuRequest === request && this.readCurrent() && row.isConnected &&
      (this.doc.activeElement === focused || this.doc.activeElement === row || this.activeMenu?.anchor === row) &&
      this.rowProjection(row)?.kept === item.kept;
    this.dismissMoveNotice?.();
    this.dismissMoveNotice = null;
    const selectedText = this.doc.getSelection()?.isCollapsed === false;
    Promise.resolve(this.menu(id, row, at, current, item, () => this.moveItems(row, selectedText))).then(menu => {
      if (this.menuRequest === request && this.readCurrent() && row.isConnected) this.activeMenu = menu;
      else menu?.close(false);
    }).catch(this.failed);
  }

  moveChoice(row, way, { selected = false, selectedText = false } = {}) {
    if (!row.isConnected || !this.readCurrent()) return { reason: 'This dossier is unavailable' };
    if (!this.mayMove?.()) return { reason: 'This topic is read-only' };
    if (selectedText || this.doc.getSelection()?.isCollapsed === false) return { reason: 'Clear the text selection' };
    if (selected) return { reason: 'Move one dossier at a time' };
    if (this.moving) return { reason: 'A move is still saving' };
    if (this.joining) return { reason: 'A join is still saving' };
    if (this.calendarEnabled) return { reason: 'Turn off Calendar to move dossiers' };

    const page = this.pageFor(row), root = row.dataset.openDossier, step = way === 'up' ? -1 : 1;
    const neighbors = () => {
      const ids = [...page.items.keys()], at = ids.indexOf(root);
      return at < 0 ? [] : [root, ids[at + step], ids[at + 2 * step]];
    };
    const neighborhood = neighbors();
    const view = this.popup.contains(row) ? this.popList : this.rail?.list;
    if (view?.orderDeferred) {
      const visible = [...view.list.querySelectorAll(ROW)].map(node => node.dataset.openDossier);
      const at = visible.indexOf(root);
      if (at < 0 || neighborhood[1] !== visible[at + step] || neighborhood[2] !== visible[at + 2 * step])
        return { reason: 'The Dossiers order changed. Choose the move again.' };
    }
    const [, neighbor, beyond] = neighborhood;
    const needsMore = () => way === 'down' && beyond === undefined && page.cursor !== null;
    if (!neighborhood.length) return { reason: 'This dossier is unavailable' };
    if (needsMore()) return { reason: 'Show more dossiers to move down' };
    if (neighbor === undefined) return { reason: way === 'up' ? 'Already at top' : 'Already at bottom' };

    const roots = neighborhood.filter(id => id !== undefined);
    const pending = () => roots.some(id => this.placements.get(id)?.pending || this.archiveFolds.has(id));
    if (pending()) return { reason: 'A dossier change is still saving' };
    const rows = roots.map(id => this.projectPlacement(page.items.get(id)));
    if (page.tag && rows.some(row => row.kept)) return { reason: 'Clear the Dossiers tag to move past closed dossiers' };
    const plan = this.planMove(rows, way);
    const current = () => {
      if (!this.readCurrent() || !this.mayMove() || !row.isConnected || this.pageFor(row) !== page ||
          needsMore() || pending()) return false;
      // A refresh can replace the page during a named placement read. Only
      // changes to this move's neighborhood or its saved places matter.
      const now = neighbors();
      if (neighborhood.some((id, index) => now[index] !== id)) return false;
      return rows.every(saved => {
        const fresh = this.projectPlacement(page.items.get(saved.root_id));
        return fresh.kept === saved.kept && fresh.placement?.order_key === saved.placement?.order_key &&
          fresh.placement?.aside_revision === saved.placement?.aside_revision &&
          fresh.placement?.place_revision === saved.placement?.place_revision;
      });
    };
    return { ...plan, current };
  }

  moveItems(row, selectedText) {
    return ['up', 'down'].map(way => {
      const { reason } = this.moveChoice(row, way, { selectedText });
      return { key: 'move-' + way, label: way === 'up' ? 'Move up' : 'Move down', glyph: way,
        keys: reason ? undefined : way === 'up' ? '⌘↑' : '⌘↓', disabled: Boolean(reason), description: reason ?? '',
        act: () => this.moveDossier(row, way) };
    });
  }

  moveShortcut(event, row, selected = false) {
    const way = { ArrowUp: 'up', ArrowDown: 'down' }[event.key];
    if (!way || event.defaultPrevented || event.isComposing || event.keyCode === 229 || !event.metaKey ||
        event.altKey || event.ctrlKey || this.editorsOwnInput(event.target)) return false;
    event.preventDefault();
    event.stopPropagation();
    if (event.repeat) return true;
    if (!event.shiftKey) void this.moveDossier(row, way, { selected });
    else if (selected) this.moveNotice(row, 'Join one dossier at a time');
    else this.proposeJoin(row, this.joinNeighbor(row, way), way);
    return true;
  }

  // A filtered or held Dock can have different neighbors from the Feed.
  // Follow the rows the reader sees, never the grouped Notices button.
  joinNeighbor(row, way) {
    const rows = [...row.closest('ul').querySelectorAll(ROW)];
    return rows[rows.indexOf(row) + (way === 'up' ? -1 : 1)];
  }

  // Only Core projects the Dock's exact fallback (first prose line, file or
  // picture). Recheck just the pages containing unnamed roots, even by tag.
  async checkJoinTitles(page, rows, current) {
    const cursors = new Set(rows.map(row => rowCursors.get(page.items.get(row.root_id))));
    const titles = new Map();
    for (const cursor of cursors) {
      if (!current()) return false;
      const answer = await this.read({ limit: PAGE, ...(cursor && { cursor }) }, current, page.tag, { whileBusy: current });
      if (!current()) return false;
      for (const item of answer.items) titles.set(item.root_id, attachmentTitle(item) || item.title);
    }
    return rows.every(row => row.title === titles.get(row.root_id));
  }

  async proposeJoin(row, target, way) {
    if (!target) {
      this.moveNotice(row, way === 'up' ? 'No dossier above to join' : 'No dossier below to join');
      return;
    }
    const page = this.pageFor(row), epoch = this.epoch, popupEpoch = this.popupEpoch;
    const current = () => {
      if (epoch !== this.epoch || popupEpoch !== this.popupEpoch || !this.readCurrent() || !this.mayMove?.() ||
          !this.prepareJoin || this.moving || this.doc.getSelection()?.isCollapsed === false ||
          !row.getClientRects().length || !target.getClientRects().length ||
          this.pageFor(row) !== page || this.pageFor(target) !== page || way && this.joinNeighbor(row, way) !== target)
        return null;
      const rows = [this.rowProjection(row), this.rowProjection(target)];
      if (rows.some(item => !item || this.placements.get(item.root_id)?.pending || this.archiveFolds.has(item.root_id)) ||
          rows[0].root_id === rows[1].root_id) return null;
      return { from: rows[0].title, into: rows[1].title, rows,
        token: JSON.stringify(rows.map(item => [item.root_id, item.title, item.kept, item.placement])) };
    };
    const choice = current();
    if (!choice || this.joining) { this.moveNotice(row, 'These dossiers are unavailable to join'); return; }
    this.moveNotice(row, '');
    if (this.joinNotice) this.dismissUndo(this.joinNotice);
    this.menuRequest = null;
    const view = this.popup.contains(row) ? this.popList : this.rail.list;
    let join;
    const unchanged = () => Boolean(join || menu.root.isConnected) && current()?.token === choice.token;
    const menu = this.activeMenu = openDossierJoin({ anchor: row, choice, current, doc: this.doc, awaiting: true,
      onClose: () => { view.joinOpen = false; view.applyOrder(); },
      canRestore: () => Boolean(row.getClientRects().length),
      say: words => { this.moveNotice(row, words); this.invalidate(); },
      commit: () => this.saveJoin(row, target, choice, join).finally(view.applyOrder) });
    view.joinOpen = Boolean(menu);
    if (!menu) return;
    menu.root.classList.add('dock-join-menu');
    try {
      join = await this.prepareJoin(choice.rows, unchanged, rows => this.checkJoinTitles(page, rows, unchanged));
      if (!menu.root.isConnected) return;
      if (!unchanged()) throw Error('The Dossiers list changed. Open Join again.');
      menu.enableJoin();
    } catch (error) {
      if (!menu.root.isConnected) return;
      menu.close(true);
      this.moveNotice(row, error.message, 'trouble');
      this.invalidate();
    }
  }

  async saveJoin(row, target, choice, join) {
    this.joining = row;
    try {
      const undo = await join();
      if (!undo || !this.readCurrent()) return;
      if (this.doc.activeElement === row && target.isConnected) target.focus({ preventScroll: true });
      this.invalidate();
      const notice = this.joinNotice = this.showUndo('Joined into “' + choice.into + '”', undo);
      undo.dismissNotice = () => this.dismissUndo(notice);
    } catch (error) {
      this.moveNotice(row, error.receipt?.error?.message ?? error.message, 'trouble');
      if (this.readCurrent()) this.invalidate();
    } finally {
      this.joining = null;
    }
  }

  moveNotice(row, reason, tone = 'note') {
    if (!row.isConnected || !this.readCurrent()) return;
    this.dismissMoveNotice?.();
    this.dismissMoveNotice = reason ? showDossierUndo(this.doc, reason, null, undefined, undefined, {
      duration: 3200, tone, onNotice: notice => notice.classList.add('dock-move-notice'),
    }) : null;
    if (!row.animate) return;
    for (const motion of row.getAnimations()) if (motion.id === 'dock-move-refused') motion.cancel();
    if (!reason || this.win.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    row.animate([{ translate: '0px' }, { translate: '-3px' }, { translate: '2px' }, { translate: '0px' }],
      { duration: 170, easing: 'ease-out', id: 'dock-move-refused' });
  }

  async moveDossier(row, way, options) {
    const plan = this.moveChoice(row, way, options);
    const view = this.popup.contains(row) ? this.popList : this.rail?.list;
    if (view?.orderDeferred && !this.joining) {
      const hold = this.holdScroll();
      this.paintList(view, { releaseOrder: true });
      hold.restore();
    }
    if (plan.reason) { this.moveNotice(row, plan.reason); return; }
    this.moveNotice(row, '');
    this.moving = true;
    try {
      const reason = await this.writeMove(plan, way);
      if (reason) this.moveNotice(row, reason, 'trouble');
    } catch (error) {
      this.moveNotice(row, error.message, 'trouble');
    } finally {
      this.moving = false;
    }
  }

  editorsOwnInput(target) {
    const active = this.doc.activeElement;
    return target?.closest?.(EDITOR) || active?.closest?.(EDITOR) ||
      (writing(active) && active.closest('dialog') !== this.popup);
  }

  keptRow(target) {
    const row = target?.closest?.(ROW);
    return row?.isConnected && this.readCurrent() && this.rowProjection(row)?.kept === true ? row : null;
  }

  dockShortcut(row, ids = [row.dataset.openDossier]) {
    if (!this.readCurrent() || !row.isConnected || !row.getClientRects().length) return;
    const targets = ids.map(id => {
      const target = id === row.dataset.openDossier ? row : this.rail?.list.rows.get(id)?.button;
      return { id, projection: target && this.rowProjection(target) };
    });
    if (targets.some(target => !target.projection || this.placements.get(target.id)?.pending)) return;
    // A warm swipe changes the center at lift and paints the Dock highlight at landing.
    if (this.singleDossier && targets.length === 1 && targets[0].id === this.centeredDossier?.())
      return this.land(row, false, { action: 'close' });
    const open = targets.filter(target => !target.projection.kept);
    if (!open.length) {
      const closed = targets.filter(target => target.projection.placement?.aside_keep === true);
      if (closed.length) return this.archiveShortcut?.(row, closed.map(target => target.id));
      return;
    }
    if (targets.length === 1) return this.quietDossier(open[0].projection, row);
    return this.hideDossiers?.({ root_ids: open.map(target => target.id) }, {
      committed: ({ hidden }) => { if (hidden) this.announce(`Closed ${hidden} ${hidden === 1 ? 'dossier' : 'dossiers'}`); },
      failed: words => this.announce(words),
    });
  }

  keptKey(event) {
    if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
    const active = this.doc.activeElement, undo = event.key.toLowerCase() === 'z';
    const fromHide = active === this.popupHide || active === this.rail?.hideQuiet;
    const popupRowUndo = undo && this.popup.open && this.popup.contains(active) && active?.matches(ROW_CONTROL);
    const headingUndo = undo && event.target === active && (active === this.button || active === this.heading || fromHide);
    if (!event.metaKey || event.altKey || event.ctrlKey || event.shiftKey || this.editorsOwnInput(event.target) ||
        writing(event.target) && !event.target.closest(ROW_CONTROL) && !headingUndo) return;
    if (undo) {
      if ((fromHide || !active?.closest('#things, #outline, #notebook-sheet-dialog')) && this.undo?.(headingUndo, popupRowUndo)) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
      return;
    }
    if (dossierRailRow(active)) return;
    const focused = active?.closest?.(ROW);
    if (event.key === 'ArrowRight' && focused && this.popup.open && this.popup.contains(focused)) {
      event.preventDefault();
      event.stopImmediatePropagation();
      if (!event.repeat) Promise.resolve(this.dockShortcut(focused)).catch(this.failed);
      return;
    }
    const hovered = (this.popup.open ? this.popList : this.rail?.list)?.box.querySelector(`${ROW}:hover`);
    const row = this.keptRow(focused ?? hovered);
    if (row && event.key === 'Backspace') {
      event.preventDefault();
      event.stopImmediatePropagation();
      if (event.repeat) return;
      Promise.resolve(this.trash(row.dataset.openDossier, row)).catch(this.failed);
    }
  }

  finishWheel(accept = true, caughtOnly = false) {
    return finishRailWheel(this.popList?.box, accept, caughtOnly) ||
      finishRailWheel(this.rail?.list.box, accept, caughtOnly);
  }

  // The center and the rail swipe share one reversible removal. Keep both
  // copies hidden until a matching position or a fresh page confirms it.
  foldArchive(id, row = null, focus = null) {
    const epoch = this.epoch;
    const page = this.unfiltered, items = page.items, saved = items.get(id), countAt = this.countAt;
    const rows = [this.popList, this.rail?.list].map(list => list?.rows.get(id)?.button).filter(Boolean);
    const hold = this.holdScroll();
    const restores = rows.map(button => foldDossierRow(button, focus));
    hold.restore();
    const rail = row ? Boolean(this.rail?.list.list.contains(row)) : Boolean(this.rail && !this.popup.open);
    const fold = { hold, page: rail ? this.railPage : this.unfiltered, rail, center: !row };
    if (this.archiveFolds.get(id)?.echo) this.invalidate();
    this.archiveFolds.set(id, fold);
    const current = () => this.epoch === epoch && this.readCurrent() && this.archiveFolds.get(id) === fold;
    return {
      confirmed: (result, latest) => {
        if (!current()) return;
        // Only consume a known row in a stable projection. A concurrent
        // reply, star, tag filter or list read still needs server ordering.
        if (saved?.placement && !saved.kept && !saved.notice && !this.narrowed && page === this.unfiltered &&
            !page.busy && !page.dirty && page.items === items && items.get(id) === saved &&
            Number.isSafeInteger(page.listCount) && page.listCount >= items.size &&
            result?.changed && result.message_id === id && Number.isSafeInteger(result.acts_version) &&
            (!fold.echo || fold.echo.topic === result.topic_id && fold.echo.version === result.acts_version) &&
            Number.isSafeInteger(result.through) && latest?.through === result.through &&
            saved.placement.observed_through <= result.through && saved.placement.aside_revision < result.aside_revision &&
            latest?.root_id === id && latest.aside_revision === result.aside_revision && latest.below && !latest.trashed &&
            !latest.aside_keep && !latest.starred?.length && latest.at?.messages <= result.through) {
          this.localArchive = { topic_id: result.topic_id, acts_version: result.acts_version };
          fold.index = [...items.keys()].indexOf(id);
          items.delete(id);
          this.archiveFolds.delete(id);
          page.listCount = Math.max(0, page.listCount - 1);
          if (countAt === this.countAt) this.count = page.listCount;
          afterPaint(this.win, () => () => {
            if (this.epoch !== epoch || this.unfiltered !== page || page.items !== items || !this.readCurrent()) return;
            this.setCount(this.count, this.countAt);
            this.rowsChanged?.();
          });
          return;
        }
        fold.settled = true;
        this.invalidate();
      },
      restore: result => {
        if (fold.index !== undefined && result?.through === null && result.message_id === id && this.epoch === epoch &&
            this.readCurrent() && this.unfiltered === page && page.items === items &&
            !this.archiveFolds.has(id) && !items.has(id)) {
          // Undo restores the old rank until the next authoritative read.
          // Archive cleared New, so never resurrect its unread badge.
          const rows = [...items];
          rows.splice(fold.index, 0, [id, { ...saved, unread: 0, unread_through: null,
            placement: { ...saved.placement, aside_revision: result.aside_revision } }]);
          page.items = new Map(rows);
          this.localArchive = null;
          page.listCount++;
          this.setCount(countAt === this.countAt ? page.listCount : this.count, this.countAt);
          this.rowsChanged?.();
          return;
        }
        if (!current()) return;
        this.archiveFolds.delete(id);
        // Leave a later scroll alone when the write returns.
        const anchor = hold.unchanged() ? hold : this.holdScroll();
        for (const restore of restores) restore();
        this.paint();
        anchor.restore();
        if (fold.echo) this.invalidate();
      },
    };
  }

  swipeArchive(target) {
    const row = target?.closest?.(ROW), projection = this.rowProjection(row);
    if (!row?.isConnected || !projection || projection.kept || !this.archiveRow || this.editorsOwnInput(target) ||
        !this.readCurrent()) return null;
    const swipe = ++this.swipeSerial;
    const promisedKeep = projection.starred;
    const act = () => {
      if (!row.isConnected || !row.getClientRects().length || this.rowProjection(row)?.kept ||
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
        const hadFocus = moveFocus && this.doc.activeElement === focus;
        foldState = this.foldArchive(id, row, moveFocus ? focus : null);
        if (hadFocus) {
          expectedFocus = this.doc.activeElement;
          this.markRailFocus();
        }
      };
      let notice;
      this.archiveRow(id, {
        title: projection.title, alive, current, fold, kept: promisedKeep,
        dismissUndo: () => { if (notice) this.dismissUndo(notice); },
        refused: words => { foldState?.restore(); if (current()) this.showUndo(words, null, { tone: 'trouble' }); },
        committed: undo => {
          if (!alive()) return;
          const showArchived = () => {
            notice = this.showUndo(`Archived “${projection.title}”`, undo, { dossierTitle: projection.title });
          };
          if (!promisedKeep) showArchived();
          if (foldState) foldState.confirmed();
          else this.invalidate();
          return kept => {
            if (!alive()) return;
            if (kept !== promisedKeep) {
              if (kept) this.dismissUndo(notice);
              else showArchived();
            }
            if (!kept && promisedKeep && current()) {
              fold(ownsFocus());
              foldState.confirmed();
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

  leftSwipe(target) {
    const row = target?.closest?.(ROW), projection = this.rowProjection(row);
    if (!row?.isConnected || !projection || this.editorsOwnInput(target) || !this.readCurrent()) return null;
    const returning = projection.kept === true;
    const act = () => {
      if (returning && this.keptRow(row) && !this.editorsOwnInput(row))
        this.land(row).catch(this.failed);
    };
    act.drag = dossierSwipeBand(row, { icon: 'back', label: 'Back to the feed', direction: -1, rubber: !returning });
    if (!returning) act.threshold = Infinity;
    return act;
  }

  listenForSwipe(box) {
    box.addEventListener('wheel', event => {
      if (consumeTail(box.ownerDocument, event)) return;
      if (this.editorsOwnInput(event.target)) { this.finishWheel(false); return; }
      wheelSwipe(box, event, (target, across) => {
        if (across > 0) {
          const act = this.leftSwipe(target);
          if (act) act.accepts = distance => distance > 0;
          return act;
        }
        const row = this.keptRow(target);
        if (!row) {
          const act = this.swipeArchive(target);
          if (act) act.accepts = distance => distance < 0;
          return act;
        }
        this.swipeSerial++;
        const act = () => {
          if (this.keptRow(row) && !this.editorsOwnInput(row)) flashKeptRow(row);
        };
        act.accepts = distance => distance < 0;
        return act;
      }, across => across !== 0, { release: true });
      // A trackpad wheel can arrive before the first pointermove in this page.
      if (event.isTrusted && event.defaultPrevented)
        this.pointerPosition = { clientX: event.clientX, clientY: event.clientY, trusted: true };
      if (event.isTrusted && !this.mousePosition)
        this.mousePosition = { clientX: event.clientX, clientY: event.clientY };
    }, { passive: false });

    const cancelSwipe = touchSwipe(box, target => {
      const left = this.leftSwipe(target), right = this.swipeArchive(target);
      if (!left && !right) return null;
      let drag = null;
      const act = across => (across < 0 ? left : right)?.();
      act.accepts = across => across < 0 ? left && left.threshold !== Infinity : Boolean(right);
      act.drag = {
        move(across, ready) {
          const next = (across < 0 ? left : across > 0 ? right : null)?.drag;
          if (drag !== next) drag?.end(false);
          drag = next;
          drag?.move(across, ready);
        },
        stopPreview() { drag?.stopPreview(); },
        end(accepted) { drag?.end(accepted); },
      };
      return act;
    }, across => across !== 0, { suppressShortClick: true });
    box.addEventListener('pointerdown', event => this.startPointerSwipe(box, event, cancelSwipe));
    box.addEventListener('click', event => {
      if (this.swipedBox !== box || !event.detail) return;
      this.swipedBox = null;
      event.preventDefault();
      event.stopPropagation();
    }, true);
    return () => {
      cancelSwipe();
      if (this.pointerSwipe?.box === box) this.cancelPointerSwipe();
    };
  }

  startPointerSwipe(box, event, cancelSwipe) {
    if (!event.isPrimary) { this.cancelPointerSwipe(); return; }
    this.cancelPointerSwipe();
    this.swipedBox = null;
    const touch = event.pointerType === 'touch';
    // A vertical drift can transfer this contact from touchSwipe to a
    // folder drag. Never arm that second path for a consumed touch.
    if (touch && (consumeTail(this.doc, event) || !event.target.closest('.open-dossier-folder'))) return;
    const row = event.target.closest(ROW);
    const projection = row && this.rowProjection(row);
    if (event.button !== 0 || !projection || !this.readCurrent() || this.editorsOwnInput(event.target)) return;
    const surface = this.popup.contains(row) ? this.popup : this.rail?.part.details;
    const tear = Boolean(!touch && surface && this.canTear());
    const join = this.prepareJoin && this.mayMove?.() && !event.shiftKey && !event.ctrlKey &&
      row.getAttribute('aria-selected') !== 'true';
    if (!tear && !join && (touch || !projection.kept)) return;
    const bounds = row.getBoundingClientRect();
    this.pointerSwipe = {
      box, row, surface, tear, join, cancelTouchSwipe: touch && cancelSwipe, id: event.pointerId, x: event.clientX, y: event.clientY, epoch: this.epoch,
      grabX: Math.min(event.clientX - bounds.left, 180), grabY: event.clientY - bounds.top,
    };
  }

  canTear() {
    return this.tearLayer?.isConnected && this.openWindow && !this.media.matches && this.desktopPointer.matches &&
      !this.doc.documentElement.hasAttribute('data-touch-card-tools');
  }

  dropTarget(swipe, event) {
    if (!swipe.join || swipe.epoch !== this.epoch || !this.mayMove()) return null;
    // Pointer capture keeps reporting the source even over a different row.
    const row = this.doc.elementFromPoint(event.clientX, event.clientY)?.closest(ROW);
    return row && row !== swipe.row && swipe.box.contains(row) && this.rowProjection(row) ? row : null;
  }

  movePointerSwipe(event) {
    const swipe = this.pointerSwipe;
    if (swipe?.id !== event.pointerId) return;
    if (!swipe.row.getClientRects().length || !this.readCurrent() || !this.rowProjection(swipe.row)) {
      this.cancelPointerSwipe();
      return;
    }
    const dx = event.clientX - swipe.x, dy = event.clientY - swipe.y;
    if (!swipe.dragged) {
      // Let a horizontal touch keep its archive gesture, even on the folder.
      if (swipe.cancelTouchSwipe) {
        if (Math.hypot(dx, dy) <= 8) return;
        if (Math.abs(dx) > Math.abs(dy)) { this.cancelPointerSwipe(); return; }
        swipe.cancelTouchSwipe();
      }
      const moved = swipe.tear || swipe.join ? Math.hypot(dx, dy) > 6 :
        Math.abs(dx) > 8 && Math.abs(dx) > Math.abs(dy) && Math.abs(dy) < 40;
      if (!moved) return;
      swipe.dragged = true;
      this.win.getSelection()?.removeAllRanges();
      this.activeMenu?.close(false);
      swipe.row.setPointerCapture(event.pointerId);
    }
    const target = this.dropTarget(swipe, event);
    if (target !== swipe.target) {
      swipe.target?.removeAttribute('data-join-target');
      swipe.target = target;
      target?.setAttribute('data-join-target', '');
    }
    if (swipe.tear && this.canTear()) {
      const point = tearPoint(event, swipe);
      const outside = outsideTearBounds(swipe.surface.getBoundingClientRect(), point);
      if (outside && !swipe.ghost) {
        swipe.ghost = element(this.doc, 'div', 'dock-drag-ghost');
        swipe.ghost.setAttribute('aria-hidden', 'true');
        swipe.ghost.textContent = this.rowProjection(swipe.row).title;
        this.tearLayer.append(swipe.ghost);
      }
      if (swipe.ghost) {
        swipe.ghost.hidden = !outside;
        if (outside) moveTearGhost(this.tearLayer, swipe.ghost, point);
      }
    }
    event.preventDefault();
  }

  cancelPointerSwipe() {
    const swipe = this.pointerSwipe;
    if (!swipe) return;
    this.pointerSwipe = null;
    swipe.ghost?.remove();
    swipe.target?.removeAttribute('data-join-target');
    if (!swipe.dragged) return;
    this.swipedBox = swipe.box;
    if (swipe.row.hasPointerCapture(swipe.id)) swipe.row.releasePointerCapture(swipe.id);
  }

  endPointerSwipe(event) {
    const swipe = this.pointerSwipe;
    if (swipe?.id !== event.pointerId) return;
    this.cancelPointerSwipe();
    if (event.type !== 'pointerup' || !swipe.dragged || !this.readCurrent() ||
        (swipe.cancelTouchSwipe && consumeTail(this.doc, event)) ||
        !swipe.row.getClientRects().length || this.editorsOwnInput(swipe.row)) return;

    const point = tearPoint(event, swipe);
    if (swipe.tear && this.canTear() && outsideTearBounds(swipe.surface.getBoundingClientRect(), point)) {
      const root = swipe.row.dataset.openDossier;
      const current = () => this.epoch === swipe.epoch && this.readCurrent() && this.canTear() &&
        Boolean(swipe.row.getClientRects().length && this.rowProjection(swipe.row)?.root_id === root);
      if (current()) Promise.resolve(this.openWindow(root, point, swipe.row, current)).catch(this.failed);
      return;
    }

    const target = this.dropTarget(swipe, event);
    if (target) {
      if (target === swipe.target) this.proposeJoin(swipe.row, target);
      return;
    }
    const across = event.clientX - swipe.x;
    if (Math.abs(across) < 80 || Math.abs(event.clientY - swipe.y) > 40 || !this.keptRow(swipe.row)) return;
    if (swipe.cancelTouchSwipe) commitTouchSwipe(this.doc, event);
    if (across < 0) this.land(swipe.row).catch(this.failed);
    else flashKeptRow(swipe.row);
  }

  showUndo(words, undo, { label = 'Undo ⌘Z', persistent = false, dossierTitle, removed, whenShown,
    tone = undo ? 'done' : 'note', host = this.popup.open ? this.popup : this.doc.body } = {}) {
    const notice = this.toast = dossierUndoNotice(this.doc, words, undo && (() => {
      this.dismissUndo(notice);
      return undo();
    }), label, dossierTitle);
    const toast = mountToast(this.doc, notice, {
      host, tone, undo: Boolean(undo), persistent, duration: persistent ? undefined : DOSSIER_UNDO_MS,
      whenShown: () => whenShown?.(notice),
      removed: () => {
        this.undoNotices.delete(notice);
        if (this.toast === notice) this.toast = [...this.undoNotices.keys()].at(-1) ?? null;
        removed?.();
      },
    });
    if (this.toast === notice) this.undoNotices.set(notice, toast);
    return notice;
  }

  dismissUndo(notice = this.toast) {
    this.undoNotices.get(notice)?.dismiss();
  }

  async land(row, unread = false, { focus = true, action = 'open' } = {}) {
    const id = row.dataset.openDossier, projection = this.rowProjection(row);
    if (!projection || !this.readCurrent() || this.placements.get(id)?.pending) return;
    if (!this.singleDossier && projection.kept === true) return this.restore(projection, row, unread);
    if (!this.singleDossier && !unread && this.headerVisible?.(id)) return this.quietDossier(projection, row);
    this.close(false);
    await (unread ? this.jumpUnread(id) : this.singleDossier ? this.jump(id, undefined, { focus, action }) : this.jump(id));
  }

  closeRailArchiveGap(ids) {
    for (const id of ids) if (this.rail?.list.rows.has(id)) this.archivedFromRail.add(id);
  }

  holdScroll({ includeRail = this.rail?.visible(), guardScroll = false } = {}) {
    const list = includeRail ? this.rail.list.box : null;
    const rail = list?.closest('#things');
    const popup = holdScroll(this.popup?.open ? this.popList.box : null, ROW, null, guardScroll);
    const rows = holdScroll(list, ROW, rail, guardScroll);
    // The outer rail keeps its leading edge at zero. Once scrolled, hold
    // the list's frame separately from the rows in the inner scrollport.
    const railTop = rail?.scrollTop ?? 0;
    const right = railTop ? holdScroll(rail, `.things-head, .things-sec > summary, .open-dossiers-list, .things-list > li,
      .things-thumbs > a, .archive-shelf-head, .shelf-dossier, .archive-trash-action`, null, guardScroll) : null;
    let ports = [popup, rows, right].filter(Boolean);
    return {
      discardMovedPorts: () => { ports = ports.filter(port => port.stillAtMeasuredTop()); },
      restore: () => ports.forEach(port => port.restore()),
      unchanged: () => ports.every(port => port.unchanged()) &&
        Boolean(right || !rail || (rail.isConnected && rail.scrollTop === railTop)),
    };
  }

  paint(hold = this.holdScroll()) {
    this.paintViewMode();
    if (this.rail) {
      const { part } = this.rail;
      const count = (this.railPage.tag ? this.railPage.listCount : this.displayCount(this.count)) ?? '';
      if (part.sum.textContent !== String(count)) part.sum.textContent = count;
    }
    this.paintList(this.popList);
    if (this.rail) {
      const view = this.rail.list;
      let closed = false;
      for (const id of this.archivedFromRail) {
        const row = this.railPage.items.get(id);
        if (!row || row.kept) this.archivedFromRail.delete(id);
        if (!row && view.rows.has(id)) closed = true;
      }
      const paint = () => { this.paintList(view); hold.restore(); };
      if (closed) closeUp(view.list, paint);
      else paint();
    } else hold.restore();
    if (this.popup.open && !this.media.matches) this.position();
  }

  paintRow(controls, row) {
    const shown = this.projectWait?.(row) ?? row;
    paintDossierListRow(controls, shown, this.current === row.root_id,
      { starInTitle: true, inWindow: this.inWindow?.(row.root_id), singleDossier: this.singleDossier });
    // Paint the action from the same projected row as the badge, including on answer feedback.
    if (controls.unread.classList.contains('unread-count')) {
      const showBadge = Boolean(shown.unread || shown.waits);
      if (showBadge) {
        if (controls.unread.dataset.lands !== 'unread') controls.unread.dataset.lands = 'unread';
      } else delete controls.unread.dataset.lands;
      if (controls.unreadAction) {
        if (controls.unreadAction.hidden !== !showBadge) controls.unreadAction.hidden = !showBadge;
        const name = shown.unread ? `Go to first unread in ${row.title}` : `Open ${row.title} with a wait`;
        if (controls.unreadAction.getAttribute('aria-label') !== name)
          controls.unreadAction.setAttribute('aria-label', name);
      }
    }
  }

  syncDossierRow(root) {
    for (const view of [this.popList, this.rail?.list]) {
      const controls = view?.rows.get(root);
      if (controls) {
        const row = this.rowProjection(controls.button);
        if (row) this.paintRow(controls, row);
      }
    }
  }

  holdsRowOrder({ pointerOver, list, joinOpen }) {
    const active = this.doc.activeElement;
    // The question temporarily moves focus off its row. Keep the visible
    // neighbors stable through confirmation, including right after Undo.
    return pointerOver || joinOpen || Boolean(this.joining && list.contains(this.joining)) ||
      list.contains(active) && active.matches(ROW_CONTROL) && active.matches(':focus-visible');
  }

  calendarLayout(view, page, shown, releaseOrder) {
    const sorted = dossierCalendarRows(shown.values(), clock.now());
    const previous = view.calendarLayout;
    if (!releaseOrder && !view.calendarMore && previous?.page === page && previous.rows.length &&
        this.holdsRowOrder(view)) {
      const held = previous.rows.filter(({ row }) => shown.has(row.root_id));
      view.orderDeferred = sorted.length !== held.length || sorted.some(({ row, ms, group }, index) => {
        const kept = held[index];
        return row.root_id !== kept.row.root_id || ms !== kept.ms || group !== kept.group;
      });
      if (view.orderDeferred) {
        const rows = held.map(record => ({ ...record, row: shown.get(record.row.root_id) }));
        const ids = new Set(rows.map(({ row }) => row.root_id));
        // Paint new rows below the held rows. A read should not take a row
        // away from the pointer, even when the newcomer is newer.
        rows.push(...sorted.filter(({ row }) => !ids.has(row.root_id)));
        view.calendarLayout = { page, rows };
        return rows;
      }
    }
    view.calendarLayout = { page, rows: sorted };
    if (!page.busy) view.calendarMore = false;
    return sorted;
  }

  calendarHeadings(view, dates) {
    const headings = view.calendarHeadings ??= new Map();
    const counts = new Map();
    for (const { row, group } of dates) {
      if (this.archiveFolds.has(row.root_id)) continue;
      counts.set(group, (counts.get(group) ?? 0) + 1);
    }
    for (const [group, item] of headings) {
      if (counts.has(group)) continue;
      item.remove();
      headings.delete(group);
    }
    for (const [group, count] of counts) {
      let item = headings.get(group);
      if (!item) {
        item = makeCalendarHeading(this.doc, 'li', group).element;
        headings.set(group, item);
      }
      const badge = item.firstElementChild.lastElementChild;
      if (badge.textContent !== String(count)) badge.textContent = count;
    }
    return headings;
  }

  paintCalendarTime(controls, date) {
    const { button } = controls;
    if (!date?.label) {
      if (controls.calendarTime?.isConnected) {
        controls.calendarTime.remove();
        button.removeAttribute('data-dated');
        button.removeAttribute('aria-description');
      }
      return;
    }
    const node = controls.calendarTime ??= element(this.doc, 'time', 'dossier-calendar-time');
    node.setAttribute('aria-hidden', 'true');
    if (node.parentElement !== button) button.append(node);
    button.toggleAttribute('data-dated', true);
    if (node.textContent !== date.label) node.textContent = date.label;
    const iso = new Date(date.ms).toISOString();
    if (node.dateTime !== iso) node.dateTime = iso;
    if (button.getAttribute('aria-description') !== date.spoken) button.setAttribute('aria-description', date.spoken);
  }

  paintList(view, { releaseOrder = false } = {}) {
    const { list, rows, note, more } = view;
    const page = this.pageFor(list);
    const count = page.tag ? page.listCount : this.count;
    const label = dockLabel(page.tag ? count : this.displayCount(count));
    const before = this.doc.activeElement;
    const noticeCount = this.openNotices && !page.tag ? this.noticeCount() : 0;
    const notices = noticeCount >= 2 ? this.noticeRows() : [];
    const grouped = new Set(notices.map(row => row.root_id));
    const shown = grouped.size ? new Map([...page.items].filter(([id]) => !grouped.has(id))) : page.items;
    let lostFocus = false;
    if (list.getAttribute('aria-label') !== label) list.setAttribute('aria-label', label);
    // Remove rows that have left the list before ordering the survivors.
    // Moving the newly focused neighbor past an archived row would blur it.
    for (const [id, { item, button }] of rows) {
      if (shown.has(id)) continue;
      const menu = this.activeMenu?.anchor === button ? this.activeMenu : null;
      lostFocus ||= Boolean(page.tag && (item.contains(before) || menu?.root?.contains(before)));
      menu?.close(false);
      if (item.contains(this.doc.activeElement)) {
        if (this.doc.activeElement !== button) button.focus({ preventScroll: true });
        foldDossierRow(button, button, sibling => shown.has(sibling.querySelector(ROW)?.dataset.openDossier));
        this.markRailFocus();
      }
      item.remove();
      rows.delete(id);
    }
    const active = this.doc.activeElement;
    const focused = list.contains(active) && active?.matches(ROW_CONTROL) ? active : null;
    let restoreFocus = focused;
    const ring = focused?.matches(':focus-visible');
    let displayed = shown.values(), heldRanks;
    view.orderDeferred = false;
    const calendar = this.calendarEnabled;
    const dates = calendar ? this.calendarLayout(view, page, shown, releaseOrder) : [];
    if (!calendar) view.calendarLayout = null;
    const headings = calendar || view.calendarHeadings ? this.calendarHeadings(view, dates) : null;
    if (calendar) displayed = dates.map(date => date.row);
    if (!calendar && !this.singleDossier && !releaseOrder && rows.size && this.holdsRowOrder(view)) {
      const pending = new Map(shown), held = [];
      for (const item of list.children) {
        const id = item.querySelector(ROW)?.dataset.openDossier;
        const saved = pending.get(id);
        if (!saved) continue;
        held.push(saved);
        pending.delete(id);
      }
      held.push(...pending.values());
      heldRanks = new Map();
      const placed = new Set();
      for (const { root_id, placement } of held) {
        const previous = rows.get(root_id);
        // A Move or Undo can be confirmed before its rank arrives in the
        // Dock read. Accept that rank while retaining ranks from live replies
        // in the same read until the pointer or focus leaves the Dock.
        if (placement?.place_revision > previous?.placeRevision) {
          heldRanks.set(root_id, placement.order_key);
          placed.add(root_id);
        } else heldRanks.set(root_id, previous?.orderKey ?? -Infinity);
      }
      if (placed.size) {
        const canonical = new Map([...shown.keys()].map((id, index) => [id, index]));
        const lastByRank = new Map(), heldTies = new Set();
        for (const { root_id } of held) {
          if (placed.has(root_id)) continue;
          const rank = heldRanks.get(root_id), index = canonical.get(root_id);
          if (index < lastByRank.get(rank)) heldTies.add(rank);
          lastByRank.set(rank, index);
        }
        // Core's order settles a shared rank on Undo. If other rows at
        // that rank already hold their own tie order, keep that order.
        held.sort((a, b) => heldRanks.get(b.root_id) - heldRanks.get(a.root_id) ||
          (heldTies.has(heldRanks.get(a.root_id)) ? 0 : canonical.get(a.root_id) - canonical.get(b.root_id)));
      }
      view.orderDeferred = [...shown.keys()].some((id, index) => id !== held[index].root_id);
      displayed = held;
    }
    let next = list.firstElementChild;
    let dateIndex = 0;
    const placedHeadings = headings && new Set();
    for (const saved of displayed) {
      const row = this.projectPlacement(saved);
      const id = row.root_id;
      if (!rows.has(id)) rows.set(id, this.makeRow(id, view === this.rail?.list));
      const controls = rows.get(id);
      controls.placeRevision = saved.placement?.place_revision;
      controls.orderKey = heldRanks?.get(id) ?? saved.placement?.order_key;
      const folded = this.archiveFolds.has(id);
      if (controls.item.hidden !== folded) controls.item.hidden = folded;
      const date = calendar ? dates[dateIndex++] : null;
      const heading = !folded && headings?.get(date?.group);
      if (heading && !placedHeadings.has(heading)) {
        if (heading !== next) list.insertBefore(heading, next);
        next = heading.nextElementSibling;
        placedHeadings.add(heading);
      }
      this.paintCalendarTime(controls, date);
      controls.button.toggleAttribute('data-kept', row.kept === true);
      const paint = () => this.paintRow(controls, row);
      if (this.projectWait) watchAnswerFeedback(controls.mark, paint);
      else paint();
      if (controls.unreadAction?.hidden && controls.unreadAction === focused) restoreFocus = controls.button;
      if (controls.item !== next) list.insertBefore(controls.item, next);
      next = controls.item.nextElementSibling;
    }
    // A reorder can blur the focused control. When the unread action goes
    // away, its dossier row keeps the place.
    if (restoreFocus && list.contains(restoreFocus) &&
        (this.doc.activeElement === this.doc.body || restoreFocus !== focused && this.doc.activeElement === focused))
      restoreFocus.focus({ preventScroll: true, ...(ring && { focusVisible: true }) });
    if (lostFocus && view.box.isConnected && this.doc.activeElement === this.doc.body)
      (list.querySelector(ROW) ?? this.rail?.part.disclosure)?.focus({ preventScroll: true });
    this.paintNoticesRow(view, noticeCount);
    this.paintSnoozed(view, page.snoozed);
    const { words, hideMore, moreWords } = this.listStatus(page);
    if (view.words !== words) { view.words = words; showLine(note, words); }
    if (more.hidden !== hideMore) more.hidden = hideMore;
    if (!more.hidden && more.textContent !== moreWords) more.textContent = moreWords;
    view.below?.schedule();
  }

  paintSnoozed(view, rows) {
    if (!rows?.length && !view.sleeping) return;
    if (!view.sleeping) {
      const heading = element(this.doc, 'h3', 'snoozed-heading');
      const list = element(this.doc, 'ul', 'open-dossiers-rows snoozed-dossier-rows');
      list.setAttribute('aria-label', 'Snoozed dossiers');
      view.box.append(heading, list);
      view.sleeping = { heading, list, buttons: new Map() };
    }
    const { heading, list, buttons } = view.sleeping;
    heading.hidden = list.hidden = !rows.length;
    const label = `Snoozed · ${rows.length}`;
    if (heading.textContent !== label) heading.textContent = label;
    const live = new Set(rows.map(row => row.root_id));
    for (const [id, button] of buttons) if (!live.has(id)) {
      if (this.activeMenu?.anchor === button) this.activeMenu.close(false);
      button.parentElement.remove();
      buttons.delete(id);
    }
    let next = list.firstElementChild;
    for (const row of rows) {
      const id = row.root_id;
      let button = buttons.get(id);
      if (!button) {
        const item = element(this.doc, 'li');
        button = element(this.doc, 'button', 'open-dossier-row snoozed-dossier-row');
        button.type = 'button';
        if (view === this.rail?.list) button.tabIndex = -1;
        button.dataset.snoozedDossier = id;
        button.append(glyph('clock', this.doc, 14), element(this.doc, 'span', 'open-dossier-title'),
          element(this.doc, 'time', 'snoozed-time'));
        button.onclick = () => {
          if (!this.readCurrent()) return;
          this.close(false);
          this.jump(id, undefined, { snoozed: true }).catch(this.failed);
        };
        item.append(button);
        buttons.set(id, button);
      }
      if (button.snooze?.aside_revision !== row.aside_revision && this.activeMenu?.anchor === button)
        this.activeMenu.close(false);
      button.snooze = row;
      const title = attachmentTitle(row) || row.title;
      const when = dossierWakeTime(row.until_ms);
      const caption = button.querySelector('.open-dossier-title'), time = button.querySelector('time');
      if (caption.textContent !== title) caption.textContent = title;
      if (time.textContent !== when) time.textContent = when;
      const iso = new Date(row.until_ms).toISOString();
      if (time.dateTime !== iso) time.dateTime = iso;
      const label = title + ', snoozed until ' + when;
      if (button.getAttribute('aria-label') !== label) button.setAttribute('aria-label', label);
      if (button.parentElement !== next) list.insertBefore(button.parentElement, next);
      next = button.parentElement.nextElementSibling;
    }
  }

  paintNoticesRow(view, count) {
    const { list } = view;
    if (count < 2) {
      const focused = this.doc.activeElement === view.notices?.button;
      view.notices?.item.remove();
      if (focused) (list.lastElementChild?.querySelector(ROW) ?? this.button).focus({ preventScroll: true });
      return;
    }
    if (!view.notices) {
      const controls = makeDossierListRow(this.doc, 'button', { folder: true });
      const item = element(this.doc, 'li', 'open-notices-row');
      item.append(controls.button);
      controls.button.type = 'button';
      controls.button.dataset.openNotices = '';
      controls.button.onclick = () => {
        if (!this.readCurrent()) return;
        this.close(false);
        Promise.resolve(this.openNotices()).catch(this.failed);
      };
      view.notices = { ...controls, item };
    }
    const unread = this.unfiltered.noticeUnread ?? 0;
    const detail = `${count} posts, no replies`;
    const { item } = view.notices;
    paintDossierListRow(view.notices, { title: 'Notices', stage: detail, unread }, this.noticesOpen,
      { singleDossier: true });
    if (list.lastElementChild !== item) list.append(item);
  }

  setReconnecting(held) {
    if (this.reconnecting === held) return;
    this.reconnecting = held;
    if (this.unfiltered.error || this.railPage.error) this.paint();
  }

  listStatus(page, { busy = page.busy, error = page.error } = {}) {
    if (error && this.reconnecting) return { words: '', hideMore: true };
    const count = page.tag ? page.listCount : this.count;
    const remaining = unloadedCount(page);
    const loadingMore = Boolean(page.moreRequest) && !error;
    const loadingFirst = !page.items.size && count !== 0 && (busy || count === undefined);
    const empty = page.tag ? noTagMatches(page.tag) : 'No dossiers yet.';
    const words = error ? 'Could not load Dossiers.' : loadingMore ? `Loading ${remaining} more…` :
      loadingFirst ? 'Loading Dossiers…' : !page.items.size && !page.snoozed?.length && count === 0 ? empty : '';
    const hideMore = loadingMore || !error && (this.singleDossier || page.cursor === null);
    const moreWords = error ? 'Try again' : `Show ${remaining} more`;
    return { words, hideMore, moreWords };
  }

  makeRow(id, rail) {
    const item = element(this.doc, 'li');
    const controls = makeDossierListRow(this.doc, 'button', { folder: true });
    controls.button.type = 'button';
    controls.button.dataset.openDossier = id;
    // The rail tree gives one row the Tab stop on its next refresh.
    if (rail) controls.button.tabIndex = -1;
    item.append(controls.button);
    if (this.hideDossiers) {
      const action = controls.unreadAction = element(this.doc, 'button', 'open-dossier-unread-action');
      action.type = 'button';
      action.hidden = true;
      action.setAttribute('aria-label', UNREAD_TIP);
      action.dataset.openDossierUnread = id;
      if (rail) action.tabIndex = -1;
      controls.unread.classList.add('unread-count');
      action.append(controls.unread);
      action.onclick = () => this.land(controls.button, true).catch(this.failed);
      item.append(action);
    } else if (rail) {
      controls.unread.classList.add('unread-count');
      controls.button.onkeydown = event => {
        if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.key !== 'Enter' ||
            event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
        const unread = Boolean(this.rowProjection(controls.button)?.unread);
        event.preventDefault();
        event.stopPropagation();
        this.land(controls.button, unread, { action: 'toggle' }).catch(this.failed);
      };
    }
    controls.button.onmousedown = event => {
      if (this.isLinkClick(event)) event.preventDefault();
    };
    controls.button.onclick = event => {
      if (this.isLinkClick(event)) {
        event.preventDefault();
        event.stopPropagation();
        if (this.readCurrent()) this.openLink(id);
        return;
      }
      const unread = !controls.unreadAction && rail && landsOnUnread(event.target, event);
      const toggle = !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey;
      this.land(controls.button, unread, { focus: event.detail === 0, action: toggle ? 'toggle' : 'open' }).catch(this.failed);
    };
    return { item, ...controls };
  }

  setCurrent(id, fromCenter = false) {
    if (this.current === id || this.singleDossier && !fromCenter) return;
    if (this.keptSwipe?.root !== id) this.keptSwipe = null;
    const before = this.current;
    this.current = id;
    for (const view of [this.popList, this.rail?.list]) {
      if (this.singleDossier) {
        for (const root of [before, id]) {
          const controls = view?.rows.get(root);
          const row = controls && this.rowProjection(controls.button);
          if (row) this.paintRow(controls, row);
        }
      } else {
        view?.rows.get(before)?.button.removeAttribute('aria-current');
        view?.rows.get(id)?.button.setAttribute('aria-current', 'true');
      }
    }
    this.currentChanged?.(id);
  }

  markRailFocus() {
    const active = this.doc.activeElement?.dataset;
    const id = active?.openDossier ?? active?.openDossierUnread;
    if (!this.singleDossier && !this.keptSwipe?.pending && (id || !this.railPage.items.size)) this.setCurrent(id ?? null);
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
    this.firstWatch?.();
    this.firstWatch = null;
    this.observer?.disconnect();
    this.atLine.clear();
    if (!this.win.IntersectionObserver) return;
    const height = this.win.innerHeight, third = Math.round(height / 3);
    this.observer = new this.win.IntersectionObserver(entries => {
      for (const entry of entries) {
        if (entry.isIntersecting && this.sections.has(entry.target)) this.atLine.add(entry.target);
        else this.atLine.delete(entry.target);
      }
      if (this.singleDossier) return;
      // The archive redraw is not a new reading position. A later page scroll
      // or an explicit current selection can pick a different dossier.
      if (this.keptSwipe && (this.keptSwipe.pending || this.keptSwipe.pageY === this.win.scrollY)) return;
      if (this.ringedDossier || this.doc.activeElement?.matches('#messages :is(.stack-toggle, .stack-frame-head .stack-name)')) return;
      for (const [node, id] of this.sections) if (this.atLine.has(node)) {
        this.setCurrent(id);
        break;
      }
    }, { rootMargin: `-${third}px 0px -${Math.max(0, height - third - 2)}px 0px` });
    for (const [node] of this.sections) this.observer.observe(node);
  }

  clear(hold, { disposing = false } = {}) {
    this.pins?.clear();
    this.finishAddress();
    this.close(false);
    this.activeMenu?.close(false);
    this.finishWheel(false);
    this.rail?.list.cancelSwipe();
    for (const toast of this.undoNotices.values()) toast.dismiss();
    this.dismissMoveNotice?.();
    this.dismissMoveNotice = null;
    this.clearHideFeedback();
    this.menuRequest = null;
    this.epoch++;
    this.unfiltered = dossierPage();
    this.narrowed = null;
    this.setCurrent(null, true);
    this.ringRailDossier(null);
    this.archivedFromRail.clear();
    this.archiveFolds.clear();
    this.localArchive = null;
    this.placements.clear();
    this.count = undefined;
    this.countAt = -1;
    this.button.hidden = true;
    if (disposing) {
      // WebKit pays for each removal against the outgoing page. Empty just
      // the row lists in one operation each. If a row still has focus, let
      // paintList move focus before it removes that row as usual.
      for (const view of [this.popList, this.rail?.list]) {
        if (!view?.rows.size || view.list.contains(this.doc.activeElement)) continue;
        view.list.replaceChildren();
        view.rows.clear();
        view.calendarHeadings?.clear();
      }
    }
    this.paint(hold);
  }

  dispose() {
    // The rail survives the switch, but there is no old row position to restore.
    this.clear({ restore() {} }, { disposing: true });
    this.pointerListeners.abort();
    this.firstWatch?.();
    this.observer?.disconnect();
    this.said.remove();
    this.pinnedButton?.remove();
    this.newMessage?.remove();
    this.rail?.viewSwitch?.remove();
    this.rail?.controls?.remove();
    this.rail?.list.below.dispose();
    this.rail?.hideQuiet?.remove();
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
