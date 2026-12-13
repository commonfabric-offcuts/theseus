import { attemptOf } from './api.mjs';
import { showDossierUndo } from './dossier-undo-notice.mjs';
import { hasPlacement } from './topic-navigation.mjs';
import { validFolderTree } from './outline-folders.mjs';
import { onMac } from './writing-input.mjs';

const rowSelector = 'a.nav-item[data-topic-id]';
const UNDO_MS = 6000;
const keptKey = 'aim-next.folder-action.v1:';
const kindOf = mode => ({ create: 'folder.create', move: 'folder.place', alias: 'folder.place', undo: 'folder.place_undo' })[mode];
const topicWords = count => count === 1 ? '1 topic' : `${count} topics`;

export class FolderSelection {
  constructor(outline) {
    this.outline = outline;
    this.doc = outline.doc;
    this.mac = onMac(this.doc.defaultView.navigator);
    this.surface = null;
    this.ids = new Set();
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
    this.clearButton = this.button('✕', () => this.clear(true));
    this.clearButton.setAttribute('aria-label', 'Clear topic selection');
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
    this.doc.addEventListener('keydown', event => {
      if (event.key !== 'Escape' || !this.ids.size || this.busy || this.pending || this.dialog?.open ||
          this.doc.querySelector('dialog:modal,.message-menu-list[role=menu]') ||
          event.target?.closest('input,textarea,select,[contenteditable="true"],[role=menu]')) return;
      event.preventDefault();
      event.stopPropagation();
      this.clear();
    }, true);
    this.doc.defaultView.addEventListener?.('pageshow', event => {
      if (!event.persisted || !this.identity || this.busy) return;
      this.restore();
      this.mountCurrent();
      this.paint();
      this.presentUndo();
      this.recover();
    });
  }

  bind(handles) {
    const { instance_id, actor, authority } = handles.bootstrap;
    const identity = authority ? JSON.stringify([instance_id, actor, authority.authority_id, authority.authority_epoch]) : null;
    if (this.identity !== identity) {
      this.identity = identity;
      this.pending = this.completed = this.undoNotice = null;
      this.busy = false;
      this.clear();
      if (identity) this.restore();
    }
    if (!identity) return;
    this.mountCurrent();
    this.paint();
    this.presentUndo();
    if (this.completed) {
      const { action, answer, handles: sentFrom } = this.completed;
      this.completed = null;
      void this.finish(action, answer, !action.restored && handles === sentFrom);
    } else if (this.pending) {
      this.say(this.busy ? 'Checking the folder change…' : this.unconfirmedWords());
      this.recover();
    }
  }

  restore() {
    const bootstrap = this.outline.handles?.bootstrap;
    if (!bootstrap?.authority || this.outline.sessionFenced() || !this.outline.tabStorage) return;
    let saved;
    try {
      saved = JSON.parse(this.outline.tabStorage.getItem(keptKey + this.identity));
    } catch { return; }
    this.pending = this.undoNotice = null;
    this.recovering = false;
    const pending = saved?.pending, envelope = pending?.envelope;
    const authority = envelope?.expected?.authority;
    if (typeof pending?.workspaceId === 'string' && typeof envelope?.operation_id === 'string' &&
        typeof kindOf(pending.mode) === 'string' && envelope.kind === kindOf(pending.mode) &&
        envelope.instance_id === bootstrap.instance_id && envelope.target?.workspace_id === pending.workspaceId &&
        authority?.authority_id === bootstrap.authority.authority_id &&
        authority?.authority_epoch === bootstrap.authority.authority_epoch) {
      this.pending = { outcome: { id: pending.workspaceId }, envelope, mode: pending.mode, name: pending.name, restored: true };
      this.recovering = true;
    }
    const undo = saved?.undo;
    if (typeof undo?.workspaceId === 'string' && typeof undo.operationId === 'string' &&
        typeof undo.words === 'string' && undo.expires > Date.now()) {
      const change = { outcome: { id: undo.workspaceId }, operationId: undo.operationId };
      this.undoNotice = { words: undo.words, expires: undo.expires, change };
    }
  }

  keep() {
    const storage = this.outline.tabStorage;
    if (!storage || !this.identity || this.outline.sessionFenced()) return false;
    const key = keptKey + this.identity;
    const action = this.pending, notice = this.undoNotice;
    const pending = action && { workspaceId: action.outcome.id, envelope: action.envelope, mode: action.mode, name: action.name };
    const undo = notice && notice.expires > Date.now() && {
      workspaceId: notice.change.outcome.id, operationId: notice.change.operationId, words: notice.words, expires: notice.expires,
    };
    try {
      if (pending || undo) storage.setItem(key, JSON.stringify({ pending, undo }));
      else storage.removeItem(key);
      return true;
    } catch { return false; }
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
    return surface?.stops() ?? [...outcome.topics.querySelectorAll(rowSelector)];
  }

  click(outcome, item, link, event, { surface = null, touch = false, hold = false } = {}) {
    if (event && (event.button !== 0 || event.altKey)) return false;
    if (!this.identity || !this.admits(this.outline.handles)) return false;
    const sameSurface = this.surface === surface && this.outcome === outcome;
    const toggle = hold || touch && sameSurface && this.ids.size > 0 || (this.mac ? event?.metaKey : event?.ctrlKey);
    const range = event?.shiftKey;
    if (!toggle && !range && !this.ids.size) {
      this.anchor = { outcome, link };
      return false;
    }
    if (this.busy || this.pending) {
      if (toggle || range) event?.preventDefault();
      return toggle || range;
    }
    event?.preventDefault();
    if (!toggle && !range) { this.clear(); return true; }
    if (!hasPlacement(item)) return true;
    if (!sameSurface) {
      this.cancelRename?.();
      this.clear();
      this.mount(surface);
    }
    this.outcome = outcome;
    const max = this.outline.bootstrap.limits?.folder_topic_ids;
    if (!Number.isSafeInteger(max)) return true;
    const selected = new Set(this.ids);
    if (range) {
      const rows = this.rows(outcome, surface).filter(row => row.getClientRects().length &&
        hasPlacement(surface ? surface.items.get(row.dataset.topicId) : this.outline.loadedTopic(row)));
      const target = rows.indexOf(link);
      if (target < 0) return true;
      const from = this.anchor?.outcome === outcome ? rows.indexOf(this.anchor.link) : -1;
      const first = from < 0 ? target : from;
      if (!toggle) selected.clear();
      for (const row of rows.slice(Math.min(first, target), Math.max(first, target) + 1)) selected.add(row.dataset.topicId);
      if (from < 0) this.anchor = { outcome, link };
    } else {
      if (selected.has(item.id) && !hold) selected.delete(item.id);
      else selected.add(item.id);
      this.anchor = { outcome, link };
    }
    this.ids = selected.size <= max ? selected : this.ids;
    this.paint();
    if (selected.size > max) this.say(`Select up to ${max} topics.`);
    else this.say('');
    return true;
  }

  unconfirmedWords() {
    const { mode, name, envelope } = this.pending;
    const verb = { alias: 'Alias in', move: 'Move to' }[mode];
    let action = 'Your folder change';
    if (verb && name) action = envelope.args.dest ? `${verb} “${name}”` : `${verb} ${name}`;
    return `${action} didn't confirm. Check again sends the same change, so nothing happens twice.`;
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
    if (this.ids.size && this.outcome) {
      const rows = this.surface ? [...this.ids].map(id => this.surface.cards.get(id)) : this.rows(this.outcome);
      for (const row of rows) {
        if (!row || !this.ids.has(row.dataset.topicId)) continue;
        if (this.surface) {
          row.setAttribute('data-folder-selected', '');
          row.setAttribute('aria-description', 'Selected');
        } else row.setAttribute('aria-selected', 'true');
        this.marked.add(row);
      }
    }
    this.bar.hidden = !this.ids.size && !this.pending && !this.inlineRename;
    this.count.textContent = `${this.ids.size} selected`;
    this.summary.hidden = this.actions.hidden = !this.ids.size;
    const blocked = this.busy || Boolean(this.pending);
    this.clearButton.disabled = blocked;
    this.create.disabled = this.move.disabled = blocked || Boolean(this.picking);
    this.alias.disabled = this.move.disabled || !this.surface && !this.outcome?.folders.rows.size;
    this.retry.hidden = !this.pending || this.busy;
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
    this.outcome = this.picking = null;
    this.say('');
    this.paint();
    if (focus) this.anchor?.link?.focus({ preventScroll: true });
  }

  begin() {
    this.anchor = null;
    this.dialog?.close();
    this.cancelRename?.();
    this.dismissUndo?.();
    this.clear();
    if (this.bar.isConnected) this.mount(null);
  }

  async pick(mode) {
    const { outcome, surface } = this, handles = this.outline.handles;
    if (!outcome || this.dialog?.open || this.picking || !this.admits(handles)) return;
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
    const names = new Map();
    if (mode === 'move') select.add(new Option('Top level', ''));
    for (const folder of folders) {
      const name = folder.parent_id === null ? folder.name : `${names.get(folder.parent_id)} / ${folder.name}`;
      names.set(folder.id, name);
      select.add(new Option(name, folder.id));
    }
    const cancel = this.button('Cancel', () => dialog.close());
    const confirm = this.button(mode === 'move' ? 'Move' : 'Alias');
    confirm.type = 'submit';
    form.onsubmit = event => {
      event.preventDefault();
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

  envelope(handles, kind, target, args, expected = {}) {
    const { authority_id, authority_epoch } = handles.bootstrap.authority;
    return { v: 1, instance_id: handles.bootstrap.instance_id, operation_id: crypto.randomUUID(),
      kind, target, args, expected: { authority: { authority_id, authority_epoch }, ...expected } };
  }

  place(mode, dest, name) {
    const handles = this.outline.handles, outcome = this.outcome;
    if (!outcome || !this.ids.size || this.busy || this.pending || !this.admits(handles)) return;
    const topic_ids = [...this.ids];
    const envelope = this.envelope(handles, kindOf(mode),
      { workspace_id: outcome.id }, mode === 'create' ? { name: 'New folder', topic_ids } : { mode, dest, topic_ids });
    void this.submit({ outcome, envelope, mode, name });
  }

  admits(handles) {
    return handles?.bootstrap.authority && !this.outline.sessionFenced() &&
      handles.readable?.() !== false && handles.topicReadAllowed?.() !== false;
  }

  async receipt(handles, envelope, checking, automatic = false) {
    const exact = result => result?.instance_id === envelope.instance_id && result.operation_id === envelope.operation_id &&
      result.kind === envelope.kind && result.recorded === true && ['committed', 'rejected'].includes(result.status);
    if (!checking) {
      try {
        const answer = await handles.api.command(envelope,
          { whileBusy: () => this.outline.handles === handles && this.admits(handles) });
        if (exact(answer) || answer?.error && answer.error.code !== 'REQUEST_UNCONFIRMED') return answer;
      } catch (error) {
        const answer = attemptOf(error)?.details;
        if (exact(answer) || answer?.error && answer.error.code !== 'REQUEST_UNCONFIRMED') return answer;
      }
    }
    try {
      const answer = await handles.view('operation', { operation_id: envelope.operation_id }, 'foreground');
      if (exact(answer)) return answer;
      // Opening a new document checks the original receipt. Only a deliberate
      // Check again may retry an operation the service says it has never seen.
      if (checking && !automatic && answer?.instance_id === envelope.instance_id && answer.operation_id === envelope.operation_id &&
          answer.recorded === false && answer.status === 'unknown' && this.outline.handles === handles &&
          this.admits(handles)) return this.receipt(handles, envelope, false);
    } catch {
      // Keep the original operation available to check from the bar.
    }
    return null;
  }

  async submit(action, { automatic = false } = {}) {
    const handles = this.outline.handles;
    if (!action || this.busy || !this.admits(handles)) return;
    const checking = this.pending === action;
    this.pending = action;
    const kept = this.keep();
    if (!checking && this.surface && !kept) {
      this.pending = null;
      this.say('This tab could not keep the folder change. Try again.');
      return;
    }
    this.busy = true;
    this.paint();
    this.say(checking ? 'Checking the folder change…' : 'Saving…');
    const answer = await this.receipt(handles, action.envelope, checking, automatic);
    if (this.pending !== action) return;
    this.busy = false;
    this.pending = answer ? null : action;
    if (!this.outline.handles) {
      if (answer) this.completed = { action, answer, handles };
      return;
    }
    this.paint();
    if (!answer) {
      if (this.outline.handles !== handles && this.admits(this.outline.handles))
        return this.submit(action, { automatic: true });
      this.say(this.unconfirmedWords());
      return;
    }
    await this.finish(action, answer, !action.restored && this.outline.handles === handles);
  }

  async finish({ outcome, mode, name }, answer, sameRun) {
    const handles = this.outline.handles;
    if (!this.admits(handles)) return;
    if (answer.status !== 'committed') {
      this.keep();
      const words = answer.error?.message || 'The folder change was refused.';
      if (this.bar.hidden) showDossierUndo(this.doc, words, null, undefined, 'Undo', { duration: UNDO_MS });
      else this.say(words);
      return;
    }
    if (mode === 'undo') {
      this.keep();
      this.outline.tree.say('Restored the original topic placements.');
      await this.refresh(outcome);
      return;
    }
    const result = answer.result;
    const focused = this.doc.activeElement;
    this.clear();
    const returnTo = this.surface ? this.anchor?.link : outcome.name;
    if (sameRun && (focused === this.doc.body || this.bar.contains(focused))) returnTo?.focus({ preventScroll: true });
    const count = result.changes?.length ?? 0;
    if (!count) { this.keep(); this.outline.tree.say('The topics are already there.'); return; }
    const change = { outcome, operationId: result.undo?.operation_id, folder: result.folder };
    const words = mode === 'create' ? `Made folder “${result.folder.name}” with ${topicWords(count)}`
      : mode === 'move' ? `Moved ${topicWords(count)} to ${name}` : `Aliased ${topicWords(count)} in ${name}`;
    this.undoNotice = { words, change, expires: Date.now() + UNDO_MS };
    this.keep();
    this.presentUndo();
    await this.refresh(outcome);
    if (mode === 'create' && sameRun && !change.undone && handles === this.outline.handles) {
      this.startRename({ handles, ...change });
    }
  }

  presentUndo() {
    this.dismissUndo?.();
    const notice = this.undoNotice;
    if (!notice || !this.admits(this.outline.handles)) return;
    const duration = notice.expires - Date.now();
    if (duration <= 0) { this.undoNotice = null; return; }
    this.dismissUndo = showDossierUndo(this.doc, notice.words, () => this.undo(notice.change),
      undefined, 'Undo', { duration });
  }

  async refresh(outcome) {
    const cards = this.outline.cardRail, current = this.outline.outcomes.get(outcome.id);
    await Promise.all([
      current?.rail?.load(false, true),
      cards?.pages.workspaceId === outcome.id ? cards.load(false, true) : null,
    ]);
    if (current) this.outline.refreshFolders(current);
  }

  undo(change) {
    const { outcome, operationId } = change;
    const handles = this.outline.handles;
    if (!operationId || this.pending || !this.admits(handles)) { this.presentUndo(); return; }
    this.undoNotice = null;
    change.undone = true;
    this.cancelRename?.();
    const envelope = this.envelope(handles, 'folder.place_undo',
      { workspace_id: outcome.id, operation_id: operationId }, {});
    void this.submit({ outcome, envelope, mode: 'undo' });
  }

  startRename({ handles, outcome, folder }) {
    const row = outcome.folders.rows.get(folder.id);
    const button = !this.surface && row?.button.getClientRects().length ? row.button : null;
    this.cancelRename?.();
    const form = this.doc.createElement('form'), input = this.doc.createElement('input');
    form.className = 'ol-folder-rename';
    input.type = 'text'; input.value = folder.name; input.required = true;
    input.setAttribute('aria-label', 'Folder name');
    form.append(input);
    if (button) {
      button.hidden = true;
      button.after(form);
    } else {
      this.inlineRename = form;
      this.bar.append(form);
      this.paint();
    }
    const close = () => {
      this.cancelRename = null;
      if (button) button.hidden = false;
      else { this.inlineRename = null; this.paint(); }
      if (form.contains(this.doc.activeElement)) (button ?? (this.surface ? this.anchor?.link : outcome.name))?.focus({ preventScroll: true });
      form.remove();
      this.outline.tree.soon();
    };
    this.cancelRename = close;
    input.onkeydown = event => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      close();
    };
    let envelope;
    form.onsubmit = async event => {
      event.preventDefault();
      if (this.outline.handles !== handles || !this.admits(handles) || input.disabled) return;
      if (!envelope && input.value.trim() === folder.name) { close(); return; }
      const checking = Boolean(envelope);
      envelope ??= this.envelope(handles, 'folder.rename', { workspace_id: outcome.id, folder_id: folder.id },
        { name: input.value.trim() }, { folder_revision: folder.revision });
      input.disabled = true;
      const answer = await this.receipt(handles, envelope, checking);
      if (!form.isConnected || this.outline.handles !== handles) return;
      if (answer?.status === 'committed') { close(); await this.refresh(outcome); return; }
      input.disabled = false;
      if (answer) envelope = null;
      input.setCustomValidity(answer?.error?.message || '');
      if (answer?.error) input.reportValidity();
      else this.outline.tree.say('Rename is unconfirmed. Press Return to check it.');
      input.focus();
    };
    input.oninput = () => input.setCustomValidity('');
    this.outline.tree.soon();
    input.focus(); input.select();
  }
}
