import { folderRailScroller } from './folder-drag.mjs';
import { FolderMoveRecovery, dropProblem, isMove } from './folder-move-recovery.mjs';
import { glyph } from './glyphs.mjs';
import { holdInteraction } from './interaction-anchor.mjs';
import { attemptOf, commandConflict } from './api.mjs';
import { folderChangeDot, folderChangeFeedback, folderChangeReason } from './folder-change-feedback.mjs';
import { shortNoticeTitle, showDossierUndo, wrapRailArchive } from './dossier-undo-notice.mjs';
import { hasPlacement } from './topic-navigation.mjs';
import { validFolderTree } from './outline-folders.mjs';
import { book, levelScope, orderOf, rowKey } from './outline-order.mjs';
import { onMac } from './writing-input.mjs';
import { saveRailNameOnExit, trackRailNameWrite } from './quick-create.mjs';
import { railRenameOverlay } from './rail-rename.mjs';

function showDraftError({ notice }, visible, conflict = false) {
  notice.hidden = !visible;
  notice.parentElement?.toggleAttribute('data-folder-name-conflict', conflict);
  notice.parentElement?.toggleAttribute('data-folder-draft-error', visible);
}

const rowSelector = 'a.nav-item[data-topic-id]';
const folderSelector = 'button.ol-folder-name';
const folderIdOf = row => row.matches(folderSelector) ? row.closest('.ol-folder')?.dataset.folderId : null;
const aliasesForTopics = 'Aliases are for topics.';
const UNDO_MS = 6000;
const newFolderName = 'New folder';
const keptKey = 'aim-next.folder-action.v1:';
const signInAnswer = { recorded: false, error: { code: 'PERSON_SESSION_REQUIRED' }, confirmedSignOut: true };
const kindOf = mode => ({
  create: 'folder.create', move: 'folder.place', 'move-folder': 'folder.move', alias: 'folder.place',
  unalias: 'folder.place', undo: 'folder.place_undo', rename: 'folder.rename',
})[mode];
const folderEdits = new Set(['folder.create', 'folder.rename', 'folder.move']);
const rowChanges = new Set(['inside', 'create', 'rename']);
const topicWords = count => count === 1 ? '1 topic' : `${count} topics`;
const folderWords = count => count === 1 ? '1 folder' : `${count} folders`;

export function placementWords(topics, folders) {
  return [folders && folderWords(folders), topics && topicWords(topics)].filter(Boolean).join(' and ');
}

const madeFolder = (name, detail = '') => `Made folder “${shortNoticeTitle(name)}”${detail}`;

function creationNotice(change, parentName, placed) {
  const creationDetail = parentName ? ` inside “${parentName}”` : placed ? ` with ${placed}` : '';
  const words = parentName ? `Made a folder${creationDetail}` : madeFolder(change.folder.name, creationDetail);
  return { words, change, creationDetail, expires: Date.now() + UNDO_MS };
}

const keptKind = mode => mode === 'inside' ? 'folder.create' : kindOf(mode);
const keptAction = ({ outcome, envelope, mode, name, creationId, anchors, orderScope, folderDraft, queuedName }) => ({
  workspaceId: outcome.id, envelope, mode, name, creationId, anchors, orderScope,
  ...(mode === 'inside' && { queuedName: folderDraft?.name ?? queuedName }),
});

function restoredAction(saved, bootstrap) {
  const envelope = saved?.envelope, authority = envelope?.expected?.authority;
  const kind = keptKind(saved?.mode);
  if (typeof saved?.workspaceId !== 'string' || typeof envelope?.operation_id !== 'string' ||
      typeof kind !== 'string' || envelope.kind !== kind ||
      envelope.instance_id !== bootstrap.instance_id || envelope.target?.workspace_id !== saved.workspaceId ||
      authority?.authority_id !== bootstrap.authority.authority_id ||
      authority?.authority_epoch !== bootstrap.authority.authority_epoch) return null;
  if (kind === 'folder.rename' && (typeof envelope.target.folder_id !== 'string' ||
      typeof envelope.args?.name !== 'string' || !envelope.args.name.trim() ||
      !Number.isSafeInteger(envelope.expected.folder_revision))) return null;
  if (isMove(saved) && (typeof saved.name !== 'string' || !envelope.args ||
      (saved.mode === 'move-folder' && !Number.isSafeInteger(envelope.expected.folder_revision)))) return null;
  if (kind === 'folder.place' && envelope.args?.mode !== saved.mode) return null;
  const anchors = saved.mode === 'create' && Array.isArray(saved.anchors)
    ? saved.anchors.slice(0, 500).filter(key => typeof key === 'string' && /^(folder|topic):.+$/s.test(key)) : [];
  const orderScope = typeof saved.orderScope === 'string' ? saved.orderScope : undefined;
  const queuedName = saved.mode === 'inside' && typeof saved.queuedName === 'string' && saved.queuedName.trim()
    ? saved.queuedName : undefined;
  return { outcome: { id: saved.workspaceId }, envelope, mode: saved.mode, name: saved.name, creationId: saved.creationId,
    anchors, orderScope, queuedName, restored: true };
}

export function leavesPlacement({ before, after }, dest, scope) {
  const belongs = location => location.home === scope || scope === dest && location.alias;
  return belongs(before) && !belongs(after);
}

export class FolderSelection {
  constructor(outline) {
    this.outline = outline;
    this.doc = outline.doc;
    this.mac = onMac(this.doc.defaultView.navigator);
    this.surface = null;
    this.moves = new FolderMoveRecovery(this);
    this.deferredRenames = [];
    this.folderDrafts = new Set();
    this.folderAdds = [];
    this.activeSubmissions = 0;
    this.creationForms = new Set();
    this.sessionRetries = new Map();
    this.ids = new Set();
    this.folderIds = new Set();
    this.marked = new Set();
    this.bar = this.doc.createElement('div');
    this.bar.className = 'ol-selection-bar';
    this.bar.hidden = true;
    this.bar.setAttribute('role', 'group');
    this.bar.setAttribute('aria-label', 'Topic selection');
    this.count = this.doc.createElement('strong');
    this.count.setAttribute('role', 'status');
    this.move = this.button('Move to…', () => this.pick('move'));
    this.alias = this.button('Alias in…', () => this.pick('alias'));
    this.create = this.button('New folder', () => this.place('create'));
    this.create.setAttribute('aria-keyshortcuts', this.mac ? 'Meta+Shift+N' : 'Control+Shift+N');
    this.clearButton = this.button('✕', () => this.clear(true));
    this.clearButton.setAttribute('aria-label', 'Clear selection');
    this.summary = this.doc.createElement('div');
    this.summary.className = 'ol-selection-summary';
    this.summary.append(this.count, this.clearButton);
    this.actions = this.doc.createElement('div');
    this.actions.className = 'ol-selection-actions';
    this.actions.append(this.move, this.separator(), this.alias, this.separator(), this.create);
    this.retry = this.button('Check again', () => this.submit(this.pending));
    this.retry.className = 'ol-folder-check';
    this.retry.hidden = true;
    this.notice = this.doc.createElement('p');
    this.notice.hidden = true;
    this.notice.setAttribute('role', 'status');
    this.bar.append(this.summary, this.actions, this.notice, this.retry);
    const ResizeObserver = this.doc.defaultView.ResizeObserver;
    if (ResizeObserver) new ResizeObserver(([entry]) => {
      const height = entry.borderBoxSize?.[0]?.blockSize ?? entry.contentRect.height;
      this.bar.parentElement?.style.setProperty('--folder-selection-height', `${height}px`);
    }).observe(this.bar);
    outline.list.setAttribute('aria-multiselectable', 'true');
    for (const type of ['click', 'dblclick', 'dragstart', 'contextmenu']) {
      outline.list.addEventListener(type, event => {
        if (!this.moves.attention(event.target.closest?.('[data-move-pending]'))) return;
        event.preventDefault();
        event.stopImmediatePropagation();
      }, true);
    }
    this.doc.addEventListener('keydown', event => {
      const create = event.code === 'KeyN' && event.shiftKey && !event.altKey &&
        (this.mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey) &&
        (this.outline.list.contains(event.target) || this.bar.contains(event.target));
      if (event.isComposing || (event.key !== 'Escape' && !create) ||
          !this.size || this.busy || this.pending || this.dialog?.open ||
          this.doc.querySelector('dialog:modal,.message-menu-list[role=menu]') ||
          event.target?.closest('input,textarea,select,[contenteditable="true"],[role=menu]')) return;
      event.preventDefault();
      event.stopPropagation();
      if (create) {
        if (!event.repeat) this.place('create');
      } else this.clear();
    }, true);
    this.doc.defaultView.addEventListener?.('pageshow', event => {
      if (!event.persisted || !this.identity) return;
      this.moves.reset();
      if (!this.busy) {
        this.pending?.dismissForm?.();
        for (const { action } of this.deferredRenames) action.dismissForm?.();
      }
      // A cached page still owns its attached inputs and queued envelopes.
      const local = this.folderDrafts.size > 0;
      this.restore({ movesOnly: this.busy || local || Boolean(this.completed) });
      if (local && this.pending?.folderDraft) this.recovering = true;
      this.moves.bind(this.outline.handles);
      if (this.busy) return;
      this.mountCurrent();
      this.paint();
      this.presentUndo();
      this.resumeCompleted();
      this.recover();
      this.runDeferredRename();
    });
    this.doc.defaultView.addEventListener?.('beforeunload', event => {
      const pendingDraft = this.pending?.folderDraft;
      const unkeptNames = [...this.folderDrafts].some(draft => !draft.rename &&
        (draft.queued || draft.editing && draft.input.value.trim() !== newFolderName &&
          (draft !== pendingDraft || !draft.name)));
      if (unkeptNames || (pendingDraft?.name || this.deferredRenames.length || this.pending?.mode === 'rename') && !this.keep()) {
        event.preventDefault();
        event.returnValue = '';
      }
    });
  }

  bind(handles) {
    const { instance_id, actor, authority } = handles.bootstrap;
    const identity = authority ? JSON.stringify([instance_id, actor, authority.authority_id, authority.authority_epoch]) : null;
    if (this.identity !== identity) {
      this.pending?.complete?.(null);
      this.moves.reset();
      this.folderDrafts?.forEach(draft => this.removeFolderDraft(draft));
      if (this.folderAdds) this.folderAdds.length = 0;
      this.cancelRename?.(false);
      for (const close of this.creationForms ?? []) close();
      this.sessionRetries?.clear();
      this.identity = identity;
      this.pending = this.completed = this.undoNotice = null;
      for (const rename of this.deferredRenames.splice(0)) rename.resolve?.();
      this.busy = false;
      this.anchor = null;
      this.clear();
      if (identity) this.restore();
    }
    if (!identity) return;
    this.moves.bind(handles);
    this.mountCurrent();
    this.paint();
    this.presentUndo();
    this.resumeCompleted();
    if (this.pending) {
      if (!this.pending.folderDraft && !this.pending.feedback) this.say(this.busy ? 'Checking the folder change…' : this.unconfirmedWords());
      this.recover();
    }
    this.folderDrafts?.forEach(draft => { if (draft.placement) void this.placeFolderDraft(draft); });
    this.runDeferredRename();
    if (this.sessionRetries?.size) {
      for (const outcome of this.outline.outcomes.values()) this.restoreSessionRetries(outcome);
    }
  }

  resumeCompleted() {
    const handles = this.outline.handles;
    this.moves.resume();
    if (!this.completed || this.completed.restoring || !this.admits(handles)) return;
    const { action, answer, handles: sentFrom } = this.completed;
    this.completed = null;
    this.paint();
    this.activeSubmissions = (this.activeSubmissions ?? 0) + 1;
    void this.finish(action, answer, !action.restored && handles === sentFrom).finally(() => {
      this.activeSubmissions--;
      this.runDeferredRename();
    });
  }

  restore({ movesOnly = false } = {}) {
    const bootstrap = this.outline.handles?.bootstrap;
    if (!bootstrap?.authority || this.outline.sessionFenced() || !this.outline.tabStorage) return;
    let saved;
    try {
      saved = JSON.parse(this.outline.tabStorage.getItem(keptKey + this.identity));
    } catch { return; }
    const pending = restoredAction(saved?.pending, bootstrap);
    // Tabs saved before move recovery used the selection bar's single slot.
    if (isMove(pending)) this.moves.restore(pending);
    for (const move of Array.isArray(saved?.moves) ? saved.moves : [])
      this.moves.restore(restoredAction(move, bootstrap));
    if (movesOnly) return;
    for (const record of Array.isArray(saved?.sessionRetries) ? saved.sessionRetries : []) {
      const action = restoredAction(record, bootstrap);
      if (!action || !['inside', 'create', 'rename', 'move', 'move-folder'].includes(action.mode)) continue;
      action.retryName = typeof record.retryName === 'string' ? record.retryName : undefined;
      this.sessionRetries?.set(action.envelope.operation_id, { action });
    }
    this.pending = isMove(pending) ? null : pending;
    this.undoNotice = null;
    this.recovering = Boolean(this.pending);
    for (const rename of this.deferredRenames.splice(0)) rename.resolve?.();
    for (const savedRename of Array.isArray(saved?.renames) ? saved.renames : []) {
      const action = restoredAction(savedRename, bootstrap);
      if (action?.mode === 'rename' && action.envelope.operation_id !== this.pending?.envelope.operation_id)
        this.deferredRenames.push({ action });
    }
    const undo = saved?.undo;
    if (typeof undo?.workspaceId === 'string' && typeof undo.operationId === 'string' &&
        typeof undo.words === 'string' && undo.expires > Date.now()) {
      const change = { outcome: { id: undo.workspaceId }, operationId: undo.operationId,
        orderScope: typeof undo.orderScope === 'string' ? undo.orderScope : undefined };
      this.undoNotice = { words: undo.words, expires: undo.expires, change,
        creationDetail: typeof undo.creationDetail === 'string' ? undo.creationDetail : undefined };
    }
  }

  keep(signedOut = false) {
    const storage = this.outline.tabStorage;
    if (!storage || !this.identity || this.outline.sessionFenced() && !signedOut) return false;
    const key = keptKey + this.identity;
    const action = this.pending ?? this.completed?.action, notice = this.undoNotice;
    const pending = action && typeof keptKind(action.mode) === 'string' && keptAction(action);
    const moves = this.moves.actions().map(keptAction);
    const renames = this.deferredRenames.map(({ action }) => keptAction(action));
    const sessionRetries = Array.from(this.sessionRetries?.values() ?? [], ({ action }) =>
      ({ ...keptAction(action), retryName: action.readRetryName?.() ?? action.retryName }));
    const undo = notice?.change?.operationId && notice.expires > Date.now() && {
      workspaceId: notice.change.outcome.id, operationId: notice.change.operationId, words: notice.words, expires: notice.expires,
      orderScope: notice.change.orderScope, creationDetail: notice.creationDetail,
    };
    try {
      if (pending || undo || renames.length || moves.length || sessionRetries.length) storage.setItem(key, JSON.stringify({
        pending, undo, ...(renames.length ? { renames } : {}), ...(moves.length ? { moves } : {}),
        ...(sessionRetries.length ? { sessionRetries } : {}),
      }));
      else storage.removeItem(key);
      return true;
    } catch { return false; }
  }

  rememberSessionRetry(action) {
    this.sessionRetries.set(action.envelope.operation_id, { action, shown: true });
    this.keep(true);
  }

  restoreSessionRetries(outcome) {
    const handles = this.outline.handles;
    if (!this.admits(handles)) return;
    for (const [id, record] of this.sessionRetries ?? []) {
      const { action } = record;
      if (record.shown || action.outcome.id !== outcome.id) continue;
      const { mode, envelope, retryName } = action;
      const folderId = envelope.target.folder_id ?? envelope.args.parent_id;
      const row = folderId && outcome.folders.rows.get(folderId);
      if (folderId && !row) continue;
      if (mode === 'rename' && (this.renameHasWriting?.() || this.outline.topicRename?.hasWriting)) continue;
      record.shown = true;
      if (isMove(action)) this.moves.restoreRefusal({ ...action, outcome, row, retryOf: id }, signInAnswer);
      else if (mode === 'inside' || mode === 'rename') void this.restoreFolderRejection({
        ...action, queuedName: retryName || envelope.args.name, sessionRetry: id,
      }, signInAnswer);
      else this.editNewFolder({ ...action, outcome, retryOf: id }, row || null, signInAnswer);
    }
  }

  recover() {
    if (!this.recovering || !this.pending || !this.admits(this.outline.handles)) return;
    this.recovering = false;
    void this.submit(this.pending, { automatic: true });
  }

  button(words, act) {
    const button = this.doc.createElement('button');
    button.type = 'button';
    button.textContent = words;
    button.onclick = act;
    return button;
  }

  separator() {
    const dot = this.doc.createElement('span');
    dot.textContent = '·';
    dot.setAttribute('aria-hidden', 'true');
    return dot;
  }

  mountCurrent() {
    const handles = this.outline.handles;
    if (this.pending && handles?.route?.kind === 'workspace' && this.pending.outcome.id === handles.workspaceId)
      this.mount(handles.centerPane);
    else this.mount();
  }

  mount(surface = this.surface) {
    this.surface = surface;
    const host = surface?.host.parentElement ?? this.outline.host.closest('.rail') ?? this.outline.host;
    if (this.bar.parentElement !== host) host.append(this.bar);
  }

  rows(outcome, surface = this.surface) {
    return surface?.stops() ?? [...outcome.topics.querySelectorAll(`${rowSelector}, ${folderSelector}`)];
  }

  get size() { return this.ids.size + this.folderIds.size; }

  hasRow(row) {
    const folderId = folderIdOf(row);
    return folderId ? this.folderIds.has(folderId) : this.ids.has(row.dataset.topicId);
  }

  selectForDrag(outcome, item, link) {
    if (this.moves?.attention(link, outcome.id)) return null;
    if (this.folderIds.size && this.outcome === outcome && this.hasRow(link)) return null;
    if (!this.admits(this.outline.handles) || this.pending || this.busy || !hasPlacement(item)) return null;
    if (this.surface || this.outcome !== outcome || !this.ids.has(item.id)) {
      this.clear();
      this.mount(null);
      this.outcome = outcome;
      this.ids.add(item.id);
      this.anchor = { outcome, link };
      this.paint();
    }
    const ids = [...this.ids];
    const homes = new Map([[item.id, item.home]]);
    // A selection spanning lists cannot be reordered in just one of them.
    // Count each selected topic once, even if it also appears as an alias.
    if (ids.length > 1) {
      const local = new Set();
      for (const row of this.marked) {
        const id = row.dataset.topicId;
        if (row.parentElement === link.parentElement) local.add(id);
        if (!this.ids.has(id) || homes.has(id)) continue;
        const shown = this.outline.loadedTopic(row);
        if (hasPlacement(shown)) homes.set(id, shown.home);
      }
      return { outcome, ids, homes, mixed: ids.some(id => !local.has(id)) };
    }
    return { outcome, ids, homes };
  }

  click(outcome, item, link, event, { surface = null, touch = false, hold = false, folder = false } = {}) {
    if (event && (event.button !== 0 || event.altKey)) return false;
    if (!this.identity || !this.admits(this.outline.handles)) return false;
    if (this.moves?.attention(link, outcome.id)) {
      event?.preventDefault();
      return true;
    }
    const sameSurface = this.surface === surface && this.outcome === outcome;
    const toggle = hold || touch && sameSurface && this.size > 0 || (this.mac ? event?.metaKey : event?.ctrlKey);
    const range = event?.shiftKey;
    if (!toggle && !range && !this.size) {
      this.anchor = { outcome, link };
      return false;
    }
    if (this.busy || this.pending) {
      if (toggle || range) event?.preventDefault();
      return toggle || range;
    }
    event?.preventDefault();
    if (!toggle && !range) {
      this.anchor = { outcome, link };
      this.clear();
      return true;
    }
    if (folder ? outcome.folders.rows.get(item.id)?.button !== link : !hasPlacement(item)) return true;
    if (!sameSurface) {
      this.cancelRename?.();
      this.clear();
      this.mount(surface);
    }
    this.outcome = outcome;
    const max = this.outline.bootstrap.limits?.folder_topic_ids;
    if (!Number.isSafeInteger(max)) return true;
    const selected = new Set(this.ids), folders = new Set(this.folderIds);
    if (range) {
      const rows = this.rows(outcome, surface).filter(row => !this.moves?.pending(row, outcome.id) && row.getClientRects().length &&
        (folderIdOf(row) || hasPlacement(surface ? surface.items.get(row.dataset.topicId) : this.outline.loadedTopic(row))));
      const target = rows.indexOf(link);
      if (target < 0) return true;
      const anchor = this.anchor?.outcome === outcome ? this.anchor.link : null;
      const from = rows.indexOf(anchor), first = from < 0 ? target : from;
      if (!toggle) { selected.clear(); folders.clear(); }
      for (const row of rows.slice(Math.min(first, target), Math.max(first, target) + 1)) {
        const folderId = folderIdOf(row);
        if (folderId) folders.add(folderId);
        else selected.add(row.dataset.topicId);
      }
      this.anchor = { outcome, link: from < 0 ? link : anchor };
    } else {
      const entries = folder ? folders : selected;
      if (entries.has(item.id) && !hold) entries.delete(item.id);
      else entries.add(item.id);
      this.anchor = { outcome, link };
    }
    const tooMany = selected.size + folders.size > max;
    if (!tooMany) { this.ids = selected; this.folderIds = folders; }
    this.paint();
    if (tooMany) this.say(`Select up to ${max} ${folders.size ? 'folders and topics' : 'topics'}.`);
    else this.say('');
    return true;
  }

  unconfirmedWords() {
    const { mode, name } = this.pending;
    const action = mode === 'alias' && name ? `Alias in “${name}”` : 'Your folder change';
    return rowChanges.has(mode) ? `${action} didn't confirm. Check folder change looks for the original operation.`
      : `${action} didn't confirm. Check again sends the same change, so nothing happens twice.`;
  }

  say(words) {
    this.notice.textContent = words;
    this.notice.hidden = !words;
    if (words) this.outline.tree.say(words);
  }

  paint() {
    for (const row of this.marked) {
      row.removeAttribute('aria-selected');
      if (row.hasAttribute('data-folder-selected')) {
        row.removeAttribute('data-folder-selected');
        row.removeAttribute('aria-description');
      }
    }
    this.marked.clear();
    if (this.size && this.outcome) {
      const rows = this.surface ? [...this.ids].map(id => this.surface.cards.get(id)) : this.rows(this.outcome);
      for (const row of rows) {
        if (!row || !this.hasRow(row)) continue;
        if (this.surface) {
          row.setAttribute('data-folder-selected', '');
          row.setAttribute('aria-description', 'Selected');
        } else row.setAttribute('aria-selected', 'true');
        this.marked.add(row);
      }
    }
    const sharedPending = this.pending && !this.pending.folderDraft && !this.pending.feedback;
    this.bar.hidden = !this.size && !sharedPending && !this.inlineRename && !this.inlineCreate;
    this.bar.setAttribute('aria-label', this.folderIds.size ? 'Folder and topic selection' : 'Topic selection');
    this.count.textContent = `${this.size} selected`;
    this.summary.hidden = this.actions.hidden = !this.size;
    const blocked = this.busy || Boolean(this.pending || this.completed);
    this.clearButton.disabled = blocked;
    this.create.disabled = this.move.disabled = blocked || Boolean(this.picking);
    this.alias.disabled = this.move.disabled || this.folderIds.size > 0 || !this.surface && !this.outcome?.folders.rows.size;
    if (this.folderIds.size) this.alias.setAttribute('aria-description', aliasesForTopics);
    else this.alias.removeAttribute('aria-description');
    this.retry.textContent = rowChanges.has(this.pending?.mode) ? 'Check folder change' : 'Check again';
    this.retry.hidden = !sharedPending || this.busy || Boolean(this.pending?.feedback);
  }

  foldersChanged(outcome) {
    this.restoreSessionRetries(outcome);
    const recovery = this.completed;
    if (recovery?.action.restored && !recovery.restoring && recovery.action.outcome.id === outcome.id)
      queueMicrotask(() => { if (this.completed === recovery) this.resumeCompleted(); });
    if (this.outcome !== outcome) return;
    const previous = this.folderIds.size;
    for (const id of this.folderIds) if (!outcome.folders.rows.has(id)) this.folderIds.delete(id);
    if (this.folderIds.size !== previous) this.dialog?.close();
  }

  refreshCards() {
    for (const id of this.ids) {
      if (!hasPlacement(this.surface.items.get(id))) this.ids.delete(id);
    }
    if (!this.ids.size) this.picking = null;
    this.paint();
  }

  clear(focus = false) {
    this.ids.clear();
    this.folderIds.clear();
    this.outcome = this.picking = null;
    this.say('');
    this.paint();
    if (focus) this.anchor?.link?.focus({ preventScroll: true });
  }

  begin() {
    // Opening a topic keeps its clicked row as the range anchor while that row is drawn.
    this.dialog?.close();
    this.cancelRename?.();
    this.dismissUndo?.();
    this.clear();
    if (this.bar.isConnected) this.mount(null);
  }

  async pick(mode) {
    const { outcome, surface } = this, handles = this.outline.handles;
    if (!outcome || this.dialog?.open || this.picking || !this.admits(handles) || mode === 'alias' && this.folderIds.size) return;
    let folders;
    if (surface) {
      const pick = this.picking = {};
      this.paint();
      let answer;
      try {
        answer = await handles.view('workspace_topics',
          { workspace_id: outcome.id, scope: 'root', build: false, limit: 1 }, 'foreground');
      } catch {
        // The same selection stays in place for another try.
      }
      if (this.picking !== pick) return;
      this.picking = null;
      this.paint();
      if (this.outline.handles !== handles || !this.admits(handles)) return;
      if (answer?.instance_id !== handles.bootstrap.instance_id || !validFolderTree(answer.folders)) {
        this.say('Folders could not be read. Try again.'); return;
      }
      if (answer.folders_truncated) { this.say('The full folder list is unavailable.'); return; }
      if (mode === 'alias' && !answer.folders.length) { this.say('There are no folders to add aliases to.'); return; }
      folders = answer.folders;
    } else folders = [...outcome.folders.rows.values()].map(({ folder }) => folder);
    const dialog = this.doc.createElement('dialog');
    dialog.className = 'ol-folder-picker';
    const title = mode === 'move' ? 'Move to' : 'Alias in';
    dialog.setAttribute('aria-label', title);
    const form = this.doc.createElement('form');
    const label = this.doc.createElement('label'), select = this.doc.createElement('select');
    label.append(title, select);
    const destinations = this.destinations(folders, mode, surface);
    const names = new Map(destinations.map(({ id, name }) => [id, name]));
    for (const { id, name, here } of destinations) {
      const option = new Option(here ? `${name} · here` : name, id ?? '');
      option.disabled = here;
      select.add(option);
    }
    const cancel = this.button('Cancel', () => dialog.close());
    const confirm = this.button(mode === 'move' ? 'Move' : 'Alias');
    confirm.type = 'submit';
    confirm.disabled = destinations.every(({ here }) => here);
    form.onsubmit = event => {
      event.preventDefault();
      const selected = select.selectedOptions[0];
      if (!selected || selected.disabled) return;
      const dest = select.value || null;
      dialog.close();
      this.place(mode, dest, dest ? names.get(dest) : 'top level');
    };
    form.append(label, cancel, confirm);
    dialog.append(form); this.doc.body.append(dialog);
    dialog.addEventListener('close', () => { if (this.dialog === dialog) this.dialog = null; dialog.remove(); }, { once: true });
    this.dialog = dialog;
    dialog.showModal();
    select.focus();
  }

  destinations(folders, mode, surface) {
    const placements = new Map();
    for (const row of this.marked) {
      const id = row.dataset.topicId;
      const item = surface ? surface.items.get(id) : this.outline.loadedTopic(row);
      if (!row.isConnected || !this.ids.has(id) || !hasPlacement(item)) continue;
      const known = placements.get(id) ?? { home: item.home, aliases: new Set() };
      for (const alias of item.aliases) known.aliases.add(alias);
      const scope = row.closest('.ol-folder')?.dataset.folderId;
      if (scope && item.home !== scope && row.hasAttribute('data-folder-alias')) known.aliases.add(scope);
      placements.set(id, known);
    }
    const parents = new Map(folders.map(folder => [folder.id, folder.parent_id]));
    const allHere = id => placements.size === this.ids.size && [...placements.values()].every(known =>
      mode === 'move' ? known.home === id : known.aliases.has(id)) &&
      [...this.folderIds].every(folderId => parents.get(folderId) === id);
    const children = new Map();
    for (const folder of folders) {
      if (!children.has(folder.parent_id)) children.set(folder.parent_id, []);
      children.get(folder.parent_id).push(folder);
    }
    const destinations = [];
    const visit = (parent, path) => {
      for (const { id, name } of children.get(parent) ?? []) {
        if (mode === 'move' && this.folderIds.has(id)) continue;
        const label = path ? `${path} / ${name}` : name;
        destinations.push({ id, name: label, here: allHere(id) });
        visit(id, label);
      }
    };
    visit(null, '');
    if (mode === 'move') destinations.push({ id: null, name: 'Top level', here: allHere(null) });
    return destinations;
  }

  envelope(handles, kind, target, args, expected = {}) {
    const { authority_id, authority_epoch } = handles.bootstrap.authority;
    return { v: 1, instance_id: handles.bootstrap.instance_id, operation_id: crypto.randomUUID(),
      kind, target, args, expected: { authority: { authority_id, authority_epoch }, ...expected } };
  }

  place(mode, dest, name, selection = null, position = null) {
    const handles = this.outline.handles, outcome = selection?.outcome ?? this.outcome;
    const topic_ids = selection?.ids ?? [...this.ids];
    const folder_ids = selection ? selection.folderIds ?? [] : [...this.folderIds];
    if (!outcome || !(topic_ids.length || folder_ids.length) || !this.ready(handles) ||
        mode === 'alias' && folder_ids.length) return;
    const orderScope = position ? levelScope(outcome.id, dest) : undefined;
    if (position && (book.isSaving(orderScope) || book.entry(orderScope).revision !== position.revision)) {
      showDossierUndo(this.doc, 'Wait for the current order to save, then try the drop again.');
      return;
    }
    const entries = folder_ids.length ? { topic_ids, folder_ids } : { topic_ids };
    const expected = position ? { order_revision: position.revision } : {};
    if (selection?.folderRevision !== undefined) expected.folder_revision = selection.folderRevision;
    const envelope = this.envelope(handles, kindOf(mode), { workspace_id: outcome.id },
      mode === 'create' ? { name: 'New folder', ...entries } : { mode, dest, ...entries, ...position?.args },
      expected);
    const anchors = mode === 'create' ? this.outline.creationAnchors(outcome, selection?.source ?? this.anchor?.link) : undefined;
    const action = { outcome, envelope, mode, name, anchors, orderScope };
    if (mode === 'create') this.editNewFolder(action);
    else void this.submit(action);
  }

  ready(handles) {
    return !this.busy && !this.pending && !this.completed && this.admits(handles);
  }

  createFolder(outcome, parent = null) {
    const handles = this.outline.handles;
    const parentId = parent?.folder.id ?? null;
    if (!outcome || !this.admits(handles) || (parent && outcome.folders.rows.get(parentId) !== parent)) return;
    const draft = this.makeFolderDraft(outcome, parent);
    draft.input.focus({ preventScroll: true });
    draft.input.select();
    this.queueFolderAdd(draft);
  }

  makeFolderDraft(outcome, parent, existing = null) {
    const parentId = parent?.folder.id ?? null;
    const rail = this.outline.folderCreationRail(outcome, parent);
    const after = existing ? null : [...this.folderDrafts].reverse()
      .filter(draft => draft.after && draft.outcome === outcome && draft.parentId === parentId)
      .map(draft => draft.row.box);

    // New drafts get a folder id only from a receipt. A recovered Rename
    // reuses the existing folder row, including the controls and order.
    const row = existing ?? outcome.folders.make({ name: newFolderName });
    if (!existing) {
      row.name.textContent = newFolderName;
      row.button.prepend(glyph('dossier-closed', this.doc, 15));
      row.button.disabled = true;
      row.body.hidden = true;
    }
    row.box.dataset.folderDraft = '';
    const form = this.doc.createElement('form'), input = this.doc.createElement('input');
    form.className = 'ol-folder-rename rail-line';
    input.type = 'text';
    input.value = row.folder.name;
    input.autocomplete = 'off';
    input.setAttribute('aria-label', 'Folder name');
    const notice = this.doc.createElement('div');
    notice.className = 'ol-folder-draft-error';
    notice.hidden = true;
    const error = this.doc.createElement('span');
    error.className = 'ol-folder-draft-reason';
    error.setAttribute('role', 'status');
    const retry = this.button('Try again', () => this.retryFolderDraft(draft));
    retry.className = 'ol-folder-draft-retry';
    notice.append(error, retry);
    const status = folderChangeDot(this.doc);
    const check = this.button('Check folder change', () => {
      if (this.pending?.folderDraft === draft) void this.submit(this.pending);
    });
    check.className = 'ol-folder-draft-status muted';
    check.setAttribute('aria-label', 'Check folder change');
    status.classList.add('ol-folder-draft-status');
    status.hidden = check.hidden = true;
    // The keyboard tree reads disclosure from the last child (the body).
    row.body.before(status, check);
    form.append(input);
    row.body.before(notice);

    const draft = { outcome, parentId, row, rail, after, input, retry, notice, error, status, check, form,
      editing: true, placed: Boolean(existing) };
    this.folderDrafts.add(draft);
    rail.paint(true);
    draft.overlay = railRenameOverlay(row.box, row.button, '.ol-folder-title', form);
    const save = () => this.saveFolderDraft(draft);
    draft.stop = saveRailNameOnExit(form, save, retry, this.outline.listen);
    form.onsubmit = event => {
      event.preventDefault();
      if (draft.failed) this.retryFolderDraft(draft);
      else save();
    };
    input.onkeydown = event => {
      if (event.key !== 'Escape' || event.isComposing || event.keyCode === 229 || !draft.editing) return;
      event.preventDefault();
      event.stopPropagation();
      if (draft.failed) { draft.retry.focus({ preventScroll: true }); return; }
      this.closeFolderDraft(draft, true);
      this.finishFolderDraft(draft);
    };
    return draft;
  }

  placeLocalFolders(outcome, parentId, nodes) {
    for (const draft of this.folderDrafts) {
      if (!draft.after || draft.outcome !== outcome || draft.parentId !== parentId) continue;
      const { box } = draft.row;
      const current = nodes.indexOf(box);
      if (current !== -1) nodes.splice(current, 1);
      const anchor = draft.after.find(node => nodes.includes(node));
      nodes.splice(anchor ? nodes.indexOf(anchor) + 1 : 0, 0, box);
    }
    return nodes;
  }

  queueFolderAdd(draft) {
    draft.queued = true;
    draft.status.hidden = false;
    this.folderAdds.push(draft);
    this.runDeferredRename();
  }

  closeFolderDraft(draft, focus = false) {
    const { form, row, outcome } = draft;
    const restore = focus && form.contains(this.doc.activeElement);
    draft.editing = false;
    draft.stop?.();
    draft.overlay?.close();
    if (this.folderEditorAnchor?.draft === draft) {
      holdInteraction(this.folderEditorAnchor.port, null);
      this.folderEditorAnchor = null;
    }
    if (restore) (draft.parentId ? outcome.folders.rows.get(draft.parentId)?.newFolder : outcome.newFolder)
      ?.focus({ preventScroll: true });
  }

  removeFolderDraft(draft) {
    if (!this.folderDrafts.delete(draft)) return;
    const restoreEditor = draft.failed ? this.holdOtherFolderEditor(draft) : null;
    this.closeFolderDraft(draft);
    if (draft.rename) {
      const pending = this.deferredRenames.findIndex(({ action }) => action === draft.rename);
      if (pending !== -1) {
        this.deferredRenames.splice(pending, 1)[0].resolve?.();
        this.keep();
      }
    }
    showDraftError(draft, false);
    draft.notice.remove();
    draft.check.remove();
    draft.status.remove();
    delete draft.row.box.dataset.folderDraft;
    if (!draft.row.folder.id) draft.row.box.remove();
    restoreEditor?.();
  }

  finishFolderDraft(draft) {
    if (!draft.placed || draft.editing || draft.failed || draft.rename) return;
    this.removeFolderDraft(draft);
    draft.rail.paint(true);
  }

  saveFolderDraft(draft) {
    if (!draft.editing || draft.input.readOnly || draft.failed) return;
    const name = draft.input.value.trim();
    if (!name || name === draft.row.folder.name) {
      this.closeFolderDraft(draft, true);
      this.finishFolderDraft(draft);
      return;
    }
    draft.name = name;
    draft.input.readOnly = true;
    if (draft.row.folder.id) this.queueFolderName(draft);
    else if (this.pending?.folderDraft === draft) this.keep();
  }

  queueFolderName(draft) {
    if (!draft.name || draft.rename) return;
    const { outcome, row: { folder } } = draft;
    const handles = this.outline.handles;
    if (!this.admits(handles)) return;
    const envelope = this.envelope(handles, 'folder.rename', { workspace_id: outcome.id, folder_id: folder.id },
      { name: draft.name }, { folder_revision: draft.namingRevision });
    const action = { outcome, envelope, mode: 'rename', creationId: draft.creationId, folderDraft: draft,
      retryOf: draft.sessionRetry, readRetryName: () => draft.input.value.trim() || draft.name,
      settleRename: answer => {
        draft.rename = null;
        draft.status.hidden = draft.check.hidden = true;
        if (answer.status !== 'committed') {
          this.failFolderDraft(draft, answer);
        } else {
          this.closeFolderDraft(draft, true);
          this.finishFolderDraft(draft);
        }
        return true;
      },
    };
    draft.rename = action;
    this.deferredRenames.push({ action });
    this.keep();
    this.runDeferredRename();
  }

  // An error can add or remove a whole line above the editor being used.
  // Keep the retry in the row's layout and scroll the surface that owns the
  // editor, including when a short list needs temporary scroll room.
  holdOtherFolderEditor(draft, field = this.doc.activeElement) {
    const editing = [...this.folderDrafts].find(other => other !== draft && other.input === field);
    const rail = editing?.input.closest('.rail');
    const port = rail && folderRailScroller(editing.outcome, rail);
    if (!port?.contains(draft.notice)) return null;
    const bounds = field.getBoundingClientRect(), viewport = port.getBoundingClientRect();
    if (!bounds.height || bounds.bottom <= viewport.top || bounds.top >= viewport.bottom) return null;
    // Grow the list before the sticky account footer. Padding the entire
    // rail instead lifts the footer over the editor we are holding still.
    const restore = holdInteraction(port, { node: field, writing: true }, port === rail ? this.outline.host : port);
    return () => {
      const previous = this.folderEditorAnchor;
      if (previous && previous.port !== port) holdInteraction(previous.port, null);
      if (restore?.()) this.folderEditorAnchor = { draft: editing, refusal: draft, port };
    };
  }

  failFolderDraft(draft, answer) {
    const restoreEditor = this.holdOtherFolderEditor(draft);
    const title = draft.input.value.trim() || draft.name || draft.row.folder.name;
    const action = draft.row.folder.id ? 'rename to' : 'add';
    draft.name = null;
    draft.failed = true;
    draft.status.hidden = true;
    draft.check.hidden = true;
    if (!draft.editing) {
      draft.editing = true;
      draft.input.value = title;
      draft.overlay = railRenameOverlay(draft.row.box, draft.row.button, '.ol-folder-title', draft.form);
      draft.stop = saveRailNameOnExit(draft.form, () => this.saveFolderDraft(draft), draft.retry, this.outline.listen);
    }
    draft.input.readOnly = false;
    draft.input.setAttribute('aria-invalid', 'true');
    showDraftError(draft, true, Boolean(draft.row.folder.id && answer.error?.code === 'REVISION_CONFLICT'));
    const message = folderChangeReason(answer);
    draft.retry.title = message;
    draft.retry.setAttribute('aria-description', message);
    draft.error.textContent = `Couldn’t ${action} “${title}”. ${message}`;
    restoreEditor?.();
  }

  retryFolderDraft(draft) {
    if (!draft.failed || !this.admits(this.outline.handles)) return;
    // A retry press can move focus to the button or blur the editor.
    const field = this.doc.activeElement;
    const anchor = this.folderEditorAnchor;
    const retryTookFocus = field === draft.retry || field === this.doc.body;
    const editing = retryTookFocus && anchor?.refusal === draft ? anchor.draft.input : field;
    const restoreEditor = this.holdOtherFolderEditor(draft, editing);
    draft.failed = false;
    showDraftError(draft, false);
    draft.input.removeAttribute('aria-invalid');
    restoreEditor?.();
    if (!draft.row.folder.id) {
      this.saveFolderDraft(draft);
      this.queueFolderAdd(draft);
    } else {
      draft.namingRevision = draft.row.folder.revision;
      this.saveFolderDraft(draft);
    }
  }

  async restoreFolderRejection({ outcome: saved, mode, queuedName, envelope, creationId, sessionRetry }, answer) {
    const name = mode === 'inside' ? queuedName : mode === 'rename' ? envelope.args.name : null;
    const outcome = name && this.outline.outcomes.get(saved.id);
    if (!outcome) return false;
    const handles = this.outline.handles;
    const targetId = mode === 'rename' ? envelope.target.folder_id : envelope.args?.parent_id;
    const known = outcome.folders.rows.get(targetId);
    const staleRename = mode === 'rename' && answer.error?.code === 'REVISION_CONFLICT' &&
      known?.folder.revision === envelope.expected.folder_revision;
    if (targetId && (!known || staleRename)) {
      const rail = this.outline.folderCreationRail(outcome, null);
      const loaded = await rail.load(false, true);
      if (!loaded || this.outline.handles !== handles || !this.admits(handles)) return null;
    }
    const target = outcome.folders.rows.get(targetId);
    if (targetId && !target) return false;
    const row = mode === 'rename' ? target : null;
    const parent = row ? outcome.folders.rows.get(row.folder.parent_id) : target;
    const draft = this.makeFolderDraft(outcome, parent, row);
    draft.creationId = creationId;
    draft.sessionRetry = sessionRetry;
    if (sessionRetry) draft.retry.setAttribute('data-folder-session-retry', '');
    draft.input.value = name;
    this.failFolderDraft(draft, answer);
    const undo = this.undoNotice?.change;
    if (creationId && undo?.operationId === creationId) undo.cancelRename = () => this.removeFolderDraft(draft);
    return true;
  }

  async finishFolderAdd(draft, answer) {
    draft.status.hidden = draft.check.hidden = true;
    if (answer.status !== 'committed') {
      this.failFolderDraft(draft, answer);
      this.keep();
      return;
    }
    const { outcome, row, parentId } = draft;
    const { folder, undo } = answer.result;
    const known = outcome.folders.rows.get(folder.id);
    if (known) {
      // A Live read may see the commit before the command response arrives.
      // Keep the real row's controls, and the same attached editor and input.
      const old = known.box;
      row.button.before(...old.children);
      row.button.remove();
      row.body.remove();
      old.remove();
      known.box = row.box;
      known.body.before(draft.status, draft.check, draft.notice);
      draft.overlay?.retarget(known.button);
      draft.row = known;
    } else {
      row.button.disabled = false;
      row.button.setAttribute('aria-expanded', 'false');
      outcome.folders.rows.set(folder.id, row);
    }
    outcome.folders.identify(draft.row, known?.folder.revision > folder.revision ? known.folder : folder);
    if (!known) this.outline.folderCreationActions(outcome, row);
    draft.creationId = undo?.operation_id;
    draft.namingRevision = folder.revision;
    this.queueFolderName(draft);
    const change = { outcome, operationId: draft.creationId, folder,
      cancelRename: () => this.removeFolderDraft(draft) };
    const parentName = parentId && (outcome.folders.rows.get(parentId)?.folder.name ?? outcome.item.title);
    this.undoNotice = creationNotice(change, parentName);
    this.keep();
    this.presentUndo();
    draft.placement = { change, result: answer.result };
    await this.placeFolderDraft(draft);
  }

  async placeFolderDraft(draft) {
    const { placement, outcome, parentId } = draft;
    const handles = this.outline.handles;
    const current = this.outline.outcomes.get(outcome.id);
    if (!placement || placement.placing || !current || !this.folderDrafts.has(draft) || !this.admits(handles)) return;
    const owns = () => this.outline.handles === handles && this.admits(handles) &&
      this.outline.outcomes.get(outcome.id) === current && this.folderDrafts.has(draft) && !placement.change.undone;
    placement.placing = true;
    this.activeSubmissions++;
    try {
      await this.refresh(current, placement.result);
      if (!owns()) return;
      const after = draft.after.flatMap(node => node.dataset.folderId ? [rowKey('folder', node.dataset.folderId)] : []);
      await this.outline.placeBeside(current, parentId, 'folder', draft.row.folder.id, { after, current: owns, force: true });
      if (!owns()) return;
      draft.placement = null;
      draft.placed = true;
      this.queueFolderName(draft);
      this.finishFolderDraft(draft);
    } finally {
      placement.placing = false;
      this.activeSubmissions--;
      // Bind may have arrived while the old read was still winding down.
      if (this.outline.handles !== handles && draft.placement) void this.placeFolderDraft(draft);
      this.runDeferredRename();
    }
  }

  editNewFolder(action, parent = null, savedAnswer = null) {
    const { outcome } = action, identity = this.identity;
    const form = this.doc.createElement('form'), input = this.doc.createElement('input');
    form.className = 'ol-folder-change-editor ol-folder-rename rail-line';
    input.type = 'text';
    input.value = action.retryName ?? action.envelope.args.name;
    input.autocomplete = 'off';
    input.setAttribute('aria-label', 'Folder name');
    const dot = folderChangeDot(this.doc);
    dot.hidden = true;
    const feedback = folderChangeFeedback(this.doc, () => send());
    form.append(input, dot);
    if (action.mode === 'create') {
      this.inlineCreate = form;
      this.bar.append(form, feedback.line);
      this.paint();
    } else if (parent) parent.button.after(form, feedback.line);
    else outcome.row.after(form, feedback.line);

    const close = () => {
      this.creationForms.delete(close);
      if (this.inlineCreate === form) this.inlineCreate = null;
      form.remove();
      feedback.line.remove();
      this.paint();
    };
    this.creationForms.add(close);
    let failed = false;
    const send = () => {
      const owner = this.outline.handles;
      if (this.identity !== identity || !this.admits(owner) || this.busy ||
          this.pending && this.pending !== action) return;
      if (failed) {
        if (parent && outcome.folders.rows.get(parent.folder.id) !== parent) {
          feedback.show(`Couldn’t add “${input.value.trim()}”. The destination is unavailable.`);
          return;
        }
        const { kind, target, args, expected } = action.envelope;
        action.retryOf ??= action.envelope.operation_id;
        action.envelope = this.envelope(owner, kind, target, { ...args, name: input.value.trim() || args.name }, expected);
        action.restored = false;
        failed = false;
      }
      void this.submit(action);
    };
    action.feedback = state => {
      dot.hidden = state !== 'pending';
      if (state === 'pending') feedback.hide();
      else feedback.show(`Adding “${input.value.trim() || action.envelope.args.name}” is unconfirmed.`, true);
    };
    action.readRetryName = () => input.value.trim();
    action.settleCreate = answer => {
      const name = input.value.trim() || action.envelope.args.name;
      dot.hidden = true;
      if (answer.status === 'committed') {
        action.initialName = name;
        close();
      } else {
        failed = true;
        feedback.show(`Couldn’t add “${name}”. ${folderChangeReason(answer)}`);
      }
      return true;
    };
    form.onsubmit = event => { event.preventDefault(); if (failed || this.pending === action) send(); };
    if (savedAnswer) {
      feedback.button.setAttribute('data-folder-session-retry', '');
      action.settleCreate(savedAnswer);
    }
    else {
      input.focus({ preventScroll: true });
      input.select();
      send();
    }
  }

  changeFolder(mode, outcome, row) {
    if (mode === 'inside') return this.createFolder(outcome, row);
    const handles = this.outline.handles, { folder } = row;
    if (!this.ready(handles) || outcome.folders.rows.get(folder.id) !== row) return;
    if (mode === 'rename') return this.startRename({ handles, outcome, folder, inlineButton: row.button });
    const workspace_id = outcome.id;
    const envelope = this.envelope(handles, 'folder.delete', { workspace_id, folder_id: folder.id },
      {}, { folder_revision: folder.revision });
    void this.submit({ outcome, envelope, mode, name: folder.name });
  }

  admits(handles) {
    return handles?.bootstrap.authority && !this.outline.sessionFenced() &&
      handles.readable?.() !== false && handles.topicReadAllowed?.() !== false;
  }

  async sendFolderCommand(handles, envelope, options) {
    const api = handles.api;
    if (!folderEdits.has(envelope.kind) && !(envelope.kind === 'folder.place' && envelope.args.mode === 'move'))
      return api.command(envelope, options);
    const { instance_id, actor, authority } = handles.bootstrap;
    const { authority_id, authority_epoch } = authority;
    const { workspace_id, folder_id } = envelope.target;
    const outcomes = this.outline.outcomes;
    const outcome = outcomes.get(workspace_id);
    const args = envelope.args;
    const anchors = [args.before, args.after].filter(key => key?.startsWith('folder:')).map(key => key.slice(7));
    const folderIds = [folder_id, args.parent_id, args.dest, args.before_id, ...anchors, ...(args.folder_ids ?? [])].filter(Boolean);
    const parents = folderIds.map(id => [id, outcome?.folders.rows.get(id)?.folder.parent_id]);
    const revision = envelope.expected.order_revision;
    const orderScope = revision === undefined ? null : levelScope(workspace_id, args.dest ?? null);
    let checked;
    const changed = () => {
      throw commandConflict('FOLDER_DESTINATION_CHANGED',
        'The folder or reader changed. Review the destination before trying again.');
    };
    const beforeCommand = () => {
      const now = handles.bootstrap;
      const confirmed = checked?.confirmedAuthority;
      if (!options.whileBusy() || options.signal?.aborted || handles.api !== api || api.signedOut ||
          now.instance_id !== instance_id || now.actor !== actor || now.authority?.authority_id !== authority_id ||
          now.authority?.authority_epoch !== authority_epoch || this.outline.outcomes.get(workspace_id) !== outcome ||
          checked && (!outcome || api.peopleCheckVersion !== checked.version) ||
          confirmed !== undefined && (confirmed?.authority_id !== authority_id || confirmed?.authority_epoch !== authority_epoch) ||
          outcome && dropProblem(outcome, envelope) ||
          orderScope !== null && (book.isSaving(orderScope) || book.entry(orderScope).revision !== revision) ||
          parents.some(([id, parent]) => checked && parent === undefined ||
            outcome?.folders.rows.get(id)?.folder.parent_id !== parent)) changed();
    };
    const waitForReader = async check => {
      if (checked || check.version !== api.peopleCheckVersion) changed();
      checked = check;
      await api.waitForPeople(options.signal);
    };
    try {
      return await api.command(envelope, {
        ...options, journaledSend: true, boundedBusy: true, quietBusy: true, beforeCommand, waitForReader,
      });
    } catch (error) {
      const attempt = attemptOf(error);
      if (checked && api.signedOut && attempt?.beforeDispatch &&
          attempt.details?.error?.code === 'PERSON_SESSION_REQUIRED') return signInAnswer;
      throw error;
    }
  }

  async receipt(handles, envelope, { checking, automatic, move, local } = {}) {
    const exact = result => result?.instance_id === envelope.instance_id && result.operation_id === envelope.operation_id &&
      result.kind === envelope.kind && result.recorded === true && ['committed', 'rejected'].includes(result.status);
    if (!checking) {
      try {
        const answer = await this.sendFolderCommand(handles, envelope, {
          whileBusy: () => this.outline.handles === handles && this.admits(handles) && (!move || move.current()),
          ...(move || local ? { journaledSend: true, signal: move?.signal } : {
            checkAgain: () => {
              if (this.pending?.envelope === envelope) void this.submit(this.pending);
            },
          }),
        });
        if (exact(answer) || answer?.error && answer.error.code !== 'REQUEST_UNCONFIRMED') return answer;
      } catch (error) {
        const answer = attemptOf(error)?.details;
        if (exact(answer) || answer?.error && answer.error.code !== 'REQUEST_UNCONFIRMED') return answer;
      }
      // Current-page moves check once at reconnect/backoff. The move owns
      // resending, so neither the transport nor the shared bar can replay it.
      if (move) return null;
    }
    try {
      const answer = await handles.view('operation', { operation_id: envelope.operation_id }, 'foreground');
      if (exact(answer)) return answer;
      // Only retry if the same service explicitly disclaims this operation.
      if (checking && !automatic && answer?.instance_id === envelope.instance_id && answer.operation_id === envelope.operation_id &&
          answer.recorded === false && answer.status === 'unknown' && this.outline.handles === handles &&
          this.admits(handles) && (!move || move.current())) return this.receipt(handles, envelope, { move, local });
    } catch (error) {
      // The outline's checkedView throws for a recorded rejection too.
      // Retire the same operation as the page notice and release the bar.
      if (exact(error?.details) && error.details.status === 'rejected') return error.details;
      // Keep the original operation available for a deliberate retry.
    }
    return null;
  }

  async submit(action, options) {
    this.activeSubmissions = (this.activeSubmissions ?? 0) + 1;
    try { await this.send(action, options); }
    finally {
      this.activeSubmissions--;
      this.runDeferredRename();
    }
  }

  // The clicked selection or folder control gets its own gesture before a
  // rename takes this shared command slot. Keep the captured name if that
  // control started a write or switched to another topic.
  runDeferredRename() {
    if (this.activeSubmissions || this.completed) return;
    if (!this.deferredRenames.length) {
      const handles = this.outline.handles;
      if (!this.folderAdds?.length || !this.ready(handles)) return;
      const draft = this.folderAdds.shift();
      draft.queued = false;
      const { outcome, parentId } = draft;
      const envelope = this.envelope(handles, 'folder.create', { workspace_id: outcome.id },
        { name: newFolderName, parent_id: parentId });
      void this.submit({ outcome, envelope, mode: 'inside', name: outcome.item.title, folderDraft: draft,
        retryOf: draft.sessionRetry, readRetryName: () => draft.input.value.trim() || draft.name });
      return;
    }
    if (this.pending && !this.busy) {
      const kept = this.keep();
      const words = kept ? 'The typed folder name is kept in this tab.' : 'This tab could not keep the typed folder name.';
      if (!this.pending.folderDraft) this.say(`${this.unconfirmedWords()} ${words}`);
      for (const rename of this.deferredRenames) {
        rename.resolve?.();
        rename.resolve = null;
      }
      return;
    }
    if (!this.ready(this.outline.handles)) return;
    const { action, send, resolve } = this.deferredRenames.shift();
    const write = send ? send() : this.submit(action);
    const settle = () => resolve?.();
    void write.then(settle, settle);
  }

  async send(action, { automatic = false } = {}) {
    const handles = this.outline.handles;
    if (!action || this.busy || this.completed || !this.admits(handles) || this.pending && this.pending !== action) {
      if (this.pending !== action) action?.complete?.(null);
      return;
    }
    if (isMove(action)) return this.moves.start(action);
    const checking = this.pending === action;
    this.sessionRetries?.delete(action.retryOf);
    this.pending = action;
    const kept = this.keep();
    if (!checking && this.surface && action.mode !== 'rename' && kindOf(action.mode) && !kept) {
      this.pending = null;
      const message = 'This tab could not keep the folder change.';
      if (action.settleCreate) action.settleCreate({ error: { message } });
      else this.say(message + ' Try again.');
      return;
    }
    this.busy = true;
    this.paint();
    const draft = action.folderDraft;
    if (draft) {
      draft.status.hidden = false;
      draft.check.hidden = true;
    }
    action.feedback?.('pending');
    if (!draft && !action.feedback) this.say(checking ? 'Checking the folder change…' : 'Saving…');
    if (checking) handles.api.commandChecks?.checking(action.envelope.operation_id, true);
    const answer = await this.receipt(handles, action.envelope, { checking, automatic, local: Boolean(draft) });
    if (!answer) handles.api.commandChecks?.checking(action.envelope.operation_id, false);
    if (this.pending !== action) return;
    this.busy = false;
    this.pending = answer ? null : action;
    if (rowChanges.has(action.mode) && this.showSignedOut(handles, answer)) {
      this.rememberSessionRetry(action);
      if (draft) draft.sessionRetry = action.envelope.operation_id;
    }
    if (answer && action.complete) {
      this.paint();
      this.say('');
      action.complete(answer);
      return;
    }
    this.paint();
    if (answer && !this.admits(this.outline.handles) && !this.showSignedOut(handles, answer)) {
      this.completed = { action, answer, handles };
      return;
    }
    if (!answer) {
      if (this.outline.handles !== handles && this.admits(this.outline.handles))
        return this.submit(action, { automatic: true });
      if (draft) {
        draft.status.hidden = true;
        draft.check.hidden = false;
      }
      else if (action.feedback) action.feedback('check');
      else this.say(this.unconfirmedWords());
      return;
    }
    await this.finish(action, answer, !action.restored && this.outline.handles === handles);
  }

  confirmOrder(envelope, identity) {
    if (this.identity !== identity) return null;
    return new Promise(complete => { void this.submit({ envelope, complete }); });
  }

  showSignedOut(handles, answer) {
    return handles === this.outline.handles && handles?.api?.signedOut && answer?.confirmedSignOut &&
      handles.api.peopleSignOutReason !== 'other-person';
  }

  async finish(action, answer, sameRun) {
    const { outcome, mode, name, parentId, creationId, settleRename, undoCreation } = action;
    const handles = this.outline.handles;
    if (!this.admits(handles) && !this.showSignedOut(handles, answer)) return;
    if (!isMove(action)) this.say('');
    if (undoCreation) {
      this.undo(undoCreation);
      return;
    }
    if (mode === 'inside' && action.folderDraft) return this.finishFolderAdd(action.folderDraft, answer);
    if (mode === 'rename' && answer.status === 'committed') this.outline.renameFolderShown?.(outcome, answer.result.folder);
    const handledByForm = settleRename?.(answer) ?? action.settleCreate?.(answer);
    if (answer.status !== 'committed') {
      if (action.restored) {
        // Keep the original operation until its refusal can be attached.
        // A route switch can replace the rail while the root read is in flight.
        const recovery = this.completed = { action, answer, handles, restoring: true };
        this.keep();
        const recoveredDraft = await this.restoreFolderRejection(action, answer);
        if (this.completed !== recovery) return;
        if (recoveredDraft === null) {
          recovery.restoring = false;
          if (this.outline.handles !== handles) this.resumeCompleted();
          return;
        }
        this.completed = null;
        this.paint();
        if (recoveredDraft) { this.keep(); return; }
      }
      this.keep();
      if (handledByForm) return;
      const words = `${action.envelope.args?.name || name || 'Folder change'} · ${folderChangeReason(answer)}`;
      if (isMove(action) || this.bar.hidden) showDossierUndo(this.doc, words, null, undefined, 'Undo', { duration: UNDO_MS });
      else this.say(words);
      return;
    }
    const result = answer.result;
    const order = result.order && orderOf(result, true);
    const orderScope = order?.level ? levelScope(outcome.id, result.dest) : undefined;
    if (orderScope && book.entry(orderScope).revision <= order.revision) {
      book.forgetScope(orderScope);
      book.learn(orderScope, order);
    }
    if (isMove(action) && (!sameRun || mode === 'move' && action.recovered)) {
      await this.refresh(outcome, mode === 'move' ? result : undefined);
      return;
    }
    if (mode === 'move-folder' || mode === 'undo-folder-move') {
      await this.outline.folderMoves.finish(action, result, sameRun);
      return;
    }
    if (mode === 'rename') {
      // Only the receipt for this creation can relabel its original Undo.
      // The tray can pause or queue Undo past the tab recovery deadline.
      // Its removal callback clears status when the offer is gone.
      const notice = this.undoNotice;
      if (creationId && notice?.change?.operationId === creationId &&
          notice.change.outcome.id === outcome.id && (notice.status || notice.expires > Date.now())) {
        notice.words = madeFolder(result.folder.name, notice.creationDetail);
        if (notice.status) notice.status.textContent = notice.words;
      }
      this.keep();
      if (!creationId) {
        const words = `Renamed “${shortNoticeTitle(result.previous_name)}” to “${shortNoticeTitle(result.folder.name)}”`;
        this.offerUndo(words, () => this.undo({ outcome, operationId: result.undo.operation_id, edit: true }));
      }
      await this.refresh(outcome);
      return;
    }
    if (mode === 'delete') {
      const { folder_name, topics_moved, children_moved } = result;
      const lifted = [
        topics_moved && topicWords(topics_moved),
        children_moved && `${children_moved} ${children_moved === 1 ? 'folder' : 'folders'}`
      ].filter(Boolean).join(' and ');
      const ungrouped = `Ungrouped “${shortNoticeTitle(folder_name)}”`;
      const words = lifted ? `${ungrouped} · ${lifted} moved up` : ungrouped;
      this.offerUndo(words, () => this.undo({ outcome, operationId: result.undo.operation_id, edit: true }), { onNotice: wrapRailArchive });
      await this.outline.reloadTopicPlacements(outcome);
      if (sameRun && handles === this.outline.handles && this.doc.activeElement === this.doc.body) {
        (outcome.folders.rows.get(result.parent_id)?.button ?? outcome.name).focus({ preventScroll: true });
      }
      return;
    }
    if (mode === 'edit-undo') {
      this.keep();
      await this.outline.reloadTopicPlacements(outcome);
      this.outline.tree.say(`Restored folder “${shortNoticeTitle(result.folder.name)}”.`);
      if (sameRun && handles === this.outline.handles && this.doc.activeElement === this.doc.body) {
        (outcome.folders.rows.get(result.folder.id)?.button ?? outcome.name).focus({ preventScroll: true });
      }
      return;
    }
    const focused = this.doc.activeElement;
    const row = focused?.closest(rowSelector);
    if (!this.surface && outcome.topics?.contains(row)) {
      const scope = row.closest('.ol-folder')?.dataset.folderId ?? null;
      const change = result.changes?.find(each => each.topic_id === row.dataset.topicId);
      if (change && leavesPlacement(change, result.dest, scope)) {
        // Move focus before reloading so focus retention cannot keep a departed row.
        const home = outcome.folders.rows.get(change.after.home);
        const next = home?.button.getClientRects().length ? home.button : outcome.name;
        next.focus({ preventScroll: true });
      }
    }
    if (!this.surface && focused?.matches(folderSelector) && outcome.topics?.contains(focused)) {
      const change = result.folder_changes?.find(each => each.folder_id === folderIdOf(focused));
      if (change && change.before.parent_id !== change.after.parent_id) {
        // A folder moved into a folded branch may no longer hold focus.
        const home = outcome.folders.rows.get(change.after.parent_id);
        const next = home?.button.getClientRects().length ? home.button : outcome.name;
        next.focus({ preventScroll: true });
      }
    }
    if (mode === 'undo') {
      this.keep();
      const restored = result.folder_changes?.length > 0 || result.changes.length > 0 || !!result.order;
      const restoredWords = result.order ? 'Restored the original placement and order.'
        : result.folder_changes?.length ? 'Restored the original placements.' : 'Restored the original topic placements.';
      this.outline.tree.say(restored ? restoredWords : 'Removed the new folder.');
      await this.refresh(outcome, result);
      if (!restored && sameRun && handles === this.outline.handles && this.doc.activeElement === this.doc.body) {
        const current = this.outline.outcomes.get(outcome.id);
        const focusTarget = current?.folders.rows.get(parentId)?.button ?? current?.name;
        focusTarget?.focus({ preventScroll: true });
      }
      return;
    }
    const inside = mode === 'inside';
    if (inside && action.queuedName) {
      const { folder, undo } = result;
      const envelope = this.envelope(handles, 'folder.rename', { workspace_id: outcome.id, folder_id: folder.id },
        { name: action.queuedName }, { folder_revision: folder.revision });
      this.deferredRenames.push({ action: {
        mode: 'rename', outcome, envelope, creationId: undo?.operation_id, restored: action.restored,
      } });
    }
    if (!inside && mode !== 'move') {
      this.clear();
      const returnTo = this.surface ? this.anchor?.link : outcome.name;
      if (sameRun && (focused === this.doc.body || this.bar.contains(focused))) returnTo?.focus({ preventScroll: true });
    }
    const placed = placementWords(result.changes?.length, result.folder_changes?.length);
    if (!placed && !inside && !result.order) {
      this.keep();
      this.outline.tree.say(action.envelope.args.folder_ids?.length ? 'The selection is already there.' : 'The topics are already there.');
      return;
    }
    const change = { outcome, operationId: result.undo?.operation_id, folder: result.folder, orderScope };
    if (mode === 'create' || inside) {
      const parentId = result.folder.parent_id;
      const parentName = inside && parentId && (outcome.folders?.rows.get(parentId)?.folder.name ?? name);
      this.undoNotice = creationNotice(change, parentName, placed);
    } else {
      const words = !placed ? `Reordered items in ${name}`
        : mode === 'move' ? `Moved ${placed} to ${name}`
        : mode === 'unalias' ? `Removed alias from ${name}` : `Aliased ${placed} in ${name}`;
      this.undoNotice = { words, change, expires: Date.now() + UNDO_MS };
    }
    this.keep();
    this.presentUndo();
    if (inside && sameRun && handles === this.outline.handles && !this.outline.isOpen(outcome.id)) {
      this.outline.setOpen(outcome, true, { load: false });
      this.outline.ownRail(outcome);
    }
    await this.refresh(outcome, result);
    const current = this.outline.outcomes.get(outcome.id);
    if ((mode === 'create' || inside) && current && !change.undone && handles === this.outline.handles) {
      if (inside && sameRun) current.folders.setOpen(current.folders.rows.get(result.folder.parent_id), true);
      await this.outline.placeBeside(current, result.folder.parent_id, 'folder', result.folder.id, { after: action.anchors });
      if (sameRun && !change.undone && handles === this.outline.handles) this.startRename({
        handles, ...change, outcome: current, initialName: action.initialName,
      });
    }
  }

  offerUndo(words, undo, { preserveFocus, onNotice } = {}) {
    this.undoNotice = { words, undo, preserveFocus, onNotice, expires: Date.now() + UNDO_MS };
    this.keep();
    this.presentUndo();
  }

  clearUndo(undo) {
    if (this.undoNotice?.undo !== undo) return;
    this.undoNotice = null;
    this.dismissUndo?.();
  }

  presentUndo() {
    this.dismissUndo?.();
    const notice = this.undoNotice;
    if (!notice || !this.admits(this.outline.handles)) return;
    const duration = notice.expires - Date.now();
    if (duration <= 0) { this.undoNotice = null; return; }
    this.dismissUndo = showDossierUndo(this.doc, notice.words, () => {
      if (this.undoNotice !== notice) return;
      const undo = notice.change ? this.undo(notice.change) : notice.undo();
      if (undo === false) this.presentUndo();
      else {
        this.undoNotice = null;
        this.keep();
      }
    },
      undefined, 'Undo', { duration, preserveFocus: notice.preserveFocus,
        onNotice: notice.change ? node => { notice.status = node.querySelector('[role=status]'); } : notice.onNotice,
        removed: () => { notice.status = null; } });
  }

  async refresh(outcome, receipt) {
    const current = this.outline.outcomes.get(outcome.id);
    if (current) return this.outline.reloadTopicPlacements(current, receipt);
    const cards = this.outline.cardRail;
    if (cards?.pages.workspaceId === outcome.id) await cards.load(false, true);
  }

  undo(change) {
    const { outcome, operationId, edit, orderScope } = change;
    const handles = this.outline.handles;
    if (!operationId || !this.admits(handles)) return false;
    if (orderScope && book.isSaving(orderScope)) {
      this.say('Wait for the current order to save.');
      return false;
    }
    if (this.pending) {
      if (this.pending.creationId !== operationId) return false;
      this.pending.undoCreation = change;
      return;
    }
    change.undone = true;
    change.cancelRename?.();
    const queued = this.deferredRenames.findIndex(({ action }) => action.creationId === operationId);
    if (queued !== -1) {
      this.deferredRenames.splice(queued, 1)[0].resolve?.();
      this.keep();
    }
    this.cancelRename?.();
    const envelope = this.envelope(handles, edit ? 'folder.edit_undo' : 'folder.place_undo',
      { workspace_id: outcome.id, operation_id: operationId }, {});
    void this.submit({ outcome, envelope, mode: edit ? 'edit-undo' : 'undo', parentId: change.folder?.parent_id, orderScope });
  }

  closeIdleRename() {
    if (this.renameHasWriting?.()) return false;
    this.cancelRename?.(false);
    return true;
  }

  startRename({ handles, outcome, folder, operationId: creationId,
    initialName = folder.name, inlineButton = this.surface ? null : outcome.folders.rows.get(folder.id)?.button }) {
    if (this.outline.topicRename?.closeIdle() === false) {
      this.outline.tree.say('Finish the topic name you are editing first.');
      return;
    }
    const button = inlineButton?.getClientRects().length ? inlineButton : null;
    this.cancelRename?.();
    const identity = this.identity;
    const form = this.doc.createElement('form'), input = this.doc.createElement('input');
    form.className = 'ol-folder-rename rail-line';
    input.type = 'text'; input.value = initialName;
    input.setAttribute('aria-label', 'Folder name');
    form.classList.add('ol-folder-change-editor');
    const dot = folderChangeDot(this.doc);
    dot.hidden = true;
    form.append(input, dot);
    const feedback = folderChangeFeedback(this.doc, () => save(false));
    const overlay = button?.parentElement
      ? railRenameOverlay(button.parentElement, button, '.ol-folder-title', form) : null;
    if (!overlay) {
      this.inlineRename = form;
      this.bar.append(form);
      this.paint();
    }
    form.after(feedback.line);
    let fieldClosed = false;
    const returnFocus = () => (button ?? (this.surface ? this.anchor?.link : outcome.name))?.focus({ preventScroll: true });
    const closeField = () => {
      if (fieldClosed) return;
      fieldClosed = true;
      stop();
      if (overlay) overlay.close();
      else form.remove();
    };
    const close = (restoreFocus = true) => {
      const focusWasInside = form.contains(this.doc.activeElement) || feedback.line.contains(this.doc.activeElement);
      closeField();
      // A route can retire the form before the receipt arrives. Hand an
      // unresolved write back to the shared check and restore any refusal.
      if (action && (this.pending === action || this.deferredRenames.some(item => item.action === action))) {
        delete action.feedback;
        delete action.settleRename;
        action.restored = true;
      }
      this.cancelRename = this.renameHasWriting = null;
      if (!overlay) { this.inlineRename = null; this.paint(); }
      form.remove();
      feedback.line.remove();
      if (restoreFocus && focusWasInside) returnFocus();
      this.outline.tree.soon();
    };
    this.cancelRename = close;
    input.onkeydown = event => {
      if (event.isComposing || event.keyCode === 229 || event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      if (!action || this.pending !== action) { close(); return; }
      closeField();
      returnFocus();
      if (this.busy) feedback.wait(`Saving the name for “${folder.name}”…`);
      this.outline.tree.soon();
    };
    let action, inBackground, sessionRetry, refused = false;
    this.renameHasWriting = () => Boolean(action) || !fieldClosed && input.value !== folder.name;
    const settleRename = answer => {
      if (this.cancelRename !== close) return false;
      if (answer.status === 'committed') close(!inBackground);
      else {
        const name = action.envelope.args.name;
        sessionRetry = action.envelope.operation_id;
        action = null;
        refused = true;
        dot.hidden = true;
        input.disabled = input.readOnly = false;
        input.setAttribute('aria-invalid', 'true');
        feedback.show(`Couldn’t rename to “${name}”. ${folderChangeReason(answer)}`);
      }
      return true;
    };
    const save = background => {
      const owner = this.outline.handles;
      if (this.identity !== identity || !this.admits(owner) || input.disabled || this.busy ||
          this.pending && this.pending !== action || background && (refused || action)) return;
      inBackground = background;
      if (!action) {
        const name = input.value.trim();
        if (!name || name === folder.name) { close(!background); return; }
        const current = outcome.folders.rows.get(folder.id)?.folder;
        if (!current) {
          feedback.show(`Couldn’t rename to “${name}”. This folder is unavailable.`);
          return;
        }
        const envelope = this.envelope(owner, 'folder.rename', { workspace_id: outcome.id, folder_id: folder.id },
          { name }, { folder_revision: current.revision });
        const dismissForm = () => { if (this.cancelRename === close) close(false); };
        action = { outcome, envelope, mode: 'rename', creationId, settleRename, dismissForm, retryOf: sessionRetry,
          readRetryName: () => input.value.trim(), feedback: state => {
          if (this.cancelRename !== close) return;
          dot.hidden = state !== 'pending';
          if (state !== 'pending') feedback.show(`Rename to “${name}” is unconfirmed.`, true);
          else if (fieldClosed) feedback.wait(`Checking the name for “${folder.name}”…`);
          else feedback.hide();
        } };
      }
      refused = false;
      input.removeAttribute('aria-invalid');
      input.readOnly = true;
      const send = async () => {
        await this.submit(action);
        if (this.cancelRename === close && action && this.pending !== action) input.readOnly = false;
      };
      if (background && this.pending !== action) {
        const write = new Promise(resolve => this.deferredRenames.push({ action, send, resolve }));
        this.keep();
        trackRailNameWrite(this.doc, write);
        setTimeout(() => this.runDeferredRename(), 0);
      } else void send();
    };
    form.onsubmit = event => { event.preventDefault(); void save(false); };
    const stop = saveRailNameOnExit(form, () => save(true), feedback.button, this.outline.listen);
    input.oninput = () => input.removeAttribute('aria-invalid');
    this.outline.tree.soon();
    input.focus(); input.select();
  }
}
