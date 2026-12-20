import { coverOf, coverSheet } from './dossier-cover.mjs';
import { checkedView, readFailure } from './freshness.mjs';
import { glyph } from './glyphs.mjs';
import { paintThumb } from './image-pick.mjs';
import { paintByline } from './message-attribution.mjs';
import { cardWordOptions, paintCardWords } from './message-card-content.mjs';
import { revisionOf } from './message-edit-writing.mjs';
import { routeHref, topicTarget } from './topic-navigation.mjs';

const keyFor = (id, kind, attachmentId) => JSON.stringify([id, kind, attachmentId]);
const pinKey = pin => keyFor(pin.id, pin.kind, pin.attachment_id);
const direct = pin => pin.kind === 'page' || pin.kind === 'picture';

function pinTarget(topic_id, pin) {
  if (pin.kind === 'page') return { topic_id, item_id: pin.id };
  return { topic_id, message_id: pin.id, ...(pin.kind === 'picture' && { attachment_id: pin.attachment_id }) };
}

function pinChoice(pin, pinned, change) {
  return { key: 'pin-' + pin.kind, label: pinned ? 'Unpin' : 'Pin to top',
    glyph: pinned ? 'unpin' : 'pin', act: () => change(pin, !pinned) };
}

async function writePin(send, topicId, pin, pinned) {
  const receipt = await send(pinTarget(topicId, pin), { kind: pin.kind, pinned });
  if (receipt?.status !== 'committed') throw Error(receipt?.error?.message ?? 'The pin change could not be confirmed.');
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
const topicChanges = new Set(['acts', 'topic', 'dossier_move', 'whisper', 'source_cover']);
const summaryChanges = new Set([...topicChanges, 'delivery', 'mark', 'edit', 'removal', 'withdrawal',
  'memory', 'workspace', 'file_carriers', 'edit_session']);
const lostContent = new Set(['whisper', 'removal', 'withdrawal', 'dossier_move']);
const panelChanges = new Set([...lostContent, ...topicChanges, 'edit']);

export class TopicPins {
  constructor({ host, topicId, bootstrap, read, send, current, nameOf, displayRules, openTopic, openMessage, openPreview = openMessage,
    openPicture, openPage, thumbnail, center, see, onScreen, active, run, focusFeed, hold = paint => paint() }) {
    Object.assign(this, { host, topicId, bootstrap, read, send, current, nameOf, displayRules, openTopic, openMessage, openPreview,
      openPicture, openPage, thumbnail, center, see, onScreen, active, run, focusFeed, hold });
    this.doc = host.ownerDocument;
    this.rows = new Map();
    this.pending = new Set();
    this.workspacePages = new Set();
    this.abort = new AbortController();
    const win = this.doc.defaultView;
    if (win?.IntersectionObserver) {
      this.visible = new win.IntersectionObserver(entries => {
        for (const entry of entries) if (entry.isIntersecting) {
          this.visible.unobserve(entry.target);
          entry.target.loadThumbnail?.();
        }
      });
    }
    // A separate picture tab can add the first private pin or remove the last
    // without emitting a change key. Coalesce tab, window and history returns.
    const onReturn = () => { if (this.doc.visibilityState === 'visible') this.schedule(true); };
    const options = { signal: this.abort.signal };
    win?.addEventListener?.('pageshow', event => { if (event.persisted) onReturn(); }, options);
    win?.addEventListener?.('focus', onReturn, options);
    this.doc.addEventListener?.('visibilitychange', onReturn, options);
    this.header = this.node('h2', 'topic-pins-heading');
    this.list = this.node('div', 'topic-pins-list');
    this.more = this.button('', async () => { this.expanded = !this.expanded; this.paint(); });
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

  dispose() {
    this.abort.abort();
    this.visible?.disconnect();
    clearTimeout(this.timer);
    this.host.hidden = true;
    this.host.replaceChildren();
    this.rows.clear();
    this.workspacePages.clear();
  }

  schedule(force = false) {
    if (!this.started || (!force && !this.rows.size && !this.hasTrashedPins) || this.timer || this.abort.signal.aborted) return;
    this.timer = setTimeout(() => { this.timer = null; void this.refresh(); }, 160);
  }

  // Outcome page changes bypass the topic cursor. Delete hides a pin from
  // the summary, so keep watching for Undo even when the list is empty.
  workspaceChanged() {
    if (this.workspacePages.size && this.doc.visibilityState === 'visible') this.schedule(true);
  }

  // No item means the changes cursor expired. Recheck every open panel.
  changed(item) {
    if (item && !summaryChanges.has(item.resource_kind)) return;
    if (item && topicChanges.has(item.resource_kind) && item.resource_id !== this.topicId) {
      // A second move names the previous and new topics, not the original one.
      if (item.resource_kind === 'dossier_move' && [...this.rows.values()].some(({ pin }) =>
        pin.kind === 'picture' && pin.moved && pin.destination?.id === item.resource_id)) this.schedule();
      return;
    }
    for (const row of this.rows.values()) {
      if (!row.open) continue;
      if (item && (!panelChanges.has(item.resource_kind) ||
          !(row.items.has(item.resource_id) || (row.pin.kind === 'message' && item.resource_id === row.pin.id) ||
            item.resource_id === row.pin.root_id || item.resource_id === this.topicId))) continue;
      row.refreshPanel = true;
      if (!item || lostContent.has(item.resource_kind)) {
        row.read++;
        if (row.panel.contains(this.doc.activeElement)) row.button.focus({ preventScroll: true });
        row.items.clear();
        row.nodes.clear();
        row.panel.replaceChildren();
      }
    }
    // A page can return from Trash or the last picture from an edit hold.
    this.schedule(!item || item.resource_kind === 'memory' || item.resource_kind === 'edit_session');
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
    this.loading = this.view('topic_pins', {}, 'background').then(answer => {
      if (!answer) return false;
      if (!Array.isArray(answer.pins)) throw Error('Pins could not be read.');
      this.hasTrashedPins = answer.has_trashed_pins === true;
      const focus = this.doc.activeElement;
      const before = [...this.rows.values()].filter(row => !row.host.hidden);
      const focused = before.findIndex(row => row.host.contains(focus));
      const next = new Map();
      for (const pin of answer.pins) {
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
        row.pin = pin;
        next.set(key, row);
      }
      for (const [key, row] of this.rows) if (!next.has(key)) {
        if (row.thumb) this.visible?.unobserve(row.thumb);
        this.close(row);
        row.host.remove();
      }
      this.rows = next;
      this.paint();
      if (focused >= 0 && (!before[focused].host.isConnected || before[focused].host.hidden)) {
        const shown = [...next.values()].filter(row => !row.host.hidden);
        const neighbor = shown[Math.min(focused, shown.length - 1)];
        if (neighbor) neighbor.button.focus({ preventScroll: true });
        else this.focusFeed?.();
      } else if (focused >= 0 && this.doc.activeElement !== focus) {
        (focus.isConnected ? focus : before[focused].button).focus({ preventScroll: true });
      } else if (focus === this.more && this.more.hidden) {
        if (next.size) [...next.values()].at(-1).button.focus({ preventScroll: true });
        else this.focusFeed?.();
      }
      for (const row of next.values()) if (row.open && row.refreshPanel) {
        row.refreshPanel = false;
        const opened = row.open;
        void this.load(row, null, () => this.current() && row.open === opened && row.host.isConnected, row.pages);
      }
      return true;
    }).catch(error => {
      if (['forbidden', 'authority', 'resync'].includes(readFailure(error).kind)) this.dispose();
      return false;
    }).finally(() => {
      this.loading = null;
      if (this.readAgain) { this.readAgain = false; void this.refresh(); }
    });
    return this.loading;
  }

  menuItems(item) {
    if (!this.current() || this.abort.signal.aborted || item.topic_id !== this.topicId ||
        item.removal || item.withdrawal || item.withheld || item.acts?.trashed) return [];
    const root = item.stack_position?.root_id ?? item.dossier?.root_id;
    if (!root) return [];
    const choices = root === item.id ? [['dossier', 'Whole dossier'], ['cover', 'Cover card']] : [['message', 'Pin to top']];
    return choices.map(([kind, title]) => {
      const pinned = this.rows.has(keyFor(item.id, kind));
      const label = !pinned ? title : kind === 'message' ? 'Unpin' : 'Unpin ' + title.toLowerCase();
      return { key: 'pin-' + kind, label, glyph: pinned ? 'unpin' : 'pin',
        act: () => this.run(() => this.set({ id: item.id, kind }, !pinned)) };
    });
  }

  pictureItems({ source_ref, attachment, topic_id }) {
    if (topic_id !== this.topicId || source_ref?.kind !== 'message' || !source_ref.id || !attachment?.id || attachment.removal) return [];
    return this.directItems({ kind: 'picture', id: source_ref.id, attachment_id: attachment.id });
  }

  pageItems(id, scope, workspace) {
    if (!id || !(scope?.kind === 'topic' && scope.id === this.topicId ||
        scope?.kind === 'workspace' && scope.id === workspace)) return [];
    return this.directItems({ kind: 'page', id });
  }

  directItems(pin) {
    if (!this.current() || this.abort.signal.aborted) return [];
    return [pinChoice(pin, this.rows.has(pinKey(pin)), (item, pinned) => this.run(() => this.set(item, pinned)))];
  }

  async set(pin, pinned) {
    const key = pinKey(pin);
    if (!this.current() || this.abort.signal.aborted || this.pending.has(key)) return;
    this.pending.add(key);
    try {
      await writePin(this.send, this.topicId, pin, pinned);
      // Menu actions can target overflow pins that were never drawn. The
      // row can also disappear before the write is confirmed.
      if (!pinned && !direct(pin)) this.remember(pin, false);
      if (!this.current()) return;
      await this.loading;
      if (pin.kind === 'page' && !pinned) this.workspacePages.delete(pin.id);
      const confirmed = await (this.started ? this.refresh() : this.start());
      if (!confirmed && this.current()) throw Error('The pin change is saved. Reopen the topic to update its Pins.');
    } finally {
      this.pending.delete(key);
    }
  }

  makeRow(pin) {
    const row = { pin, items: new Map(), nodes: new Map(), seen: new Set(), pages: 0, read: 0 };
    const host = row.host = this.node('div', 'topic-pin');
    const line = this.node('div', 'topic-pin-line');
    const open = row.button = this.button('', () => this.toggle(row));
    open.className = 'topic-pin-open';
    row.title = this.node('span', 'topic-pin-title');
    row.unread = this.node('span', 'topic-pin-unread');
    row.kind = this.node('span', 'topic-pin-kind');
    open.append(glyph('pin', this.doc));
    if (pin.kind === 'page') open.append(glyph('draft', this.doc));
    if (pin.kind === 'picture') {
      row.thumb = this.node('span', 'topic-pin-thumbnail');
      row.thumb.setAttribute('aria-hidden', 'true');
      open.append(row.thumb);
    }
    open.append(row.title, row.unread, row.kind);
    open.onkeydown = event => {
      if (event.key !== 'Delete' || event.repeat || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      event.preventDefault();
      event.stopPropagation();
      this.run(() => this.unpin(row));
    };
    const remove = this.button('', () => this.unpin(row));
    remove.className = 'topic-pin-remove';
    remove.setAttribute('aria-label', 'Unpin');
    remove.append(glyph('close', this.doc));
    const panel = row.panel = this.node('div', 'topic-pin-panel');
    panel.hidden = true;
    line.append(open, remove);
    host.append(line, panel);
    return row;
  }

  paintThumbnail(row, show) {
    const { thumb, pin } = row;
    const key = !pin.moved && pin.attachment && JSON.stringify([pin.source_ref, pin.attachment_id, pin.attachment.sha256]);
    if (row.thumbKey !== key) {
      this.visible?.unobserve(thumb);
      thumb.replaceChildren(glyph('image', this.doc));
      thumb.hidden = !key;
      row.thumbKey = key;
      thumb.loadThumbnail = null;
    }
    if (!key || !show || !this.thumbnail || thumb.loadThumbnail) return;
    thumb.loadThumbnail = () => {
      if (!this.current() || row.thumbKey !== key || !thumb.isConnected) return;
      paintThumb(thumb, key, () => this.current() && this.thumbnail(pin), image => {
        image.onload = async () => {
          const source = image.src;
          try {
            if (typeof image.decode === 'function') await image.decode();
          } catch { return; }
          if (image.src === source && image.isConnected) image.dataset.pinPictureReady = '';
        };
        image.onerror = () => image.remove();
        thumb.append(image);
      }, { decorative: true, imageSource: {
        source_ref: pin.source_ref, attachment: { ...pin.attachment, id: pin.attachment_id },
      } });
    };
    if (this.visible) this.visible.observe(thumb);
    else thumb.loadThumbnail();
  }

  paint() {
    const rows = [...this.rows.values()];
    this.host.hidden = !rows.length;
    if (!rows.length) { this.expanded = false; return; }
    this.header.textContent = 'Pinned · ' + rows.length + ' · yours, in this topic';
    this.more.textContent = this.expanded ? 'Show fewer' : '+' + (rows.length - INITIAL_ROWS) + ' more';
    this.more.hidden = rows.length <= INITIAL_ROWS;
    this.more.setAttribute('aria-expanded', String(Boolean(this.expanded)));
    for (const [index, row] of rows.entries()) {
      const { pin } = row;
      const show = Boolean(this.expanded) || index < INITIAL_ROWS;
      if (!show && row.open) this.close(row);
      row.host.hidden = !show;
      const label = pin.kind === 'page' ? 'Page' : pin.kind === 'picture' ? 'Picture' :
        pin.kind === 'dossier' ? 'Dossier' : pin.kind === 'cover' ? 'Cover card' :
        'Message + ' + replyCount(pin.replies);
      if (row.footer) row.footer.textContent = footerText(pin.replies);
      row.title.textContent = pin.moved ? pin.destination ? 'Moved to ' + pin.destination.title + ' ›' : 'Moved' :
        (pin.kind === 'message' && pin.author_id ? (pin.author_id === this.bootstrap.actor ? 'You' : pin.author_name) + ': ' : '') + pin.title;
      row.unread.textContent = pin.unread > 0 ? pin.unread + ' new' : '';
      row.unread.hidden = !(pin.unread > 0);
      row.kind.textContent = pin.moved && !pin.destination ? '' : label;
      // The phone hides visible kind labels. A dossier and its cover can share a title.
      row.button.setAttribute('aria-label', [row.title.textContent, row.unread.textContent, row.kind.textContent].filter(Boolean).join(', '));
      row.host.toggleAttribute('data-dimmed', Boolean(pin.moved || pin.dimmed));
      row.button.setAttribute('aria-disabled', String(Boolean(pin.moved && !pin.destination)));
      if (pin.moved || direct(pin)) row.button.removeAttribute('aria-expanded');
      else row.button.setAttribute('aria-expanded', String(Boolean(row.open)));
      if (this.list.children[index] !== row.host) this.list.insertBefore(row.host, this.list.children[index] ?? null);
      if (row.thumb) this.paintThumbnail(row, show);
      if (show && !pin.moved && !direct(pin) && !row.open) this.restore(row);
    }
  }

  foldKey({ kind, id }) {
    const { instance_id, actor } = this.bootstrap;
    return 'aim-next-pin-open:' + JSON.stringify([instance_id, actor, this.topicId, kind, id]);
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

  close(row) {
    row.open = null;
    row.refreshPanel = false;
    row.cover = row.more = row.footer = null;
    row.items.clear();
    row.nodes.clear();
    row.seen.clear();
    row.pages = 0;
    row.button.setAttribute('aria-expanded', 'false');
    row.panel.hidden = true;
    row.panel.replaceChildren();
  }

  async toggle(row) {
    const pin = row.pin, key = pinKey(pin);
    const still = () => this.current() && this.rows.get(key) === row && !row.host.hidden;
    if (!still()) return;
    if (pin.kind === 'page') return this.openPage(pin.id, row.button);
    if (pin.kind === 'picture') {
      if (pin.moved && !pin.destination) return;
      // A moved pin exposes only the two IDs and readable destination.
      // The viewer rechecks that message before showing the picture.
      return this.openPicture({ topic_id: pin.moved ? pin.destination.id : this.topicId,
        source_ref: { kind: 'message', id: pin.id }, attachment: pin.attachment ?? { id: pin.attachment_id },
        useMessagePictures: true }, row.button);
    }
    if (pin.moved) {
      if (pin.destination) await this.openTopic(pin.destination, pin.id, row.button);
      return;
    }
    if (row.open) { this.remember(pin, false); this.close(row); return; }
    if (pin.kind === 'dossier' && this.center) {
      const centered = await this.center(pin.root_id, still);
      if (centered || !still() || row.open || row.pin.moved) return;
    }
    this.remember(pin, true);
    await this.openPanel(row, 'foreground');
  }

  // Restoration never takes the reader to another dossier or steals focus.
  async openPanel(row, readClass) {
    const request = row.open = {};
    const current = () => this.current() && row.open === request && !row.host.hidden && row.host.isConnected;
    row.panel.hidden = false;
    row.button.setAttribute('aria-expanded', 'true');
    row.panel.replaceChildren(this.node('p', 'muted', 'Opening…'));
    await this.load(row, null, current, 1, readClass);
  }

  async load(row, cursor, still, pageCount = 1, readClass = 'foreground') {
    const { pin } = row;
    const request = ++row.read;
    const current = () => still() && row.read === request;
    try {
      const items = cursor === null ? new Map() : new Map(row.items);
      // A message pin still targets just that message if it becomes a dossier root.
      const singleId = pin.kind === 'message' ? pin.id : pin.kind === 'cover' ? pin.root_id : null;
      let loaded = 0, next = cursor;
      do {
        const args = singleId ? { message_ids: [singleId] } : {
          dossier_id: pin.root_id, limit: 20, ...(next !== null && { cursor: next }),
        };
        const page = await this.view('topic_messages', { ...args, window_snapshot: true, read_marks: true }, readClass, current);
        if (!page) return;
        for (const item of page.items) if (item.topic_id === this.topicId && item.stack_position?.root_id === pin.root_id &&
            (!singleId || item.id === singleId) && !item.withheld && item.removal?.kind !== 'unsent') items.set(item.id, item);
        if (next !== null && page.next_cursor !== null && page.next_cursor >= next) throw Error('The reply page did not advance.');
        next = singleId ? null : page.next_cursor;
        loaded++;
      } while (next !== null && loaded < pageCount);
      row.pages = (cursor === null ? 0 : row.pages) + loaded;
      row.items = items;
      this.hold(() => this.paintPanel(row, next, still));
      this.doc.defaultView?.requestAnimationFrame(() => this.readShown());
    } catch (error) {
      if (current()) row.panel.replaceChildren(this.node('p', 'muted', error.message || 'This pin could not be opened.'));
    }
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

  paintPanel(row, cursor, current) {
    const pin = row.pin;
    const root = row.items.get(pin.root_id);
    const cover = pin.kind === 'message' || root?.removal || root?.withdrawal ? null : coverOf(root);
    const nodes = [], keptCards = new Map();
    const focused = this.doc.activeElement;
    const restoreFocus = row.panel.contains(focused);
    if (cover) {
      const card = row.cover ??= this.node('article', 'message-card topic-pin-cover');
      const sheet = coverSheet(this.doc, cover, {
        viewer: this.bootstrap.actor, topicId: this.topicId, rootId: root.id, nameOf: this.nameOf,
        namer: root.acts?.name?.by, privateRoot: root.whisper === true,
        readOnly: pin.kind !== 'cover', current,
      }, card.firstElementChild);
      if (sheet !== card.firstElementChild) card.replaceChildren(sheet);
      nodes.push(card);
    } else if (pin.kind === 'cover') nodes.push(this.node('p', 'muted', 'There is no cover card yet.'));
    if (cursor !== null) {
      const more = row.more ??= this.button('Earlier replies', () => {});
      more.disabled = false;
      more.onclick = () => this.run(async () => { more.disabled = true; await this.load(row, cursor, current); });
      nodes.push(more);
    }
    for (const item of [...row.items.values()].sort((a, b) => a.seq - b.seq)) {
      if (pin.kind === 'cover') continue;
      const signature = JSON.stringify([revisionOf(item), item.removal, item.withdrawal, item.preview, item.attachments]);
      const old = row.nodes.get(item.id);
      if (old?.signature === signature) {
        nodes.push(old.card);
        keptCards.set(item.id, old);
        continue;
      }
      const card = this.node('article', 'message-card');
      // Only seeing a message card counts as reading its revision.
      card.dataset.pinMessage = item.id;
      const byline = this.node('header', 'message-author');
      paintByline(byline, item, this.nameOf);
      card.append(byline);
      if (item.removal || item.withdrawal) card.append(this.node('p', 'muted', item.removal ? 'Retracted message' : 'Withdrawn message'));
      else paintCardWords(card, item, cardWordOptions(item, { revision: revisionOf(item), displayRules: this.displayRules() }));
      if (pin.kind === 'dossier' && (item.preview || item.attachments?.length)) {
        card.append(this.sourceLink(item.id, 'Open message in topic ›', current, this.openPreview));
      }
      nodes.push(card);
      keptCards.set(item.id, { card, signature });
    }
    if (pin.kind === 'message' && keptCards.has(pin.id)) {
      row.footer ??= this.sourceLink(pin.id, footerText(pin.replies), current, this.openMessage);
      nodes.push(row.footer);
    }
    row.nodes = keptCards;
    const wanted = new Set(nodes);
    for (const child of [...row.panel.children]) if (!wanted.has(child)) child.remove();
    for (const [index, node] of nodes.entries()) {
      if (row.panel.children[index] !== node) row.panel.insertBefore(node, row.panel.children[index] ?? null);
    }
    if (restoreFocus && !row.panel.contains(this.doc.activeElement)) row.button.focus({ preventScroll: true });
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
