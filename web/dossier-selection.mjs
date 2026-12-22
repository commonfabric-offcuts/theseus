import { followsRailMenuPress } from './menu-door.mjs';
import { writing } from './pane-keys.mjs';
import { flashAttention } from './reveal.mjs';

const DOSSIER_SELECTION_LIMIT = 100;
const ROWS = [
  ['button[data-open-dossier]', 'openDossier', 'open'],
  ['#done-panel .shelf-dossier', 'id', 'done'],
  ['.archive-shelf-row .shelf-dossier', 'id', 'archived'],
  ['a[data-page-id]', 'pageId', 'notebook'],
  ['a[data-rail-image]', 'railImage', 'images'],
  ['a[data-rail-file]', 'railFile', 'images'],
  ['a[data-outcome-link]', 'outcomeLink', 'previews'],
];
const ROW = ROWS.map(([selector]) => selector).join(', ');
const COUNTERS = {
  open: '.things-sec[data-key=dossiers] .sum',
  done: '.shelf-topics-done-toggle .archive-shelf-count',
  archived: '.shelf-archive-toggle .archive-shelf-count',
  notebook: '.things-sec[data-key=notebook] .sum',
  images: '.things-sec[data-key=images] .sum',
  previews: '.things-sec[data-key=previews] .sum',
};
const LINK_NOUNS = { notebook: 'Notebook page', images: 'file', previews: 'link' };
const DOSSIER_ROW = ROWS.filter(([, , section]) => !LINK_NOUNS[section]).map(([selector]) => selector).join(', ');
const phoneRails = new WeakMap();

export const flashKeptRow = row => flashAttention(row, 'kept-row', 1100);

export function dossierRailRow(target) {
  const row = target?.closest?.(DOSSIER_ROW);
  return row?.closest('#things') ? row : null;
}

export function phoneRailSelection(anchor) {
  const selection = phoneRails.get(anchor?.closest?.('#things, .knowledge-resources'));
  return selection?.phone() && anchor.isConnected && selection.target({ target: anchor }) ? selection : null;
}

function itemFor(el) {
  const match = ROWS.find(([selector]) => el.matches(selector));
  return match ? { id: el.dataset[match[1]], section: match[2] } : null;
}

function rowsIn(section, rows) {
  return rows.filter(row => itemFor(row.el)?.section === section);
}

function gridRows(rows) {
  const groups = [];
  let top;
  for (const row of rows) {
    const y = row.el.getBoundingClientRect().top;
    if (top === undefined || Math.abs(top - y) >= .5) {
      groups.push([]);
      top = y;
    }
    groups.at(-1).push(row);
  }
  return groups;
}

function consume(event) {
  event.preventDefault();
  event.stopPropagation();
}

export class DossierSelection {
  constructor(host, tree, { changed, offeredLimit, phone, paintPhone }) {
    this.host = host;
    this.tree = tree;
    this.changed = changed;
    this.offeredLimit = offeredLimit;
    this.version = 0;
    this.ids = new Set();
    this.marked = new Set();
    if (phone) {
      this.phone = phone;
      this.paintPhone = paintPhone;
      phoneRails.set(host, this);
    }
  }

  moveTo(host) {
    if (host === this.host) return;
    this.clear(true);
    if (this.phone) {
      phoneRails.delete(this.host);
      phoneRails.set(host, this);
    }
    this.host = host;
  }

  get limit() { return this.offeredLimit() ?? DOSSIER_SELECTION_LIMIT; }
  get dossierSet() { return Boolean(this.section && !LINK_NOUNS[this.section]); }

  has(el) {
    if (!this.ids.size) return false;
    const item = itemFor(el);
    return item?.section === this.section && this.ids.has(item.id);
  }

  target(event) {
    const el = event.target.closest?.(ROW);
    return el && this.host.contains(el) ? el : null;
  }

  dossierTargets(event) {
    const row = dossierRailRow(event.target);
    if (!row || !this.host.contains(row)) return null;
    const item = itemFor(row);
    return { row, ids: this.has(row) ? [...this.ids] : [item.id], section: item.section };
  }

  pointer(event) {
    if (event.button !== 0 || !event.shiftKey || event.ctrlKey || event.altKey) return;
    const el = this.target(event);
    if (el && (this.ids.size || !LINK_NOUNS[itemFor(el).section])) event.preventDefault();
  }

  endSweep() { this.pointerRange = null; }

  sweep(event, moved) {
    if (!event.shiftKey) { this.endSweep(); return; }
    if (!event.isTrusted || event.altKey || event.ctrlKey || event.metaKey || event.buttons !== 0 ||
        event.pointerType === 'touch' || !moved || this.phone?.() ||
        writing(event.target) || writing(this.host.ownerDocument.activeElement)) return;
    const el = this.target(event), target = el && itemFor(el);
    if (target?.section !== 'open') return;
    const tree = this.tree(), rows = tree.list(), row = tree.rowOf(el, rows);
    if (!row || row.key === this.pointerRange?.end) return;
    const anchorKey = this.pointerRange?.anchor ?? this.pressed;
    const anchor = rows.find(each => each.key === anchorKey && itemFor(each.el)?.section === 'open')?.key ?? row.key;
    this.pointerRange = { anchor, end: row.key };
    this.range(target, row.key, anchor, rows);
    tree.visit(row);
    row.el.focus({ preventScroll: true });
  }

  click(event) {
    if (event.defaultPrevented || event.button !== 0 || event.altKey || event.ctrlKey) return;
    const el = this.target(event);
    if (!el || followsRailMenuPress(el, event)) return;
    this.endSweep();
    const target = itemFor(el);
    if (this.ids.size && this.phone?.() && event.detail > 0 && !event.shiftKey && !event.metaKey) {
      const rows = this.tree().list();
      const row = rows.find(row => row.el === el);
      if (!row) return;
      consume(event);
      this.toggle(target, rows);
      return;
    }
    if (!this.ids.size && LINK_NOUNS[target.section] && (event.shiftKey || event.metaKey)) return;
    const tree = this.tree(), rows = tree.list();
    const row = rows.find(row => row.el === el);
    if (!event.shiftKey && (!event.metaKey || !this.ids.size)) {
      if (!event.metaKey) this.clear();
      this.pressed = row?.key ?? null;
      return;
    }
    if (!row) return;
    consume(event);
    if (event.shiftKey && !(event.metaKey && target.section === 'open')) {
      const anchor = LINK_NOUNS[target.section] ? this.keyboardAnchor ?? this.pressed : this.pressed;
      this.range(target, row.key, anchor, rows);
    }
    else this.toggle(target, rows);
    this.pressed = row.key;
    this.keyboardAnchor = null;
    tree.go(row);
  }

  phoneItem(anchor) {
    const el = this.target({ target: anchor });
    if (!el || this.has(el)) return null;
    return { label: 'Select', key: 'select', glyph: 'kept', act: () => {
      if (!this.phone() || !el.isConnected) return;
      const tree = this.tree(), rows = tree.list();
      if (!rows.some(row => row.el === el) || this.has(el)) return;
      this.toggle(itemFor(el), rows);
    } };
  }

  key(event) {
    if (event.defaultPrevented || event.isComposing || event.keyCode === 229 ||
        event.altKey || event.ctrlKey || event.metaKey) return false;
    const arrow = event.shiftKey && ['ArrowUp', 'ArrowDown'].includes(event.key);
    const space = !event.shiftKey && event.key === ' ' && this.ids.size;
    if (!arrow && !space) return false;
    const el = this.target(event);
    if (!el) return false;
    const target = itemFor(el), tree = this.tree(), rows = tree.list();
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
    const sectionRows = rowsIn(target.section, rows);
    const groups = target.section === 'images' ? gridRows(sectionRows) : sectionRows.map(row => [row]);
    const index = groups.findIndex(group => group.includes(row));
    const adjacent = index + (event.key === 'ArrowUp' ? -1 : 1);
    const next = groups[adjacent];
    if (!next) return true;
    if (!sectionRows.some(row => row.key === this.keyboardAnchor)) this.keyboardAnchor = row.key;
    const anchor = groups.findIndex(group => group.some(row => row.key === this.keyboardAnchor));
    const span = groups.slice(Math.min(anchor, adjacent), Math.max(anchor, adjacent) + 1);
    if (adjacent < anchor) span.reverse();
    this.set(target.section, new Set(span.flat().map(row => itemFor(row.el).id)), rows);
    tree.go(next[Math.min(groups[index].indexOf(row), next.length - 1)]);
    return true;
  }

  extendFromFeed(root, rows) {
    const dossiers = rowsIn('open', rows);
    const index = dossiers.findIndex(row => row.key === this.pressed && itemFor(row.el).id === root);
    const next = dossiers[index + 1];
    if (index < 0 || !next) return false;
    this.keyboardAnchor = dossiers[index].key;
    this.set('open', new Set([root, itemFor(next.el).id]), rows);
    this.tree().go(next);
    return true;
  }

  range(target, key, anchor, rows) {
    // The same dossier can appear under two folds. A pressed tree row
    // keeps its own place when the fold draws a new element.
    const sectionRows = rowsIn(target.section, rows);
    const end = sectionRows.findIndex(row => row.key === key);
    const start = sectionRows.findIndex(row => row.key === anchor);
    if (start < 0 || end < 0) return this.set(target.section, new Set([target.id]), rows);
    const span = sectionRows.slice(Math.min(start, end), Math.max(start, end) + 1);
    if (end < start) span.reverse();
    this.set(target.section, new Set(span.map(row => itemFor(row.el).id)), rows);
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
      const item = itemFor(el);
      return item?.section === this.section && item.id === id;
    })?.el;
  }

  drop(ids) {
    const kept = new Set(this.ids);
    for (const id of ids) kept.delete(id);
    this.set(this.section, kept, this.tree().list());
  }

  clear(resetAnchor = false) {
    this.endSweep();
    if (resetAnchor) this.pressed = null;
    this.keyboardAnchor = null;
    if (!this.section) return false;
    const noun = LINK_NOUNS[this.section] ?? 'dossier';
    this.section = null;
    this.ids.clear();
    this.invalidate();
    this.host.removeAttribute('aria-multiselectable');
    for (const el of this.marked) el.removeAttribute('aria-selected');
    this.marked.clear();
    this.counter?.removeAttribute('data-dossier-selection-count');
    this.counter = null;
    this.paintPhone?.('');
    this.tree().say(noun[0].toUpperCase() + noun.slice(1) + ' selection cleared');
    return true;
  }

  sync(rows) {
    if (!this.ids.size) return;
    const sectionRows = rowsIn(this.section, rows).map(row => row.el);
    const present = new Set(sectionRows.map(el => itemFor(el).id));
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
      const selected = String(this.ids.has(itemFor(el).id));
      if (el.getAttribute('aria-selected') !== selected) el.setAttribute('aria-selected', selected);
    }
    const counter = this.host.querySelector(COUNTERS[this.section]) ??
      this.host.closest?.('.knowledge-materials')?.querySelector('.knowledge-resource-count');
    if (this.counter !== counter) {
      this.counter?.removeAttribute('data-dossier-selection-count');
      this.counter = counter;
    }
    const size = this.ids.size, limit = this.limit;
    const words = `${size} selected${size === limit ? ` · limit ${limit}` : ''}`;
    this.paintPhone?.(words);
    if (counter?.getAttribute('data-dossier-selection-count') !== words) {
      counter?.setAttribute('data-dossier-selection-count', words);
      const noun = LINK_NOUNS[this.section] ?? 'dossier';
      this.tree().say(`${size} ${noun}${size === 1 ? '' : 's'} selected${size === limit ? `. Limit ${limit} ${noun}s.` : ''}`);
    }
  }
}
