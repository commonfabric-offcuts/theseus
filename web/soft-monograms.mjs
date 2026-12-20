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
  for (const [initials, group] of groups) {
    if (group.length === 1) continue;
    const first = group[0].rest;
    const index = first.findIndex((ch, i) => group.some(other => other.rest[i] !== ch));
    const used = new Set();
    for (const { id, rest } of group) {
      let ch = rest[index];
      for (let code = 65; !ch || used.has(ch); code++) ch = String.fromCodePoint(code);
      used.add(ch);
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
  constructor(outline) {
    this.outline = outline;
    const { doc, host, list } = outline;
    this.rail = host.closest('.rail');
    this.tiles = new Map();
    this.scrolls = new Map();
    this.strip = doc.createElement('div');
    this.strip.className = 'ol-strip';
    this.strip.setAttribute('role', 'group');
    this.strip.setAttribute('aria-label', 'Switch outcome');
    this.tip = doc.createElement('div');
    this.tip.className = 'ol-strip-tip';
    this.tip.hidden = true;
    this.tip.setAttribute('aria-hidden', 'true');
    list.before(this.strip);
    host.append(this.tip);
    host.setAttribute('data-single', '');
    this.strip.onkeydown = event => {
      if (event.key === 'Escape') this.hideTip();
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey ||
          !['ArrowDown', 'ArrowUp'].includes(event.key)) return;
      event.preventDefault();
      event.stopPropagation();
      const next = event.key === 'ArrowDown' ? event.target.nextElementSibling : event.target.previousElementSibling;
      next?.focus();
    };
    this.reposition = () => { if (this.tipped) this.showTip(this.tipped); };
    this.strip.onscroll = this.reposition;
    this.fade = ({ target }) => {
      if (!target.classList?.contains('ol-topics') || !target.clientHeight) return;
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
  }
  arrive() {
    const { here, host, list } = this.outline;
    this.destination = here;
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
    this.revealTile = true;
    this.restore();
    this.reposition();
  }
  restore() {
    if (!this.restoreTree && !this.revealTile) return;
    const tile = this.tiles.get(this.id), tree = this.outline.outcomes.get(this.id)?.topics;
    if (!tile || !tree?.clientHeight) return;
    if (this.revealTile) {
      reveal(this.strip, tile);
      this.revealTile = false;
    }
    if (!this.restoreTree) return;
    if (this.id !== this.outline.here && !this.scrolls.has(this.id)) {
      this.restoreTree = false;
      return;
    }
    if (this.scrolls.has(this.id)) tree.scrollTop = this.scrolls.get(this.id);
    else {
      const current = tree.querySelector('a[aria-current=page], .ol-folder-name[data-current-topic]');
      if (!current?.getClientRects().length) return;
      reveal(tree, current);
    }
    this.restoreTree = false;
  }
  prepare(items) {
    // A restored snapshot can predate the outcome in the URL. Keep the
    // destination until the live workspace list confirms it.
    if (items.some(item => item.id === this.destination)) this.id = this.destination;
    if (!this.outline.restored || this.outline.listRead || this.id === this.destination) this.destination = null;
    if (!items.some(item => item.id === this.id)) this.id = items[0]?.id;
    if (this.previous !== this.id) {
      const old = this.outline.outcomes.get(this.previous)?.topics;
      if (old?.clientHeight) this.scrolls.set(this.previous, old.scrollTop);
      this.previous = this.id;
      this.revealTile = this.restoreTree = true;
    }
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
        button.onclick = event => {
          if (!this.outline.handles || !outcomes.has(id)) return;
          if (doc.activeElement !== button) button.focus({ preventScroll: true });
          if (event?.detail && !doc.defaultView.matchMedia('(hover: hover)').matches) this.hideTip();
          this.outline.setOpen(outcomes.get(id), true);
        };
        button.onmouseenter = () => {
          if (doc.defaultView.matchMedia('(hover: hover)').matches) this.showTip(button);
        };
        button.onfocus = () => this.showTip(button);
        button.onmouseleave = button.onblur = () => { if (this.tipped === button) this.hideTip(); };
        this.tiles.set(id, button);
      }
      const text = labels.get(id);
      if (button.firstChild.textContent !== text) button.firstChild.textContent = text;
      const color = outcome.li.dataset.color;
      if (color) button.dataset.color = color;
      else delete button.dataset.color;
      if (id === this.id) button.setAttribute('aria-current', 'true');
      else button.removeAttribute('aria-current');
      return button;
    });
    for (const [id, button] of this.tiles) if (!labels.has(id)) {
      if (this.tipped === button) this.hideTip();
      this.tiles.delete(id);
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
    if (item.id !== this.id && (fresh || waiting)) button.dataset.dot = waiting ? 'waiting' : 'new';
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
