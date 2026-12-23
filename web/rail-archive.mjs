import { shortNoticeTitle } from './dossier-undo-notice.mjs';

const rows = 'a.nav-item[data-topic-id], button.ol-folder-name';
const folderId = row => row.closest('.ol-folder')?.dataset.folderId;
const nameOf = row => row.dataset.topicId ? ['topic', row.dataset.topicId, folderId(row)] : ['folder', folderId(row)];
const visible = row => row.getClientRects().length && !row.closest('[hidden],[inert]');
const archivedRow = (outline, row) => row.dataset.topicId &&
  (row.closest('[data-topic-group="archived"]') || outline.loadedTopic?.(row)?.archived === true);
const count = (n, noun) => n + ' ' + noun + (n === 1 ? '' : 's');

export function railDeleteTarget(outline, event) {
  const { doc, folderSelection: selection, list } = outline;
  if (!selection || outline.phone || event.key !== 'Backspace' || event.defaultPrevented ||
      event.isComposing || event.shiftKey || event.altKey ||
      (selection.mac ? !event.metaKey || event.ctrlKey : !event.ctrlKey || event.metaKey)) return;
  const target = event.target;
  if (target !== doc.activeElement || target.closest?.('input,textarea,select,[contenteditable],[role=menu],[inert]') ||
      selection.inlineRename || doc.querySelector('dialog:modal,.message-menu-list,[role=menu]:not([hidden])')) return;
  if (list.contains(target) && target.matches?.(rows) && !archivedRow(outline, target)) return target;
  if (selection.size && !selection.surface && selection.bar.contains(target)) {
    const link = selection.anchor?.link;
    return selection.marked.has(link) ? link : selection.marked.values().next().value;
  }
}

export function railFocus({ doc, tree }) {
  const focused = doc.activeElement;
  // An inactive tree remembers its last key even while focus is elsewhere.
  return { focused, focusKey: tree && tree.current === focused ? tree.currentKey : null };
}

// Folder rows are a bounded, parent-first projection. Only send the highest
// selected folders. A selected home below one is already part of its inverse.
export function railArchivePlan(outline, outcome, row, selected) {
  const selection = outline.folderSelection;
  const topicIds = new Set(selected ? selection.ids : row.dataset.topicId ? [row.dataset.topicId] : []);
  const folderIds = new Set(selected ? selection.folderIds : row.dataset.topicId ? [] : [folderId(row)]);
  const folders = [], covered = new Set();
  for (const { folder } of outcome.folders.rows.values()) {
    const inside = covered.has(folder.parent_id);
    if (!inside && folderIds.has(folder.id)) folders.push(folder);
    if (inside || folderIds.has(folder.id)) covered.add(folder.id);
  }
  const inTree = new Set();
  const visibleRows = [...outcome.topics.querySelectorAll(rows)].filter(link => visible(link) && !archivedRow(outline, link));
  for (const link of selection.marked) {
    const id = link.dataset.topicId;
    if (topicIds.has(id) && covered.has(outline.loadedTopic(link)?.home)) inTree.add(id);
  }
  const open = folders.length && outline.currentTopicIn?.(outcome.id);
  const home = outcome.folders.selectedHome;
  const checkOpen = open && !open.archived && (home?.id !== open.id || covered.has(home.home)) ? open.id : null;
  const index = visibleRows.indexOf(row);
  const next = [...visibleRows.slice(index + 1), ...visibleRows.slice(0, Math.max(index, 0)).reverse()]
    .filter(link => !topicIds.has(link.dataset.topicId) && !covered.has(folderId(link))).map(nameOf);
  const matches = () => !selected || selection.outcome === outcome && !selection.surface &&
    selection.size === topicIds.size + folderIds.size &&
    [...topicIds].every(id => selection.ids.has(id)) && [...folderIds].every(id => selection.folderIds.has(id));
  return {
    folders, checkOpen, ids: [...topicIds].filter(id => !inTree.has(id)), matches,
    anchor: nameOf(row), next, selected, focus: railFocus(outline),
    deleted: [], kept: 0, unavailable: 0, refused: 0, unknown: 0,
  };
}

export async function deleteRailFolders(plan, selection, outcome, handles, commands, active) {
  for (const folder of plan.folders) {
    if (!active()) break;
    const target = { workspace_id: outcome.id, folder_id: folder.id };
    const request = selection.envelope(handles, 'folder.delete', target, { archive_topics: true },
      { folder_revision: folder.revision });
    try {
      const { result, operation_id } = await commands.send(handles, request);
      if (result?.folder_id !== folder.id || result.workspace_id !== outcome.id || !operation_id ||
          result.undo?.operation_id !== operation_id || typeof result.folder_name !== 'string' || !result.folder_name ||
          !Number.isSafeInteger(result.folders_deleted) || result.folders_deleted < 1 ||
          ![result.topics_archived, result.topics_kept].every(n => Number.isSafeInteger(n) && n >= 0)) {
        ++plan.unknown;
        continue;
      }
      plan.deleted.push(result);
      plan.kept += result.topics_kept;
    } catch (error) {
      if (error.receipt?.status === 'rejected') ++plan.refused;
      else ++plan.unknown;
    }
  }
}

export async function restoreRailFolders(plan, selection, handles, commands, active) {
  const report = { restored: 0, refused: [], unknown: [] };
  for (const { workspace_id, folder_id, folder_name, undo } of [...plan.deleted].reverse()) {
    if (!active()) break;
    const request = selection.envelope(handles, 'folder.edit_undo', { workspace_id, operation_id: undo.operation_id }, {});
    try {
      const { result } = await commands.send(handles, request);
      if (result?.workspace_id === workspace_id && result.folder?.id === folder_id && result.undo_of === undo.operation_id) {
        ++report.restored;
      } else report.unknown.push(folder_name);
    } catch (error) {
      // Two deleted trees can share a placement. Restoring one advances its
      // revision. Name the refused tree without trying to undo past the fence.
      (error.receipt?.status === 'rejected' ? report.refused : report.unknown).push(folder_name);
    }
  }
  return report;
}

export function railRestoreWords(restored, total, folders) {
  if (restored === total) return 'Restored.';
  const words = [`Restored ${restored} of ${count(total, 'change')}.`];
  const names = list => list.slice(0, 2).map(name => '“' + shortNoticeTitle(name) + '”').join(', ') +
    (list.length > 2 ? ` and ${list.length - 2} more` : '');
  if (folders?.refused.length) words.push(`Couldn’t restore ${names(folders.refused)}.`);
  if (folders?.unknown.length) words.push(`Couldn’t confirm Undo for ${names(folders.unknown)}.`);
  return words.join(' ');
}

export function railArchiveWords(plan, archiveUndo, failed, unconfirmed) {
  const archived = plan.deleted.reduce((n, item) => n + item.topics_archived, archiveUndo.length);
  const deleted = plan.deleted.reduce((n, item) => n + item.folders_deleted, 0);
  const words = [];
  if (plan.folders.length === 1 && !plan.ids.length && plan.deleted.length) {
    words.push('Deleted “' + shortNoticeTitle(plan.deleted[0].folder_name) + '”', 'archived ' + count(archived, 'topic'));
  } else if (!plan.folders.length && plan.ids.length === 1 && archiveUndo.length) {
    words.push('Archived “' + shortNoticeTitle(archiveUndo[0].topic.title) + '”');
  } else if (deleted || archived) {
    words.push('Archived ' + count(archived, 'topic') + (deleted ? ', deleted ' + count(deleted, 'folder') : ''));
  }
  if (plan.kept) words.push(plan.kept + ' kept');
  if (plan.unavailable) words.push(plan.unavailable + ' could not be checked');
  const refused = plan.refused + failed - unconfirmed;
  if (refused) words.push(refused + ' failed');
  if (plan.unknown + unconfirmed) words.push((plan.unknown + unconfirmed) + ' unconfirmed');
  return words.join(' · ') || 'Nothing needed to change.';
}

export async function refreshRailArchive(outline, handles, outcome, plan, undoFocus = null) {
  const current = outline.outcomes.get(outcome.id);
  if (!current) return;
  const { doc } = outline;
  const before = doc.activeElement;
  // KeyTree can focus the reading row while holding the key of the
  // removed row. A real move to another row changes that key.
  const { focused, focusKey: key } = undoFocus ?? plan.focus;
  const held = () => key != null && outline.tree.currentKey === key && outline.tree.current === doc.activeElement;
  const restore = before === focused || before === doc.body || held() ||
    (!undoFocus && outline.folderSelection.bar.contains(before));
  await outline.reloadTopicPlacements(current);
  const mayFocus = () => restore && handles === outline.handles && handles.readable?.() !== false &&
    outline.outcomes.get(outcome.id) === current && (doc.activeElement === before || doc.activeElement === doc.body || held());
  if (!mayFocus()) return;
  // The regular folder refresh is deferred. Wait for a restored topic's
  // own open branch before deciding whether its row is available again.
  const parent = undoFocus && current.folders.rows.get(plan.anchor[2]);
  if (parent && visible(parent.button) && !parent.body.hidden) {
    await parent.rail?.load(false, true);
    if (!mayFocus()) return;
  }
  const links = new Map();
  for (const link of current.topics.querySelectorAll(rows)) {
    if (visible(link)) links.set(JSON.stringify(nameOf(link)), link);
  }
  // A newly rendered data-href link has no native tab stop. Visit it
  // through KeyTree before focusing, even if its next redraw is pending.
  const { tree } = outline;
  for (const ref of undoFocus ? [plan.anchor] : plan.next) {
    const target = links.get(JSON.stringify(ref));
    if (target) return tree.go(tree.rowOf(target), { ring: true });
  }
  tree.go(tree.rowOf(current.name), { ring: true });
}
