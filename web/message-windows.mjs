import { cardIn, opened } from './fold.mjs';
import { glyph } from './glyphs.mjs';
import { messagePreview } from './message-preview.mjs';
import { messageWriter } from './message-attribution.mjs';
import { shownTime } from './times.mjs';

const LIMIT = 6;
const LIFETIME = 30 * 24 * 60 * 60 * 1000;
const DESKTOP = '(min-width: 761px) and (any-pointer: fine)';
const clamp = (value, first, last) => Math.min(Math.max(value, first), Math.max(first, last));
const available = item => item && !item.withheld && !item.withdrawal && !item.removal && !item.acts?.trashed;

function element(doc, tag, className, words = '') {
  const node = doc.createElement(tag);
  node.className = className;
  node.textContent = words;
  if (tag === 'button') node.type = 'button';
  return node;
}

// A placeholder occupies the existing feed slot while the original entry
// lives in the window. No card, editor or message bytes are copied.
export class MessageWindows {
  constructor({ layer, list, instanceId, viewer, topicId, current, messages, entry, materialize,
    layout, nameOf, unread, more, update, reply, placeReply, moving, returned, shown, load, earlier, read, notice }) {
    Object.assign(this, { layer, list, topicId, viewer, current, messages, entry, materialize, layout, nameOf, unread,
      more, update, reply, placeReply, moving, returned, shown, load, earlier, read, notice });
    this.storageKey = 'theseus-message-windows:' + JSON.stringify([instanceId, viewer]);
    this.doc = layer.ownerDocument;
    this.win = this.doc.defaultView;
    this.desktop = this.win.matchMedia(DESKTOP);
    this.windows = new Map();
    this.moved = new Map();
    this.unrestored = new Map();
    this.sequence = 0;
    this.listeners = new AbortController();
    const options = { signal: this.listeners.signal };
    for (const surface of [list, layer]) surface.addEventListener('pointerdown', event => this.press(event), options);
    this.doc.addEventListener('pointermove', event => this.travel(event), options);
    for (const kind of ['pointerup', 'pointercancel']) this.doc.addEventListener(kind, event => this.release(event), options);
    this.doc.addEventListener('click', event => {
      if (this.dragClick && event.detail > 0 && (event.pointerId === this.dragClick || event.pointerId === undefined)) {
        this.dragClick = null;
        event.preventDefault(); event.stopImmediatePropagation();
      }
    }, { ...options, capture: true });
    this.layer.addEventListener('scroll', event => {
      if (event.target.classList?.contains('message-window-body')) this.scheduleReading();
    }, { ...options, capture: true, passive: true });
    this.layer.addEventListener('focusin', event => {
      const index = this.moved.get(event.target.closest('[data-floating-entry]')?.dataset.id)?.window
        ?? this.windows.get(event.target.closest('.message-window')?.dataset.windowMessage);
      if (index) this.front(index);
    }, options);
    this.layer.addEventListener('keydown', event => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing ||
          this.doc.querySelector('dialog[open], .message-menu-list')) return;
      const id = event.target.closest('.message-window')?.dataset.windowMessage;
      if (!id) return;
      event.preventDefault(); event.stopPropagation(); this.close(id, true);
    }, options);
    this.win.addEventListener('scroll', event => {
      if (!this.hasWindows) return;
      const at = event.target;
      if (at === this.win || at === this.doc || at.contains?.(this.list) || this.list.contains(at)) this.scheduleReading();
    }, { ...options, capture: true, passive: true });
    this.win.addEventListener('resize', () => {
      for (const index of this.windows.values()) {
        this.size(index); this.position(index, index.x, index.y);
      }
      if (this.hasWindows) this.scheduleReading();
    }, options);
    this.desktop.addEventListener('change', () => {
      if (!this.desktop.matches) this.suspend();
      else void this.restore();
    }, options);
  }

  eligible(item) {
    return this.current() && available(item) && item.topic_id === this.topicId;
  }

  stored() {
    try {
      const saved = JSON.parse(this.win.localStorage.getItem(this.storageKey));
      return saved && typeof saved === 'object' && !Array.isArray(saved) ? saved : {};
    } catch { return {}; }
  }

  save() {
    if (this.disposed || this.restoring) return;
    const all = this.stored(), recent = Date.now() - LIFETIME;
    const saved = Object.fromEntries(Object.entries(all).filter(([, records]) =>
      Array.isArray(records) && records.some(record => record?.seen > recent))
      .map(([topic, records]) => [topic, records.filter(record => record?.seen > recent).slice(0, LIMIT)]));
    if (this.windows.size || this.unrestored.size) saved[this.topicId] = [
      ...Array.from(this.windows.values(), ({ id, dossier, x, y, width, height, folded, foldedThrough, seen }) =>
        ({ id, dossier, x, y, width, height, folded, foldedThrough, seen })),
      ...this.unrestored.values(),
    ].slice(0, LIMIT);
    else delete saved[this.topicId];
    try { this.win.localStorage.setItem(this.storageKey, JSON.stringify(saved)); } catch { /* Local storage is optional. */ }
  }

  async restore() {
    if (this.disposed || this.restoring || !this.current() || !this.desktop.matches || this.windows.size) return;
    const all = this.stored(), recent = Date.now() - LIFETIME;
    if (!Array.isArray(all[this.topicId])) return;
    this.restoring = true;
    try {
      for (const saved of all[this.topicId].slice(0, LIMIT)) {
        if (!this.current() || this.disposed || !this.desktop.matches) return;
        if (!saved || typeof saved.id !== 'string' || !(saved.seen > recent) ||
            ![saved.x, saved.y, saved.width].every(Number.isFinite)) continue;
        const resident = this.messages().get(saved.id);
        if (resident && !this.eligible(resident)) continue;
        const dossier = resident?.stack_position?.root_id ?? saved.dossier;
        const current = () => !this.disposed && this.current() && this.desktop.matches;
        // A saved reply can predate the latest dossier page. Recover its card
        // by name if the opening missed it, and offer history from the window.
        const named = !resident && dossier !== saved.id;
        try { await this.load({ id: saved.id, dossier, named, current }); }
        catch { this.unrestored.set(saved.id, saved); }
        if (!current()) return;
        const item = this.messages().get(saved.id);
        if (this.eligible(item)) this.open(saved.id, { saved, focus: false, load: false });
        else if (!item) this.unrestored.set(saved.id, saved);
      }
    } finally { this.restoring = false; }
    if (this.current() && this.desktop.matches) this.save();
  }

  dispose() {
    this.disposed = true;
    this.listeners.abort();
    if (this.frame) this.win.cancelAnimationFrame(this.frame);
    if (this.readFrame) this.win.cancelAnimationFrame(this.readFrame);
    this.readSizes?.disconnect();
    for (const index of this.windows.values()) this.win.clearTimeout(index.updateTimer);
    this.windows.clear(); this.moved.clear();
    this.layer.replaceChildren();
  }

  suspend() {
    if (this.frame) this.win.cancelAnimationFrame(this.frame);
    this.frame = 0; this.gesture = null;
    if (this.windows.size) this.save();
    for (const id of this.windows.keys()) this.close(id, false, false);
  }

  paintButton(header, item) {
    if (!header) return;
    let button = header.querySelector(':scope > .message-pop-out');
    if (!this.eligible(item) || this.moved.has(item.id)) { button?.remove(); return; }
    if (!button) {
      button = element(this.doc, 'button', 'message-pop-out', '⧉');
      button.title = 'Pop out message';
      button.setAttribute('aria-label', button.title);
      header.append(button);
    }
    button.onclick = event => {
      event.stopPropagation();
      const entry = this.entry(item.id);
      if (entry) this.open(item.id, { rect: entry.getBoundingClientRect() });
    };
  }

  pins() { return this.moved.keys(); }

  get hasWindows() { return this.windows.size > 0; }

  *readingEntries() {
    for (const record of this.moved.values()) if (!record.window.folded) yield record.entry;
  }

  readingPanels() {
    return Array.from(this.windows.values(), ({ panel }) => ({
      panel, order: Number(panel.style.zIndex), box: panel.getBoundingClientRect(),
    }));
  }

  scheduleReading() {
    if (this.disposed || this.readFrame || this.gesture?.active) return;
    this.readFrame = this.win.requestAnimationFrame(() => {
      this.readFrame = 0;
      if (this.current() && !this.gesture?.active) this.read();
    });
  }
  isMoved(id) { return this.moved.has(id); }
  placeholder(id) { return this.moved.get(id)?.line; }
  replyHost(id) { return this.windows.get(id)?.footer; }

  open(id, { rect, point, saved, focus = true, load = true } = {}) {
    const item = this.messages().get(id);
    if (!this.desktop.matches || !this.eligible(item)) return null;
    const existing = this.moved.get(id);
    if (existing) { this.raise(id, focus); return existing.window; }
    if (this.windows.size >= LIMIT) { this.notice('Bring a message back before opening another window.'); return null; }
    const entry = this.materialize(item);
    if (!entry?.isConnected) return null;
    const doc = this.doc, panel = element(doc, 'section', 'message-window');
    panel.dataset.windowMessage = id; panel.tabIndex = -1;
    const header = element(doc, 'header', 'message-window-header');
    const title = element(doc, 'button', 'message-window-title');
    const cue = glyph('chevron', doc, 18);
    cue.classList.add('message-window-cue');
    const byline = element(doc, 'span', 'message-window-byline');
    const preview = element(doc, 'span', 'message-window-preview');
    const fresh = element(doc, 'span', 'message-window-new');
    title.append(cue, byline, preview, fresh);
    const actions = element(doc, 'div', 'message-window-actions');
    const more = element(doc, 'button', 'message-window-more', '⋯');
    more.setAttribute('aria-label', 'More for this message'); more.setAttribute('aria-haspopup', 'menu');
    const update = element(doc, 'button', 'message-window-update');
    const back = element(doc, 'button', 'message-window-back', '↙ Bring back');
    actions.append(more, update, back); header.append(title, actions);
    const body = element(doc, 'div', 'message-window-body');
    body.id = 'message-window-' + id;
    const footer = element(doc, 'footer', 'message-window-footer');
    const reply = element(doc, 'button', 'message-window-reply', 'Write a reply…');
    const resize = element(doc, 'div', 'message-window-resize');
    resize.setAttribute('aria-hidden', 'true');
    const history = element(doc, 'button', 'message-window-history', 'Earlier replies');
    footer.append(history, reply); panel.append(header, body, footer, resize);
    title.setAttribute('aria-controls', body.id);
    const dossier = item.stack_position?.root_id ?? item.id;
    const index = { id, dossier, panel, header, title, byline, preview, fresh, update, body, footer, history,
      width: saved?.width ?? 400, height: Number.isFinite(saved?.height) ? saved.height : null, seen: Date.now(), folded: Boolean(saved?.folded) };
    index.foldedThrough = Number.isSafeInteger(saved?.foldedThrough) ? saved.foldedThrough : 0;
    title.onclick = () => {
      index.folded = !index.folded;
      if (index.folded) index.foldedThrough = index.thread?.at(-1)?.seq ?? item.seq;
      index.seen = Date.now(); this.paint(index); this.save();
    };
    more.onclick = () => this.more(id, more);
    back.onclick = () => this.close(id, true);
    reply.onclick = () => this.reply(id, cardIn(entry));
    history.onclick = () => void this.loadHistory(index, this.earlier(index.dossier));
    this.windows.set(id, index);
    this.unrestored.delete(id);
    this.layer.append(panel);
    if (!this.readSizes && this.win.ResizeObserver) this.readSizes = new this.win.ResizeObserver(() => this.scheduleReading());
    this.readSizes?.observe(body);
    this.move(index, item, entry, true);
    this.paint(index);
    const box = panel.getBoundingClientRect();
    const place = saved ?? (point ? { x: point.x - clamp(point.grabX, 12, box.width - 12), y: point.y - point.grabY }
      : this.beside(rect ?? this.list.getBoundingClientRect(), box, index));
    this.position(index, place.x, place.y, true);
    this.sync();
    this.layout();
    this.front(index);
    if (!point) this.save();
    if (focus && !index.panel.contains(doc.activeElement)) title.focus({ preventScroll: true });
    if (load) void this.loadHistory(index);
    return index;
  }

  async loadHistory(index, cursor) {
    if (index.loading) return;
    const current = () => this.current() && this.windows.get(index.id) === index;
    index.loading = true;
    this.paintHistory(index);
    try {
      await this.load({ id: index.id, dossier: index.dossier, cursor, current });
    } catch (error) {
      if (current()) this.notice(Error('Earlier replies could not load. Try again.', { cause: error }));
    } finally {
      index.loading = false;
      if (current()) this.paintHistory(index);
    }
  }

  paintHistory(index) {
    index.history.hidden = index.folded || this.earlier(index.dossier) === null;
    index.history.disabled = Boolean(index.loading);
  }

  beside(rect, box, index) {
    const feed = this.list.getBoundingClientRect();
    let x = clamp(feed.right + 12, 8, this.win.innerWidth - box.width - 8);
    let y = clamp(rect.top, 8, this.win.innerHeight - box.height - 8);
    for (const other of this.windows.values()) {
      if (other !== index && Math.abs(other.x - x) < 35 && Math.abs(other.y - y) < 40) {
        x = clamp(x - 24, 8, this.win.innerWidth - box.width - 8);
        y = clamp(y + 42, 8, this.win.innerHeight - box.height - 8);
      }
    }
    return { x, y };
  }

  move(index, item, entry, root = false) {
    const doc = this.doc, line = element(doc, 'div', 'message-window-reference');
    Object.assign(line.dataset, { id: item.id, seq: String(item.seq), exchangePlaceholder: '',
      windowReference: root ? 'message' : 'reply' });
    const jump = element(doc, 'button', 'message-window-jump');
    jump.onclick = () => this.raise(item.id, true);
    line.append(jump);
    if (root) {
      const back = element(doc, 'button', 'message-window-return choice-chip', 'Bring back');
      back.onclick = () => this.close(item.id, true);
      line.append(back);
    }
    const card = opened(entry);
    const focus = entry.contains(doc.activeElement) ? doc.activeElement : null;
    const selection = typeof focus?.selectionStart === 'number' ? [focus.selectionStart, focus.selectionEnd, focus.selectionDirection] : null;
    this.moving(entry);
    entry.replaceWith(line);
    entry.hidden = false;
    entry.dataset.floatingEntry = '';
    entry.dataset.stackContext = 'false';
    for (const name of ['folded', 'earlier', 'headOpen']) delete card.dataset[name];
    card.querySelector(':scope > .message-author > .message-pop-out')?.remove();
    this.moved.set(item.id, { window: index, entry, line, jump, root });
    index.body.append(entry);
    this.readSizes?.observe(entry);
    this.placeReply(item.id);
    if (focus) {
      focus.focus({ preventScroll: true });
      if (selection) focus.setSelectionRange(...selection);
    }
  }

  returnCard(id) {
    const moved = this.moved.get(id);
    if (!moved) return;
    this.moved.delete(id);
    this.readSizes?.unobserve(moved.entry);
    delete moved.entry.dataset.floatingEntry;
    if (moved.line.isConnected && this.entry(id) === moved.entry) moved.line.replaceWith(moved.entry);
    else moved.line.remove();
    this.placeReply(id);
    this.returned(id);
  }

  close(id, focus = false, save = true) {
    const index = this.windows.get(id);
    if (!index) return;
    this.windows.delete(id);
    this.win.clearTimeout(index.updateTimer);
    for (const [entryId, moved] of this.moved) if (moved.window === index) this.returnCard(entryId);
    this.readSizes?.unobserve(index.body);
    index.panel.remove();
    this.layout();
    this.scheduleReading();
    if (save) this.save();
    if (focus) this.shown(id)?.focus({ preventScroll: true });
  }

  front(index) {
    if (index.panel.style.zIndex === String(this.sequence)) return;
    index.panel.style.zIndex = String(++this.sequence);
    this.scheduleReading();
  }

  raise(id, focus = false) {
    const record = this.moved.get(id);
    if (!record) return false;
    const { window: index, entry, root } = record;
    this.front(index);
    if (index.folded) { index.folded = false; this.paint(index); this.save(); }
    if (!root) entry.scrollIntoView({ block: 'nearest' });
    if (focus) (root ? index.title : cardIn(entry)).focus({ preventScroll: true });
    return true;
  }

  sync() {
    if (!this.windows.size) return;
    const messages = this.messages();
    for (const index of this.windows.values()) {
      if (!available(messages.get(index.id))) this.close(index.id);
    }
    if (!this.windows.size) return;
    const replies = new Map();
    for (const item of messages.values()) {
      if (!item.reply_to || item.topic_id !== this.topicId || !available(item)) continue;
      const children = replies.get(item.reply_to) ?? [];
      children.push(item); replies.set(item.reply_to, children);
    }
    const wanted = new Map();
    for (const index of this.windows.values()) {
      const thread = [messages.get(index.id)];
      wanted.set(index.id, index);
      for (const item of thread) {
        if (item.id !== index.id && item.author_id !== this.viewer) continue;
        for (const child of replies.get(item.id) ?? []) {
          if (this.windows.has(child.id) || wanted.has(child.id)) continue;
          thread.push(child); wanted.set(child.id, index);
        }
      }
      index.thread = thread.sort((a, b) => a.seq - b.seq);
    }
    for (const [id, record] of this.moved) {
      if (wanted.get(id) === record.window && this.entry(id) === record.entry) continue;
      this.returnCard(id); record.line.remove();
    }
    for (const index of this.windows.values()) {
      let next = index.body.firstElementChild;
      for (const item of index.thread) {
        if (!this.moved.has(item.id)) {
          const entry = this.materialize(item);
          if (entry?.isConnected) this.move(index, item, entry);
        }
        const record = this.moved.get(item.id);
        if (!record) continue;
        if (record.entry !== next) index.body.insertBefore(record.entry, next);
        next = record.entry.nextElementSibling;
        const name = this.nameOf(messageWriter(item)), words = messagePreview(item);
        record.jump.textContent = record.root ? `↗ ${name} · ${shownTime(item.sent_ms)} · Popped out` : `${name}: ${words} ↗`;
        record.jump.title = record.root ? 'Bring window to front' : 'Show reply in its window';
      }
      this.paint(index);
    }
  }

  paint(index) {
    const item = this.messages().get(index.id);
    if (!item) return;
    const name = this.nameOf(messageWriter(item));
    index.panel.setAttribute('aria-label', `Message from ${name} · ${shownTime(item.sent_ms)}`);
    index.byline.textContent = name;
    index.preview.textContent = messagePreview(item);
    index.title.setAttribute('aria-label', index.folded ? 'Expand message window' : 'Fold message window');
    index.title.setAttribute('aria-expanded', String(!index.folded));
    const newest = (index.thread ?? []).filter(reply => reply.id !== index.id && reply.seq > index.foldedThrough && this.unread(reply)).length;
    index.fresh.textContent = newest && index.folded ? `↩ ${newest} new` : '';
    index.panel.dataset.folded = String(index.folded);
    index.body.hidden = index.folded; index.footer.hidden = index.folded;
    this.paintHistory(index);
    this.paintUpdate(index, item);
    this.size(index);
    this.scheduleReading();
  }

  paintUpdates() {
    if (!this.windows.size) return;
    const messages = this.messages();
    for (const index of this.windows.values()) if (messages.has(index.id)) this.paintUpdate(index, messages.get(index.id));
  }

  paintUpdate(index, item) {
    const update = this.update(item);
    if (index.updateUntil !== update?.until) {
      this.win.clearTimeout(index.updateTimer);
      index.updateUntil = update?.until;
      if (update?.until > Date.now()) index.updateTimer = this.win.setTimeout(() => this.paintUpdates(), update.until - Date.now() + 1);
    }
    index.update.hidden = !update;
    if (update) {
      index.update.textContent = `↻ ${update.label}`;
      index.update.disabled = Boolean(update.disabled);
      index.update.onclick = () => update.act?.();
    }
  }

  size(index) {
    index.width = clamp(index.width, 240, this.win.innerWidth - 16);
    index.panel.style.width = index.width + 'px';
    index.panel.style.height = !index.folded && index.height !== null ? index.height + 'px' : '';
  }

  position(index, x, y, fully = false, box = index.panel.getBoundingClientRect()) {
    index.x = fully ? clamp(x, 8, this.win.innerWidth - box.width - 8) : clamp(x, 72 - box.width, this.win.innerWidth - 72);
    index.y = clamp(y, 0, this.win.innerHeight - (fully ? box.height + 8 : 34));
    index.panel.style.transform = `translate3d(${index.x}px,${index.y}px,0)`;
  }

  press(event) {
    this.dragClick = null;
    if (event.button !== 0 || event.pointerType === 'touch' || !this.desktop.matches || !this.current()) return;
    const panel = event.target.closest('.message-window');
    const index = this.windows.get(panel?.dataset.windowMessage);
    if (index) this.front(index);
    const resize = Boolean(event.target.closest('.message-window-resize'));
    const header = event.target.closest(index
      ? '.message-window-header'
      : '.message-author, .stack-head-card > .stack-head');
    if (!resize && (!header || event.target.closest('a, button:not(.message-window-title), input, [contenteditable]'))) return;
    const id = header?.closest('.message-card')?.dataset.id ?? header?.closest('.reply-stack')?.dataset.stack;
    const entry = id && this.entry(id);
    if (!index && (!entry || !this.eligible(this.messages().get(id)))) return;
    const box = (panel ?? entry).getBoundingClientRect();
    this.gesture = { pointer: event.pointerId, startX: event.clientX, startY: event.clientY,
      index, box, resize, id, x: index?.x, y: index?.y,
      grabX: event.clientX - box.left, grabY: event.clientY - (header?.getBoundingClientRect().top ?? box.top) };
  }

  travel(event) {
    const gesture = this.gesture;
    if (!gesture || gesture.pointer !== event.pointerId) return;
    const dx = event.clientX - gesture.startX, dy = event.clientY - gesture.startY;
    if (!gesture.active) {
      if (Math.hypot(dx, dy) <= 6) return;
      if (!gesture.index) {
        gesture.index = this.open(gesture.id, { point: { x: event.clientX, y: event.clientY,
          grabX: gesture.grabX, grabY: gesture.grabY }, focus: false });
        if (!gesture.index) { this.gesture = null; return; }
        gesture.x = gesture.index.x - dx; gesture.y = gesture.index.y - dy;
        gesture.box = gesture.index.panel.getBoundingClientRect();
      }
      gesture.active = true;
      this.layer.setPointerCapture?.(event.pointerId);
    }
    event.preventDefault();
    gesture.dx = dx; gesture.dy = dy;
    if (!this.frame) this.frame = this.win.requestAnimationFrame(() => this.drag());
  }

  drag() {
    this.frame = 0;
    const { index, box, resize, x, y, dx, dy } = this.gesture;
    if (resize) {
      index.width = Math.min(box.width + dx, this.win.innerWidth - Math.max(0, x) - 8);
      index.height = clamp(box.height + dy, 160, this.win.innerHeight - Math.max(0, y) - 8);
      this.size(index);
    } else this.position(index, x + dx, y + dy, false, box);
  }

  release(event) {
    if (this.gesture?.pointer !== event.pointerId) return;
    if (this.frame) { this.win.cancelAnimationFrame(this.frame); this.drag(); }
    if (this.gesture.active) {
      this.dragClick = event.pointerId;
      this.gesture.index.seen = Date.now();
      this.save();
    }
    this.gesture = null;
    this.scheduleReading();
  }
}
