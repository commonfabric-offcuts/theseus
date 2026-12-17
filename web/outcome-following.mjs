// Owned by the outline for one reader and authority. Keep the underlying
// workspace and topic projections intact for direct visits and for Follow.
export class OutcomeFollowing {
  revision = null;
  ids = null;
  standIns = new Map();

  has(id) { return this.ids?.has(id); }

  // Do not expose global counts from a restored outline before the reader's
  // preference arrives. A newer preference always beats an older read.
  included(items) {
    if (!this.ids) return [];
    if (!this.ids.size) return items;
    const visible = [];
    for (const item of items) {
      if (!this.has(item.id)) visible.push(item);
      else if (Number.isSafeInteger(item.uncovered_waiting) && item.uncovered_waiting > 0) {
        // Only questions with nobody else to take them survive in global
        // waits. Even those do not put the outcome back in New.
        const questions = item.uncovered_waiting;
        visible.push({ id: item.id, title: item.title, title_truncated: item.title_truncated,
          wait_counts: { questions, to_accept: 0 }, light: { light: 'waiting', short: { kind: 'asks', count: questions } } });
      }
    }
    return visible;
  }

  accept(answer, instance) {
    const { outcomes, unfollow_revision: revision } = answer ?? {};
    if (answer?.instance_id !== instance || !Number.isSafeInteger(revision) || revision < 0 ||
        !Array.isArray(outcomes) || !outcomes.every(id => typeof id === 'string' && id))
      throw Error('The list of unfollowed outcomes could not be confirmed.');
    if (revision < this.revision) return;
    this.ids = new Set(outcomes);
    this.standIns = new Map(Object.entries(answer.stand_ins ?? {}).filter(([id, agent]) =>
      this.ids.has(id) && typeof agent === 'string' && agent));
    this.revision = revision;
  }

  request({ instance_id, authority }, workspace_id, unfollowed, standIn) {
    if (this.revision === null) throw Error('Reopen the outcome menu when the list has loaded.');
    const { authority_id, authority_epoch } = authority;
    return { v: 1, instance_id, operation_id: crypto.randomUUID(), kind: 'outcome.unfollow_set',
      target: { workspace_id }, args: { unfollowed, ...(unfollowed && standIn ? { stand_in: standIn } : {}) },
      expected: { unfollow_revision: this.revision, authority: { authority_id, authority_epoch } } };
  }
}
