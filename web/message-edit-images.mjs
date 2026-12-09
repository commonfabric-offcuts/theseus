import { Editor, editorKey, restoreEditor } from './editor.mjs';
import { RecoveryJournal } from './journal.mjs';
import { EditorSession } from './session.mjs';
import { Uploads } from './uploads.mjs';
import { imageBarrier, imageTypes } from './upload-state.mjs';
import { namedPastedImage } from './writing-helpers.mjs';

// The edit's Web Lock also owns these local bytes. Use the same serialized
// transition, byte validation and media confirmation as composer uploads.
export function editImageStorage(key, transaction) {
  const imageKey = 'edit-images:' + key;
  const byteKey = id => `${imageKey}:${id}`;
  const get = (id) => transaction('readonly', rows => {
    const request = rows.get(id);
    return () => request.result ?? null;
  });
  const owns = (row, id) => row?.snapshot.uploadState?.entries.some(entry => entry.bytes_ref === id);
  const writable = guard => {
    if (!guard()) throw Error('The edit is no longer open for this image.');
  };
  const journal = new RecoveryJournal({
    get: () => get(imageKey),
    put: (row, guard = () => true) => transaction('readwrite', rows => {
      writable(guard);
      rows.put(row, imageKey);
    }),
    capture: async (row, bytes, guard) => {
      // Store ArrayBuffer because WebKit can refuse a File in IndexedDB.
      const { blob, ...meta } = bytes;
      const data = await blob.arrayBuffer();
      return transaction('readwrite', rows => {
        writable(guard);
        rows.add({ ...meta, data }, byteKey(bytes.id));
        rows.put(row, imageKey);
      });
    },
    readBytes: async (_rowId, id) => {
      const [row, bytes] = await Promise.all([get(imageKey), get(byteKey(id))]);
      if (!owns(row, id) || !bytes || bytes.id !== id) throw Error('The retained image bytes are unavailable.');
      return { ...bytes, blob: new Blob([bytes.data], { type: bytes.metadata.type }) };
    },
    releaseBytes: async (next, stamp, ids, guard) => {
      const row = await get(imageKey);
      if (row?.stamp !== stamp || ids.some(id => !owns(row, id) || owns(next, id)) || !guard()) return false;
      return transaction('readwrite', rows => {
        writable(guard);
        for (const id of ids) rows.delete(byteKey(id));
        rows.put(next, imageKey);
        return true;
      });
    },
  }, key);
  return { journal, end: async next => {
    // The edit is ending, so in-flight selections can no longer write.
    // Retire the image bytes and the text/Save row in the same transaction.
    const row = await get(imageKey);
    return transaction('readwrite', rows => {
      for (const entry of row?.snapshot.uploadState?.entries ?? []) {
        if (entry.bytes_ref) rows.delete(byteKey(entry.bytes_ref));
      }
      rows.delete(imageKey);
      if (next) rows.put(next, key); else rows.delete(key);
    });
  } };
}

export class MessageEditImages {
  constructor(writing, registry) {
    this.writing = writing;
    this.registry = registry;
    this.journal = writing.store.images.journal;
    this.context = { instanceId: writing.bootstrap.instance_id, actor: writing.bootstrap.actor,
      kind: 'edit', sourceRef: { kind: 'message-edit', id: writing.message.id } };
    this.uploads = null;
    this.notice = '';
    this.captures = new Set();
    this.leaving = false;
  }
  get current() {
    const w = this.writing;
    return w.started && !this.leaving && !w.closed && !w.over && !w.pending && !w.readOnly && w.state !== 'saving';
  }
  get refs() {
    return (this.uploads?.current() ?? []).filter(entry => entry.association)
      .map(entry => ({ id: entry.association.media_id }));
  }
  get hasImages() { return Boolean(this.uploads?.current().length); }
  confirmedAttachments(refs) {
    const byId = new Map(this.writing.existingAttachments.map(item => [item.id, item]));
    for (const entry of this.uploads?.current() ?? []) {
      if (!entry.ready_descriptor) continue;
      const { media_id: id, name, content_type, size_bytes, sha256, inline } = entry.ready_descriptor;
      byId.set(id, { id, name, content_type, size_bytes, sha256, inline });
    }
    return refs.every(ref => byId.has(ref.id)) ? refs.map(ref => byId.get(ref.id)) : null;
  }
  get block() {
    if (!this.uploads) return null;
    if (this.uploads.removing.size) return 'Wait for the image to be removed.';
    if (this.uploads.current().some(file => file.remove_requested)) return 'Retry removing the image before saving.';
    return imageBarrier(this.uploads.editor)?.replace('before sending.', 'before saving.') ?? null;
  }
  async load() {
    const row = await this.journal.own(editorKey(this.context));
    if (row) this.open(row.snapshot);
  }
  open(snapshot = null) {
    const registry = this.registry, journal = this.journal;
    const editor = snapshot ? restoreEditor(this.context, null, snapshot) : new Editor(this.context);
    for (const entry of editor.uploadState?.entries ?? []) {
      // This editor has no live capture from before a reload.
      if (entry.bytes_state === 'capturing' && !entry.bytes_ref) entry.bytes_state = 'memory-only';
    }
    const session = new EditorSession(editor, { api: registry.api, journal, snapshot,
      authority: registry.runtime.current, runtime: registry.runtime });
    const current = () => this.uploads?.editor === editor && !this.writing.closed && !this.writing.over;
    session.registered = current;
    return this.uploads = new Uploads(session, registry, {
      current, changed: () => this.writing.notify(),
      leaving: () => this.leaving, trackCapture: capture => this.trackCapture(capture),
    });
  }
  stop() {
    for (const transport of this.uploads?.aborters.values() ?? []) transport.abort();
  }
  keepCaptures() {
    this.leaving = true;
    this.stop();
    return Promise.allSettled(this.captures);
  }
  trackCapture(capture) {
    this.captures.add(capture);
    const finished = () => this.captures.delete(capture);
    capture.then(finished, finished);
  }
  async add(files) {
    if (!this.current) return;
    this.notice = '';
    try {
      const uploads = this.uploads ?? this.open();
      const limits = this.registry.bootstrap.limits;
      const existing = this.writing.existingAttachments;
      const results = await Promise.allSettled(files.map(async file => {
        if (!file || !imageTypes.has(file.type)) throw Error('Choose a PNG, JPEG, GIF or WebP image.');
        const added = uploads.current();
        const sizes = [...existing.map(item => item.size_bytes), ...added.map(item => item.file?.size)];
        if (sizes.some(size => !Number.isSafeInteger(size))) throw Error('Read the saved attachments again before adding an image.');
        if (sizes.length >= limits.attachment_count || sizes.reduce((sum, size) => sum + size, file.size) > limits.attachment_bytes)
          throw Error('The message would exceed the attachment count or combined size limit.');
        this.writing.touch();
        await uploads.add(namedPastedImage(file));
      }));
      this.notice = results.filter(result => result.status === 'rejected').map(result => result.reason.message).join(' ');
    } catch (error) { this.notice = error.message; }
    finally { this.writing.notify(); }
  }
}
