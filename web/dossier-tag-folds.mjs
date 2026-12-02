import { detailChildren } from './card-detail-dom.mjs';
import { tagMark } from './glyphs.mjs';

const element = (doc, tag, className) => Object.assign(doc.createElement(tag), { className });
const tagCursor = value => Array.isArray(value) && value.length === 2 && Number.isSafeInteger(value[0]) &&
  value[0] >= 0 && typeof value[1] === 'string' && Boolean(value[1]);
const validCount = row => row && typeof row.key === 'string' && row.key &&
  Number.isSafeInteger(row.count) && row.count >= 0 && row.count <= 100 && typeof row.count_more === 'boolean';
const tagRow = row => validCount(row) && row.count > 0 && typeof row.name === 'string' && row.name;
export const tagCount = row => row ? String(row.count) + (row.count_more ? '+' : '') : '';
export const noTagMatches = tag => `Nothing here tagged “${tag.name}”`;

export function confirmTagPage(page, { limit = 24, previous = null } = {}) {
  const next = page?.next_cursor, count = page?.next_count;
  if (!Array.isArray(page?.items) || page.items.length > limit || !page.items.every(tagRow) ||
      !Number.isSafeInteger(count) || count < 0 || count > 24 || (next === null) !== (count === 0) ||
      next !== null && (!tagCursor(next) || previous && JSON.stringify(next) === JSON.stringify(previous)) ||
      page.selected_count !== undefined && !validCount(page.selected_count))
    throw Error('Could not confirm the tag page.');
  return page;
}

export class DossierTagPanel {
  constructor({ doc, read, choose, picked, failed, afterRead }) {
    Object.assign(this, { doc, read, choose, picked, failed, afterRead });
    this.root = element(doc, 'div', 'tag-switches');
    this.controls = new Map();
    this.rows = [];
    this.epoch = 0;
    this.more = element(doc, 'button', 'things-more tag-switch-more');
    this.more.type = 'button'; this.more.textContent = 'More tags';
    this.more.onclick = () => this.next();
    this.paint();
  }
  get hasRows() { return Boolean(this.rows.length); }
  learn(page) {
    this.epoch++;
    const selected = this.picked();
    const rows = page?.items ?? [];
    const count = page?.selected_count;
    this.rows = selected && count?.key === selected.key && count.count > 0 && !rows.some(row => row.key === selected.key)
      ? [...rows, { ...selected, ...count }] : rows;
    this.cursor = page?.next_cursor ?? null;
    this.busy = false;
    this.paint();
  }
  async next() {
    if (this.busy || this.cursor === null) return;
    const epoch = this.epoch, cursor = this.cursor;
    this.busy = true; this.paint();
    try {
      const page = await this.read(cursor);
      await this.afterRead();
      if (epoch !== this.epoch || !this.root.isConnected) return;
      const keys = new Set(this.rows.map(row => row.key));
      this.rows = [...this.rows, ...page.items.filter(row => !keys.has(row.key))];
      this.cursor = page.next_cursor;
    } catch (error) {
      if (epoch === this.epoch) this.failed(error.message);
    } finally {
      if (epoch === this.epoch) { this.busy = false; this.paint(); }
    }
  }
  paint() {
    const active = this.doc.activeElement;
    const wasHere = this.root.contains(active);
    const desired = this.rows.map(row => {
      let control = this.controls.get(row.key);
      if (!control) {
        const button = element(this.doc, 'button', 'tag-switch'), name = element(this.doc, 'span', 'tag-switch-name');
        const count = element(this.doc, 'span', 'tag-switch-count');
        button.type = 'button'; button.dataset.tagKey = row.key;
        button.append(tagMark(this.doc, { 'aria-hidden': 'true' }), name, count);
        control = { button, name, count }; this.controls.set(row.key, control);
      }
      control.button.onclick = () => this.choose(this.picked()?.key === row.key ? null : { key: row.key, name: row.name });
      control.button.setAttribute('aria-pressed', String(this.picked()?.key === row.key));
      control.name.textContent = row.name; control.count.textContent = tagCount(row);
      return control.button;
    });
    const keys = new Set(this.rows.map(row => row.key));
    for (const key of this.controls.keys()) if (!keys.has(key)) this.controls.delete(key);
    this.more.hidden = this.cursor == null;
    this.more.disabled = Boolean(this.busy);
    if (!this.more.hidden) desired.push(this.more);
    detailChildren(this.root, desired);
    if (wasHere && !active.isConnected)
      (desired[0] ?? this.doc.querySelector('#things .rail-tag-clear:not([hidden])'))?.focus({ preventScroll: true });
  }
}

export function tagPanelRows(host, rows) {
  for (const el of host?.querySelectorAll(':scope > .tag-switch, :scope > .tag-switch-more:not([hidden])') ?? [])
    rows.push({ el, level: 1, set: host, key: 'tag:' + (el.dataset.tagKey ?? 'more'), parent: null });
}
