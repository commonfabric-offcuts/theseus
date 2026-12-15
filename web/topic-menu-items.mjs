import { managesTopic } from './topic-state.mjs';

// Both doors use these descriptors; command and UI owners are supplied by the page.
export function topicMenuItems(topic, { actor, act, includeUnavailable = false, readingMode = false }) {
  if (!topic || topic.kind === 'conversation') return [];
  const item = (key, label, glyph) => ({ key, label, glyph, act: () => act(key) });
  const manages = managesTopic(topic, actor);
  return [
    ...(includeUnavailable || topic.reader_may_say ? [item('state', topic.state === 'done' ? 'Back to Active' : 'Mark Done', topic.state === 'done' ? 'back' : 'kept')] : []),
    ...(includeUnavailable || manages ? [item('archive', topic.archived ? 'Bring back' : 'Archive', topic.archived ? 'back' : 'archive')] : []),
    item('read', 'Mark all read', 'read'),
    ...(includeUnavailable || manages ? [item('rename', 'Rename', 'pencil')] : []),
    ...(readingMode && !topic.archived && (includeUnavailable || manages)
      ? [item('wiki-reading', 'Wiki reading mode…', 'topic')] : []),
    item('settings', 'Topic settings…', 'topic'), item('copy', 'Copy Link', 'link'),
    item('up', 'Move up', 'up'), item('down', 'Move down', 'down'),
  ];
}
