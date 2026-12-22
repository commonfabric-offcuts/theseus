import { organises } from './topic-state.mjs';

// The outcome title and siderail ask this one list for their menu.
export function outcomeMenuItems(workspace, { actor, act, dimmed = null, following, reorder = true }) {
  if (!workspace) return [];
  const unfollowed = following?.has(workspace.id), revision = following?.revision;
  const choice = (key, label, glyph, extra = {}) => ({ key, label, glyph, ...extra, act: () => act(key, revision) });
  const ended = Boolean(workspace.end), owner = workspace.owner_id === actor;
  return [
    ...(!ended ? [choice('new-topic', 'New topic', 'topic'), choice('new-folder', 'New folder', 'folder-plus')] : []),
    ...(organises(workspace, actor) ? [choice('rename', 'Rename…', 'pencil')] : []),
    ...(typeof dimmed === 'boolean' ? [choice('dim', dimmed ? 'Undim' : 'Dim', 'all')] : []),
    ...(unfollowed === true ? [choice('follow', 'Follow', 'undo'),
      choice('stand-in', 'Change who gets questions…', 'agents')] :
      unfollowed === false ? [choice('unfollow', 'Unfollow…', 'unwatched')] : []),
    choice('copy', 'Copy Link', 'link'),
    ...(reorder && !workspace.provisional && !ended ? [choice('up', 'Move up', 'up', { keys: '⌘↑' }), choice('down', 'Move down', 'down', { keys: '⌘↓' })] : []),
    ...(owner ? ended ? [choice('open', 'Bring back', 'back')] : [choice('completed', 'Complete…', 'kept'), choice('archived', 'Archive…', 'archive')] : []),
    ...(owner ? [choice('onboarding', 'Onboarding prompt…', 'quote')] : []),
  ];
}
