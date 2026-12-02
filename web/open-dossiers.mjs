import { makeDossierListRow, paintDossierListRow } from './dossier-list-row.mjs';
import { menuDoor } from './outline-menus.mjs';
import { showLine } from './lines.mjs';
import { noTagMatches } from './dossier-tag-panel.mjs';

const PAGE = 40;
const noun = count => count === 1 ? 'open dossier' : 'open dossiers';

function element(doc, tag, className) {
  const node = doc.createElement(tag);
  if (className) node.className = className;
  return node;
}

// The two surfaces keep a single count, projection and current dossier.
// Exposed rows are metadata. Only an explicit jump or menu needs a source.
export class OpenDossiers {
  constructor({ title, read, readCurrent, jump, menu, failed, doc = title.ownerDocument, win = doc.defaultView, railOnly = false }) {
    Object.assign(this, { read, readCurrent, jump, menu, failed, doc, win, railOnly });
    this.items = new Map();
    this.sections = new Map();
    this.atLine = new Set();
    this.countAt = -1;
    this.listCount = undefined;
    this.cursor = null;
    this.moreRequest = null;
    this.epoch = 0;
    this.dirty = true;
    if (railOnly) return;
    this.media = win.matchMedia('(max-width: 760px)');
    this.button = element(doc, 'button', 'open-dossiers-count');
    this.button.id = 'open-dossiers-count';
    this.button.type = 'button';
    this.button.hidden = true;
    this.button.setAttribute('aria-haspopup', 'dialog');
    this.button.setAttribute('aria-expanded', 'false');
    this.button.setAttribute('aria-controls', 'open-dossiers-popup');
    this.popup = element(doc, 'dialog', 'open-dossiers-popup');
    this.popup.id = 'open-dossiers-popup';
    this.popup.setAttribute('aria-label', 'Open dossiers');
    const heading = element(doc, 'h2');
    heading.textContent = 'Open dossiers';
    heading.tabIndex = -1;
    this.popList = this.list();
    this.popup.append(heading, this.popList.box);
    title.after(this.button, this.popup);
    this.button.onclick = () => this.popup.open ? this.close(true) : this.open(heading);
    const cancel = event => { event.preventDefault(); this.close(true); };
    this.popup.addEventListener('cancel', cancel);
    this.onPointer = event => {
      if (!this.popup.open || this.button.contains(event.target)) return;
      if (!this.popup.contains(event.target) || event.target === this.popup && this.media.matches) this.close(false);
    };
    this.onKey = event => {
      if (this.popup.open && !event.defaultPrevented && !event.isComposing && event.key === 'Escape') cancel(event);
    };
    this.onVisibility = () => this.shown();
    this.onResize = () => { this.watchSections(); if (this.popup.open && !this.media.matches) this.position(); };
    this.onMedia = () => { if (this.popup.open) this.close(true); };
    doc.addEventListener('pointerdown', this.onPointer, true);
    doc.addEventListener('keydown', this.onKey);
    doc.addEventListener('visibilitychange', this.onVisibility);
    win.addEventListener('resize', this.onResize);
    this.media.addEventListener('change', this.onMedia);
    this.watchSections();
  }

  list() {
    const box = element(this.doc, 'div', 'open-dossiers-list');
    const list = element(this.doc, 'ul', 'open-dossiers-rows');
    const note = element(this.doc, 'p', 'open-dossiers-status');
    note.setAttribute('role', 'status');
    const more = element(this.doc, 'button', 'open-dossiers-more quiet');
    more.type = 'button';
    more.hidden = true;
    more.onclick = () => {
      if (!this.error) this.moreRequest = { offset: this.items.size, focus: null };
      if (this.moreRequest) this.moreRequest.focus = this.doc.activeElement === more ? { list, more } : null;
      if (this.busy) this.paint();
      else this.load();
    };
    box.append(list, note, more);
    const cancelMenu = menuDoor(box, target => target.closest?.('button[data-open-dossier]'),
      (row, at) => this.openMenu(row, at), { clearSecondarySelection: true });
    return { box, list, note, more, rows: new Map(), cancelMenu };
  }

  mountRail(part, open, visible) {
    this.rail?.list.cancelMenu();
    this.rail = { part, visible, list: this.list() };
    part.body.append(this.rail.list.box);
    part.details.hidden = false;
    part.details.open = open;
    part.paintDisclosure();
    if (this.railTag) this.mountFilteredRail();
    this.paint();
    this.shown();
  }

  mountFilteredRail() {
    if (!this.rail || !this.railTag) return;
    const { part, visible, list } = this.rail;
    list.box.remove();
    if (!this.filtered) {
      const { read, readCurrent, jump, menu, failed, doc, win } = this;
      this.filtered = new OpenDossiers({ read, readCurrent, jump, menu, failed, doc, win, railOnly: true });
      this.filtered.tag = this.railTag;
      this.filtered.current = this.current;
      this.filtered.mountRail(part, true, visible);
    } else {
      this.filtered.setTag(this.railTag);
      if (this.filtered.rail?.list.box.parentElement !== part.body) this.filtered.mountRail(part, true, visible);
    }
  }

  open(heading) {
    if (!this.readCurrent()) return;
    if (this.media.matches) this.popup.showModal();
    else { this.popup.show(); this.position(); }
    this.button.setAttribute('aria-expanded', 'true');
    heading.focus({ preventScroll: true });
    this.shown();
  }

  position() {
    const box = this.button.getBoundingClientRect();
    const width = this.popup.offsetWidth;
    this.popup.style.top = `${Math.min(box.bottom + 6, Math.max(8, this.win.innerHeight - this.popup.offsetHeight - 8))}px`;
    this.popup.style.left = `${Math.max(8, Math.min(box.left, this.win.innerWidth - width - 8))}px`;
  }

  close(focus) {
    if (!this.popup?.open) return;
    if (this.activeMenu && this.popup.contains(this.activeMenu.anchor)) this.activeMenu.close(false);
    this.popList.cancelMenu();
    this.popup.close();
    this.button.setAttribute('aria-expanded', 'false');
    if (focus && !this.button.hidden) this.button.focus({ preventScroll: true });
  }

  seen() {
    if (this.railOnly && !this.rail?.list.box.isConnected) return false;
    return this.readCurrent() && this.doc.visibilityState === 'visible' &&
      (this.popup?.open || !this.filtered && this.rail?.part.details.open && this.rail.visible());
  }

  setTag(tag) {
    if (!this.railOnly) {
      if (this.railTag?.key === tag?.key) return;
      this.railTag = tag;
      if (tag) this.mountFilteredRail();
      else if (this.filtered) {
        this.filtered.dispose();
        this.filtered = null;
        this.rail.part.body.append(this.rail.list.box);
        this.paint();
        this.shown();
      }
      return;
    }
    if (this.tag?.key === tag?.key) return;
    this.clear();
    this.tag = tag;
    if (tag && this.rail) this.rail.part.details.open = true;
    if (!tag && this.unfiltered) this.setCount(...this.unfiltered);
    this.shown();
  }

  setCount(count, at) {
    if (at < this.countAt) return;
    this.countAt = at;
    this.count = count;
    if (this.button) this.button.hidden = false;
    const words = `(${count})`, label = `${count} ${noun(count)}, show them`;
    if (this.button && this.button.textContent !== words) this.button.textContent = words;
    if (this.button && this.button.getAttribute('aria-label') !== label) this.button.setAttribute('aria-label', label);
    this.paint();
  }

  invalidate() {
    this.filtered?.invalidate();
    this.dirty = true;
    this.shown();
  }

  shown() {
    this.filtered?.shown();
    const needsRead = () => this.dirty || this.moreRequest && !this.error;
    if (!needsRead() || this.queued || this.busy || !this.seen()) return;
    this.queued = true;
    this.win.requestAnimationFrame(() => {
      this.queued = false;
      if (needsRead() && this.seen()) this.load();
    });
  }

  async load() {
    if (this.busy || !this.seen()) return;
    const epoch = this.epoch;
    const current = () => epoch === this.epoch && this.readCurrent();
    // A live change replaces the cursor, but the reader still asked for another page.
    const request = this.moreRequest;
    const append = request && !this.dirty && this.cursor !== null;
    const items = new Map(append ? this.items : []);
    const want = request ? request.offset + PAGE : Math.max(this.items.size, PAGE);
    let cursor = append ? this.cursor : null;
    this.error = null;
    this.dirty = false;
    this.busy = true;
    this.paint();
    try {
      let answer;
      do {
        answer = await this.read({ limit: PAGE, ...(cursor && { cursor }) }, current, this.tag);
        if (!current()) return;
        if (this.dirty) return;
        if (answer.commit_seq < this.countAt) {
          this.dirty = true;
          return;
        }
        for (const row of answer.items) items.set(row.root_id, row);
        cursor = answer.next_cursor;
      } while (cursor !== null && items.size < want && this.seen());
      if (cursor !== null && items.size < want) this.dirty = true;
      if (!this.dirty) {
        // Keep the displayed extent and controls while replaying its pages.
        this.items = items;
        this.cursor = cursor;
        this.listCount = answer.counts.open;
        if (this.moreRequest === request || cursor === null) this.moreRequest = null;
        this.setCount(answer.counts.open, answer.commit_seq);
        const focus = request?.focus;
        if (focus && (this.doc.activeElement === focus.more || this.doc.activeElement === this.doc.body))
          focus.list.children[request.offset]?.firstElementChild?.focus();
      }
    } catch (error) {
      if (current()) {
        this.error = error;
        if (!append) this.dirty = true;
      }
    } finally {
      if (epoch === this.epoch) {
        this.busy = false;
        this.paint();
        if (!this.error) this.shown();
      }
    }
  }

  openMenu(row, at) {
    const id = row.dataset.openDossier;
    if (!this.items.has(id) || !this.readCurrent()) return;
    this.activeMenu?.close(false);
    const request = this.menuRequest = Symbol();
    const current = () => this.menuRequest === request && this.readCurrent() && row.isConnected && this.items.has(id);
    Promise.resolve(this.menu(id, row, at, current)).then(menu => {
      if (current()) this.activeMenu = menu;
      else menu?.close(false);
    }).catch(this.failed);
  }

  async land(id) {
    if (!this.items.has(id) || !this.readCurrent()) return;
    this.close(false);
    await this.jump(id);
  }

  paint() {
    if (this.rail && !this.filtered) {
      const { part } = this.rail;
      const count = this.count ?? '';
      if (part.sum.textContent !== String(count)) part.sum.textContent = count;
    }
    if (this.popList) this.paintList(this.popList);
    if (this.rail && !this.filtered) this.paintList(this.rail.list);
    if (this.popup?.open && !this.media.matches) this.position();
  }

  paintList(view) {
    const { list, rows, note, more } = view;
    const label = `Open dossiers${this.count === undefined ? '' : ', ' + this.count}`;
    if (list.getAttribute('aria-label') !== label) list.setAttribute('aria-label', label);
    let next = list.firstElementChild;
    const removed = new Set(rows.keys());
    for (const row of this.items.values()) {
      const id = row.root_id;
      removed.delete(id);
      if (!rows.has(id)) rows.set(id, this.makeRow(id));
      const controls = rows.get(id);
      paintDossierListRow(controls, row, this.current === row.root_id, { starInTitle: true });
      if (controls.item !== next) list.insertBefore(controls.item, next);
      next = controls.item.nextElementSibling;
    }
    const active = this.doc.activeElement;
    let lostFocus = false;
    for (const id of removed) {
      const { item, button } = rows.get(id);
      const menu = this.activeMenu?.anchor === button ? this.activeMenu : null;
      lostFocus ||= this.tag && (item.contains(active) || menu?.root.contains(active));
      menu?.close(false);
      item.remove();
      rows.delete(id);
    }
    if (lostFocus && view.box.isConnected && this.doc.activeElement === this.doc.body) {
      (list.querySelector('button') ?? this.rail?.part.disclosure)?.focus({ preventScroll: true });
    }
    const remaining = Math.max(0, (this.listCount ?? 0) - this.items.size);
    const loadingMore = Boolean(this.moreRequest) && !this.error;
    const loadingFirst = !this.items.size && this.count !== 0 && (this.busy || this.count === undefined);
    const words = this.error ? 'Could not load open dossiers.' : loadingMore ? `Loading ${remaining} more…` :
      loadingFirst ? 'Loading open dossiers…' : !this.items.size && this.count === 0 ? (this.tag ? noTagMatches(this.tag) : 'No open dossiers.') : '';
    if (view.words !== words) { view.words = words; showLine(note, words); }
    more.hidden = loadingMore || !this.error && this.cursor === null;
    const moreWords = this.error ? 'Try again' : `Show ${remaining} more`;
    if (!more.hidden && more.textContent !== moreWords) more.textContent = moreWords;
  }

  makeRow(id) {
    const item = element(this.doc, 'li');
    const controls = makeDossierListRow(this.doc, 'button');
    controls.button.type = 'button';
    controls.button.dataset.openDossier = id;
    controls.button.onclick = () => this.land(id).catch(this.failed);
    item.append(controls.button);
    return { item, ...controls };
  }

  setCurrent(id) {
    this.filtered?.setCurrent(id);
    if (!id || this.current === id) return;
    for (const view of [this.popList, this.rail?.list]) {
      view?.rows.get(this.current)?.button.removeAttribute('aria-current');
      view?.rows.get(id)?.button.setAttribute('aria-current', 'true');
    }
    this.current = id;
  }

  observeSections(sections) {
    for (const [node] of this.sections) if (!sections.has(node)) {
      this.observer?.unobserve(node); this.atLine.delete(node);
    }
    for (const [node] of sections) if (!this.sections.has(node)) this.observer?.observe(node);
    this.sections = sections;
  }

  watchSections() {
    this.observer?.disconnect();
    this.atLine.clear();
    if (!this.win.IntersectionObserver) return;
    const height = this.win.innerHeight, third = Math.round(height / 3);
    this.observer = new this.win.IntersectionObserver(entries => {
      for (const entry of entries) {
        if (entry.isIntersecting && this.sections.has(entry.target)) this.atLine.add(entry.target);
        else this.atLine.delete(entry.target);
      }
      for (const [node, id] of this.sections) if (this.atLine.has(node)) {
        this.setCurrent(id);
        break;
      }
    }, { rootMargin: `-${third}px 0px -${Math.max(0, height - third - 2)}px 0px` });
    for (const [node] of this.sections) this.observer.observe(node);
  }

  clear() {
    this.filtered?.clear();
    this.close(false);
    this.activeMenu?.close(false);
    this.menuRequest = null;
    this.epoch++;
    this.items.clear();
    this.cursor = null;
    this.moreRequest = null;
    this.count = undefined;
    this.listCount = undefined;
    this.countAt = -1;
    this.busy = false;
    this.dirty = true;
    this.error = null;
    if (this.button) this.button.hidden = true;
    this.paint();
  }

  dispose() {
    this.clear();
    this.observer?.disconnect();
    this.filtered?.dispose();
    this.rail?.list.cancelMenu();
    if (this.railOnly) { this.rail?.list.box.remove(); return; }
    this.doc.removeEventListener('pointerdown', this.onPointer, true);
    this.doc.removeEventListener('keydown', this.onKey);
    this.doc.removeEventListener('visibilitychange', this.onVisibility);
    this.win.removeEventListener('resize', this.onResize);
    this.media.removeEventListener?.('change', this.onMedia);
  }
}
