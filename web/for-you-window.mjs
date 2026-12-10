import { choiceControls } from './ask-choice-controls.mjs';
import { AGENT_PALETTE } from './author-colors.mjs';
import { coverAnswers } from './cover-answers.mjs';
import { closeOnOutsideClick } from './dismiss.mjs';
import { FloatingWindow } from './floating-window.mjs';
import { forYouRow } from './for-you-row.mjs';
import { readFailure } from './freshness.mjs';
import { refreshesContent, reloader } from './live.mjs';
import { openMessageMenu } from './message-menu.mjs';
import { routeHref, topicTarget } from './topic-navigation.mjs';

const desktop = '(min-width: 761px) and (pointer: fine)';
const phone = '(max-width: 760px), (pointer: coarse)';
const refreshDelay = 180;
const initialTopicPages = 2;
const settleTime = 220;
const emptyTime = 1500;
const entranceDistance = 12;
const waitSource = item => item.wait.ask_id ?? item.wait.message_id;
const rowId = item => item.release
  ? `release:${item.release.item}`
  : item.root_id;
const plainClick = event => !event.button && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;

function node(doc, tag, className, words = '') {
  const element = doc.createElement(tag);
  element.className = className;
  element.textContent = words;
  if (tag === 'button') element.type = 'button';
  return element;
}

export class ForYouWindow {
  constructor({ layer, phoneAnchor, read, live, reader, nameOf, colorOf, current, boundary, navigate, accept, acknowledge,
    reply, keepReply, changed, dismissed, notice }) {
    Object.assign(this, { layer, phoneAnchor, read, reader, nameOf, colorOf, current, boundary, navigate, accept, acknowledge,
      reply, keepReply,
      changed, dismissed, notice });
    this.doc = layer.ownerDocument;
    this.win = this.doc.defaultView;
    this.desktop = this.win.matchMedia(desktop);
    this.phone = this.win.matchMedia(phone);
    this.motion = this.win.matchMedia('(prefers-reduced-motion: reduce)');
    this.listeners = new AbortController();
    this.rows = new Map();
    this.readRows = new Map();
    this.count = 0;
    this.serial = 0;
    this.reload = reloader(async () => {
      const more = this.wantsMore, seeking = this.seekPending;
      this.wantsMore = this.seekPending = false;
      if (more && this.cursor == null) return;
      if ((!seeking || more) && !await this.load(more ? this.cursor : null, more)) return;
      while (this.needsTopicPage() && this.refreshTimer == null) {
        const cursor = this.cursor;
        --this.scope.searchPages;
        if (!await this.load(cursor) || JSON.stringify(cursor) === JSON.stringify(this.cursor)) break;
      }
    });
    const options = { signal: this.listeners.signal };
    const switchSurface = () => this.switchSurface();
    this.desktop.addEventListener('change', switchSurface, options);
    this.phone.addEventListener('change', switchSurface, options);
    this.win.addEventListener('resize', () => this.place(), options);
    this.win.addEventListener('scroll', () => this.schedulePlace(), { ...options, passive: true });
    this.doc.addEventListener('visibilitychange', () => {
      if (this.doc.visibilityState === 'visible') this.refresh();
    }, options);
    this.stop = live?.listen(event => {
      if (event.kind === 'refused') this.fence();
      else if (refreshesContent(event)) this.refresh();
    });
  }

  switchSurface() {
    const focused = this.doc.activeElement;
    const writing = Boolean(this.list?.querySelector('.card-reply-composer:not([hidden])'));
    const scoped = Boolean(this.scope && (this.sheet?.open || (this.frame && !this.frame.panel.hidden)));
    if (this.phone.matches) {
      const keepWriting = writing && this.frame && !this.frame.panel.hidden && !this.frame.state.folded;
      this.hideWindow();
      this.paint();
      if (scoped || keepWriting) this.openSheet(focused, true);
    } else {
      const keepWriting = writing && this.sheet?.open && this.desktop.matches;
      this.hidePhone();
      if (keepWriting) this.closed = null;
      if (this.desktop.matches) this.paint(scoped || keepWriting);
      else this.hideWindow();
      if ((scoped || keepWriting) && this.frame && !this.frame.panel.hidden) {
        this.frame.state.folded = false;
        this.place();
        if (this.list.contains(focused)) focused.focus({ preventScroll: true });
      }
    }
    this.refresh();
  }

  refresh(delay = refreshDelay) {
    if (!this.available()) return;
    this.wantsMore = this.seekPending = false;
    this.win.clearTimeout(this.refreshTimer);
    this.refreshTimer = this.win.setTimeout(() => {
      this.refreshTimer = null;
      this.reload().catch(() => {});
    }, delay);
  }

  available() {
    return !this.listeners.signal.aborted && (this.phone.matches || this.desktop.matches) &&
      this.current() && this.doc.visibilityState === 'visible';
  }

  readArgs(cursor) {
    return { window: true, releases: true, ...(this.root ? { exclude_root: this.root } : {}),
      ...(this.dismissed.size ? { dismissed: Object.fromEntries(this.dismissed) } : {}), ...(cursor != null ? { cursor } : {}) };
  }

  setCurrent(root) {
    if (root === this.root) return;
    this.root = root;
    ++this.serial;
    for (const row of this.rows.values()) row.element.hidden = !this.showsRow(row);
    this.refresh();
  }

  setTopic(id, title, count) {
    if (this.topic?.id === id && this.topic.title === title && this.topic.count === count) return;
    if (this.scope && this.topic?.id !== id) {
      this.finishScope();
      this.hideSheet();
      this.hideWindow();
    }
    this.topic = { id, title, count };
    if (this.scope) this.paint();
  }

  openTopic(opener) {
    if (!this.available() || !this.topic || this.fenced) return false;
    this.finishScope();
    this.scope = { opener, everywhere: false, searchPages: initialTopicPages };
    this.closed = null;
    opener.setAttribute('aria-expanded', 'true');
    this.win.clearTimeout(this.emptyTimer);
    this.emptyTimer = null;
    if (this.phone.matches) this.openSheet(null, true);
    else {
      const frame = this.frame ?? this.create();
      frame.state.folded = false;
      this.paint();
      if (!frame.panel.hidden) {
        frame.raise();
        frame.title.focus({ preventScroll: true });
      }
    }
    const opened = this.phone.matches ? Boolean(this.sheet?.open) : !this.frame.panel.hidden;
    if (opened) this.seekTopicPage();
    else this.finishScope();
    return opened;
  }

  finishScope(restoreFocus = false) {
    if (!this.scope) return false;
    const { opener } = this.scope;
    this.scope = null;
    opener.setAttribute('aria-expanded', 'false');
    if (!restoreFocus || !opener.isConnected || !opener.getClientRects().length) return false;
    opener.focus({ preventScroll: true });
    return true;
  }

  showScope(everywhere) {
    if (!this.scope || this.scope.everywhere === everywhere) return;
    this.scope.everywhere = everywhere;
    this.paint();
    this.list.parentElement.scrollTop = 0;
    this.seekTopicPage();
  }

  needsTopicPage() {
    return Boolean(this.scope?.searchPages && !this.scope.everywhere && this.cursor != null && this.topic.count &&
      ![...this.rows.values()].some(row => !row.result && !row.item.release && row.item.root_id !== this.root &&
        this.readRows.get(rowId(row.item)) === this.topic.id));
  }

  seekTopicPage() {
    if (!this.needsTopicPage() || this.refreshTimer != null) return;
    this.seekPending = true;
    this.reload().catch(() => {});
  }

  scopeCounts(visible) {
    const topics = visible.filter(row => !row.item.release).map(row => this.readRows.get(rowId(row.item)))
      .filter(topic => topic !== undefined);
    const here = topics.filter(topic => topic === this.topic.id).length;
    const complete = this.loaded && (this.cursor == null || topics.length >= this.count);
    // A dismissed, open or peeled dossier can still count in the header.
    // A partial list shows how many rows it knows about until it can place the rest.
    return { here: complete ? String(here) : `${here}+`,
      elsewhere: complete ? String(Math.max(0, this.count - here)) : `${topics.length - here}+` };
  }

  replyChanged(id) {
    if (id && [...this.rows.values()].some(row => row.superseded && waitSource(row.item) === id)) this.refresh();
  }

  async load(cursor = null, foreground = false) {
    if (!this.available()) return;
    const serial = ++this.serial, root = this.root;
    const same = () => serial === this.serial && this.available() && root === this.root;
    let answer;
    try { answer = await this.read(this.readArgs(cursor), this.listeners.signal, foreground, same); }
    catch (error) {
      if (same() && ['forbidden', 'authority', 'reconnect'].includes(readFailure(error).kind)) this.fence();
      return;
    }
    if (!same()) return;
    if (!Number.isSafeInteger(answer.count) || answer.count < 0 || !Array.isArray(answer.items)) return;
    const next = cursor === null ? new Map() : new Map(this.rows);
    const readRows = cursor === null ? new Map() : this.readRows;
    for (const item of answer.items) {
      const id = rowId(item);
      readRows.set(id, item.topic_id);
      const old = this.rows.get(id);
      if (old) old.listTopic = item.topic_id;
      if (old?.result) {
        next.set(id, old);
        continue;
      }
      const unchanged = old && JSON.stringify(old.item) === JSON.stringify(item);
      if (unchanged || old?.element.querySelector('.card-reply-composer:not([hidden])')) {
        this.keepRow(old, !unchanged);
        next.set(id, old);
      } else next.set(id, this.drawRow(item));
    }
    for (const [id, row] of this.rows) {
      if (next.has(id)) continue;
      if (row.result) next.set(id, row);
      else if (row.element.querySelector('.card-reply-composer:not([hidden])')) {
        this.keepRow(row, true);
        next.set(id, row);
      }
    }
    this.count = answer.count;
    this.cursor = answer.next_cursor;
    this.rows = next;
    this.readRows = readRows;
    this.fenced = false;
    this.loaded = true;
    this.paint();
    return true;
  }

  keepRow(row, superseded) {
    if (Boolean(row.superseded) === superseded) return;
    row.superseded = superseded;
    row.actions.inert = superseded;
    row.status.textContent = superseded ? 'Close this reply to update the wait.' : '';
  }

  create() {
    const frame = this.frame = new FloatingWindow({
      layer: this.layer, label: 'For you', saved: { width: 344, height: 300, folded: true },
      wholeHeader: true, onClose: () => this.close().catch(this.notice), onMore: anchor => this.more(anchor), changed: () => this.place(),
    });
    frame.panel.classList.add('for-you-window');
    frame.closeButton.setAttribute('aria-label', 'Close For you');
    frame.more.setAttribute('aria-label', 'For you window actions');
    frame.undock = () => { this.docked = false; };
    frame.dockedPosition = (width, height) => this.docked ? this.position(width, height) : null;
    this.docked = true;
    this.mountRows(frame.body);
    this.layer.append(frame.panel);
    if (this.win.ResizeObserver) {
      this.sizes = new this.win.ResizeObserver(() => this.schedulePlace());
      for (const element of this.boundary().observe) this.sizes.observe(element);
      this.sizes.observe(this.list);
    }
    return frame;
  }

  mountRows(body) {
    if (!this.list) {
      this.scopeBar = node(this.doc, 'div', 'for-you-scope');
      this.scopeBar.setAttribute('role', 'group');
      this.scopeBar.setAttribute('aria-label', 'Show For you');
      this.topicButton = node(this.doc, 'button', '');
      this.topicButton.onclick = () => this.showScope(false);
      this.topicName = node(this.doc, 'span', 'for-you-scope-topic');
      this.topicTally = node(this.doc, 'span', '');
      this.topicButton.append(this.topicName, this.topicTally);
      this.everywhereButton = node(this.doc, 'button', '');
      this.everywhereButton.onclick = () => this.showScope(true);
      this.scopeBar.append(this.topicButton, this.everywhereButton);
      this.topicHeading = node(this.doc, 'h3', 'for-you-group');
      this.elsewhereHeading = node(this.doc, 'h3', 'for-you-group');
      this.list = node(this.doc, 'div', 'for-you-list');
      this.empty = node(this.doc, 'p', 'for-you-empty', 'Nothing needs you');
      this.empty.setAttribute('role', 'status');
      this.moreRows = node(this.doc, 'button', 'for-you-more', 'Show more');
      this.moreRows.onclick = async () => {
        if (this.cursor == null || this.moreRows.disabled) return;
        this.moreRows.disabled = true;
        try {
          if (this.refreshTimer != null) {
            this.win.clearTimeout(this.refreshTimer);
            this.refreshTimer = null;
            await this.reload();
          }
          if (!this.available() || this.cursor == null) return;
          this.wantsMore = true;
          await this.reload();
        } finally { this.moreRows.disabled = false; }
      };
    }
    if (this.list.parentNode !== body) body.append(this.scopeBar, this.list, this.empty, this.moreRows);
  }

  makeChip() {
    this.chip = node(this.doc, 'button', 'for-you-chip');
    this.chip.hidden = true;
    this.chip.setAttribute('aria-haspopup', 'dialog');
    this.chip.setAttribute('aria-controls', 'for-you-sheet');
    this.chip.setAttribute('aria-expanded', 'false');
    this.chip.onclick = () => this.openSheet();
    this.phoneAnchor.after(this.chip);
  }

  makeSheet() {
    const sheet = node(this.doc, 'dialog', 'for-you-sheet');
    sheet.id = 'for-you-sheet';
    sheet.setAttribute('aria-labelledby', 'for-you-sheet-title');
    const header = node(this.doc, 'header', 'for-you-sheet-head');
    this.sheetTitle = node(this.doc, 'h2', '');
    this.sheetTitle.id = 'for-you-sheet-title';
    this.sheetTitle.tabIndex = -1;
    this.sheetMore = node(this.doc, 'button', 'for-you-sheet-more', '⋯');
    this.sheetMore.setAttribute('aria-label', 'For you sheet actions');
    this.sheetMore.setAttribute('aria-haspopup', 'menu');
    this.sheetMore.onclick = () => this.more(this.sheetMore);
    const closer = node(this.doc, 'button', 'for-you-sheet-close', '✕');
    closer.setAttribute('aria-label', 'Close For you');
    const close = () => this.closeSheet().catch(this.notice);
    closer.onclick = close;
    sheet.addEventListener('cancel', event => {
      if (event.defaultPrevented) return;
      event.preventDefault();
      close();
    });
    this.stopOutsideSheet = closeOnOutsideClick(sheet, close, this.win);
    header.append(this.sheetTitle, this.sheetMore, closer);
    this.sheetBody = node(this.doc, 'div', 'for-you-sheet-body');
    sheet.append(header, this.sheetBody);
    this.doc.body.append(sheet);
    return sheet;
  }

  openSheet(focused = null, keepWriting = false) {
    if (!this.available() || !this.phone.matches || (!keepWriting && this.chip?.hidden) || this.sheet?.open) return;
    if (!this.chip) this.makeChip();
    this.sheet ??= this.makeSheet();
    this.mountRows(this.sheetBody);
    this.sheet.showModal();
    this.chip.setAttribute('aria-expanded', 'true');
    this.paint();
    (this.list.contains(focused) ? focused : this.sheetTitle).focus({ preventScroll: true });
    this.changed();
  }

  async closeSheet() {
    for (const row of this.rows.values()) {
      if (!row.item.release && !await this.keepReply(row.item)) return;
    }
    if (!this.sheet?.open) return false;
    this.hideSheet();
    const restored = this.finishScope(true);
    if (!restored && !this.chip.hidden) this.chip.focus({ preventScroll: true });
    else if (!restored) {
      const title = this.phoneAnchor.closest('.topic-header')?.querySelector('#topic-title');
      if (title) {
        title.tabIndex = -1;
        title.focus({ preventScroll: true });
      }
    }
    this.changed();
    return true;
  }

  hideSheet() {
    if (!this.sheet?.open) return;
    this.sheet.close();
    this.chip.setAttribute('aria-expanded', 'false');
    this.menu?.close(false);
  }

  hidePhone() {
    if (this.chip) this.chip.hidden = true;
    this.hideSheet();
  }

  paintPhone(first, visible, count) {
    const showChip = Boolean(visible[0]);
    const label = this.count ? `For you · ${this.count}` : 'For you';
    if (showChip && !this.chip) this.makeChip();
    if (this.chip) {
      this.chip.hidden = !showChip;
      if (this.chip.textContent !== label) this.chip.textContent = label;
    }
    if (!this.sheet?.open) return;
    this.sheet.toggleAttribute('data-topic-scope', Boolean(this.scope));
    this.sheetMore.hidden = !this.scope;
    const title = count && count !== '0' ? `For you · ${count}` : 'For you';
    if (this.sheetTitle.textContent !== title) this.sheetTitle.textContent = title;
    this.paintRows(first, visible);
  }

  dockEdge(width) {
    const { right, bottom, below } = this.boundary();
    // Keep both the Send area and the below-feed jump clickable.
    const overlaps = below && right > below.left && right - width < below.right;
    return { right, foot: overlaps ? Math.min(bottom, below.top - entranceDistance) : bottom };
  }

  position(width, height) {
    const { right, foot } = this.dockEdge(width);
    return { x: right - width - 8, y: foot - height - 8 };
  }

  place() {
    const frame = this.frame;
    if (!frame?.panel.isConnected || frame.panel.hidden) return;
    if (this.docked) {
      const { foot } = this.dockEdge(frame.state.width);
      const height = Math.min(Math.max(44, foot - 40), 460,
        frame.header.offsetHeight + this.scopeBar.offsetHeight + this.list.offsetHeight + this.empty.offsetHeight + this.moreRows.offsetHeight + 2);
      frame.place({ height });
    } else frame.place();
    this.changed();
  }

  schedulePlace() {
    if (this.placement) return;
    this.placement = this.win.requestAnimationFrame(() => {
      this.placement = 0;
      this.place();
    });
  }

  paint(keepWriting = false) {
    if (this.fenced || !this.available()) return;
    const visible = [...this.rows.values()].filter(row => !row.result && row.item.root_id !== this.root);
    const shown = this.scope ? visible.find(row => this.inTopic(row)) ?? (this.scope.everywhere ? visible[0] : null) : visible[0];
    const first = shown?.item;
    const count = this.scope && !this.scope.everywhere ? this.scopeCounts(visible).here : this.count;
    if (this.phone.matches) {
      this.paintPhone(first, visible, count);
      return;
    }
    if (this.closed && (!first || visible.some(row => !this.closed.has(this.key(row.item))))) this.closed = null;
    if (first && this.closed) return;
    if ((!this.frame || this.frame.panel.hidden) && !first && !keepWriting && !this.scope) return;
    const frame = this.frame ?? this.create();
    const role = this.scope ? 'dialog' : 'group';
    if (frame.panel.getAttribute('role') !== role) frame.panel.setAttribute('role', role);
    const wasHidden = frame.panel.hidden;
    frame.panel.hidden = false;
    if (wasHidden || !this.shown) {
      this.shown = true;
      if (!this.motion.matches) frame.panel.animate([{ translate: `0 ${entranceDistance}px`, opacity: 0 }, { translate: '0 0', opacity: 1 }], 180);
    }
    if (first || this.scope) {
      this.win.clearTimeout(this.emptyTimer);
      this.emptyTimer = null;
      frame.setName(count && count !== '0' ? `For you · ${count}` : 'For you');
      const peek = first ? (first.release ? first.wait.text : `${this.nameOf(first.wait.author_id)}: ${first.wait.text}`) : '';
      const byline = peek ? ` — ${peek}` : '';
      if (frame.byline.textContent !== byline) frame.byline.textContent = byline;
    } else {
      frame.setName('For you');
      frame.byline.textContent = ' — Nothing needs you';
    }
    this.mountRows(frame.body);
    this.paintRows(first, visible);
    this.place();
    if (!this.scope && !this.empty.hidden && this.emptyTimer == null && !this.list.querySelector('.card-reply-composer:not([hidden])')) {
      this.emptyTimer = this.win.setTimeout(() => {
        this.emptyTimer = null;
        if (this.empty.hidden || !this.frame) return;
        frame.state.folded = true;
        frame.place();
        if (this.motion.matches) this.hideWindow();
        else frame.panel.animate([{ opacity: 1 }, { opacity: 0 }], 180).finished
          .then(() => { if (!this.empty.hidden) this.hideWindow(); }, () => {});
      }, emptyTime);
    }
  }

  inTopic(row) {
    // An editor can outlive the wait in the list, but keeps its original destination.
    const topic = row.listTopic ?? row.item.topic_id;
    return topic === this.topic?.id;
  }

  showsRow(row) {
    return row.item.root_id !== this.root &&
      (!this.scope || this.scope.everywhere || this.inTopic(row));
  }

  paintRows(first, visible) {
    const { scope } = this;
    const rows = [...this.rows.values()];
    const here = row => this.inTopic(row);
    const elements = rows.map(row => row.element);
    let ordered = elements;
    this.scopeBar.hidden = !scope;
    if (scope) {
      const { here: count, elsewhere } = this.scopeCounts(visible);
      const headings = [[this.topicName, this.topic.title], [this.topicTally, ` · ${count}`],
        [this.everywhereButton, `Everywhere · ${this.count}`],
        [this.topicHeading, `${this.topic.title} · ${count}`],
        [this.elsewhereHeading, `Elsewhere · ${elsewhere}`]];
      for (const [label, words] of headings) {
        if (label.textContent !== words) label.textContent = words;
      }
      this.setScopePressed(this.topicButton, !scope.everywhere);
      this.setScopePressed(this.everywhereButton, scope.everywhere);
      if (scope.everywhere) ordered = [this.topicHeading, ...rows.filter(here).map(row => row.element),
        this.elsewhereHeading, ...rows.filter(row => !here(row)).map(row => row.element)];
    }
    this.empty.hidden = Boolean(first || (scope && (!this.loaded || this.cursor != null)) ||
      rows.some(row => row.result && this.showsRow(row)));
    this.moreRows.hidden = this.cursor == null;
    for (const row of rows) {
      const hidden = !this.showsRow(row);
      if (row.element.hidden !== hidden) row.element.hidden = hidden;
    }
    const focused = this.doc.activeElement;
    for (const [index, element] of ordered.entries()) {
      if (element !== this.list.children[index]) this.list.insertBefore(element, this.list.children[index] ?? null);
    }
    const retained = new Set(ordered);
    for (const element of [...this.list.children]) {
      if (!retained.has(element)) element.remove();
    }
    if (focused !== this.doc.activeElement && this.list.contains(focused) && focused.getClientRects().length)
      focused.focus({ preventScroll: true });
  }

  setScopePressed(button, pressed) {
    const value = String(pressed);
    if (button.getAttribute('aria-pressed') !== value) button.setAttribute('aria-pressed', value);
  }

  key(item) {
    return item.release ? rowId(item) : JSON.stringify([item.root_id, item.cover_revision, waitSource(item), item.wait.revision]);
  }

  drawRow(item) {
    const { doc, reader, nameOf } = this, { wait, release, topic_id: topic, title } = item;
    const place = node(doc, 'span', 'for-you-place');
    const pill = node(doc, 'span', 'for-you-agent', nameOf(wait.author_id));
    const color = this.colorOf(wait.author_id);
    if (AGENT_PALETTE.includes(color)) pill.classList.add('agent-' + color);
    const dot = node(doc, 'span', 'for-you-dot');
    dot.setAttribute('aria-hidden', 'true');
    if (AGENT_PALETTE.includes(item.outcome_color)) dot.classList.add('agent-' + item.outcome_color);
    place.append(pill, dot, node(doc, 'span', 'for-you-topic', item.topic_title));
    const card = forYouRow(doc, { ...wait, dossier_title: title }, null, place);
    const element = node(doc, 'div', 'for-you-list-row');
    element.dataset.dossier = item.root_id;
    if (release) element.dataset.releaseItem = String(release.item);
    element.append(card);
    const entry = { item, element, result: false };
    const currentRow = () => element.isConnected && !entry.result && !entry.superseded && this.rows.get(rowId(item)) === entry;
    const context = { viewer: reader, topicId: topic, nameOf, replyAfterEdit: true,
      current: () => this.available() && currentRow(), otherReply: (_row, opener) => openReply(opener),
      committing: () => receipt => this.settle(entry, receipt.result.choice.option),
      answering: () => (receipt, answer) => {
        if (receipt?.status === 'committed') this.settle(entry, answer === 'yes' ? 'Go ahead' : 'Don’t');
      },
    };
    const body = wait.ask_context?.body?.trim();
    if (body && body !== wait.text) card.append(node(doc, 'p', 'for-you-context', body));
    const status = node(doc, 'span', 'cover-answer-status');
    status.setAttribute('role', 'status');
    const host = node(doc, 'div', 'for-you-reply');
    host.tabIndex = -1;
    const openReply = opener => {
      if (context.current()) this.reply(item, host, opener).catch(error => { status.textContent = error.message; });
    };
    const actions = node(doc, 'div', 'agent-card-wait-actions');
    Object.assign(entry, { actions, status });
    if (release || wait.kind === 'preview') {
      const landing = release || wait.payload_kind === 'release';
      const button = node(doc, 'button', 'cover-answer cover-accept', landing ? 'OK' : '👍 Accept');
      button.onclick = async () => {
        if (!context.current() || button.disabled) return;
        button.disabled = true;
        status.textContent = '';
        try {
          const accepted = release
            ? await this.acknowledge(release, entry.operation ??= crypto.randomUUID())
            : await this.accept(item, button);
          if (accepted) this.settle(entry, landing ? 'OK' : 'Accepted');
        }
        catch (error) { status.textContent = error.message; }
        finally { button.disabled = false; }
      };
      actions.append(button);
    } else {
      const answers = wait.go_ahead && !wait.go_ahead_changed
        ? coverAnswers(doc, wait, context)
        : choiceControls(doc, { ...wait, can_close_stale: false }, context);
      if (answers) actions.append(answers);
    }
    if (!release && !actions.querySelector('.ask-choice-other')) {
      const reply = node(doc, 'button', 'ask-choice-chip', 'Reply…');
      reply.onclick = () => openReply(reply);
      actions.append(reply);
    }
    const footer = node(doc, 'footer', 'for-you-footer');
    const link = node(doc, 'a', 'for-you-dossier');
    link.title = title;
    const cue = node(doc, 'span', 'for-you-dossier-cue', '›');
    cue.setAttribute('aria-hidden', 'true');
    link.append('in', node(doc, 'span', 'for-you-dossier-name', title), cue);
    const target = { ...topicTarget(topic, wait.ask_id ?? item.root_id), land: wait.ask_id ? 'question' : 'dossier' };
    link.href = routeHref(target);
    link.onclick = async event => {
      if (!plainClick(event)) return;
      event.preventDefault();
      if (!context.current()) return;
      try {
        if (this.sheet?.open && !await this.closeSheet()) return;
        if (context.current()) this.navigate(target, title, link);
      } catch (error) {
        this.notice(error);
      }
    };
    footer.append(link);
    if (!release) {
      const dismiss = node(doc, 'button', 'for-you-dismiss', '✕');
      dismiss.setAttribute('aria-label', 'Hide this dossier until its cover changes');
      dismiss.onclick = () => {
        if (context.current()) this.keepReply(item).then(kept => {
          if (!kept || !context.current()) return;
          this.dismissed.set(item.root_id, item.cover_revision);
          this.settle(entry, '', false);
        }).catch(error => { status.textContent = error.message; });
      };
      footer.append(dismiss);
    }
    card.append(actions, status, host, footer);
    return entry;
  }

  async settle(row, words, showReceipt = true) {
    if (!row.element.isConnected || row.result || this.fenced) return;
    try {
      if (!row.item.release && !await this.keepReply(row.item)) return;
    } catch (error) {
      this.notice(error);
      return;
    }
    if (!row.element.isConnected || row.result || this.fenced) return;
    row.result = true;
    if (!row.item.release) this.count = Math.max(0, this.count - 1);
    const status = node(this.doc, 'p', 'for-you-result', words ? `✓ ${words}` : '');
    status.setAttribute('role', 'status');
    const focus = row.element.contains(this.doc.activeElement);
    row.element.replaceChildren(status);
    if (focus) (this.sheet?.open ? this.sheetTitle : this.frame?.title)?.focus({ preventScroll: true });
    this.paint();
    const collapse = () => {
      row.element.classList.add('for-you-settled');
      this.win.setTimeout(() => {
        const id = rowId(row.item);
        if (this.rows.get(id) === row) this.rows.delete(id);
        row.element.remove();
        if (!this.listeners.signal.aborted) this.paint();
        this.refresh(0);
      }, this.motion.matches ? 0 : settleTime);
    };
    this.win.setTimeout(collapse, showReceipt ? 650 : 0);
  }

  more(anchor) {
    const items = this.sheet?.open && this.scope
      ? [{ label: 'Show this topic', glyph: 'feed', disabled: !this.scope.everywhere, act: () => this.showScope(false) },
        { label: 'Show everywhere', glyph: 'all', disabled: this.scope.everywhere, act: () => this.showScope(true) }]
      : [{ label: 'Snap back', glyph: 'down', disabled: this.docked, act: () => { this.docked = true; this.place(); } }];
    this.menu = openMessageMenu({ anchor, label: 'For you', selectRow: false, items });
  }

  async close() {
    for (const row of this.rows.values()) {
      if (!row.item.release && !await this.keepReply(row.item)) return;
    }
    this.closed = new Set([...this.rows.values()].filter(row => !row.result).map(row => this.key(row.item)));
    this.hideWindow();
    this.finishScope(true);
  }

  hideWindow() {
    this.menu?.close(false);
    if (this.frame) this.frame.panel.hidden = true;
    this.changed();
  }

  fence() {
    this.fenced = true;
    ++this.serial;
    this.finishScope();
    this.hidePhone();
    this.hideWindow();
  }

  dispose() {
    this.listeners.abort();
    this.finishScope();
    this.stop?.();
    this.win.clearTimeout(this.refreshTimer);
    this.win.clearTimeout(this.emptyTimer);
    if (this.placement) this.win.cancelAnimationFrame(this.placement);
    this.sizes?.disconnect();
    this.stopOutsideSheet?.();
    this.menu?.close(false);
    this.frame?.panel.remove();
    this.sheet?.remove();
    this.chip?.remove();
    this.rows.clear();
  }
}
