import { DeckPage } from './deck-page.mjs';
import { clamp, FloatingWindow, raiseWindowGroup } from './floating-window.mjs';
import { openNotebookMenu } from './notebook-menu.mjs';
import { readNotebookChanges } from './notebook-sheet.mjs';
import { NotebookStart, notebookWriting } from './quick-create.mjs';
import { routeHref } from './topic-navigation.mjs';
import { cardText, findCard, textCard } from './deck.mjs';
import { timeNode } from './times.mjs';
import { WritingInput } from './writing-input.mjs';
import { hasTitle } from './creation.mjs';
import { glyph } from './glyphs.mjs';
import { ActorStarChanges } from './freshness.mjs';

const desktopQuery = '(min-width: 761px) and (pointer: fine)';
const windowLimit = 6;
const geometryLifetime = 30 * 24 * 60 * 60 * 1000;

function savedWindows(win, key) {
  try {
    const records = JSON.parse(win.sessionStorage.getItem(key));
    if (!Array.isArray(records)) return [];
    const earliest = Date.now() - geometryLifetime;
    return records.slice(0, windowLimit).filter(record => record?.seen > earliest &&
      typeof record.id === 'string' && record.state &&
      ['x', 'y', 'width', 'height'].every(name => Number.isFinite(record.state[name])));
  } catch { return []; }
}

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
  if (!event.repeat) void create();
  return true;
}

function closeKey(event, doc) {
  return event.key === 'Escape' && !event.repeat && !event.defaultPrevented && !event.isComposing && event.keyCode !== 229 &&
    !doc.querySelector('.message-menu-list');
}

function removePanel(entry) {
  if (entry.dockedDraft) entry.dialog.parentElement?.removeAttribute('data-notebook-draft-docked');
  entry.dialog?.remove();
  entry.frame.panel.remove();
}

class NotebookWindow {
  constructor(owner, { id, opener, saved, scope, point, acrossTopics = false, bottomRight = false, dockedDraft = false }) {
    Object.assign(this, { owner, id, opener, scope, acrossTopics });
    const { win, doc, layer } = owner;
    this.touch = !id && !owner.desktop.matches;
    this.dockedDraft = !id && !this.touch && dockedDraft;
    const offset = owner.windows.size * 24;
    const width = Math.min(650, Math.round(win.innerWidth * .65));
    const box = opener?.getBoundingClientRect();
    const height = Math.min(590, win.innerHeight * .8);
    const state = saved ?? { x: box ? Math.max(0, box.left - width - 18) : (win.innerWidth - width) / 2 + offset,
      y: box ? Math.max(0, box.top - 8) : 68 + offset, width, height };
    if (point) Object.assign(state, { x: point.x - 8, y: point.y - 8, folded: false });
    else if (bottomRight && !saved) Object.assign(state, { x: win.innerWidth - width - 24, y: win.innerHeight - height - 24 });
    const frame = this.frame = new FloatingWindow({
      layer, label: id ? 'Notebook page' : 'New page', saved: state, wholeHeader: true, escape: false,
      moveable: !this.touch && !this.dockedDraft,
      onClose: () => this.requestClose(), onMore: anchor => this.more(anchor),
      changed: persist => owner.changed(persist),
    });
    frame.panel.classList.add('notebook-window');
    frame.closeButton.setAttribute('aria-label', 'Close, keeping your writing');
    frame.more.setAttribute('aria-label', 'This page');
    this.heading = node(doc, 'h2', 'notebook-window-heading', id ? 'Notebook page' : '');
    this.topicLabel = node(doc, 'span', 'floating-window-byline notebook-window-topic');
    this.topicLabel.hidden = true;
    this.saved = node(doc, 'span', 'notebook-window-saved');
    this.saved.setAttribute('role', 'status');
    this.add = node(doc, 'button', 'floating-window-action notebook-window-add', '+');
    this.add.setAttribute('aria-label', 'New card (Return)');
    this.add.onclick = () => this.page?.start();
    this.dock = node(doc, 'button', 'floating-window-action notebook-window-dock');
    this.dock.setAttribute('aria-label', 'Dock beside the feed');
    this.dock.append(glyph('layout', doc));
    this.dock.addEventListener('mousedown', event => event.preventDefault());
    this.dock.onclick = () => owner.dock?.(this);
    frame.header.insertBefore(this.heading, frame.more);
    frame.header.insertBefore(this.topicLabel, frame.more);
    frame.header.insertBefore(this.saved, frame.more);
    frame.header.insertBefore(this.add, frame.more);
    frame.header.insertBefore(this.dock, frame.more);
    this.link = node(doc, 'a', 'notebook-window-open', 'Open page ›');
    this.link.addEventListener('click', event => {
      if (!this.page || event.button || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
      event.preventDefault();
      void this.owner.openFull(this.page);
    });
    frame.footer.append(this.link);
    if (this.touch || this.dockedDraft) {
      const dialogClass = this.touch ? 'notebook-window-mobile' : 'notebook-sheet-dialog notebook-mode notebook-draft-sheet';
      this.dialog = node(doc, 'dialog', dialogClass);
      this.dialog.setAttribute('aria-label', 'New page');
      this.dialog.append(frame.panel);
      if (this.touch) {
        frame.closeButton.textContent = '‹ Back';
        frame.closeButton.setAttribute('aria-label', 'Back, keeping your writing');
        frame.header.prepend(frame.closeButton);
      }
      this.dialog.addEventListener('cancel', event => { event.preventDefault(); });
      let outside = false;
      this.dialog.addEventListener('pointerdown', event => { outside = event.target === this.dialog; });
      this.dialog.addEventListener('click', event => {
        if (outside && event.target === this.dialog) this.requestClose();
        outside = false;
      });
      doc.body.append(this.dialog);
      if (this.touch) this.dialog.showModal(); else this.placeDraft();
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

  placeDraft() {
    if (!this.dockedDraft || this.closed) return;
    const docked = this.owner.wide.matches;
    if (this.dialog.open && this.dialog.classList.contains('notebook-docked') === docked) return;
    const focus = this.owner.doc.activeElement;
    if (this.dialog.open) this.dialog.close();
    this.dialog.classList.toggle('notebook-docked', docked);
    if (docked) this.dialog.show(); else this.dialog.showModal();
    // A draft can become a page or be discarded. It must never clear the
    // saved sheet's independent notebook-docked class.
    this.owner.doc.body.toggleAttribute('data-notebook-draft-docked', docked);
    if (this.dialog.contains(focus)) focus.focus({ preventScroll: true });
  }

  paint() {
    const { frame, page } = this;
    const folded = !this.touch && frame.state.folded;
    frame.title.hidden = !folded;
    this.heading.hidden = folded;
    this.saved.hidden = folded;
    this.add.hidden = folded || !page?.writing?.base || page.readOnly || page.mode !== 'cards';
    this.add.disabled = Boolean(page?.writing?.actionPending || page?.writing?.actionRunning);
    this.dock.hidden = folded || !page?.writing?.base || !this.owner.wide.matches || !this.owner.dock;
    frame.more.hidden = folded || !page?.writing?.pageState;
    const title = page?.writing?.value?.title;
    if (title) {
      frame.setName(title);
      this.link.href = this.owner.href(page);
    }
    this.link.hidden = !title;
    const first = page?.deck.cards[0];
    frame.byline.textContent = first ? ' · ' + (first.title || first.words).split('\n')[0] : '';
    this.paintTopic();
  }

  paintTopic() {
    const scope = this.acrossTopics && this.page?.ownerScope?.(), room = this.page?.room;
    const title = scope?.kind === 'topic' && scope.id !== this.owner.currentTopic() && room?.topicId === scope.id
      ? room.title : null;
    this.topicLabel.textContent = title ? ' · in ' + title : '';
    this.topicLabel.hidden = !title;
  }

  status(page, words, state, again) {
    const compact = state === 'saved' || state === 'saving';
    DeckPage.prototype.say.call(page, compact ? '' : words, compact ? null : state, again);
    if (state === 'saved' && page.writing?.base && page.lastSavedRevision !== page.writing.base.revision) {
      page.lastSavedRevision = page.writing.base.revision;
      page.lastSavedAt = Date.now();
    }
    page.saveState = state;
    this.paintSaved(page);
  }

  paintSaved(page) {
    this.saved.replaceChildren(...(page.saveState === 'saving' ? ['Saving…'] :
      page.saveState === 'saved' && page.lastSavedAt != null ? [timeNode(page.lastSavedAt, this.owner.doc)] : []));
  }

  async load(options) {
    const { frame, owner } = this;
    const focusFrom = owner.doc.activeElement;
    const replacedFocus = frame.panel.contains(focusFrom);
    frame.panel.dataset.notebookPage = this.id;
    let page = options.adopted;
    if (!page) {
      const host = node(owner.doc, 'section', 'deck-page notebook-sheet-page notebook-window-page');
      host.setAttribute('aria-label', 'Notebook page');
      page = owner.make(this.id, host, {
        title: node(owner.doc, 'span', ''), eyebrow: node(owner.doc, 'span', ''), description: node(owner.doc, 'span', ''),
      }, options.mode, () => owner.close(this, { deleted: true }));
      page.changes = node(owner.doc, 'div', 'notebook-sheet-changes');
      page.changes.hidden = true;
    }
    const wasHidden = Boolean(options.adopted?.host?.hidden);
    this.mountPage(page);
    if (options.adopted) {
      if (!frame.state.folded) {
        const starDeferred = page.hasPendingStarRefresh?.() ??
          (Boolean(page.starUnconfirmed) || (page.pendingStarVersion ?? 0) > (page.writing?.pageState?.star_revision ?? 0));
        if (wasHidden) {
          let starBatch = null;
          if (!owner.externalStarChanges() && owner.actorStars.enabled) {
            try {
              starBatch = await owner.actorStars.next();
              owner.applyActorStarBatch(starBatch);
            } catch { starBatch = null; }
          }
          try {
            const ok = await page.load?.();
            if (ok !== false) starBatch?.accept();
          } catch (error) {
            if (this.current()) page.say?.(error.message, 'attention', () => owner.refreshEntry(this));
          }
        } else if (starDeferred) {
          await page.refreshStar?.().catch(() => {});
        }
      }
      if (!this.current()) return false;
      this.paint();
      this.focus();
      if (page.kept) { page.host.scrollTop = page.kept.host; page.text.scrollTop = page.kept.text; }
      owner.saw(this);
      return true;
    }
    try {
      const loaded = await page.load(options.initialSource);
      if (!this.current()) return false;
      this.paint();
      if (loaded && options.card) page.pickCardId(options.card);
      else if (loaded && options.saved && this.acrossTopics && typeof page.recalled?.text === 'string') {
        const at = findCard(page.deck, page.recalled.text, page.recalled.at);
        if (at >= 0) {
          page.picked = at;
          page.mark();
        }
      }
      const active = owner.doc.activeElement;
      const focusHere = active === focusFrom || frame.panel.contains(active) ||
        replacedFocus && !focusFrom.isConnected && active === owner.doc.body;
      if ((!options.saved || options.point || options.bottomRight) && !frame.state.folded && focusHere) {
        if (loaded && options.write === 'first' && !page.readOnly) page.focusAfterRename();
        else if (loaded && options.write === 'new' && !page.base.body && !page.readOnly) page.focusAfterRename();
        else this.focus();
      }
      if (loaded) owner.saw(this);
      return loaded;
    } catch (error) {
      if (this.current()) page.say(error.message, 'attention', () => page.load());
      return false;
    }
  }

  mountPage(page) {
    const { frame, owner } = this;
    this.page = page;
    page.inNotebookWindow = true;
    this.heading.replaceChildren(page.header.title);
    frame.body.replaceChildren(page.host);
    page.host.hidden = false;
    page.host.classList.add('notebook-window-page');
    page.host.prepend(page.changes, page.pageNotice, page.status);
    page.more.classList.remove('sheet-glyph');
    const tools = page.host.querySelector('.notebook-tools');
    if (tools) tools.hidden = false;
    if (!page.addImage.isConnected) page.imagePanel.insertBefore(page.addImage, page.imageFile);
    page.inNotebookSheet = false;
    page.read = (name, args) => owner.readView(name, args);
    page.keyScope = target => frame.panel.contains(target);
    page.keepOutsideFocus = true;
    page.leavePane = null;
    page.closeDeleted = () => owner.close(this, { deleted: true });
    page.revisionShown = () => owner.saw(this);
    page.retryPageRead = () => {
      page.readAt = undefined;
      return owner.saw(this);
    };
    page.menuCurrent = () => this.current();
    page.starReadDeferred = () => this.frame.state.folded || this.frame.panel.hidden || !owner.desktop.matches;
    page.menuExtras = place => place === 'afterImage' ? [this.fullPageItem()] : [];
    page.surfaceChanged = () => this.paint();
    page.viewChanged = () => owner.changed();
    page.presentStatus = (...args) => this.status(page, ...args);
    frame.more.replaceWith(page.more);
    frame.more = page.more;
    frame.more.classList.add('floating-window-action');
    frame.more.onclick = () => this.more(frame.more);
    frame.footer.prepend(page.keys);
    page.bar.replaceChildren(page.count);
    this.paintSaved(page);
    this.paint();
  }

  current() { return !this.closed && this.owner.current(); }

  focus() {
    if (!this.touch && !this.dockedDraft) { this.frame.raise(); this.owner.changed(); }
    if (this.frame.state.folded) this.frame.title.focus({ preventScroll: true });
    else {
      const field = this.page?.editing?.field ?? this.page?.asking?.field ??
        (this.page?.mode === 'text' ? this.page.text : this.page?.titleControl) ?? this.titleInput;
      field?.focus({ preventScroll: true });
      if (!this.frame.panel.contains(this.owner.doc.activeElement))
        this.frame.closeButton.focus({ preventScroll: true });
    }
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
    const create = () => this.createPage();
    this.titleInput.addEventListener('keydown', event => notebookDraftKey(event, create, true));
    this.cardInput.addEventListener('keydown', event => {
      if (event.isComposing || event.keyCode === 229) return;
      if (!notebookDraftKey(event, create) && !input.writingKey(event)) input.indentKey(event);
    });
    if (this.touch) {
      const done = node(doc, 'button', 'notebook-draft-done', 'Done');
      done.onclick = create;
      this.frame.footer.prepend(done);
    }
    this.cardInput.focus();
    this.cardInput.setSelectionRange(words.length, words.length);
    return remember();
  }

  rememberDraft() {
    const { titleInput, cardInput, attachments, images, starter, scope } = this;
    return this.owner.keepDraft({ scope, title: titleInput.value, words: cardInput.value,
      attachments, images, pending: starter.pending, dockedDraft: this.dockedDraft });
  }

  async createPage() {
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
      finally { await this.owner.made(this); }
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
  constructor({ layer, api, bootstrap, scope, make, current, openFull, openMobile, open: openCreated,
    dock, read, readPage, readSource, created, currentTopic = () => null,
    sheetOwns = () => false, externalStarChanges = () => false }) {
    Object.assign(this, { layer, api, bootstrap, make, current, openFull, openMobile, openCreated, dock, read, readPage, readSource, created, currentTopic, sheetOwns, externalStarChanges });
    this.actorStars = new ActorStarChanges({ bootstrap, read: (name, args) => this.read(name, args), current: () => this.current() });
    this.doc = layer.ownerDocument;
    this.win = this.doc.defaultView;
    this.desktop = this.win.matchMedia(desktopQuery);
    this.wide = this.win.matchMedia('(min-width: 1280px)');
    const { authority_id, authority_epoch } = bootstrap.authority;
    const owner = [bootstrap.instance_id, bootstrap.actor, authority_id, authority_epoch];
    const identity = JSON.stringify([...owner, scope]);
    this.storageKey = 'theseus-notebook-windows:' + identity;
    this.draftKey = 'theseus-notebook-start:' + identity;
    this.acrossTopicsKey = 'theseus-notebook-windows:' + JSON.stringify(owner);
    this.acrossTopics = new Map(savedWindows(this.win, this.acrossTopicsKey).map(record => [record.id, record]));
    this.windows = new Map();
    this.geometry = new Map();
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
      if (this.draft && !this.draft.touch && !this.draft.dockedDraft) this.draft.frame.panel.hidden = !this.desktop.matches;
    }, options);
    this.wide.addEventListener('change', () => {
      for (const entry of this.windows.values()) entry.paint();
      this.draft?.placeDraft();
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
  canOpen(id) { return this.current() && this.desktop.matches && (this.windows.has(id) || this.windows.size < windowLimit); }
  dropBox(id, point) {
    if (!this.canOpen(id) || this.draft?.dockedDraft) return null;
    const { innerWidth, innerHeight } = this.win;
    const state = this.windows.get(id)?.frame.state;
    const width = Math.min(innerWidth - 16, state?.width ?? Math.min(650, Math.round(innerWidth * .65)));
    const height = Math.min(innerHeight - 16, state?.height ?? Math.min(590, innerHeight * .8));
    return { width, height, x: clamp(point.x, 8, innerWidth - width - 8), y: clamp(point.y, 8, innerHeight - height - 8) };
  }

  async open(id, options = {}) {
    if (!this.canOpen(id)) return false;
    const existing = this.windows.get(id);
    if (existing) {
      const cited = options.passage && !options.card;
      if (options.point) {
        Object.assign(existing.frame.state, { x: options.point.x - 8, y: options.point.y - 8, folded: false });
        existing.frame.place();
      } else if ((options.bottomRight || cited) && existing.frame.state.folded) {
        existing.frame.state.folded = false;
        existing.frame.place();
      }
      if (!options.saved) existing.focus();
      await existing.loading;
      // Unfolding starts a refresh. Let it finish rendering before locating the citation.
      if (cited && existing.refreshing) await existing.refreshing;
      if (!existing.current()) return false;
      if (options.mode) existing.page.switchView(options.mode);
      if (options.card) existing.page.pickCardId(options.card);
      if (options.acrossTopics && !existing.acrossTopics) {
        existing.acrossTopics = true;
        existing.paintTopic();
        this.changed();
      }
      return existing.loading;
    }
    const prior = this.leaving.get(id);
    if (prior) await prior.settle;
    if (!this.canOpen(id)) return false;
    if (this.windows.has(id)) return this.open(id, options);
    const previous = this.geometry.get(id);
    const saved = options.saved ?? (options.bottomRight && previous ? { ...previous, folded: false } : undefined);
    const entry = new NotebookWindow(this, { id, ...options, saved });
    this.windows.set(id, entry);
    if (!this.externalStarChanges() && this.actorStars.enabled && !this.actorStars.cursor) {
      void this.actorStars.baseline().catch(() => {});
    }
    entry.loading = entry.load(options);
    this.changed();
    return entry.loading;
  }

  start(scope, options = {}) {
    if (!this.current()) return false;
    if (this.draft) { this.draft.focus(); return false; }
    const { opener, dockedDraft } = options;
    const entry = this.draft = new NotebookWindow(this, { opener, scope, dockedDraft });
    const kept = options.kept;
    const persisted = entry.startDraft({ ...options, ...(kept && { words: kept.words, attachments: kept.attachments, images: kept.images }) });
    if (!persisted && (options.words || options.attachments?.length)) {
      void this.close(entry);
      throw Error('The Notebook draft could not be kept here. Your composer still has the writing.');
    }
    return entry;
  }

  async made(entry) {
    const { id, opener } = entry;
    this.created(id, entry.scope);
    this.draft = null;
    if (entry.touch || entry.dockedDraft || !this.desktop.matches) {
      removePanel(entry);
      entry.closed = true;
      return this.openCreated({ id, write: 'first' }, opener);
    }
    entry.frame.body.replaceChildren();
    entry.frame.footer.replaceChildren(entry.link);
    this.windows.set(id, entry);
    if (!this.externalStarChanges() && this.actorStars.enabled && !this.actorStars.cursor) {
      void this.actorStars.baseline().catch(() => {});
    }
    entry.loading = entry.load({ write: 'first' });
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

  detach(entry) {
    if (!entry?.page || this.windows.get(entry.id) !== entry) return null;
    const page = entry.page;
    page.kept = { host: page.host.scrollTop, text: page.text.scrollTop };
    this.geometry.set(entry.id, { ...entry.frame.state });
    entry.closed = true;
    entry.menu?.close(false);
    entry.frame.panel.remove();
    this.windows.delete(entry.id);
    if (entry.acrossTopics) this.acrossTopics.delete(entry.id);
    this.changed();
    return page;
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
    removePanel(entry);
    if (page) {
      if (!deleted) this.geometry.set(entry.id, { ...entry.frame.state });
      this.windows.delete(entry.id);
      if (entry.acrossTopics && !preserve) this.acrossTopics.delete(entry.id);
      const settle = Promise.resolve(entry.loading).then(() => !deleted && !preserve && this.current() && page.writing?.flush({automatic:true})).catch(() => {}).finally(() => {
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
    const page = entry.page, base = page?.writing?.base, source = base?.source, revision = base?.revision;
    if (!entry.current() || entry.refreshing || entry.frame.state.folded || entry.frame.panel.hidden ||
        !source || revision <= (page.readAt ?? 0)) return;
    if (this.doc.visibilityState !== 'visible' || !this.doc.hasFocus()) return;
    const opening = page.readAt === undefined;
    page.readAt = revision;
    if (base.own && !opening) return;
    const live = () => page.menuCurrent() && page.readAt === revision;
    const say = words => {
      if (!live()) return;
      page.say(words, 'attention', () => page.retryPageRead());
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
    if (entry.refreshing) return entry.refreshing;
    let run;
    run = (async () => {
      try {
        await entry.loading;
        if (!entry.current() || entry.frame.state.folded) return true;
        let starBatch = null;
        if (!this.batch && !this.externalStarChanges() && this.actorStars.enabled) {
          try {
            starBatch = await this.actorStars.next();
            this.applyActorStarBatch(starBatch);
          } catch { starBatch = null; }
        }
        try {
          const ok = await entry.page.load();
          if (ok !== false) starBatch?.accept();
          return ok;
        }
        catch (error) {
          if (entry.current()) entry.page.say(error.message, 'attention', () => this.refreshEntry(entry));
          return false;
        }
      } finally {
        if (entry.refreshing === run) entry.refreshing = null;
        this.saw(entry);
      }
    })();
    entry.refreshing = run;
    return run;
  }

  readView(name, args) {
    const reads = this.batchReads;
    if (!reads || !['memory_items', 'topic_messages'].includes(name)) return this.read(name, args);
    const key = JSON.stringify([name, args]);
    if (!reads.has(key)) reads.set(key, this.read(name, args));
    return reads.get(key);
  }

  applyActorStarBatch(starBatch) {
    if (!starBatch) return;
    const stars = starBatch.stars;
    if (stars === null || stars?.statusAll) {
      for (const { page } of this.windows.values()) {
        if (!page) continue;
        if (page.notePendingStarVersion) page.notePendingStarVersion(null);
        else page.starUnconfirmed = true;
      }
    }
    if (stars?.size) {
      for (const [id, version] of stars) {
        const page = this.windows.get(id)?.page;
        if (!page) continue;
        if (page.notePendingStarVersion) page.notePendingStarVersion(version);
        else if (version > (page.writing?.pageState?.star_revision ?? 0)) {
          page.pendingStarVersion = Math.max(page.pendingStarVersion ?? 0, version);
        }
      }
    }
  }

  observeMemoryStars(stars) {
    if (!this.current() || stars === undefined) return Promise.resolve(true);
    const jobs = [];
    const defer = entry => entry.frame.state.folded || entry.frame.panel.hidden || !this.desktop.matches;
    if (stars === null || stars?.statusAll) {
      for (const entry of this.windows.values()) {
        if (!entry.page) continue;
        if (defer(entry)) {
          if (entry.page.notePendingStarVersion) entry.page.notePendingStarVersion(null);
          else entry.page.starUnconfirmed = true;
        } else jobs.push(entry.page.observeStarVersion(null));
      }
    }
    if (stars?.size) {
      for (const [id, version] of stars) {
        const entry = this.windows.get(id), page = entry?.page;
        if (!page) continue;
        if (defer(entry)) {
          if (page.notePendingStarVersion) page.notePendingStarVersion(version);
          else if (Number.isSafeInteger(version) && version > (page.writing?.pageState?.star_revision ?? 0)) {
            page.pendingStarVersion = Math.max(page.pendingStarVersion ?? 0, version);
          }
        } else jobs.push(page.observeStarVersion(version));
      }
    }
    return Promise.all(jobs).then(() => true);
  }

  async refresh() {
    if (!this.current() || !this.desktop.matches) return true;
    if (this.batch) return this.batch;
    this.batchReads = new Map();
    const hasUnfolded = [...this.windows.values()].some(entry => !entry.frame.state.folded);
    const ownStars = hasUnfolded && !this.externalStarChanges() && this.actorStars.enabled;
    let run;
    run = (async () => {
      try {
        let starBatch = null;
        if (ownStars) {
          try {
            starBatch = await this.actorStars.next();
            this.applyActorStarBatch(starBatch);
          } catch { starBatch = null; }
        }
        const states = await Promise.all([...this.windows.values()].map(entry => this.refreshEntry(entry)));
        const ok = states.every(state => state !== false);
        if (ok) starBatch?.accept();
        return ok;
      } finally {
        this.batchReads = null;
        if (this.batch === run) this.batch = null;
      }
    })();
    this.batch = run;
    return run;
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
      const records = [];
      const ordered = [...this.windows.values()].sort((a, b) => Number(a.frame.panel.style.zIndex) - Number(b.frame.panel.style.zIndex));
      for (const { id, frame, page, acrossTopics } of ordered) {
        const record = { id, state: frame.state, mode: page?.mode, seen: Date.now() };
        if (acrossTopics) {
          this.acrossTopics.delete(id);
          this.acrossTopics.set(id, record);
        } else records.push(record);
      }
      this.win.sessionStorage.setItem(this.storageKey, JSON.stringify(records));
      this.win.sessionStorage.setItem(this.acrossTopicsKey, JSON.stringify([...this.acrossTopics.values()].slice(-windowLimit)));
    } catch { /* Local storage is optional. */ }
  }

  async restore() {
    if (!this.current()) return;
    if (this.desktop.matches && !this.restoring) {
      const jobs = [];
      this.restoring = true;
      try {
        const shared = [...this.acrossTopics.values()].map(record => ({ ...record, acrossTopics: true }));
        const local = this.windows.size ? [] : savedWindows(this.win, this.storageKey);
        const seen = new Set();
        for (const { id, state, mode, acrossTopics } of [...shared, ...local]) {
          if (seen.has(id) || this.sheetOwns(id)) continue;
          seen.add(id);
          jobs.push(this.open(id, { saved: state, mode: mode === 'text' || mode === 'cards' ? mode : undefined, acrossTopics }));
        }
      } finally { this.restoring = false; }
      // Visible windows can close while another page is still loading.
      await Promise.all(jobs);
    }
    let draft;
    try { draft = JSON.parse(this.win.sessionStorage.getItem(this.draftKey)); } catch { return; }
    if (!this.draft && this.validDraft(draft)) this.start(draft.scope, { kept: draft, dockedDraft: draft.dockedDraft === true });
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
