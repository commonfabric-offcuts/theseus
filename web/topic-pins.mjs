import { isPictureAttachment } from './api.mjs';
import { coverOf, coverSheet } from './dossier-cover.mjs';
import { coverUpdateMenuItem, mayAskForUpdate, messageUpdateActivity, pinUpdateButton, updateMenuItem } from './cover-refresh.mjs';
import { checkedView, readFailure } from './freshness.mjs';
import { showDossierUndo } from './dossier-undo-notice.mjs';
import { linkNode, messageLink, pageLink, placeLink } from './links.mjs';
import { linkBrowser, linkFavicon, linkURL } from './workspace-links.mjs';
import { menuDoor } from './menu-door.mjs';
import { markDoneMenuItem } from './stack-menu-items.mjs';
import { pinPanel, pinPagePreview, pinWikiPreview } from './pin-panel.mjs';
import { pinTile } from './pin-tile.mjs';
import { fileGlyph, fileKind, fileSize } from './file-tile.mjs';
import { glyph } from './glyphs.mjs';
import { paintThumb } from './image-pick.mjs';
import { paintByline } from './message-attribution.mjs';
import { revisionOf } from './message-edit-writing.mjs';
import { parseRoute, routeHref, topicTarget, topicWikiTarget } from './topic-navigation.mjs';

const keyFor = (id, kind, attachmentId) => JSON.stringify([id, kind, attachmentId]);
const attachmentPin = kind => kind === 'picture' || kind === 'file';
const pinKey = pin => keyFor(pin.id, pin.kind, pin.attachment_id);
const pictureKey = pin => {
  const file = pin.kind === 'wiki_page' ? pin.photo : pin;
  if (pin.moved || !file?.attachment) return null;
  return JSON.stringify([file.source_ref, file.attachment.id, file.attachment.sha256]);
};

// A newer picture changes the open preview, never the tile, fold key or unpin target.
function panelPicture(pin) {
  const file = pin.latest_attachment;
  return file ? { ...pin, title: file.name, attachment_id: file.id, attachment: file } : pin;
}

function pictureSource(pin) {
  return { source_ref: pin.source_ref, attachment: { id: pin.attachment_id, sha256: pin.attachment.sha256 } };
}

function wikiCaption(kind) {
  return !kind || kind === 'home' ? 'Wiki' : 'Wiki · ' + kind.replace(/^./u, first => first.toUpperCase());
}

function pinTarget(topic_id, pin) {
  if (pin.kind === 'link') return { topic_id, link_seq: Number(pin.id) };
  if (pin.kind === 'wiki_page') return { topic_id, page_id: pin.id };
  if (pin.kind === 'page') return { topic_id, item_id: pin.id };
  return { topic_id, message_id: pin.id, ...(attachmentPin(pin.kind) && { attachment_id: pin.attachment_id }) };
}

function pinChoice(pin, pinned, change) {
  return { key: 'pin-' + pin.kind, label: pinned ? 'Unpin' : 'Pin to top',
    glyph: pinned ? 'unpin' : 'pin', act: () => change(pin, !pinned) };
}

async function writePin(send, topicId, pin, pinned) {
  const receipt = await send(pinTarget(topicId, pin), { kind: pin.kind, pinned });
  if (receipt?.status !== 'committed') throw Error(receipt?.error?.message ?? 'The pin change could not be confirmed.');
  return receipt.result?.changed;
}

// A phone's picture page has no topic list. Read just the verified message's
// bounded Pins summary when opening its menu, including after stepping pictures.
export async function picturePagePin({ source, attachment }, { view, send }, current) {
  const topicId = source.topic_id;
  const pin = { kind: 'picture', id: source.source_ref.id, attachment_id: attachment.id };
  const answer = await view('topic_pins', { topic_id: topicId });
  if (!current() || answer.topic_id !== topicId || !Array.isArray(answer.pins)) return null;
  return pinChoice(pin, answer.pins.some(row => pinKey(row) === pinKey(pin)),
    (item, pinned) => current() && writePin(send, topicId, item, pinned));
}

const INITIAL_ROWS = 5;
const replyCount = count => (count ?? 0) + (count === 1 ? ' reply' : ' replies');
const footerText = count => (count > 0 ? replyCount(count) + ' · ' : '') + 'Open in topic ›';
const topicChanges = new Set(['acts', 'dossier_move', 'whisper', 'source_cover']);
const summaryChanges = new Set([...topicChanges, 'delivery', 'mark', 'edit', 'removal', 'withdrawal',
  'memory', 'workspace', 'file_carriers', 'edit_session', 'reaction']);
const messageChanges = new Set(['reaction', 'delivery', 'mark', 'edit', 'removal', 'withdrawal',
  'acts', 'message_design', 'question', 'answered_in']);
const lostContent = new Set(['whisper', 'removal', 'withdrawal', 'dossier_move']);
const panelChanges = new Set([...lostContent, ...topicChanges, 'edit', 'message_design', 'question', 'answered_in']);

export class TopicPins {
  constructor({ host, topicId, workspaceId, openWikiPage, bootstrap, read, send, current, nameOf, paintCard, openTopic, openMessage, openPreview = openMessage,
    openPicture, openFile, openPage, thumbnail, center, openWindow, openMenu, copyLink, see, onScreen, active, run, focusFeed,
    canUpdate = () => true, markDone, hold = paint => paint(), isChatBubble }) {
    Object.assign(this, { host, topicId, workspaceId, openWikiPage, bootstrap, read, send, current, nameOf, paintCard, openTopic, openMessage, openPreview,
      openPicture, openFile, openPage, thumbnail, center, openWindow, openMenu, copyLink, see, onScreen, active, run, focusFeed, canUpdate, markDone, hold, isChatBubble });
    this.doc = host.ownerDocument;
    this.rows = new Map();
    this.pending = new Set();
    this.pinNotices = new Map();
    this.workspacePages = new Set();
    this.wikiPages = new Set();
    this.abort = new AbortController();
    const win = this.doc.defaultView;
    if (win?.IntersectionObserver) {
      this.visible = new win.IntersectionObserver(entries => {
        if (this.abort.signal.aborted) return;
        for (const entry of entries) if (entry.isIntersecting) {
          this.visible.unobserve(entry.target);
          entry.target.loadThumbnail?.();
        }
      });
    }
    // A separate picture tab can add the first private pin or remove the last
    // without emitting a change key. Coalesce tab, window and history returns.
    const onReturn = () => {
      if (this.doc.visibilityState !== 'visible') return;
      this.schedule(true);
    };
    const options = { signal: this.abort.signal };
    win?.addEventListener?.('pageshow', event => { if (event.persisted) onReturn(); }, options);
    win?.addEventListener?.('focus', onReturn, options);
    this.doc.addEventListener?.('visibilitychange', onReturn, options);
    this.header = this.node('span', 'topic-pins-lead');
    this.header.append(glyph('pin', this.doc, 13));
    this.list = this.node('div', 'topic-pins-list');
    this.more = this.button('', async () => { this.expanded = !this.expanded; this.hold(() => this.paint()); });
    this.more.className = 'topic-pins-more';
    host.replaceChildren(this.header, this.list, this.more);
  }

  node(tag, className, words = '') {
    const node = this.doc.createElement(tag);
    node.className = className;
    node.textContent = words;
    return node;
  }

  button(words, act) {
    const button = this.node('button', '', words);
    button.type = 'button';
    button.onclick = () => this.run(act);
    return button;
  }

  start() {
    if (!this.current() || this.started || this.abort.signal.aborted) return;
    this.started = true;
    return this.refresh();
  }

  dispose({ retiring = false } = {}) {
    this.closeMenu();
    this.rail?.clear();
    this.abort.abort();
    for (const dismiss of this.pinNotices.values()) dismiss();
    this.pinNotices.clear();
    this.visible?.disconnect();
    clearTimeout(this.timer);
    this.timer = null;
    if (retiring) {
      // The shell discards the host. Each painted copy still owns its resources.
      for (const row of this.rows.values()) {
        row.open?.fade?.cancel();
        for (const entry of row.nodes.values()) entry.release?.({ retiring });
        row.nodes.clear();
      }
    } else {
      this.host.hidden = true;
      this.host.replaceChildren();
      for (const row of this.rows.values()) this.replaceCards(row);
    }
    this.rows.clear();
    this.workspacePages.clear();
    this.wikiPages.clear();
    if (!retiring) this.pinsChanged?.();
  }

  schedule(force = false) {
    if (!this.started || (!force && !this.rows.size && !this.hasTrashedPins) || this.timer || this.abort.signal.aborted) return;
    this.timer = setTimeout(() => { this.timer = null; void this.refresh(); }, 160);
  }

  // Outcome changes bypass the topic cursor. Keep watching a deleted
  // page for Undo even while its tile is missing.
  watchWorkspace() {
    return this.workspacePages.size > 0 || this.wikiPages.size > 0 ||
      [...this.rows.values()].some(row => row.pin.kind === 'link');
  }

  workspaceChanged() {
    if (this.doc.visibilityState === 'visible' && (this.loading || this.watchWorkspace())) this.schedule(true);
  }

  watchMessages() {
    return this.hasTrashedPins || this.hasAttachmentPins || [...this.rows.values()].some(({ pin }) => pin.root_id);
  }

  // A topic version alone says nothing about which stack changed. The
  // existing live page also covers our own posts, which have no delivery.
  arrived(items) {
    const roots = new Set(items.map(item => item.stack_position?.root_id ?? item.reply_to ?? item.id));
    for (const row of this.rows.values()) {
      if (!roots.has(row.pin.root_id)) continue;
      if (row.open) row.refreshPanel = true;
      this.schedule();
    }
  }

  // No item means the changes cursor expired. Recheck every open panel.
  changed(item) {
    const kind = item?.resource_kind;
    if (kind === 'pin_workspace') {
      if (item.resource_id === this.topicId) this.workspaceChanged();
      return;
    }
    // Core projects a workspace page change onto the actor cursor as
    // linked_knowledge, identifying the outcome instead of the page.
    if (item?.resource_kind === 'knowledge_page' || item?.resource_kind === 'linked_knowledge') {
      const byPage = item.resource_kind === 'knowledge_page';
      const relevant = byPage ? this.wikiPages.has(item.resource_id) :
        this.wikiPages.size && item.resource_id === this.workspaceId;
      if (!relevant) return;
      for (const row of this.rows.values()) {
        if (row.open && row.pin.kind === 'wiki_page' && (!byPage || row.pin.id === item.resource_id)) row.refreshPanel = true;
      }
      this.schedule(true);
      return;
    }
    if (item?.resource_kind === 'workspace_link') {
      // A different sequence can become the latest save for the same address.
      if ([...this.rows.values()].some(row => row.pin.kind === 'link')) this.schedule();
      return;
    }
    // Wiki archive and restore change the receipt on an open card without
    // changing the message revision. A hidden receipt leaves no ID to match.
    // Coalesce the change page and leave the summary and folded rows alone.
    if (kind === 'topic_knowledge' || kind === 'topic') {
      if (item.resource_id !== this.topicId) return;
      for (const row of this.rows.values()) {
        if (!row.open || row.refreshPanel || !['message', 'dossier'].includes(row.pin.kind)) continue;
        const { open, read } = row;
        row.refreshPanel = true;
        queueMicrotask(() => {
          if (row.open === open && row.read === read && row.refreshPanel && this.current() && row.host.isConnected)
            this.reloadPanel(row, 'background');
        });
      }
      return;
    }
    if (item && !summaryChanges.has(kind) && !panelChanges.has(kind) && kind !== 'participation') return;
    if (kind === 'workspace' && item.resource_id !== this.workspaceId ||
        kind === 'participation' && item.resource_id !== this.topicId) return;
    if (kind === 'whisper') return; // arrived() handles the actual messages.
    // A page-only summary does not opt into pin_hit. An unclassified
    // private message key then has no rows to update. During first load
    // we still need a replacement if the pending snapshot is stale.
    if (messageChanges.has(kind) && !this.loading && !this.watchMessages()) return;
    if (kind === 'file_carriers' && (item.resource_id !== this.topicId || !this.hasAttachmentPins)) return;
    if (kind === 'edit_session' && (item.pin_hit === false || !this.hasAttachmentPins && !this.loading)) return;
    if (kind === 'source_cover' && ![...this.rows.values()].some(({ pin }) => pin.kind === 'cover')) return;
    if (item?.topic_id && item.topic_id !== this.topicId) return;
    if (item?.pin_hit === false && ![...this.rows.values()].some(({ pin, items, loadingItems }) =>
      pin.id === item.resource_id || pin.root_id === item.resource_id || items?.has(item.resource_id) || loadingItems?.has(item.resource_id))) return;
    if (item && topicChanges.has(item.resource_kind) && item.resource_id !== this.topicId) {
      // A second move names the previous and new topics, not the original one.
      if (item.resource_kind === 'dossier_move' && [...this.rows.values()].some(({ pin }) =>
        attachmentPin(pin.kind) && pin.moved && pin.destination?.id === item.resource_id)) this.schedule();
      return;
    }
    if (!item || lostContent.has(kind) || kind === 'workspace' || kind === 'participation') {
      this.rail?.mask();
      if (this.menuState?.rail) this.closeMenu();
      this.accessEpoch = (this.accessEpoch ?? 0) + 1;
    }
    for (const row of this.rows.values()) {
      // A page revision or attachment key in the summary owns its preview.
      // Message arrivals must not replace a focused control or a decoded image.
      if (item && ['page', 'wiki_page', 'picture', 'file'].includes(row.pin.kind) &&
          !(lostContent.has(item.resource_kind) && [row.pin.id, row.pin.root_id, this.topicId].includes(item.resource_id))) continue;
      if (!row.open) continue;
      if (item && (!panelChanges.has(item.resource_kind) ||
          !(row.items.has(item.resource_id) || row.loadingItems?.has(item.resource_id) ||
            (['message', 'picture', 'file'].includes(row.pin.kind) && item.resource_id === row.pin.id) ||
            item.resource_id === row.pin.root_id || item.resource_id === this.topicId))) continue;
      row.refreshPanel = true;
      // Retire an outstanding source read immediately, before the summary
      // refresh has a chance to start the next panel read.
      if (kind === 'edit') {
        row.read++;
        row.loadingItems = null;
      }
      if (!item || lostContent.has(item.resource_kind)) {
        row.read++;
        row.loadingItems = null;
        row.items.clear();
        this.replaceCards(row);
        // Even if the summary read fails, Fold must remain available while
        // the tile is hidden. Remove all unverified content and actions.
        this.hold(() => {
          const focused = row.panel.contains(this.doc.activeElement);
          row.update?.remove();
          for (const part of row.details) part.remove();
          this.panelBody(row);
          if (focused) this.focusPin(row);
        });
      }
    }
    // A page can return from Trash or the last attachment from an edit hold.
    const wikiWorkspace = item?.resource_kind === 'workspace' && item.resource_id === this.workspaceId && this.wikiPages.size > 0;
    this.schedule(this.loading != null || !item || wikiWorkspace || item.resource_kind === 'memory' || item.resource_kind === 'edit_session');
  }

  async view(name, args, readClass, current = this.current) {
    const answer = checkedView(await this.read(name, { topic_id: this.topicId, ...args }, {
      readClass, signal: this.abort.signal, whileBusy: current,
    }), this.bootstrap.instance_id);
    if (!current() || this.abort.signal.aborted) return null;
    if (answer.topic_id !== this.topicId) throw Error('The pins’ topic could not be confirmed.');
    return answer;
  }

  refresh() {
    if (!this.current() || !this.started || this.abort.signal.aborted) return;
    if (this.loading) { this.readAgain = true; return this.loading; }
    const epoch = this.accessEpoch;
    this.loading = this.view('topic_pins', {}, 'background').then(answer => {
      // A move can retire the page after view resolves but before this turn.
      if (!answer || epoch !== this.accessEpoch || this.abort.signal.aborted || !this.current()) return false;
      if (!Array.isArray(answer.pins)) throw Error('Pins could not be read.');
      this.hasTrashedPins = answer.has_trashed_pins === true;
      this.hasAttachmentPins = answer.has_attachment_pins === true || answer.pins.some(pin => attachmentPin(pin.kind));
      const focus = this.doc.activeElement;
      const before = [...this.rows.values()].filter(row => !row.host.hidden);
      const focused = before.findIndex(row => row.host.contains(focus));
      const next = new Map();
      const paint = () => this.reconcile(answer.pins, next);
      if (this.rows.size || answer.pins.length) this.hold(paint);
      else paint();
      if (focused >= 0 && (!before[focused].host.isConnected || before[focused].host.hidden)) {
        const shown = [...next.values()].filter(row => !row.host.hidden);
        const neighbor = shown[Math.min(focused, shown.length - 1)];
        if (neighbor) this.focusPin(neighbor);
        else this.focusFeed?.();
      } else if (focused >= 0 && this.doc.activeElement !== focus) {
        if (focus.isConnected) focus.focus({ preventScroll: true });
        else this.focusPin(before[focused]);
      } else if (focus === this.more && this.more.hidden) {
        if (next.size) this.focusPin([...next.values()].at(-1));
        else this.focusFeed?.();
      }
      this.rail?.update(answer.pins);
      if (this.menuState?.rail && !this.menuState.current()) this.closeMenu();
      this.pinsChanged?.();
      for (const row of next.values()) if (row.open && row.refreshPanel) this.reloadPanel(row);
      return true;
    }).catch(error => {
      if (this.abort.signal.aborted || !this.current()) return false;
      if (['forbidden', 'authority', 'resync'].includes(readFailure(error).kind)) this.dispose();
      else if (epoch === this.accessEpoch) {
        this.rail?.interrupted(() => this.refresh());
        if (this.menuState?.rail) this.closeMenu();
      }
      return false;
    }).finally(() => {
      this.loading = null;
      if (this.readAgain) { this.readAgain = false; void this.refresh(); }
    });
    return this.loading;
  }

  reconcile(pins, next) {
    for (const pin of pins) {
      // A retirement hides the pin without deleting it. Keep only the ID
      // for restore notifications and let the next summary supply the tile.
      if (pin.kind === 'wiki_page') this.wikiPages.add(pin.id);
      if (pin.kind === 'page') {
        if (pin.scope_kind === 'workspace') this.workspacePages.add(pin.id);
        else this.workspacePages.delete(pin.id);
      }
      const key = pinKey(pin);
      const row = this.rows.get(key) ?? this.makeRow(pin);
      if (row.pin.moved !== pin.moved || row.pin.root_id !== pin.root_id) {
        // A move or split changes the destination. Keep it closed this visit.
        this.close(row);
        row.wantsOpen = false;
      }
      const pageChanged = pin.kind === 'wiki_page'
        ? pin.title !== row.pin.title || pin.page_kind !== row.pin.page_kind || pin.title_cut !== row.pin.title_cut
        : pin.kind === 'page' && (pin.revision !== row.pin.revision ||
          pin.scope_kind !== row.pin.scope_kind || pin.scope_id !== row.pin.scope_id);
      if (pageChanged) row.fullTitle = null;
      if (row.open && (pageChanged || pin.kind === 'picture' && pictureKey(panelPicture(pin)) !== pictureKey(panelPicture(row.pin)))) {
        row.read++;
        row.refreshPanel = true;
        this.panelBody(row, this.node('p', 'muted topic-pin-loading', 'Opening…'));
      }
      row.pin = pin;
      next.set(key, row);
    }
    for (const [key, row] of this.rows) if (!next.has(key)) {
      this.closeMenu(row);
      if (row.thumb) this.visible?.unobserve(row.thumb);
      this.close(row);
      row.host.remove();
    }
    this.rows = next;
    this.paint();
  }

  menuItems(item) {
    if (!this.current() || this.abort.signal.aborted || item.topic_id !== this.topicId ||
        item.removal || item.withdrawal || item.withheld || item.acts?.trashed) return [];
    const root = item.stack_position?.root_id ?? item.dossier?.root_id;
    if (!root) return [];
    if (root !== item.id) return this.directItems({ kind: 'message', id: item.id });
    const choices = [['dossier', 'Whole dossier'], ['cover', 'Cover card'], ['message', 'This card']];
    return choices.map(([kind, title]) => {
      const pinned = this.rows.has(keyFor(item.id, kind));
      const label = pinned ? 'Unpin ' + title.toLowerCase() : title;
      return { key: 'pin-' + kind, openingPin: true, label, glyph: pinned ? 'unpin' : 'pin',
        act: () => this.run(() => this.set({ id: item.id, kind }, !pinned)) };
    });
  }

  pictureItems({ source_ref, attachment, topic_id, inline }) {
    if (topic_id !== this.topicId || source_ref?.kind !== 'message' || !source_ref.id || !attachment?.id || attachment.removal) return [];
    // The standalone picture viewer can pass a minimal descriptor without a MIME type.
    const picture = inline ?? (attachment.inline !== false && (!attachment.content_type || isPictureAttachment(attachment)));
    return this.directItems({ kind: picture ? 'picture' : 'file', id: source_ref.id, attachment_id: attachment.id });
  }

  pageItems(id, scope, workspace) {
    if (!id || !(scope?.kind === 'topic' && scope.id === this.topicId ||
        scope?.kind === 'workspace' && scope.id === workspace)) return [];
    return this.directItems({ kind: 'page', id });
  }

  wikiPageItems(id, workspaceId) {
    if (!id || !workspaceId || workspaceId !== this.workspaceId) return [];
    return this.directItems({ kind: 'wiki_page', id });
  }

  linkItems(seq, workspaceId, save) {
    if (!workspaceId || workspaceId !== this.workspaceId || !this.current() || this.abort.signal.aborted) return [];
    if (save) return [pinChoice({ kind: 'link' }, false, async () => {
      if (!this.current() || this.abort.signal.aborted) return;
      const saved = await save();
      if (!saved) return;
      try { await this.set({ kind: 'link', id: String(saved) }, true, 'Saved to Links and pinned.'); }
      catch (error) { throw Error('Saved to Links. ' + error.message, { cause: error }); }
    })];
    if (!Number.isSafeInteger(seq) || seq <= 0) return [];
    // The strip keeps the original ID. The Knowledge tile follows the newest save.
    const existing = [...this.rows.values()].find(({ pin }) => pin.kind === 'link' && pin.link_seq === seq)?.pin;
    return [pinChoice(existing ?? { kind: 'link', id: String(seq) }, Boolean(existing), (item, value) => this.set(item, value))];
  }

  directItems(pin) {
    if (!this.current() || this.abort.signal.aborted) return [];
    return [pinChoice(pin, this.rows.has(pinKey(pin)), (item, pinned) => this.run(() => this.set(item, pinned)))];
  }

  async set(pin, pinned, notice) {
    const key = pinKey(pin);
    if (!this.current() || this.abort.signal.aborted || this.pending.has(key)) return;
    const original = this.rows.get(key)?.pin ?? pin;
    this.pending.add(key);
    try {
      const changed = await writePin(this.send, this.topicId, pin, pinned);
      // Menu actions can target overflow pins that were never drawn. The
      // row can also disappear before the write is confirmed.
      if (!pinned) this.remember(pin, false);
      if (!this.current() || this.abort.signal.aborted) return;
      await this.loading;
      if (pin.kind === 'page' && !pinned) this.workspacePages.delete(pin.id);
      if (pin.kind === 'wiki_page' && !this.abort.signal.aborted) {
        if (pinned) this.wikiPages.add(pin.id);
        else this.wikiPages.delete(pin.id);
      }
      const confirmed = await (this.started ? this.refresh() : this.start());
      if (!this.current() || this.abort.signal.aborted) return;
      if (changed) {
        // Undo can always remove a new pin. Restoring an old dossier or
        // cover pin requires the original card to still be a root.
        const eligible = pinned || (!original.moved && (attachmentPin(original.kind) || original.kind === 'page' ||
          original.kind === 'wiki_page' || original.kind === 'message' || original.id === original.root_id));
        const restore = original.kind === 'link' && !original.gone
          ? { kind: 'link', id: String(original.link_seq ?? original.id) } : null;
        const undo = eligible || restore ? () => this.run(() => this.set(restore ?? pin, !pinned)) : null;
        // Supersede only this target's notice, including when Undo was
        // followed by another pin before the previous notice expired.
        this.pinNotices.get(key)?.();
        const words = notice ?? (pinned ? 'Pinned to the top of the Feed.' : 'Unpinned.');
        const dismiss = showDossierUndo(this.doc, words, undo, undefined, 'Undo',
          { removed: () => this.pinNotices.delete(key) });
        if (dismiss) this.pinNotices.set(key, dismiss);
      }
      if (!confirmed) throw Error('The pin change is saved. Reopen the topic to update its Pins.');
    } finally {
      this.pending.delete(key);
    }
  }

  control(className, label, icon, act) {
    const button = this.button('', () => act(button));
    button.className = className;
    button.setAttribute('aria-label', label);
    if (icon) button.append(glyph(icon, this.doc));
    else button.textContent = '⋯';
    return button;
  }

  makeRow(pin) {
    const row = { pin, items: new Map(), nodes: new Map(), seen: new Set(), pages: 0, read: 0 };
    const host = row.host = this.node('div', 'topic-pin');
    host.dataset.kind = pin.kind;
    const line = row.line = this.node('div', 'topic-pin-line');
    const open = row.button = this.button('', () => this.toggle(row));
    const { icon, name, title } = pinTile(this.doc, open);
    row.title = title;
    const wiki = pin.kind === 'wiki_page';
    const symbol = row.symbol = { picture: 'image', message: 'conversation', page: 'draft', wiki_page: 'draft' }[pin.kind] ?? 'dossier-closed';
    if (wiki || pin.kind === 'file' || pin.kind === 'link') {
      row.caption = this.node('span', 'topic-pin-kind');
      name.append(row.caption);
    }
    if (pin.kind === 'link') {
      row.linkIcon = icon;
    } else if (pin.kind === 'file') {
      const file = fileGlyph(this.doc);
      file.classList.add('glyph');
      icon.append(file);
    } else if (wiki || pin.kind === 'picture') {
      row.thumb = this.node('span', 'topic-pin-thumbnail');
      icon.append(glyph(symbol, this.doc), row.thumb);
    } else if (pin.kind === 'page') {
      row.sheet = this.node('span', 'topic-pin-sheet');
      row.sheetTitle = this.node('b', '');
      row.excerpt = this.node('span', '');
      row.sheet.append(row.sheetTitle, row.excerpt);
      icon.append(row.sheet);
    } else icon.append(glyph(symbol, this.doc));
    row.unread = this.node('span', 'topic-pin-unread');
    icon.append(row.unread);
    open.onkeydown = event => {
      if (event.key !== 'Delete' || event.repeat || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      event.preventDefault();
      event.stopPropagation();
      this.run(() => this.unpin(row));
    };
    const menu = anchor => this.menu(row, anchor);
    const remove = this.control('topic-pin-remove', 'Unpin', 'close', () => this.unpin(row));
    const actions = this.control('topic-pin-actions', 'Pin actions', null, menu);
    actions.setAttribute('aria-haspopup', 'menu');
    line.append(open, remove, actions);
    menuDoor(line, target => open.contains(target) ? open : null, (button, at) => this.menu(row, button, at));

    // Files and Links open directly without a preview panel.
    host.append(line);
    if (pin.kind === 'file' || pin.kind === 'link') return row;
    const { panel } = Object.assign(row, pinPanel(this, symbol));
    const launch = this.control('topic-pin-launch', wiki ? 'Open page' : 'Open in window',
      wiki ? 'openpage' : 'copy', anchor => this.launch(row, anchor));
    const more = row.menu = this.control('topic-pin-menu', 'Pin actions', null, menu);
    more.setAttribute('aria-haspopup', 'menu');
    row.fold = this.control('topic-pin-fold', 'Fold', 'chevdown', () => this.toggle(row));
    row.details = [row.headIcon, row.heading, launch, more];
    row.head.append(launch, more, row.fold);
    if (pin.kind === 'dossier' || pin.kind === 'cover') {
      menuDoor(panel, target => target.closest('a, button, input, textarea, select, [contenteditable]') ? null : more,
        (button, at) => this.menu(row, button, at), { keyboard: false, touchHold: false });
    }
    host.append(panel);
    return row;
  }

  paintThumbnail(row, show) {
    const { thumb, pin } = row;
    const key = pictureKey(pin);
    if (row.thumbKey !== key) {
      delete thumb.imageWindowSource;
      delete row.headIcon.imageWindowSource;
      row.headIcon.replaceChildren(glyph(row.symbol, this.doc));
      this.visible?.unobserve(thumb);
      thumb.replaceChildren(glyph(row.symbol, this.doc));
      thumb.hidden = !key;
      row.thumbKey = key;
      thumb.loadThumbnail = null;
    }
    if (!key || !show || !this.thumbnail || thumb.loadThumbnail) return;
    thumb.loadThumbnail = () => {
      if (this.abort.signal.aborted || !this.current() || row.thumbKey !== key || !thumb.isConnected) return;
      paintThumb(thumb, key, () => !this.abort.signal.aborted && this.current() && this.thumbnail(pin), image => {
        // Keep the fallback visible until this exact copy has decoded.
        image.onload = async () => {
          const source = image.src;
          try {
            if (typeof image.decode === 'function') await image.decode();
          } catch { return; }
          if (image.src === source && image.isConnected) image.dataset.pinPictureReady = '';
        };
        image.onerror = () => image.remove();
        thumb.append(image);
      }, { decorative: true, imageSource: pin.kind === 'picture' ? pictureSource(pin) : undefined });
    };
    if (this.visible) this.visible.observe(thumb);
    else thumb.loadThumbnail();
  }

  paint() {
    const rows = [...this.rows.values()];
    this.host.hidden = !rows.length;
    if (!rows.length) { this.expanded = false; return; }
    this.host.setAttribute('aria-label', 'Pinned · ' + rows.length + ' · yours, in this topic');
    this.more.textContent = this.expanded ? 'Show fewer' : '+' + (rows.length - INITIAL_ROWS) + ' more';
    this.more.hidden = rows.length <= INITIAL_ROWS;
    this.more.setAttribute('aria-expanded', String(Boolean(this.expanded)));
    for (const [index, row] of rows.entries()) {
      const { pin } = row;
      const show = Boolean(this.expanded) || index < INITIAL_ROWS;
      if (!show && row.open) this.close(row);
      row.host.hidden = !show;
      if (row.linkIcon) {
        const url = pin.gone ? null : pin.url;
        const site = url ? new URL(url).hostname.replace(/^www\./i, '') : '';
        if (row.iconURL !== url) {
          if (site) {
            const letter = this.node('span', 'knowledge-site', site[0].toUpperCase());
            const image = linkFavicon(this.doc, url);
            image.onload = () => {
              if (!image.naturalWidth) return;
              image.dataset.ready = '';
              letter.remove();
            };
            row.linkIcon.replaceChildren(letter, image, row.unread);
          } else row.linkIcon.replaceChildren(linkBrowser(this.doc), row.unread);
          row.iconURL = url;
        }
        row.caption.textContent = site;
      } else if (row.caption) row.caption.textContent = pin.kind === 'wiki_page' ? wikiCaption(pin.page_kind) :
        pin.moved ? 'File' : [fileKind(pin.attachment), fileSize(pin.size_bytes)].filter(Boolean).join(' · ');
      const label = row.caption ? row.caption.textContent : pin.kind === 'page' ? 'Page' : pin.kind === 'picture' ? 'Picture' :
        pin.kind === 'dossier' ? 'Dossier' : pin.kind === 'cover' ? 'Cover card' :
        pin.replies > 0 ? 'Message + ' + replyCount(pin.replies) : 'Message';
      if (row.footer) row.footer.textContent = footerText(pin.replies);
      row.title.textContent = pin.gone ? 'Link removed' : pin.moved ? pin.destination ? 'Moved to ' + pin.destination.title + ' ›' : 'Moved' :
        (pin.kind === 'message' && pin.author_id ? (pin.author_id === this.bootstrap.actor ? 'You' : pin.author_name) + ': ' : '') + pin.title;
      if (row.heading) row.heading.textContent = row.fullTitle || (pin.kind === 'picture' && !pin.moved ? panelPicture(pin).title : row.title.textContent);
      row.unread.textContent = pin.unread > 0 ? pin.unread + ' new' : '';
      row.unread.hidden = !(pin.unread > 0);
      if (this.menuState?.row === row && ((!show && !this.menuState.rail) || !this.menuState.current())) this.closeMenu(row);
      if (row.sheet) {
        row.sheetTitle.textContent = pin.title;
        row.excerpt.textContent = pin.excerpt ?? '';
      }
      const kind = pin.moved && !pin.destination ? '' : label;
      row.button.setAttribute('aria-label', [row.title.textContent, row.unread.textContent, kind].filter(Boolean).join(', '));
      row.host.toggleAttribute('data-dimmed', Boolean(pin.moved || pin.dimmed || pin.gone));
      row.button.setAttribute('aria-disabled', String(Boolean(pin.gone || pin.moved && !pin.destination)));
      if (pin.moved || !row.panel) row.button.removeAttribute('aria-expanded');
      else row.button.setAttribute('aria-expanded', String(Boolean(row.open)));
      if (this.list.children[index] !== row.host) this.list.insertBefore(row.host, this.list.children[index] ?? null);
      if (row.thumb) this.paintThumbnail(row, show);
      if (row.open && row.panel.contains(row.heading)) {
        if (pin.kind === 'picture') this.pictureActivity(row);
        else this.paintUpdate(row);
      }
      if (row.panel && show && !pin.moved && !row.open) this.restore(row);
    }
  }

  foldKey({ kind, id, attachment_id }) {
    const { instance_id, actor } = this.bootstrap;
    return 'aim-next-pin-open:' + JSON.stringify([instance_id, actor, this.topicId, kind, id, ...(attachmentPin(kind) ? [attachment_id] : [])]);
  }

  // Showing fewer rows hides their panels without changing the saved choice.
  // Read one key when the panel first becomes available, never on arrivals.
  restore(row) {
    if (row.wantsOpen === undefined) {
      try { row.wantsOpen = this.doc.defaultView?.localStorage?.getItem(this.foldKey(row.pin)) === 'open'; }
      catch { row.wantsOpen = false; }
    }
    if (row.wantsOpen) void this.openPanel(row, 'background');
  }

  remember(pin, open) {
    const row = this.rows.get(pinKey(pin));
    if (row) row.wantsOpen = open;
    try {
      const storage = this.doc.defaultView?.localStorage;
      if (open) storage?.setItem(this.foldKey(pin), 'open');
      else storage?.removeItem(this.foldKey(pin));
    } catch { /* A denied or full store still allows in-page toggles. */ }
  }

  unpin(row) {
    return this.set(row.pin, false);
  }

  focusPin(row) {
    (row.open ? row.fold : row.button).focus({ preventScroll: true });
  }

  close(row) {
    if (!row.panel) return;
    row.open?.fade?.cancel();
    row.line.hidden = row.line.inert = false;
    row.open = null;
    row.loadingItems = null;
    row.refreshPanel = false;
    row.update?.remove();
    row.cover = row.more = row.footer = row.activity = row.update = null;
    row.items.clear();
    this.replaceCards(row);
    row.seen.clear();
    row.pages = 0;
    row.requestedPages = null;
    row.button.setAttribute('aria-expanded', 'false');
    row.panel.hidden = true;
    row.panel.replaceChildren();
    if (row.thumb) row.headIcon.replaceChildren(glyph(row.symbol, this.doc));
  }

  available(row) {
    return this.current() && !this.abort.signal.aborted && this.rows.get(pinKey(row.pin)) === row && !row.host.hidden;
  }

  launch(row, opener) {
    if (!this.available(row)) return;
    const pin = row.pin.kind === 'picture' && row.panel.contains(opener) ? panelPicture(row.pin) : row.pin;
    if (pin.gone || pin.moved && !pin.destination) return;
    if (pin.kind === 'link') return linkNode(this.doc, pin.title, { href: linkURL(pin.url) }).click();
    if (pin.kind === 'wiki_page') return this.wikiLink(row, route => this.openWikiPage(route, opener));
    if (pin.kind === 'page') return this.openPage(pin.id, opener);
    if (pin.kind === 'picture') {
      // A moved picture carries no old name, thumbnail or attachment metadata.
      return this.openPicture({ topic_id: pin.moved ? pin.destination.id : this.topicId,
        source_ref: { kind: 'message', id: pin.id }, attachment: pin.attachment ?? { id: pin.attachment_id },
        useMessagePictures: true }, opener);
    }
    if (pin.moved) return this.openTopic(pin.destination, pin.id, opener);
    if (pin.kind === 'file') return this.openFile(pin, row.button, () =>
      this.available(row) && row.host.isConnected && !row.pin.moved && row.pin.attachment.sha256 === pin.attachment.sha256);
    return this.openWindow(pin, opener, () => this.available(row) && !row.pin.moved && row.pin.root_id === pin.root_id);
  }

  // page_topic_id is the original topic, not necessarily the wiki a
  // reader can open today. Resolve its current location only on demand.
  async wikiLink(row, act) {
    const { pin, open } = row;
    const current = () => this.available(row) && row.open === open;
    const answer = checkedView(await this.read('internal_link', { kind: 'wiki_page', id: pin.id },
      { readClass: 'foreground', signal: this.abort.signal, whileBusy: current }), this.bootstrap.instance_id);
    if (!current()) return;
    const route = answer.link?.startsWith('?') && parseRoute(new URL(answer.link, 'https://wiki.invalid/'));
    if (route?.kind !== 'topic' || !route.wiki || route.wikiPage !== pin.id) throw Error('The wiki link could not be confirmed.');
    return act(topicWikiTarget(route.id, route.wiki, pin.id));
  }

  async visit(row, opener) {
    const { pin } = row;
    if (pin.moved) return pin.destination && this.openTopic(pin.destination, pin.id, opener);
    const still = () => this.available(row) && !row.pin.moved && row.pin.root_id === pin.root_id;
    if ((pin.kind === 'cover' || pin.kind === 'dossier') && await this.center?.(pin.root_id, still)) return;
    if (still()) return this.openMessage(pin.id, opener, still);
  }

  closeMenu(row = this.menuState?.row) {
    if (!row || this.menuState?.row !== row) return;
    const { menu } = this.menuState;
    if (menu.root.isConnected) menu.close(false);
    this.menuState = null;
  }

  updateContext() {
    return { viewer: this.bootstrap.actor, nameOf: this.nameOf, topicId: this.topicId };
  }

  updateTarget(row) {
    const { pin, items } = row;
    if (pin.moved || !row.open || !this.canUpdate(pin.kind)) return null;
    if (pin.kind === 'picture') return mayAskForUpdate(pin.update_message, this.bootstrap.actor) ? pin.update_message : null;
    if (pin.kind !== 'message' && pin.kind !== 'cover') return null;
    const item = items.get(pin.kind === 'cover' ? pin.root_id : pin.id);
    if (!item || item.removal || item.withdrawal) return null;
    if (pin.kind === 'message') return mayAskForUpdate(item, this.bootstrap.actor) ? item : null;
    // A person can open a dossier whose cover is written by an agent.
    const cover = coverOf(item);
    return pin.agent_writer && pin.agent_writer !== this.bootstrap.actor && cover?.writer === pin.agent_writer ? cover : null;
  }

  // Outcome and topic permissions can arrive after the open pins.
  updatePermissions() {
    if (!this.current() || this.abort.signal.aborted) return;
    if (this.menuState && !this.menuState.current()) this.closeMenu();
    for (const row of this.rows.values()) {
      if (row.open && row.panel.contains(row.heading)) this.paintUpdate(row);
    }
  }

  paintUpdate(row) {
    const target = this.updateTarget(row);
    const current = button => {
      const latest = this.available(row) && row.panel.contains(button) && this.updateTarget(row);
      return latest && latest.revision === target.revision;
    };
    const button = target && pinUpdateButton(this.doc, target, row.pin.kind === 'cover', row.update, current);
    if (row.update !== button) {
      if (row.update && this.doc.activeElement === row.update) this.focusPin(row);
      row.update?.remove();
      row.update = button;
    }
    if (button && !row.head.contains(button)) row.head.insertBefore(button, row.menu);
  }

  doneTarget(row) {
    const { pin, items } = row;
    if (!this.markDone || !row.open || pin.moved || (pin.kind !== 'dossier' && pin.kind !== 'cover')) return null;
    // A paged pin may contain replies without the opening message.
    const item = items.get(pin.root_id) ?? items.values().next().value;
    const position = item?.stack_position;
    return position?.root_id === pin.root_id && !position.trashed && !(position.below && position.aside_done) ? item : null;
  }

  railMenu(pin, anchor, at, rail) {
    const row = this.rows.get(pinKey(pin));
    if (row) this.menu(row, anchor, at, rail);
  }

  menu(row, anchor, at, rail) {
    // A row in the rail may be under Show all in the Feed. Check both
    // saved identities again at activation, even if the menu stayed open.
    const available = () => rail ? this.current() && !this.abort.signal.aborted && rail.current() &&
      this.rows.get(pinKey(row.pin)) === row && !row.pin.moved &&
      (!rail.opening || this.rows.get(pinKey(rail.opening))?.pin.root_id === row.pin.root_id) : this.available(row);
    if (!available()) return;
    const panel = row.open && row.head.contains(anchor);
    const pin = panel && row.pin.kind === 'picture' ? panelPicture(row.pin) : row.pin;
    const target = panel && this.updateTarget(row);
    const copy = () => this.copyLink(pin.kind === 'page' ? pageLink({ kind: pin.scope_kind, id: pin.scope_id }, pin.id) :
      pin.kind === 'picture' ? placeLink({ kind: 'image', id: pin.attachment_id, message: pin.id }) :
        messageLink(pin.destination?.id ?? this.topicId, pin.id));
    const title = (panel ? row.heading : row.title).textContent;
    const current = () => available() && (panel ? row.heading : row.title).textContent === title &&
      (!panel || row.open && row.panel.contains(anchor) && this.updateTarget(row)?.revision === target?.revision &&
        (pin.kind !== 'picture' || panelPicture(row.pin).attachment_id === pin.attachment_id)) &&
      row.pin.gone === pin.gone && row.pin.url === pin.url && row.pin.link_seq === pin.link_seq &&
      row.pin.revision === pin.revision && row.pin.destination?.id === pin.destination?.id &&
      row.pin.moved === pin.moved && row.pin.scope_id === pin.scope_id && row.pin.scope_kind === pin.scope_kind;
    const action = (label, glyph, run) => ({ label, glyph, act: () => this.run(() => current() && run()) });
    const items = [];
    if (pin.kind === 'link') {
      if (!pin.gone) items.push(action('Open', 'openpage', () => this.launch(row, anchor)),
        action('Copy link', 'copy', () => this.copyLink(pin.url)));
    } else if (pin.kind === 'wiki_page') {
      items.push(action('Open page', 'openpage', () => this.launch(row, anchor)),
        action('Copy link', 'link', () => this.wikiLink(row, route => this.copyLink(placeLink(route)))));
    } else if (!pin.moved || pin.destination) {
      // A Notebook page has only its reader. A moved message has only its
      // destination topic, but a moved picture still has a separate viewer.
      if (pin.kind === 'file' && !pin.moved) {
        items.push(action('Open file', 'openpage', () => this.launch(row, anchor)));
      } else if (!pin.moved || pin.kind === 'picture') {
        items.push(action('Open in window', 'copy', () => rail ? this.openWindow(pin, anchor, current) : this.launch(row, anchor)));
      }
      if (pin.kind !== 'page') items.push(action('Open in topic', 'openpage', rail ? rail.open : () => this.visit(row, anchor)));
      if (target) {
        const update = pin.kind === 'cover' ? coverUpdateMenuItem(this.doc, target)
          : updateMenuItem(this.doc, target, this.updateContext());
        if (update) {
          const { pending, busy } = update.state();
          items.push({ ...update, awaiting: pending || busy, act: () => current() && update.act() });
        }
      }
      const done = panel && this.doneTarget(row);
      if (done) items.push(markDoneMenuItem(() => this.run(() => {
        if (!current() || row.pin.root_id !== pin.root_id) return;
        const item = this.doneTarget(row);
        if (item) return this.markDone(item, anchor, row.fullTitle || title);
      })));
      items.push(action('Copy link', 'link', copy));
    }
    const joinedLabel = item => 'Unpin joined dossier · ' + item.joined_title;
    const primary = rail && pin.joined_title ? joinedLabel(pin) :
      rail?.opening || rail?.joined?.length ? 'Unpin dossier' : 'Unpin';
    items.push(action(primary, 'unpin', () => this.unpin(row)));
    if (rail?.opening) items.push(action('Unpin message', 'unpin', () => this.set(rail.opening, false)));
    for (const alias of rail?.joined ?? []) {
      items.push(action(joinedLabel(alias), 'unpin', () => this.set(alias, false)));
    }
    const menu = this.openMenu({ anchor, at, heading: row.fullTitle || title, items,
      label: pin.kind === 'link' ? 'Link pin actions' : 'Pin actions', fit: pin.kind === 'link',
      sheet: true, selectRow: false, markExpanded: anchor !== row.button, requirePress: Boolean(at) });
    this.menuState = menu ? { menu, row, current, rail } : null;
    if (menu && pin.title_cut && !row.fullTitle) {
      // Long names are the only folded page menus that need more than the summary.
      const live = () => current() && menu.root.isConnected;
      this.run(async () => {
        const page = pin.kind === 'wiki_page' ? (await this.wikiPage(pin, live, 'foreground', 1))?.page
          : await this.currentPage(pin, live, 'foreground');
        if (page && live()) {
          row.fullTitle = page.name ?? page.title;
          const heading = menu.root.querySelector('.menu-heading');
          heading.textContent = heading.title = row.fullTitle;
        }
      });
    }
  }

  async toggle(row) {
    if (!this.available(row)) return;
    const { pin } = row;
    if (pin.moved || !row.panel) return this.launch(row, row.button);
    this.remember(pin, !row.open);
    if (row.open) return this.hold(() => {
      this.close(row);
      this.focusPin(row);
    });
    // The placeholder changes the height before the first read completes.
    await this.hold(() => this.openPanel(row, 'foreground'));
  }

  // Keep the head attached if a reader tabs to a control during a slow read.
  panelBody(row, ...nodes) {
    this.replaceCards(row);
    for (const child of [...row.panel.children]) if (child !== row.head) child.remove();
    if (!row.panel.contains(row.head)) row.panel.append(row.head);
    row.panel.append(...nodes);
  }

  // Restoration never takes the reader to another dossier or steals focus.
  async openPanel(row, readClass) {
    const request = row.open = {};
    const current = () => !this.abort.signal.aborted && this.current() && row.open === request && !row.host.hidden && row.host.isConnected;
    row.panel.hidden = false;
    row.button.setAttribute('aria-expanded', 'true');
    const foreground = readClass === 'foreground';
    if (row.pin.kind !== 'picture')
      this.panelBody(row, this.node('p', foreground ? 'muted topic-pin-loading' : 'muted topic-pin-restoring', 'Opening…'));
    else row.panel.append(row.head);
    if (foreground && row.line.contains(this.doc.activeElement)) this.focusPin(row);
    // Keep the tile in its original slot until it finishes fading. Fold can
    // cancel this opening, even while the panel content is still loading.
    row.line.inert = true;
    if (foreground && row.line.animate && !this.doc.defaultView?.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
      request.fade = row.line.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 120, fill: 'forwards' });
      request.fade.onfinish = () => {
        if (!current()) return;
        this.hold(() => { row.line.hidden = true; });
        request.fade.cancel();
      };
    } else row.line.hidden = true;
    await this.load(row, null, current, 1, readClass);
  }

  reloadPanel(row, readClass) {
    row.refreshPanel = false;
    const opened = row.open;
    const pages = row.requestedPages ?? row.pages;
    void this.load(row, null, () => this.current() && row.open === opened && row.host.isConnected, pages, readClass);
  }

  async load(row, cursor, still, pageCount = 1, readClass = 'foreground', retry = true) {
    if (this.abort.signal.aborted) return;
    const { pin } = row;
    if (!row.head.contains(row.heading)) {
      for (const part of row.details) row.head.insertBefore(part, row.fold);
    }
    const request = ++row.read;
    const current = () => !this.abort.signal.aborted && still() && row.read === request;
    try {
      if (pin.kind === 'picture') return this.paintPicture(row, current);
      if (pin.kind === 'wiki_page' || pin.kind === 'page') return await this.loadPage(row, current, readClass);
      const items = row.loadingItems = cursor === null ? new Map() : new Map(row.items);
      // A replacement read must inherit a pending Earlier replies click.
      // Keep the displayed count with its cards until the whole read wins.
      const retained = cursor === null ? 0 : row.pages;
      row.requestedPages = retained + pageCount;
      // A message pin still targets just that message if it becomes a dossier root.
      const singleId = pin.kind === 'message' ? pin.id : pin.kind === 'cover' ? pin.root_id : null;
      let loaded = 0, next = cursor;
      do {
        const args = singleId ? { message_ids: [singleId] } : {
          dossier_id: pin.root_id, limit: 20, ...(next !== null && { cursor: next }),
        };
        const page = await this.view('topic_messages', { ...args, window_snapshot: true, read_marks: true }, readClass, current);
        if (!page || !current()) return;
        for (const item of page.items) if (item.topic_id === this.topicId && item.stack_position?.root_id === pin.root_id &&
            (!singleId || item.id === singleId) && !item.withheld && item.removal?.kind !== 'unsent') items.set(item.id, item);
        if (next !== null && page.next_cursor !== null && page.next_cursor >= next) throw Error('The reply page did not advance.');
        next = singleId ? null : page.next_cursor;
        loaded++;
      } while (next !== null && loaded < pageCount);
      const pages = retained + loaded;
      // Keep the last complete layout until every card has its height. A
      // temporary gap above a short reply must not mark that reply read.
      if (pin.kind !== 'cover') {
        const advanced = await this.fillPreviews(items, current, readClass);
        if (!current()) return;
        // An edit can finish before its change key arrives. Recheck the
        // whole open range once, without counting the last cursor twice.
        if (advanced && retry) return this.load(row, null, still, pages, readClass, false);
      }
      row.pages = pages;
      row.items = items;
      if (this.menuState?.row === row && !this.menuState.current()) this.closeMenu(row);
      this.hold(() => this.paintPanel(row, next, still));
      this.doc.defaultView?.requestAnimationFrame(() => { if (current()) this.readShown(); });
    } catch (error) {
      if (current()) this.hold(() => this.panelBody(row,
        this.node('p', 'muted', error.message || 'This pin could not be opened.')));
    } finally {
      if (row.read === request) {
        row.loadingItems = null;
        row.requestedPages = null;
      }
    }
  }

  async fillPreviews(items, current, readClass) {
    const previews = [...items.values()].filter(item => item.preview === true && !item.removal && !item.withdrawal);
    if (!previews.length) return false;
    let advanced = false;
    // Bound parallel reads even when restoring several pages of replies.
    const fill = async () => {
      while (current() && previews.length) {
        const item = previews.shift();
        const revision = revisionOf(item);
        const live = () => current() && items.get(item.id) === item && revisionOf(item) === revision;
        let source;
        try {
          source = checkedView(await this.read('source', { kind: 'message', id: item.id }, {
            readClass, signal: this.abort.signal, whileBusy: live,
          }), this.bootstrap.instance_id);
        } catch {
          // A refused message must not hide the other cards in this dossier.
          continue;
        }
        if (!live() || source.topic_id !== this.topicId || source.source_ref?.kind !== 'message' ||
            source.source_ref.id !== item.id || source.preview || source.withheld || source.removal || source.withdrawal) continue;
        if (source.revision > revision) advanced = true;
        if (source.revision !== revision || typeof source.body !== 'string') continue;
        // Keep the page's read marks, order, attachments and link into the topic.
        items.set(item.id, { ...item, preview: false, pinExpanded: true, body: source.body,
          struck: source.struck, reply_basis: source.reply_basis });
      }
    };
    await Promise.all([fill(), fill()]);
    return advanced;
  }

  pictureActivity(row) {
    this.paintUpdate(row);
    const status = row.pin.update_message && messageUpdateActivity(this.doc, row.pin.update_message, this.updateContext(), row.activity);
    if (row.activity !== status) row.activity?.remove();
    row.activity = status;
    if (status && !row.panel.contains(status)) row.panel.insertBefore(status, row.head.nextSibling);
  }

  paintPicture(row, current) {
    const pin = panelPicture(row.pin);
    const viewer = this.button('', () => this.launch(row, viewer));
    viewer.className = 'topic-pin-picture';
    viewer.setAttribute('aria-label', 'Open ' + pin.title + ' in window');
    viewer.toggleAttribute('data-loading', true);
    const loading = this.node('p', 'muted', 'Opening…');
    this.hold(() => {
      delete row.headIcon.imageWindowSource;
      row.headIcon.replaceChildren(glyph('image', this.doc));
      this.panelBody(row, loading, viewer);
      this.pictureActivity(row);
    });
    const unavailable = () => {
      if (current()) this.hold(() => {
        viewer.remove();
        loading.textContent = 'This picture is unavailable.';
      });
    };
    const key = pictureKey(pin);
    if (!this.thumbnail || !key) return unavailable();
    const load = () => current() && this.thumbnail(pin);
    const options = { decorative: true, imageSource: pictureSource(pin) };
    // A display-sized picture needs an actual box for its first measurement.
    // Keep the viewer clipped until the image is ready to change panel height.
    paintThumb(viewer, key, load, image => {
      image.onload = () => {
        if (!current() || !loading.isConnected) return;
        this.hold(() => {
          loading.remove();
          viewer.removeAttribute('data-loading');
          // Register the small copy too, so URL cleanup tracks both images.
          paintThumb(row.headIcon, key, load, icon => row.headIcon.replaceChildren(icon), options);
        });
      };
      image.onerror = unavailable;
      viewer.append(image);
    }, { ...options, onUnavailable: unavailable });
  }

  async wikiPage(pin, current, readClass, limit = 12) {
    const answer = checkedView(await this.read('knowledge_page', { page_id: pin.id, limit },
      { readClass, signal: this.abort.signal, whileBusy: current }), this.bootstrap.instance_id);
    if (!current() || this.abort.signal.aborted) return;
    const { page } = answer;
    if (page?.id !== pin.id || page.state !== 'current' || page.workspace_id !== this.workspaceId ||
        page.topic_id !== pin.page_topic_id || !Array.isArray(answer.items)) {
      this.schedule();
      throw Error('This wiki page has changed or is no longer available.');
    }
    return answer;
  }

  async currentPage(pin, current, readClass) {
    const page = checkedView(await this.read('memory_current', { item_id: pin.id }, {
      readClass, signal: this.abort.signal, whileBusy: current,
    }), this.bootstrap.instance_id);
    if (!current()) return;
    if (page.source_ref?.kind !== 'memory' || page.source_ref.id !== pin.id ||
        page.owner_scope?.kind !== pin.scope_kind || page.owner_scope.id !== pin.scope_id ||
        page.source_ref.revision !== pin.revision || page.deleted || page.withheld || typeof page.body !== 'string') {
      this.schedule();
      throw Error('This page has changed or is no longer available.');
    }
    return page;
  }

  async loadPage(row, current, readClass) {
    const { pin } = row;
    const wiki = pin.kind === 'wiki_page';
    const page = wiki ? await this.wikiPage(pin, current, readClass) : await this.currentPage(pin, current, readClass);
    if (!page || !current()) return;
    const { preview, foot, fade } = wiki ? pinWikiPreview(this, page) : pinPagePreview(this, page, pin.edited_ms);
    const link = this.button('Open page ›', () => current() && this.launch(row, link));
    foot.append(link);
    this.hold(() => {
      row.heading.textContent = row.fullTitle = (wiki ? page.page.name : page.title) || pin.title;
      this.panelBody(row, preview, foot);
      fade?.();
    });
  }

  sourceLink(id, words, current, open) {
    const link = this.node('a', 'topic-pin-source', words);
    link.href = routeHref(topicTarget(this.topicId, id));
    link.onclick = event => {
      if (event.button || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey || !current()) return;
      event.preventDefault();
      this.run(() => open(id, link, current));
    };
    return link;
  }

  // A pin can be the only loaded copy of this cover. Recheck the exact
  // button's row and its latest root on both sides of the tag-name read.
  coverFor(id, button) {
    if (!this.current() || this.abort.signal.aborted) return null;
    for (const row of this.rows.values()) {
      if (row.pin.kind !== 'cover' || row.pin.root_id !== id || !row.open || row.host.hidden ||
          !row.cover?.contains(button) || !row.panel.contains(button)) continue;
      const root = row.items.get(id);
      const cover = root && !root.removal && !root.withdrawal && coverOf(root);
      if (cover) return { topicId: this.topicId, rootId: id, cover };
    }
    return null;
  }

  forEachCard(visit) {
    for (const row of this.rows.values()) for (const [id, { card }] of row.nodes) {
      const item = row.items.get(id);
      if (item && !item.preview && !item.removal && !item.withdrawal) visit(card, item);
    }
  }

  // Each copy owns its downloads and image observers independently of the feed.
  replaceCards(row, next = new Map()) {
    for (const [id, prior] of row.nodes) if (next.get(id) !== prior) prior.release?.();
    row.nodes = next;
  }

  paintPanel(row, cursor, current) {
    const pin = row.pin;
    const root = row.items.get(pin.root_id);
    const cover = pin.kind === 'message' || root?.removal || root?.withdrawal ? null : coverOf(root);
    const nodes = [row.head], keptCards = new Map();
    const focused = this.doc.activeElement;
    const restoreFocus = row.panel.contains(focused);
    this.paintUpdate(row);
    if (cover) {
      const card = row.cover ??= this.node('article', 'message-card topic-pin-cover');
      const sheet = coverSheet(this.doc, cover, {
        viewer: this.bootstrap.actor, topicId: this.topicId, rootId: root.id, nameOf: this.nameOf,
        namer: root.acts?.name?.by, dossierName: root.acts?.name?.text || row.fullTitle || pin.title,
        privateRoot: root.whisper === true,
        readOnly: pin.kind !== 'cover', pinnedCover: pin.kind === 'cover', current,
      }, card.firstElementChild);
      if (sheet !== card.firstElementChild) card.replaceChildren(sheet);
      nodes.push(card);
    } else if (pin.kind === 'cover') nodes.push(this.node('p', 'muted', 'There is no cover card yet.'));
    if (pin.kind === 'message') {
      const item = this.updateTarget(row);
      row.activity = item && messageUpdateActivity(this.doc, item, this.updateContext(), row.activity);
      if (row.activity) nodes.push(row.activity);
    }
    if (cursor !== null) {
      const more = row.more ??= this.button('Earlier replies', () => {});
      more.disabled = false;
      more.onclick = () => this.run(async () => {
        if (!current() || more.disabled) return;
        more.disabled = true;
        // A replacement may already have newer words than the visible
        // cards. Extend that range instead of copying the old revisions.
        if (row.loadingItems || row.refreshPanel) await this.load(row, null, current, row.pages + 1);
        else await this.load(row, cursor, current);
      });
      nodes.push(more);
    }
    for (const item of [...row.items.values()].sort((a, b) => a.seq - b.seq)) {
      if (pin.kind === 'cover') continue;
      const signature = JSON.stringify([revisionOf(item), item.removal, item.withdrawal, item.preview, item.struck,
        item.attachments, item.design, item.acts?.name, item.question, item.answered_in, item.subjects, item.wiki_done, item.replied]);
      const old = row.nodes.get(item.id);
      if (old?.signature === signature) {
        nodes.push(old.card);
        keptCards.set(item.id, old);
        continue;
      }
      const card = this.node('article', 'message-card');
      // Only seeing a message card counts as reading its revision.
      if (!item.preview) card.dataset.pinMessage = item.id;
      const byline = this.node('header', 'message-author');
      card.append(byline);
      let release;
      if (item.removal || item.withdrawal) {
        paintByline(byline, item, this.nameOf);
        card.append(this.node('p', 'muted', item.removal ? 'Retracted message' : 'Withdrawn message'));
      } else if (item.preview) {
        paintByline(byline, item, this.nameOf);
        card.append(this.node('p', 'muted', 'This message could not be opened.'));
      } else {
        const live = () => current() && row.nodes.get(item.id)?.card === card && row.panel.contains(card);
        release = this.paintCard(card, item, live);
        // The strip can outlive a switch between Chat and Cards. Only a
        // plain press on this copy follows the same path as Open in topic.
        if (pin.kind === 'message' && pin.id === item.id) card.onclick = event => {
          const control = event.target.closest('a,button,input,select,textarea,summary,[role=button],[role=link],[contenteditable],[tabindex]');
          if (event.defaultPrevented || event.button || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey ||
              (control && card.contains(control)) ||
              this.doc.getSelection?.()?.isCollapsed === false || !live() || !this.isChatBubble?.(row.items.get(item.id))) return;
          this.run(() => this.openMessage(item.id, card, live));
        };
      }
      // A later card may throw. Keep completed copies reachable for panelBody's cleanup.
      old?.release?.();
      const entry = { card, signature, release };
      row.nodes.set(item.id, entry);
      if (pin.kind === 'dossier' && (item.preview || item.pinExpanded || item.attachments?.length)) {
        card.append(this.sourceLink(item.id, 'Open message in topic ›', current, this.openPreview));
      }
      nodes.push(card);
      keptCards.set(item.id, entry);
    }
    if (pin.kind === 'message' && keptCards.has(pin.id)) {
      row.footer ??= this.sourceLink(pin.id, footerText(pin.replies), current, this.openMessage);
      nodes.push(row.footer);
    }
    this.replaceCards(row, keptCards);
    const wanted = new Set(nodes);
    for (const child of [...row.panel.children]) if (!wanted.has(child)) child.remove();
    for (const [index, node] of nodes.entries()) {
      if (row.panel.children[index] !== node) row.panel.insertBefore(node, row.panel.children[index] ?? null);
    }
    if (restoreFocus && !row.panel.contains(this.doc.activeElement)) this.focusPin(row);
  }

  readShown() {
    if (!this.active() || !this.current() || this.host.hidden) return;
    for (const row of this.rows.values()) if (row.open) {
      for (const card of row.panel.querySelectorAll('[data-pin-message]')) {
        const item = row.items.get(card.dataset.pinMessage), revision = revisionOf(item);
        const reading = keyFor(item.id, revision);
        if (!item.unread || Number(item.mark_revision ?? 0) % 2 || row.seen.has(reading) || !this.onScreen(card)) continue;
        row.seen.add(reading);
        void this.see(item, revision).then(receipt => {
          if (receipt?.result?.seen_revisions?.[item.id] === revision) this.schedule();
          else row.seen.delete(reading);
        }, () => row.seen.delete(reading));
      }
    }
  }
}
