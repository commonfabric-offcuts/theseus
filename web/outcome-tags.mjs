import { readFailure } from './freshness.mjs';
import { arrange } from './topic-navigation.mjs';

export class OutcomeTags {
  constructor({ host, anchor, id = 'outcome-tags', read, open, current }) {
    Object.assign(this, { read, open, current });
    this.doc = host.ownerDocument;
    this.rows = new Map();
    this.items = new Map();
    this.pages = 1;
    this.version = 0;
    this.cursor = null;
    this.loading = false;
    this.morePending = false;
    this.refreshFailed = false;
    const section = this.section = this.doc.createElement('section');
    section.id = id;
    section.className = 'outcome-tags';
    section.setAttribute('aria-labelledby', id + '-heading');
    const header = this.doc.createElement('div');
    header.className = 'rail-heading';
    const heading = this.doc.createElement('h2');
    heading.id = id + '-heading';
    heading.textContent = 'Tags';
    header.append(heading);
    this.list = this.doc.createElement('ul');
    this.more = this.doc.createElement('button');
    this.more.type = 'button';
    this.more.className = 'outcome-tags-more';
    this.more.textContent = 'More tags';
    this.more.onclick = () => { void this.load(true); };
    this.status = this.doc.createElement('p');
    this.status.className = 'outcome-tags-status';
    this.status.setAttribute('role', 'status');
    this.status.hidden = true;
    section.append(header, this.list, this.more, this.status);
    section.hidden = true;
    host.insertBefore(section, anchor);
  }

  clear() {
    this.version++;
    this.loading = false;
    this.morePending = false;
    this.refreshFailed = false;
    this.more.removeAttribute('aria-disabled');
    this.pages = 1;
    this.paint(new Map(), null);
  }

  async load(more = false) {
    if (!this.current() || (more && (!this.cursor || this.loading))) return true;
    if (more) this.morePending = true;
    // After an incomplete refresh, the displayed list and cursor are both old.
    const append = more && !this.refreshFailed;
    const version = ++this.version;
    const current = () => this.version === version && this.current();
    const items = append ? new Map(this.items) : new Map();
    // A Live refresh replaces the cursor, while the reader's press is still owed.
    const pending = this.morePending;
    const wanted = append ? 1 : this.pages + Number(pending);
    let cursor = append ? this.cursor : null, pages = 0;
    let added = [];
    this.loading = true;
    this.more.setAttribute('aria-disabled', 'true');
    this.status.hidden = true;
    try {
      do {
        const page = await this.read(cursor, current);
        if (!current()) return true;
        if (pending && pages === wanted - 1) added = page.items;
        for (const tag of page.items) items.set(tag.key, tag);
        cursor = page.next_cursor;
        pages++;
      } while (cursor && pages < wanted);
      const firstAdded = this.doc.activeElement === this.more
        ? added.find(tag => !this.items.has(tag.key))?.key : null;
      this.pages = append ? this.pages + pages : pages;
      this.morePending = false;
      this.refreshFailed = false;
      this.paint(items, cursor);
      if (firstAdded) this.rows.get(firstAdded)?.button.focus();
      return true;
    } catch (error) {
      if (!current()) return true;
      if (readFailure(error).kind === 'forbidden') this.clear();
      else {
        if (!append) this.refreshFailed = true;
        if (pending) {
          this.morePending = false;
          this.status.textContent = 'Couldn’t load more tags. Try again.';
          this.status.hidden = false;
        }
      }
      return false;
    } finally {
      if (current()) {
        this.loading = false;
        this.more.removeAttribute('aria-disabled');
      }
    }
  }

  paint(items, cursor) {
    this.items = items;
    this.cursor = cursor;
    const nodes = [];
    for (const [key, tag] of items) {
      let row = this.rows.get(key);
      if (!row) {
        const li = this.doc.createElement('li'), button = this.doc.createElement('button');
        const name = this.doc.createElement('span'), count = this.doc.createElement('small');
        button.type = 'button';
        button.className = 'outcome-tag';
        button.append(name, count);
        li.append(button);
        button.onclick = () => { if (this.current()) this.open(this.items.get(key).name, button); };
        row = { li, button, name, count };
        this.rows.set(key, row);
      }
      row.name.textContent = tag.name;
      const count = tag.shown_count ?? tag.dossier_count;
      row.count.textContent = String(count);
      row.button.setAttribute('aria-label', `${tag.name}, ${count} ${count === 1 ? 'item' : 'items'}`);
      nodes.push(row.li);
    }
    for (const key of this.rows.keys()) if (!items.has(key)) this.rows.delete(key);
    arrange(this.list, nodes, this.doc.activeElement?.closest?.('li'));
    this.section.hidden = items.size === 0;
    this.more.hidden = !cursor;
  }
}
