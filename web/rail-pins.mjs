import { afterPaint } from './after-paint.mjs';
import { makeDossierListRow, paintDossierListRow } from './dossier-list-row.mjs';
import { readFailure } from './freshness.mjs';
import { glyph } from './glyphs.mjs';

const folded = 8;
const key = row => JSON.stringify([row.topic_id, row.kind, row.id]);

function valid(row) {
  return [row?.id, row?.root_id, row?.topic_id, row?.title, row?.topic_title].every(value => typeof value === 'string') &&
    (row.kind === 'message' ? typeof row.author_name === 'string' :
      row.kind === 'dossier' && Number.isSafeInteger(row.unread) && row.unread >= 0 && typeof row.waits === 'boolean');
}

// Keep pins out of the current topic's queue, counts, ordering and swipe targets.
export class RailPins {
  constructor({ doc, read, current, visible, open, failed, changed }) {
    Object.assign(this, { doc, read, current, visible, open, failed, changed });
    this.rows = new Map();
    this.dirty = true;
    this.section = doc.createElement('section');
    this.section.className = 'rail-pins';
    this.section.hidden = true;
    this.section.setAttribute('aria-label', 'Pinned');
    const label = doc.createElement('h3');
    label.append(glyph('pin', doc, 14), 'Pinned');
    this.list = doc.createElement('ul');
    this.more = doc.createElement('button');
    this.more.type = 'button';
    this.more.tabIndex = -1;
    this.more.className = 'rail-pins-more quiet';
    this.more.dataset.railPin = 'more';
    this.more.onclick = () => {
      if (!this.current() || this.loading) return;
      const expanding = !this.error && !this.expanded;
      if (!this.error) this.expanded = expanding;
      return this.load({ expanding });
    };
    this.section.append(label, this.list, this.more);
  }

  clear({ keepExpansion = false } = {}) {
    this.cancel?.();
    this.cancel = this.request = null;
    this.dirty = false;
    if (!keepExpansion) this.expanded = false;
    this.paint([], 0);
  }

  invalidate(lost = false) {
    // Revalidate access before showing any pins, preserving only the reader's display choice.
    if (lost) this.clear({ keepExpansion: true });
    this.dirty = true;
    this.shown();
  }

  shown() {
    if (!this.dirty || this.cancel || this.loading) return;
    this.cancel = afterPaint(this.doc.defaultView, () => {
      this.cancel = null;
      if (this.dirty && this.current() && this.visible()) return () => { void this.load(); };
    });
  }

  async load({ expanding = false } = {}) {
    if (!this.current() || this.loading) return;
    const request = this.request = {};
    const still = () => this.request === request && this.current();
    this.loading = true;
    this.dirty = false;
    this.section.setAttribute('aria-busy', 'true');
    const limit = this.expanded ? 100 : folded;
    let cursor, retry = true, total;
    const items = [];
    try {
      for (;;) {
        let page;
        try { page = await this.read({ limit, ...(cursor && { cursor }) }, still); }
        catch (error) {
          if (!still()) return;
          if (!cursor || !retry || readFailure(error).code !== 'INVALID_ARGUMENT') throw error;
          // A pin disappeared or changed during expansion. Discard every old page.
          retry = false;
          items.length = 0;
          cursor = total = undefined;
          this.paint([], 0);
          continue;
        }
        if (!still()) return;
        total ??= page.total;
        if (!Number.isSafeInteger(total) || total < 0 || page.total !== total ||
            !Array.isArray(page.items) || page.items.length > limit || !page.items.every(valid) ||
            items.length + page.items.length > total || (page.next_cursor !== null &&
              (!page.items.length || !Array.isArray(page.next_cursor) || page.next_cursor[1] !== items.length + page.items.length)))
          throw Error('Pinned rows could not be confirmed.');
        items.push(...page.items);
        cursor = page.next_cursor;
        if (!this.expanded || !cursor) break;
      }
      if (items.length !== (this.expanded ? total : Math.min(folded, total)))
        throw Error('Pinned rows are incomplete.');
    } catch (error) {
      if (still()) this.paint([], 0, { error: !['authority', 'forbidden', 'resync'].includes(readFailure(error).kind) });
      return;
    } finally {
      this.section.removeAttribute('aria-busy');
      this.loading = false;
      if (this.dirty) this.shown();
    }
    this.paint(items, total, { expanding });
  }

  paint(items, total, { error = false, expanding = false } = {}) {
    const previous = this.doc.activeElement, next = new Map();
    for (const row of items) {
      const id = key(row), message = row.kind === 'message';
      let entry = this.rows.get(id);
      if (!entry) {
        entry = makeDossierListRow(this.doc, 'button', { folder: !message });
        entry.item = this.doc.createElement('li');
        entry.button.type = 'button';
        entry.button.tabIndex = -1;
        entry.button.dataset.railPin = id;
        entry.button.onclick = () => {
          if (this.rows.get(id) !== entry || !this.current()) return;
          return Promise.resolve(this.open(entry.row, entry.button)).catch(this.failed);
        };
        entry.item.append(entry.button);
      }
      entry.row = row;
      paintDossierListRow(entry, {
        title: message ? row.author_name + ' · ' + row.title : row.title,
        stage: row.topic_title, unread: row.unread, waits: row.waits, wait_counts: row.wait_counts,
      }, false, { singleDossier: true });
      const before = this.list.children[next.size];
      if (before !== entry.item) this.list.insertBefore(entry.item, before ?? null);
      next.set(id, entry);
    }
    for (const [id, entry] of this.rows) if (!next.has(id)) entry.item.remove();
    this.rows = next;
    this.error = error;
    this.section.hidden = !total && !error;
    this.more.hidden = total <= folded && !error;
    this.more.textContent = error ? 'Pinned rows did not load. Try again.' : this.expanded ? 'Show fewer' : 'Show all ' + total;
    this.more.setAttribute('aria-expanded', String(Boolean(this.expanded)));
    if (expanding && previous === this.more && items.length > folded)
      this.list.children[folded].querySelector('button').focus();
    else if (previous?.isConnected && this.list.contains(previous) && previous !== this.doc.activeElement)
      previous.focus({ preventScroll: true });
    this.changed();
  }
}
