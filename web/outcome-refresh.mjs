// Read-only invalidation for the outcome page. Existing page/outline owners do
// the repaint; these cursors confer no authority and persist nowhere.
import { displayView } from './read-notices.mjs';
import { checkedView, scopedChangesPage, supportsAdmission, readFailure, memoryStarVersions, hasActorPageSignals } from './freshness.mjs';

export const outcomeReads = () => new Set(['workspace', 'team', 'standing', 'targets', 'tools', 'references', 'pipeline', 'outcomes', 'topics', 'stars', 'pages', 'counts', 'tags', 'actors', 'knowledge']);
export function outcomeInvalidation(workspace, actor) {
  const dirty = new Set(), add = (...names) => names.forEach(name => dirty.add(name));
  for (const item of workspace) {
    const kind = item.resource_kind;
    if (kind === 'workspace_link') continue; // Links repaint through their rail's Live listener.
    if (kind === 'workspace') return outcomeReads();
    if (['outcome_pulse', 'outcome_pulse_cadence', 'outcome_pulse_refresh'].includes(kind)) add('wheelhouse');
    else if (kind === 'topic') add('topics', 'standing', 'targets', 'pipeline', 'counts');
    else if (kind === 'folder') add('topics', 'counts');
    else if (kind === 'memory') add('references');
    else if (kind === 'knowledge' || kind.startsWith('knowledge_')) add('knowledge');
    else if (kind === 'checks') add('targets', 'standing', 'counts');
    else if (kind === 'pipeline') add('pipeline', 'targets', 'topics', 'counts');
    else if (kind === 'hosted_seat') add('team');
    else if (kind.startsWith('tool_')) add('tools');
    else for (const name of outcomeReads()) if (name !== 'outcomes' && name !== 'actors') dirty.add(name); // Unknown keys reread local panels, not the global list.
  }
  for (const item of actor) {
    const kind = item.resource_kind;
    if (kind === 'actors') add('actors');
    if (kind === 'workspace' || kind === 'participation') return outcomeReads();
    if (['waiting', 'delivery', 'mark'].includes(kind)) add('topics', 'standing', 'counts');
    if (kind === 'outcome_order') add('outcomes');
    if (kind === 'unfollowed_outcomes') add('following');
    if (kind === 'outcome_color') add('workspace', 'counts');
    if (kind === 'topic_order') add('topics');
    if (['acts', 'dossier_move', 'edit'].includes(kind)) add('stars', 'counts');
    if (kind === 'acts' || kind === 'dossier_move') add('tags');
    if (['image_star', 'removal', 'file_carriers'].includes(kind)) add('stars');
    if (kind === 'memory_star') add('pages');
    if (kind === 'memory_read') add('references', 'pages');
    // Drafts, preparations and other private writing do not change these lists.
  }
  return dirty;
}

export class OutcomeChanges {
  constructor({ api, bootstrap, workspaceId, current = () => true, outcomesKey = null, onMemoryStars = null, onActorChanges = null }) {
    Object.assign(this, { api, bootstrap, current, onMemoryStars, onActorChanges });
    this.scopes = [{ kind: 'workspace', id: workspaceId }, { kind: 'actor', id: bootstrap.actor }];
    this.cursors = null; this.listeners = new Set();
    this.outlineReturn = false; this.initialized = false;
    this.enabled = supportsAdmission(bootstrap);
    this.outcomesKey = outcomesKey; this.readOutcomesKey = outcomesKey;
  }
  observe(event) { if (typeof event.outcomes === 'string') this.outcomesKey = event.outcomes; }
  listen(listener) { this.listeners.add(listener); return () => this.listeners.delete(listener); }
  async notify(dirty, outlineReturn = false) {
    return (await Promise.all([...this.listeners].map(listener => listener(dirty, outlineReturn)))).every(value => value !== false);
  }
  async read(scope, input = null) {
    return scopedChangesPage(await this.api.view('changes', { scope, limit: 50, ...(input ? { cursor: input } : {}) }, { readClass: 'foreground' }), this.bootstrap, scope, input);
  }
  // Read both replay positions and the exact first card page in one transaction.
  // A retry or resync must always take a fresh ordinary baseline.
  async opening() {
    if (!this.enabled) return null;
    const [workspace, actor] = this.scopes, instance = this.bootstrap.instance_id;
    try {
      const answer = checkedView(await displayView(this.api, 'workspace_opening', { workspace_id: workspace.id },
        { readClass: 'foreground', whileBusy: this.current }), instance);
      if (!this.current()) return null;
      const header = checkedView(answer.header, instance), topics = checkedView(answer.topics, instance);
      const local = scopedChangesPage(answer.workspace_changes, this.bootstrap, workspace);
      const personal = scopedChangesPage(answer.actor_changes, this.bootstrap, actor);
      const version = local.covered_versions.workspace;
      if (answer.workspace_id === workspace.id && header.workspace?.id === workspace.id &&
          typeof header.workspace.title === 'string' && header.workspace.version === version &&
          topics.relevant_versions?.workspace === version && Array.isArray(topics.items) && topics.items.length <= 20 &&
          topics.items.every(item => item?.workspace_id === workspace.id) &&
          local.checkpoint.after_seq === personal.checkpoint.after_seq) {
        this.cursors = structuredClone([local.checkpoint, personal.checkpoint]);
        this.initialized = true;
        return { workspace: header.workspace, topics,
          workspaceCheckpoint: this.cursors[0], actorCheckpoint: this.cursors[1] };
      }
    } catch (error) {
      // In particular, a refusal belongs to the page's normal access handler.
      if (!['UNKNOWN_VIEW', 'INVALID_ARGUMENT', 'VIEW_TOO_LARGE', 'INVALID_FRESHNESS_VIEW'].includes(readFailure(error).code)) throw error;
    }
    // Older Core, an oversized page or an invalid snapshot: don't reuse any part.
    if (this.current()) await this.baseline().catch(() => false);
    return null;
  }
  async baseline() {
    if (!this.enabled) return false;
    const pages = await Promise.all(this.scopes.map(scope => this.read(scope)));
    if (!this.current()) return false;
    this.cursors = pages.map(page => structuredClone(page.checkpoint));
    this.initialized = true;
    return true;
  }
  // A completed window is accepted only after every affected view succeeded.
  // Failure keeps the prior checkpoints, so retry cannot skip a dirty list.
  async next() {
    if (!this.enabled) return { dirty: outcomeReads(), accept() {} };
    if (!this.cursors) {
      const reconnecting = this.initialized;
      await this.baseline();
      if (reconnecting) {
        void this.onMemoryStars?.(null);
        this.onActorChanges?.(null);
      }
      return { dirty: outcomeReads(), accept() {} };
    }
    const cursors = [], items = [], outcomesKey = this.outcomesKey;
    try {
      const pages = this.api.live?.changePages ? await this.api.live.changePages(
        this.scopes.map((scope, i) => ({ scope, cursor: this.cursors[i] }))) : null;
      if (!this.current()) return { dirty: new Set(), accept() {} };
      for (const [index, scope] of this.scopes.entries()) {
        let input = this.cursors[index], keys = [], page;
        do {
          page = pages?.(input) ?? await this.read(scope, input);
          if (!this.current()) return { dirty: new Set(), accept() {} };
          keys.push(...page.items); input = page.continuation;
        } while (page.has_more);
        cursors.push(structuredClone(page.checkpoint)); items.push(keys);
      }
    } catch (error) {
      if (readFailure(error).kind === 'resync') this.cursors = null;
      throw error;
    }
    const workspaceItems = (items[0] ?? []).filter(i => i?.resource_kind === 'workspace');
    const memoryStars = memoryStarVersions([...(items[1] ?? []), ...workspaceItems]);
    if (hasActorPageSignals(memoryStars)) void this.onMemoryStars?.(memoryStars);
    if (items[1]?.length) this.onActorChanges?.(items[1]);
    const dirty = outcomeInvalidation(...items);
    if (outcomesKey !== this.readOutcomesKey) dirty.add('outcomes');
    return { dirty, accept: () => { if (this.current()) { this.cursors = cursors; this.readOutcomesKey = outcomesKey; } } };
  }
}
