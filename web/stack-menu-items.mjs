// One descriptor list for a loaded stack and a dossier read from the rail.
// Unknown arrangement is offered; its actual owner checks again after a choice.
export const STARRED_FOLD_REASON = 'Starred messages stay in view; unstar it to fold.';
export const CLOSE_IN_DOCK = 'Close · stays in Dossiers';
export const PUT_AWAY = 'Put away';
export const ARCHIVE_KEYS = '⌃⌘→';
export const FILE_TO_WIKI_KEYS = '⌥K';
export const COVER_REQUEST_KEY = 'cover-refresh';
export function dossierCloseMenuLabel(putAway = false) {
  return (putAway ? PUT_AWAY : 'Close') + ' · or swipe right';
}
export const ARCHIVE_DOSSIER = 'Archive dossier';
export function bringBackLabel(count) {
  return Number.isSafeInteger(count) && count > 0
    ? `Bring back: ${count} ${count === 1 ? 'message' : 'messages'}`
    : 'Bring back dossier';
}
export function markDoneMenuItem(act) {
  return { key: 'mark-done', label: 'Mark done', glyph: 'seat-done', keys: '⇧⌘→', showLabel: true, act };
}
export function dossierReplyMenuItem(act) {
  return { key: 'reply', label: 'Reply', glyph: 'reply', act };
}
export function stackMenuItems(s, act) {
  const choice = (key, label, glyph, args = [], extra = {}) => ({ key, label, glyph, ...extra, act: () => act(key, ...args) });
  const items = [choice('star', s.starred ? 'Unstar' : 'Star for me', s.starred ? 'starred' : 'star', [!s.starred])];
  const split = () => choice('split', 'Split back out', 'split');
  const fold = () => s.folded ? choice('fold', 'Unfold', 'unfold', [false]) :
    choice('fold', s.starred ? `Fold — ${STARRED_FOLD_REASON}` : 'Fold', 'fold', [true], { disabled: Boolean(s.starred && !s.foldFeedback) });
  if (s.reader || s.messageOnly) {
    if (s.reader) items.push(fold());
    else if (s.joined) items.push(split());
    return { first: items, last: [] };
  }
  if (s.cover) items.push({ ...s.cover, key: COVER_REQUEST_KEY });
  if (s.head) items.push(choice('rename', 'Rename', 'pencil'));
  if (s.head && s.view) {
    for (const view of ['cards', 'chat']) {
      const checked = s.view === view;
      items.push({ key: 'dossier-view-' + view, label: view === 'cards' ? 'Cards' : 'Chat',
        glyph: 'all', dossierView: view, checked, act: () => {
          if (!checked) return act('dossier-view', view);
        } });
    }
  }
  const closes = !s.below && Boolean(s.keepOnArchive) && !s.keepDossier;
  const canMarkDone = s.position && !s.trashed && !(s.below && s.asideDone);
  if (canMarkDone) items.push(markDoneMenuItem(() => act('mark-done')));
  if (s.position) items.push(choice('aside', s.below ? bringBackLabel(s.asideCount) : closes ? dossierCloseMenuLabel() : ARCHIVE_DOSSIER,
    s.below ? 'back' : closes ? 'close' : 'archive', [!s.below],
    { keys: !s.below && !s.dockShortcuts ? '⌘→' : '', showLabel: closes || Boolean(canMarkDone && !s.below),
      ...(s.bringBackCountCurrent && { bringBackCountCurrent: s.bringBackCountCurrent }) }));
  if (s.keepDossier) items.push(choice('keep-dossier', dossierCloseMenuLabel(), 'close', [], { keys: s.dockShortcuts ? '⌘→' : '', showLabel: s.phone }));
  if (s.trash) items.push(choice('trash', 'Move to Trash', 'trash', [], { keys: '⌘⌫' }));
  if (!s.single) items.push(fold());
  if (!s.found) return { first: items, last: [] };
  if (!s.single && s.head && s.hasReplies) {
    const close = s.centerDossier ? 'Fold dossier' : s.hasRecord ? 'Close dossier' : 'Show latest and unread replies';
    items.push(choice('level', s.open ? close : 'Show all messages', s.open ? 'latest' : 'all', [s.open ? 'folded' : 'open']));
  }
  if (s.joined) items.push(split());
  if (s.splitSources) items.push(choice('split-sources', 'Split back out…', 'split'));
  if (s.single) return { first: items, last: [] };
  const moves = [...(s.dockMoves ? [] : [
    choice('move-up', 'Move its stack up', 'up', ['up'], { keys: '⌘↑' }),
    choice('move-down', 'Move its stack down', 'down', ['down'], { keys: '⌘↓' }),
  ]),
    ...(s.hasReplies && s.foldable ? [choice('fold-stack', 'Fold its stack', 'chevron', ['fold'])] : []),
    ...(s.hasReplies && s.openable ? [choice('open-stack', 'Open its stack', 'chevdown', ['open'], { keys: '→' })] : []),
    choice('join-up', 'Join the stack above…', 'joinup', ['up'], { keys: '⇧⌘↑' }),
    choice('join-down', 'Join the stack below…', 'joindown', ['down'], { keys: '⇧⌘↓' }),
    ...(s.placed ? [choice('reset', 'Reset position', 'unpin')] : []),
    ...(s.undo ? [choice('undo', 'Undo', 'undo', [], { keys: '⌘Z' })] : [])];
  return { first: items, last: s.phone ? [choice('moves', 'Move or join…', 'move', [moves], { submenu: true })] : moves };
}
