import { glyph } from './glyphs.mjs';
import { showLine } from './lines.mjs';
import { fileAttachmentType, imageTypes } from './upload-state.mjs';
import { fileDigest } from './uploads.mjs';

const node = (doc, tag, props) => Object.assign(doc.createElement(tag), props);
const describe = count => count === 1 ? 'Added 1 file.' : `Added ${count} files.`;

function request(bootstrap, kind, target, args, expected = {}, operation_id = crypto.randomUUID()) {
  const { authority_id, authority_epoch } = bootstrap.authority;
  return { v: 1, instance_id: bootstrap.instance_id, operation_id, kind, target, args,
    expected: { ...expected, authority: { authority_id, authority_epoch } } };
}

function selectedFiles(files, limits) {
  const encoder = new TextEncoder();
  let total = 0;
  for (const file of files) {
    if (!file.name || encoder.encode(file.name).length > limits.media_name_utf8_bytes ||
        !file.size || file.size > (imageTypes.has(file.type) ? limits.image_bytes : limits.media_file_bytes))
      throw Error(`The file “${file.name}” is empty or exceeds the attachment limits.`);
    total += file.size;
  }
  if (files.length > limits.attachment_count || total > limits.attachment_bytes)
    throw Error('The selected files exceed the count or total size limit.');
  return files.map(file => ({ file, type: fileAttachmentType(file) }));
}

// The picker owns one ordinary post. Media uses the same Core upload and
// publication commands as composer attachments. No editor or draft is opened.
export class RailFiles {
  constructor(rail) {
    const doc = rail.doc, { summary } = rail.sections.get('images');
    this.rail = rail;
    this.batches = new Map();
    this.add = node(doc, 'button', { type: 'button', className: 'notebook-create rail-add file-create', hidden: true });
    this.add.setAttribute('aria-label', 'Add file');
    this.add.append(glyph('add', doc));
    this.input = node(doc, 'input', { type: 'file', multiple: true, hidden: true });
    this.status = node(doc, 'div', { className: 'rail-file-status', hidden: true });
    this.line = node(doc, 'span', {});
    this.line.setAttribute('role', 'status');
    this.retry = node(doc, 'button', { type: 'button', className: 'quiet', textContent: 'Retry', hidden: true });
    this.cancel = node(doc, 'button', { type: 'button', className: 'quiet', textContent: 'Cancel', hidden: true });
    this.status.append(this.line, this.retry, this.cancel);
    summary.append(this.add, this.input);
    summary.after(this.status);
    this.add.onclick = event => {
      event.preventDefault();
      event.stopPropagation();
      const handles = rail.handles;
      if (!this.available(handles) || this.batch(handles)) return;
      this.picker = handles;
      this.input.value = '';
      this.input.click();
    };
    this.input.oncancel = () => { this.picker = null; };
    this.input.onchange = () => {
      const handles = this.picker, files = [...this.input.files];
      this.picker = null;
      this.input.value = '';
      if (!files.length || rail.handles !== handles || !this.available(handles)) return;
      try { return this.addFiles(handles, files); }
      catch (error) { this.paint(error.message); }
    };
    this.retry.onclick = () => {
      const handles = rail.handles, batch = this.batch(handles);
      if (this.available(handles) && batch?.error && !batch.terminal) return this.send(handles, batch);
    };
    this.cancel.onclick = () => {
      const handles = rail.handles, batch = this.batch(handles);
      if (!batch || !this.cancellable(batch)) return;
      batch.controller.abort();
      this.clearBatch(handles, batch);
      this.paint();
      this.add.focus();
    };
  }

  available(handles = this.rail.handles) {
    return Boolean(handles?.topic && handles.readable?.() !== false && handles.addFilesAllowed?.());
  }

  addFiles(handles, files, feedback) {
    if (this.rail.handles !== handles || !this.available(handles)) throw Error('Files are unavailable.');
    if (this.batch(handles)) throw Error('Finish adding the previous files first.');
    const entries = selectedFiles(files, handles.bootstrap.limits);
    const batch = { entries, controller: new AbortController(), feedback };
    this.batches.set(this.key(handles), batch);
    return this.send(handles, batch);
  }

  // A batch is one file-only post. Unsend removes all its attachments from
  // Files together and leaves Core's seen, reply and edit checks in place.
  undoRequest(handles, id) {
    return request(handles.bootstrap, 'message.unsend', { message_id: id }, {});
  }

  key({ bootstrap, topic }) {
    return 'theseus.rail-files.' + JSON.stringify([bootstrap.instance_id, bootstrap.actor,
      bootstrap.authority.authority_id, bootstrap.authority.authority_epoch, topic.id]);
  }

  batch(handles) {
    if (!handles?.topic || !handles.addFilesAllowed) return null;
    const key = this.key(handles);
    if (this.batches.has(key)) return this.batches.get(key);
    let post;
    try { post = JSON.parse(this.rail.win.sessionStorage?.getItem(key) ?? 'null'); }
    catch { return null; }
    const attachments = post?.args?.attachments;
    if (post?.v !== 1 || post.kind !== 'message.post' || post.target?.topic_id !== handles.topic.id ||
        post.instance_id !== handles.bootstrap.instance_id ||
        post.expected?.authority?.authority_id !== handles.bootstrap.authority.authority_id ||
        post.expected.authority.authority_epoch !== handles.bootstrap.authority.authority_epoch ||
        typeof post.operation_id !== 'string' || !Array.isArray(attachments) || !attachments.length ||
        attachments.some(ref => !ref || typeof ref.id !== 'string' || Object.keys(ref).length !== 1) ||
        Object.keys(post.args).length !== 2 || post.args.body !== describe(attachments.length)) return null;
    const batch = { post, attempted: new Set([post.operation_id]), controller: new AbortController(),
      error: 'The file message was not confirmed.' };
    this.batches.set(key, batch);
    return batch;
  }

  clearBatch(handles, batch) {
    const key = this.key(handles);
    if (this.batches.get(key) !== batch) return;
    this.batches.delete(key);
    try { this.rail.win.sessionStorage?.removeItem(key); } catch { /* The exact post can still be checked again. */ }
  }

  cancellable(batch) {
    return !batch.post || !batch.attempted.has(batch.post.operation_id) || batch.terminal;
  }

  paint(words = '') {
    const available = this.available(), batch = available && this.batch(this.rail.handles);
    const changed = this.add.hidden === available || this.add.disabled !== Boolean(batch);
    this.add.hidden = !available;
    this.add.disabled = Boolean(batch);
    if (changed) this.rail.knowledgeShelf?.fileControlChanged();
    const text = available && (words || batch?.error || (batch?.running ? 'Adding files…' : ''));
    showLine(this.line, text || '');
    this.status.hidden = !text;
    this.retry.hidden = !batch?.error || Boolean(batch.terminal);
    this.cancel.hidden = !batch || !this.cancellable(batch);
  }

  async send(handles, batch) {
    if (batch.running) return;
    batch.running = true;
    batch.error = '';
    batch.attempted ??= new Set();
    const key = this.key(handles);
    const ownsBatch = () => this.batches.get(key) === batch;
    const current = () => this.rail.handles === handles && this.available(handles) && ownsBatch();
    const showingTopic = () => this.available() && this.key(this.rail.handles) === key;
    const signal = batch.controller.signal;
    const requireCurrent = () => {
      if (signal.aborted || !current()) throw Error('Return to this topic to finish adding the files.');
    };
    const confirm = async (envelope, send) => {
      requireCurrent();
      let receipt;
      if (batch.attempted.has(envelope.operation_id)) {
        receipt = await handles.api.view('operation', { operation_id: envelope.operation_id }, { signal });
        if (receipt?.instance_id !== envelope.instance_id || receipt.operation_id !== envelope.operation_id)
          throw Error('The saved request could not be checked.');
        if (receipt.status !== 'unknown' || receipt.recorded !== false) return checkReceipt(receipt, envelope);
      }
      requireCurrent();
      batch.attempted.add(envelope.operation_id);
      if (envelope === batch.post) this.paint();
      return checkReceipt(await send(), envelope);
    };
    const checkReceipt = (receipt, envelope) => {
      if (receipt?.instance_id !== envelope.instance_id || receipt.operation_id !== envelope.operation_id || receipt.kind !== envelope.kind)
        throw Error('The request was not confirmed. Retry to check it.');
      if (receipt.recorded && receipt.status === 'committed') return receipt.result;
      batch.terminal = receipt.recorded && receipt.status === 'rejected';
      throw Error(receipt.error?.message ?? 'The request was not confirmed. Retry to check it.');
    };
    this.paint();
    try {
      if (!batch.post) {
        const attachments = [];
        for (const entry of batch.entries) {
          if (!entry.begin) {
            const target = { media_id: crypto.randomUUID() }, publishId = crypto.randomUUID();
            const sha256 = await fileDigest(entry.file);
            entry.begin = request(handles.bootstrap, 'media.begin', target, { name: entry.file.name, content_type: entry.type,
              size_bytes: entry.file.size, sha256, publish_operation_id: publishId }, { media_revision: 0 });
            entry.publish = request(handles.bootstrap, 'media.publish', target, {}, { media_revision: 1 }, publishId);
          }
          const { begin, publish, file, type } = entry, id = begin.target.media_id;
          entry.begun ??= await confirm(begin, () => handles.api.command(begin, { signal }));
          if (entry.begun?.media_id !== id || entry.begun.state !== 'pending' || entry.begun.media_revision !== 1)
            throw Error('The upload preparation did not match the selected file.');
          entry.ready ??= await confirm(publish, () => handles.api.upload(publish, file.slice(0, file.size, type), { signal }));
          if (entry.ready?.media_id !== id || entry.ready.state !== 'ready' || entry.ready.media_revision !== 2 ||
              entry.ready.name !== file.name || entry.ready.content_type !== type ||
              entry.ready.sha256 !== begin.args.sha256 || entry.ready.size_bytes !== file.size)
            throw Error('The uploaded file did not match the selection.');
          attachments.push({ id });
        }
        requireCurrent();
        batch.post = request(handles.bootstrap, 'message.post', { topic_id: handles.topic.id },
          { body: describe(attachments.length), attachments });
      }
      requireCurrent();
      this.rail.win.sessionStorage?.setItem(key, JSON.stringify(batch.post));
      const result = await confirm(batch.post, () => handles.api.command(batch.post));
      if (typeof result?.message_id !== 'string' || result.topic?.id !== handles.topic.id)
        throw Error('The file message could not be confirmed.');
      this.clearBatch(handles, batch);
      if (showingTopic()) {
        if (this.rail.knowledgeResources) this.rail.filesChanged(handles.topic.id);
        else this.rail.changed();
        this.paint();
        batch.feedback?.(null, result.message_id);
      }
    } catch (error) {
      if (!signal.aborted) {
        batch.error = error.message;
        if (ownsBatch() && batch.feedback) {
          // A rejected paste has no Retry. Release it even if the user left
          // the topic, but retain unknown posts for exact confirmation.
          if (batch.terminal) this.clearBatch(handles, batch);
          if (showingTopic()) {
            if (batch.terminal) this.paint();
            batch.feedback(error);
          }
        }
      }
    } finally {
      batch.running = false;
      if (ownsBatch() && showingTopic()) this.paint();
    }
  }
}
