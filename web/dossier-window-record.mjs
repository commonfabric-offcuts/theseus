import { dossierExchangeRows } from './dossier-exchange-rows.mjs';
import { animateRecordFolds, captureRecordFolds, recordFoldAnchor, recordToggle } from './fold-motion.mjs';
import { holdInteraction, interactionTarget } from './interaction-anchor.mjs';
import { foldReadOnArrival, staysForReader } from './stack-order.mjs';

function placeRows(host, rows, fixed) {
  const movable = fixed ? rows.filter(row => !fixed.has(row)) : rows;
  const staying = new Set(movable);
  let next = host.firstElementChild;
  for (const row of movable) {
    // Rows staying in place or moving away should not displace a focused survivor.
    while (next && !staying.has(next)) next = next.nextElementSibling;
    if (row !== next) host.insertBefore(row, next);
    next = row.nextElementSibling;
  }
}

// Older live cards may predate the reply that names a second exchange.
// Use their labels and reply links when the page lacks a group summary.
function windowExchangeItems(items, folded) {
  const labelOf = label => label.trim().replace(/\s+/g, ' ').toLowerCase();
  const groups = new Map(), answers = new Map(), members = new Map();
  const ordered = [...items].sort((left, right) => left.seq - right.seq);
  for (const item of ordered) {
    const summary = item.dossier_exchange;
    const label = summary?.labelled ? summary.label : item.exchange;
    if (!label) continue;
    const id = 'exchange:' + labelOf(label);
    const group = groups.get(id) ?? { id, label, labelled: true, first_seq: item.seq };
    groups.set(id, group);
    members.set(item.id, group);
    if (item.exchange && !answers.has(item.reply_to)) answers.set(item.reply_to, group);
  }
  const rows = [];
  for (const item of ordered) {
    const group = members.get(item.id) ?? (item.author_kind === 'human' ? answers.get(item.id) : null)
      ?? members.get(item.reply_to);
    if (group) members.set(item.id, group);
    if (folded.has(item.id)) rows.push(group ? { ...item, dossier_exchange: group } : item);
  }
  return rows;
}

export class DossierWindowRecord {
  constructor({ id, body, stream, heading, viewer, unread, writing, current, reading, history, earlier = () => false }) {
    Object.assign(this, { id, body, stream, viewer, unread, writing, current, reading, history, earlier });
    this.doc = body.ownerDocument;
    this.ids = new Set();
    this.groups = new Map();
    this.gesture = 0;
    this.toggle = recordToggle(this.doc);
    this.toggle.classList.add('cover-window-record-toggle');
    this.record = this.doc.createElement('div');
    this.record.className = 'cover-window-record';
    this.record.id = 'cover-window-record-' + id;
    if (history) this.record.append(history);
    this.toggle.hidden = this.record.hidden = true;
    this.toggle.setAttribute('aria-controls', this.record.id);
    this.toggle.onclick = () => this.show(this.record.hidden);
    body.insertBefore(this.toggle, heading);
    body.insertBefore(this.record, heading);

    const interrupt = () => {
      this.gesture++;
      this.finish?.();
    };
    for (const kind of ['pointerdown', 'wheel', 'touchstart']) body.addEventListener(kind, interrupt, { passive: true });
    body.addEventListener('focusout', () => this.settleGrouping());
    body.addEventListener('keydown', event => {
      if (!event.target.closest?.('input, textarea, select, [contenteditable]') &&
          ['ArrowDown', 'ArrowUp', 'PageDown', 'PageUp', 'Home', 'End', ' '].includes(event.key)) interrupt();
    });
  }

  settleGrouping() {
    if (!this.groupingPending || this.groupingQueued || this.record.hidden) return;
    this.groupingQueued = true;
    this.doc.defaultView.requestAnimationFrame(() => {
      this.groupingQueued = false;
      if (!this.groupingPending || this.record.hidden || !this.current()) return;
      this.paint(this.rows);
      this.reading();
    });
  }

  snapshot(cards, anchorsOnly = false) {
    const candidates = [...this.body.querySelectorAll('[data-floating-entry], .dossier-cover, .stack-record-toggle')]
      .filter(node => !node.closest('[hidden], .record-fold-space'));
    return captureRecordFolds(this.body, cards, candidates, new Set([this.id]), {
      scroller: this.body, rootOf: () => this.id, motion: !anchorsOnly,
    });
  }

  adjust(node, top) {
    const delta = node.getBoundingClientRect().top - top;
    if (Math.abs(delta) >= .5) this.body.scrollTop += delta;
  }

  show(open) {
    if (open === !this.record.hidden || this.toggle.hidden) return;
    this.finish?.();
    const cards = [...this.stream.querySelectorAll('[data-floating-entry]')];
    const before = this.snapshot(cards, true);
    this.record.hidden = !open;
    if (!open) this.paint(this.rows);
    this.toggle.setAttribute('aria-expanded', String(open));
    const anchor = before && recordFoldAnchor(before);
    if (anchor) this.adjust(anchor.node, anchor.top);
    this.reading();
  }

  keepsAddressed(item) {
    // Only incoming messages naming the reader change the window's selection.
    return item.author_id !== this.viewer && staysForReader(item, this.viewer);
  }

  paint(rows, arrivals) {
    this.rows = rows;
    const cards = rows.filter(({ entry }) => entry.hasAttribute('data-floating-entry'));
    const entries = new Map(cards.map(({ item, entry }) => [item.id, entry]));
    const selection = this.doc.getSelection?.();
    const ranges = selection && !selection.isCollapsed
      ? Array.from({ length: selection.rangeCount }, (_, index) => selection.getRangeAt(index)) : [];
    const interaction = interactionTarget(this.body);
    const inUse = item => {
      const entry = entries.get(item.id);
      return this.writing(item.id) || entry.contains(this.doc.activeElement) ||
        Boolean(interaction && entry.contains(interaction.node)) ||
        ranges.some(range => range.intersectsNode(entry));
    };
    const held = item => item.yours?.note === true || item.acts?.starred === true || inUse(item);
    const prior = this.ids;
    const items = cards.map(({ item }) => item);
    const [head, ...replies] = items;
    const next = head && arrivals && foldReadOnArrival({ head, replies }, arrivals, {
      viewer: this.viewer, unread: item => arrivals.has(item.id) || this.unread(item), inUse: held,
    });
    this.ids = new Set(items.filter(item => {
      if (!this.record.hidden && prior.has(item.id) && held(item)) return true;
      // Apply to the initial read set, loaded history and every arrival.
      if (this.keepsAddressed(item)) return false;
      return (this.earlier(item) || (next ?? prior).has(item.id) && !this.unread(item)) && !held(item);
    }).map(item => item.id));
    const folding = new Set([...this.ids].filter(id => !prior.has(id)));
    if (folding.size) this.finish?.();
    const open = !this.record.hidden;
    const restore = holdInteraction(this.body, interaction);
    const before = !restore && (folding.size || (open && (next || this.groupingPending)))
      ? this.snapshot(cards.map(({ entry }) => entry), open) : null;
    placeRows(this.stream, rows.filter(({ item }) => !this.ids.has(item.id)).map(({ entry }) => entry));
    this.paintRecord(this.ids.size ? windowExchangeItems(items, this.ids) : [], entries, inUse);
    restore?.();
    if (!before) return;
    if (open) {
      const anchor = recordFoldAnchor(before);
      if (anchor) this.adjust(anchor.node, anchor.top);
      return;
    }
    const gesture = this.gesture;
    this.finish = animateRecordFolds(before, folding, (node, top) => this.adjust(node, top),
      this.current, () => this.gesture !== gesture, () => {
        this.finish = null;
        this.reading();
      });
  }

  paintRecord(items, entries, inUse) {
    const grouped = dossierExchangeRows(items, this.exchangeView, 1);
    this.exchangeView = grouped?.view;
    // Keep an active card and its section in the DOM where the reader used
    // them. Moving either into the intended order can blur a live editor.
    const fixed = new Set();
    for (const item of items) {
      const entry = entries.get(item.id);
      if (this.record.hidden || !this.record.contains(entry) || !inUse(item)) continue;
      fixed.add(entry);
      if (entry.parentElement !== this.record) fixed.add(entry.parentElement);
    }
    this.groupingPending = false;
    const belongs = (entry, host) => {
      if (!fixed.has(entry) || entry.parentElement === host) return true;
      this.groupingPending = true;
      return false;
    };
    const groups = new Map(), rows = this.history ? [this.history] : [];
    for (const row of grouped?.rows ?? items.map(item => ({ item }))) {
      if (row.item) {
        const entry = entries.get(row.item.id);
        if (belongs(entry, this.record)) rows.push(entry);
        continue;
      }
      let group = this.groups.get(row.id);
      const members = row.items.map(item => entries.get(item.id)).filter(entry => belongs(entry, group));
      if (!members.length) continue;
      if (!group) {
        group = this.doc.createElement('section');
        group.className = 'cover-window-record-exchange';
        group.append(this.doc.createElement('h4'));
      }
      const title = group.firstElementChild;
      if (title.textContent !== row.summary.label) title.textContent = row.summary.label;
      placeRows(group, [title, ...members], fixed);
      groups.set(row.id, group);
      rows.push(group);
    }
    placeRows(this.record, rows, fixed);
    for (const [id, group] of this.groups) {
      if (groups.has(id)) continue;
      if (fixed.has(group)) groups.set(id, group);
      else group.remove();
    }
    this.groups = groups;
    const count = items.length, words = count ? `Record · ${count}` : 'Record';
    this.toggle.hidden = !count && (!this.history || this.history.hidden);
    if (this.toggle.hidden) this.record.hidden = true;
    if (this.toggle.firstElementChild.textContent !== words) this.toggle.firstElementChild.textContent = words;
    this.toggle.setAttribute('aria-label', words);
    this.toggle.setAttribute('aria-expanded', String(!this.record.hidden));
  }
}
