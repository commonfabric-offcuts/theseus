import { listenForFileDrop } from './file-picker.mjs';
import { notebookStore } from './notebook-writing.mjs';
import { fileAttachmentType, imageTypes } from './upload-state.mjs';
import { fileDigest } from './uploads.mjs';
import { namedPastedImage, pasteImages } from './writing-helpers.mjs';
import { wikiReceipt } from './wiki-receipt.mjs';

// Both controls append to one Notes revision. Keep the selected bytes and
// exact requests until Core confirms the save, including across a reload.
export class WikiPageAttachments {
  constructor(frame, current, signal) {
    Object.assign(this, { frame, current, signal });
    this.pageId = frame.page.id;
    this.workspaceId = frame.page.workspace_id;
    this.controls = new Map();
    const { bootstrap } = frame.writing;
    this.binding = {
      instance_id: bootstrap.instance_id, actor_id: bootstrap.actor, kind: 'wiki-attachments',
      page_id: this.pageId, authority_id: bootstrap.authority.authority_id,
      authority_epoch: bootstrap.authority.authority_epoch,
    };
    frame.pageBody.addEventListener('paste', event => {
      if (!this.enabled || frame.pagePhotos.root.hidden || event.defaultPrevented ||
          event.target.closest?.('input, textarea, [contenteditable]')) return;
      pasteImages(event, files => this.add('photo', files.map(namedPastedImage)));
    }, { signal });
    if (this.enabled) void this.run('recover');
  }

  get enabled() {
    const { page, fieldMode } = this.frame;
    return this.current() && !fieldMode && page.can_edit && page.can_attach;
  }

  mount(kind, host, statusHost) {
    const { frame } = this;
    const picker = frame.node('input');
    picker.type = 'file';
    picker.multiple = true;
    picker.hidden = true;
    if (kind === 'photo') picker.accept = 'image/*';
    picker.onchange = () => {
      const files = [...picker.files];
      picker.value = '';
      this.add(kind, files);
    };
    const add = frame.button('', () => picker.click(), 'wiki-add-' + kind);
    const plus = frame.node('span', 'wiki-add-plus', '+');
    plus.setAttribute('aria-hidden', 'true');
    add.append(plus, frame.node('span', '', 'Add ' + kind));
    const notice = frame.node('div', 'wiki-attachment-notice');
    notice.setAttribute('role', 'status');
    statusHost.append(picker, notice);
    this.controls.set(kind, { host, add, notice });
    if (kind === 'photo') listenForFileDrop(host, () => this.enabled, files => this.add(kind, files));
    this.sync();
  }

  sync() {
    for (const [kind, { host, add, notice }] of this.controls) {
      if (this.enabled && !add.parentNode) host.append(add);
      if (!this.enabled) add.remove();
      add.disabled = Boolean(this.busy || this.pending);
      const elsewhere = this.kind !== kind && this.pending && !this.busy;
      notice.hidden = !this.enabled || !this.words || (this.kind !== kind && !elsewhere);
      if (notice.hidden) {
        notice.replaceChildren();
        continue;
      }
      if (elsewhere) {
        notice.textContent = this.kind === 'photo' ? 'Finish the earlier upload in Photos.' : 'Finish the earlier upload in Documents.';
        continue;
      }
      notice.replaceChildren(this.frame.node('span', '', this.words));
      const action = (label, verb) => notice.append(this.frame.button(label, () => this.run(verb), 'knowledge-link'));
      if (this.busy) continue;
      if (this.pending) {
        action('Retry', 'retry');
        if (!this.pending.save) action('Cancel', 'cancel');
      } else if (this.undo) action('Undo', 'undo');
    }
  }

  add(kind, files) {
    if (!files.length || !this.enabled || this.busy || this.pending) return;
    void this.run('add', kind, files);
  }

  request(kind, target, args, expected = {}, operation_id = crypto.randomUUID()) {
    return this.frame.writing.envelope({ kind, target, args, expected, operation_id });
  }

  async prepare(files, kind) {
    const { limits } = this.frame.writing.bootstrap;
    let total = 0;
    for (const file of files) {
      if (kind === 'photo' && !imageTypes.has(file.type)) throw Error('Choose a PNG, JPEG, GIF or WebP photo.');
      const max = imageTypes.has(file.type) ? limits.image_bytes : limits.media_file_bytes;
      total += file.size;
      if (!file.size || file.size > max || new TextEncoder().encode(file.name).length > limits.media_name_utf8_bytes ||
          files.length > limits.attachment_count || total > limits.attachment_bytes) {
        throw Error('Choose smaller files with shorter names, or fewer files.');
      }
    }
    const images = [];
    for (const file of files) {
      const id = crypto.randomUUID(), target = { media_id: id }, publishId = crypto.randomUUID();
      const bytes = await file.arrayBuffer();
      const args = { name: file.name, content_type: fileAttachmentType(file), size_bytes: file.size,
        sha256: await fileDigest(new Blob([bytes])), publish_operation_id: publishId };
      images.push({ id, bytes, begin: this.request('media.begin', target, args, { media_revision: 0 }),
        publish: this.request('media.publish', target, {}, { media_revision: 1 }, publishId) });
    }
    return { kind, images, open: this.request('knowledge.page_notes_open', { page_id: this.pageId }, {}) };
  }

  async upload(image, kind) {
    const { api } = this.frame.writing;
    const { begin, publish, bytes, id } = image;
    const begun = await wikiReceipt(command => api.command(command), begin);
    if (begun.media_id !== id || begun.media_revision !== 1 || begun.state !== 'pending')
      throw Error('The selected file could not be confirmed.');
    const file = new Blob([bytes], { type: begin.args.content_type });
    const ready = await wikiReceipt(command => api.upload(command, file), publish);
    if (ready.media_id !== id || ready.media_revision !== 2 || ready.state !== 'ready' ||
        ready.sha256 !== begin.args.sha256 || ready.content_type !== file.type ||
        ready.name !== begin.args.name || ready.size_bytes !== file.size)
      throw Error('The upload could not be confirmed.');
    if (kind === 'photo' && !ready.inline) throw Object.assign(Error('Choose a readable photo.'), { recorded: true });
    image.ready = true;
    delete image.bytes;
  }

  async append(batch, store) {
    const { api, bootstrap } = this.frame.writing;
    for (const image of batch.images) {
      if (!this.current()) return;
      if (!image.ready) {
        await this.upload(image, batch.kind);
        await store.put(batch);
      }
    }
    if (!this.current()) return;
    const opened = await wikiReceipt(command => api.command(command), batch.open);
    if (!opened.item_id || opened.page_id !== this.pageId) throw Error('The page’s Notes could not be confirmed.');
    const note = await api.view('memory_current', { item_id: opened.item_id });
    const ref = note.source_ref;
    if (note.instance_id !== bootstrap.instance_id || ref?.kind !== 'memory' || ref.id !== opened.item_id ||
        !Number.isSafeInteger(ref.revision) || note.current_revision !== ref.revision ||
        note.owner_scope?.kind !== 'workspace' || note.owner_scope.id !== this.workspaceId ||
        !note.reader_may_write || note.withheld || note.deleted) throw Error('Notes cannot be edited here.');
    const { title, body, references, draft, attachments } = note;
    const before = { title, body, references, draft, attachments: attachments.map(({ id }) => ({ id })) };
    const after = [...before.attachments, ...batch.images.map(({ id }) => ({ id }))];
    const total = attachments.reduce((bytes, item) => bytes + item.size_bytes, 0)
      + batch.images.reduce((bytes, image) => bytes + image.begin.args.size_bytes, 0);
    // There is no uncertain Notes write to preserve in either case. Let
    // the editor select a smaller batch without having to cancel a retry.
    if (total > bootstrap.limits.attachment_bytes)
      throw Object.assign(Error('These files exceed the remaining space in Notes.'), { tooLarge: true });
    if (after.length > bootstrap.limits.attachment_count) {
      const remaining = bootstrap.limits.attachment_count - attachments.length;
      const room = remaining === 1 ? 'one more attachment' : remaining + ' more attachments';
      throw Object.assign(Error('Notes has room for ' + room + '.'), { tooLarge: true });
    }
    const target = { item_id: ref.id };
    batch.save = this.request('memory.revise', target, { ...before, attachments: after }, { item_revision: ref.revision });
    batch.undo = this.request('memory.revise', target, before, { item_revision: ref.revision + 1 });
  }

  async run(verb, kind, files) {
    if (this.busy || !this.enabled) return;
    this.busy = true;
    if (verb === 'add') {
      this.kind = kind;
      this.words = 'Adding…';
      this.undo = null;
    }
    this.sync();
    let store;
    try {
      store = await notebookStore(this.binding, this.frame.doc.defaultView);
      const saved = await store.get();
      if (!this.current()) return;
      // Another tab may have advanced the journal since this tab last tried.
      const operation = batch => batch?.open?.operation_id ?? batch?.save?.operation_id;
      if (!saved && this.persisted) {
        // A different tab has already cancelled or completed this operation.
        // A stale Retry must not re-attach a cancelled file.
        this.pending = null;
        this.persisted = false;
        this.words = 'The earlier change was handled in another tab.';
        await this.frame.refresh();
        return;
      }
      if (saved && operation(saved) !== operation(this.pending)) {
        this.persisted = true;
        this.pending = saved;
        this.kind = saved.kind;
        this.words = 'An earlier change is ready to retry.';
        return;
      }
      if (verb === 'recover') return;
      if (saved) this.pending = saved;
      if (verb === 'cancel' && !this.pending.save) {
        await store.delete();
        this.persisted = false;
        this.pending = this.words = null;
        return;
      }
      if (verb === 'add') this.pending = await this.prepare(files, kind);
      if (verb === 'undo') {
        this.pending = { kind: this.kind, images: [], save: this.undo };
        this.undo = null;
      }
      const batch = this.pending;
      this.words = batch.open ? 'Adding…' : 'Undoing…';
      this.sync();
      await store.put(batch);
      this.persisted = true;
      if (!batch.save) await this.append(batch, store);
      if (!this.current()) return;
      await store.put(batch);
      const { save } = batch;
      const result = await wikiReceipt(command => this.frame.writing.api.command(command), save);
      if (result.item_id !== save.target.item_id || result.revision !== save.expected.item_revision + 1)
        throw Error('The saved Notes revision could not be confirmed.');
      await store.delete();
      this.persisted = false;
      this.pending = null;
      this.undo = batch.undo;
      const count = batch.images.length;
      const added = batch.kind === 'photo'
        ? (count === 1 ? 'Photo added' : count + ' photos added')
        : (count === 1 ? 'File added' : count + ' files added');
      this.words = batch.undo ? added + ' ·' : 'Addition undone.';
      if (this.current()) {
        if (batch.kind === 'file') this.frame.documents.expanded = true;
        await this.frame.refresh();
      }
    } catch (error) {
      if (verb === 'recover') return;
      this.words = error.message;
      if (error.recorded || error.tooLarge) {
        if (error.code === 'REVISION_CONFLICT') this.words = 'Notes changed. Your newer writing was kept.';
        this.persisted = false;
        this.pending = this.undo = null;
        await store.delete().catch(() => { this.words += ' The device copy could not be cleared.'; });
      }
    } finally {
      await store?.close();
      this.busy = false;
      if (this.current()) this.sync();
    }
  }
}
