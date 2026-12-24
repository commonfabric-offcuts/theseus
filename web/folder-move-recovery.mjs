import { dossierUndoNotice, shortNoticeTitle, showDossierUndo } from './dossier-undo-notice.mjs';
import { mountToast } from './toast-tray.mjs';
import { glyph } from './glyphs.mjs';

export const isMove = action => action?.mode === 'move' || action?.mode === 'move-folder';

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
  }

  actions() {
    return Array.from(this.entries.values(), entry => entry.action);
  }

  add(action) {
    const id = action.envelope.operation_id, workspace = action.outcome.id;
    const keys = [...new Set(sources(action))], locks = this.locked.get(workspace) ?? new Map();
    if (this.entries.has(id) || !keys.length || keys.some(key => locks.has(key))) return;
    const entry = { action, keys, handles: this.selection.outline.handles, controller: new AbortController() };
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
    entry.toast?.dismiss();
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
    if (!locks) return;
    const outcome = this.selection.outline.outcomes.get(workspace);
    if (!outcome) return;
    for (const key of keys ?? locks.keys()) {
      const rows = locks.get(key);
      if (key.startsWith('folder:')) {
        this.mark(rows, outcome.folders.rows.get(key.slice(7))?.button);
      } else if (rail) {
        this.mark(rows, rail.links.get(key.slice(6)));
      } else {
        for (const row of outcome.topics.querySelectorAll('a.nav-item[data-topic-id="' + CSS.escape(key.slice(6)) + '"]'))
          this.mark(rows, row);
      }
    }
  }

  unmark(row) {
    row.removeAttribute('data-move-pending');
    row.removeAttribute('aria-busy');
    row.removeAttribute('aria-disabled');
    row.querySelector('.ol-move-clock')?.remove();
  }

  mark(rows, row) {
    if (!row) return;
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

  start(action) {
    // Freeze the same JSON that Api.command sends, including placement anchors.
    const entry = this.add({ ...action, envelope: JSON.parse(JSON.stringify(action.envelope)) });
    if (!entry) return;
    const selection = this.selection;
    if (!selection.keep() && selection.surface) {
      this.remove(entry);
      showDossierUndo(selection.doc, 'This tab could not keep the folder change. Try again.');
      return;
    }
    if (selection.outcome === action.outcome && entry.keys.some(key => key.startsWith('folder:')
      ? selection.folderIds.has(key.slice(7)) : selection.ids.has(key.slice(6)))) selection.clear();
    return this.run(entry, false);
  }

  offer(entry) {
    entry.manual = true;
    if (entry.toast) return;
    const { doc } = this.selection;
    const destination = shortNoticeTitle(entry.action.name || 'top level');
    const notice = dossierUndoNotice(doc, "Move to " + destination + " didn't go through", () => this.run(entry, true), 'Try again');
    notice.classList.add('folder-move-retry');
    entry.button = notice.querySelector('button');
    entry.button.disabled = Boolean(entry.running);
    entry.toast = mountToast(doc, notice, { host: doc.body, tone: 'trouble', persistent: true,
      removed: () => { entry.toast = entry.button = null; },
    });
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
    if (!selection.admits(selection.outline.handles)) return;
    this.remove(entry);
    selection.keep();
    const sameRun = !action.restored && entry.handles === selection.outline.handles;
    return selection.finish({ ...action, recovered }, answer, sameRun);
  }
}
