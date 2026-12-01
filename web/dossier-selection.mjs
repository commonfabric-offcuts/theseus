import { followsRailMenuPress } from './menu-door.mjs';

const DOSSIER_SELECTION_LIMIT = 100;
const ROW = 'button[data-open-dossier], .archive-shelf-row .shelf-dossier, a[data-tag-dossier]';

function dossier(el) {
  if (el.matches('button[data-open-dossier]')) return { id: el.dataset.openDossier, section: 'open' };
  if (el.matches('.archive-shelf-row .shelf-dossier')) return { id: el.dataset.id, section: 'archived' };
  if (el.matches('a[data-tag-dossier]')) return { id: el.dataset.tagDossier, section: 'tags' };
  return null;
}

function consume(event) {
  event.preventDefault();
  event.stopPropagation();
}

export class DossierSelection {
  constructor(host, tree, { changed, offeredLimit }) {
    this.host = host;
    this.tree = tree;
    this.changed = changed;
    this.offeredLimit = offeredLimit;
    this.version = 0;
    this.ids = new Set();
    this.marked = new Set();
  }

  get limit() { return this.offeredLimit() ?? DOSSIER_SELECTION_LIMIT; }

  has(el) {
    if (!this.ids.size) return false;
    const item = dossier(el);
    return item?.section === this.section && this.ids.has(item.id);
  }

  target(event) {
    const el = event.target.closest?.(ROW);
    return el && this.host.contains(el) ? el : null;
  }

  pointer(event) {
    if (event.button === 0 && event.shiftKey && !event.ctrlKey && !event.altKey && this.target(event))
      event.preventDefault();
  }

  click(event) {
    if (event.defaultPrevented || event.button !== 0 || event.altKey || event.ctrlKey) return;
    const el = this.target(event);
    if (!el || followsRailMenuPress(el, event)) return;
    const target = dossier(el), tree = this.tree(), rows = tree.list();
    const row = rows.find(row => row.el === el);
    if (!event.shiftKey && (!event.metaKey || !this.ids.size)) {
      if (!event.metaKey) this.clear();
      this.pressed = row?.key ?? null;
      return;
    }
    if (!row) return;
    consume(event);
    if (event.shiftKey) this.range(target, row.key, this.pressed, rows);
    else this.toggle(target, rows);
    this.pressed = row.key;
    this.keyboardAnchor = null;
    tree.go(row);
  }

  key(event) {
    if (event.defaultPrevented || event.isComposing || event.keyCode === 229 ||
        event.altKey || event.ctrlKey || event.metaKey) return false;
    const arrow = event.shiftKey && ['ArrowUp', 'ArrowDown'].includes(event.key);
    const space = !event.shiftKey && event.key === ' ' && this.ids.size;
    if (!arrow && !space) return false;
    const el = this.target(event);
    if (!el) return false;
    const target = dossier(el), tree = this.tree(), rows = tree.list();
    const row = rows.find(row => row.el === el);
    if (!row) return false;
    consume(event);
    if (space) {
      if (!event.repeat) {
        this.toggle(target, rows);
        this.pressed = row.key;
        this.keyboardAnchor = null;
      }
      return true;
    }
    const sectionRows = rows.filter(row => dossier(row.el)?.section === target.section);
    const index = sectionRows.indexOf(row);
    const next = sectionRows[index + (event.key === 'ArrowUp' ? -1 : 1)];
    if (!next) return true;
    if (!sectionRows.some(row => row.key === this.keyboardAnchor)) this.keyboardAnchor = row.key;
    this.range(dossier(next.el), next.key, this.keyboardAnchor, rows);
    tree.go(next);
    return true;
  }

  range(target, key, anchor, rows) {
    // The same dossier can appear under two folds. A pressed tree row
    // keeps its own place when the fold draws a new element.
    const sectionRows = rows.filter(row => dossier(row.el)?.section === target.section);
    const end = sectionRows.findIndex(row => row.key === key);
    const start = sectionRows.findIndex(row => row.key === anchor);
    if (start < 0 || end < 0) return this.set(target.section, new Set([target.id]), rows);
    const span = sectionRows.slice(Math.min(start, end), Math.max(start, end) + 1);
    if (end < start) span.reverse();
    this.set(target.section, new Set(span.map(row => dossier(row.el).id)), rows);
  }

  toggle(target, rows) {
    const ids = target.section === this.section ? new Set(this.ids) : new Set();
    if (!ids.delete(target.id)) ids.add(target.id);
    this.set(target.section, ids, rows);
  }

  set(section, ids, rows) {
    const limit = this.limit;
    const next = new Set([...ids].slice(0, limit));
    if (!next.size) return this.clear();
    const prior = [...this.ids];
    const changed = section !== this.section || next.size !== prior.length || [...next].some((id, index) => prior[index] !== id);
    if (changed) {
      this.section = section;
      this.ids = next;
      this.invalidate();
    }
    this.sync(rows);
  }

  invalidate() {
    ++this.version;
    this.changed();
  }

  rowFor(id, rows = this.tree().list()) {
    return rows.find(({ el }) => {
      const item = dossier(el);
      return item?.section === this.section && item.id === id;
    })?.el;
  }

  drop(ids) {
    const kept = new Set(this.ids);
    for (const id of ids) kept.delete(id);
    this.set(this.section, kept, this.tree().list());
  }

  clear(resetAnchor = false) {
    if (resetAnchor) this.pressed = null;
    this.keyboardAnchor = null;
    if (!this.section) return false;
    this.section = null;
    this.ids.clear();
    this.invalidate();
    this.host.removeAttribute('aria-multiselectable');
    for (const el of this.marked) el.removeAttribute('aria-selected');
    this.marked.clear();
    this.counter?.removeAttribute('data-dossier-selection-count');
    this.counter = null;
    this.tree().say('Dossier selection cleared');
    return true;
  }

  sync(rows) {
    if (!this.ids.size) return;
    const sectionRows = rows.map(row => row.el).filter(el => dossier(el)?.section === this.section);
    const present = new Set(sectionRows.map(el => dossier(el).id));
    const sizeBefore = this.ids.size;
    for (const id of this.ids) if (!present.has(id)) this.ids.delete(id);
    if (!this.ids.size) {
      this.clear();
      return;
    }
    if (this.ids.size !== sizeBefore) this.invalidate();
    const marked = new Set(sectionRows);
    for (const el of this.marked) if (!marked.has(el)) el.removeAttribute('aria-selected');
    this.marked = marked;
    this.host.setAttribute('aria-multiselectable', 'true');
    for (const el of sectionRows) {
      const selected = String(this.ids.has(dossier(el).id));
      if (el.getAttribute('aria-selected') !== selected) el.setAttribute('aria-selected', selected);
    }
    const counter = this.host.querySelector({
      open: '.things-sec[data-key=dossiers] .sum',
      archived: '.archive-shelf-head .archive-shelf-count',
      tags: '.tag-shelf-count',
    }[this.section]);
    if (this.counter !== counter) {
      this.counter?.removeAttribute('data-dossier-selection-count');
      this.counter = counter;
    }
    const size = this.ids.size, limit = this.limit;
    const words = `${size} selected${size === limit ? ` · limit ${limit}` : ''}`;
    if (counter?.getAttribute('data-dossier-selection-count') !== words) {
      counter?.setAttribute('data-dossier-selection-count', words);
      this.tree().say(`${size} ${size === 1 ? 'dossier' : 'dossiers'} selected${size === limit ? `. Limit ${limit} dossiers.` : ''}`);
    }
  }
}
