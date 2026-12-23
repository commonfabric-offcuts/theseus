import { linkNode, placeLink } from './links.mjs';
import { sharedLinkTarget } from './topic-shared-links.mjs';
import { keepOnEscape } from './keep-on-escape.mjs';
import { glyph } from './glyphs.mjs';
import { openMessageMenu, copyText } from './message-menu.mjs';
import { menuDoor } from './outline-menus.mjs';
import { RailMenuCommands } from './rail-menu-commands.mjs';
import { paintRailTileTags, railTileTagChoice } from './dossier-tag-picker.mjs';

const node = (doc, tag, props = {}, ...children) => {
  const el = Object.assign(doc.createElement(tag), props); el.append(...children); return el;
};
export function linkFavicon(doc, url) {
  const image = node(doc, 'img', { className: 'link-favicon', alt: '', loading: 'lazy',
    referrerPolicy: 'no-referrer', src: new URL('/favicon.ico', url).href });
  image.onerror = () => image.remove();
  return image;
}

// Private shares and removed pins never request a site icon.
export function linkBrowser(doc, url) {
  const icon = node(doc, 'span', { className: 'link-browser' },
    node(doc, 'img', { className: 'link-browser-fallback', alt: '', src: '/browser-link.svg' }));
  if (url) icon.append(linkFavicon(doc, url));
  return icon;
}

export function linkURL(raw) {
  if (typeof raw !== 'string' || /[\s\x00-\x1f\x7f\\]/u.test(raw)) throw Error('Use an HTTP or HTTPS address without spaces.');
  let url; try { url = new URL(raw); } catch { throw Error('Enter the whole HTTP or HTTPS address.'); }
  if (!['http:', 'https:'].includes(url.protocol) || !url.hostname || url.username || url.password) throw Error('Use an HTTP or HTTPS address without a username or password.');
  // Older URL implementations leave a literal caret in a path. Core's write
  // identity encodes it, so a preview and its saved removal still share a key.
  if (url.pathname.includes('^')) url.pathname = url.pathname.replaceAll('^', '%5E');
  return url.href;
}
// Navigation-equivalent spellings share one icon. Core's exact URL remains
// the write identity; newest Core update wins (sequence breaks time ties).
function keptLinks(records) {
  const kept = new Map();
  for (const row of records) {
    let key; try { key = linkURL(row.url); } catch { continue; }
    const before = kept.get(key);
    if (!before || (row.ms ?? 0) > (before.ms ?? 0) ||
        (row.ms ?? 0) === (before.ms ?? 0) && (row.seq ?? 0) > (before.seq ?? 0)) kept.set(key, row);
  }
  return kept;
}
export function outcomeLinks(previews, records) {
  const rows = new Map();
  for (const preview of previews) {
    try {
      const target = preview.shared && sharedLinkTarget(preview.shared);
      const url = linkURL(target?.route ? placeLink(target.route) : preview.url);
      if (!rows.has(url)) rows.set(url, { ...preview, url, revision: 0 });
    } catch { /* not a usable web address */ }
  }
  for (const [key, record] of keptLinks(records)) {
    if (record.removed) rows.delete(key);
    else rows.set(key, { ...record });
  }
  return [...rows.values()];
}

// Core owns records. This object owns only the current rail/form and exact
// unknown requests, under the same menu command owner the other rails use.
export class WorkspaceLinks {
  constructor(rail) {
    this.rail = rail; this.doc = rail.doc; this.commands = new RailMenuCommands();
    this.records = []; this.mayWrite = false; this.serial = 0;
    const doc = this.doc, part = rail.sections.get('previews');
    this.pencil = node(doc, 'button', { type: 'button', className: 'notebook-create rail-add link-create', hidden: true }, glyph('add', doc));
    this.pencil.setAttribute('aria-label', 'Add link'); this.pencil.setAttribute('aria-expanded', 'false');
    part.summary.append(this.pencil); this.pencil.onclick = event => {
      event.preventDefault(); event.stopPropagation();
      if (this.busy) return;
      if (!this.form.hidden) this.close(true); else this.edit(null, this.pencil);
    };
    this.cancelDoor = menuDoor(part.body, target => target.closest?.('a[data-outcome-link]'),
      (anchor, at) => this.menu(anchor, at), { clearSecondarySelection: true });
    // A held finger can be over a newly opened sheet item on release.
    // Consume that release's click; the next deliberate press resets it.
    doc.addEventListener('pointerdown', event => {
      this.cancelDoor();
      this.holdOpened = false; this.touchDown = event.pointerType === 'touch' && this.rowsHost().contains(event.target);
    }, true);
    doc.addEventListener('pointerup', () => { this.touchDown = false; }, true);
    doc.addEventListener('pointercancel', () => { this.cancelDoor(); this.touchDown = false; this.holdOpened = false; }, true);
    doc.addEventListener('keydown', event => {
      if (!this.touchDown) { this.cancelDoor(); this.holdOpened = false; }
      // Native touch release may put focus back outside the sheet. Escape
      // still closes this Links menu before the rail handles the same key.
      if (event.key === 'Escape' && this.openMenu?.root.isConnected) {
        event.preventDefault(); event.stopPropagation(); this.openMenu.close(true);
      }
    }, true);
    doc.addEventListener('click', event => {
      if (!this.holdOpened) return;
      this.cancelDoor(); this.holdOpened = false; event.preventDefault(); event.stopImmediatePropagation();
    }, true);
    this.form = node(doc, 'form', { className: 'link-form rail-line', hidden: true });
    this.form.setAttribute('aria-label', 'Save outcome link');
    this.url = node(doc, 'input', { type: 'url', required: true, placeholder: 'https://…' });
    this.url.setAttribute('aria-label', 'Link URL');
    this.title = node(doc, 'input', { type: 'text', placeholder: 'Title (defaults to the site address)' });
    this.title.setAttribute('aria-label', 'Link title');
    this.save = node(doc, 'button', { type: 'submit', textContent: 'Add link' });
    this.cancel = node(doc, 'button', { type: 'button', textContent: 'Cancel' });
    this.notice = node(doc, 'p', { className: 'notice link-notice', hidden: true }); this.notice.setAttribute('role', 'status');
    this.form.append(node(doc, 'label', {}, 'URL', this.url), node(doc, 'label', {}, 'Title', this.title),
      node(doc, 'div', { className: 'link-form-actions' }, this.save, this.cancel), this.notice);
    part.summary.after(this.form);
    this.feedback = node(doc, 'p', { className: 'notice link-notice', hidden: true, textContent: 'Link copied.' });
    this.feedback.setAttribute('role', 'status'); this.form.after(this.feedback);
    this.cancel.onclick = () => this.close(true);
    this.form.onsubmit = event => { event.preventDefault(); this.submit(); };
    this.form.addEventListener('keydown', event => {
      if (event.isComposing || event.keyCode === 229) return;
      event.stopPropagation();
      if (event.target === this.url || event.target === this.title) {
        keepOnEscape(event, { value: this.record ? this.title.value : this.url.value,
          save: () => this.submit(), close: () => this.close(true) });
      } else if (event.key === 'Escape') { event.preventDefault(); this.close(true); }
    });
    this.title.addEventListener('blur', event => {
      if (this.record && !this.busy && !this.form.hidden && !this.form.contains(event.relatedTarget)) {
        if (this.title.value.trim()) this.submit(); else this.close(false);
      }
    });
    this.url.addEventListener('input', () => { try { this.title.placeholder = new URL(linkURL(this.url.value)).hostname; } catch { this.title.placeholder = 'Title (defaults to the site address)'; } });
  }
  get hasUnprotectedWriting() {
    if (this.busy || this.commands.flights.size) return true;
    if (!this.form.hidden) {
      if (!this.record) return Boolean(this.url.value || this.title.value);
      if (this.title.value !== this.record.title) return true;
    }
    return Boolean(this.newDraft?.url || this.newDraft?.title);
  }
  reset() {
    this.resetScope();
    this.newDraft = null;
  }
  resetScope() {
    this.records = []; this.mayWrite = false; this.pencil.hidden = true;
    this.previewURLs = this.pasting = this.pinning = this.confirmed = null;
    this.cancelDoor(); this.openMenu?.close(false); this.close(false); this.url.value = this.title.value = '';
    this.touchDown = this.holdOpened = false; this.removedFocus = null;
    this.feedback.hidden = true;
  }
  current(handles) { return this.rail.handles === handles && handles?.readable?.() !== false; }
  async read(handles, view = (name, args) => handles.view(name, args), tag = null) {
    const items = [], seen = new Set(), max = handles.bootstrap.limits?.workspace_links ?? 500;
    const name = tag ? 'topic_links_by_tag' : 'workspace_links';
    const scope = tag ? { topic_id: handles.topic.id, name: tag.name } : { workspace_id: handles.workspaceId };
    const limit = Math.min(tag ? 24 : 100, handles.bootstrap.limits?.page_max ?? 100);
    let cursor;
    do {
      const answer = await view(name, { ...scope, limit, ...(cursor === undefined ? {} : { cursor }) });
      if (answer.error) throw Object.assign(Error(answer.error.message), answer.error);
      if (answer.instance_id !== handles.bootstrap.instance_id || answer.workspace_id !== handles.workspaceId ||
          !Array.isArray(answer.items) || tag && (answer.topic_id !== scope.topic_id || answer.key !== tag.key ||
            answer.items.length > limit))
        throw Error('The outcome Links could not be confirmed.');
      for (const row of answer.items) {
        if (!row || !Number.isSafeInteger(row.seq) || row.seq <= 0 || typeof row.title !== 'string' ||
            !Number.isSafeInteger(row.revision) || row.revision < 1 || typeof row.removed !== 'boolean' || seen.has(row.seq)) throw Error('The outcome Links could not be confirmed.');
        seen.add(row.seq);
        try { linkURL(row.url); } catch { continue; } // One legacy bad URL cannot deny the collection.
        items.push(row);
      }
      if (seen.size > max || !(answer.next_cursor === null || Number.isSafeInteger(answer.next_cursor) && answer.next_cursor > 0 &&
          (cursor === undefined || answer.next_cursor < cursor) && answer.items.at(-1)?.seq === answer.next_cursor)) throw Error('The outcome Links page could not be confirmed.');
      if (answer.next_cursor === null) return { items, reader_may_write: answer.reader_may_write === true };
      cursor = answer.next_cursor;
    } while (this.current(handles));
    return { items: [], reader_may_write: false };
  }
  rowsHost() { return this.rail.knowledgeResources ?? this.rail.sections.get('previews').body; }
  section(previews, answer) {
    if (answer !== undefined) { this.records = answer?.items ?? []; this.mayWrite = answer?.reader_may_write === true; }
    // Shared previews can repaint a snapshot from before a Link write or
    // Undo. Keep the confirmed revision until a fresh shelf read catches up.
    if (answer && this.confirmed?.size && this.mayWrite && this.rail.knowledgeResources) {
      const rows = new Map(this.records.map(row => [row.url, row]));
      for (const [url, link] of this.confirmed) {
        if (rows.get(url)?.revision >= link.revision) this.confirmed.delete(url);
        else rows.set(url, link);
      }
      this.records = [...rows.values()];
    }
    this.pencil.hidden = !this.mayWrite;
    if (!this.mayWrite && !this.form.hidden) this.close(false);
    const rows = outcomeLinks(previews, this.records);
    if (this.rail.knowledgeResources) {
      this.previewURLs = new Set(rows.filter(row => row.revision === 0).map(row => row.url));
    }
    if (this.rail.knowledgeShelf) return { rows };
    if (!rows.length && !this.mayWrite) return null;
    return { sum: rows.length ? String(rows.length) : '', key: JSON.stringify(['outcome-links', rows.map(row => [row.url, row.title, row.seq, row.revision, row.tags, row.shared?.whisper, row.shared?.topic_title_whisper, row.shared?.page_target]), this.mayWrite]), node: () => {
      if (!rows.length) return node(this.doc, 'p', { className: 'things-quiet',
        textContent: 'No links yet.' });
      const grid = node(this.doc, 'div', { className: 'things-thumbs links-grid' });
      for (const row of rows) {
        const tile = node(this.doc, 'div', { className: 'link-tile' });
        const privateShare = row.shared?.whisper || row.shared?.topic_title_whisper;
        const icon = linkBrowser(this.doc, privateShare ? null : row.url);
        const anchor = this.anchor(row);
        anchor.className = 'outcome-link';
        anchor.prepend(icon, node(this.doc, 'span', { className: 'link-title', textContent: row.title }));
        const more = node(this.doc, 'button', { type: 'button', className: 'link-menu', textContent: '⋯' });
        more.dataset.linkMenu = ''; more.setAttribute('aria-label', `Menu for ${row.title}`);
        more.onclick = event => { event.preventDefault(); event.stopPropagation(); this.menu(anchor); };
        tile.append(anchor);
        if (!privateShare) tile.append(more);
        grid.append(tile);
      }
      return grid;
    } };
  }
  anchor(row) {
    const handles = this.rail.handles;
    const privateShare = row.shared?.whisper || row.shared?.topic_title_whisper;
    const target = row.shared && sharedLinkTarget(row.shared);
    const anchor = linkNode(this.doc, '', target?.route ? (this.rail.knowledgeShelf ? { ...target, written: true } : target) : { href: row.url });
    anchor.setAttribute('aria-label', row.title);
    if (!privateShare) { anchor.dataset.outcomeLink = row.url; anchor.linkRecord = row; }
    if (handles?.bootstrap?.actor_kind === 'human' && row.revision > 0 && Number.isSafeInteger(row.seq)) {
      const tags = row.tags ?? [];
      anchor.railTagResource = { target: { workspace_id: handles.workspaceId, link_seq: row.seq },
        title: row.title, tags, writable: this.mayWrite };
      if (!this.rail.knowledgeShelf) paintRailTileTags(anchor, tags);
    }
    anchor.addEventListener('click', event => {
      if (!this.current(handles)) { event.preventDefault(); event.stopImmediatePropagation(); return; }
      if (event.button === 0 && !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey) this.rail.close(false);
    }, true);
    return anchor;
  }
  focusKey() { return this.doc.activeElement?.closest?.('a[data-outcome-link]')?.dataset.outcomeLink ?? null; }
  restoreFocus(url) {
    if (!url || this.doc.activeElement !== this.doc.body) return;
    const anchors = [...this.rowsHost().querySelectorAll('a[data-outcome-link]')];
    const target = this.removedFocus?.url === url ? this.removedFocus.next : url; this.removedFocus = null;
    (anchors.find(el => el.dataset.outcomeLink === target) ?? anchors[0] ?? this.pencil).focus({ preventScroll: true });
  }
  message(words) { this.notice.textContent = words; this.notice.hidden = !words; }
  feedbackMessage(words) { this.feedback.textContent = words; this.feedback.hidden = !words; }
  close(focus) {
    if (!this.form.hidden && !this.record) this.newDraft = { url: this.url.value, title: this.title.value };
    ++this.serial; this.busy = false; this.form.hidden = true; this.pencil.setAttribute('aria-expanded', 'false');
    if (focus) (this.opener?.isConnected ? this.opener : this.pencil).focus();
  }
  edit(record, opener) {
    if (this.busy || !this.mayWrite || !this.rail.handles) return;
    if (!this.form.hidden && !this.record) this.newDraft = { url: this.url.value, title: this.title.value };
    ++this.serial; this.record = record; this.opener = opener; this.busy = false;
    this.url.readOnly = Boolean(record); this.title.readOnly = false; this.save.disabled = false;
    this.url.value = record?.url ?? this.newDraft?.url ?? ''; this.title.value = record?.title ?? this.newDraft?.title ?? ''; this.save.textContent = record ? 'Save' : 'Add link';
    this.message(''); this.form.hidden = false; this.rail.sections.get('previews').details.open = true;
    this.pencil.setAttribute('aria-expanded', 'true'); (record ? this.title : this.url).focus();
  }
  async write(handles, row, removed = false) {
    const { authority_id, authority_epoch } = handles.bootstrap.authority;
    const saved = this.records.find(record => record.url === row.url) ??
      ((row.revision ?? 0) === 0 ? keptLinks(this.records).get(linkURL(row.url)) : null);
    const url = saved?.url ?? row.url;
    const receipt = await this.commands.send(handles, { v: 1, instance_id: handles.bootstrap.instance_id, operation_id: crypto.randomUUID(),
      kind: 'workspace.link_set', target: { workspace_id: handles.workspaceId },
      expected: { authority: { authority_id, authority_epoch }, link_revision: row.revision ?? saved?.revision ?? 0 },
      args: { url, title: row.title, removed } });
    if (receipt.result?.workspace_id !== handles.workspaceId || receipt.result?.link?.url !== url) throw Error('The saved Link could not be confirmed.');
    const link = receipt.result.link;
    if (this.rail?.knowledgeResources && this.current(handles) &&
        !this.records.some(row => row.url === url && row.revision >= link.revision)) {
      // The write receipt omits reader tags. Match the shelf read so that
      // an unchanged tile keeps its open Remove menu when the read lands.
      const shown = { ...link, tags: link.tags ?? saved?.tags ?? [] };
      (this.confirmed ??= new Map()).set(url, shown);
      this.records = [...this.records.filter(row => row.url !== url), shown];
    }
    return link;
  }
  async paste(handles, url) {
    if (!this.current(handles) || !this.mayWrite) throw Error('Links are unavailable.');
    const saved = keptLinks(this.records).get(url);
    // Pasting an existing link must never rename it or offer to remove it.
    if (saved ? !saved.removed : this.previewURLs?.has(url)) return null;
    const pending = this.pasting ??= new Map();
    if (pending.has(url)) {
      await pending.get(url);
      return null;
    }
    const revision = saved?.revision ?? 0;
    pending.set(url, this.write(handles, { url: saved?.url ?? url, title: new URL(url).hostname, revision }));
    try {
      const link = await pending.get(url);
      if (link.revision !== revision + 1 || link.removed) throw Error('The added link could not be confirmed.');
      return link;
    } finally { pending.delete(url); }
  }
  async submit() {
    if (this.busy || !this.mayWrite || this.form.hidden) return;
    const handles = this.rail.handles, serial = this.serial;
    const current = () => serial === this.serial && this.current(handles);
    this.busy = true; this.save.disabled = true; this.url.readOnly = this.title.readOnly = true;
    try {
      const url = this.record ? this.record.url : linkURL(this.url.value);
      const row = { url, title: this.title.value.trim() || new URL(url).hostname, ...(this.record ? { revision: this.record.revision } : {}) };
      await this.write(handles, row);
      if (current()) { if (!this.record) this.url.value = this.title.value = ''; this.close(true); this.rail.changed(); }
    } catch (error) { if (current()) this.message(error.message); }
    finally { if (current()) { this.busy = false; this.save.disabled = false; this.url.readOnly = Boolean(this.record); this.title.readOnly = false; } }
  }
  pinItems(handles, link, act) {
    if (!link || !handles.topic?.id || !handles.linkPinItems) return [];
    const preview = link.revision === 0;
    if (preview && !this.mayWrite) return [];
    const save = async () => {
      const saved = await this.write(handles, link);
      if (!this.current(handles)) return;
      if (saved.removed || !Number.isSafeInteger(saved.seq) || saved.seq <= 0)
        throw Error('The saved Link could not be confirmed.');
      this.rail.changed();
      return saved.seq;
    };
    const choices = handles.linkPinItems(preview ? null : link.seq, preview ? save : null);
    return choices.map(choice => ({ ...choice, act: act(async (_attached, row) => {
      if (row.seq !== link.seq || row.revision !== link.revision || preview && (!this.mayWrite || row.title !== link.title))
        throw Error('This Link has changed. Open its menu again.');
      if (!preview) return choice.act();
      // Before the save returns there is no pin sequence to deduplicate on.
      const pending = this.pinning ??= new Set();
      const url = linkURL(row.url);
      if (pending.has(url)) return;
      pending.add(url);
      try { await choice.act(); }
      finally { pending.delete(url); }
    }) }));
  }

  menu(anchor, at = null) {
    if (!anchor?.isConnected || !this.current(this.rail.handles)) return;
    this.feedbackMessage('');
    if (this.touchDown) this.holdOpened = true;
    if (anchor.getAttribute('aria-selected') === 'true') {
      const request = new this.rail.win.CustomEvent('dossier-set-menu', { bubbles: true, cancelable: true, detail: { at } });
      if (!anchor.dispatchEvent(request)) return;
    }
    const handles = this.rail.handles, url = anchor.dataset.outcomeLink, shelf = this.rail.knowledgeShelf;
    // Private shares can open locally. They have no public Link identity,
    // so never pass their title or address into a workspace action.
    if (shelf && !anchor.linkRecord) {
      this.openMenu = openMessageMenu({ anchor, at, doc: this.doc, win: this.rail.win, sheet: true,
        label: 'Link', heading: anchor.title, markExpanded: false,
        items: [{ label: 'Open in window', glyph: 'openpage', act: anchor.openResource }] });
      return;
    }
    const act = task => async () => {
      if (!this.current(handles)) return;
      const attached = [...this.rowsHost().querySelectorAll('a[data-outcome-link]')]
        .find(el => el.isConnected && el.dataset.outcomeLink === url);
      if (!attached) { this.feedbackMessage('This link is no longer here.'); return; }
      try { await task(attached, attached.linkRecord); }
      catch (error) { if (this.current(handles)) this.feedbackMessage(error.message); }
    };
    this.openMenu = openMessageMenu({ anchor, at, doc: this.doc, win: this.rail.win, sheet: true, label: 'Link',
      ...(anchor.openResource && { heading: anchor.title, markExpanded: false }), items: [
      { label: anchor.openResource ? 'Open in window' : 'Open', glyph: 'openpage', act: act(attached => attached.openResource ? attached.openResource() : attached.click()) },
      { label: 'Copy link', glyph: 'copy', act: act(async (_attached, row) => {
        if (!await copyText(row.url, this.rail.win.navigator)) throw Error('Could not copy this link.');
        if (this.current(handles)) this.feedbackMessage('Link copied.');
      }) },
      ...this.pinItems(handles, anchor.linkRecord, act),
      ...railTileTagChoice(anchor, act((attached, row) => {
        if (row.seq !== anchor.linkRecord.seq || !attached.railTagResource?.writable)
          throw Error('This saved Link has changed. Open its menu again.');
        handles.tagRailResource?.(attached);
      })),
      { label: 'Rename', glyph: 'pencil', disabled: !this.mayWrite, act: act((attached, row) => this.edit(row, attached)) },
      ...(!shelf || this.mayWrite ? [{ label: 'Remove', glyph: 'drop', disabled: !this.mayWrite, act: act(async (attached, row) => {
        if (!this.mayWrite || shelf !== this.rail.knowledgeShelf || (shelf && attached !== anchor))
          throw Error('This link has changed. Open its menu again.');
        if (shelf) return this.rail.dossierSetMenu.removeLinks(handles, [{ url, revision: row.revision }]);
        const urls = [...this.rowsHost().querySelectorAll('a[data-outcome-link]')].map(el => el.dataset.outcomeLink), index = urls.indexOf(row.url);
        await this.write(handles, row, true);
        if (this.current(handles)) { this.removedFocus = { url: row.url, next: urls[index + 1] ?? urls[index - 1] ?? null }; this.rail.changed(); }
      }) }] : []),
    ] });
    // The rail can itself be an overlay, as for its existing image menu.
    if (this.openMenu) this.openMenu.root.style.zIndex = String(Math.max(
      Number(this.rail.win.getComputedStyle(this.openMenu.root).zIndex) || 0,
      (Number(this.rail.win.getComputedStyle(this.rail.host).zIndex) || 0) + 1));
  }
}
