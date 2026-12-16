const hasQuestion = row => (row.wait_counts?.questions ?? 0) > 0;

// The workflow lives for the current page session. Returning to a topic
// retains its passed-over questions. A full reload starts a fresh workflow.
export class OneDossierQueue {
  constructor() {
    this.putAwayByTopic = new Map();
  }

  putAway(topic, root, through) {
    let saved = this.putAwayByTopic.get(topic);
    if (!saved) {
      saved = new Map();
      this.putAwayByTopic.set(topic, saved);
    }
    const previous = saved.get(root);
    saved.set(root, through);
    return () => {
      if (previous === undefined) saved.delete(root);
      else saved.set(root, previous);
      if (!saved.size) this.putAwayByTopic.delete(topic);
    };
  }

  choose(topic, rows, current = null) {
    const saved = this.putAwayByTopic.get(topic);
    let question = null, unread = null;
    const passed = [];
    // The rows are the full Dock, in server order. A starred archived row
    // may stay in the Dock without becoming an open dossier again.
    for (const row of rows) {
      if (row.kept || row.root_id === current) continue;
      const through = saved?.get(row.root_id);
      if (hasQuestion(row)) {
        if (through === undefined) question ??= row;
        else passed.push(row);
      }
      if (row.unread > 0 && (through === undefined || row.placement?.observed_through > through))
        unread ??= row;
    }
    return { next: question ?? unread, passed };
  }
}
