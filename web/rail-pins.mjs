import { menuDoor } from './menu-door.mjs';
import { makeDossierListRow, paintDossierListRow } from './dossier-list-row.mjs';
import { glyph } from './glyphs.mjs';

const folded = 8;
const key = row => JSON.stringify([row.kind, row.id]);

// A dossier and its opening card have separate saved identities. The newest
// pin sets their shared position, while the dossier supplies marks and landing.
function railRows(pins) {
  const groups = new Map();
  for (const pin of [...pins].reverse().sort((a, b) => b.pinned_ms - a.pinned_ms)) {
    if (pin.moved || !['message', 'dossier'].includes(pin.kind) || !pin.root_id) continue;
    const id = pin.kind === 'dossier' ? pin.root_id : pin.id;
    const pair = groups.get(id) ?? { joined: [] };
    if (pin.kind === 'dossier' && pin.id !== pin.root_id) pair.joined.push(pin);
    else pair[pin.kind] ??= pin;
    groups.set(id, pair);
  }
  return [...groups.values()].map(({ dossier, message, joined }) => {
    // A join retains the old saved identities for a later split. Prefer
    // the root itself, then expose each remaining Unpin separately.
    const primary = dossier ?? joined.shift();
    return { pin: primary ?? message, opening: primary && message, joined };
  });
}

// Keep pins out of the current topic's queue, counts, ordering and swipe targets.
export class RailPins {
  constructor({ doc, current, open, menu, failed, changed }) {
    Object.assign(this, { doc, current, open, menu, failed, changed });
    this.rows = new Map();
    this.items = [];
    this.section = doc.createElement('section');
    this.section.className = 'rail-pins';
    this.section.hidden = true;
    this.section.tabIndex = -1;
    this.section.onkeydown = event => {
      if ((event.target === this.section || event.target === this.heading) && ['Enter', ' '].includes(event.key)) {
        event.preventDefault();
        event.stopPropagation();
      }
    };
    this.section.setAttribute('aria-label', 'Pinned');
    const label = this.heading = doc.createElement('h3');
    label.tabIndex = -1;
    label.onkeydown = event => {
      if (event.altKey || event.metaKey || event.ctrlKey || event.shiftKey || event.isComposing) return;
      const target = event.key === 'ArrowDown' ? this.list.querySelector('button') :
        event.key === 'ArrowUp' ? this.section.closest('.things-sec')?.querySelector('summary') : null;
      if (!target) return;
      event.preventDefault();
      event.stopPropagation();
      target.focus();
    };
    label.append(glyph('pin', doc, 14), 'Pinned');
    this.list = doc.createElement('ul');
    this.more = doc.createElement('button');
    this.more.type = 'button';
    this.more.tabIndex = -1;
    this.more.className = 'rail-pins-more quiet';
    this.more.dataset.railPin = 'more';
    this.more.onclick = () => {
      if (!this.current() || this.section.dataset.verifying || this.more.hidden) return;
      if (this.retry) return this.retry();
      this.expanded = !this.expanded;
      this.paint({ expanding: this.expanded });
    };
    this.section.append(label, this.list, this.more);
  }

  update(pins) {
    if (!this.current()) return;
    this.retry = null;
    this.items = railRows(pins);
    if (this.items.length <= folded) this.expanded = false;
    this.paint();
  }

  interrupted(retry) {
    if (!this.current()) return;
    this.items = [];
    this.retry = retry;
    this.paint();
  }

  clear() {
    this.retry = null;
    this.items = [];
    this.expanded = false;
    this.paint({ retiring: true });
  }

  // Use identities in the prior order, never a position in a changed list.
  focusOrder(active) {
    if (!this.section.contains(active)) return null;
    if (active === this.heading) return [];
    const id = active.dataset.railPin;
    if (!id) return null;
    const keys = [...this.rows.keys()];
    if (id === 'more') return [id, ...keys.reverse()];
    const at = keys.indexOf(id);
    return at < 0 ? null : [...keys.slice(at), ...keys.slice(0, at).reverse()];
  }

  nextHeading() {
    const dock = this.section.closest('.things-sec');
    for (let part = dock?.nextElementSibling; part; part = part.nextElementSibling) {
      if (part.hidden || !part.classList.contains('things-sec')) continue;
      const heading = part.querySelector('summary');
      if (heading?.getClientRects().length) return heading;
    }
    return dock?.querySelector('summary');
  }

  // Never keep unverified controls in the tree. Reserve their space so a
  // private change elsewhere cannot move the topic rows under the pointer.
  mask() {
    if (!this.rows.size) return;
    const active = this.doc.activeElement;
    const height = this.section.getBoundingClientRect?.().height;
    const listHeight = this.list.getBoundingClientRect?.().height;
    this.section.dataset.verifying = 'true';
    if (height) this.section.style.height = height + 'px';
    if (listHeight) this.list.style.height = listHeight + 'px';
    if (this.section.contains(active)) {
      this.resumePins = this.focusOrder(active);
      this.section.focus({ preventScroll: true });
    }
    this.items = [];
    this.rows.clear();
    this.more.remove();
    for (const item of this.list.children) {
      item.replaceChildren();
      item.setAttribute('aria-hidden', 'true');
    }
    this.changed();
  }

  paint({ expanding = false, retiring = false } = {}) {
    const total = this.items.length, items = this.expanded ? this.items : this.items.slice(0, folded);
    const previous = this.doc.activeElement, next = new Map();
    const resume = !retiring && (previous === this.section ? this.resumePins : this.focusOrder(previous));
    if (this.section.dataset.verifying) {
      delete this.section.dataset.verifying;
      this.resumePins = null;
      this.section.style.height = this.list.style.height = '';
      this.list.replaceChildren();
      this.section.append(this.more);
    }
    for (const { pin: row, opening, joined } of items) {
      const id = key(row), message = row.kind === 'message';
      let entry = this.rows.get(id);
      if (!entry) {
        entry = makeDossierListRow(this.doc, 'button', { folder: !message });
        entry.item = this.doc.createElement('li');
        entry.button.type = 'button';
        entry.button.tabIndex = -1;
        entry.button.dataset.railPin = id;
        const current = () => this.rows.get(id) === entry && this.current();
        entry.button.onclick = () => {
          if (current()) return Promise.resolve(this.open(entry.row, entry.button)).catch(this.failed);
        };
        menuDoor(entry.button, () => entry.button, (anchor, at) => {
          if (!current()) return;
          const { row, opening, joined } = entry;
          this.menu(row, anchor, at, { opening, joined, open: entry.button.onclick, current: () =>
            current() && entry.row.root_id === row.root_id && entry.opening?.id === opening?.id &&
            entry.row.joined_title === row.joined_title && joined.length === entry.joined.length &&
            joined.every((pin, i) => pin.id === entry.joined[i].id && pin.joined_title === entry.joined[i].joined_title) });
        }, { clearSecondarySelection: true });
        entry.item.append(entry.button);
      }
      entry.row = row;
      entry.opening = opening;
      entry.joined = joined;
      paintDossierListRow(entry, {
        title: row.author_name + ' · ' + row.title,
        unread: row.unread, waits: row.waits, wait_counts: row.wait_counts,
      }, false, { singleDossier: true });
      const before = this.list.children[next.size];
      if (before !== entry.item) this.list.insertBefore(entry.item, before ?? null);
      next.set(id, entry);
    }
    for (const [id, entry] of this.rows) if (!next.has(id)) entry.item.remove();
    this.rows = next;
    this.section.hidden = !total && !this.retry;
    this.more.hidden = total <= folded && !this.retry;
    this.more.textContent = this.retry ? 'Pinned rows did not load. Try again.' :
      this.expanded ? 'Show fewer' : 'Show all ' + total;
    this.more.setAttribute('aria-expanded', String(Boolean(this.expanded)));
    if (expanding && previous === this.more && items.length > folded) {
      this.list.children[folded].querySelector('button').focus();
    } else if (resume && (this.doc.activeElement === previous || this.doc.activeElement === this.doc.body)) {
      // Prefer the original destination, then a verified neighbor. Leave a
      // keyboard path even when none of the previous pins remain.
      const id = resume.find(id => id === 'more' ? !this.more.hidden : next.has(id));
      const target = id === 'more' ? this.more : next.get(id)?.button ??
        (this.retry ? this.more : total ? this.heading : this.nextHeading());
      if (target && target !== this.doc.activeElement) target.focus({ preventScroll: id === resume[0] });
    }
    this.changed();
  }
}
