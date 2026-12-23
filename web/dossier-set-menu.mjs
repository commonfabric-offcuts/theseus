import { openDossierTagPicker } from './dossier-tag-picker.mjs';
import { pageLink, placeLink } from './links.mjs';
import { copyText, openMessageMenu } from './message-menu.mjs';
import { imageAddress } from './image-rail-menu.mjs';
import { dossierUndoNotice, DOSSIER_UNDO_MS } from './dossier-undo-notice.mjs';
import { mountToast } from './toast-tray.mjs';

const dossierCount = count => `${count} ${count === 1 ? 'dossier' : 'dossiers'}`;
const updateCoversItem = { key: 'update-covers', glyph: 'refresh' };
const coverUpdates = count => `${count} cover update${count === 1 ? '' : 's'}`;
const pageCount = count => `${count} ${count === 1 ? 'page' : 'pages'}`;
const fileCount = count => `${count} ${count === 1 ? 'file' : 'files'}`;
const linkCount = count => `${count} ${count === 1 ? 'link' : 'links'}`;
const tagChoice = tag => ({ ...tag, applied: tag.state === 'all', tag_revision: 0 });
const batchTarget = ({ message_id }, revision, fields = {}) => ({ message_id, revision, ...fields });
const archiveBusyMessage = 'A dossier change is still running. Swipe again when it finishes.';

export class DossierSetMenu {
  constructor({ host, selection, handles, linksMayWrite }) {
    Object.assign(this, { host, selection, handles, linksMayWrite });
    this.pending = new Map();
  }

  scope(handles) {
    const { instance_id, actor, authority } = handles.bootstrap;
    return JSON.stringify([instance_id, actor, authority.authority_id, authority.authority_epoch, handles.topic.id]);
  }

  current(handles) {
    const live = this.handles();
    return Boolean(live?.topic && live.readable?.() !== false && live.topicReadAllowed?.() !== false &&
      this.scope(live) === this.scope(handles));
  }

  dismiss(restore = false) {
    const session = this.session;
    const wasOpen = Boolean(session?.cancelOpen || session?.overlay?.root?.isConnected);
    session?.cancelOpen?.();
    session?.overlay?.close(restore);
    this.session = null;
    return wasOpen;
  }

  reset() {
    this.dismiss();
    this.showing = null;
    this.dismissNotice();
  }

  dismissNotice() {
    this.noticeMount?.dismiss();
    this.noticeMount = this.notice = null;
  }

  message(words, button = null, dossierTitle, tone = button?.label === 'Retry' ? 'trouble' : button ? 'done' : 'note', duration) {
    const doc = this.host.ownerDocument;
    this.dismissNotice();
    const undo = button?.label === 'Undo' || button?.label === 'Undo ⌘Z';
    const notice = this.notice = dossierUndoNotice(doc, words, button?.act, button?.label, dossierTitle);
    notice.className = 'release-toast dossier-set-notice';
    this.noticeMount = mountToast(doc, notice, {
      tone, undo, duration, removed: () => { if (this.notice === notice) this.notice = null; },
    });
  }

  async open(anchor, at, { status = null, tags = false, focusKey = null } = {}) {
    const handles = this.handles();
    if (!handles?.topic || !this.current(handles)) return;
    const ids = [...this.selection.ids], limit = this.selection.limit;
    if (!ids.length || ids.length > limit || anchor.getAttribute('aria-selected') !== 'true') return;
    this.dismiss();
    if (!status && this.notice && !this.notice.querySelector('button')) {
      this.dismissNotice();
    }
    const doc = anchor.ownerDocument;
    const session = { handles, ids, anchor, at, version: this.selection.version,
      notebook: this.selection.section === 'notebook', files: this.selection.section === 'images',
      links: this.selection.section === 'previews' };
    this.session = session;
    session.sameSet = () => this.session === session && this.selection.version === session.version && this.current(handles);
    const current = session.current = () => session.sameSet() && anchor.isConnected;
    const cancelPendingSet = event => { if (event.target !== anchor && !anchor.contains(event.target)) this.dismiss(); };
    doc.addEventListener('pointerdown', cancelPendingSet, true);
    session.cancelOpen = () => doc.removeEventListener('pointerdown', cancelPendingSet, true);
    try {
      const state = await this.read(session);
      if (!state) return;
      if (state.unavailable.length) return this.refresh(session, state.unavailable, { tags });
      if (tags) this.tags(session, state, status);
      else if (session.notebook) this.notebookMenu(session, state, status, focusKey);
      else if (session.files) this.fileMenu(session, state, status, focusKey);
      else if (session.links) this.linkMenu(session, state, status, focusKey);
      else this.menu(session, state, status, focusKey);
    } catch (error) {
      if (current()) this.message(error.message, null, undefined, 'trouble');
    } finally {
      session.cancelOpen?.();
      session.cancelOpen = null;
    }
  }

  async shortcut(anchor, ids, key) {
    const handles = this.handles();
    if (!handles?.topic || !this.current(handles)) return;
    const title = ids.length === 1 && anchor.querySelector('.open-dossier-title, .shelf-title')?.textContent;
    const current = () => this.current(handles) && anchor.isConnected;
    const session = { handles, ids, current, sameSet: () => false, shortcut: { key, title } };
    const dossierUndo = session.dossierUndo = this.reserveUndo(handles, session);
    try {
      const state = await this.read(session);
      if (!state) return;
      if (state.unavailable.length) return this.message(`Nothing changed. ${dossierCount(state.unavailable.length)} could not be used.`);
      await this.changeDossiers(session, state.items, key);
    } catch (error) {
      if (current()) this.message(error.message, null, undefined, 'trouble');
    } finally {
      if (!dossierUndo.started) dossierUndo.undo?.discard?.();
    }
  }

  async read(session, tagName) {
    if (!session.current()) return null;
    if (session.files) return this.readFiles(session);
    if (session.links) {
      const unavailable = [], targets = [];
      for (const id of session.ids) {
        const row = this.selection.rowFor(id)?.linkRecord;
        if (row?.url === id && Number.isSafeInteger(row.revision) && row.revision >= 0) {
          targets.push({ url: row.url, revision: row.revision });
        } else unavailable.push(id);
      }
      return { unavailable, targets };
    }
    const { handles, ids } = session, topic_id = handles.topic.id;
    const answer = session.notebook
      ? await handles.view('memory_selection', { topic_id, item_ids: ids }, 'foreground')
      : await handles.view('dossier_selection', {
        topic_id, message_ids: ids, ...(tagName === undefined ? {} : { tag_name: tagName }),
      }, 'foreground');
    if (!session.current()) return null;
    const admitted = new Set(answer.items?.map(item => session.notebook ? item.item_id : item.message_id));
    const unavailable = new Set(answer.unavailable);
    if (answer.instance_id !== handles.bootstrap.instance_id || answer.topic_id !== topic_id ||
        admitted.size !== answer.items?.length || unavailable.size !== answer.unavailable?.length ||
        admitted.size + unavailable.size !== ids.length || ids.some(id => admitted.has(id) === unavailable.has(id))) {
      throw Error(session.notebook ? 'The page selection could not be confirmed.' : 'The dossier selection could not be confirmed.');
    }
    return answer;
  }

  async readFiles(session) {
    const { handles, ids } = session, topic_id = handles.topic.id;
    const files = ids.map(id => {
      const row = this.selection.rowFor(id);
      const file = row?.railImage ?? row?.railFile;
      return { id, file, image: Boolean(row?.railImage) };
    });
    const sources = [...new Set(files.filter(({ id, file }) => file?.attachment.id === id &&
      file.topic_id === topic_id).map(({ file }) => file.source_ref.id))];
    if (!sources.length) return { unavailable: ids, links: [], targets: [] };
    const messages = await this.readFileSources(session, sources);
    if (!messages || !session.current()) return null;
    const roots = new Map(), links = [], unavailable = [];
    let latestSource = 0;
    for (const { id, file, image } of files) {
      const item = messages.get(file?.source_ref.id);
      const position = item?.stack_position;
      if (file?.attachment.id !== id || file.topic_id !== topic_id ||
          !item?.attachments?.some(attachment => attachment.id === id) ||
          !position?.root_id || !Number.isSafeInteger(position.aside_revision) || !Number.isSafeInteger(item.seq)) {
        unavailable.push(id);
        continue;
      }
      links.push(image ? imageAddress(file) : placeLink({ kind: 'topic', id: topic_id, message: item.id }));
      latestSource = Math.max(latestSource, item.seq);
      if (!position.below && !position.trashed) roots.set(position.root_id, position.aside_revision);
    }
    if (unavailable.length || !roots.size) return { unavailable, links, targets: [] };
    const latest = await handles.view('topic_messages', { topic_id, audience: 'all', direction: 'before', limit: 1 }, 'foreground');
    if (!session.current()) return null;
    const through = latest.items?.[0]?.seq;
    if (latest.instance_id !== handles.bootstrap.instance_id || latest.items?.length !== 1 || latest.items[0].topic_id !== topic_id ||
        !Number.isSafeInteger(through) || through < latestSource) throw Error('The file archive boundary could not be confirmed.');
    const targets = [...roots].map(([message_id, revision]) => ({ message_id, revision, through }));
    return { unavailable, links, targets };
  }

  async readFileSources(session, sources) {
    const { handles } = session, topic_id = handles.topic.id;
    const pending = [sources], messages = new Map();
    while (pending.length) {
      if (!session.current()) return null;
      const ids = pending.pop();
      let answer;
      try {
        answer = await handles.view('topic_messages', { topic_id, message_ids: ids }, 'foreground');
      } catch (error) {
        if (!session.current()) return null;
        if ((error?.details?.error?.code ?? error?.code) !== 'VIEW_TOO_LARGE' || ids.length < 2) throw error;
        // A named read is complete or refused. Keep both halves in selection order.
        const middle = Math.floor(ids.length / 2);
        pending.push(ids.slice(middle), ids.slice(0, middle));
        continue;
      }
      if (!session.current()) return null;
      const requested = new Set(ids);
      if (answer?.instance_id !== handles.bootstrap.instance_id || answer.next_cursor !== null ||
          !Array.isArray(answer.items) || answer.items.length !== ids.length) {
        throw Error('The selected files could not be confirmed.');
      }
      for (const item of answer.items) {
        if (item?.topic_id !== topic_id || !requested.delete(item.id)) throw Error('The selected files could not be confirmed.');
        messages.set(item.id, item);
      }
    }
    return messages;
  }

  fileMenu(session, state, status, focusKey) {
    const items = [{ key: 'copy', label: 'Copy links', glyph: 'link', act: () => this.copy(session, state.links) }];
    if (state.targets.length) items.push({
      key: 'archive', label: `Archive ${dossierCount(state.targets.length)}`, glyph: 'archive',
      act: () => this.batch(session, 'stack.aside', { clear_new: true }, state.targets, 'archive'),
    });
    this.show(session, items, `${fileCount(session.ids.length)} selected`, status, focusKey);
  }

  linkMenu(session, { targets }, status, focusKey) {
    const { handles, ids } = session;
    const items = [{ key: 'copy', label: 'Copy links', glyph: 'link', act: () => this.copy(session, ids) }];
    if (handles.workspaceId && this.linksMayWrite?.()) items.push({
      key: 'remove', label: `Remove ${ids.length} from Links (for everyone)`, glyph: 'drop', place: 'danger',
      act: () => session.current() && this.removeLinks(handles, targets, session),
    });
    this.show(session, items, `${linkCount(ids.length)} selected`, status, focusKey);
  }

  // A single Knowledge tile shares the set's receipt checks, retry and Undo,
  // without creating a selection or disturbing an existing one.
  removeLinks(handles, targets, session) {
    if (!handles.workspaceId || !this.linksMayWrite?.()) return;
    return this.send(handles, { kind: 'workspace.link_batch_remove', target: { workspace_id: handles.workspaceId },
      args: { targets }, session });
  }

  menu(session, state, status, focusKey) {
    const { handles, ids, anchor, at } = session, size = ids.length;
    const kept = state.items.filter(item => item.starred).length;
    const archived = size - kept;
    const archiveLabel = kept === 0 ? `Archive ${size}` :
      archived === 0 ? `Close ${kept}` : `Archive ${archived}, close ${kept}`;
    const starred = !state.items.every(item => item.starred);
    const run = (act, options, targets, key) => () => {
      if (!session.current()) return;
      const retained = starred ? undefined : new Set(ids.filter(id => this.selection?.rowFor?.(id)?.hasAttribute('data-kept')));
      this.batch(session, act, options, state.items.map(targets), key, retained);
    };
    const items = [{
      key: 'mark-done', label: 'Mark done', glyph: 'seat-done',
      act: () => this.changeDossiers(session, state.items, 'mark-done'),
    }, {
      key: 'star', label: `${starred ? 'Star' : 'Unstar'} ${size}`, glyph: starred ? 'star' : 'starred',
      act: run('message.star', { starred }, item => batchTarget(item, item.star_revision, {
        stars: item.stars, ...(starred ? { fold_revision: item.fold_revision } : {}),
      }), 'star'),
    }];
    const covers = state.items.filter(item => item.cover_refresh_eligible === true && item.cover_refresh_pending === false &&
      Number.isSafeInteger(item.cover_revision) && item.cover_revision >= 0)
      .map(({ message_id, cover_revision }) => ({ message_id, cover_revision }));
    if (covers.length) items.push({
      ...updateCoversItem, label: `Update ${covers.length} ${covers.length === 1 ? 'cover' : 'covers'}`,
      act: () => this.batch(session, 'stack.cover_refresh', {}, covers, updateCoversItem.key),
    });
    if (handles.bootstrap.actor_kind === 'human') {
      items.push({ key: 'tags', label: 'Tags…', glyph: 'dossier', act: () => {
        if (session.current()) this.tags(session, state);
      } });
    }
    items.push({ key: 'copy', label: 'Copy links', glyph: 'link', act: () => this.copy(session) }, {
      key: 'aside', label: archiveLabel, glyph: archived === 0 ? 'close' : 'archive',
      act: () => this.changeDossiers(session, state.items, 'aside'),
    }, {
      key: 'trash', label: `Move ${size} to Trash`, glyph: 'trash',
      act: () => this.changeDossiers(session, state.items, 'trash'),
    });
    this.show(session, items, `${dossierCount(size)} selected`, status, focusKey);
  }

  notebookMenu(session, state, status, focusKey) {
    const count = session.ids.length;
    const starred = !state.items.every(item => item.starred);
    const deletable = state.items.filter(item => item.reader_may_delete);
    const run = (act, value, rows, revision, key) => () => {
      const { handles } = session;
      if (!session.current() || !rows.length || rows.length > this.selection.limit) return;
      const targets = rows.map(item => ({ item_id: item.item_id, revision: item[revision] }));
      return this.send(handles, { kind: 'memory.batch', target: { topic_id: handles.topic.id },
        args: { act, value, targets }, session, key });
    };
    const items = [{
      key: 'star', label: `${starred ? 'Star' : 'Unstar'} ${count}`, glyph: starred ? 'star' : 'starred',
      act: run('memory.star', starred, state.items, 'star_revision', 'star'),
    }, {
      key: 'copy', label: 'Copy links', glyph: 'link', act: () => this.copy(session),
    }];
    if (deletable.length) items.push({
      key: 'delete', label: `Delete ${deletable.length}${deletable.length === count ? '' : ` of ${count}`}`,
      glyph: 'drop', place: 'danger', act: run('memory.delete', true, deletable, 'revision', 'delete'),
    });
    this.show(session, items, `${pageCount(count)} selected`, status, focusKey);
  }

  show(session, items, label, status, focusKey) {
    const { handles, anchor, at } = session;
    const pending = this.pending.get(this.scope(handles));
    if (pending?.running && pending.args.act === 'stack.cover_refresh') {
      session.pendingRefresh = pending;
      items = [{ ...updateCoversItem, label: 'Requesting cover updates…', disabled: true }];
    } else if (pending) {
      items = [{ key: 'retry', label: 'Retry pending action', glyph: 'reply', disabled: pending.running,
        act: () => this.send(handles, pending) }];
    }
    session.overlay = openMessageMenu({ anchor, at, sheet: true, label, heading: label, status, focusKey, items,
      wrapStatus: focusKey === updateCoversItem.key,
      doc: anchor.ownerDocument, win: anchor.ownerDocument.defaultView });
  }

  async copy(session, fileLinks = null) {
    if (!session.current()) return;
    const { handles, ids, anchor } = session;
    const scope = { kind: 'topic', id: handles.topic.id };
    const links = fileLinks ?? (session.notebook
      ? ids.map(item => pageLink(scope, item))
      : ids.map(message => placeLink({ ...scope, message, land: 'dossier' })));
    const copied = await copyText(links.join('\n'), anchor.ownerDocument.defaultView.navigator);
    if (session.current()) this.message(copied ? `Copied ${ids.length} ${ids.length === 1 ? 'link' : 'links'}.`
      : session.files ? 'Could not copy the file links.'
        : session.links ? 'Could not copy the selected links.'
        : session.notebook ? 'Could not copy the page links.' : 'Could not copy the dossier links.');
  }

  tags(session, state, status = null) {
    const { anchor, handles, ids } = session;
    const tags = new Map(state.tags.map(tag => [tag.key, tagChoice(tag)]));
    const name = `${dossierCount(ids.length)} selected`;
    session.overlay = openDossierTagPicker({
      anchor, dossierName: name, outcomeName: handles.workspaceTitle, set: true, statusNote: status,
      isCurrent: session.current, undoSet: handles.undoFeed,
      loadTags: async () => ({ tags: [...tags.values()].filter(tag => tag.state !== 'none'), name }),
      readNames: async prefix => {
        const label = prefix.toLowerCase();
        const matches = [...tags.values()].filter(tag => tag.name.toLowerCase().startsWith(label));
        return { items: matches.slice(0, 24), exact: matches.find(tag => tag.name.toLowerCase() === label) };
      },
      writeTag: async (tag, applied, callbacks) => {
        try {
          const latest = await this.read(session, tag.name);
          if (!latest) return;
          if (latest.unavailable.length) return this.refresh(session, latest.unavailable, { tags: true });
          const key = latest.requested_tag.key;
          const now = latest.tags.find(each => each.key === key);
          if ((now?.state ?? 'none') !== (tag.state ?? 'none')) {
            this.message('Nothing changed. Tag assignments changed. Choose the tag again.');
            session.overlay?.close(true);
            return this.open(anchor, session.at, { tags: true, status: 'Tag assignments changed. Choose the tag again.' });
          }
          const name = latest.requested_tag.name;
          const reply = await this.batch(session, 'stack.tag', { name, applied },
            latest.items.map(item => batchTarget(item, item.tag_revision)), 'tags');
          if (!reply) return callbacks.refused(Error('The tag change needs confirmation below.'));
          const row = tagChoice({ key, name, state: applied ? 'all' : 'none' });
          tags.set(key, row);
          callbacks.committed({ ...row, changed: reply.changed });
        } catch (error) {
          callbacks.refused(error);
        }
      },
    });
  }

  refresh(session, unavailable, { count = unavailable.length, tags = false, focusKey = null, reason } = {}) {
    if (!session.sameSet()) return;
    const { anchor, at } = session;
    if (unavailable.length) this.selection.drop(unavailable);
    const size = this.selection.ids.size;
    const label = (session.files ? fileCount : session.links ? linkCount : session.notebook ? pageCount : dossierCount)(count);
    const words = reason ?? `Nothing changed. ${label} could not be used.`;
    const next = anchor.getAttribute('aria-selected') === 'true' && anchor.isConnected
      ? anchor : this.selection.rowFor([...this.selection.ids][0]);
    // The reopened menu already shows the refusal. A duplicate toast covers its actions on phones.
    if (reason && next) this.dismissNotice();
    else if (reason) this.message(words, null, undefined, 'trouble');
    else this.message(size ? `${words} Choose the action again.` : words);
    if (next) this.open(next, at, { status: words, tags, focusKey });
  }

  changeDossiers(session, items, key) {
    const archive = key === 'aside' || key === 'mark-done';
    const options = archive ? { clear_new: true } : { trashed: true };
    if (key === 'mark-done') options.done = true;
    return this.batch(session, archive ? 'stack.aside' : 'stack.trash', options,
      items.map(item => batchTarget(item, item[archive ? 'aside_revision' : 'trash_revision'], { through: item.through })), key);
  }

  batch(session, act, options, targets, key, keptRoots = new Set()) {
    const { handles } = session, limit = this.selection.limit;
    if (!session.current() || !targets.length || targets.length > limit) return;
    const unstarKept = act === 'message.star' && options.starred === false && keptRoots.size > 0;
    const dossierUndo = !session.files && (unstarKept || ['stack.aside', 'stack.trash'].includes(act))
      ? session.dossierUndo ?? this.reserveUndo(handles, session) : null;
    return this.send(handles, { kind: 'stack.batch', target: { topic_id: handles.topic.id },
      args: { act, ...options, targets }, session, key, dossierUndo, keptRoots, unstarKept });
  }

  hideDossiers(args, feedback) {
    const handles = this.handles();
    if (!handles?.topic || !this.current(handles)) return;
    const pending = this.pending.get(this.scope(handles));
    if (pending) {
      if (pending.quietHide && !pending.running && JSON.stringify(pending.args) === JSON.stringify(args)) {
        pending.quietHide = feedback;
        return this.send(handles, pending);
      }
      feedback.failed('A dossier change is still running.');
      return;
    }
    const dossierUndo = this.reserveUndo(handles, { entryKind: 'kept-dossier' });
    return this.send(handles, { kind: 'stack.hide', target: { topic_id: handles.topic.id }, args,
      quietHide: feedback, dossierUndo });
  }

  async archiveRow(root, callbacks) {
    const handles = this.handles();
    const current = () => Boolean(handles?.topic && this.current(handles) && callbacks.current());
    if (!current()) return;
    const pending = this.pending.get(this.scope(handles));
    if (pending) {
      if (pending.running) callbacks.refused(archiveBusyMessage);
      else this.retryNotice(handles, pending, true);
      return;
    }
    const rowArchive = { ...callbacks, root };
    rowArchive.undo = handles.rememberDossierUndo?.(() => {
      rowArchive.dismissUndo?.();
      this.send(handles, { kind: 'stack.batch_undo', target: { topic_id: handles.topic.id, operation_id: rowArchive.forward },
        args: {}, rowUndo: rowArchive, quietUndo: true });
      return false;
    }, { kind: 'kept-dossier',
      ready: () => Boolean(rowArchive.forward && this.current(handles) && !this.pending.has(this.scope(handles))) });
    try {
      const selection = await this.read({ handles, ids: [root], current });
      if (!selection || !current()) { rowArchive.undo?.discard(); return; }
      const item = selection.items[0];
      if (!item || typeof item.starred !== 'boolean' || !Number.isSafeInteger(item.through) || item.through < 1 ||
          !Number.isSafeInteger(item.aside_revision) || item.aside_revision < 0) {
        rowArchive.undo?.discard();
        callbacks.refused('The dossier changed. Choose it again.');
        return;
      }
      return await this.send(handles, { kind: 'stack.batch', target: { topic_id: handles.topic.id },
        args: { act: 'stack.aside', clear_new: true, targets: [batchTarget(item, item.aside_revision, { through: item.through })] },
        rowArchive });
    } catch (error) {
      rowArchive.undo?.discard();
      if (current()) callbacks.refused(error.message);
    }
  }

  reserveUndo(handles, { notebook, files, links, shortcut, entryKind } = {}) {
    const entry = {};
    const ready = () => {
      if (!this.current(handles)) return false;
      const pending = this.pending.get(this.scope(handles));
      if (pending && !pending.running) this.retryNotice(handles, pending);
      return !pending && Boolean(entry.operationId);
    };
    const undoKind = links ? 'workspace.link_batch_undo' : notebook ? 'memory.batch_undo' : 'stack.batch_undo';
    entry.undo = handles.rememberDossierUndo?.((_at, report) => {
      entry.used = true;
      entry.dismissNotice?.();
      const target = links ? { workspace_id: handles.workspaceId } : { topic_id: handles.topic.id };
      this.send(handles, { kind: undoKind, target: { ...target, operation_id: entry.operationId },
        args: {}, undoWords: report && entry.words, undoTitle: entry.title, quietUndo: entry.quiet, forwardNotice: entry.notice });
      return false;
    }, { ready, kind: entryKind ?? (links ? 'workspace.link_batch_remove' : files ? 'file.archive' : notebook ? 'memory.batch' :
      shortcut ? 'rail-dossier-shortcut' : 'stack.batch') });
    return entry;
  }

  remember(handles, operation_id, count, options, entry = null) {
    const { notebook, files, links, shortcut, undoWords, undoTitle, action, moved, retryNotice } = options;
    entry ??= this.reserveUndo(handles, options);
    Object.assign(entry, { operationId: operation_id, words: undoWords, title: undoTitle });
    const { undo } = entry;
    if (entry.used) return;
    if (action === 'mark-done') {
      // Starred dossiers stay visible. Count completions, not rows that moved.
      this.message(`Marked ${dossierCount(count)} done`, undo && { label: 'Undo', act: undo }, '');
      entry.notice = this.notice;
      return;
    }
    if (action === 'stack.aside' || action === 'stack.trash' || action === 'unstar-kept') {
      if (moved === 0 && action !== 'unstar-kept') {
        if (this.notice && this.notice === retryNotice) {
          this.dismissNotice();
        }
        return;
      }
      const who = count === 1 && undoTitle ? `“${undoTitle}”` : dossierCount(moved || count);
      const words = action === 'stack.trash' ? `Moved ${who} to Trash` :
        action === 'unstar-kept' ? (moved > 0 && moved < count
          ? `Unstarred ${dossierCount(count)} · archived ${dossierCount(moved)}`
          : `Unstarred${moved ? ' and archived' : ''} ${who}`) : `Archived ${who}`;
      this.message(words, undo && { label: 'Undo', act: undo }, undoTitle ?? '');
      entry.notice = this.notice;
      return;
    }
    if (shortcut?.key === 'trash') {
      const words = `Moved ${shortcut.title ? `“${shortcut.title}”` : dossierCount(count)} to Trash`;
      if (undo && handles.openDossiers) {
        this.dismissNotice();
        const roster = handles.openDossiers;
        const notice = roster.showUndo(words, undo, { dossierTitle: shortcut.title ?? '' });
        entry.dismissNotice = () => roster.dismissUndo(notice);
        return;
      }
      this.message(words, undo && { label: 'Undo ⌘Z', act: undo }, shortcut.title ?? '');
    } else {
      this.message(`${links ? 'Removed' : files ? 'Archived' : 'Changed'} ${(links ? linkCount : notebook ? pageCount : dossierCount)(count)}.`,
        undo && { label: 'Undo', act: undo });
    }
  }

  async send(handles, operation, checked = null) {
    const { rowArchive, dossierUndo, quietHide } = operation;
    const discardUndo = () => {
      rowArchive?.undo?.discard();
      dossierUndo?.undo?.discard?.();
    };
    if (!this.current(handles)) { discardUndo(); return; }
    const scope = this.scope(handles), retained = this.pending.get(scope);
    if (retained && retained !== operation) {
      discardUndo();
      if (!retained.running) this.retryNotice(handles, retained, true);
      else if (operation.rowArchive) operation.rowArchive.refused(archiveBusyMessage);
      else if (operation.session?.shortcut)
        this.message('A dossier change is still running. Press the shortcut again when it finishes.');
      return;
    }
    if (retained?.running) return;
    const { kind, target, args, rowUndo } = operation;
    const coverRefresh = kind === 'stack.batch' && args.act === 'stack.cover_refresh';
    const markDone = kind === 'stack.batch' && args.act === 'stack.aside' && args.done === true;
    const { instance_id, authority: { authority_id, authority_epoch } } = handles.bootstrap;
    const request = operation.request ??= { v: 1, instance_id, operation_id: crypto.randomUUID(), kind, target, args,
      expected: { authority: { authority_id, authority_epoch } } };
    const fileArchive = operation.session?.files && kind === 'stack.batch';
    const linkRemoval = kind === 'workspace.link_batch_remove';
    const linkUndo = kind === 'workspace.link_batch_undo';
    if ((rowArchive || fileArchive) && !operation.finishArchive) {
      if (rowArchive && !rowArchive.kept) rowArchive.fold();
      operation.finishArchive = args.targets.map(({ message_id, through }) =>
        handles.captureArchiveReading?.(message_id, through, target.topic_id));
    }
    this.pending.set(scope, operation);
    if (dossierUndo) dossierUndo.started = true;
    operation.running = true;
    if (coverRefresh && !checked) this.message(`Requesting ${coverUpdates(args.targets.length)}…`);
    let receipt;
    try {
      receipt = checked ?? await handles.api.command(request, { onChecked: answer => {
        if (this.pending.get(scope) === operation && !operation.running)
          void this.send(handles, operation, answer);
      } });
    } catch (error) {
      receipt = error.details;
    } finally {
      operation.running = false;
      if (this.session?.pendingRefresh === operation) this.dismiss(true);
    }
    const exact = receipt?.instance_id === instance_id && receipt.operation_id === request.operation_id && receipt.kind === kind;
    if (!exact || !['committed', 'rejected'].includes(receipt.status) || receipt.error?.code === 'INTERNAL_ERROR') {
      if (this.current(handles)) this.retryNotice(handles, operation);
      return;
    }
    if (receipt.status === 'committed' && (quietHide && !quietHideConfirmed(receipt, request) ||
        (rowArchive || fileArchive || markDone) && !archiveBatchConfirmed(receipt, request) ||
        coverRefresh && !coverRefreshConfirmed(receipt, request) ||
        markDone && !doneBatchConfirmed(receipt.result, args.targets) ||
        rowArchive && !rowArchiveConfirmed(receipt.result, request.args.targets[0]) ||
        rowUndo && !rowUndoConfirmed(receipt, target, rowUndo.root) ||
        linkRemoval && !removedLinksConfirmed(receipt, request) ||
        linkUndo && (receipt.result?.workspace_id !== target.workspace_id || receipt.result?.undo_of !== target.operation_id))) {
      if (this.current(handles)) this.retryNotice(handles, operation);
      return;
    }
    this.pending.delete(scope);
    operation.dismissRowRetry?.();
    if (!this.current(handles)) { discardUndo(); return; }
    const notebook = kind.startsWith('memory.');
    if (receipt.status !== 'committed') {
      discardUndo();
      const problem = receipt.error, session = operation.session;
      if (quietHide) {
        quietHide.failed(problem?.details?.refusals?.[0]?.message ?? problem?.message ?? 'Nothing changed.');
        return;
      }
      if (rowArchive) {
        rowArchive.refused(problem?.details?.refusals?.[0]?.message ?? problem?.message ?? 'Nothing changed.');
        return;
      }
      if (problem?.code === 'BATCH_REFUSED') {
        const refused = problem.details.refusals;
        const reason = coverRefresh ? `Nothing sent. ${refused.length} ${refused.length === 1 ? 'cover' : 'covers'} can't be updated now.` : undefined;
        if (session?.sameSet()) {
          const unavailable = fileArchive ? [] : notebook
            ? refused.filter(each => each.code === 'PAGE_DELETED').map(each => each.item_id)
            : refused.filter(each => ['FORBIDDEN', 'STACK_CHANGED'].includes(each.code)).map(each => each.message_id);
          this.refresh(session, unavailable, { count: refused.length, tags: operation.key === 'tags', focusKey: operation.key, reason });
        } else if (reason) this.message(reason, null, undefined, 'trouble');
        else this.message(`Nothing changed. ${(notebook ? pageCount : dossierCount)(refused.length)} could not be used.`);
      } else {
        if (linkRemoval && (problem?.code === 'REVISION_CONFLICT' || problem?.code?.startsWith('OUTCOME_'))) handles.menuChanged();
        this.message(problem?.message ?? 'Nothing changed.', null, undefined, 'trouble');
      }
      return;
    }
    if (quietHide) {
      if (receipt.result.hidden) {
        Object.assign(dossierUndo, { operationId: request.operation_id, quiet: true });
        handles.menuChanged();
      } else discardUndo();
      quietHide.committed(receipt.result);
      return receipt.result;
    }
    if (fileArchive || rowArchive) for (const finish of operation.finishArchive) finish?.();
    if (operation.session?.shortcut?.key === 'aside' && receipt.result.changed)
      handles.openDossiers?.closeRailArchiveGap(args.targets.map(target => target.message_id));
    handles.menuChanged();
    this.showing = operation;
    if (coverRefresh) {
      const sent = receipt.result.changes.length, pending = receipt.result.unchanged.length;
      const words = sent && pending ? `${sent} requested. ${pending} already pending.`
        : sent ? `Requested ${coverUpdates(sent)}.`
        : `${coverUpdates(pending)} already pending.`;
      this.message(words, null, undefined, sent ? 'done' : 'note');
    } else if (rowArchive) {
      if (receipt.result.changed) {
        rowArchive.forward = request.operation_id;
        const reconcile = rowArchive.committed(rowArchive.undo);
        if (reconcile) {
          const after = receipt.result.changes[0].acts[0].after_revision;
          // The receipt settles Archive and owns Undo. A star can change
          // independently, so only a fresh position can confirm Keep.
          const position = await this.confirmArchivePosition(handles, rowArchive.root, after);
          if (position && this.current(handles)) reconcile(position.starred.length > 0);
        }
      } else {
        rowArchive.undo?.discard();
        rowArchive.refused('The dossier was already archived.');
      }
    } else if (kind === 'stack.batch_undo') {
      if (operation.quietUndo) {
        if (this.notice && (this.notice === operation.forwardNotice || this.notice === operation.retryNotice)) {
          this.dismissNotice();
        }
      } else this.message(operation.undoWords || 'Put back the dossier set.', null, operation.undoTitle ?? '');
    }
    else if (kind === 'memory.batch_undo') this.message('Put back the page set.');
    else if (linkUndo && receipt.result.urls?.length === 1) this.message('Restored 1 link.', null, undefined, 'done', DOSSIER_UNDO_MS);
    else if (linkUndo) this.message('Put back the link set.');
    else if (receipt.result.changed) {
      const count = receipt.result.changes.length;
      const session = operation.session;
      const title = args.targets?.length === 1 && session?.anchor?.querySelector('.open-dossier-title, .shelf-title')?.textContent;
      const names = session?.shortcut?.title || title;
      const who = count === 1 && names ? `“${names}”` : dossierCount(count);
      const undoWords = fileArchive ? null : args.act === 'stack.trash' ? `Took ${who} out of Trash` :
        operation.unstarKept ? `Restored stars to ${who}` : null;
      const action = fileArchive || session?.shortcut?.key === 'trash' ? null :
        operation.unstarKept ? 'unstar-kept' : markDone ? 'mark-done' : args.act;
      // The committed write makes its Undo available even while the rail
      // checks which of the changed dossiers actually left the Dock.
      if (dossierUndo) Object.assign(dossierUndo, {
        operationId: request.operation_id, words: undoWords, title: names, quiet: !fileArchive && args.act === 'stack.aside',
      });
      let moved = count;
      if (action === 'stack.aside' || action === 'unstar-kept') {
        const { changes } = receipt.result;
        const positions = await this.readPositions(handles, changes.map(change => change.message_id));
        if (!this.current(handles) || this.showing !== operation || this.pending.has(scope)) return receipt.result;
        moved = changes.filter(({ message_id, acts }) => {
          const position = positions?.get(message_id);
          if (position?.below !== true || position.trashed || position.starred.length) return false;
          if (action === 'unstar-kept')
            return position.aside_keep !== true && operation.keptRoots.has(message_id) && !handles.dossierInFeed?.(message_id);
          const revision = acts?.[0]?.after_revision;
          return Number.isSafeInteger(revision) && position.aside_revision === revision;
        }).length;
      }
      this.remember(handles, request.operation_id, count,
        { notebook, files: fileArchive, links: linkRemoval, shortcut: session?.shortcut, undoWords, undoTitle: names,
          action, moved, retryNotice: operation.retryNotice }, dossierUndo);
    } else if (linkRemoval) this.message('The selected links were already removed.');
    else if (notebook) this.message('Pages were already up to date.');
    else {
      discardUndo();
      this.message('Dossiers were already up to date.');
    }
    return receipt.result;
  }

  async readPositions(handles, ids) {
    const topic_id = handles.topic.id;
    try {
      const page = await handles.view('stack_positions', { topic_id, message_ids: ids }, 'foreground');
      if (page?.instance_id !== handles.bootstrap.instance_id || page.topic_id !== topic_id ||
          !Array.isArray(page.items) || page.items.length !== ids.length) return null;
      const expected = new Set(ids), found = new Map();
      for (const { message_id, stack_position: position } of page.items) {
        if (!expected.delete(message_id) || position?.root_id !== message_id || !Array.isArray(position.starred)) return null;
        found.set(message_id, position);
      }
      return found;
    } catch { return null; }
  }

  async confirmArchivePosition(handles, root, revision) {
    // A failed read leaves the committed Archive and its Undo available.
    const position = (await this.readPositions(handles, [root]))?.get(root);
    return position?.aside_revision === revision && position.below === true && position.trashed !== true ? position : null;
  }

  retryNotice(handles, operation, requested = false) {
    const words = 'Waiting for Theseus to confirm the change.', retry = () => this.send(handles, operation);
    if (operation.quietHide) {
      operation.quietHide.failed('Waiting for Theseus to confirm the change. Press again to retry.');
      return;
    }
    const rowAct = operation.rowArchive ?? operation.rowUndo;
    if (rowAct && this.handles()?.openDossiers) {
      if (!operation.dismissRowRetry && (requested || rowAct.alive())) {
        const roster = this.handles().openDossiers;
        const notice = roster.showUndo(words, retry, {
          label: 'Retry', persistent: true, tone: 'trouble',
          removed: () => { operation.dismissRowRetry = null; },
        });
        operation.dismissRowRetry = () => roster.dismissUndo(notice);
      }
      return;
    }
    this.message(words, { label: 'Retry', act: retry });
    operation.retryNotice = this.notice;
  }
}

function quietHideConfirmed(receipt, request) {
  const result = receipt.result;
  if (receipt.recorded !== true || result?.topic_id !== request.target.topic_id || result.act !== 'stack.aside' ||
      !Array.isArray(result.changes) || result.hidden !== result.changes.length || result.changed !== (result.hidden > 0)) return false;
  const ids = new Set();
  for (const change of result.changes) {
    const { message_id: root, acts } = change;
    const act = acts?.[0];
    if (typeof root !== 'string' || ids.has(root) || request.args.root_ids && !request.args.root_ids.includes(root) ||
        acts?.length !== 1 || act?.message_id !== root || act.kind !== 'stack.aside' ||
        !Number.isSafeInteger(act.before_revision) || act.after_revision !== act.before_revision + 1) return false;
    ids.add(root);
  }
  return true;
}

function archiveBatchConfirmed(receipt, request) {
  const result = receipt.result;
  if (!receipt.recorded || result?.topic_id !== request.target.topic_id || result.act !== 'stack.aside' ||
      !Array.isArray(result.cleared_new) || result.cleared_new.length !== request.args.targets.length) return false;
  const cleared = new Map(result.cleared_new.map(row => [row?.message_id, row]));
  return request.args.targets.every(({ message_id, through }) => {
    const row = cleared.get(message_id);
    return row?.through === through && Number.isSafeInteger(row.deliveries) && row.deliveries >= 0 &&
      Number.isSafeInteger(row.marks) && row.marks >= 0;
  });
}

function coverRefreshConfirmed({ recorded, result }, request) {
  if (recorded !== true || result?.topic_id !== request.target.topic_id || result.act !== 'stack.cover_refresh' ||
      !Array.isArray(result.changes) || !Array.isArray(result.unchanged) ||
      result.changed !== Boolean(result.changes.length)) return false;
  const remaining = new Set(request.args.targets.map(target => target.message_id));
  const requests = new Set();
  for (const row of result.changes) {
    if (!remaining.delete(row?.message_id) || typeof row.request_id !== 'string' || !row.request_id ||
        requests.has(row.request_id) || !Number.isSafeInteger(row.refresh_revision) || row.refresh_revision < 1) return false;
    requests.add(row.request_id);
  }
  return result.unchanged.every(id => remaining.delete(id)) && !remaining.size;
}

function doneBatchConfirmed(result, targets) {
  if (!Array.isArray(result.changes) || !Array.isArray(result.unchanged) ||
      result.changed !== Boolean(result.changes.length)) return false;
  const pending = new Map(targets.map(target => [target.message_id, target.revision]));
  for (const row of result.changes) {
    const act = row?.acts?.[0];
    if (row?.acts?.length !== 1 || act?.kind !== 'stack.aside' || act.message_id !== row.message_id ||
        act.before_revision !== pending.get(row.message_id) || act.after_revision !== act.before_revision + 1 ||
        !pending.delete(row.message_id)) return false;
  }
  return result.unchanged.every(id => pending.delete(id)) && !pending.size;
}

function rowArchiveConfirmed(result, target) {
  if (!Array.isArray(result.changes) || !Array.isArray(result.unchanged)) return false;
  const entry = result.changes[0], act = entry?.acts?.[0];
  if (result.changed === false) return result.changes?.length === 0 && result.unchanged?.length === 1 &&
    result.unchanged[0] === target.message_id;
  return result.changed === true && result.changes?.length === 1 && result.unchanged?.length === 0 &&
    entry?.message_id === target.message_id && entry.acts?.length === 1 && act?.message_id === target.message_id &&
    act.kind === 'stack.aside' && act.before_revision === target.revision && act.after_revision === target.revision + 1;
}

function rowUndoConfirmed(receipt, target, root) {
  const result = receipt.result, entry = result?.changes?.[0], act = entry?.acts?.[0];
  return receipt.recorded === true && result?.topic_id === target.topic_id && result.undo_of === target.operation_id &&
    result.changed === true && Array.isArray(result.changes) && result.changes.length === 1 && entry?.message_id === root &&
    Array.isArray(entry.acts) && entry.acts.length === 1 && act?.message_id === root && act.kind === 'stack.aside';
}

function removedLinksConfirmed(receipt, request) {
  const result = receipt.result;
  if (!receipt.recorded || result?.workspace_id !== request.target.workspace_id ||
      !Array.isArray(result.changes) || !Array.isArray(result.unchanged) ||
      result.changed !== Boolean(result.changes.length)) return false;
  const requested = new Map(request.args.targets.map(row => [row.url, row.revision]));
  for (const row of result.changes) {
    if (!requested.has(row?.url) || row.revision !== requested.get(row.url) + 1) return false;
    requested.delete(row.url);
  }
  return result.unchanged.every(url => requested.delete(url)) && requested.size === 0;
}
