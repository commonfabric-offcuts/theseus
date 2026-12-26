// Diagnostic labels only. Refresh keys can contain private IDs after the colon.
// Keep the wire vocabulary in sync with aim_next/request_trace.py.
const resources = new Set([
  'topic', 'acts', 'actors', 'topic_workspace', 'workspace_members', 'availability', 'starred',
  'dossier_move', 'open_dossiers', 'dossier_view', 'dossier_draft', 'topic_links', 'reader_writing',
  'memory', 'notebook', 'knowledge', 'knowledge_card', 'wiki_discussions', 'wiki_documents', 'wiki_photos',
  'whisper', 'reaction', 'question', 'withdrawal', 'removal', 'design', 'edit', 'edit_placement',
  'answered_in', 'yours', 'edit_session', 'discussion', 'wheelhouse',
]);

export function refreshCause(key) {
  const family = typeof key === 'string' && key.split(':', 1)[0];
  // A changed topic tip queues both the new cards and the reader's neighbors.
  if (family === 'messages' || family === 'neighbors') return 'topic';
  return resources.has(family) ? family : 'other';
}

// The sidebar scans the same scopes as a page. Its caller supplies the
// distinction. Baselines and later pages of a scan use the same label.
export function readCauseLabel(data, cause) {
  if (cause === 'sidebar_check' || cause === 'rail_view' || resources.has(cause)) return cause;
  if (cause === undefined && data?.name === 'changes') {
    switch (data.args?.scope?.kind) {
      case 'topic': return 'changes_topic';
      case 'actor': return 'changes_actor';
      case 'workspace': return 'changes_workspace';
    }
  }
  return 'other';
}
