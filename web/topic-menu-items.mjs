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
    ...(readingMode && !topic.archived ? [item('dossier-defaults', 'Dossier views…', 'all')] : []),
    ...(includeUnavailable || manages ? [item('rename', 'Rename', 'pencil')] : []),
    ...(readingMode && !topic.archived && (includeUnavailable || manages)
      ? [item('wiki-reading', 'Wiki reading mode…', 'topic')] : []),
    item('settings', 'Topic settings…', 'topic'), item('copy', 'Copy Link', 'link'),
    item('up', 'Move up', 'up'), item('down', 'Move down', 'down'),
  ];
}

export function topicBatchItems(entries, actor) {
  const choices = {
    done: { label: 'Mark done', glyph: 'kept', past: 'Marked done', field: 'state', value: 'done' },
    active: { label: 'Back to active', glyph: 'back', past: 'Restored to active', field: 'state', value: 'active' },
    archive: { label: 'Archive', glyph: 'archive', past: 'Archived', field: 'archived', value: true },
    unarchive: { label: 'Bring back', glyph: 'back', past: 'Brought back', field: 'archived', value: false },
    read: { label: 'Mark all read', glyph: 'read', past: 'Marked read', field: 'read' },
    dim: { label: 'Dim', glyph: 'all', past: 'Dimmed', field: 'dimmed', value: true },
    undim: { label: 'Undim', glyph: 'all', past: 'Undimmed', field: 'dimmed', value: false },
  };
  for (const [key, choice] of Object.entries(choices)) Object.assign(choice, { key, entries: [] });
  for (const entry of entries) {
    const { topic, dimmed, unread, pending, reading } = entry;
    if (topic.kind === 'conversation') continue;
    if (topic.reader_may_say) {
      const done = pending?.args.state ? pending.args.state === 'done' : topic.state !== 'done';
      choices[done ? 'done' : 'active'].entries.push(entry);
    }
    if (managesTopic(topic, actor)) {
      const archived = pending?.args.archived ?? !topic.archived;
      choices[archived ? 'archive' : 'unarchive'].entries.push(entry);
    }
    if (reading || unread !== 0) choices.read.entries.push(entry);
    if (typeof dimmed === 'boolean') choices[dimmed ? 'undim' : 'dim'].entries.push(entry);
  }
  return Object.values(choices).filter(choice => choice.entries.length);
}
