import { showDossierUndo } from './dossier-undo-notice.mjs';
import { lineText } from './lines.mjs';
import { notebookActionEnvelope } from './notebook-writing.mjs';
import { NotebookStart, sent } from './quick-create.mjs';
import { linkURL } from './workspace-links.mjs';

export function pasteData(data) {
  if (!data) return null;
  // Clipboard files and items can represent the same images. Take one list.
  let files = [...data.files ?? []].filter(file => file.type.startsWith('image/'));
  if (!files.length) files = [...data.items ?? []].filter(item => item.kind === 'file')
    .map(item => item.getAsFile()).filter(file => file?.type.startsWith('image/'));
  if (files.length) return { kind: 'files', files };
  const body = data.getData?.('text/plain') ?? '', text = body.trim();
  if (!text) return null;
  if (/^https?:\/\/[^/?#\s]/i.test(text)) {
    try { return { kind: 'link', url: linkURL(text) }; }
    catch { /* Keep the entire passage as writing. */ }
  }
  const title = Array.from(text.split(/[\r\n]/, 1)[0].trim()).slice(0, 60).join('');
  return { kind: 'page', title, body };
}

export function pasteTarget(event, doc) {
  const editing = el => el?.closest?.('input, textarea, select, [contenteditable], [role="textbox"], dialog, [role="dialog"]');
  return !event.defaultPrevented && !editing(event.target) && !editing(doc.activeElement) &&
    !doc.querySelector('dialog:modal, [role="dialog"][aria-modal="true"]:not([hidden])');
}

function pageChanged(page) {
  const writing = page?.writing;
  return page?.hasPendingRename || writing?.hasLocal || writing?.busy || writing?.conflict ||
    writing?.images.some(image => !image.removed && !image.associated);
}

// One listener per mounted topic home. Bind every completion and inverse to
// the original shelf and authority, even if navigation overtakes the write.
export class KnowledgePaste {
  constructor(owner, rail, { writable, openPage, openedPage }) {
    Object.assign(this, { owner, rail, writable, openPage, openedPage });
    this.hint = owner.node('p', 'knowledge-paste-hint', 'Paste an image, a link or text to add it here.');
    this.hint.hidden = true;
    owner.homeSearch.root.before(this.hint);
    owner.doc.addEventListener('paste', event => this.paste(event), { signal: owner.abort.signal });
  }

  current(handles) {
    const { owner, rail } = this;
    return owner.active() && rail.knowledgeResources === owner.resources && rail.handles === handles &&
      handles?.topic?.id === owner.topic.id;
  }

  available(handles) {
    return this.current(handles) && this.writable() && this.rail.files.available(handles) &&
      this.rail.links.mayWrite && this.rail.creators.get('topic')?.available;
  }

  refresh() { this.hint.hidden = !this.available(this.rail.handles); }

  notice(handles, words, undo, tone = undo ? 'done' : 'note') {
    if (!this.current(handles)) return;
    const { doc, abort: { signal } } = this.owner;
    const run = undo && (async () => {
      try {
        if (!this.available(handles)) throw Error('Knowledge is now read-only.');
        await undo();
      } catch (error) { this.notice(handles, error, null, 'trouble'); }
    });
    let dismiss;
    dismiss = showDossierUndo(doc, lineText(words), run, undefined, 'Undo', {
      tone, preserveFocus: true, removed: () => signal.removeEventListener('abort', dismiss),
    });
    signal.addEventListener('abort', dismiss, { once: true });
  }

  async paste(event) {
    const { owner, rail } = this, { handles } = rail;
    if (!this.available(handles) || owner.host.hidden || owner.home.hidden || owner.doc.hidden || !this.hint.getClientRects().length ||
        !pasteTarget(event, owner.doc)) return;
    const data = pasteData(event.clipboardData);
    if (!data) return;
    event.preventDefault();
    try {
      if (data.kind === 'files') {
        await rail.files.addFiles(handles, data.files, (error, id) => {
          if (error) return this.notice(handles, error, null, 'trouble');
          this.notice(handles, 'Added to Files', async () => {
            const result = await sent(handles.api, rail.files.undoRequest(handles, id), () => {}, '');
            if (result?.message_id !== id || result.removal?.kind !== 'unsent') throw Error('File removal was not confirmed.');
            if (this.current(handles)) rail.filesChanged(handles.topic.id);
          });
        });
      } else if (data.kind === 'link') {
        const link = await rail.links.paste(handles, data.url);
        if (!this.current(handles)) return;
        if (!link) return this.notice(handles, 'Already in Links');
        rail.changed();
        this.notice(handles, 'Added to Links', async () => {
          const removed = await rail.links.write(handles, link, true);
          if (!removed.removed || removed.revision !== link.revision + 1) throw Error('Link removal was not confirmed.');
          if (this.current(handles)) rail.changed();
        });
      } else {
        await this.createPage(handles, data);
      }
    } catch (error) { this.notice(handles, error, null, 'trouble'); }
  }

  async createPage(handles, { title, body }) {
    if (this.creating) throw Error('Wait for the new page to open.');
    const { api, bootstrap, topic } = handles;
    // A lost reply belongs to this exact paste, not the next piece of writing.
    // Retry with the current API, but never reuse an identity across authorities.
    const { authority_id, authority_epoch } = bootstrap.authority;
    const scope = JSON.stringify([bootstrap.instance_id, bootstrap.actor, authority_id, authority_epoch, topic.id]);
    if (this.pageScope !== scope) {
      this.pageScope = scope;
      this.pendingPages = new Map();
    }
    const start = new NotebookStart({ api, bootstrap, scope: { kind: 'topic', id: topic.id },
      again: ' Paste the same writing to try again.' });
    start.pending = this.pendingPages.get(body) ?? null;
    this.creating = true;
    try {
      const id = await start.create(title, body);
      if (!this.current(handles)) return;
      this.rail.createdNotebookPage(id);
      try {
        if (!this.owner.home.hidden && await this.openPage(id) && this.available(handles)) this.openedPage(id)?.rename();
      } finally {
        this.notice(handles, 'New page', () => this.undoPage(handles, id));
      }
    } finally {
      if (start.pending) this.pendingPages.set(body, start.pending);
      else this.pendingPages.delete(body);
      this.creating = false;
    }
  }

  async undoPage(handles, id) {
    if (pageChanged(this.openedPage(id)))
      throw Error('This page has changed. Your writing was kept.');
    // Never delete a later revision, including an edit from another device.
    const request = notebookActionEnvelope(handles.bootstrap, id, { source_ref: { revision: 1 } }, 'memory.delete', { deleted: true });
    const result = await sent(handles.api, request, () => {}, '');
    if (result?.item_id !== id || result.revision !== 2 || !result.deleted) throw Error('Page removal was not confirmed.');
    if (!this.current(handles)) return;
    this.rail.changed();
    const open = this.openedPage(id);
    if (pageChanged(open)) throw Error('Page removed. Your new writing is still open.');
    open?.closeDeleted?.(open);
  }
}
