import { attemptOf } from './api.mjs';
import { showDossierUndo } from './dossier-undo-notice.mjs';
import { hasPlacement } from './topic-navigation.mjs';
import { onMac } from './writing-input.mjs';

const rowSelector = 'a.nav-item[data-topic-id]';
const UNDO_MS = 6000;
const topicWords = count => count === 1 ? '1 topic' : `${count} topics`;

export function leavesPlacement({ before, after }, dest, scope) {
  const belongs = location => location.home === scope || scope === dest && location.alias;
  return belongs(before) && !belongs(after);
}

export class FolderSelection {
  constructor(outline) {
    this.outline = outline;
    this.doc = outline.doc;
    this.mac = onMac(this.doc.defaultView.navigator);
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
    this.retry = this.button('Check change', () => this.submit(this.pending));
    this.retry.hidden = true;
    this.notice = this.doc.createElement('p');
    this.notice.hidden = true;
    this.notice.setAttribute('role', 'status');
    this.bar.append(this.summary, this.actions, this.retry, this.notice);
    const ResizeObserver = this.doc.defaultView.ResizeObserver;
    if (ResizeObserver) new ResizeObserver(([entry]) => {
      const height = entry.borderBoxSize?.[0]?.blockSize ?? entry.contentRect.height;
      this.bar.closest('.rail')?.style.setProperty('--folder-selection-height', `${height}px`);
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
  }

  bind(handles) {
    const { instance_id, actor, authority } = handles.bootstrap;
    const identity = authority ? JSON.stringify([instance_id, actor, authority.authority_id, authority.authority_epoch]) : null;
    if (this.identity !== identity) {
      this.pending?.complete?.(null);
      this.identity = identity;
      this.pending = this.completed = this.undoNotice = null;
      this.busy = false;
      this.clear();
    }
    if (!identity) return;
    if (!this.bar.isConnected) (this.outline.host.closest('.rail') ?? this.outline.host).append(this.bar);
    this.paint();
    this.presentUndo();
    if (this.completed) {
      const { action, answer, handles: sentFrom } = this.completed;
      this.completed = null;
      void this.finish(action, answer, handles === sentFrom);
    } else if (this.pending) {
      this.say(this.busy ? 'Checking the folder change…' : 'The folder change is unconfirmed. Check the same change.');
    }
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

  rows(outcome) {
    return [...outcome.topics.querySelectorAll(rowSelector)].filter(link =>
      link.getClientRects().length && hasPlacement(this.outline.loadedTopic(link)));
  }

  selectForDrag(outcome, item, link) {
    if (!this.admits(this.outline.handles) || this.pending || this.busy || !hasPlacement(item)) return null;
    if (this.outcome !== outcome || !this.ids.has(item.id)) {
      this.clear();
      this.outcome = outcome;
      this.ids.add(item.id);
      this.anchor = { outcome, link };
      this.paint();
    }
    return { outcome, ids: [...this.ids] };
  }

  click(outcome, item, link, event) {
    if (event.button !== 0 || event.altKey || !this.outline.handles || !this.identity) return false;
    const toggle = this.mac ? event.metaKey : event.ctrlKey;
    const range = event.shiftKey;
    if (!toggle && !range && !this.ids.size) {
      this.anchor = { outcome, link };
      return false;
    }
    event.preventDefault();
    if (this.busy || this.pending) return toggle || range;
    if (!toggle && !range) { this.clear(); return true; }
    if (!hasPlacement(item)) return true;
    if (this.outcome !== outcome) this.clear();
    this.outcome = outcome;
    const max = this.outline.bootstrap.limits?.folder_topic_ids;
    if (!Number.isSafeInteger(max)) return true;
    const selected = new Set(this.ids);
    const current = selected.size ? null : this.outline.currentTopicIn(outcome.id);
    if (range) {
      const rows = this.rows(outcome), target = rows.indexOf(link);
      const opened = rows.filter(row => row.dataset.topicId === current?.id);
      const anchor = opened.find(row => !row.hasAttribute('data-folder-alias')) ?? opened[0] ??
        (this.anchor?.outcome === outcome ? this.anchor.link : null);
      const from = rows.indexOf(anchor), first = from < 0 ? target : from;
      if (!toggle) selected.clear();
      for (const row of rows.slice(Math.min(first, target), Math.max(first, target) + 1)) selected.add(row.dataset.topicId);
      this.anchor = { outcome, link: from < 0 ? link : anchor };
    } else {
      if (current?.kind === 'topic' && !current.build && current.id !== item.id) selected.add(current.id);
      if (selected.has(item.id)) selected.delete(item.id);
      else selected.add(item.id);
      this.anchor = { outcome, link };
    }
    this.ids = selected.size <= max ? selected : this.ids;
    this.paint();
    if (selected.size > max) this.say(`Select up to ${max} topics.`);
    else this.say('');
    return true;
  }

  say(words) {
    this.notice.textContent = words;
    this.notice.hidden = !words;
    if (words) this.outline.tree.say(words);
  }

  paint() {
    for (const row of this.marked) row.removeAttribute('aria-selected');
    this.marked.clear();
    if (this.ids.size && this.outcome) {
      for (const row of this.outcome.topics.querySelectorAll(rowSelector)) {
        if (!this.ids.has(row.dataset.topicId)) continue;
        row.setAttribute('aria-selected', 'true');
        this.marked.add(row);
      }
    }
    this.bar.hidden = !this.ids.size && !this.pending && !this.inlineRename;
    this.count.textContent = `${this.ids.size} selected`;
    this.summary.hidden = this.actions.hidden = !this.ids.size;
    const blocked = this.busy || Boolean(this.pending);
    this.move.disabled = this.alias.disabled = this.create.disabled = this.clearButton.disabled = blocked;
    this.alias.disabled ||= !this.outcome?.folders.rows.size;
    this.retry.hidden = !this.pending || this.busy;
  }

  clear(focus = false) {
    this.ids.clear();
    this.outcome = null;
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
  }

  pick(mode) {
    const outcome = this.outcome, dialog = this.doc.createElement('dialog');
    dialog.className = 'ol-folder-picker';
    const title = mode === 'move' ? 'Move to' : 'Alias in';
    dialog.setAttribute('aria-label', title);
    const form = this.doc.createElement('form');
    const label = this.doc.createElement('label'), select = this.doc.createElement('select');
    label.append(title, select);
    const names = new Map();
    if (mode === 'move') select.add(new Option('Top level', ''));
    for (const { folder } of outcome.folders.rows.values()) {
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

  place(mode, dest, name, selection = null) {
    const handles = this.outline.handles, outcome = selection?.outcome ?? this.outcome;
    const topic_ids = selection?.ids ?? [...this.ids];
    if (!outcome || !topic_ids.length || this.busy || this.pending || !this.admits(handles)) return;
    const envelope = this.envelope(handles, mode === 'create' ? 'folder.create' : 'folder.place',
      { workspace_id: outcome.id }, mode === 'create' ? { name: 'New folder', topic_ids } : { mode, dest, topic_ids });
    void this.submit({ outcome, envelope, mode, name });
  }

  admits(handles) {
    return handles?.bootstrap.authority && !this.outline.sessionFenced() &&
      handles.readable?.() !== false && handles.topicReadAllowed?.() !== false;
  }

  async receipt(handles, envelope, checking) {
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
      if (checking && answer?.instance_id === envelope.instance_id && answer.operation_id === envelope.operation_id &&
          answer.recorded === false && answer.status === 'unknown' && this.outline.handles === handles &&
          this.admits(handles)) return this.receipt(handles, envelope, false);
    } catch {
      // Keep the original operation available to check from the bar.
    }
    return null;
  }

  async submit(action) {
    const handles = this.outline.handles;
    if (!action || this.busy || !this.admits(handles) || this.pending && this.pending !== action) {
      if (this.pending !== action) action?.complete?.(null);
      return;
    }
    const checking = this.pending === action;
    this.pending = action;
    this.busy = true;
    this.paint();
    this.say(checking ? 'Checking the folder change…' : 'Saving…');
    const answer = await this.receipt(handles, action.envelope, checking);
    if (this.pending !== action) return;
    this.busy = false;
    this.pending = answer ? null : action;
    if (answer && action.complete) {
      this.paint();
      this.say('');
      action.complete(answer);
      return;
    }
    if (!this.outline.handles) {
      if (answer) this.completed = { action, answer, handles };
      return;
    }
    this.paint();
    if (!answer) { this.say('The folder change is unconfirmed. Check the same change.'); return; }
    await this.finish(action, answer, this.outline.handles === handles);
  }

  confirmOrder(envelope, identity) {
    if (this.identity !== identity) return null;
    return new Promise(complete => { void this.submit({ envelope, complete }); });
  }

  async finish({ outcome, mode, name }, answer, sameRun) {
    const handles = this.outline.handles;
    if (!this.admits(handles)) return;
    if (answer.status !== 'committed') {
      const words = answer.error?.message || 'The folder change was refused.';
      if (this.bar.hidden) showDossierUndo(this.doc, words, null, undefined, 'Undo', { duration: UNDO_MS });
      else this.say(words);
      return;
    }
    const result = answer.result;
    const focused = this.doc.activeElement;
    const row = focused?.closest(rowSelector);
    if (outcome.topics.contains(row)) {
      const scope = row.closest('.ol-folder')?.dataset.folderId ?? null;
      const change = result.changes?.find(each => each.topic_id === row.dataset.topicId);
      if (change && leavesPlacement(change, result.dest, scope)) {
        // This row is leaving its list. Move keyboard focus before the list
        // rereads so its focus retention cannot keep the old placement.
        const home = outcome.folders.rows.get(change.after.home);
        const next = home?.button.getClientRects().length ? home.button : outcome.name;
        next.focus({ preventScroll: true });
      }
    }
    if (mode === 'undo') {
      this.outline.tree.say('Restored the original topic placements.');
      await this.outline.reloadTopicPlacements(outcome, result);
      return;
    }
    this.clear();
    if (sameRun && (focused === this.doc.body || this.bar.contains(focused))) outcome.name.focus({ preventScroll: true });
    const count = result.changes?.length ?? 0;
    if (!count) { this.outline.tree.say('The topics are already there.'); return; }
    const change = { outcome, operationId: result.undo?.operation_id, folder: result.folder };
    const words = mode === 'create' ? `Made folder “${result.folder.name}” with ${topicWords(count)}`
      : mode === 'move' ? `Moved ${topicWords(count)} to ${name}` : `Aliased ${topicWords(count)} in ${name}`;
    this.offerUndo(words, () => this.undo(change));
    await this.outline.reloadTopicPlacements(outcome, result);
    if (mode === 'create' && sameRun && !change.undone && handles === this.outline.handles) {
      this.startRename({ handles, ...change });
    }
  }

  offerUndo(words, undo, { preserveFocus } = {}) {
    this.undoNotice = { words, undo, preserveFocus, expires: Date.now() + UNDO_MS };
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
      if (notice.undo() === false) this.presentUndo();
      else this.undoNotice = null;
    },
      undefined, 'Undo', { duration, preserveFocus: notice.preserveFocus });
  }

  undo(change) {
    const { outcome, operationId } = change;
    const handles = this.outline.handles;
    if (!operationId || this.pending || !this.admits(handles)) return false;
    change.undone = true;
    this.cancelRename?.();
    const envelope = this.envelope(handles, 'folder.place_undo',
      { workspace_id: outcome.id, operation_id: operationId }, {});
    void this.submit({ outcome, envelope, mode: 'undo' });
  }

  startRename({ handles, outcome, folder }) {
    const row = outcome.folders.rows.get(folder.id);
    const button = row?.button.getClientRects().length ? row.button : null;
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
      if (form.contains(this.doc.activeElement)) (button ?? outcome.name).focus({ preventScroll: true });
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
      if (answer?.status === 'committed') { close(); await this.outline.reloadTopicPlacements(outcome); return; }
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
