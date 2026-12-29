// The strip is a view of the existing outline. It never owns a second set of
// reads or writes to the remembered multi-outcome disclosure choices.
import { menuDoor } from './menu-door.mjs';
import { arrange, landsOnReply } from './topic-navigation.mjs';
import { askTitle } from './dossier-waits.mjs';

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

function reveal(port, row, limit = Infinity) {
  const box = port.getBoundingClientRect(), target = row.getBoundingClientRect();
  const bottom = Math.min(box.bottom, limit);
  if (target.top < box.top) port.scrollTop += target.top - box.top;
  else if (target.bottom > bottom) port.scrollTop += target.bottom - bottom;
}

const selectionKey = ({ instance_id, actor }) => 'aim-next.monograms.' + JSON.stringify([instance_id, actor]);

function readSelection(storage, key) {
  try {
    const saved = JSON.parse(storage?.getItem(key) ?? 'null');
    if (Array.isArray(saved)) return saved.filter(id => typeof id === 'string' && id);
  } catch { /* Storage can be blocked or malformed. */ }
  return [];
}

function writeSelection(storage, key, ids) {
  try { storage?.setItem(key, JSON.stringify(ids)); }
  catch { /* A blocked store must not prevent the other write. */ }
}

// Home has no strip. Capture its seed as soon as the first page is ready,
// even if another tab changes the device preference before we open an outcome.
export function startMonograms({ storage, tabStorage }, { bootstrap, workspaceId }, navigation) {
  const key = selectionKey(bootstrap);
  if (navigation === 'reload' || navigation === 'back_forward') {
    return { key, restoreSelection: Boolean(workspaceId) };
  }
  // A fresh link may inherit a copy of the opener's sessionStorage.
  const ids = workspaceId ? [workspaceId] : readSelection(storage, key);
  writeSelection(tabStorage, key, ids);
  if (workspaceId) writeSelection(storage, key, ids);
  return { key, ids };
}

function choose(state, id, mode) {
  if (!state.order.includes(id)) return false;
  const closing = mode === 'toggle' && state.open.has(id);
  if (closing && state.open.size === 1) return false;
  state.destination = null;
  // Keep the last press as the range anchor even when it closed a tree.
  const from = state.order.indexOf(state.anchor ?? state.id), to = state.order.indexOf(id);
  state.anchor = id;
  if (mode === 'only') state.chosen.clear();
  else for (const visible of state.open) state.chosen.add(visible);
  if (closing) state.chosen.delete(id);
  else {
    if (mode === 'range' && from >= 0) {
      for (const other of state.order.slice(Math.min(from, to), Math.max(from, to) + 1)) state.chosen.add(other);
    }
    state.chosen.add(id);
    state.id = id;
  }
  return true;
}

function shownSelection(order, chosen) {
  const open = new Set(order.filter(id => chosen.has(id)));
  if (!open.size && order.length) open.add(order[0]);
  return open;
}

// The Outcomes home has no mounted strip on a fresh visit. Edit the same
// tab seed the first strip consumes, preserving choices outside a loaded page.
export function homeMonograms(outline, bootstrap, order) {
  const key = selectionKey(bootstrap);
  const strip = outline.single?.key === key ? outline.single : null;
  const start = outline.monogramStart;
  const chosen = new Set(strip?.chosen ?? (start?.key === key ? start.ids : null) ?? readSelection(outline.tabStorage, key));
  const open = shownSelection(order, chosen);
  return { open, toggle(id) {
    const state = { order, open, chosen, id: strip?.id };
    if (!choose(state, id, 'toggle')) return;
    if (strip) {
      Object.assign(strip, { chosen, anchor: id, id: state.id, destination: null });
      strip.save();
    } else {
      const ids = [...chosen];
      outline.monogramStart = { key, ids };
      writeSelection(outline.tabStorage, key, ids);
      writeSelection(outline.storage, key, ids);
    }
  } };
}

export class SoftMonograms {
  constructor(outline, start) {
    this.outline = outline;
    const { doc, host, list } = outline;
    this.rail = host.closest('.rail');
    this.tiles = new Map();
    this.key = selectionKey(outline.bootstrap ?? {});
    const initial = start?.key === this.key ? start : null;
    this.chosen = new Set(initial?.ids ?? readSelection(outline.tabStorage, this.key));
    this.scrolls = new Map();
    this.strip = doc.createElement('div');
    this.strip.className = 'ol-strip';
    this.strip.setAttribute('role', 'group');
    this.strip.setAttribute('aria-label', 'Show outcomes');
    this.cancelMenu = menuDoor(this.strip, target => {
      const tile = target.closest?.('button.ol-tile[data-workspace-id]');
      return outline.handles && tile && this.tiles.get(tile.dataset.workspaceId) === tile ? tile : null;
    }, (tile, at) => {
      this.hideTip();
      outline.menus.open(tile, at);
    }, { doc, clearSecondarySelection: true, guardSheetRelease: true });
    // This final button has no outcome ID, selection state or saved position.
    const plus = this.plus = doc.createElement('button');
    plus.type = 'button';
    plus.className = 'ol-tile ol-plus';
    plus.title = 'New outcome';
    plus.setAttribute('aria-label', plus.title);
    plus.setAttribute('aria-expanded', String(Boolean(outline.outcomeNameLine?.root.isConnected)));
    const face = doc.createElement('span');
    face.textContent = '+';
    plus.append(face);
    plus.onfocus = () => { if (this.strip.clientHeight) this.showTile(plus); };
    plus.onclick = () => outline.newOutcome.click();
    this.tip = doc.createElement('div');
    this.tip.className = 'ol-strip-tip';
    this.tip.hidden = true;
    this.tip.setAttribute('aria-hidden', 'true');
    list.before(this.strip);
    host.append(this.tip);
    this.strip.onkeydown = event => {
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey ||
          !['ArrowDown', 'ArrowUp'].includes(event.key)) return;
      event.preventDefault();
      event.stopPropagation();
      const next = event.key === 'ArrowDown' ? event.target.nextElementSibling : event.target.previousElementSibling;
      if (next) {
        if (this.strip.clientHeight) this.showTile(next);
        // Before the row sticks, the strip may extend below the drawer.
        if (outline.forYou && this.rail.classList.contains('open')) next.scrollIntoView({ block: 'nearest' });
        next.focus({ preventScroll: true });
      }
    };
    // Focus can be in the main pane while the pointer is over the strip.
    this.escape = event => {
      if (event.key !== 'Escape') return;
      if (this.drag?.moving) { event.preventDefault(); event.stopPropagation(); }
      this.cancelGestures();
    };
    doc.addEventListener?.('keydown', this.escape, true);
    this.reposition = () => { if (this.tipped) this.showTip(this.tipped); };
    this.scrolled = () => {
      if (this.tipped && this.tipped === doc.activeElement) this.reposition();
      else this.hideTip();
    };
    this.strip.onscroll = this.scrolled;
    this.fade = ({ target }) => {
      if (this.open.size > 1 || !target.classList?.contains('ol-topics') || !target.clientHeight) return;
      target.toggleAttribute('data-scrolled', target.scrollTop > 0);
      // A phone can close the drawer before the next page arrives. At
      // that point the hidden tree no longer has measurable geometry.
      if (target === outline.outcomes.get(this.id)?.topics) this.scrolls.set(this.id, target.scrollTop);
    };
    list.addEventListener('scroll', this.fade, true);
    this.rail.addEventListener('scroll', this.scrolled);
    // The brand and notices are replaced during in-place moves. Reconnect
    // to the current top block each time the shell hands over a new page.
    // Fitting the strip also resizes its observed sibling list. Wait until
    // the next frame so the title line and list finish the same delivery.
    const win = doc.defaultView;
    this.sizes = new win.ResizeObserver(() => {
      this.fitFrame ??= win.requestAnimationFrame(() => {
        this.fitFrame = null;
        this.fit();
      });
    });
    this.arrive();
    // Reveal the current topic in a restored stack without adding an
    // outcome the reader left out of this tab’s selection.
    if (initial?.restoreSelection && this.chosen.size && !this.chosen.has(this.destination)) this.destination = null;
  }
  arrive() {
    const { here, host, list } = this.outline;
    this.destination = here;
    this.cancelGestures();
    this.sizes.disconnect();
    this.sizes.observe(this.rail);
    for (const child of [...this.rail.children, ...host.children]) {
      if (child === this.strip) break;
      if (child !== host) this.sizes.observe(child);
    }
    // The title line is inserted above the strip only while it is open.
    if (this.outline.outcomeNameLine) this.sizes.observe(this.outline.outcomeNameLine.root);
    this.sizes.observe(list);
    this.revealTile = true;
  }
  dispose() {
    this.cancelGestures();
    this.outline.doc.removeEventListener?.('keydown', this.escape, true);
    this.outline.list.removeAttribute('data-stacked');
    this.sizes.disconnect();
    if (this.fitFrame != null) this.outline.doc.defaultView.cancelAnimationFrame(this.fitFrame);
    this.rail.removeEventListener('scroll', this.scrolled);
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
  showTile(tile) {
    // Before For you sticks, part of the scrollport can be behind the footer.
    const foot = this.outline.forYou && this.rail.classList.contains('open') && this.rail.querySelector('.rail-foot');
    if (!foot) return reveal(this.strip, tile);
    const limit = foot.getBoundingClientRect().top;
    reveal(this.strip, tile, limit);
    // The strip can reach its end, or fit without scrolling at all.
    // Leave the topic in place unless the drawer still needs to move.
    const overlap = Math.round(tile.getBoundingClientRect().bottom - limit);
    if (overlap > 0) this.rail.scrollTop += overlap;
  }
  restore() {
    if (!this.restoreTree && !this.revealTile) return;
    const tile = this.tiles.get(this.id), outcome = this.outline.outcomes.get(this.id);
    const stacked = this.open.size > 1, port = stacked ? this.outline.list : outcome?.topics;
    if (!tile || !port?.clientHeight) return;
    if (this.revealTile) {
      // Closing the title line grows the strip. Keep keyboard focus in sight.
      this.showTile(this.outline.doc.activeElement === this.plus ? this.plus : tile);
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
    const ids = [...this.chosen];
    writeSelection(this.outline.tabStorage, this.key, ids);
    writeSelection(this.outline.storage, this.key, ids);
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
    const next = shownSelection(this.order, this.chosen);
    if (next.size && !next.has(this.id)) this.id = next.values().next().value;
    if (this.id !== this.previous || this.open?.size !== next.size || arrived) {
      const old = this.outline.outcomes.get(this.previous)?.topics;
      if (this.open?.size === 1 && old?.clientHeight) this.scrolls.set(this.previous, old.scrollTop);
      this.previous = this.id;
      this.revealTile = this.restoreTree = true;
    }
    this.open = next;
    // Keep New outcome available even when a filter hides every initial.
    this.outline.host.toggleAttribute('data-single', true);
    this.outline.list.toggleAttribute('data-stacked', next.size > 1);
  }
  rememberSelection() {
    // The saved set can include outcomes hidden by the current filter.
    const { id, anchor, destination } = this, chosen = new Set(this.chosen);
    return () => {
      Object.assign(this, { id, anchor, destination, chosen });
      this.save();
    };
  }
  select(id, mode) {
    if (!choose(this, id, mode)) return false;
    this.save();
    return true;
  }
  cancelGestures() {
    this.pressed = null;
    this.cancelMenu();
    this.hideTip();
    this.endDrag();
  }
  movable() {
    return this.order.filter(id => !this.outline.outcomes.get(id)?.item?.provisional);
  }
  // Capture a plain desktop press so a fast drag can cross gaps or leave
  // the strip. Leave reply presses uncaptured so their click keeps the badge
  // as its target. Touch keeps native scroll and opens the shared menu on hold.
  startDrag(button, id, event) {
    if (event.button !== 0 || !event.isPrimary || event.altKey || event.shiftKey || event.metaKey || event.ctrlKey) return;
    if (landsOnReply(event.target)) return;
    const group = this.movable();
    if (group.length < 2 || !group.includes(id) || !this.outline.handles) return;
    button.setPointerCapture(event.pointerId);
    this.drag = { button, id, group, handles: this.outline.handles, pointer: event.pointerId,
      x: event.clientX, y: event.clientY };
    button.onpointermove = move => {
      const drag = this.drag;
      if (!drag || drag.pointer !== move.pointerId) return;
      if (!drag.moving) {
        if (Math.hypot(move.clientX - drag.x, move.clientY - drag.y) < 5) return;
        drag.moving = true;
        this.hideTip();
        button.setAttribute('data-dragging', '');
        this.suppress = button;
      }
      this.indicate(move);
    };
  }
  indicate({ clientX, clientY }) {
    const drag = this.drag, box = this.strip.getBoundingClientRect();
    clearTimeout(drag.scroll);
    drag.mark?.removeAttribute('data-drop');
    drag.mark = null;
    if (clientX < box.left || clientX > box.right || clientY < box.top || clientY > box.bottom) return;
    // Allow a pointer held at the edge to reach tiles beyond the viewport.
    const step = clientY < box.top + 16 ? -8 : clientY > box.bottom - 16 ? 8 : 0;
    if (step && (step < 0 ? this.strip.scrollTop > 0 :
        this.strip.scrollTop + this.strip.clientHeight < this.strip.scrollHeight - 1)) {
      drag.scroll = setTimeout(() => {
        this.strip.scrollTop += step;
        this.indicate({ clientX, clientY });
      }, 24);
    }
    // Choose the nearest tile, including the whitespace between tiles.
    let distance = Infinity;
    for (const id of drag.group) {
      const tile = this.tiles.get(id), rect = tile.getBoundingClientRect();
      const offset = clientY - (rect.top + rect.bottom) / 2;
      if (Math.abs(offset) >= distance) break;
      distance = Math.abs(offset);
      drag.anchor = id;
      drag.mark = id === drag.id ? null : tile;
      // A drop directly on the center swaps adjacent tiles either way.
      drag.before = Math.abs(offset) < 1 ? clientY < drag.y : offset < 0;
    }
    // The facing edges of both neighbours point back to the source slot.
    const from = drag.group.indexOf(drag.id);
    if (drag.anchor === drag.group[from + (drag.before ? 1 : -1)]) drag.mark = null;
    if (drag.mark) drag.mark.setAttribute('data-drop', drag.before ? 'before' : 'after');
  }
  endDrag(event) {
    const drag = this.drag;
    if (!drag || event && event.pointerId !== drag.pointer) return;
    if (event && drag.moving) this.indicate(event);
    clearTimeout(drag.scroll);
    this.drag = null;
    drag.button.onpointermove = null;
    drag.button.removeAttribute('data-dragging');
    drag.mark?.removeAttribute('data-drop');
    if (drag.button.hasPointerCapture(drag.pointer)) drag.button.releasePointerCapture(drag.pointer);
    if (event && drag.mark && this.outline.handles === drag.handles)
      void this.outline.reorderDrop(null, drag.group, [drag.id], drag.anchor, drag.before);
  }
  bind(button, id) {
    const { doc, outcomes } = this.outline;
    const press = mode => {
      if (!this.outline.handles || !outcomes.has(id) || this.tiles.get(id) !== button) return;
      if (doc.activeElement !== button) button.focus({ preventScroll: true });
      this.outline.pressMonogram(id, mode);
    };
    let release;
    const clearPress = () => {
      clearTimeout(release);
      if (this.suppress === button) this.suppress = null;
    };
    const released = () => {
      // Allow the delayed touch click, but don't consume an unrelated
      // assistive activation if the browser never sends one.
      clearTimeout(release);
      if (this.suppress === button) release = setTimeout(clearPress, 400);
    };
    button.onpointerdown = event => {
      clearPress();
      this.cancelGestures();
      this.suppress = null;
      if (event.isPrimary && (event.pointerType === 'touch' || event.button === 0)) this.pressed = button;
      if (event.pointerType !== 'touch') return this.startDrag(button, id, event);
    };
    button.onpointerup = event => {
      this.pressed = null;
      this.endDrag(event);
      released();
    };
    button.onpointercancel = () => { this.cancelGestures(); released(); };
    button.onlostpointercapture = () => {
      // A touch loses implicit capture before touchend. Leave the sheet's
      // release guard armed until then.
      if (!this.drag) return;
      this.cancelGestures();
      released();
    };
    button.oncontextmenu = event => {
      if (this.pressed === button) this.pressed = null;
      this.hideTip();
    };
    button.onclick = event => {
      this.hideTip();
      // Compatibility clicks after a drag can have zero detail.
      if (this.suppress === button) { clearPress(); return; }
      if (event?.altKey) return;
      if (!event?.metaKey && !event?.shiftKey && !event?.ctrlKey && landsOnReply(event?.target)) {
        const item = this.outline.outcomes.get(id)?.item;
        if (item && this.outline.openRailReply(item, item.title)) return;
      }
      press(event?.metaKey ? 'toggle' : event?.shiftKey ? 'range' : 'only');
      if (event?.detail) this.hideTip();
    };
    button.onkeydown = event => {
      if (event.key === 'Enter' || event.key === ' ') { this.cancelMenu(); clearPress(); }
      if (event.altKey || event.ctrlKey || event.shiftKey ||
          !(event.key === ' ' || event.metaKey && event.key === 'Enter')) return;
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) press('toggle');
    };
    button.onkeyup = event => {
      // A button can still be active just after a touch. Space already
      // toggled on keydown, so don't let its release also click the tile.
      if (event.key === ' ' && !event.altKey && !event.ctrlKey && !event.shiftKey) event.preventDefault();
    };
    button.onmouseenter = event => {
      if (event?.buttons || this.drag || !doc.defaultView.matchMedia('(hover: hover)').matches) return;
      this.hideTip();
      this.hovered = button;
      this.timer = setTimeout(() => {
        if (this.hovered === button && this.tiles.get(id) === button && this.outline.handles) this.showTip(button);
      }, 1500);
    };
    button.onfocus = () => {
      // Closing a pointer menu restores focus too. Only keyboard focus
      // should reveal the title immediately, without waiting for hover.
      if (this.pressed !== button && !this.drag && button.matches?.(':focus-visible') !== false) this.showTip(button);
    };
    button.onmouseleave = button.onblur = () => {
      // An uncaptured press can finish elsewhere, without a local pointerup.
      if (this.pressed === button) this.pressed = null;
      if (this.tipped === button || this.hovered === button) this.hideTip();
    };
  }
  paint(items) {
    const { doc, outcomes } = this.outline;
    if (this.drag && (this.drag.handles !== this.outline.handles ||
        JSON.stringify(this.drag.group) !== JSON.stringify(this.movable()))) this.endDrag();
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
        button.dataset.workspaceId = id;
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
      button.setAttribute('aria-pressed', String(!this.outline.handles?.personPage && this.open.has(id)));
      return button;
    });
    for (const [id, button] of this.tiles) if (!labels.has(id)) {
      if (this.tipped === button || this.hovered === button) this.hideTip();
      this.tiles.delete(id);
    }
    buttons.unshift(...(this.outline.peopleRail?.tiles(this) ?? []));
    buttons.push(this.plus);
    arrange(this.strip, buttons, doc.activeElement);
  }
  counts(item, fresh, number, replies = 0) {
    const button = this.tiles.get(item.id);
    if (!button) return;
    const title = item.title + (item.title_truncated ? '…' : '');
    const waiting = number && askTitle(number);
    button.dataset.tip = waiting ? title + ' · ' + waiting : title;
    const label = [title, fresh && fresh + ' new', waiting,
      replies && `${replies} ${replies === 1 ? 'reply' : 'replies'} to you`].filter(Boolean).join(' · ');
    if (button.getAttribute('aria-label') !== label) {
      button.setAttribute('aria-label', label);
      if (this.tipped === button) this.showTip(button);
    }
    const closed = !this.open.has(item.id);
    if (closed && (fresh || number || replies)) button.dataset.dot = number ? 'waiting' : 'new';
    else delete button.dataset.dot;
    if (closed && number) button.firstChild.dataset.needs = String(number);
    else delete button.firstChild.dataset.needs;
    const showReply = closed && !number && replies;
    button.firstChild.toggleAttribute('data-reply-count', Boolean(showReply));
    if (showReply) {
      if (!button.replyMark) {
        button.replyMark = this.outline.doc.createElement('small');
        button.replyMark.className = 'rail-reply';
        button.replyMark.dataset.lands = 'reply';
        button.replyMark.setAttribute('aria-hidden', 'true');
        button.append(button.replyMark);
      }
      button.replyMark.textContent = String(replies);
    } else if (button.replyMark) {
      button.replyMark.remove();
      button.replyMark = null;
    }
  }
  hideTip() {
    clearTimeout(this.timer);
    this.hovered = null;
    this.tipped = null;
    this.tip.hidden = true;
  }
  showTip(button) {
    this.hideTip();
    const { tip, strip } = this;
    const box = button.getBoundingClientRect(), column = strip.getBoundingClientRect();
    if (box.bottom <= Math.max(0, column.top) || box.top >= Math.min(column.bottom, this.rail.clientHeight))
      return this.hideTip();
    this.tipped = button;
    tip.hidden = false;
    tip.textContent = button.dataset.tip;
    tip.style.left = box.right + 10 + 'px';
    const center = box.top + (box.height - tip.offsetHeight) / 2;
    tip.style.top = Math.max(4, Math.min(center, this.rail.clientHeight - tip.offsetHeight - 4)) + 'px';
  }
}
