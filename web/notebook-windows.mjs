import { DeckPage } from './deck-page.mjs';
import { FloatingWindow, raiseWindowGroup } from './floating-window.mjs';
import { openNotebookMenu } from './notebook-menu.mjs';
import { readNotebookChanges } from './notebook-sheet.mjs';
import { NotebookStart, notebookWriting } from './quick-create.mjs';
import { routeHref } from './topic-navigation.mjs';
import { cardText, textCard } from './deck.mjs';
import { timeNode } from './times.mjs';
import { WritingInput } from './writing-input.mjs';
import { hasTitle } from './creation.mjs';

const desktopQuery = '(min-width: 761px) and (pointer: fine)';
const windowLimit = 6;
const geometryLifetime = 30 * 24 * 60 * 60 * 1000;

function node(doc, tag, className, words = '') {
  const element = doc.createElement(tag);
  element.className = className;
  element.textContent = words;
  if (tag === 'button') element.type = 'button';
  return element;
}

export function notebookDraftKey(event, create, title = false) {
  if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return false;
  const finish = title ? event.key === 'Enter'
    : event.key === 'Escape' || event.key === 'Enter' && (event.metaKey || event.ctrlKey);
  if (!finish) return false;
  event.preventDefault();
  event.stopPropagation();
  if (!event.repeat) void create(title);
  return true;
}

function closeKey(event, doc) {
  return event.key === 'Escape' && !event.repeat && !event.defaultPrevented && !event.isComposing && event.keyCode !== 229 &&
    !doc.querySelector('.message-menu-list');
}

class NotebookWindow {
  constructor(owner, { id, opener, saved, scope }) {
    Object.assign(this, { owner, id, opener, scope });
    const { win, doc, layer } = owner;
    this.touch = !id && !owner.desktop.matches;
    const offset = owner.windows.size * 24;
    const width = Math.min(650, Math.round(win.innerWidth * .65));
    const box = opener?.getBoundingClientRect();
    const state = saved ?? { x: box ? Math.max(0, box.left - width - 18) : (win.innerWidth - width) / 2 + offset,
      y: box ? Math.max(0, box.top - 8) : 68 + offset, width, height: Math.min(590, win.innerHeight * .8) };
    const frame = this.frame = new FloatingWindow({
      layer, label: id ? 'Notebook page' : 'New page', saved: state, wholeHeader: true, escape: false, moveable: !this.touch,
      onClose: () => this.requestClose(), onMore: anchor => this.more(anchor),
      changed: persist => owner.changed(persist),
    });
    frame.panel.classList.add('notebook-window');
    frame.closeButton.setAttribute('aria-label', 'Close, keeping your writing');
    frame.more.setAttribute('aria-label', 'This page');
    this.heading = node(doc, 'h2', 'notebook-window-heading', id ? 'Notebook page' : '');
    this.saved = node(doc, 'span', 'notebook-window-saved');
    this.saved.setAttribute('role', 'status');
    this.add = node(doc, 'button', 'floating-window-action notebook-window-add', '+');
    this.add.setAttribute('aria-label', 'New card (Return)');
    this.add.onclick = () => this.page?.start();
    frame.header.insertBefore(this.heading, frame.more);
    frame.header.insertBefore(this.saved, frame.more);
    frame.header.insertBefore(this.add, frame.more);
    this.link = node(doc, 'a', 'notebook-window-open', 'Open page ›');
    this.link.addEventListener('click', event => {
      if (!this.page || event.button || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
      event.preventDefault();
      void this.owner.openFull(this.page);
    });
    frame.footer.append(this.link);
    if (this.touch) {
      this.dialog = node(doc, 'dialog', 'notebook-window-mobile');
      this.dialog.setAttribute('aria-label', 'New page');
      this.dialog.append(frame.panel);
      frame.closeButton.textContent = '‹ Back';
      frame.closeButton.setAttribute('aria-label', 'Back, keeping your writing');
      frame.header.prepend(frame.closeButton);
      this.dialog.addEventListener('cancel', event => { event.preventDefault(); });
      doc.body.append(this.dialog);
      this.dialog.showModal();
      frame.panel.dataset.folded = 'false';
    } else {
      layer.append(frame.panel);
      frame.raise();
    }
    frame.layout = () => {
      const unfolding = this.folded && !frame.state.folded;
      this.folded = frame.state.folded;
      this.paint();
      if (unfolding && this.page) void owner.refreshEntry(this);
    };
    frame.place();
  }

  paint() {
    const { frame, page } = this;
    const folded = !this.touch && frame.state.folded;
    frame.title.hidden = !folded;
    this.heading.hidden = folded;
    this.saved.hidden = folded;
    this.add.hidden = folded || !page?.writing?.base || page.readOnly || page.mode !== 'cards';
    this.add.disabled = Boolean(page?.writing?.actionPending || page?.writing?.actionRunning);
    frame.more.hidden = folded || !page?.writing?.pageState;
    const title = page?.writing?.value?.title;
    if (title) {
      frame.setName(title);
      this.link.href = this.owner.href(page);
    }
    this.link.hidden = !title;
    const first = page?.deck.cards[0];
    frame.byline.textContent = first ? ' · ' + (first.title || first.words).split('\n')[0] : '';
  }

  status(page, words, state, again) {
    const compact = state === 'saved' || state === 'saving';
    DeckPage.prototype.say.call(page, compact ? '' : words, compact ? null : state, again);
    if (state === 'saved' && page.writing?.base && this.savedRevision !== page.writing.base.revision) {
      this.savedRevision = page.writing.base.revision;
      this.savedAt = Date.now();
    }
    this.saved.replaceChildren(...(state === 'saving' ? ['Saving…'] :
      state === 'saved' && this.savedAt ? [timeNode(this.savedAt, this.owner.doc)] : []));
  }

  async load(options) {
    const { frame, owner } = this;
    const focusFrom = owner.doc.activeElement;
    const replacedFocus = frame.panel.contains(focusFrom);
    frame.panel.dataset.notebookPage = this.id;
    const host = node(owner.doc, 'section', 'deck-page notebook-sheet-page notebook-window-page');
    host.setAttribute('aria-label', 'Notebook page');
    frame.body.replaceChildren(host);
    const page = this.page = owner.make(this.id, host, {
      title: this.heading, eyebrow: node(owner.doc, 'span', ''), description: node(owner.doc, 'span', ''),
    }, options.mode ?? 'cards', () => owner.close(this, { deleted: true }));
    page.changes = node(owner.doc, 'div', 'notebook-sheet-changes');
    page.changes.hidden = true;
    host.prepend(page.changes);
    page.keyScope = target => frame.panel.contains(target);
    page.keepOutsideFocus = true;
    page.menuCurrent = () => this.current();
    page.menuExtras = place => place === 'afterImage' ? [this.fullPageItem()] : [];
    page.surfaceChanged = () => this.paint();
    page.presentStatus = (...args) => this.status(page, ...args);
    frame.more.replaceWith(page.more);
    frame.more = page.more;
    frame.more.classList.add('floating-window-action');
    frame.more.onclick = () => this.more(frame.more);
    frame.footer.prepend(page.keys);
    page.bar.replaceChildren(page.count);
    this.paint();
    try {
      const loaded = await page.load(options.initialSource);
      if (!this.current()) return false;
      this.paint();
      if (loaded && options.card) page.pickCardId(options.card);
      const active = owner.doc.activeElement;
      const focusHere = active === focusFrom || frame.panel.contains(active) ||
        replacedFocus && !focusFrom.isConnected && active === owner.doc.body;
      if (!options.saved && !frame.state.folded && focusHere) {
        if (loaded && options.write === 'first' && !page.readOnly) page.focusAfterRename();
        else if (loaded && options.write === 'new' && !page.base.body && !page.readOnly) page.start();
        else this.focus();
      }
      if (loaded) owner.saw(this);
      return loaded;
    } catch (error) {
      if (this.current()) page.say(error.message, 'attention', () => page.load());
      return false;
    }
  }

  current() { return !this.closed && this.owner.current(); }

  focus() {
    if (!this.touch) { this.frame.raise(); this.owner.changed(); }
    if (this.frame.state.folded) this.frame.title.focus({ preventScroll: true });
    else (this.page?.editing?.field ?? this.page?.titleControl ?? this.titleInput ?? this.frame.closeButton)
      .focus({ preventScroll: true });
  }

  fullPageItem() {
    return { key: 'fullpage', label: 'Open page ›', glyph: 'openpage', act: () => this.owner.openFull(this.page) };
  }

  more(anchor) {
    if (!this.page) return;
    const items = this.page.menuItems();
    items.push({ key: 'front', label: 'Bring all windows to front', glyph: 'up',
      act: () => { raiseWindowGroup(this.owner.layer, this.frame.panel); this.owner.changed(); } });
    this.menu = openNotebookMenu({ anchor, items, label: 'This page', doc: this.owner.doc, win: this.owner.win, selectRow: false });
  }

  startDraft({ words = '', attachments = [], images = [], accepted = null, kept = null }) {
    const { doc } = this.owner;
    this.starter = new NotebookStart({ api: this.owner.api, bootstrap: this.owner.bootstrap, scope: this.scope });
    this.starter.pending = kept?.pending ?? null;
    this.attachments = attachments;
    this.images = images;
    this.accepted = accepted;
    this.titleInput = node(doc, 'input', 'notebook-rename');
    this.titleInput.setAttribute('aria-label', 'Page title');
    this.titleInput.placeholder = 'Page title';
    this.titleInput.value = kept?.title ?? '';
    this.heading.replaceChildren(this.titleInput);
    const card = node(doc, 'div', 'deck-card deck-writing notebook-window-first');
    this.cardInput = node(doc, 'textarea', 'deck-editor');
    this.cardInput.setAttribute('aria-label', 'First card');
    this.cardInput.setAttribute('autocomplete', 'off');
    this.cardInput.value = words;
    this.cardInput.rows = 2;
    card.append(this.cardInput);
    this.frame.body.append(card);
    const input = new WritingInput({ field: this.cardInput });
    const remember = () => this.rememberDraft();
    const editing = () => { this.discardPrompt(false); remember(); };
    this.titleInput.addEventListener('input', editing);
    this.cardInput.addEventListener('input', editing);
    const create = focusCard => this.createPage(focusCard);
    this.titleInput.addEventListener('keydown', event => notebookDraftKey(event, create, true));
    this.cardInput.addEventListener('keydown', event => {
      if (event.isComposing || event.keyCode === 229) return;
      if (!notebookDraftKey(event, create) && !input.writingKey(event)) input.indentKey(event);
    });
    if (this.touch) {
      const done = node(doc, 'button', 'notebook-draft-done', 'Done');
      done.onclick = () => this.createPage(false);
      this.frame.footer.prepend(done);
    }
    this.cardInput.focus();
    this.cardInput.setSelectionRange(words.length, words.length);
    return remember();
  }

  rememberDraft() {
    const { titleInput, cardInput, attachments, images, starter, scope } = this;
    return this.owner.keepDraft({ scope, title: titleInput.value, words: cardInput.value,
      attachments, images, pending: starter.pending });
  }

  async createPage(focusCard) {
    if (!this.current() || this.busy) return;
    const words = this.cardInput.value;
    const content = notebookWriting(words, 'note-card', this.images);
    const title = hasTitle(this.titleInput.value) ? this.titleInput.value.trim() : textCard(words).title;
    if (!hasTitle(title)) {
      if (!hasTitle(words) && !this.attachments.length) return this.owner.close(this);
      this.draftStatus('Type the page’s title to keep this card.');
      this.titleInput.focus();
      return;
    }
    this.busy = this.titleInput.readOnly = this.cardInput.readOnly = true;
    this.draftStatus('Saving…');
    try {
      const sending = this.starter.create(title, hasTitle(words) || this.images.length ? content.body : '', this.attachments);
      this.rememberDraft();
      const id = await sending;
      if (!this.current()) return;
      this.id = id;
      this.owner.keepDraft(null);
      try { await this.accepted?.(); }
      finally { await this.owner.made(this, { focusCard }); }
    } catch (error) {
      if (this.current()) {
        if (this.page) this.page.say(error.message, 'attention');
        else { this.draftStatus(error.message); if (!this.id) this.rememberDraft(); }
      }
    } finally {
      this.busy = this.titleInput.readOnly = this.cardInput.readOnly = false;
    }
  }

  draftStatus(words) {
    this.draftNotice ??= node(this.owner.doc, 'span', 'notebook-draft-notice');
    this.draftNotice.setAttribute('role', 'status');
    this.draftNotice.textContent = words;
    if (!this.draftNotice.isConnected) this.frame.footer.prepend(this.draftNotice);
  }

  requestClose() {
    if (this.id) return this.owner.close(this);
    if (this.busy || this.starter?.pending) {
      this.draftStatus('Finish confirming this page before closing it.');
      return;
    }
    if (hasTitle(this.titleInput.value) || hasTitle(this.cardInput.value) || this.attachments.length) this.discardPrompt(true);
    else this.owner.close(this);
  }

  discardPrompt(show) {
    if (!show || this.discard) {
      if (!show) { this.discard?.remove(); this.discard = null; }
      return;
    }
    const { doc } = this.owner;
    const discard = this.discard = node(doc, 'div', 'notebook-draft-discard');
    const keep = node(doc, 'button', '', 'Keep editing');
    const remove = node(doc, 'button', '', 'Discard');
    keep.onclick = () => { this.discardPrompt(false); this.cardInput.focus(); };
    remove.onclick = () => this.owner.close(this);
    discard.append('Discard this page?', keep, remove);
    this.frame.footer.prepend(discard);
    keep.focus();
  }
}

export class NotebookWindows {
  constructor({ layer, api, bootstrap, scope, make, current, openFull, openMobile, open: openCreated, read, readPage, readSource, created }) {
    Object.assign(this, { layer, api, bootstrap, make, current, openFull, openMobile, openCreated, read, readPage, readSource, created });
    this.doc = layer.ownerDocument;
    this.win = this.doc.defaultView;
    this.desktop = this.win.matchMedia(desktopQuery);
    const { authority_id, authority_epoch } = bootstrap.authority;
    const identity = JSON.stringify([bootstrap.instance_id, bootstrap.actor, authority_id, authority_epoch, scope]);
    this.storageKey = 'theseus-notebook-windows:' + identity;
    this.draftKey = 'theseus-notebook-start:' + identity;
    this.windows = new Map();
    this.leaving = new Map();
    this.listeners = new AbortController();
    const options = { signal: this.listeners.signal };
    this.win.addEventListener('resize', () => {
      if (this.desktop.matches) {
        for (const entry of this.windows.values()) entry.frame.place();
        this.draft?.frame.place();
        this.changed();
      }
    }, options);
    this.desktop.addEventListener('change', () => {
      for (const entry of this.windows.values()) entry.frame.panel.hidden = !this.desktop.matches;
      if (this.draft && !this.draft.touch) this.draft.frame.panel.hidden = !this.desktop.matches;
    }, options);
    this.win.addEventListener('keydown', event => {
      if (!closeKey(event, this.doc)) return;
      const open = [...this.windows.values(), this.draft].find(entry => entry?.frame.panel.contains(event.target));
      if (!open) return;
      event.preventDefault(); event.stopPropagation(); open.requestClose();
    }, options);
    this.win.addEventListener('focus', () => this.refresh(), options);
    this.doc.addEventListener('visibilitychange', () => {
      if (this.doc.visibilityState === 'visible') void this.refresh();
    }, options);
  }

  href(page) { return routeHref({ kind: 'cards', id: page.item, ...(page.mode === 'text' && { view: 'text' }) }); }

  async open(id, options = {}) {
    if (!this.current() || !this.desktop.matches) return false;
    const existing = this.windows.get(id);
    if (existing) {
      if (!options.saved) existing.focus();
      await existing.loading;
      if (!existing.current()) return false;
      if (options.mode) existing.page.switchView(options.mode);
      if (options.card) existing.page.pickCardId(options.card);
      return existing.loading;
    }
    if (this.windows.size >= windowLimit) return false;
    await this.leaving.get(id)?.settle;
    if (!this.current() || !this.desktop.matches) return false;
    if (this.windows.has(id)) return this.open(id, options);
    const entry = new NotebookWindow(this, { id, ...options });
    this.windows.set(id, entry);
    entry.loading = entry.load(options);
    this.changed();
    return entry.loading;
  }

  start(scope, options = {}) {
    if (!this.current()) return false;
    if (this.draft) { this.draft.focus(); return false; }
    const { opener } = options;
    const entry = this.draft = new NotebookWindow(this, { opener, scope });
    const kept = options.kept;
    const persisted = entry.startDraft({ ...options, ...(kept && { words: kept.words, attachments: kept.attachments, images: kept.images }) });
    if (!persisted && (options.words || options.attachments?.length)) {
      void this.close(entry);
      throw Error('The Notebook draft could not be kept here. Your composer still has the writing.');
    }
    return entry;
  }

  async made(entry, { focusCard }) {
    const { id, opener } = entry;
    this.created(id, entry.scope);
    this.draft = null;
    if (entry.touch || !this.desktop.matches) {
      entry.dialog?.remove();
      entry.frame.panel.remove();
      entry.closed = true;
      return this.openCreated({ id, write: focusCard ? 'first' : null }, opener);
    }
    entry.frame.body.replaceChildren();
    entry.frame.footer.replaceChildren(entry.link);
    this.windows.set(id, entry);
    entry.loading = entry.load({ write: focusCard ? 'first' : null });
    this.changed();
    return entry.loading;
  }

  keepDraft(value) {
    try {
      if (value) this.win.sessionStorage.setItem(this.draftKey, JSON.stringify(value));
      else this.win.sessionStorage.removeItem(this.draftKey);
      return true;
    } catch { return false; }
  }

  async close(entry, { deleted = false, preserve = false } = {}) {
    if (!entry || entry.closed) return;
    const page = entry.page;
    if (page && !deleted && !preserve && this.current()) {
      if (page.renameSeen) void page.endRename(true);
      page.save(); page.textEdited();
    }
    entry.closed = true;
    entry.menu?.close(false);
    entry.dialog?.remove();
    entry.frame.panel.remove();
    if (page) {
      this.windows.delete(entry.id);
      const settle = Promise.resolve(entry.loading).then(() => !deleted && !preserve && this.current() && page.writing?.flush()).catch(() => {}).finally(() => {
        page.close();
        this.leaving.delete(entry.id);
      });
      this.leaving.set(entry.id, { page, settle });
    } else if (entry === this.draft) {
      this.draft = null;
      if (!preserve) this.keepDraft(null);
    }
    if (!preserve && entry.opener?.isConnected) entry.opener.focus({ preventScroll: true });
    if (!preserve) this.changed();
  }

  async keepRenames() {
    for (const { page } of this.windows.values()) {
      if (!this.current()) return;
      if (page?.hasPendingRename && !await page.endRename(true, { focus: false }))
        throw Error('Keep this page open until the Notebook title is safely saved.');
    }
  }

  holds() {
    const current = this.current();
    return Boolean(this.draft?.busy || [...this.windows.values(), ...this.leaving.values()].some(({ page }) =>
      page?.writing?.journalPending || page?.writing?.journalError || current && page?.hasPendingRename));
  }

  async saw(entry) {
    const base = entry.page?.writing?.base, source = base?.source, revision = base?.revision;
    if (!entry.current() || entry.refreshing || entry.frame.state.folded || entry.frame.panel.hidden ||
        !source || revision <= (entry.readAt ?? 0)) return;
    if (this.doc.visibilityState !== 'visible' || !this.doc.hasFocus()) return;
    const opening = entry.readAt === undefined;
    entry.readAt = revision;
    if (base.own && !opening) return;
    const live = () => entry.current() && entry.readAt === revision;
    const say = words => {
      if (!live()) return;
      entry.page.say(words, 'attention', () => { entry.readAt = undefined; return this.saw(entry); });
    };
    let since;
    try { since = await this.readPage(source); }
    catch (error) { say(error.message); return; }
    if (!opening || since == null || !live()) return;
    const changes = await readNotebookChanges(this.doc, source, since, this.readSource, live,
      (tag, name, words) => node(this.doc, tag, name, words), say);
    if (!changes || !live()) return;
    entry.page.changes.replaceChildren(changes);
    entry.page.changes.hidden = false;
  }

  refreshEntry(entry) {
    entry.refreshing ??= (async () => {
      await entry.loading;
      if (!entry.current() || entry.frame.state.folded) return true;
      try { return await entry.page.load(); }
      catch (error) {
        if (entry.current()) entry.page.say(error.message, 'attention', () => this.refreshEntry(entry));
        return false;
      }
    })().finally(() => { entry.refreshing = null; this.saw(entry); });
    return entry.refreshing;
  }

  readView(name, args) {
    const reads = this.batchReads;
    if (!reads || !['memory_items', 'topic_messages'].includes(name)) return this.read(name, args);
    const key = JSON.stringify([name, args]);
    if (!reads.has(key)) reads.set(key, this.read(name, args));
    return reads.get(key);
  }

  async refresh() {
    if (!this.current() || !this.desktop.matches) return true;
    if (this.batch) return this.batch;
    this.batchReads = new Map();
    this.batch = Promise.all([...this.windows.values()].map(entry => this.refreshEntry(entry)))
      .then(states => states.every(state => state !== false))
      .finally(() => { this.batchReads = this.batch = null; });
    return this.batch;
  }

  refreshTalks() {
    if (!this.current() || !this.desktop.matches) return true;
    return Promise.all([...this.windows.values()].filter(entry => !entry.frame.state.folded && entry.page?.talks.size)
      .map(entry => entry.page.loadTalks()));
  }

  changed(save = true) {
    for (const entry of this.windows.values()) this.saw(entry);
    if (!save || this.restoring || !this.current() || !this.desktop.matches) return;
    try {
      const records = [...this.windows.values()].sort((a, b) => Number(a.frame.panel.style.zIndex) - Number(b.frame.panel.style.zIndex))
        .map(({ id, frame, page }) => ({ id, state: frame.state, mode: page?.mode, seen: Date.now() }));
      this.win.sessionStorage.setItem(this.storageKey, JSON.stringify(records));
    } catch { /* Local storage is optional. */ }
  }

  async restore() {
    if (!this.current()) return;
    let saved, draft;
    try {
      saved = JSON.parse(this.win.sessionStorage.getItem(this.storageKey));
      draft = JSON.parse(this.win.sessionStorage.getItem(this.draftKey));
    } catch { return; }
    if (this.desktop.matches && !this.windows.size && Array.isArray(saved)) {
      this.restoring = true;
      try {
        const jobs = saved.slice(0, windowLimit).filter(record => record?.seen > Date.now() - geometryLifetime &&
          typeof record.id === 'string' && record.state &&
          ['x', 'y', 'width', 'height'].every(key => Number.isFinite(record.state[key])));
        await Promise.all(jobs.map(({ id, state, mode }) => this.open(id, { saved: state, mode: mode === 'text' ? 'text' : 'cards' })));
      } finally { this.restoring = false; }
    }
    if (!this.draft && this.validDraft(draft)) this.start(draft.scope, { kept: draft });
  }

  validDraft(draft) {
    if (!draft || !['topic', 'workspace'].includes(draft.scope?.kind) || typeof draft.scope.id !== 'string' ||
        typeof draft.title !== 'string' || typeof draft.words !== 'string' ||
        !Array.isArray(draft.attachments) || !Array.isArray(draft.images)) return false;
    const request = draft.pending;
    if (!request) return hasTitle(draft.title) || hasTitle(draft.words) || Boolean(draft.attachments.length);
    const { authority_id, authority_epoch } = this.bootstrap.authority;
    const authority = request.expected?.authority, scope = request.target?.owner_scope;
    return request.v === 1 && request.kind === 'memory.create' && request.instance_id === this.bootstrap.instance_id &&
      typeof request.operation_id === 'string' && typeof request.target?.item_id === 'string' &&
      scope?.kind === draft.scope.kind && scope.id === draft.scope.id &&
      authority?.authority_id === authority_id && authority.authority_epoch === authority_epoch &&
      typeof request.args?.title === 'string' && typeof request.args.body === 'string' && Array.isArray(request.args.attachments);
  }

  dispose() {
    this.listeners.abort();
    this.clear();
  }

  clear() {
    for (const entry of this.windows.values()) void this.close(entry, { preserve: true });
    if (this.draft) void this.close(this.draft, { preserve: true });
  }
}
