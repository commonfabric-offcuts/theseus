import { shelfFold } from './archive-controls.mjs';
import { glyph } from './glyphs.mjs';
import { openMessageMenu } from './message-menu.mjs';
import { menuDoor } from './menu-door.mjs';
import { readFailure } from './freshness.mjs';
import { reloader } from './live.mjs';
import { paintRemoval } from './message-removal.mjs';

export const TRASH_PAGE_SIZE = 24;

const element = (doc, tag, className, text) => {
  const node = doc.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
};

// Trash has its own lifetime and cursor. A response is only for the open
// fold that asked for it, even if that fold closes and reopens meanwhile.
export class ArchiveTrash {
  constructor({ doc, read, readCounts = null, afterRead, act = null }) {
    Object.assign(this, { doc, read, readCounts, afterRead, act });
    this.records = new Map();
    this.removals = new Map();
    this.refreshUnread = reloader(() => this.readUnread());
    this.epoch = 0;
    this.root = element(doc, 'div', 'archive-trash');
    this.root.id = 'archive-trash';
    this.fold = shelfFold(doc, 'Trash', 'trash', this.root, open => open ? this.load() : this.close());
    this.summary = this.fold.button;
    this.count = this.fold.count;
    this.fold.show(false);
    this.list = element(doc, 'ul', 'archive-trash-rows');
    this.list.setAttribute('role', 'list');
    menuDoor(this.list, target => target.closest?.('.archive-trash-action'), (action, at) => {
      const item = this.records.get(action.closest('li')?.dataset.id);
      if (item) this.menu(action, item, at);
    }, { touchHold: false, clearSecondarySelection: true });
    this.notice = element(doc, 'div', 'archive-shelf-notice');
    this.notice.setAttribute('role', 'status');
    this.more = element(doc, 'button', 'archive-shelf-more', 'Show more');
    this.more.type = 'button';
    this.more.onclick = () => this.load();
    this.root.append(this.list, this.notice, this.more);
    this.clear();
  }

  show(visible, total) {
    if (total !== this.total) {
      this.total = total;
      this.paintCount();
    }
    if (visible === this.visible) return;
    this.visible = visible;
    this.fold.show(visible);
    if (!visible) this.clear();
    else if (!this.root.hidden) return this.load();
  }

  invalidate() {
    this.epoch++;
    if (this.root.hidden && this.total === undefined) this.count.textContent = '';
  }

  reload() {
    if (!this.visible || this.root.hidden) return;
    const focused = this.list.contains(this.doc.activeElement) || this.doc.activeElement === this.more;
    this.clear();
    if (focused) this.summary.focus({ preventScroll: true });
    return this.load();
  }

  async readUnread() {
    const rows = this.rows;
    const current = () => this.visible && !this.root.hidden && this.rows === rows;
    if (!this.readCounts || !current()) return;
    await this.attempt?.done;
    if (!current() || !rows.size) return;

    // Refresh the rows by identity, even when a move changes the page a
    // row belongs to. Leave the fold's cursor and its controls in place.
    const ids = [...rows.keys()], counts = new Map();
    for (let start = 0; start < ids.length; start += TRASH_PAGE_SIZE) {
      const items = await this.readCounts(ids.slice(start, start + TRASH_PAGE_SIZE));
      if (!current()) return;
      for (const item of items) counts.set(item.message_id, item.unread);
    }
    await this.afterRead();
    if (!current()) return;
    for (const id of ids) {
      const row = rows.get(id);
      if (row) this.paintUnread(row, counts.get(id) ?? 0);
    }
  }

  learnStar({ message_id, starred, star_revision }) {
    const record = this.records.get(message_id);
    if (!record || record.star_revision > star_revision) return;
    Object.assign(record, { starred, star_revision });
  }

  menu(anchor, item, at = null) {
    if (this.root.hidden || this.records.get(item.message_id) !== item) return;
    const { starred } = item;
    this.menuOwner = openMessageMenu({ anchor, at, label: 'Trashed dossier', sheet: true, doc: this.doc, win: this.doc.defaultView,
      items: [
        { label: 'Move out of trash', glyph: 'back', act: () => this.act(item, 'restore') },
        { label: starred ? 'Unstar' : 'Star', glyph: starred ? 'starred' : 'star', act: () => this.act(item, 'star') },
      ] });
  }

  close() {
    // Remember a complete count while folded, never a partial or stale page.
    const count = this.total !== undefined || this.loadedAt === this.epoch ? this.count.textContent : '';
    this.clear();
    this.count.textContent = count;
  }

  clear() {
    this.menuOwner?.close(false); this.menuOwner = null;
    this.attempt = null;
    this.cursor = null;
    this.loaded = false;
    this.loadedAt = null;
    this.failed = false;
    this.rows = new Map(); this.records.clear();
    this.removals.clear();
    this.list.replaceChildren();
    this.paint();
  }

  learnRemoval(id, removal) {
    if (!this.visible || this.root.hidden || !removal) return;
    this.removals.set(id, removal);
    const row = this.rows.get(id);
    if (removal.kind === 'unsent') {
      row?.remove();
      this.rows.delete(id); this.records.delete(id);
      if (this.menuOwner && row?.contains(this.menuOwner.anchor)) { this.menuOwner.close(false); this.menuOwner = null; }
    } else if (row) this.paintTerminal(row, removal);
    this.paint();
  }

  paintTerminal(row, removal) {
    const title = row.querySelector('.archive-trash-title');
    title.classList.toggle('retracted-words', removal?.kind === 'retracted' && title.dataset.sourceExcerpt === 'true');
    paintRemoval(row, { removal }, this.doc);
  }

  paintUnread(row, count) {
    const action = row.querySelector('.archive-trash-action');
    const host = action ?? row;
    let badge = host.querySelector('.shelf-new');
    const fresh = count ? `${count} new` : '';
    if (!fresh) badge?.remove();
    else {
      if (!badge) {
        badge = element(this.doc, 'span', 'shelf-new');
        host.insertBefore(badge, host.querySelector('.archive-trash-more-symbol'));
      }
      badge.textContent = fresh;
    }
    if (action) {
      const title = row.querySelector('.archive-trash-title').textContent;
      action.setAttribute('aria-label', 'Actions for ' + title + (fresh ? `, ${fresh}` : ''));
    }
  }

  async load() {
    if (!this.visible || this.root.hidden || this.attempt || this.loaded && this.cursor === null) return;
    const attempt = {}, focused = this.doc.activeElement === this.more;
    let finish;
    attempt.done = new Promise(resolve => { finish = resolve; });
    const cursor = this.cursor;
    if (!this.loaded) {
      this.loadedAt = this.epoch;
    }
    this.attempt = attempt;
    this.failed = false;
    this.paint();
    const current = () => this.visible && !this.root.hidden && this.attempt === attempt;
    try {
      const page = await this.read(cursor);
      await this.afterRead();
      if (!current()) return;
      for (const item of page.items) {
        const removal = this.removals.get(item.message_id) ?? item.removal;
        if (item.withheld || removal?.kind === 'unsent' || this.rows.has(item.message_id)) continue;
        const name = item.name?.trim(), excerpt = item.excerpt?.split('\n', 1)[0].trim();
        const title = name || excerpt || 'Dossier';
        const row = element(this.doc, 'li');
        const words = element(this.doc, 'span', 'archive-trash-title', title);
        words.dataset.sourceExcerpt = String(!name && Boolean(excerpt));
        const icon = glyph('trash', this.doc, 13);
        if (this.act) {
          const action = element(this.doc, 'button', 'archive-trash-action');
          action.type = 'button';
          action.setAttribute('aria-haspopup', 'menu');
          const more = element(this.doc, 'span', 'archive-trash-more-symbol');
          more.setAttribute('aria-hidden', 'true');
          action.append(icon, words, more);
          row.append(action); row.dataset.id = item.message_id;
          this.records.set(item.message_id, item);
          action.onclick = () => this.menu(action, item);
        } else row.append(icon, words);
        this.paintUnread(row, item.unread);
        this.paintTerminal(row, removal);
        this.rows.set(item.message_id, row);
        this.list.append(row);
      }
      this.cursor = page.next_cursor;
      this.loaded = true;
    } catch (error) {
      await this.afterRead();
      if (!current()) return;
      if (['forbidden', 'authority', 'reconnect'].includes(readFailure(error).kind)) {
        this.menuOwner?.close(false); this.menuOwner = null;
        this.rows = new Map(); this.records.clear();
        this.list.replaceChildren();
        this.loaded = false;
        this.cursor = null;
      }
      this.failed = true;
    } finally {
      finish();
      if (current()) {
        this.attempt = null;
        this.paint();
        if (focused && [this.more, this.doc.body].includes(this.doc.activeElement)) {
          (this.more.hidden ? this.summary : this.more).focus({ preventScroll: true });
        }
      }
    }
  }

  paintCount() {
    const total = this.total ?? (this.loaded && this.cursor === null ? this.rows.size : 0);
    this.count.textContent = total ? String(total) : '';
    this.summary.setAttribute('aria-description', total ? `${total} dossier${total === 1 ? '' : 's'}` : '');
  }

  paint() {
    this.paintCount();
    this.notice.textContent = this.attempt ? 'Loading Trash…' : this.failed ? 'Could not load Trash.'
      : this.loaded && this.cursor === null && this.rows.size === 0 ? 'Trash is empty.' : '';
    this.more.hidden = this.cursor === null && !this.failed;
    this.more.disabled = this.attempt !== null;
    this.more.textContent = this.failed ? 'Retry Trash' : 'Show more';
    this.more.setAttribute('aria-label', this.failed ? 'Retry loading Trash' : 'Show more trashed dossiers');
  }
}
