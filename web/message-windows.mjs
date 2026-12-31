import { isDismissOnlyMessage } from './question-state.mjs';
import { revealCoverDetails } from './cover-sections.mjs';
import { DossierWindowRecord } from './dossier-window-record.mjs';
import { cardIn, opened } from './fold.mjs';
import { paintAwaiting } from './card-reading.mjs';
import { clearChatReply } from './dossier-chat.mjs';
import { raiseWindow } from './floating-window.mjs';
import { glyph } from './glyphs.mjs';
import { holdInteraction, interactionTarget, observeFlowChildren, trackInteractionLayout, watchReadingIntent } from './interaction-anchor.mjs';
import { revisionOf } from './message-edit-writing.mjs';
import { dossierPreview, messagePreview } from './message-preview.mjs';
import { messageWriter } from './message-attribution.mjs';
import { messageFoldSwipe } from './message-fold-swipe.mjs';
import { keyAction } from './pane-keys.mjs';
import { revealSelection } from './reveal.mjs';
import { shownTime, timeNode } from './times.mjs';

const LIMIT = 6;
const cardCanRefuse = error => ['FORBIDDEN', 'NOT_FOUND', 'SOURCE_UNAVAILABLE', 'INVALID_ARGUMENT', 'VIEW_TOO_LARGE']
  .includes(error?.details?.error?.code ?? error?.code);
const MIN_RESIZE_HEIGHT = 160;
const RESIZE_DRIFT = 2;
const LIFETIME = 30 * 24 * 60 * 60 * 1000;
const DESKTOP = '(min-width: 761px) and (any-pointer: fine)';
const clamp = (value, first, last) => Math.min(Math.max(value, first), Math.max(first, last));
const coverKey = id => 'cover:' + id;
const dossierKey = id => 'dossier:' + id;
export const insideMessageAvailable = item => item && !item.withheld && !item.withdrawal && !item.removal && !item.acts?.trashed;

function element(doc, tag, className, words = '') {
  const node = doc.createElement(tag);
  node.className = className;
  node.textContent = words;
  if (tag === 'button') node.type = 'button';
  return node;
}

export function insideReplyActions(doc, own, { thumb, reply: openReply }) {
  const reply = element(doc, 'button', 'message-window-reply');
  reply.setAttribute('aria-label', 'Reply');
  reply.append(glyph('reply', doc, 18));
  const footerActions = element(doc, 'div', 'message-window-footer-actions');
  reply.hidden = footerActions.hidden = own;
  const thumbs = element(doc, 'div', 'message-window-thumbs');
  footerActions.append(thumbs, reply);
  footerActions.onclick = event => event.stopPropagation();
  thumbs.onclick = event => {
    const control = event.target.closest('button[data-react=thumb]');
    if (control && control.getAttribute('aria-disabled') !== 'true') thumb();
  };
  reply.onclick = () => openReply(reply);
  return { footerActions, thumbs, reply };
}

// A placeholder occupies the existing feed slot while the original entry
// lives in the window. No card, editor or message bytes are copied.
export class MessageWindows {
  constructor({ layer, list, instanceId, viewer, topicId, current, messages, entry, materialize,
    layout, nameOf, unread, writing = () => false, more, update, reply, expand, paintThumb, thumb, placeReply, moving, returned, shown, load, earlier, read, notice, openDossier, coverUpdate, paintAuthor, paintFold, starMessage, messageStarred, foldMessage, peekMessage, starredFoldDrag, clearStarredFold, markDossierDone, undo, paintAgentPill, closeAgentCard, dossierWindowChanged, windowsChanged = () => {} }) {
    Object.assign(this, { layer, list, topicId, viewer, current, messages, entry, materialize, layout, nameOf, unread, writing,
      more, update, reply, expand, paintThumb, thumb, placeReply, moving, returned, shown, load, earlier, read, notice, openDossier, coverUpdate, paintAuthor, paintFold, starMessage, messageStarred, foldMessage, peekMessage, starredFoldDrag, clearStarredFold, markDossierDone, undo, paintAgentPill, closeAgentCard, dossierWindowChanged, windowsChanged });
    this.storageKey = 'theseus-message-windows:' + JSON.stringify([instanceId, viewer]);
    this.doc = layer.ownerDocument;
    watchReadingIntent(this.doc);
    this.win = this.doc.defaultView;
    this.desktop = this.win.matchMedia(DESKTOP);
    this.windows = new Map();
    this.moved = new Map();
    this.coverTearouts = new Map();
    this.coverSheets = new WeakMap();
    this.unrestored = new Map();
    this.pendingScrollLines = new Set();
    this.listeners = new AbortController();
    const options = { signal: this.listeners.signal };
    for (const surface of [list, layer]) surface.addEventListener('pointerdown', event => this.press(event), options);
    this.doc.addEventListener('pointermove', event => this.travel(event), options);
    for (const kind of ['pointerup', 'pointercancel', 'lostpointercapture']) {
      this.doc.addEventListener(kind, event => {
        // A pill starts with capture for a still press. A drag transfers it to the layer.
        if (kind !== 'lostpointercapture' || event.target === this.layer) this.release(event.pointerId);
      }, options);
    }
    this.win.addEventListener('blur', () => {
      if (this.gesture) this.release(this.gesture.pointer);
    }, options);
    this.doc.addEventListener('click', event => {
      if (this.dragClick && event.detail > 0 && (event.pointerId === this.dragClick || event.pointerId === undefined)) {
        this.dragClick = null;
        event.preventDefault(); event.stopImmediatePropagation();
      }
    }, { ...options, capture: true });
    this.layer.addEventListener('scroll', event => {
      const body = event.target;
      if (!body.classList?.contains('message-window-body')) return;
      this.syncScrollLine(body);
      this.scheduleReading();
    }, { ...options, capture: true, passive: true });
    this.doc.addEventListener('selectionchange', () => {
      for (const { record } of this.windows.values()) record?.settleGrouping();
    }, options);
    this.layer.addEventListener('focusin', event => {
      const index = this.moved.get(event.target.closest('[data-floating-entry]')?.dataset.id)?.window
        ?? this.windows.get(event.target.closest('.message-window')?.dataset.windowKey);
      if (index) this.front(index);
    }, options);
    this.layer.addEventListener('keydown', event => {
      if (event.defaultPrevented || event.isComposing) return;
      const panel = event.target.closest('.message-window');
      if (!panel) return;
      if (event.key === 'Escape' && !this.doc.querySelector('dialog[open], .message-menu-list')) {
        event.preventDefault(); event.stopPropagation(); this.close(panel.dataset.windowKey, true);
        return;
      }
      if (this.doc.querySelector('dialog[open]:not([data-card-reply]), .message-menu-list')) return;
      const action = keyAction(event);
      if (action === 'undo' && this.undo) {
        event.preventDefault(); event.stopPropagation(); this.undo();
        return;
      }
      if (action === 'open-all' && this.markDossierDone && !event.repeat && event.keyCode !== 229) {
        const cover = event.target.closest('[data-cover-window-source]');
        const entry = event.target.closest('[data-floating-entry]');
        const index = this.windows.get(panel.dataset.windowKey);
        const id = cover === event.target ? cover?.dataset.coverWindowSource :
          entry && event.target === cardIn(entry) && this.moved.get(entry.dataset.id)?.entry === entry ? entry.dataset.id :
          index?.cover && event.target === index.title ? index.cover.rootId : null;
        if (id && this.eligible(this.messages().get(id)) && this.markDossierDone(id, event.target)) {
          event.preventDefault(); event.stopPropagation();
        }
        return;
      }
      if (action === 'fold-message' && this.foldMessage) {
        const entry = event.target.closest('[data-floating-entry]');
        const id = entry?.dataset.id, card = entry && cardIn(entry);
        if (entry && event.target === card && !card.hasAttribute('data-card-edit') &&
            this.moved.get(id)?.entry === entry && this.eligible(this.messages().get(id))) {
          event.preventDefault(); event.stopPropagation(); this.foldMessage(id, { focus: true });
        }
      }
    }, options);
    this.win.addEventListener('scroll', event => {
      if (!this.hasWindows) return;
      const at = event.target;
      if (at === this.win || at === this.doc || at.contains?.(this.list) || this.list.contains(at)) this.scheduleReading();
    }, { ...options, capture: true, passive: true });
    this.win.addEventListener('resize', () => {
      for (const index of this.windows.values()) {
        this.size(index); this.position(index, index.x, index.y);
      }
      if (this.hasWindows) this.scheduleReading();
    }, options);
    this.desktop.addEventListener('change', () => {
      if (!this.desktop.matches) this.suspend();
      else void this.restore({ resizing: true });
    }, options);
  }

  eligible(item) {
    return this.current() && insideMessageAvailable(item) && item.topic_id === this.topicId;
  }

  stored() {
    try {
      const saved = JSON.parse(this.win.localStorage.getItem(this.storageKey));
      return saved && typeof saved === 'object' && !Array.isArray(saved) ? saved : {};
    } catch { return {}; }
  }

  save() {
    if (this.disposed || this.restoring) return;
    const all = this.stored(), recent = Date.now() - LIFETIME;
    const saved = Object.fromEntries(Object.entries(all).filter(([, records]) =>
      Array.isArray(records) && records.some(record => record?.seen > recent))
      .map(([topic, records]) => [topic, records.filter(record => record?.seen > recent).slice(0, LIMIT)]));
    const local = [...this.windows.values()].filter(index => !index.remote);
    if (local.length || this.unrestored.size) saved[this.topicId] = [
      ...local.map(({ id, dossier, cover, first, x, y, width, height, folded, expandedHeight, movedWhileFolded, restoredHeight, seen, openedThrough, priorUnread, addressed, tornFromCover, historyCursor, recordBefore }) =>
        ({ id, dossier: first ? true : dossier, x, y, width, height, folded, seen,
          ...(folded && expandedHeight !== null && { expandedHeight }),
          ...(folded && movedWhileFolded && { movedWhileFolded }),
          ...(!folded && restoredHeight !== null && { restoredHeight }),
          ...(tornFromCover && { tornFromCover }),
          ...(cover && { cover: true }),
          ...(first && { historyCursor, recordBefore }),
          ...((cover || first) && { openedThrough, priorUnread: [...priorUnread], addressed: [...addressed],
            tornOut: [...this.coverTearouts].filter(([, root]) => root === id).map(([message]) => message) }) })),
      ...this.unrestored.values(),
    ].slice(0, LIMIT);
    else delete saved[this.topicId];
    try { this.win.localStorage.setItem(this.storageKey, JSON.stringify(saved)); } catch { /* Local storage is optional. */ }
  }

  savedWindows() {
    const saved = this.stored()[this.topicId], recent = Date.now() - LIFETIME;
    return Array.isArray(saved) ? saved.slice(0, LIMIT).filter(record =>
      record && typeof record.id === 'string' && record.seen > recent &&
      [record.x, record.y, record.width].every(Number.isFinite)) : [];
  }

  canLand(id, dossier = this.messages().get(id)?.stack_position?.root_id) {
    if (this.disposed || !this.desktop.matches) return false;
    if (this.moved.has(id)) return true;
    const matches = record => record.id === id || Boolean(dossier &&
      (record.dossier === dossier || record.dossier === true && record.id === dossier));
    if (this.windows.size && !this.restoring)
      return [...this.windows.values(), ...this.unrestored.values()].some(matches);
    return this.savedWindows().some(matches);
  }

  restoreForLanding(id) {
    if (this.canLand(id)) return this.restore();
  }

  restore(options) {
    if (this.restoreFlight) return this.restoreFlight;
    if (this.disposed || !this.current() || !this.desktop.matches || this.windows.size) return;
    const saved = this.savedWindows();
    if (!saved.length) return;
    this.restoring = true;
    this.restoreFlight = this.restoreSaved(saved, options).finally(() => {
      this.restoreFlight = null;
      this.restoring = false;
      if (!this.current() || !this.desktop.matches) return;
      this.sync();
      this.save();
    });
    return this.restoreFlight;
  }

  async restoreSaved(records, { resizing = false } = {}) {
    let active = true;
    const current = () => active && !this.disposed && this.current() && this.desktop.matches;
    const groups = new Map(), byRecord = new Map();
    const pins = this.restorePins = { ids: new Set(), dossiers: new Set() };
    for (const saved of records) {
      if (saved.cover === true) {
        pins.ids.add(saved.id);
        continue;
      }
      const whole = saved.dossier === true, item = this.messages().get(saved.id);
      if (!whole && item && !this.eligible(item)) continue;
      const recordedDossier = typeof saved.dossier === 'string' ? saved.dossier : undefined;
      const dossier = whole ? saved.id : item?.stack_position?.root_id ?? recordedDossier;
      const key = dossier ?? saved.id;
      if (!groups.has(key)) groups.set(key, { dossier, messages: new Set() });
      const group = groups.get(key);
      byRecord.set(saved, group);
      pins.ids.add(saved.id);
      if (dossier) pins.ids.add(dossier);
      if (whole) {
        group.dossier = saved.id;
        group.whole = saved;
        pins.dossiers.add(saved.id);
      } else {
        group.messages.add(saved.id);
      }
    }

    // Place adjacent ready cards in saved order, then arrange the feed once.
    // Never hold a layout across a pending read or a cover or dossier open.
    // Crossing the desktop breakpoint reflows an existing feed. Keep its
    // anchor through each replacement, just as for an interactive open.
    const placements = resizing ? null : [];
    const flush = () => {
      if (!placements?.length || !current()) return;
      const measured = placements.splice(0).map(({ index, saved }) => ({
        index, saved, box: index.panel.getBoundingClientRect(),
        barHeight: index.folded ? index.header.getBoundingClientRect().height : null,
      }));
      for (const { index, saved, box, barHeight } of measured)
        this.position(index, saved.x, saved.y, true, box, barHeight);
      // As in place(), clamp the root before sync attaches replies and grows the panel.
      this.sync();
      this.layout();
      this.windowsChanged();
    };
    try {
      // Reads are independent across dossiers. Opening in saved order still
      // determines the stacking order and which window owns each card.
      const batch = {};
      for (const group of groups.values()) {
        let firstRead = true;
        const load = args => {
          const read = this.load({ ...args, current, batch: firstRead ? batch : null });
          firstRead = false;
          return read;
        };
        group.flight = this.readRestoreGroup(group, current, load).then(() => { group.ready = true; });
      }
      for (const saved of records) {
        if (!current()) return;
        if (saved.cover === true) {
          flush();
          const sheet = this.findCover(saved.id);
          if (!sheet || !this.openCover(sheet, { saved, focus: false })) this.unrestored.set(coverKey(saved.id), saved);
          continue;
        }
        const group = byRecord.get(saved);
        if (!group) continue;
        if (!group.ready) {
          flush();
          await group.flight;
          if (!current()) return;
        }
        if (saved.dossier === true) {
          flush();
          if (!this.openLoadedDossier(saved.id, { saved, focus: false })) this.unrestored.set(dossierKey(saved.id), saved);
        } else {
          const item = this.messages().get(saved.id);
          if (item && !this.eligible(item)) continue;
          // A previous panel can claim a reply. Resolve its owner before open
          // decides whether to raise that panel or create a new one.
          if (item?.reply_to || this.moved.has(saved.id)) flush();
          if (!item || !this.open(saved.id, { saved, focus: false, load: false, placements }))
            this.unrestored.set(saved.id, saved);
        }
      }
    } finally {
      try { flush(); }
      finally {
        active = false;
        this.restorePins = null;
      }
    }
  }

  async restoreAddressed(index, batch) {
    const current = () => !this.disposed && this.current() && this.desktop.matches &&
      this.windows.get(index.key) === index;
    const dossier = index.id;
    const windowReply = item => item.topic_id === this.topicId && item.stack_position?.root_id === dossier &&
      insideMessageAvailable(item) && index.record.keepsAddressed(item) && !this.coverTearouts.has(item.id);
    // Local storage remembers identity only. Recheck current rows before
    // admitting them, including post-open arrivals above openedThrough.
    const read = async ids => {
      if (!current()) return;
      ids = ids.filter(id => !this.messages().has(id) && !this.coverTearouts.has(id));
      if (!ids.length) return;
      try {
        if (!await this.load({ id: ids[0], dossier, named: true, namedIds: ids, current, batch, windowReply })) return;
      } catch (error) {
        if (!cardCanRefuse(error)) return;
        if (ids.length > 1) {
          // One denied ID can refuse the batch. Isolate it without
          // starting a simultaneous request for every saved reply.
          const middle = Math.floor(ids.length / 2);
          await read(ids.slice(0, middle));
          await read(ids.slice(middle));
          return;
        }
      }
      // A transient failure leaves missing IDs available on the next reload.
      if (!current()) return;
      let changed = false;
      for (const id of ids) if (!this.messages().has(id) && index.addressed.delete(id)) changed = true;
      if (changed) this.save();
    };
    const missing = [...index.addressed].filter(id => !this.messages().has(id));
    // The named view accepts 100 IDs including a missing root.
    for (let at = 0; current() && at < missing.length; at += 99) await read(missing.slice(at, at + 99));
  }

  async readRestoreGroup({ dossier, whole, messages }, current, load) {
    if (whole) await this.readRestoredDossier(whole, current, load);
    if (!current()) return;
    // A saved reply can predate the dossier page. Batch the missing card IDs
    // for the same dossier and retain the separate Earlier replies cursor.
    const ids = [...messages];
    const missing = ids.filter(id => id !== dossier && !this.messages().has(id));
    if (missing.length) {
      try {
        await load({ id: missing[0], dossier, named: true, namedIds: missing });
      } catch (error) {
        if (missing.length > 1 && current() && cardCanRefuse(error)) {
          // A denied ID can refuse the whole named read. Keep the other
          // windows recoverable with their original individual reads.
          await Promise.allSettled(missing.map(async id => load({ id, dossier, named: true })));
        }
      }
    } else if (!whole) {
      try { await load({ id: ids[0], dossier }); }
      catch { /* A missing card is kept in unrestored. */ }
    }
  }

  async readRestoredDossier(saved, current, load) {
    let cursor = this.earlier(saved.id);
    while (current() && cursor !== null && !this.findCover(saved.id) &&
           (saved.historyCursor == null || cursor === undefined || cursor > saved.historyCursor)) {
      try {
        if (!await load({ id: saved.id, dossier: saved.id, cursor,
          stopAt: saved.historyCursor, keepPage: true })) return;
      } catch {
        // Keep the saved window available when its dossier returns to the list.
        return;
      }
      if (!current()) return;
      const next = this.earlier(saved.id);
      if (next !== null && !(next < (cursor ?? Infinity))) return;
      cursor = next;
    }
  }

  dispose() {
    this.disposed = true;
    this.clearStarredFold?.(this.layer);
    this.listeners.abort();
    if (this.frame) this.win.cancelAnimationFrame(this.frame);
    if (this.readFrame) this.win.cancelAnimationFrame(this.readFrame);
    this.readSizes?.disconnect();
    for (const index of this.windows.values()) {
      index.interactionLayout?.stop();
      index.stopFlowSizes?.();
      if (index.remote) this.cross?.closed(index);
      index.record?.finish?.();
      this.clearHeader(index);
      index.panel.remove();
    }
    this.windows.clear(); this.moved.clear();
    this.pendingScrollLines.clear();
  }

  suspend() {
    if (this.frame) this.win.cancelAnimationFrame(this.frame);
    this.frame = 0; this.gesture = null;
    if (this.windows.size) this.save();
    for (const key of this.windows.keys()) this.close(key, false, false);
  }

  canPop(item) {
    if (!this.desktop.matches || !this.eligible(item)) return false;
    const moved = this.moved.get(item.id);
    return !moved || Boolean(moved.window.record);
  }

  popOut(id) {
    const entry = this.entry(id);
    if (entry) this.open(id, { rect: entry.getBoundingClientRect() });
  }

  *pins() {
    // Keep each admitted page resident until the restored window takes its cards.
    if (this.restorePins) {
      yield* this.restorePins.ids;
      if (this.restorePins.dossiers.size) for (const item of this.messages().values()) {
        if (this.restorePins.dossiers.has(item.stack_position?.root_id) && insideMessageAvailable(item)) yield item.id;
      }
    }
    for (const [id, record] of this.moved) if (!record.window.cover) yield id;
    for (const index of this.windows.values()) {
      if (index.cover) {
        yield index.id;
        yield* index.addressed;
      }
      if (index.first) {
        yield index.id;
        for (const item of index.coverReplies) yield item.id;
      }
    }
  }

  get hasCovers() {
    return [...this.windows.values()].some(index => index.cover);
  }

  get hasWindows() { return this.windows.size > 0 || Boolean(this.layer.querySelector('.image-window, .for-you-window:not([hidden])')); }

  *readingEntries() {
    for (const record of this.moved.values()) if (!record.window.folded) yield record.entry;
  }

  readingPanels() {
    const panels = [...this.windows.values()].map(({ panel }) => panel);
    panels.push(...this.layer.querySelectorAll('.image-window, .for-you-window:not([hidden])'));
    return panels.map(panel => ({ panel, order: Number(panel.style.zIndex), box: panel.getBoundingClientRect() }));
  }

  scheduleReading() {
    if (this.disposed || this.readFrame || this.gesture?.active) return;
    this.readFrame = this.win.requestAnimationFrame(() => {
      this.readFrame = 0;
      if (this.current() && !this.gesture?.active) {
        this.syncSizedScrollLines();
        this.read();
        this.cross?.readShown();
      }
    });
  }
  writingChanged(id) { this.moved.get(id)?.window.record?.settleGrouping(); }
  isMoved(id) { return this.moved.has(id); }
  entryOf(id) { return this.moved.get(id)?.entry ?? null; }
  isPoppedOut(id) {
    const moved = this.moved.get(id);
    return Boolean(this.windows.has(id) || (moved && !moved.window.cover));
  }
  placeholder(id) { return this.moved.get(id)?.line; }
  replyHost(id) { return this.moved.get(id)?.footer ?? this.windows.get(id)?.footer; }

  open(id, { rect, fromPanel = null, avoidComposer = null, point, saved, focus = true, load = true, save = false, placements } = {}) {
    const item = this.messages().get(id);
    if (!this.desktop.matches || !this.eligible(item)) return null;
    const existing = this.moved.get(id);
    if (existing && !existing.window.record) { this.raise(id, focus); return existing.window; }
    if (!this.canOpen()) return null;
    const entry = existing?.entry ?? this.materialize(item);
    if (!entry?.isConnected || existing && this.entry(id) !== entry) return null;
    const dossier = item.stack_position?.root_id ?? item.id;
    const index = this.panel(id, dossier, saved);
    index.thread = [item];
    const tornFromCover = saved ? saved.tornFromCover : existing?.window.id;
    if (tornFromCover === dossier) {
      index.tornFromCover = dossier;
      this.coverTearouts.set(id, dossier);
    }
    const { actions, footer } = index;
    actions.prepend(this.moreButton(id));
    const history = element(this.doc, 'button', 'message-window-history', 'Earlier replies');
    const { footerActions, thumbs } = this.replyActions(id);
    footer.append(history, footerActions);
    index.history = history;
    index.thumbs = thumbs;
    history.onclick = () => void this.loadHistory(index, this.earlier(index.dossier));
    this.add(index);
    this.move(index, item, entry, true, existing);
    this.paint(index);
    if (placements) {
      placements.push({ index, saved });
      this.front(index);
      return index;
    }
    this.place(index, { rect, fromPanel, avoidComposer, point, saved, focus, save });
    this.windowsChanged();
    if (load) void this.loadHistory(index);
    return index;
  }

  replyActions(id) {
    const item = this.messages().get(id);
    const actions = insideReplyActions(this.doc, item?.author_id === this.viewer, {
      thumb: () => {
        const moved = this.moved.get(id);
        if (moved && this.current()) this.thumb(moved.entry);
      },
      reply: () => this.reply(id, cardIn(this.moved.get(id)?.entry)),
    });
    if (isDismissOnlyMessage(item, this.viewer)) actions.reply.hidden = true;
    return actions;
  }

  canOpen() {
    if (this.windows.size < LIMIT) return true;
    this.notice('Bring something back before opening another window.');
    return false;
  }

  remoteKey(topicId, rootId) {
    return 'cross-topic:' + JSON.stringify([topicId, rootId]);
  }

  raiseRemote(topicId, rootId) {
    const index = this.windows.get(this.remoteKey(topicId, rootId));
    if (!index) return false;
    this.expose(index, rootId);
    index.title.focus({ preventScroll: true });
    return true;
  }

  openRemote(topicId, rootId, { opener = null, rect = null, fromPanel = null, point = null, sourceId = null } = {}) {
    if (!this.createCross || !this.current() || !this.desktop.matches || topicId === this.topicId || !rootId) return false;
    if (this.raiseRemote(topicId, rootId)) return true;
    if (!this.canOpen()) return true;
    const occupied = new Set([...this.windows.values()].map(index => index.remote?.slot));
    const slot = [0, 1, 2].find(each => !occupied.has(each));
    if (slot === undefined) {
      this.notice('Close a window from another topic before opening another.');
      return true;
    }
    const index = this.panel(rootId, rootId, null, null, this.remoteKey(topicId, rootId));
    index.remote = { topicId, rootId, slot, sourceId };
    index.opener = opener;
    delete index.panel.dataset.windowMessage;
    index.panel.dataset.crossTopicWindow = topicId;
    index.panel.dataset.windowDossier = rootId;
    index.byline.textContent = 'Dossier';
    index.preview.textContent = '· Opening…';
    this.add(index);
    this.crossOpening ??= this.createCross().then(cross => this.cross = cross).catch(error => {
      this.crossOpening = null;
      throw error;
    });
    void this.crossOpening.then(cross => {
      if (!this.disposed && this.windows.get(index.key) === index) cross.open(index);
    }, error => {
      if (!this.disposed && this.windows.get(index.key) === index) {
        this.close(index.key, true);
        this.notice(Error('The dossier window could not be opened.', { cause: error }));
      }
    });
    this.paint(index);
    this.place(index, { rect: rect ?? opener?.getBoundingClientRect(), fromPanel, point, focus: true });
    if (!point && !fromPanel) {
      const width = this.win.innerWidth;
      const stride = width >= (index.width + 12) * 3 ? index.width + 12 : 36;
      this.position(index, width - index.width - 12 - slot * stride,
        Math.min(index.y, this.win.innerHeight * .32) - slot * 34, true);
    }
    this.windowsChanged();
    return true;
  }

  closeForMenu(anchor) {
    const key = anchor.closest('.message-window')?.dataset.windowKey;
    const index = this.windows.get(key);
    return index && (() => { if (this.windows.get(key) === index) this.close(key); });
  }

  moreButton(id) {
    const more = element(this.doc, 'button', 'message-window-more', '⋯');
    more.setAttribute('aria-label', 'More for this dossier');
    more.setAttribute('aria-haspopup', 'menu');
    more.onclick = () => this.more(id, more);
    return more;
  }

  panel(id, dossier, saved, cover = null, key = cover ? coverKey(id) : id) {
    const doc = this.doc;
    const panel = element(doc, 'section', 'message-window');
    panel.dataset.windowKey = key;
    if (cover) panel.dataset.windowCover = id;
    else if (key === dossierKey(id)) panel.dataset.windowDossier = id;
    else panel.dataset.windowMessage = id;
    panel.tabIndex = -1;
    const header = element(doc, 'header', 'message-window-fold');
    const title = element(doc, 'button', 'message-window-title');
    const cue = element(doc, 'span', 'message-window-cue', '›');
    cue.setAttribute('aria-hidden', 'true');
    const byline = element(doc, 'span', 'message-window-byline');
    const preview = element(doc, 'span', 'message-window-preview');
    const fresh = element(doc, 'span', 'message-window-new');
    fresh.setAttribute('aria-hidden', 'true');
    title.append(cue, byline, preview, fresh);
    const actions = element(doc, 'div', 'message-window-actions');
    const close = element(doc, 'button', 'message-window-close', '✕');
    close.setAttribute('aria-label', 'Close (Esc)');
    actions.append(close);
    const controls = element(doc, 'div', 'message-window-controls');
    const foldCue = element(doc, 'span', 'message-window-fold-cue', '›');
    foldCue.hidden = true;
    foldCue.setAttribute('aria-hidden', 'true');
    const foldPill = element(doc, 'button', 'message-window-fold-agent');
    foldPill.hidden = true;
    controls.append(foldCue, foldPill, title, actions);
    const legacyWriter = cover && element(doc, 'span', 'cover-keeper');
    if (legacyWriter) {
      const legacy = element(doc, 'div', 'message-window-cover-credit');
      legacy.append(element(doc, 'span', 'cover-nature', 'Cover'), legacyWriter);
      header.append(legacy);
    }
    header.append(controls);
    const updateStatus = element(doc, 'div', 'message-window-update-status');
    updateStatus.setAttribute('role', 'status');
    const body = element(doc, 'div', 'message-window-body');
    body.id = 'message-window-' + key;
    const footer = element(doc, 'footer', 'message-window-footer');
    const resize = element(doc, 'div', 'message-window-resize');
    resize.setAttribute('aria-hidden', 'true');
    panel.append(header, updateStatus, body, footer, resize);
    title.setAttribute('aria-controls', body.id);
    const index = { id, key, dossier, cover, panel, header, legacyWriter, controls, title, byline, preview, fresh, actions, updateStatus, body, footer, foldCue, foldPill,
      width: saved?.width ?? 400, minWidth: this.minimumWidth(),
      height: Number.isFinite(saved?.height) && saved.height > 0 ? Math.max(MIN_RESIZE_HEIGHT, saved.height) : null,
      expandedHeight: Number.isFinite(saved?.expandedHeight) && saved.expandedHeight > 0 ? saved.expandedHeight : null,
      movedWhileFolded: Boolean(saved?.movedWhileFolded),
      restoredHeight: Number.isFinite(saved?.restoredHeight) && saved.restoredHeight > 0 ? saved.restoredHeight : null,
      seen: Date.now(), folded: Boolean(saved?.folded),
    };
    this.bindSwipe(index);
    index.toggle = () => {
      this.closeAgentCard?.(panel);
      this.clearStarredFold?.(panel);
      index.seen = Date.now();
      this.setFolded(index, !index.folded);
    };
    const pressFold = event => {
      event.stopPropagation();
      const selection = this.win.getSelection?.();
      if (selection?.rangeCount && !selection.isCollapsed) {
        const range = selection.getRangeAt(0);
        if (range.intersectsNode(panel)) {
          const initial = this.headerPress?.index === index ? this.headerPress.range : null;
          // A selection from this press wins. An older range should not keep the header from folding.
          if (event.detail > 0 && (!initial || range.startContainer !== initial.startContainer ||
              range.startOffset !== initial.startOffset || range.endContainer !== initial.endContainer ||
              range.endOffset !== initial.endOffset)) return;
          selection.removeAllRanges();
        }
      }
      index.toggle();
      title.focus({ preventScroll: true });
    };
    title.onclick = pressFold;
    index.headerClick = event => {
      const control = event.target.closest('a,button,input,textarea,[role=button],[contenteditable],.author-name,.delegated-for');
      if (control && event.currentTarget.contains(control)) return;
      pressFold(event);
    };
    header.addEventListener('click', index.headerClick);
    close.onclick = event => { event.stopPropagation(); this.close(key, true); };
    return index;
  }

  bindSwipe(index) {
    messageFoldSwipe(index.body, (target, { touch = false } = {}) => this.prepareSwipe(index, target, touch));
  }

  prepareSwipe(index, target, touch = false) {
    if (!this.foldMessage || !this.current() || index.folded || this.windows.get(index.key) !== index) return null;
    if (target?.closest?.('.message-window-header, .message-window-fold, .message-window-footer, .cover-window-message-footer, .card-reply-composer, .message-edit-in-card, .starred-fold-feedback')) return null;
    const entry = target?.closest?.('[data-floating-entry]');
    const id = entry?.dataset.id, moved = id && this.moved.get(id);
    if (!moved || moved.window !== index || moved.entry !== entry || cardIn(entry)?.hasAttribute('data-card-edit')) return null;
    if (!this.eligible(this.messages().get(id))) return null;
    const available = () => !this.disposed && this.current() && !index.folded &&
      this.windows.get(index.key) === index && this.moved.get(id)?.entry === entry &&
      this.eligible(this.messages().get(id));
    const act = () => { if (available()) this.foldMessage(id, { focus: !touch }); };
    act.drag = this.starredFoldDrag?.(id, cardIn(entry)) ?? null;
    return act;
  }

  add(index) {
    this.windows.set(index.key, index);
    this.unrestored.delete(index.key);
    this.layer.append(index.panel);
    if (!this.win.ResizeObserver) return;
    index.interactionLayout = trackInteractionLayout(index.body, {
      enabled: () => !index.folded && this.current() && this.windows.get(index.key) === index,
    });
    this.readSizes ??= new this.win.ResizeObserver(() => {
      for (const current of this.windows.values()) current.interactionLayout?.settle();
      this.scheduleReading();
    });
    this.readSizes.observe(index.body);
    index.stopFlowSizes = observeFlowChildren(index.body, this.readSizes);
  }

  place(index, { rect, fromPanel = null, avoidComposer = null, point, saved, focus, save = false }) {
    const readComposer = () => typeof avoidComposer === 'function' ? avoidComposer() : avoidComposer;
    const box = index.panel.getBoundingClientRect();
    let place = saved;
    if (!place && point) {
      const header = point.headerGrab && (index.cardHeader ?? index.header).getBoundingClientRect();
      const grabX = point.grabX + (header ? header.left - box.left : 0);
      const grabY = point.grabY + (header ? header.top - box.top : 0);
      place = { x: point.x - clamp(grabX, 12, box.width - 12), y: point.y - grabY };
    }
    place ??= this.beside(rect ?? this.list.getBoundingClientRect(), box, index, fromPanel, readComposer());
    this.position(index, place.x, place.y, true, box);
    this.sync();
    this.layout();
    if (!saved && !point && avoidComposer) {
      const settledBox = index.panel.getBoundingClientRect();
      const settled = this.beside(rect ?? this.list.getBoundingClientRect(), settledBox, index, fromPanel, readComposer());
      this.position(index, settled.x, settled.y, true, settledBox);
    }
    this.front(index);
    if (!point || save) this.save();
    if (focus && !index.panel.contains(this.doc.activeElement)) index.title.focus({ preventScroll: true });
  }

  findCover(id) {
    return this.list.querySelector(`[data-cover-window-source="${this.win.CSS.escape(id)}"]`);
  }

  openDossierWindow(root, { opener = null } = {}) {
    if (!this.current() || !this.desktop.matches) return null;
    const existing = this.windows.get(coverKey(root)) ?? this.windows.get(dossierKey(root));
    if (existing) { this.raiseCover(existing, true); return existing; }
    const sheet = this.findCover(root);
    return sheet ? this.openCover(sheet, { opener }) : this.openLoadedDossier(root, { opener });
  }

  // Feed reconciliation keeps a reference in the old slot. The sheet it
  // paints is the same node the window is holding.
  coverSlot(sheet, { rootId, section, name, cover }) {
    const key = coverKey(rootId), index = this.windows.get(key);
    const data = { rootId, section, name, cover, sheet };
    this.coverSheets.set(sheet, data);
    const header = sheet.querySelector('.cover-header-content');
    if (header) header.dataset.coverWindowHandle = '';
    const row = sheet.querySelector('.cover-deep-row') ?? header;
    if (row && !row.querySelector(':scope > .cover-window-tools')) {
      const actions = element(this.doc, 'div', 'cover-window-tools');
      const pop = element(this.doc, 'button', 'stack-tool cover-pop-out message-pop-out', '⧉');
      pop.setAttribute('aria-label', 'Pop out cover');
      pop.onclick = () => this.openCover(sheet, { opener: pop });
      const more = this.moreButton(rootId);
      more.classList.add('stack-tool');
      actions.append(pop, more);
      row.append(actions);
    }
    this.paintCoverMore(row?.querySelector('.message-window-more'), rootId);
    sheet.dataset.coverWindowSource = rootId;
    if (!index || section !== index.cover.section) return sheet;
    if (index.cover.sheet !== sheet) index.body.prepend(sheet);
    index.cover = data;
    return index.line;
  }

  openCover(sheet, { rect, point, saved, focus = true, opener = null } = {}) {
    const data = this.coverSheets.get(sheet);
    if (!data || !sheet.isConnected || !this.desktop.matches || !this.current()) return null;
    if (opener && this.doc.documentElement.hasAttribute('data-touch-card-tools')) return null;
    const { rootId } = data, key = coverKey(rootId), existing = this.windows.get(key);
    if (existing) { this.raiseCover(existing, focus); return existing; }
    if (!this.canOpen()) return null;
    const index = this.panel(rootId, rootId, saved, data);
    index.opener = opener;
    if (Array.isArray(saved?.tornOut)) {
      for (const id of saved.tornOut) if (typeof id === 'string' && id !== rootId) this.coverTearouts.set(id, rootId);
    }
    const { actions, body } = index, doc = this.doc;
    index.more = this.moreButton(rootId);
    actions.prepend(index.more);
    this.setupDossierRecord(index, saved);
    const line = element(doc, 'div', 'message-window-reference');
    line.dataset.coverWindowReference = rootId;
    const jump = element(doc, 'button', 'message-window-jump', '↗ Cover · Popped out');
    jump.onclick = () => this.raiseCover(index, true);
    const back = element(doc, 'button', 'message-window-return choice-chip', 'Bring back');
    back.onclick = () => this.close(key, true);
    line.append(jump, back);
    index.line = line;
    const anchor = saved ? null : rect ?? sheet.getBoundingClientRect();
    this.add(index);
    sheet.replaceWith(line);
    body.prepend(sheet);
    this.paint(index);
    this.place(index, { rect: anchor, point, saved, focus });
    this.dossierWindowChanged?.(rootId);
    return index;
  }

  hasDossierWindow(root) {
    return this.desktop.matches && (this.windows.has(coverKey(root)) || this.windows.has(dossierKey(root)));
  }

  canOpenLoadedDossier(root) {
    const item = this.messages().get(root);
    return this.desktop.matches && insideMessageAvailable(item) && item.topic_id === this.topicId &&
      item.stack_position?.root_id === root &&
      !this.findCover(root) && !this.windows.has(coverKey(root));
  }

  openDossierFromDock(root, point, opener) {
    if (!this.current() || !this.desktop.matches ||
        this.doc.documentElement.hasAttribute('data-touch-card-tools')) return null;
    const existing = this.windows.get(coverKey(root)) ?? this.windows.get(dossierKey(root));
    if (existing) {
      existing.opener = opener;
      this.expose(existing);
      this.place(existing, { point, focus: true, save: true });
      return existing;
    }
    const sheet = this.findCover(root);
    const index = sheet ? this.openCover(sheet, { point, opener }) : this.openLoadedDossier(root, { point, opener });
    if (index) this.save();
    return index;
  }

  openLoadedDossier(root, { saved, focus = true, opener = null, point = null } = {}) {
    if (!this.current() || !this.canOpenLoadedDossier(root) ||
        opener && this.doc.documentElement.hasAttribute('data-touch-card-tools')) return null;
    const key = dossierKey(root), existing = this.windows.get(key);
    if (existing) { this.raiseCover(existing, focus); return existing; }
    if (!this.canOpen()) return null;
    const index = this.panel(root, root, saved, null, key);
    index.opener = opener;
    index.first = element(this.doc, 'div', 'dossier-window-first');
    index.star = element(this.doc, 'button', 'message-window-star');
    index.star.onclick = () => {
      if (this.current()) this.starMessage(root);
    };
    index.actions.prepend(index.star, this.moreButton(root));
    if (Array.isArray(saved?.tornOut)) {
      for (const id of saved.tornOut) if (typeof id === 'string' && id !== root) this.coverTearouts.set(id, root);
    }
    this.setupDossierRecord(index, saved);
    index.body.prepend(index.first);
    this.add(index);
    this.paint(index);
    this.place(index, { rect: opener?.closest('.reply-stack')?.getBoundingClientRect(), point, saved, focus });
    this.dossierWindowChanged?.(root);
    return index;
  }

  setupDossierRecord(index, saved) {
    const { id, body, footer } = index, doc = this.doc;
    index.since = element(doc, 'h3', 'cover-window-since');
    index.stream = element(doc, 'div', 'cover-window-messages');
    index.references = new Map();
    const replies = index.coverReplies = this.coverReplies(id, this.messages().values());
    index.openedThrough = Number.isSafeInteger(saved?.openedThrough) ? saved.openedThrough : replies.at(-1)?.seq ?? 0;
    index.priorUnread = new Set(Array.isArray(saved?.priorUnread)
      ? saved.priorUnread : replies.filter(item => this.unread(item)).map(item => item.id));
    index.addressed = new Set(Array.isArray(saved?.addressed) ? saved.addressed.filter(replied =>
      typeof replied === 'string' && replied && replied !== id && !this.coverTearouts.has(replied)) : []);
    for (const replied of index.addressed) index.priorUnread.delete(replied);
    index.recoverAddressed = index.addressed.size > 0;
    index.newest = element(doc, 'div', 'cover-window-newest');
    const dossier = element(doc, 'button', 'cover-window-open', 'Open dossier ›');
    dossier.onclick = () => { if (this.current()) this.openDossier(id); };
    footer.append(index.newest, dossier);
    body.append(index.since, index.stream);
    if (index.first) {
      const cursor = this.earlier(id);
      index.historyCursor = saved ? saved.historyCursor ?? null : cursor;
      index.recordBefore = saved ? saved.recordBefore ?? null : cursor;
      index.history = element(doc, 'button', 'message-window-history');
      index.history.type = 'button';
      const prefix = element(doc, 'span', 'message-window-history-mark', '···');
      const chevron = element(doc, 'span', 'message-window-history-mark', '›');
      prefix.setAttribute('aria-hidden', 'true');
      chevron.setAttribute('aria-hidden', 'true');
      index.historyLabel = element(doc, 'span', '', 'Earlier messages');
      index.historyLabel.setAttribute('aria-live', 'polite');
      index.history.append(prefix, index.historyLabel, chevron);
      index.history.onclick = () => void this.loadHistory(index, this.earlier(id));
    }
    index.record = new DossierWindowRecord({
      id, body, stream: index.stream, heading: index.since, history: index.history,
      earlier: item => Number.isSafeInteger(index.recordBefore) && item.seq < index.recordBefore,
      viewer: this.viewer, unread: this.unread, writing: this.writing,
      current: () => this.current() && this.windows.get(index.key) === index && !index.folded,
      reading: () => this.scheduleReading(),
    });
    if (index.first) {
      index.record.ids = new Set(replies.filter(item => item.seq <= index.openedThrough &&
        !this.unread(item) && !index.priorUnread.has(item.id)).map(item => item.id));
    }
  }

  raiseCover(index, focus) {
    this.expose(index);
    if (focus) index.title.focus({ preventScroll: true });
  }

  paintCoverMore(button, rootId) {
    if (!button) return;
    button.disabled = !this.messages().has(rootId);
    button.setAttribute('aria-label', button.disabled ? 'First message not shown' : 'More for this cover');
  }

  paintCover(index) {
    this.paintCoverMore(index.more, index.id);
    const { cover, name } = index.cover;
    const latest = index.coverReplies.at(-1);
    index.panel.setAttribute('aria-label', `Cover for ${name}`);
    const writer = cover.writer ?? cover.by;
    const author = writer ? this.nameOf(writer) : '';
    index.legacyWriter.textContent = author;
    index.byline.textContent = author || 'Cover';
    index.preview.textContent = '· ' + name;
    this.paintDossierNewest(index, latest);
    const refreshKey = JSON.stringify([cover.root_id, cover.revision, cover.refresh_revision]);
    if (index.refreshKey !== refreshKey) {
      const previous = index.refresh;
      index.refresh = this.coverUpdate(cover, previous, index.updateStatus);
      if (index.refresh !== previous) {
        previous?.remove();
        if (index.refresh) index.actions.prepend(index.refresh);
      }
      index.refreshKey = refreshKey;
    }
    if (index.refresh) index.refresh.hidden = index.folded;
  }

  paintDossierNewest(index, latest) {
    const doc = this.doc;
    const newest = latest ? [latest.id, latest.sent_ms, this.nameOf(messageWriter(latest)), messagePreview(latest)] : null;
    const key = JSON.stringify(newest);
    if (key !== index.newestKey) {
      index.newestKey = key;
      if (newest) {
        const [, at, who, words] = newest;
        const author = element(doc, 'span', 'cover-window-author', who);
        const writer = element(doc, 'span', 'cover-window-writer');
        writer.append('Newest: ', author);
        const date = element(doc, 'span', 'cover-window-time');
        date.append(' · ', timeNode(at, doc));
        const excerpt = element(doc, 'span', 'cover-window-excerpt', words && ' · ' + words);
        index.newest.replaceChildren(writer, date, excerpt);
      } else index.newest.textContent = 'No replies yet';
    }
  }

  coverReplies(root, messages) {
    return Array.from(messages).filter(item => insideMessageAvailable(item) && item.topic_id === this.topicId && item.id !== root &&
      item.stack_position?.root_id === root).sort((a, b) => a.seq - b.seq);
  }

  paintWindowReading(index) {
    const messages = this.messages();
    let count = 0;
    for (const item of index.thread ?? []) {
      const moved = this.moved.get(item.id);
      const owned = moved?.window === index;
      const fresh = (index.record ? !index.record.ids.has(item.id) : owned) &&
        this.unread(messages.get(item.id) ?? item);
      if (fresh) count++;
      if (owned) {
        moved.entry.toggleAttribute('data-cover-window-new', fresh);
        if (moved.newLabel.hidden === fresh) moved.newLabel.hidden = !fresh;
      }
    }
    if (index.since) {
      const since = count ? `New since you looked · ${count}` : 'Since you looked';
      if (index.since.textContent !== since) index.since.textContent = since;
      index.since.hidden = !index.thread?.length;
    }
    const foldedCount = index.folded ? count : 0;
    const badge = foldedCount ? `${foldedCount} new` : '';
    if (index.fresh.textContent !== badge) index.fresh.textContent = badge;
    const kind = index.cover ? 'cover' : index.first ? 'dossier' : 'message';
    const action = index.folded ? 'Expand' : 'Fold';
    const label = `${action} ${kind} window${foldedCount ? ` · ${foldedCount} new` : ''}`;
    if (index.title.getAttribute('aria-label') !== label) index.title.setAttribute('aria-label', label);
  }

  paintReading() {
    for (const index of this.windows.values()) if (!index.remote) this.paintWindowReading(index);
  }

  async loadHistory(index, cursor) {
    if (index.loading) return;
    const current = () => this.current() && this.windows.get(index.key) === index;
    index.loading = true;
    this.paintHistory(index);
    try {
      const loaded = await this.load({ id: index.id, dossier: index.dossier, cursor, current, keepPage: Boolean(index.first) });
      if (index.first && !loaded && current())
        this.notice(Error('Earlier messages could not load. Try again.'));
    } catch (error) {
      const words = index.first ? 'Earlier messages' : 'Earlier replies';
      if (current()) this.notice(Error(words + ' could not load. Try again.', { cause: error }));
    } finally {
      index.loading = false;
      if (current()) this.paintHistory(index);
    }
  }

  paintHistory(index) {
    const focused = this.doc.activeElement === index.history;
    index.history.hidden = index.folded || this.earlier(index.dossier) === null;
    if (index.first) {
      index.history.setAttribute('aria-disabled', String(Boolean(index.loading)));
      const label = index.loading ? 'Loading…' : 'Earlier messages';
      if (index.historyLabel.textContent !== label) index.historyLabel.textContent = label;
      if (focused && index.history.hidden && !index.folded) index.record.toggle.focus({ preventScroll: true });
    } else index.history.disabled = Boolean(index.loading);
  }

  beside(rect, box, index, fromPanel = null, avoidComposer = null) {
    const feed = this.list.getBoundingClientRect();
    const preferredX = fromPanel
      ? (fromPanel.left - box.width - 12 >= 8 ? fromPanel.left - box.width - 12 : fromPanel.right + 12)
      : feed.right + 12;
    let x = clamp(preferredX, 8, this.win.innerWidth - box.width - 8);
    const composerVisible = Boolean(
      avoidComposer && avoidComposer.height > 0 && avoidComposer.top > 0 && avoidComposer.top < this.win.innerHeight
    );
    const overlapsComposerX = candidateX =>
      composerVisible && candidateX < avoidComposer.right && candidateX + box.width > avoidComposer.left;
    const composerMaxY = composerVisible ? avoidComposer.top - box.height - 12 : Infinity;
    if (overlapsComposerX(x) && composerMaxY < 8) {
      if (avoidComposer.left - box.width - 12 >= 8) x = avoidComposer.left - box.width - 12;
      else x = 8;
    }
    const maxYFor = candidateX =>
      overlapsComposerX(candidateX) ? Math.max(8, composerMaxY) : this.win.innerHeight - box.height - 8;
    let y = clamp(rect.top, 8, maxYFor(x));
    for (const other of this.windows.values()) {
      if (other !== index && Math.abs(other.x - x) < 35 && Math.abs(other.y - y) < 40) {
        x = clamp(x - 24, 8, this.win.innerWidth - box.width - 8);
        const limitY = maxYFor(x);
        const nextY = y + 42 <= limitY ? y + 42 : y - 42;
        y = clamp(nextY, 8, limitY);
      }
    }
    return { x, y };
  }

  move(index, item, entry, root = false, previous = null) {
    const doc = this.doc, line = previous?.line ?? element(doc, 'div', 'message-window-reference');
    Object.assign(line.dataset, { id: item.id, seq: String(item.seq), exchangePlaceholder: '',
      windowReference: root ? 'message' : 'reply' });
    const jump = previous?.jump ?? element(doc, 'button', 'message-window-jump');
    if (!previous) {
      jump.onclick = () => this.raise(item.id, true);
      line.append(jump);
    }
    if (root) {
      line.querySelector('.message-window-return')?.remove();
      const back = element(doc, 'button', 'message-window-return choice-chip', 'Bring back');
      back.onclick = () => this.close(index.key, true);
      line.append(back);
    }
    const card = opened(entry);
    const focus = entry.contains(doc.activeElement) ? doc.activeElement : null;
    const selection = typeof focus?.selectionStart === 'number' ? [focus.selectionStart, focus.selectionEnd, focus.selectionDirection] : null;
    const feedHeight = previous?.feedHeight ?? card.getBoundingClientRect().height;
    const feedScroll = previous?.feedScroll ?? card.scrollTop, feedRevision = previous?.feedRevision ?? revisionOf(item);
    this.moving(entry);
    // A pop-out takes the live node. Restore the Cards waiting row until
    // the returning node is decorated in its Chat stack again.
    if (card.dataset.chatAsk) {
      delete card.dataset.chatAsk;
      paintAwaiting(card, item);
    }
    if (card.dataset.chatBubble) clearChatReply(entry);
    if (previous) this.detachCard(item.id);
    else entry.replaceWith(line);
    entry.hidden = false;
    entry.dataset.floatingEntry = '';
    if (root) entry.dataset.floatingRoot = '';
    entry.dataset.stackContext = 'false';
    for (const name of ['earlier', 'headOpen']) delete card.dataset[name];
    const newLabel = element(doc, 'span', 'cover-window-new-label', 'new');
    newLabel.hidden = true;
    card.querySelector(':scope > .message-author')?.append(newLabel);
    const record = { window: index, entry, line, jump, root, feedHeight, feedScroll, feedRevision, newLabel };
    if (index.record) {
      entry.dataset.coverWindowEntry = '';
      record.feedParentVisible = card.hasAttribute('data-reply-parent-visible');
      record.feedReplyEcho = card.hasAttribute('data-reply-echo');
      delete card.dataset.replyEcho;
      const footer = element(doc, 'div', 'cover-window-message-footer');
      const { footerActions, thumbs } = this.replyActions(item.id);
      footer.append(footerActions);
      card.append(footer);
      Object.assign(record, { footer, thumbs });
    }
    this.moved.set(item.id, record);
    ((root && index.first) || index.stream || index.body).append(entry);
    this.readSizes?.observe(entry);
    this.placeReply(item.id);
    if (focus) {
      focus.focus({ preventScroll: true });
      if (selection) focus.setSelectionRange(...selection);
    }
    this.paintAuthor?.(card, item);
    this.paintFold?.(entry, item);
  }

  detachCard(id) {
    const moved = this.moved.get(id);
    if (!moved) return;
    this.closeAgentCard?.(moved.entry);
    this.clearStarredFold?.(moved.entry);
    this.moved.delete(id);
    if (moved.root) this.clearHeader(moved.window);
    this.readSizes?.unobserve(moved.entry);
    if (moved.footer) {
      const card = cardIn(moved.entry);
      card.toggleAttribute('data-reply-parent-visible', moved.feedParentVisible);
      card.toggleAttribute('data-reply-echo', moved.feedReplyEcho);
      this.placeReply(id);
      moved.footer.remove();
    }
    moved.newLabel.remove();
    delete moved.entry.dataset.floatingEntry;
    delete moved.entry.dataset.floatingRoot;
    delete moved.entry.dataset.coverWindowEntry;
    delete moved.entry.dataset.coverWindowNew;
    delete moved.entry.dataset.coverWindowReply;
    delete moved.entry.dataset.stackContext;
    return moved;
  }

  returnCard(id) {
    const moved = this.detachCard(id);
    if (!moved) return;
    if (moved.line.isConnected && this.entry(id) === moved.entry) {
      moved.line.replaceWith(moved.entry);
      const item = this.messages().get(id);
      if (item) this.paintAuthor?.(cardIn(moved.entry), item);
      if (moved.feedScroll && moved.feedRevision === revisionOf(this.messages().get(id)))
        cardIn(moved.entry).scrollTop = moved.feedScroll;
    } else {
      moved.line.remove();
      if (moved.window.record) moved.entry.remove();
    }
    this.placeReply(id);
    this.returned(id);
  }

  close(id, focus = false, save = true) {
    const index = this.windows.get(id);
    if (!index) return;
    this.windows.delete(id);
    this.pendingScrollLines.delete(index.body);
    index.interactionLayout?.stop();
    index.stopFlowSizes?.();
    if (index.remote) this.cross?.closed(index);
    index.record?.finish?.();
    this.closeAgentCard?.(index.panel);
    this.clearStarredFold?.(index.panel);
    this.clearHeader(index);
    if (index.cover) {
      if (index.line.isConnected && index.cover.sheet.isConnected) index.line.replaceWith(index.cover.sheet);
      else index.line.remove();
    }
    for (const [entryId, moved] of this.moved) if (moved.window === index) this.returnCard(entryId);
    this.readSizes?.unobserve(index.body);
    index.panel.remove();
    this.layout();
    this.windowsChanged();
    if (index.cover || index.first) this.dossierWindowChanged?.(index.id);
    this.scheduleReading();
    if (save) this.save();
    if (focus) {
      const control = index.opener?.getClientRects().length ? index.opener
        : index.cover ? index.cover.sheet.querySelector('.cover-pop-out') : this.shown(index.id);
      control?.focus({ preventScroll: true });
    }
  }

  front(index) {
    if (raiseWindow(this.layer, index.panel)) this.scheduleReading();
  }

  setFolded(index, folded) {
    const before = index.panel.getBoundingClientRect();
    let margin = 8;
    index.folded = folded;
    if (folded) {
      index.expandedHeight = before.height;
      index.movedWhileFolded = false;
    } else {
      const legacy = index.expandedHeight === null;
      if (!legacy && !index.movedWhileFolded && index.y >= 0) margin = Math.min(margin, index.y);
      index.restoredHeight = null;
      // Older records store the bar's top and have no expanded measurement.
      // Measure their content at the top margin before anchoring above the bar.
      this.position(index, index.x, legacy ? margin : Math.max(margin, index.y));
    }
    if (!folded && index.record) this.sync();
    else this.paint(index);
    if (folded) this.position(index, index.x, index.y);
    else if (before.height) this.placeAboveBar(index, before.bottom, margin);
    this.save();
  }

  placeAboveBar(index, bottom, margin) {
    const box = index.panel.getBoundingClientRect();
    if (!box.height) return;
    const room = bottom - margin;
    // Keep the previous visible height when a newly larger frame cannot fit
    // above the bar. Leave the user's height ceiling available for resizing.
    const height = box.height > room ? Math.min(box.height, index.expandedHeight ?? box.height) : box.height;
    const top = Math.max(margin, bottom - height);
    const viewportLimited = box.bottom >= this.win.innerHeight - 8.5;
    if (height < box.height || (viewportLimited && top < box.top)) {
      index.restoredHeight = height;
      this.size(index);
    }
    this.position(index, index.x, top, false, box);
  }

  expose(index, id) {
    this.front(index);
    if (index.folded) this.setFolded(index, false);
    if (index.record?.ids.has(id)) index.record.show(true);
  }

  raise(id, focus = false) {
    const record = this.moved.get(id);
    if (!record) return false;
    const { window: index, entry, root } = record;
    this.expose(index, id);
    if (!root) revealSelection(entry, { scroller: index.body, margin: 0 });
    if (focus) (root ? index.title : cardIn(entry)).focus({ preventScroll: true });
    return true;
  }

  land(id, { waiting = false, question = false } = {}) {
    const item = this.messages().get(id);
    if (!this.eligible(item)) return null;
    const record = this.moved.get(id);
    const cover = (question || waiting) && this.windows.get(coverKey(item.stack_position?.root_id ?? id));
    const row = cover && cover.cover.sheet.querySelector(`[data-question-source="${this.win.CSS.escape(id)}"]`);
    const useRow = row && (!record || question && record.window === cover);
    const index = useRow ? cover : record?.window;
    if (!index) return null;
    this.expose(index, id);
    if (!useRow) this.peekMessage?.(id);
    const entry = this.moved.get(id)?.entry;
    const target = useRow ? row : entry && opened(entry);
    if (!target?.isConnected) return null;
    revealSelection(target, { scroller: index.body, margin: 0 });
    return target;
  }

  landCoverWait(root, source) {
    const index = this.windows.get(coverKey(root));
    if (!index?.cover) return null;
    const selector = `[data-cover-wait-source="${this.win.CSS.escape(source)}"]`;
    const row = () => index.cover.sheet.querySelector(selector);
    if (!row()) return null;
    this.expose(index, source);
    const target = row();
    revealCoverDetails(target);
    if (!target?.isConnected || !target.getClientRects().length) return null;
    revealSelection(target, { scroller: index.body, margin: 0 });
    return target;
  }

  holdReadingPlace(pictureStrip = null) {
    const held = [];
    for (const index of this.windows.values()) {
      if (index.folded) continue;
      const body = index.body;
      let target = interactionTarget(body);
      if (!target && body.scrollTop > 0 && pictureStrip && body.contains(pictureStrip)) {
        const viewport = body.getBoundingClientRect();
        let card = null;
        for (const entry of body.querySelectorAll('.message-card')) {
          const bounds = entry.getBoundingClientRect();
          if (bounds.height <= 0 || bounds.bottom <= viewport.top || bounds.top >= viewport.bottom) continue;
          card ??= entry;
          if (bounds.top >= viewport.top) { card = entry; break; }
        }
        if (card) target = { node: card, writing: false };
      }
      const restore = holdInteraction(body, target);
      if (restore) held.push(() => {
        restore();
        index.interactionLayout?.rebase();
      });
    }
    return held.length ? () => held.forEach(restore => restore()) : null;
  }

  get needsConnectedEntries() { return this.windows.size > 0 || this.unrestored.size > 0; }

  sync(arrivals = null) {
    if (!this.needsConnectedEntries) return;
    if (this.current() && this.desktop.matches && !this.restoring && this.windows.size < LIMIT) {
      for (const saved of this.unrestored.values()) {
        if (saved.cover) {
          const sheet = this.findCover(saved.id);
          if (sheet) this.openCover(sheet, { saved, focus: false });
        } else if (saved.dossier === true && this.canOpenLoadedDossier(saved.id)) {
          this.openLoadedDossier(saved.id, { saved, focus: false });
        }
      }
    }
    const messages = this.messages();
    for (const index of this.windows.values()) {
      if (index.remote) continue;
      if (index.cover) {
        if (!index.cover.section.isConnected || !index.cover.sheet.isConnected) this.close(index.key);
      } else {
        const item = messages.get(index.id);
        if (!insideMessageAvailable(item) || index.first &&
            (item.stack_position?.root_id !== index.id || this.findCover(index.id))) this.close(index.key);
      }
    }
    const messageWindows = [...this.windows.values()].filter(index => !index.record && !index.remote);
    const coverWindows = [...this.windows.values()].filter(index => index.record);
    if (!messageWindows.length && !coverWindows.length) return;
    const replies = new Map();
    if (messageWindows.length) for (const item of messages.values()) {
      if (!item.reply_to || item.topic_id !== this.topicId || !insideMessageAvailable(item)) continue;
      const children = replies.get(item.reply_to) ?? [];
      children.push(item); replies.set(item.reply_to, children);
    }
    const wanted = new Map();
    for (const index of messageWindows) {
      const thread = [messages.get(index.id)];
      wanted.set(index.id, index);
      for (const item of thread) {
        if (item.id !== index.id && item.author_id !== this.viewer) continue;
        for (const child of replies.get(item.id) ?? []) {
          if (this.windows.has(child.id) || wanted.has(child.id)) continue;
          thread.push(child); wanted.set(child.id, index);
        }
      }
      index.thread = thread.sort((a, b) => a.seq - b.seq);
    }
    let rememberedUnread = false, rememberedHistory = false, recoveryBatch;
    for (const index of coverWindows) {
      const opening = messages.get(index.id);
      index.designedOpening = opening?.design && this.eligible(opening) ? opening : null;
      if (index.designedOpening && !wanted.has(index.id)) wanted.set(index.id, index);
      index.coverReplies = this.coverReplies(index.id, messages.values());
      if (index.first) {
        if (!wanted.has(index.id)) wanted.set(index.id, index);
        const cursor = this.earlier(index.id);
        if (index.historyCursor !== null && cursor !== index.historyCursor &&
            (cursor === null || index.historyCursor === undefined || cursor < index.historyCursor)) {
          index.historyCursor = cursor;
          rememberedHistory = true;
        }
      }
      index.thread = index.first ? index.coverReplies : index.coverReplies.filter(item => {
        if (this.coverTearouts.get(item.id) === index.id) return this.windows.get(item.id)?.tornFromCover === index.id;
        if (item.seq > index.openedThrough || index.priorUnread.has(item.id)) return true;
        if (!this.unread(item) && !index.record.keepsAddressed(item)) return false;
        // Remember the same cards across reads and folds, including those
        // admitted from earlier pages. Only unread cards get the New label.
        index.priorUnread.add(item.id);
        rememberedUnread = true;
        return true;
      });
      // priorUnread also contains ordinary unread cards and skips live
      // arrivals. Persist just protected IDs whenever membership changes.
      const addressed = new Set();
      for (const item of index.thread) if (!wanted.has(item.id)) {
        wanted.set(item.id, index);
        if (index.record.keepsAddressed(item)) addressed.add(item.id);
      }
      for (const id of index.addressed ?? []) {
        if (!messages.has(id) && !this.coverTearouts.has(id)) addressed.add(id);
      }
      if (addressed.size !== (index.addressed?.size ?? 0) || [...addressed].some(id => !index.addressed.has(id))) {
        index.addressed = addressed;
        rememberedHistory = true;
      }
    }
    let poppedChanged = false;
    for (const [id, record] of this.moved) {
      if (wanted.get(id) === record.window && this.entry(id) === record.entry) continue;
      if (!record.window.cover) poppedChanged = true;
      this.returnCard(id); record.line.remove();
    }
    for (const index of messageWindows) {
      let next = index.body.firstElementChild;
      for (const item of index.thread) {
        if (!this.moved.has(item.id)) {
          const entry = this.materialize(item);
          if (entry?.isConnected) {
            this.move(index, item, entry, item.id === index.id);
            poppedChanged = true;
          }
        }
        const record = this.moved.get(item.id);
        if (!record) continue;
        if (record.entry !== next) index.body.insertBefore(record.entry, next);
        next = record.entry.nextElementSibling;
        const name = this.nameOf(messageWriter(item)), words = messagePreview(item);
        record.jump.textContent = record.root ? `↗ ${name} · ${shownTime(item.sent_ms)} · Popped out` : `${name}: ${words} ↗`;
        this.paintFold?.(record.entry, item);
      }
      this.paint(index);
    }
    for (const index of coverWindows) {
      if (index.first) this.paintDossierFirst(index, wanted.get(index.id));
      this.paintCoverThread(index, wanted, arrivals);
      // Start once, after placement. Neither landing on a resident card nor
      // saving, closing or replying in the window waits on this read.
      if (!this.restoring && index.recoverAddressed) {
        index.recoverAddressed = false;
        index.recovery = this.restoreAddressed(index, recoveryBatch ??= {});
      }
    }
    if (rememberedUnread || rememberedHistory) this.save();
    if (poppedChanged) this.windowsChanged();
  }

  paintDossierFirst(index, owner) {
    const item = this.messages().get(index.id);
    if (owner === index) {
      index.firstReference?.remove();
      if (!this.moved.has(index.id)) {
        const entry = this.materialize(item);
        if (entry?.isConnected) this.move(index, item, entry, true);
      }
      const record = this.moved.get(index.id);
      if (record?.window === index) {
        record.jump.textContent = '↗ Dossier · Popped out';
        this.paintThumb(record.thumbs, item);
      }
    } else if (owner) {
      const reference = index.firstReference ??= element(this.doc, 'button', 'message-window-jump cover-window-popped-out');
      reference.textContent = `↗ ${this.nameOf(messageWriter(item))} · ${messagePreview(item)}`;
      reference.onclick = () => this.raise(item.id, true);
      if (!reference.isConnected) index.first.append(reference);
    }
  }

  paintCoverThread(index, wanted, arrivals) {
    const opening = index.designedOpening;
    if (opening && wanted.get(index.id) === index) {
      if (!this.moved.has(index.id)) {
        const entry = this.materialize(opening);
        if (entry?.isConnected) this.move(index, opening, entry);
      }
      const moved = this.moved.get(index.id);
      if (moved) {
        // A designed opener is the same real card. Keep it above the
        // replies so it does not contribute to their 'Since you looked' count.
        if (moved.entry.nextElementSibling !== index.since) index.body.insertBefore(moved.entry, index.since);
        const name = this.nameOf(messageWriter(opening));
        moved.jump.textContent = `↗ ${name} · In cover window`;
        this.paintThumb(moved.thumbs, opening);
        this.paintFold?.(moved.entry, opening);
      }
    }
    const children = new Map(index.thread.map(item => [item.id, []])), roots = [];
    for (const item of index.thread) {
      const group = children.get(item.reply_to);
      if (group) group.push(item);
      else roots.push(item);
    }
    const pending = roots.map(item => [item, false]).reverse(), references = new Map();
    const rows = [];
    while (pending.length) {
      const [item, reply] = pending.pop();
      const replies = children.get(item.id);
      for (let at = replies.length - 1; at >= 0; at--) pending.push([replies[at], true]);
      const name = this.nameOf(messageWriter(item));
      let row;
      if (wanted.get(item.id) === index) {
        if (!this.moved.has(item.id)) {
          const entry = this.materialize(item);
          if (entry && (entry.isConnected || index.first)) this.move(index, item, entry);
        }
        const record = this.moved.get(item.id);
        if (!record) continue;
        cardIn(record.entry).toggleAttribute('data-reply-parent-visible', item.reply_to === index.id);
        const windowName = index.first ? 'dossier' : 'cover';
        record.jump.textContent = `↗ ${name} · ${shownTime(item.sent_ms)} · In ${windowName} window`;
        this.paintThumb(record.thumbs, item);
        this.paintFold?.(record.entry, item);
        row = record.entry;
      } else if (this.moved.has(item.id)) {
        row = index.references.get(item.id) ?? element(this.doc, 'button', 'message-window-jump cover-window-popped-out');
        row.onclick = () => this.raise(item.id, true);
        const tornOut = this.windows.get(item.id)?.tornFromCover === index.id;
        row.textContent = `↗ ${name} · ${shownTime(item.sent_ms)} · Popped out`;
        if (tornOut) row.setAttribute('aria-label', `Open window for ${name} · ${messagePreview(item)}`);
        else row.removeAttribute('aria-label');
        references.set(item.id, row);
      }
      if (!row) continue;
      row.toggleAttribute('data-cover-window-reply', reply);
      rows.push({ item, entry: row });
    }
    for (const [id, row] of index.references) if (!references.has(id)) row.remove();
    index.references = references;
    if (index.history) this.paintHistory(index);
    index.record.paint(rows, arrivals);
    this.paint(index);
  }

  paint(index) {
    if (index.remote) {
      index.header.classList.add('message-window-header');
      index.title.setAttribute('aria-label', index.folded ? 'Expand dossier window' : 'Fold dossier window');
    }
    else if (index.cover) this.paintCover(index);
    else if (index.first) {
      const item = this.messages().get(index.id);
      if (!item) return;
      const name = item.stack_position?.name?.text || dossierPreview(item, { viewer: this.viewer }) || 'Dossier';
      index.panel.setAttribute('aria-label', `Dossier: ${name}`);
      index.byline.textContent = 'Dossier';
      const count = index.coverReplies.length;
      index.preview.textContent = count === 1 ? '· 1 reply' : `· ${count} replies`;
      const starred = this.messageStarred(item);
      const starLabel = starred ? 'Unstar' : 'Star for me';
      index.star.textContent = starred ? '★' : '☆';
      index.star.setAttribute('aria-label', starLabel);
      index.star.setAttribute('aria-pressed', String(starred));
      this.paintDossierNewest(index, index.coverReplies.at(-1));
    } else {
      const item = this.messages().get(index.id);
      if (!item) return;
      const name = this.nameOf(messageWriter(item));
      index.panel.setAttribute('aria-label', `Message from ${name} · ${shownTime(item.sent_ms)}`);
      index.byline.textContent = name;
      index.preview.textContent = '· ' + messagePreview(item);
      this.paintHistory(index);
      this.paintThumb(index.thumbs, item);
      this.paintUpdate(index, item);
    }
    if (!index.remote) this.paintWindowReading(index);
    index.title.setAttribute('aria-expanded', String(!index.folded));
    index.panel.dataset.folded = String(index.folded);
    index.body.hidden = index.folded; index.footer.hidden = index.folded;
    if (!index.remote) this.paintHeader(index);
    this.size(index);
    if (!index.remote && !index.folded && (!index.cover || this.moved.get(index.id)?.window === index)) this.expandRoot(index);
    this.scheduleReading();
  }

  expandRoot(index) {
    const item = this.messages().get(index.id), moved = this.moved.get(index.id);
    const card = moved && cardIn(moved.entry);
    if (!item?.preview || !card || moved.window !== index ||
        card.dataset.whole === 'shown' || card.dataset.folded === 'true') return;
    const revision = revisionOf(item);
    if (moved.expanding === revision) return;
    const current = () => this.current() && !index.folded && this.moved.get(index.id) === moved &&
      revisionOf(this.messages().get(index.id)) === revision;
    moved.expanding = revision;
    void this.expand(card, item, current, moved.feedHeight).finally(() => {
      if (moved.expanding === revision) delete moved.expanding;
    });
  }

  clearHeader(index) {
    index.cardHeader?.classList.remove('message-window-header');
    if (index.cover) this.paintAgentPill?.(index.cover.sheet?.querySelector('.cover-keeper'), null);
    index.headerSurface?.removeEventListener('click', index.headerClick);
    index.cardHeader = index.headerSurface = null;
    index.controls.remove();
  }

  paintHeader(index) {
    const moved = this.moved.get(index.id);
    const card = index.cover?.sheet ?? (moved?.window === index ? cardIn(moved.entry) : null);
    const header = index.cover
      ? card?.querySelector('.cover-header-content')
      : index.first ? null : card?.querySelector(':scope > .message-author');
    const placed = !index.folded && header ? header : null;
    const host = placed ?? index.header;
    if (index.cardHeader !== placed) {
      this.clearHeader(index);
      index.cardHeader = placed;
      if (placed) {
        placed.classList.add('message-window-header');
        index.headerSurface = index.cover ? placed.parentElement : placed;
        index.headerSurface.addEventListener('click', index.headerClick);
      }
    }
    index.header.hidden = Boolean(placed);
    index.header.classList.toggle('message-window-header', !placed);
    index.header.classList.toggle('message-window-legacy-open', Boolean(index.cover && !index.folded && !placed));
    if (!placed && card) {
      const style = this.win.getComputedStyle(card);
      index.header.style.backgroundColor = style.backgroundColor;
      index.header.style.color = style.color;
      if (index.cover) {
        index.header.style.setProperty('--window-cover-muted', style.getPropertyValue('--muted'));
        index.header.style.setProperty('--window-cover-line', style.getPropertyValue('--line'));
      }
    }
    if (index.controls.parentElement !== host) host.append(index.controls);
    const item = this.messages().get(index.id);
    const writer = index.cover ? index.cover.cover.writer ?? index.cover.cover.by : item && messageWriter(item);
    if (index.cover) {
      this.paintAgentPill?.(placed ? card.querySelector('.cover-keeper') : index.legacyWriter, writer,
        () => index.cover.sheet?.querySelector('.cover-keeper[data-window-agent-trigger]') ??
          (index.legacyWriter.hasAttribute('data-window-agent-trigger') ? index.legacyWriter : null));
    }
    if (index.foldPill.textContent !== index.byline.textContent) index.foldPill.textContent = index.byline.textContent;
    const showFoldPill = !index.first && index.folded && this.paintAgentPill?.(index.foldPill, writer);
    index.foldPill.hidden = index.foldCue.hidden = !showFoldPill;
  }

  paintReaction(id) {
    const thumbs = this.moved.get(id)?.thumbs ?? this.windows.get(id)?.thumbs;
    const item = thumbs && this.messages().get(id);
    if (item) this.paintThumb(thumbs, item);
  }

  paintUpdates() {
    if (!this.windows.size) return;
    const messages = this.messages();
    for (const index of this.windows.values()) if (!index.record && messages.has(index.id)) this.paintUpdate(index, messages.get(index.id));
  }

  paintUpdate(index, item) {
    const previous = index.update;
    const update = this.update(item, previous, index.updateStatus);
    if (previous !== update) {
      previous?.remove();
      if (update) index.actions.prepend(update);
      else index.updateStatus.textContent = '';
      index.update = update;
    }
    if (update) update.hidden = index.folded;
  }

  maximumWidth() {
    return this.win.innerWidth - 16;
  }

  minimumWidth() {
    // During a desktop transition WebKit can still measure the phone drawer.
    // It starts at the left edge even when a scrollbar reduces its width.
    const rail = this.doc.getElementById('things')?.getBoundingClientRect();
    return rail?.left > 0 && rail.width > 0 && rail.width <= this.maximumWidth() ? rail.width : 240;
  }

  size(index) {
    index.width = clamp(index.width, index.minWidth, this.maximumWidth());
    index.panel.style.width = index.width + 'px';
    // A ceiling lets the grid fit its header, body and footer as their
    // intrinsic height changes, without losing the person's chosen height.
    const height = Math.min(index.height ?? Infinity, index.restoredHeight ?? Infinity);
    if (!index.folded && Number.isFinite(height)) index.panel.style.setProperty('--message-window-height', height + 'px');
    else index.panel.style.removeProperty('--message-window-height');
    if (index.remote) this.syncScrollLine(index.body);
    else this.pendingScrollLines.add(index.body);
  }

  syncSizedScrollLines() {
    // Sizing may clamp the scroll offset. Read the settled bodies together
    // before painting their separators so restoring several windows does
    // not force a layout after each resize.
    const lines = [];
    for (const body of this.pendingScrollLines) {
      lines.push([body.parentElement, body.scrollTop > 0]);
    }
    this.pendingScrollLines.clear();
    for (const [panel, scrolled] of lines) panel.toggleAttribute('data-window-scrolled', scrolled);
  }

  syncScrollLine(body) {
    body.parentElement.toggleAttribute('data-window-scrolled', body.scrollTop > 0);
  }

  placeDeferred() {
    for (const index of this.windows.values()) {
      if (index.deferredPosition !== undefined) this.position(index, index.x, index.y, index.deferredPosition);
    }
    if (this.windows.size) this.scheduleReading();
  }

  position(index, x, y, fully = false, box = null, barHeight = null) {
    if (this.layer.hasAttribute('data-feed-hidden')) {
      index.x = x;
      index.y = y;
      index.deferredPosition = index.deferredPosition || fully;
      return;
    }
    delete index.deferredPosition;
    box ??= index.panel.getBoundingClientRect();
    index.x = fully ? clamp(x, 8, this.win.innerWidth - box.width - 8) : clamp(x, 72 - box.width, this.win.innerWidth - 72);
    let top;
    if (index.folded) {
      barHeight ??= index.header.getBoundingClientRect().height;
      const foldOffset = Math.max(0, (index.expandedHeight ?? barHeight) - barHeight);
      top = clamp(y + foldOffset, 8, this.win.innerHeight - barHeight - 8);
      // Drag and storage use the full-size top even when only the bar is visible.
      index.y = top - foldOffset;
    } else {
      top = index.y = clamp(y, 0, this.win.innerHeight - (fully ? box.height + 8 : 34));
    }
    index.panel.style.setProperty('--message-window-top', top + 'px');
    index.panel.style.transform = `translate3d(${index.x}px,${top}px,0)`;
  }

  press(event) {
    this.dragClick = null;
    this.headerPress = null;
    if (this.gesture?.active || event.button !== 0 || event.pointerType === 'touch' || !this.desktop.matches || !this.current()) return;
    const panel = event.target.closest('.message-window');
    const index = this.windows.get(panel?.dataset.windowKey);
    if (index) {
      this.front(index);
      const selection = this.win.getSelection?.();
      this.headerPress = { index, range: selection?.rangeCount ? selection.getRangeAt(0).cloneRange() : null };
    }
    const coverEntry = index?.record && event.target.closest('[data-cover-window-entry]:not([data-floating-root])');
    const torn = coverEntry && this.moved.get(coverEntry.dataset.id);
    if (torn && torn.window === index) {
      const author = event.target.closest('.message-card > .message-author');
      const control = event.target.closest('a, button, input, textarea, [contenteditable], [role=button]:not(.author-name, .delegated-for)');
      if (!author || !coverEntry.contains(author) || control && author.contains(control)) return;
      const box = author.getBoundingClientRect();
      this.gesture = { pointer: event.pointerId, startX: event.clientX, startY: event.clientY, id: coverEntry.dataset.id, torn,
        grabX: event.clientX - box.left, grabY: event.clientY - box.top };
      return;
    }
    const resize = Boolean(event.target.closest('.message-window-resize'));
    let header = event.target.closest(index
      ? '.message-window-header, .message-author > .author-name, .message-author > .delegated-for'
      : '[data-cover-window-handle], .message-author, .stack-head-card > .stack-head');
    if (index && !header && !resize) {
      const topHeader = index.cardHeader ?? index.header;
      // Padding and gutters can belong to the card or panel around the visible header.
      if (event.clientY < topHeader.getBoundingClientRect().bottom) header = topHeader;
    }
    const roleButton = index && event.target.closest('[role=button]');
    const headerButton = roleButton && header?.contains(roleButton) &&
      !roleButton.matches('.author-name, .delegated-for, [data-window-agent-trigger]');
    if (!resize && (!header || headerButton || event.target.closest(
      'a, button:not(.message-window-title,[data-window-agent-trigger]), input, [contenteditable]'))) return;
    const sheet = !index && header?.closest('[data-cover-window-source]');
    const id = sheet ? null : header?.closest('.message-card')?.dataset.id ?? header?.closest('.reply-stack')?.dataset.stack;
    const entry = id && this.entry(id);
    if (!index && !sheet && (!entry || !this.eligible(this.messages().get(id)))) return;
    if (resize && index) index.minWidth = this.minimumWidth();
    const box = (panel ?? (sheet || entry)).getBoundingClientRect();
    this.gesture = { pointer: event.pointerId, startX: event.clientX, startY: event.clientY,
      index, box, resize, id, sheet, x: index?.x, y: index?.y, height: index?.height,
      grabX: event.clientX - box.left, grabY: event.clientY - (header?.getBoundingClientRect().top ?? box.top) };
  }

  travel(event) {
    const gesture = this.gesture;
    if (!gesture || gesture.pointer !== event.pointerId) return;
    const dx = event.clientX - gesture.startX, dy = event.clientY - gesture.startY;
    if (!gesture.active) {
      if (Math.hypot(dx, dy) <= 6) return;
      if (!gesture.index) {
        if (gesture.torn && this.moved.get(gesture.id) !== gesture.torn) { this.gesture = null; return; }
        const options = { point: { x: event.clientX, y: event.clientY,
          grabX: gesture.grabX, grabY: gesture.grabY, headerGrab: Boolean(gesture.torn) }, focus: false };
        gesture.index = gesture.sheet ? this.openCover(gesture.sheet, options) : this.open(gesture.id, options);
        if (!gesture.index) { this.gesture = null; return; }
        gesture.x = gesture.index.x - dx; gesture.y = gesture.index.y - dy;
        gesture.box = gesture.index.panel.getBoundingClientRect();
      }
      gesture.active = true;
      if (!gesture.resize) {
        this.closeAgentCard?.(gesture.index.panel);
        gesture.index.panel.classList.add('message-window-dragging');
      }
      this.layer.setPointerCapture?.(event.pointerId);
    }
    event.preventDefault();
    gesture.dx = dx; gesture.dy = dy;
    if (!this.frame) this.frame = this.win.requestAnimationFrame(() => this.drag());
  }

  drag() {
    this.frame = 0;
    const { index, box, resize, x, y, height, dx, dy } = this.gesture;
    if (resize) {
      index.width = Math.min(box.width + dx, this.win.innerWidth - Math.max(0, x) - 8);
      // Ignore tiny vertical drift while moving the corner sideways.
      const vertical = Math.abs(dy) <= RESIZE_DRIFT && Math.abs(dx) > Math.abs(dy) ? 0 : dy;
      if (vertical) index.restoredHeight = null;
      this.gesture.resizeVertical = vertical;
      const room = this.win.innerHeight - Math.max(0, y) - 8;
      // Resize from the visible corner. A downward drag cannot lower the
      // saved ceiling if shorter content or the viewport hid that height.
      if (vertical > 0) index.height = Math.max(height ?? 0, clamp(box.height + vertical, MIN_RESIZE_HEIGHT, room));
      else index.height = vertical < 0 ? clamp(box.height + vertical, MIN_RESIZE_HEIGHT, room) : height;
      this.size(index);
    } else this.position(index, x + dx, y + dy, false, box);
  }

  release(pointer) {
    if (this.gesture?.pointer !== pointer) return;
    if (this.frame) { this.win.cancelAnimationFrame(this.frame); this.drag(); }
    if (this.gesture.active) {
      const { index, resizeVertical, x, y } = this.gesture;
      this.dragClick = pointer;
      index.panel.classList.remove('message-window-dragging');
      if (index.folded && (index.x !== x || index.y !== y)) index.movedWhileFolded = true;
      if (resizeVertical) {
        const { height, box } = this.gesture;
        const reached = Math.ceil(index.panel.getBoundingClientRect().height);
        const fitted = Math.max(MIN_RESIZE_HEIGHT, reached);
        // Save a shrink or the part of an increase the visible corner reached.
        // A downward drag at the content limit leaves the old ceiling intact.
        const ceiling = resizeVertical < 0 ? Math.min(index.height, fitted)
          : reached > Math.ceil(box.height) ? Math.max(height ?? 0, fitted) : height;
        if (ceiling !== index.height) {
          index.height = ceiling;
          this.size(index);
        }
      }
      index.seen = Date.now();
      this.save();
    }
    this.gesture = null;
    this.scheduleReading();
  }
}
