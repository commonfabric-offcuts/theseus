// Owned by the outline for one reader and authority. Keep the underlying
// workspace and topic projections intact for direct visits and for Follow.
export class OutcomeFollowing {
  revision = null;
  ids = null;

  has(id) { return this.ids?.has(id); }

  // Do not expose global counts from a restored outline before the reader's
  // preference arrives. A newer preference always beats an older read.
  included(items) {
    return this.ids?.size === 0 ? items : items.filter(item => this.has(item.id) === false);
  }

  accept(answer, instance) {
    const { outcomes, unfollow_revision: revision } = answer ?? {};
    if (answer?.instance_id !== instance || !Number.isSafeInteger(revision) || revision < 0 ||
        !Array.isArray(outcomes) || !outcomes.every(id => typeof id === 'string' && id))
      throw Error('The list of unfollowed outcomes could not be confirmed.');
    if (revision < this.revision) return;
    this.ids = new Set(outcomes);
    this.revision = revision;
  }

  request({ instance_id, authority }, workspace_id, unfollowed) {
    if (this.revision === null) throw Error('Reopen the outcome menu when the list has loaded.');
    const { authority_id, authority_epoch } = authority;
    return { v: 1, instance_id, operation_id: crypto.randomUUID(), kind: 'outcome.unfollow_set',
      target: { workspace_id }, args: { unfollowed },
      expected: { unfollow_revision: this.revision, authority: { authority_id, authority_epoch } } };
  }
}
