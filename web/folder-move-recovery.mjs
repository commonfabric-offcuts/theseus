import { dossierUndoNotice, shortNoticeTitle, showDossierUndo } from './dossier-undo-notice.mjs';
import { mountToast } from './toast-tray.mjs';
import { folderChangeFeedback, folderChangeReason } from './folder-change-feedback.mjs';
import { glyph } from './glyphs.mjs';
import { book, levelScope } from './outline-order.mjs';

export const isMove = action => action?.mode === 'move' || action?.mode === 'move-folder';

// Moving a row to another parent does not have to change the personal
// order. Check membership separately, including an unordered level at 0.
export function dropProblem(outcome, { kind, args }) {
  const dest = kind === 'folder.move' ? args.parent_id : args.dest;
  const rows = outcome.folders.rows;
  if (dest && !rows.has(dest)) return 'removed';
  const anchor = args.before ?? args.after;
  if (!anchor && !args.before_id) return null;
  const sibling = args.before_id ?? (anchor?.startsWith('folder:') ? anchor.slice(7) : null);
  if (sibling) return rows.get(sibling)?.folder.parent_id === dest ? null : 'position';
  const rail = dest ? rows.get(dest).rail : outcome.rail;
  return rail?.links && !rail.links.has(anchor.slice(6)) ? 'position' : null;
}

function sources({ mode, envelope: { args, target } }) {
  if (mode === 'move-folder') return typeof target.folder_id === 'string' ? ['folder:' + target.folder_id] : [];
  if (args?.mode !== 'move' || !Array.isArray(args.topic_ids) ||
      (args.folder_ids !== undefined && !Array.isArray(args.folder_ids))) return [];
  const folders = args.folder_ids ?? [];
  if (![...args.topic_ids, ...folders].every(id => typeof id === 'string' && id)) return [];
  return [...args.topic_ids.map(id => 'topic:' + id), ...folders.map(id => 'folder:' + id)];
}

// A move owns its source rows and its retry. It never takes the shared command
// slot used by the selection bar, even while waiting for a receipt.
export class FolderMoveRecovery {
  constructor(selection) {
    this.selection = selection;
    this.entries = new Map();
    this.locked = new Map();
    this.refused = new Set();
  }

  bind(handles) {
    this.unlisten?.();
    this.unlisten = handles?.live?.listen(event => {
      if (event.state === 'live') this.resume(true);
    });
    // Topic navigation can replace the tray while retaining this outline.
    for (const entry of this.entries.values()) {
      if (entry.manual && !entry.answer) {
        entry.toast?.move(this.selection.doc.body);
        this.offer(entry);
      }
    }
    this.resume();
  }

  reset() {
    this.unlisten?.();
    for (const entry of this.entries.values()) this.remove(entry);
    for (const entry of this.refused) this.clearFeedback(entry);
  }

  actions() {
    return Array.from(this.entries.values(), entry => entry.action);
  }

  add(action) {
    const id = action.envelope.operation_id, workspace = action.outcome.id;
    const keys = [...new Set(sources(action))], locks = this.locked.get(workspace) ?? new Map();
    if (this.entries.has(id) || !keys.length || keys.some(key => locks.has(key))) return;
    const entry = { action, keys, handles: this.selection.outline.handles, controller: new AbortController() };
    for (const prior of this.refused) {
      if (prior.action.outcome.id === workspace && prior.keys.some(key => keys.includes(key))) this.clearFeedback(prior);
    }
    this.entries.set(id, entry);
    for (const key of keys) locks.set(key, new Set());
    this.locked.set(workspace, locks);
    this.paint(workspace, null, keys);
    return entry;
  }

  remove(entry) {
    const { action, keys } = entry, workspace = action.outcome.id;
    this.entries.delete(action.envelope.operation_id);
    clearTimeout(entry.timer);
    entry.controller.abort();
    this.clearFeedback(entry);
    const locks = this.locked.get(workspace);
    for (const key of keys) {
      for (const row of locks.get(key)) this.unmark(row);
      locks.delete(key);
    }
    if (!locks.size) this.locked.delete(workspace);
  }

  // On a rail repaint, look up only the pending sources in that rail's link
  // map. The initial lock includes every visible occurrence (including aliases).
  paint(workspace, rail, keys) {
    const locks = this.locked.get(workspace);
    for (const key of keys ?? locks?.keys() ?? []) {
      for (const row of this.rows(workspace, key, rail)) this.mark(locks.get(key), row);
    }
    for (const entry of [...this.entries.values(), ...this.refused]) {
      if (entry.action.outcome.id === workspace && (entry.manual || entry.answer?.error)) this.feedback(entry);
    }
  }

  rows(workspace, key, rail) {
    const outcome = this.selection.outline.outcomes.get(workspace);
    if (!outcome) return [];
    if (key.startsWith('folder:')) {
      const row = outcome.folders.rows.get(key.slice(7))?.button;
      return row ? [row] : [];
    }
    if (rail) {
      const row = rail.links.get(key.slice(6));
      return row ? [row] : [];
    }
    return [...outcome.topics.querySelectorAll('a.nav-item[data-topic-id="' + CSS.escape(key.slice(6)) + '"]')];
  }

  unmark(row) {
    row.removeAttribute('data-move-pending');
    row.removeAttribute('aria-busy');
    row.removeAttribute('aria-disabled');
    row.querySelector('.ol-move-clock')?.remove();
  }

  mark(rows, row) {
    if (!rows.has(row)) {
      for (const previous of rows) if (!previous.isConnected) {
        this.unmark(previous);
        rows.delete(previous);
      }
      rows.add(row);
      row.setAttribute('data-move-pending', '');
      row.setAttribute('aria-busy', 'true');
      row.setAttribute('aria-disabled', 'true');
    }
    if (!row.querySelector('.ol-move-clock')) {
      const clock = glyph('clock', row.ownerDocument, 14);
      clock.classList.add('ol-move-clock');
      row.querySelector('.topic-rail-title,.ol-folder-title')?.before(clock);
    }
  }

  pending(row, workspace) {
    // Outcome cards share the topic lock but do not have the rail's marker.
    return row?.hasAttribute?.('data-move-pending') ||
      Boolean(row?.dataset?.topicId && this.locked.get(workspace)?.has('topic:' + row.dataset.topicId));
  }

  attention(row, workspace) {
    if (!this.pending(row, workspace)) return false;
    this.selection.outline.tree.say('Waiting for this move to finish.');
    row.animate?.([{ opacity: 1, backgroundColor: 'var(--row-hover)' }, {}], 650);
    return true;
  }

  restore(action) {
    if (isMove(action)) {
      const entry = this.add(action);
      if (entry) this.offer(entry);
    }
  }

  restoreRefusal(action, answer) {
    const entry = { action, answer, keys: sources(action) };
    this.refused.add(entry);
    this.feedback(entry);
  }

  start(action) {
    // Freeze the same JSON that Api.command sends, including placement anchors.
    const entry = this.add({ ...action, envelope: JSON.parse(JSON.stringify(action.envelope)) });
    if (!entry) return;
    const selection = this.selection;
    // A different move of the same sources also replaces a sign-out
    // refusal, including one whose rail has not been painted yet.
    for (const [id, { action: prior }] of selection.sessionRetries ?? []) {
      if (isMove(prior) && prior.outcome.id === action.outcome.id &&
          sources(prior).some(key => entry.keys.includes(key))) selection.sessionRetries.delete(id);
    }
    if (!selection.keep() && selection.surface) {
      this.remove(entry);
      showDossierUndo(selection.doc, 'This tab could not keep the folder change. Try again.');
      return;
    }
    entry.keepSelection = selection.outline.handles?.api.peopleChecking;
    if (!entry.keepSelection) this.clearSelectedSources(action, entry.keys);
    return this.run(entry, false);
  }

  clearSelectedSources(action, keys) {
    const { selection } = this;
    if (selection.outcome !== action.outcome) return;
    let changed = false;
    for (const key of keys) {
      const folders = key.startsWith('folder:');
      const selected = folders ? selection.folderIds : selection.ids;
      changed = selected.delete(key.slice(folders ? 7 : 6)) || changed;
    }
    if (changed) {
      if (selection.size) selection.paint();
      else selection.clear();
    }
  }

  clearFeedback(entry) {
    this.refused.delete(entry);
    for (const view of entry.feedback?.values() ?? []) view.line.remove();
    entry.feedback?.clear();
    entry.toast?.dismiss();
  }

  offer(entry) {
    entry.manual = true;
    this.feedback(entry);
  }

  feedback(entry) {
    const { doc, outline } = this.selection;
    const { action, answer, keys } = entry;
    const workspace = action.outcome.id;
    const outcome = outline.outcomes.get(workspace);
    const retry = () => answer ? this.retry(entry) : this.run(entry, true);
    const reason = entry.reposition || answer && folderChangeReason(answer);
    const words = name => answer ? `Couldn’t move “${name}”. ${reason}` : `Move of “${name}” is unconfirmed.`;
    const feedback = entry.feedback ??= new Map();
    for (const [row, view] of feedback) {
      if (!row.isConnected) { view.line.remove(); feedback.delete(row); }
    }
    for (const key of keys) {
      for (const row of this.rows(workspace, key)) {
        if (!row.isConnected) continue;
        let view = feedback.get(row);
        if (!view) {
          const name = row.querySelector('.topic-rail-title,.ol-folder-title')?.textContent?.trim() || action.name || 'selection';
          view = folderChangeFeedback(doc, retry);
          if (answer?.confirmedSignOut && action.restored) view.button.setAttribute('data-folder-session-retry', '');
          feedback.set(row, view);
          if (entry.reposition) view.wait(words(name));
          else view.show(words(name), !answer);
        }
        // A topic's dossier, notebook and picture containers are part of
        // its row. Their owner keeps them adjacent to the link on repaint.
        let end = row;
        while (row.dataset.topicId && end.nextElementSibling?.dataset.parentTopicId === row.dataset.topicId)
          end = end.nextElementSibling;
        if (end.nextElementSibling !== view.line) end.after(view.line);
        view.button.disabled = Boolean(entry.running);
      }
    }
    if (feedback.size) { entry.toast?.dismiss(); return; }
    if (entry.reposition) return;
    if (entry.toast) return;
    const name = outcome?.folders.rows.get(action.envelope.target.folder_id)?.folder.name;
    const notice = dossierUndoNotice(doc, words(shortNoticeTitle(name || action.name || 'selection')), retry,
      answer ? 'Try again' : 'Check folder change');
    notice.classList.add('folder-move-retry');
    entry.button = notice.querySelector('button');
    entry.button.disabled = Boolean(entry.running);
    entry.toast = mountToast(doc, notice, { host: doc.body, tone: 'trouble', persistent: true,
      removed: () => { entry.toast = entry.button = null; },
    });
  }

  requestDrop(entry, problem) {
    const { selection } = this;
    const hadToast = Boolean(entry.toast);
    this.clearFeedback(entry);
    entry.reposition = problem === 'removed'
      ? `“${entry.action.name}” was removed. Drop the row somewhere else.`
      : 'The destination changed. Drop the row again to choose its position.';
    this.refused.add(entry);
    selection.sessionRetries?.delete(entry.action.envelope.operation_id);
    selection.keep();
    this.feedback(entry);
    if (hadToast) showDossierUndo(selection.doc, entry.reposition);
  }

  retry(entry) {
    const { selection } = this, { action } = entry;
    const handles = selection.outline.handles;
    if (!this.refused.has(entry) || entry.reposition || !selection.admits(handles)) return;
    const { kind, target, args, expected } = action.envelope;
    const outcome = selection.outline.outcomes.get(action.outcome.id);
    if (!outcome) return;
    const row = target.folder_id ? outcome.folders.rows.get(target.folder_id) : action.row;
    if (target.folder_id && !row) return;
    const problem = dropProblem(outcome, action.envelope);
    if (problem) return this.requestDrop(entry, problem);
    // Only a deliberate new operation can adopt a newer revision. A
    // receipt check and an automatic busy retry keep the original bytes.
    const next = { ...expected };
    const source = target.folder_id ?? args.folder_ids?.[0];
    if (next.folder_revision !== undefined && source) {
      const folder = outcome.folders.rows.get(source)?.folder;
      if (!folder) return;
      next.folder_revision = folder.revision;
    }
    if (next.order_revision !== undefined) {
      const scope = levelScope(outcome.id, args.dest ?? null);
      const order = book.entry(scope);
      if (book.isSaving(scope)) {
        selection.outline.tree.say('Wait for the current order to save, then try again.');
        return;
      }
      if (order.revision !== next.order_revision && (order.revision < next.order_revision ||
          !order.ids.includes(args.before ?? args.after))) {
        return this.requestDrop(entry);
      }
      next.order_revision = order.revision;
    }
    const envelope = selection.envelope(handles, kind, target, args, next);
    return this.start({ ...action, outcome, envelope, row, restored: false,
      retryOf: action.envelope.operation_id });
  }

  resume(reconnected = false) {
    for (const entry of this.entries.values()) {
      if (entry.answer) void this.finish(entry);
      else if (entry.waiting && (reconnected || !entry.timer)) void this.run(entry, true);
    }
  }

  async run(entry, checking) {
    const { selection } = this, { action } = entry, { envelope } = action;
    const handles = selection.outline.handles;
    const current = () => this.entries.get(envelope.operation_id) === entry;
    if (!current() || entry.running || entry.answer || !selection.admits(handles)) return;
    clearTimeout(entry.timer);
    entry.waiting = false;
    entry.running = true;
    for (const view of entry.feedback?.values() ?? []) view.button.disabled = true;
    if (entry.button) entry.button.disabled = true;
    const move = { current, signal: entry.controller.signal };
    const answer = await selection.receipt(handles, envelope, { checking, move });
    if (!current()) return;
    entry.running = false;
    if (entry.button) entry.button.disabled = false;
    if (!answer && !checking) {
      entry.waiting = true;
      entry.timer = setTimeout(() => {
        entry.timer = null;
        void this.run(entry, true);
      }, 1200);
      return;
    }
    if (!answer) return this.offer(entry);
    entry.answer = answer;
    entry.recovered = checking;
    return this.finish(entry);
  }

  finish(entry) {
    // A receipt can arrive after begin() detached the old page. Keep each
    // result until bind/resume admits the same identity. An identity change
    // resets all entries before the new page can consume them.
    const { selection } = this, { action, answer, recovered } = entry;
    const signedOut = selection.showSignedOut(entry.handles, answer);
    if (!selection.admits(selection.outline.handles) && !signedOut) return;
    this.remove(entry);
    if (answer.error) {
      this.refused.add(entry);
      if (signedOut) selection.rememberSessionRetry(action);
      else selection.keep();
      this.feedback(entry);
      return;
    }
    if (entry.keepSelection) this.clearSelectedSources(action, entry.keys);
    selection.keep();
    const sameRun = !action.restored && entry.handles === selection.outline.handles;
    return selection.finish({ ...action, recovered }, answer, sameRun);
  }
}
