import { detailChildren, detailText } from './card-detail-dom.mjs';
import { tagMark } from './glyphs.mjs';

const element = (doc, tag, className) => Object.assign(doc.createElement(tag), { className });
const text = value => typeof value === 'string';
const tagCursor = value => Array.isArray(value) && value.length === 2 && Number.isSafeInteger(value[0]) &&
  value[0] >= 0 && text(value[1]) && Boolean(value[1]);
const tagRow = row => row && text(row.key) && row.key && text(row.name) && row.name &&
  Number.isSafeInteger(row.count) && row.count >= 1 && row.count <= 100 && typeof row.count_more === 'boolean';

export function confirmTagPage(page, { limit = 24, previous = null } = {}) {
  const next = page?.next_cursor, count = page?.next_count;
  if (!Array.isArray(page?.items) || page.items.length > limit || !page.items.every(tagRow) ||
      !Number.isSafeInteger(count) || count < 0 || count > 24 || (next === null) !== (count === 0) ||
      next !== null && (!tagCursor(next) || previous && JSON.stringify(next) === JSON.stringify(previous)))
    throw Error('Could not confirm the tag page.');
  return page;
}

// Keep a focused control by identity. If its row is gone, walk forward and
// then backward through the old neighbors before falling back to Clear tag.
function reconcileRows(host, desired, fallback = null) {
  const active = host.ownerDocument.activeElement;
  const previous = [...host.children];
  const at = previous.findIndex(row => row.contains(active));
  detailChildren(host, desired);
  if (at < 0 || (active.isConnected && active === host.ownerDocument.activeElement)) return;
  const remains = new Set(desired);
  const target = remains.has(previous[at]) ? active : (
    previous.slice(at + 1).find(row => remains.has(row)) ??
    previous.slice(0, at).findLast(row => remains.has(row)) ??
    desired[Math.min(at, desired.length - 1)]);
  (target ?? fallback)?.focus({ preventScroll: true });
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
    this.more.onclick = () => this.retry ? this.retry() : this.next();
    this.paint();
  }

  get hasRows() { return Boolean(this.retry || this.rows.length || this.pageKnown && this.picked()); }

  // Look up the selected total without advancing More tags or opening a fold.
  // The topic tag count includes resource assignments as well as dossiers.
  async summary(tag, current) {
    const first = await this.read(null);
    let page = first, selected;
    if (tag) {
      const seen = new Set();
      while (current()) {
        selected = page.items.find(row => row.key === tag.key);
        if (selected || !page.next_cursor) break;
        const key = JSON.stringify(page.next_cursor);
        if (seen.has(key)) throw Error('Could not confirm the tag page.');
        seen.add(key);
        page = await this.read(page.next_cursor);
      }
      selected ??= { key: tag.key, count: 0, count_more: false };
    }
    const head = { ...first, selected_count: selected };
    if (first.items.length <= 6) return head;
    const last = first.items[5];
    return { ...head, items: first.items.slice(0, 6), next_cursor: [last.last_used, last.key],
      next_count: Math.min(24, first.items.length - 6 + first.next_count) };
  }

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
    detailText(this.more, this.retry ? 'Retry' : 'More tags');
    if (this.retry) this.more.setAttribute('aria-label', 'Retry loading tags and dossier counts');
    else this.more.removeAttribute('aria-label');
    this.more.hidden = !this.retry && this.cursor === null;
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
