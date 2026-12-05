import { detailChildren, detailText } from './card-detail-dom.mjs';
import { readFailure } from './freshness.mjs';
import { glyph, tagMark } from './glyphs.mjs';
import { makeDossierListRow, paintDossierListRow } from './dossier-list-row.mjs';
import { menuDoor } from './menu-door.mjs';

const element = (doc, tag, className) => Object.assign(doc.createElement(tag), { className });
const text = value => typeof value === 'string';
const tagCursor = value => Array.isArray(value) && value.length === 2 && Number.isSafeInteger(value[0]) &&
  value[0] >= 0 && text(value[1]) && Boolean(value[1]);
const tagRow = row => row && text(row.key) && row.key && text(row.name) && row.name &&
  Number.isSafeInteger(row.count) && row.count >= 1 && row.count <= 100 && typeof row.count_more === 'boolean';
const dossierRow = row => row && text(row.message_id) && row.message_id && row.root_id === row.message_id &&
  text(row.title) && (row.kind === null || text(row.kind)) && (row.stage === null || text(row.stage)) &&
  Number.isSafeInteger(row.unread) && row.unread >= 0 && typeof row.archived === 'boolean' &&
  typeof row.waits === 'boolean' && typeof row.starred === 'boolean' && Number.isSafeInteger(row.seq) && row.seq > 0;

export function confirmTagPage(page, { limit = 24, dossier = false, previous = null } = {}) {
  const next = page?.next_cursor, count = page?.next_count;
  if (!Array.isArray(page?.items) || page.items.length > limit || !page.items.every(dossier ? dossierRow : tagRow) ||
      dossier && (!Number.isSafeInteger(page.commit_seq) || page.commit_seq < 0) ||
      !Number.isSafeInteger(count) || count < 0 || count > 24 || (next === null) !== (count === 0) ||
      next !== null && (dossier ? !Number.isSafeInteger(next) || next <= 0 || previous !== null && next >= previous
        : !tagCursor(next) || previous && JSON.stringify(next) === JSON.stringify(previous)))
    throw Error('Could not confirm the tag page.');
  return page;
}

const rowControl = row => row?.matches('details') ? row.firstElementChild : row;

// Keep a focused control by identity. If its row is gone, walk forward and
// then backward through the old neighbors before falling back to the fold.
function reconcileRows(host, desired, fallback = null) {
  const active = host.ownerDocument.activeElement;
  const previous = [...host.children];
  const at = previous.findIndex(row => row.contains(active));
  detailChildren(host, desired);
  if (at < 0 || (active.isConnected && active === host.ownerDocument.activeElement)) return;
  const remains = new Set(desired);
  const target = remains.has(previous[at]) ? active : rowControl(
    previous.slice(at + 1).find(row => remains.has(row)) ??
    previous.slice(0, at).findLast(row => remains.has(row)) ??
    desired[Math.min(at, desired.length - 1)]);
  (target ?? fallback)?.focus({ preventScroll: true });
}

class TagFold {
  constructor(doc, key, read, draw, afterRead, forget = () => {}) {
    Object.assign(this, { doc, read, draw, afterRead, forget });
    this.root = element(doc, 'details', 'tag-fold');
    this.root.dataset.tagFold = key;
    this.summary = element(doc, 'summary', 'tag-fold-summary');
    this.title = element(doc, 'span', 'tag-fold-title');
    this.count = element(doc, 'span', 'tag-fold-count');
    this.summary.append(glyph('chevron', doc, 14), tagMark(doc, { class: 'glyph', 'aria-hidden': 'true', 'data-glyph': 'tag' }), this.title, this.count);
    this.rows = element(doc, 'div', 'tag-fold-rows');
    this.rows.setAttribute('role', 'group');
    this.notice = element(doc, 'div', 'archive-shelf-notice');
    this.notice.setAttribute('role', 'status');
    this.more = element(doc, 'button', 'archive-shelf-more tag-fold-more');
    this.more.type = 'button';
    this.more.onclick = () => this.load(this.failed === 'reread');
    this.root.append(this.summary, this.rows, this.notice, this.more);
    this.root.ontoggle = () => {
      if (!this.root.open) this.reset();
      else if (!this.depth && !this.failed) this.load();
    };
    this.reset();
  }

  reset() {
    if (this.rows.contains(this.doc.activeElement) || this.more === this.doc.activeElement)
      this.summary.focus({ preventScroll: true });
    this.stopWatching();
    for (const item of this.items?.values() ?? []) this.forget(item);
    Object.assign(this, { cursor: null, countNext: 0, depth: 0, readAt: -1, failed: null, attempt: null });
    this.items = new Map();
    this.rows.replaceChildren();
    this.paint();
  }

  shown() {
    return this.root.isConnected && this.root.open && !this.root.closest('[hidden], details:not([open])');
  }

  stopWatching() {
    this.watcher?.disconnect();
    this.watcher = null;
  }

  onScreen() {
    const view = this.doc.defaultView;
    const rail = this.doc.getElementById('things')?.getBoundingClientRect();
    const box = this.root.getBoundingClientRect();
    return box.width > 0 && box.height > 0 &&
      box.bottom > Math.max(0, rail?.top ?? 0) && box.top < Math.min(view.innerHeight, rail?.bottom ?? view.innerHeight) &&
      box.right > Math.max(0, rail?.left ?? 0) && box.left < Math.min(view.innerWidth, rail?.right ?? view.innerWidth);
  }

  refresh(at = Infinity) {
    if (!this.shown() || this.readAt >= at) return;
    if (!this.onScreen()) {
      const Observer = this.doc.defaultView.IntersectionObserver;
      if (!this.watcher && Observer) {
        this.watcher = new Observer(entries => {
          if (entries.some(entry => entry.isIntersecting) && this.onScreen()) this.refresh();
        });
        this.watcher.observe(this.root);
      }
      return;
    }
    this.stopWatching();
    this.load(true, at);
  }

  async load(refresh = false, at = Infinity) {
    if (!this.shown()) return;
    if (this.attempt) {
      if (refresh) this.attempt.again = Math.max(this.attempt.again ?? -1, at);
      else if (this.attempt.refresh) this.attempt.more = true;
      return;
    }
    if (!refresh && this.depth && this.cursor === null) return;
    const focusMore = !refresh && this.doc.activeElement === this.more;
    const attempt = this.attempt = { refresh };
    const current = () => this.shown() && this.attempt === attempt;
    this.failed = null;
    this.paint();
    let first;
    try {
      const pages = [];
      const limit = refresh ? Math.max(1, this.depth) : 1;
      // Every loaded row must cover the unread snapshot before a reread can be skipped.
      let readAt = refresh || !this.depth ? Infinity : this.readAt;
      let cursor = refresh ? null : this.cursor;
      do {
        if (refresh && !this.onScreen()) { this.refresh(); return; }
        const page = await this.read(cursor);
        if (!current()) return;
        pages.push(page);
        readAt = Math.min(readAt, page.commit_seq ?? -1);
        cursor = page.next_cursor;
      } while (cursor !== null && pages.length < limit);
      await this.afterRead();
      if (!current()) return;
      const items = refresh ? new Map() : this.items;
      for (const page of pages) for (const item of page.items) {
        const key = item.key ?? item.message_id;
        if (items.has(key)) continue;
        const row = this.draw(item, page, this.items.get(key));
        items.set(key, row);
        first ??= rowControl(row);
      }
      if (refresh) for (const [key, row] of this.items) if (!items.has(key)) this.forget(row);
      this.items = items;
      this.readAt = readAt;
      this.cursor = cursor;
      this.countNext = pages.at(-1).next_count;
      this.depth = refresh ? Math.max(this.depth, pages.length) : this.depth + pages.length;
      reconcileRows(this.rows, [...items.values()], this.summary);
    } catch (error) {
      await this.afterRead();
      if (!current()) return;
      if (['forbidden', 'authority', 'reconnect'].includes(readFailure(error).kind)) {
        this.reset();
        this.attempt = attempt;
      }
      this.failed = refresh ? 'reread' : 'page';
    } finally {
      if (this.attempt === attempt) {
        this.attempt = null;
        if (!this.shown()) return;
        const hadMore = this.doc.activeElement === this.more;
        this.paint();
        if (focusMore && [this.more, this.doc.body].includes(this.doc.activeElement)) {
          (first ?? (this.more.hidden ? this.summary : this.more)).focus({ preventScroll: true });
        } else if (hadMore && this.more.hidden) {
          (rowControl(this.rows.lastElementChild) ?? this.summary).focus({ preventScroll: true });
        }
        if (attempt.again !== undefined) this.refresh(attempt.again);
        if (attempt.more) this.load(this.failed === 'reread');
      }
    }
  }

  paint() {
    this.notice.textContent = this.attempt && !this.attempt.refresh ? 'Loading…' : this.failed ? 'Could not load this fold.' :
      this.depth && !this.items.size ? 'This fold is empty.' : '';
    this.more.hidden = !this.failed && this.cursor === null;
    this.more.disabled = Boolean(this.attempt && !this.attempt.refresh);
    this.more.textContent = this.failed ? 'Retry' : `Show ${this.countNext} more`;
  }
}

export class DossierTagFolds {
  constructor({ doc, read, open, menu, failed, afterRead }) {
    Object.assign(this, { doc, read, open, menu, failed, afterRead });
    this.root = element(doc, 'div', 'tag-folds');
    this.folds = new Map();
    this.foldNodes = new WeakMap();
    this.controls = new WeakMap();
    this.cancelMenu = menuDoor(this.root, target => target.closest?.('a.tag-dossier'),
      (row, at) => this.openMenu(row, at), { clearSecondarySelection: true });
  }

  get hasRows() { return this.folds.size > 0 || Boolean(this.more); }

  show(visible) {
    if (visible === this.visible) return;
    this.visible = visible;
    if (!visible) {
      this.cancelMenu();
      this.menuRequest = null;
      this.activeMenu?.close(false);
      for (const fold of [...this.folds.values(), this.more].filter(Boolean)) {
        fold.root.open = false;
        fold.reset();
      }
    }
  }

  learn(heads) {
    const previous = this.folds;
    this.folds = new Map((heads?.items ?? []).map(tag => {
      const fold = previous.get(tag.key) ?? this.foldFor(tag);
      fold.tag = tag;
      this.label(fold);
      return [tag.key, fold];
    }));
    for (const [key, fold] of previous) if (!this.folds.has(key)) fold.reset();
    if (heads?.next_cursor) {
      this.more ??= new TagFold(this.doc, 'more', cursor => this.read(null, cursor ?? this.moreCursor),
        (tag, _page, row) => this.foldFor(tag, row).root, this.afterRead, row => this.foldNodes.get(row)?.reset());
      this.more.title.textContent = 'More tags';
      this.moreCursor = heads.next_cursor;
    } else {
      this.more?.reset();
      this.more = null;
    }
    const live = [...this.folds.values(), this.more].filter(Boolean);
    reconcileRows(this.root, live.map(fold => fold.root));
    for (const fold of live) fold.refresh();
  }

  label(fold) {
    const { name, count, count_more: more } = fold.tag;
    detailText(fold.title, name);
    detailText(fold.count, more ? '100+' : String(count));
  }

  refreshRows(at) {
    for (const fold of this.folds.values()) fold.refresh(at);
    for (const row of this.more?.items.values() ?? []) this.foldNodes.get(row)?.refresh(at);
  }

  foldFor(tag, row = null) {
    const previous = row && this.foldNodes.get(row);
    const fold = previous ?? new TagFold(this.doc, 'name:' + tag.key, cursor => this.read(fold.tag, cursor),
      (item, page, link) => this.link(item, page.topic_id, link), this.afterRead);
    fold.tag = tag;
    this.label(fold);
    this.foldNodes.set(fold.root, fold);
    if (previous) fold.refresh();
    return fold;
  }

  link(item, topicId, row = null) {
    const id = item.message_id;
    if (!row) {
      const controls = makeDossierListRow(this.doc, 'a');
      row = controls.button;
      this.controls.set(row, controls);
      row.classList.add('tag-dossier');
      row.dataset.tagDossier = id;
      row.onclick = event => {
        if (event.button !== 0 || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
        event.preventDefault();
        this.open(id);
      };
    }
    paintDossierListRow(this.controls.get(row), item);
    row.title = item.title;
    row.href = '?' + new URLSearchParams({ topic: topicId, message: id, land: 'dossier' });
    return row;
  }

  async openMenu(row, at) {
    const request = this.menuRequest = Symbol();
    const current = () => this.menuRequest === request && this.visible && row.isConnected &&
      !row.closest('[hidden], details:not([open])');
    if (!current()) return;
    this.activeMenu?.close(false);
    try {
      const menu = await this.menu?.(row.dataset.tagDossier, row, at, current);
      if (current()) this.activeMenu = menu;
      else menu?.close(false);
    } catch (error) {
      if (current()) this.failed(error);
    }
  }
}

export class DossierTagPanel {
  constructor({ doc, read, choose, picked, failed, afterRead }) {
    Object.assign(this, { doc, read, choose, picked, failed, afterRead });
    this.root = element(doc, 'div', 'tag-switches');
    this.controls = new Map();
    this.rows = [];
    this.pageKnown = false;
    this.selectedCount = null;
    this.cursor = null;
    this.epoch = 0;
    this.more = element(doc, 'button', 'things-more tag-switch-more');
    this.more.type = 'button';
    this.more.textContent = 'More tags';
    this.more.onclick = () => this.next();
    this.paint();
  }

  get hasRows() { return Boolean(this.rows.length || this.pageKnown && this.picked()); }

  show(visible) {
    if (this.visible === visible) return;
    this.visible = visible;
    if (visible) return;
    this.epoch++;
    this.busy = false;
    this.paint();
  }

  learn(page) {
    this.epoch++;
    this.pageKnown = Boolean(page);
    this.selectedCount = page?.selected_count ?? null;
    this.rows = page?.items ?? [];
    this.cursor = page?.next_cursor ?? null;
    this.busy = false;
    this.paint();
  }

  async next() {
    if (!this.visible || this.busy || this.cursor === null) return;
    const epoch = this.epoch;
    this.busy = true;
    this.paint();
    try {
      const page = await this.read(this.cursor);
      await this.afterRead();
      if (epoch !== this.epoch || !this.root.isConnected) return;
      const keys = new Set(this.rows.map(row => row.key));
      this.rows = [...this.rows, ...page.items.filter(row => !keys.has(row.key))];
      this.cursor = page.next_cursor;
    } catch (error) {
      await this.afterRead();
      if (epoch === this.epoch) this.failed(error);
    } finally {
      if (epoch === this.epoch) {
        this.busy = false;
        this.paint();
      }
    }
  }

  paint() {
    const selected = this.picked();
    const count = this.selectedCount;
    const rows = this.pageKnown && selected && !this.rows.some(row => row.key === selected.key)
      ? [...this.rows, { ...selected, ...(count?.key === selected.key ? count : {}) }] : this.rows;
    const desired = rows.map(row => {
      let control = this.controls.get(row.key);
      if (!control) {
        const button = element(this.doc, 'button', 'tag-switch');
        const name = element(this.doc, 'span', 'tag-switch-name');
        const count = element(this.doc, 'span', 'tag-switch-count');
        button.type = 'button';
        button.dataset.tagKey = row.key;
        button.append(tagMark(this.doc, { 'aria-hidden': 'true' }), name, count);
        control = { button, name, count };
        this.controls.set(row.key, control);
      }
      control.button.onclick = () => this.choose(this.picked()?.key === row.key ? null : row);
      const picked = String(selected?.key === row.key);
      control.button.setAttribute('aria-pressed', picked);
      // The rail exposes this control as a treeitem, whose toggle state is checked.
      control.button.setAttribute('aria-checked', picked);
      detailText(control.name, row.name);
      detailText(control.count, row.count_more ? '100+' : String(row.count));
      return control.button;
    });
    const live = new Set(rows.map(row => row.key));
    for (const key of this.controls.keys()) if (!live.has(key)) this.controls.delete(key);
    this.more.hidden = this.cursor === null;
    this.more.disabled = Boolean(this.busy);
    if (!this.more.hidden) desired.push(this.more);
    reconcileRows(this.root, desired, this.doc.querySelector('#things .rail-tag-clear:not([hidden])'));
  }
}

export const noTagMatches = tag => `Nothing here tagged “${tag.name}”`;

export function tagPanelRows(host, rows) {
  for (const el of host?.querySelectorAll(':scope > .tag-switch, :scope > .tag-switch-more:not([hidden])') ?? []) {
    const key = el.dataset.tagKey === undefined ? 'tags:more' : 'tag:' + el.dataset.tagKey;
    rows.push({ el, level: 1, set: host, key, parent: null });
  }
}

export function tagFoldRows(host, rows, parent = null, level = 1, prefix = 'tag:') {
  for (const el of host.children) {
    if (el.matches('details.tag-fold')) {
      const summary = el.firstElementChild, key = prefix + JSON.stringify(el.dataset.tagFold);
      rows.push({ el: summary, level, set: host, key, parent, expanded: el.open });
      if (el.open) tagFoldRows(el.querySelector(':scope > .tag-fold-rows'), rows, summary, level + 1, key + '|');
      const more = el.open && el.querySelector(':scope > .tag-fold-more:not([hidden])');
      if (more) rows.push({ el: more, level: level + 1, set: el.querySelector(':scope > .tag-fold-rows'), key: key + '|more', parent: summary });
    } else if (el.matches('a.tag-dossier')) {
      rows.push({ el, level, set: host, key: prefix + JSON.stringify(el.dataset.tagDossier), parent });
    }
  }
}
