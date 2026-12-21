// The strip is a view of the existing outline. It never owns a second set of
// reads or writes to the remembered multi-outcome disclosure choices.
import { arrange } from './topic-navigation.mjs';

const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
const letters = word => Array.from(graphemes.segment(word), part => part.segment);

export function monograms(items) {
  const groups = new Map(), result = new Map();
  for (const { id, title } of items) {
    const words = title.trim().toUpperCase().split(/\s+/).map(letters);
    const initials = words.slice(0, 2).map(word => word[0]).join('') || '?';
    result.set(id, initials);
    if (!groups.has(initials)) groups.set(initials, []);
    groups.get(initials).push({ id, rest: [...words.slice(2).flat(), ...words.slice(0, 2).flatMap(word => word.slice(1))] });
  }
  // Prefer a third word, then the first differing letter. Even identical
  // names without a colour get distinct, stable marks in outcome order.
  const used = new Set(groups.keys());
  for (const [initials, group] of groups) {
    if (group.length === 1) continue;
    const first = group.reduce((longest, { rest }) => rest.length > longest.length ? rest : longest, []);
    const index = first.findIndex((ch, i) => group.some(other => other.rest[i] !== ch));
    for (const { id, rest } of group) {
      let ch = rest[index];
      for (let code = 65; !ch || used.has(initials + ch); code++) ch = String.fromCodePoint(code);
      used.add(initials + ch);
      result.set(id, initials + ch);
    }
  }
  return result;
}

function reveal(port, row) {
  const box = port.getBoundingClientRect(), target = row.getBoundingClientRect();
  if (target.top < box.top) port.scrollTop += target.top - box.top;
  else if (target.bottom > box.bottom) port.scrollTop += target.bottom - box.bottom;
}

export class SoftMonograms {
  constructor(outline, { restoreSelection = false } = {}) {
    this.outline = outline;
    const { doc, host, list } = outline;
    this.rail = host.closest('.rail');
    this.tiles = new Map();
    this.chosen = new Set();
    const { instance_id, actor } = outline.bootstrap ?? {};
    this.key = 'aim-next.monograms.' + JSON.stringify([instance_id, actor]);
    try {
      const saved = JSON.parse(outline.storage?.getItem(this.key) ?? 'null');
      if (Array.isArray(saved)) this.chosen = new Set(saved.filter(id => typeof id === 'string'));
    } catch { /* Device preferences are optional. */ }
    this.scrolls = new Map();
    this.strip = doc.createElement('div');
    this.strip.className = 'ol-strip';
    this.strip.setAttribute('role', 'group');
    this.strip.setAttribute('aria-label', 'Show outcomes');
    this.tip = doc.createElement('div');
    this.tip.className = 'ol-strip-tip';
    this.tip.hidden = true;
    this.tip.setAttribute('aria-hidden', 'true');
    list.before(this.strip);
    host.append(this.tip);
    this.strip.onkeydown = event => {
      if (event.key === 'Escape') this.hideTip();
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey ||
          !['ArrowDown', 'ArrowUp'].includes(event.key)) return;
      event.preventDefault();
      event.stopPropagation();
      const next = event.key === 'ArrowDown' ? event.target.nextElementSibling : event.target.previousElementSibling;
      if (next && (next !== this.plus || next.getClientRects().length)) {
        if (this.strip.clientHeight) reveal(this.strip, next);
        // Before the row sticks, the strip may extend below the drawer.
        if (outline.forYou && this.rail.classList.contains('open')) next.scrollIntoView({ block: 'nearest' });
        next.focus({ preventScroll: true });
      }
    };
    this.reposition = () => { if (this.tipped) this.showTip(this.tipped); };
    this.strip.onscroll = this.reposition;
    this.fade = ({ target }) => {
      if (this.open.size > 1 || !target.classList?.contains('ol-topics') || !target.clientHeight) return;
      target.toggleAttribute('data-scrolled', target.scrollTop > 0);
      // A phone can close the drawer before the next page arrives. At
      // that point the hidden tree no longer has measurable geometry.
      if (target === outline.outcomes.get(this.id)?.topics) this.scrolls.set(this.id, target.scrollTop);
    };
    list.addEventListener('scroll', this.fade, true);
    this.rail.addEventListener('scroll', this.reposition);
    // The brand and notices are replaced during in-place moves. Reconnect
    // to the current top block each time the shell hands over a new page.
    this.sizes = new doc.defaultView.ResizeObserver(() => this.fit());
    this.arrive();
    // A reload keeps the exact choice, even if the reader is looking
    // at a different tree from the topic in the main pane.
    if (this.chosen.size && restoreSelection) this.destination = null;
  }
  arrive() {
    const { here, host, list } = this.outline;
    this.destination = here;
    this.cancelHold();
    this.hideTip();
    this.sizes.disconnect();
    this.sizes.observe(this.rail);
    for (const child of [...this.rail.children, ...host.children]) {
      if (child === this.strip) break;
      if (child !== host) this.sizes.observe(child);
    }
    this.sizes.observe(list);
    this.revealTile = true;
  }
  dispose() {
    this.cancelHold();
    this.outline.list.removeAttribute('data-stacked');
    this.sizes.disconnect();
    this.rail.removeEventListener('scroll', this.reposition);
    this.outline.list.removeEventListener('scroll', this.fade, true);
    for (const { topics } of this.outline.outcomes.values()) topics.removeAttribute('data-scrolled');
    this.strip.remove();
    this.tip.remove();
    this.outline.host.removeAttribute('data-single');
    this.outline.host.style.removeProperty('--ol-top');
  }
  fit() {
    const { host } = this.outline;
    if (!this.strip.clientHeight) return;
    const top = this.strip.getBoundingClientRect().top - this.rail.getBoundingClientRect().top + this.rail.scrollTop;
    host.style.setProperty('--ol-top', Math.round(top) + 'px');
    this.measured = true;
    this.revealTile = true;
    this.restore();
    this.reposition();
  }
  restore() {
    if (!this.restoreTree && !this.revealTile) return;
    const tile = this.tiles.get(this.id), outcome = this.outline.outcomes.get(this.id);
    const stacked = this.open.size > 1, port = stacked ? this.outline.list : outcome?.topics;
    if (!tile || !port?.clientHeight) return;
    if (this.revealTile) {
      reveal(this.strip, tile);
      this.revealTile = false;
    }
    if (!this.restoreTree) return;
    if (!stacked && this.scrolls.has(this.id)) port.scrollTop = this.scrolls.get(this.id);
    else if (this.id === this.outline.here && this.outline.handles?.route?.kind === 'topic') {
      // Wait for the first ResizeObserver measurement. The fallback
      // header height can leave the current row cut off on a phone.
      if (!this.measured) return;
      const current = outcome.topics.querySelector('a[aria-current=page], .ol-folder-name[data-current-topic]');
      if (!current?.getClientRects().length) return;
      reveal(port, current);
    } else if (stacked) reveal(port, outcome.name);
    this.restoreTree = false;
  }
  save() {
    try { this.outline.storage?.setItem(this.key, JSON.stringify([...this.chosen])); }
    catch { /* Keep the choice in this page if device storage is blocked. */ }
  }
  prepare(items) {
    // The filtered list or a restored snapshot can omit an open outcome.
    // Only intersect for display. Never replace the saved set with a filter.
    this.order = items.map(item => item.id);
    const arrived = this.order.includes(this.destination);
    if (arrived) {
      this.id = this.destination;
      if (!this.chosen.has(this.id)) {
        this.chosen.add(this.id);
        this.save();
      }
    }
    if (arrived || !this.outline.restored || this.outline.listRead) this.destination = null;
    const next = new Set(this.order.filter(id => this.chosen.has(id)));
    if (!next.size && this.order.length) next.add(this.order[0]);
    if (next.size && !next.has(this.id)) this.id = next.values().next().value;
    if (this.id !== this.previous || this.open?.size !== next.size || arrived) {
      const old = this.outline.outcomes.get(this.previous)?.topics;
      if (this.open?.size === 1 && old?.clientHeight) this.scrolls.set(this.previous, old.scrollTop);
      this.previous = this.id;
      this.revealTile = this.restoreTree = true;
    }
    this.open = next;
    // Let the ordinary empty state take the whole width. The group keeps
    // its anchor, per-tree scrolls and selection until New has rows again.
    this.strip.hidden = !next.size;
    this.outline.host.toggleAttribute('data-single', next.size > 0);
    this.outline.list.toggleAttribute('data-stacked', next.size > 1);
  }
  select(id, mode) {
    if (!this.order.includes(id)) return false;
    const closing = mode === 'toggle' && this.open.has(id);
    if (closing && this.open.size === 1) return false;
    this.destination = null;
    // Keep the last press as the range anchor even when it closed a tree.
    const from = this.order.indexOf(this.anchor ?? this.id), to = this.order.indexOf(id);
    this.anchor = id;
    if (mode === 'only') this.chosen.clear();
    else for (const visible of this.open) this.chosen.add(visible);
    if (closing) this.chosen.delete(id);
    else {
      if (mode === 'range' && from >= 0) {
        for (const other of this.order.slice(Math.min(from, to), Math.max(from, to) + 1)) this.chosen.add(other);
      }
      this.chosen.add(id);
      this.id = id;
    }
    this.save();
    return true;
  }
  cancelHold() {
    clearTimeout(this.hold);
    this.hold = null;
    if (this.holdButton) this.holdButton.onpointermove = null;
    this.holdButton = null;
  }
  bind(button, id) {
    const { doc, outcomes } = this.outline;
    const press = mode => {
      if (!this.outline.handles || !outcomes.has(id) || this.tiles.get(id) !== button) return;
      if (doc.activeElement !== button) button.focus({ preventScroll: true });
      this.outline.pressMonogram(id, mode);
    };
    let held = false;
    button.onpointerdown = event => {
      held = false;
      this.cancelHold();
      if (event.pointerType !== 'touch' || !event.isPrimary) return;
      const { clientX, clientY } = event;
      this.holdButton = button;
      button.onpointermove = move => {
        if (Math.hypot(move.clientX - clientX, move.clientY - clientY) > 10) this.cancelHold();
      };
      this.hold = setTimeout(() => {
        this.cancelHold();
        held = true;
        press('toggle');
        this.hideTip();
      }, 500);
    };
    button.onpointerup = button.onpointercancel = () => this.cancelHold();
    button.oncontextmenu = event => { if (held || this.hold) event.preventDefault(); };
    button.onclick = event => {
      if (held && event?.detail) { held = false; return; }
      press(event?.metaKey ? 'toggle' : event?.shiftKey ? 'range' : 'only');
      if (event?.detail && !doc.defaultView.matchMedia('(hover: hover)').matches) this.hideTip();
    };
    button.onkeydown = event => {
      if (event.altKey || event.ctrlKey || event.shiftKey ||
          !(event.key === ' ' || event.metaKey && event.key === 'Enter')) return;
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) press('toggle');
    };
    button.onmouseenter = () => {
      if (doc.defaultView.matchMedia('(hover: hover)').matches) this.showTip(button);
    };
    button.onfocus = () => this.showTip(button);
    button.onmouseleave = button.onblur = () => { if (this.tipped === button) this.hideTip(); };
  }
  paint(items) {
    const { doc, outcomes } = this.outline;
    const names = JSON.stringify(items.map(({ id, title }) => [id, title]));
    if (names !== this.names) {
      this.labels = monograms(items);
      this.names = names;
      this.revealTile = true;
    }
    const labels = this.labels;
    const buttons = items.map(({ id }) => {
      const outcome = outcomes.get(id);
      let button = this.tiles.get(id);
      if (!button) {
        button = doc.createElement('button');
        button.type = 'button';
        button.className = 'ol-tile';
        button.setAttribute('aria-controls', outcome.topics.id);
        const face = doc.createElement('span');
        face.setAttribute('aria-hidden', 'true');
        button.append(face);
        this.bind(button, id);
        this.tiles.set(id, button);
      }
      const text = labels.get(id);
      if (button.firstChild.textContent !== text) {
        button.firstChild.textContent = text;
        button.toggleAttribute('data-three', letters(text).length > 2);
      }
      const color = outcome.li.dataset.color;
      if (color) button.dataset.color = color;
      else delete button.dataset.color;
      button.setAttribute('aria-pressed', String(this.open.has(id)));
      return button;
    });
    for (const [id, button] of this.tiles) if (!labels.has(id)) {
      if (this.tipped === button) this.hideTip();
      if (this.holdButton === button) this.cancelHold();
      this.tiles.delete(id);
    }
    // The last control is a shortcut to the outline's own title field.
    // It has no outcome ID, selection state or place in the saved order.
    if (this.outline.forYou) {
      if (!this.plus) {
        const plus = this.plus = doc.createElement('button');
        plus.type = 'button';
        plus.className = 'ol-tile ol-plus';
        plus.setAttribute('aria-label', 'New outcome');
        const face = doc.createElement('span');
        face.textContent = '+';
        plus.append(face);
        plus.onclick = () => {
          const { newOutcome, outcomeNameLine } = this.outline;
          if (!outcomeNameLine.root.isConnected) newOutcome.click();
          else outcomeNameLine.focus();
          outcomeNameLine.input.scrollIntoView({ block: 'center' });
        };
      }
      buttons.push(this.plus);
    }
    arrange(this.strip, buttons, doc.activeElement);
  }
  counts(item, fresh, waiting) {
    const button = this.tiles.get(item.id);
    if (!button) return;
    const label = [item.title + (item.title_truncated ? '…' : ''), fresh && fresh + ' new',
      waiting && waiting + ' waiting on you'].filter(Boolean).join(' · ');
    if (button.getAttribute('aria-label') !== label) {
      button.setAttribute('aria-label', label);
      if (this.tipped === button) this.showTip(button);
    }
    if (!this.open.has(item.id) && (fresh || waiting)) button.dataset.dot = waiting ? 'waiting' : 'new';
    else delete button.dataset.dot;
  }
  hideTip() {
    this.tipped = null;
    this.tip.hidden = true;
  }
  showTip(button) {
    const { tip, strip } = this;
    const box = button.getBoundingClientRect(), column = strip.getBoundingClientRect();
    if (box.bottom <= Math.max(0, column.top) || box.top >= Math.min(column.bottom, this.rail.clientHeight))
      return this.hideTip();
    this.tipped = button;
    tip.hidden = false;
    tip.textContent = button.getAttribute('aria-label');
    tip.style.left = box.right + 10 + 'px';
    const center = box.top + (box.height - tip.offsetHeight) / 2;
    tip.style.top = Math.max(4, Math.min(center, this.rail.clientHeight - tip.offsetHeight - 4)) + 'px';
  }
}
