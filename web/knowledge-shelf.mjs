import { pinTile } from './pin-tile.mjs';
import { paintChanged } from './topic-navigation.mjs';
import { pinPanel, pinPagePreview, pinSheetExcerpt } from './pin-panel.mjs';
import { glyph } from './glyphs.mjs';
import { paintThumb } from './image-pick.mjs';
import { bindImageTile } from './image-window-links.mjs';
import { wireFileOpen } from './attachment-open.mjs';
import { menuDoor } from './menu-door.mjs';
import { openMessageMenu } from './message-menu.mjs';
import { glideShelf, unfoldMotion } from './fold-motion.mjs';

const kinds = [
  { kind: 'page', label: 'New page', word: 'Page', glyph: 'draft' },
  { kind: 'file', label: 'Add file', word: 'File', glyph: 'image' },
  { kind: 'link', label: 'Add link', word: 'Link', glyph: 'link' },
];
const picture = item => !item.download && item.attachment.content_type !== 'application/pdf';

// Limit only after combining the reads. Grouping must keep the same subset.
// Topic memory_items may have only Notebook sequence, not an edit time.
export function shelfContents(pages, files, links, fileCount) {
  const tiles = [
    ...pages.map(item => ({ kind: 'page', item, key: 'page:' + item.id, time: item.edited_ms })),
    ...files.map(item => ({ kind: 'file', item, key: 'file:' + item.attachment.id, time: item.sent_ms })),
    ...links.map(item => ({ kind: 'link', item, key: 'link:' + item.url,
      time: item.ms ?? item.shared?.sent_ms ?? item.message?.sent_ms })),
  ];
  tiles.sort((a, b) => (b.time ?? -Infinity) - (a.time ?? -Infinity) || (b.item.seq ?? 0) - (a.item.seq ?? 0));
  const total = pages.length + links.length + (fileCount?.count ?? files.length);
  return { tiles, count: total.toLocaleString() + (fileCount?.exact === false ? '+' : '') };
}

function remember(win, key, value) {
  try {
    if (value === undefined) return win.localStorage.getItem(key);
    if (value) win.localStorage.setItem(key, value);
    else win.localStorage.removeItem(key);
  } catch { /* Device storage is optional. */ }
}

// The rail owns reads, permissions and actions. Only the visible tiles get
// DOM, thumbnails or restored previews. Never read the hidden Notebook tail
// one page at a time for its body.
export class KnowledgeShelf {
  constructor(owner, rail, expanded) {
    const { doc, resources, materialsHead, outcomeSections } = owner;
    const { win, handles } = rail;
    Object.assign(this, { owner, rail, win, doc, expanded, handles });
    this.node = owner.node.bind(owner);
    this.button = owner.button.bind(owner);
    this.creator = outcomeSections?.create ?? rail.creators.get('topic');
    this.rows = new Map();
    this.pages = this.files = this.links = [];
    const { instance_id, actor } = handles.bootstrap;
    this.sortKey = 'aim-next-knowledge-sort:' + JSON.stringify([instance_id, actor, handles.workspaceId]);
    this.openKey = 'aim-next-knowledge-open:' + JSON.stringify([instance_id, actor, owner.topic.id]);
    this.grouped = remember(win, this.sortKey) === 'kind';
    this.phone = win.matchMedia('(max-width: 760px)');
    this.phone.addEventListener('change', () => this.paint(), { signal: owner.abort.signal });
    this.count = this.node('span', 'knowledge-resource-count');
    const sort = this.node('span', 'shelf-views');
    sort.setAttribute('role', 'group');
    sort.setAttribute('aria-label', 'Sort notes, files and links');
    this.newest = this.button('Newest', () => this.sort(false), 'shelf-view');
    this.byKind = this.button('By kind', () => this.sort(true), 'shelf-view');
    sort.append(this.newest, this.byKind);
    this.add = this.button('+', () => this.menu(), 'knowledge-add');
    this.add.hidden = true;
    this.add.setAttribute('aria-label', 'Add to notes, files and links');
    this.add.setAttribute('aria-haspopup', 'menu');
    this.add.setAttribute('aria-expanded', 'false');
    const controls = this.node('span', 'knowledge-controls');
    controls.append(sort, this.add);
    materialsHead.append(this.count, controls);
    // Keep in-progress writes and their notices with the displayed controls.
    this.slots = [rail.links.form, rail.links.feedback, rail.files.status].map(control => {
      const slot = doc.createComment('rail');
      control.replaceWith(slot);
      resources.append(control);
      return { slot, control };
    });
    this.grid = this.node('div', 'knowledge-grid');
    this.grid.id = 'knowledge-grid';
    this.panels = this.node('div', 'knowledge-panels');
    this.shelf = this.node('div', 'knowledge-shelf');
    this.shelf.append(this.grid, this.panels);
    this.more = this.button('', () => this.toggleAll(), 'knowledge-link knowledge-resource-more');
    this.more.setAttribute('aria-controls', this.grid.id);
    this.older = this.button('', () => rail.moreKnowledgeFiles(this.older, this.next, this.files.length),
      'knowledge-link knowledge-files-next');
    this.more.hidden = this.older.hidden = this.shelf.hidden = true;
    resources.append(this.shelf, this.more, this.older);
    this.cancelDoor = menuDoor(this.grid, target => target.closest('[data-resource-menu]'),
      (anchor, at) => anchor.showMenu(at), { clearSecondarySelection: true, guardSheetRelease: true });
    // Selection and the hold guard run first. Plain presses fold a panel,
    // while modifier presses and explicit Open actions keep the rail route.
    this.grid.addEventListener('click', event => {
      const anchor = event.target.closest('.topic-pin-open');
      if (!anchor?.togglePanel || anchor.launching || event.defaultPrevented || event.button !== 0 ||
          event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return;
      event.preventDefault();
      event.stopPropagation();
      // The first click previews immediately. The second native click on
      // that tile launches it without folding the preview back up.
      if (event.detail === 2 && this.lastPress === anchor && event.pointerType !== 'touch' &&
          !this.phone.matches && !win.matchMedia('(hover: none)').matches) {
        this.lastPress = null;
        anchor.openResource();
      } else {
        this.lastPress = event.detail === 1 ? anchor : null;
        anchor.togglePanel();
      }
    }, true);
    this.controls();
  }

  selectionRows() {
    return [...this.grid.querySelectorAll('a[data-resource-key]')].map(el => {
      const section = el.dataset.pageId ? 'notebook' : el.dataset.outcomeLink ? 'previews' : 'images';
      return { el, key: this.rail.sectionRowKey(section, el) };
    });
  }

  currentPage(id) {
    for (const { anchor } of this.rows.values()) {
      if (id && anchor.dataset.pageId === id) anchor.setAttribute('aria-current', 'page');
      else anchor.removeAttribute('aria-current');
    }
  }

  updatePages(pages) {
    this.pages = pages;
    if (this.ready) this.paint();
  }

  update(found, links) {
    this.ready = true;
    if (this.reloadPages) {
      this.reloadPages = false;
      void this.owner.outcomeSections.loadPages();
    }
    if (!this.owner.outcomeSections && found.notebook !== undefined) this.pages = found.notebook ?? [];
    if (found.images !== undefined) {
      this.files = found.images;
      this.fileCount = found.filesCount;
      this.next = found.imagesNext;
    }
    this.links = links;
    this.paint();
  }

  clear() {
    this.ready = false;
    if (this.owner.outcomeSections) {
      this.owner.outcomeSections.invalidatePages();
      this.reloadPages = true;
    }
    this.pages = this.files = this.links = [];
    this.layout = this.ordered = this.next = this.fileCount = null;
    this.rows.clear();
    this.grid.replaceChildren();
    this.panels.replaceChildren();
    this.count.textContent = '';
    this.addMenu?.close(false);
    this.add.hidden = this.shelf.hidden = this.more.hidden = this.older.hidden = true;
  }

  dispose() {
    this.cancelDoor();
    this.addMenu?.close(false);
    for (const { slot, control } of this.slots) slot.replaceWith(control);
    this.owner.shelf = null;
  }

  allowed(kind) {
    if (!this.ready || this.rail.handles !== this.handles || this.handles.readable?.() === false) return false;
    return kind === 'page' ? this.creator?.available : kind === 'file' ? this.rail.files.available() : this.rail.links.mayWrite;
  }

  create(kind, opener) {
    if (!this.allowed(kind)) return;
    if (kind === 'page') this.creator.open(opener);
    else if (kind === 'file') this.rail.files.add.click();
    else this.rail.links.edit(null, opener);
  }

  menu() {
    if (this.addMenu?.root.isConnected) return this.addMenu.close(true);
    this.addMenu = openMessageMenu({ anchor: this.add, label: 'Add to notes, files and links',
      items: kinds.filter(({ kind }) => this.allowed(kind)).map(({ kind, glyph, label }) => ({
        label, glyph, disabled: kind === 'file' && this.rail.files.add.disabled,
        act: () => this.create(kind, this.add),
      })) });
  }

  controls() {
    this.newest.setAttribute('aria-pressed', String(!this.grouped));
    this.byKind.setAttribute('aria-pressed', String(this.grouped));
    const labels = kinds.filter(({ kind }) => this.allowed(kind)).map(action => action.label).join(' · ');
    if (this.add.title !== labels || this.grouped) this.addMenu?.close(false);
    this.add.hidden = this.grouped || !labels;
    this.add.title = labels;
  }

  fileControlChanged() {
    if (this.addFile) this.addFile.disabled = this.rail.files.add.disabled;
    this.addMenu?.close(false);
    if (this.ready) this.paint();
  }

  sort(grouped) {
    if (grouped === this.grouped) return;
    this.grouped = grouped;
    remember(this.win, this.sortKey, grouped ? 'kind' : null);
    if (!this.ready) return this.controls();
    if (this.win.matchMedia('(prefers-reduced-motion: reduce)').matches) return this.paint();
    glide(this, () => this.paint());
  }

  group({ kind, word, label }, tiles) {
    const group = this.node('div', 'knowledge-resource-group');
    group.append(this.node('h3', 'knowledge-small-caps', word + 's'), ...tiles);
    if (this.allowed(kind)) {
      const add = this.button('', () => this.create(kind, add), 'knowledge-add-tile');
      const { icon, title } = pinTile(this.doc, add);
      icon.textContent = '+';
      title.textContent = word;
      if (kind === 'file') {
        this.addFile = add;
        add.disabled = this.rail.files.add.disabled;
      }
      add.title = label;
      add.setAttribute('aria-label', label);
      const line = this.node('div', 'topic-pin-line');
      line.append(add);
      group.append(line);
    }
    return group;
  }

  paint() {
    if (!this.ready) return;
    const { tiles, count } = shelfContents(this.pages, this.files, this.links, this.fileCount);
    const limit = this.phone.matches ? 8 : 14;
    const active = this.doc.activeElement;
    const focused = active?.closest('[data-resource-key]')?.dataset.resourceKey;
    if (!this.expanded && focused && tiles.findIndex(t => t.key === focused) >= limit) this.setExpanded(true);
    const visible = this.expanded ? tiles : tiles.slice(0, limit);
    const pictures = this.files.filter(picture);
    const rows = new Map();
    for (const tile of visible) {
      const prior = this.rows.get(tile.key);
      // A read only changes the mark. Keep the open preview and focused
      // tile in place while updating that mark.
      const item = tile.kind === 'page' ? { ...tile.item, read_revision: undefined } : tile.item;
      const signature = JSON.stringify([item, tile.kind === 'link' && this.rail.links.mayWrite]);
      const row = prior?.signature === signature ? prior : this.tile(tile, pictures);
      if (row.pageMarks && (row !== prior || row.item.read_revision !== tile.item.read_revision)) {
        row.pageMarks.replaceChildren();
        paintChanged(row.pageMarks, tile.item);
        row.item = tile.item;
      }
      if (row.anchor.imageWindowSource) row.anchor.imageWindowSource.pictures = pictures;
      row.signature = signature;
      rows.set(tile.key, row);
    }
    this.controls();
    this.count.textContent = '· ' + count;
    this.more.hidden = tiles.length <= limit && !(this.next && this.fileCount?.exact);
    this.more.textContent = this.expanded ? 'Show fewer' : 'Show all ' + count;
    this.more.setAttribute('aria-expanded', String(this.expanded));
    this.older.hidden = !this.next || this.fileCount?.exact || !(this.more.hidden || this.expanded);
    this.older.textContent = this.files.length ? 'Show more files' : 'Check older messages';
    const layout = JSON.stringify([this.grouped, Boolean(this.next), ...kinds.map(({ kind }) => this.allowed(kind))]);
    if (layout === this.layout && rows.size === this.rows.size &&
        [...rows.values()].every((row, index) => row === this.ordered[index])) return;
    this.addFile = null;
    this.layout = layout;
    this.rows = rows;
    const ordered = this.ordered = [...rows.values()];
    const lines = list => list.map(row => row.line);
    this.grid.replaceChildren(...(this.grouped
      ? kinds.map(action => this.group(action, lines(ordered.filter(row => row.kind === action.kind))))
      : lines(ordered)));
    if (!ordered.length && !this.grouped) this.grid.append(this.node('span', 'knowledge-empty',
      this.next ? 'No files found so far.' : 'No notes, files or links yet.'));
    this.shelf.hidden = false;
    this.panels.replaceChildren(...ordered.map(row => row.panel));
    this.currentPage(this.rail.notebookPage);
    for (const row of ordered) if (row.restore) {
      row.restore = false;
      this.toggle(row, true);
    }
    this.rail.dossierSelection.sync(this.selectionRows());
    if (this.doc.activeElement === this.doc.body) {
      if (active?.isConnected && active !== this.doc.body && !active.hidden) active.focus({ preventScroll: true });
      else if (focused) rows.get(focused)?.anchor.focus({ preventScroll: true });
    }
  }

  setExpanded(expanded) {
    this.expanded = expanded;
    if (!expanded || !this.fileCount) return;
    this.rail.knowledgeFilesProgress ??= { through: this.next, advance: false };
    if (this.next && this.fileCount.exact) return this.rail.reload();
  }

  toggleAll() {
    const loading = this.setExpanded(!this.expanded);
    this.paint();
    return loading;
  }

  focusAfterFiles(count) {
    const file = this.files[count];
    const anchor = file && this.rows.get('file:' + file.attachment.id)?.anchor;
    (anchor ?? (!this.older.hidden ? this.older : !this.more.hidden ? this.more : this.newest)).focus({ preventScroll: true });
  }

  tile({ key, kind, item }, pictures) {
    const { rail, handles, owner, doc } = this;
    const page = kind === 'page', file = kind === 'file', image = file && picture(item);
    const name = page ? rail.notebookName(item) : file ? item.attachment.name || 'Attachment' : item.title || item.url;
    const line = this.node('div', 'topic-pin-line');
    const symbol = image ? 'image' : kind === 'link' ? 'link' : 'draft';
    const row = { key, kind, item, line, ...pinPanel(owner, symbol) };
    const { panel, head, heading } = row;
    const target = { kind: 'topic', id: owner.topic.id };
    let anchor;
    if (page) {
      const outcome = owner.outcomeSections;
      anchor = outcome ? this.button('', () => outcome.openPage(item.id, anchor), 'outcome-knowledge-page-row')
        : rail.placeLink({ ...target, page: item.id }, name);
      anchor.notebookScope = outcome ? { kind: 'workspace', id: outcome.workspace } : target;
      anchor.pageTarget = { ...anchor.notebookScope, page: item.id };
      anchor.dataset.pageId = item.id;
      if (Array.isArray(item.tags)) anchor.railTagResource = {
        target: { page_id: item.id, topic_id: target.id }, title: name, tags: item.tags,
      };
      anchor.showMenu = at => rail.notebookMenus.open(anchor, at);
    } else if (file) {
      const { attachment, source_ref, topic_id } = item;
      const place = { kind: 'topic', id: topic_id, message: source_ref.id };
      anchor = rail.placeLink(place, '');
      if (image) {
        anchor.dataset.railImage = attachment.id;
        anchor.railImage = item;
        bindImageTile(anchor, { ...item, pictures, files: true });
        row.thumbKey = source_ref.id + ':' + attachment.id;
        row.load = () => handles.inTurn(async () => (await handles.api.media(handles.bootstrap.instance_id, attachment, source_ref)).blob);
      } else {
        anchor.dataset.railFile = attachment.id;
        anchor.railFile = item;
        wireFileOpen(anchor, { attachment, source: source_ref, topicId: topic_id, api: handles.api,
          instanceId: handles.bootstrap.instance_id, current: () => anchor.isConnected && owner.active(),
          notice: error => { if (error) rail.imageMenus.notice(error); } });
      }
      if (handles.bootstrap.actor_kind === 'human') anchor.railTagResource = {
        target: { media_id: attachment.id, topic_id }, title: name,
        tags: item.tags ?? (item.file_tag_labels ?? []).map(name => ({ name })),
      };
      anchor.showMenu = at => rail.imageMenus.open(anchor, at);
    } else {
      anchor = rail.links.anchor(item);
      anchor.showMenu = at => rail.links.menu(anchor, at);
    }
    row.anchor = anchor;
    anchor.className = page && owner.outcomeSections ? 'outcome-knowledge-page-row' : '';
    anchor.replaceChildren();
    // A private share may open, but must stay out of public drafts and storage.
    const shareable = kind !== 'link' || !!anchor.linkRecord;
    if (shareable) anchor.dataset.resourceKey = key;
    anchor.title = heading.textContent = name;
    anchor.setAttribute('aria-label', name);
    anchor.setAttribute('aria-expanded', 'false');
    anchor.togglePanel = () => this.toggle(row, panel.hidden);
    anchor.openResource = () => {
      if (!owner.active() || !anchor.isConnected) return;
      anchor.launching = true;
      try { anchor.click(); } finally { anchor.launching = false; }
    };
    const { icon, name: label, title } = pinTile(doc, anchor);
    title.textContent = name;
    if (page) {
      row.pageMarks = this.node('span', 'knowledge-page-marks');
      row.pageMarks.id = 'knowledge-page-marks-' + encodeURIComponent(item.id);
      anchor.setAttribute('aria-describedby', row.pageMarks.id);
      label.append(row.pageMarks);
      const sheet = this.node('span', 'topic-pin-sheet');
      sheet.append(this.node('b', '', name), this.node('span', '', pinSheetExcerpt(item)));
      icon.append(sheet);
    } else if (image) {
      const thumb = this.node('span', 'topic-pin-thumbnail');
      icon.append(glyph('image', doc), thumb);
      paintThumb(thumb, row.thumbKey, row.load, img => {
        img.onload = () => { img.dataset.pinPictureReady = ''; };
        thumb.append(img);
      }, { decorative: true, onUnavailable: () => thumb.remove() });
    } else if (file) icon.append(glyph('draft', doc));
    else {
      const site = new URL(item.url).hostname.replace(/^www\./i, '');
      icon.append(this.node('span', 'knowledge-site', site[0]?.toUpperCase()));
      anchor.append(this.node('span', 'knowledge-domain', site));
    }
    line.append(anchor);
    const control = (className, label, symbol, action) => {
      const button = this.button('', action, className);
      button.title = label;
      button.setAttribute('aria-label', label);
      if (symbol) button.append(glyph(symbol, doc));
      else {
        button.textContent = '⋯';
        button.setAttribute('aria-haspopup', 'menu');
      }
      return button;
    };
    if (shareable && owner.discussResource) {
      const discuss = opener => {
        if (!owner.active() || !anchor.isConnected) return;
        owner.discussResource(file ? { kind, name, attachment: item.attachment, source: item.source_ref }
          : { kind, name, url: page ? anchor.href : item.url }, opener);
      };
      const balloon = () => {
        const button = control('topic-pin-discuss', 'Discuss ' + name, 'conversation', () => discuss(button));
        button.title = 'Discuss';
        return button;
      };
      line.append(balloon());
      head.append(balloon());
    }
    head.append(control('topic-pin-launch', file && item.download ? 'Download file' : 'Open in window', 'openpage', anchor.openResource));
    if (anchor.showMenu) {
      anchor.dataset.resourceMenu = '';
      const menu = () => anchor.showMenu(null);
      line.append(control('topic-pin-actions', 'Menu for ' + name, null, menu));
      head.append(control('topic-pin-menu', 'Menu for ' + name, null, menu));
    }
    head.append(control('topic-pin-fold', 'Fold', 'chevdown', () => {
      anchor.focus({ preventScroll: true });
      this.toggle(row, false);
    }));
    if (shareable) {
      row.storageKey = this.openKey + key;
      row.restore = remember(this.win, row.storageKey) === 'open';
    }
    return row;
  }

  toggle(row, open) {
    const { anchor, head, panel, item, kind, storageKey } = row;
    if (storageKey) remember(this.win, storageKey, open ? 'open' : null);
    anchor.setAttribute('aria-expanded', String(open));
    panel.hidden = !open;
    row.request = null;
    panel.replaceChildren();
    if (!open) return;
    panel.append(head);
    if (kind === 'page') return this.previewPage(row);
    if (kind === 'link') {
      panel.append(this.node('p', 'knowledge-address', item.url),
        this.button('Open link ↗', anchor.openResource, 'topic-pin-source'));
      return;
    }
    if (row.thumbKey) {
      const viewer = this.button('', anchor.openResource, 'topic-pin-picture');
      viewer.setAttribute('aria-label', 'Open ' + anchor.title + ' in window');
      panel.append(viewer);
      paintThumb(viewer, row.thumbKey, row.load, undefined, { decorative: true,
        onUnavailable: () => { viewer.textContent = 'This picture is unavailable.'; } });
    } else panel.append(this.button(item.download ? 'Download file' : 'Open PDF ›', anchor.openResource, 'topic-pin-source'));
    panel.append(this.rail.placeLink({ kind: 'topic', id: item.topic_id, message: item.source_ref.id }, 'Open in topic ›'));
    panel.lastChild.className = 'topic-pin-source';
  }

  async previewPage(row) {
    const { anchor, panel, item } = row;
    const request = row.request = {};
    const current = () => this.owner.active() && row.request === request && panel.isConnected;
    const status = this.node('p', 'muted', 'Opening…');
    panel.append(status);
    try {
      const page = await this.owner.view('memory_current', { item_id: item.id }, current);
      if (!current()) return;
      if (page.source_ref?.kind !== 'memory' || page.source_ref.id !== item.id || page.source_ref.revision !== item.revision ||
          page.owner_scope?.kind !== anchor.notebookScope.kind || page.owner_scope.id !== anchor.notebookScope.id ||
          page.deleted || page.withheld || typeof page.body !== 'string') {
        status.textContent = 'This page has changed or is no longer available.';
        return;
      }
      const { preview, foot, fade } = pinPagePreview(this.owner, page, item.edited_ms);
      row.heading.textContent = page.title || anchor.title;
      foot.append(this.button('Open page ›', anchor.openResource));
      status.replaceWith(preview, foot);
      fade();
    } catch (error) {
      if (current()) status.textContent = error.message || 'This page could not be opened.';
    }
  }
}

// Measure the actual wrapping rows, including a docked Notebook. A rapid
// second press starts at each tile's visible position, mid-animation.
function glide(shelf, change) {
  const { grid, add, win } = shelf;
  const from = grid.getBoundingClientRect();
  const previous = new Map([...shelf.rows.values()].map(({ line }) => [line, line.getBoundingClientRect()]));
  const fading = [...grid.querySelectorAll('.knowledge-add-tile')].map(tile => ({
    tile, rect: tile.getBoundingClientRect(), opacity: Number(win.getComputedStyle(tile).opacity),
  })).filter(entry => entry.opacity > 0);
  for (const motion of shelf.motions ?? []) motion.cancel();
  change();
  const to = grid.getBoundingClientRect();
  const motions = shelf.motions = glideShelf(grid, from, to, previous, previous.keys());
  for (const tile of grid.querySelectorAll('.knowledge-add-tile')) {
    if (Number(win.getComputedStyle(tile).opacity)) motions.push(tile.animate([{ opacity: 0 }, { opacity: 1 }], unfoldMotion));
  }
  if (!add.hidden) motions.push(add.animate([{ opacity: 0 }, { opacity: 1 }], unfoldMotion));
  for (const { tile, rect, opacity } of fading) {
    tile.inert = true;
    tile.classList.add('knowledge-departing');
    Object.assign(tile.style, { position: 'absolute', left: rect.left - to.left + 'px',
      top: rect.top - to.top + 'px', width: rect.width + 'px' });
    grid.append(tile);
    const fade = tile.animate([{ opacity }, { opacity: 0 }], unfoldMotion);
    fade.onfinish = fade.oncancel = () => tile.remove();
    motions.push(fade);
  }
}
