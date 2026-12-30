// Read-only sidebar invalidation. Every scope/page is still authorized by Core.
import { scopedChangesPage, supportsAdmission, readFailure, memoryStarVersions, hasActorPageSignals } from './freshness.mjs';
import { refreshesContent, refreshesReading } from './live.mjs';

const names = ['outcomes', 'topics', 'counts', 'stars', 'pages'];

// The existing reload coalescer unions categories. Keep their target sets too;
// an unscoped caller always wins over a narrower target set.
export function mergeSidebarDirty(pending, dirty) {
  for (const name of dirty) pending.add(name);
  pending.agentPostsOnly = (pending.agentPostsOnly ?? true) && Boolean(dirty.agentPostsOnly);
  pending.sidebar = (pending.sidebar ?? true) && Boolean(dirty.sidebar);
  for (const key of ['topicWorkspaces', 'starTopics', 'pageTopics', 'pictureTopics']) {
    if (!Object.hasOwn(pending, key)) pending[key] = dirty[key] ? new Set(dirty[key]) : null;
    else if (!dirty[key]) pending[key] = null;
    else if (pending[key]) for (const id of dirty[key]) pending[key].add(id);
  }
  return pending;
}

// Requests arriving during a read share the next pass, never the result of
// the pass in flight. Only the pass that read a row can confirm its state.
export function sidebarReloader(load) {
  let running = false, queued = null;
  async function drain() {
    running = true;
    while (queued) {
      const batch = queued;
      queued = null;
      try { batch.resolve(await load(batch.dirty)); }
      catch (error) { batch.reject(error); }
    }
    running = false;
  }
  return (dirty = null) => {
    if (!queued) {
      const batch = { dirty: new Set() };
      batch.done = new Promise((resolve, reject) => { batch.resolve = resolve; batch.reject = reject; });
      queued = batch;
    }
    const batch = queued;
    if (!dirty) batch.dirty = null;
    else if (batch.dirty) mergeSidebarDirty(batch.dirty, dirty);
    if (!running) drain();
    return batch.done;
  };
}

export function sidebarInvalidation(windows, context) {
  const dirty = new Set(); dirty.sidebar = true;
  // People counts concern human authors. A lone agent arrival can change a
  // rail row and its totals, but never the humans in that directory.
  const posts = new Set(windows.flatMap(({ scope, items }) => scope.kind === 'actor'
    ? items.filter(i => i.resource_kind === 'delivery' && i.plain_agent_post && i.topic_id).map(i => i.topic_id) : []));
  dirty.agentPostsOnly = posts.size > 0 && windows.every(({ scope, items }) => items.every(i =>
    scope.kind === 'actor' ? i.resource_kind === 'delivery' ? i.plain_agent_post && posts.has(i.topic_id)
      : i.resource_kind === 'acts' && i.new_post_act && posts.has(i.resource_id)
    : i.resource_kind === 'topic' && posts.has(i.resource_id)));
  dirty.topicWorkspaces = new Set(); dirty.starTopics = new Set(); dirty.pageTopics = new Set(); dirty.pictureTopics = new Set();
  const all = () => { names.forEach(name => dirty.add(name)); dirty.topicWorkspaces = dirty.starTopics = dirty.pageTopics = dirty.pictureTopics = null; return dirty; };
  const stars = topic => {
    const ids = topic ? [topic] : context.starredTopics;
    for (const id of ids) if (context.starredTopics.has(id)) { dirty.add('stars'); dirty.starTopics?.add(id); }
    for (const id of context.pictureTopics ?? []) if (!topic || id === topic) { dirty.add('stars'); dirty.pictureTopics?.add(id); }
  };
  const topicRows = workspace => {
    dirty.add('topics'); dirty.add('counts');
    if (workspace) dirty.topicWorkspaces?.add(workspace); else dirty.topicWorkspaces = null;
  };
  const topic = (id, workspace = context.topics.get(id)) => {
    topicRows(workspace);
    stars(id);
  };
  const page = id => {
    for (const [topicId, pages] of context.pages) if (pages.has(id)) { dirty.add('pages'); dirty.pageTopics?.add(topicId); }
  };
  for (const { scope, items } of windows) for (const item of items) {
    const kind = item.resource_kind, id = item.resource_id;
    if (scope.kind === 'actor') {
      if (['workspace', 'participation'].includes(kind)) return all();
      if (kind === 'outcome_order') dirty.add('outcomes');
      else if (kind === 'unfollowed_outcomes') dirty.add('following');
      else if (kind === 'actors' || kind === 'color') {
        // The human directory projects both membership and each reader’s colors.
        if (context.people) dirty.add('people');
      }
      else if (kind === 'outcome_color') dirty.add('counts');
      else if (kind === 'topic_order') { dirty.add('topics'); dirty.topicWorkspaces?.add(id); }
      else if (['acts', 'dossier_move'].includes(kind)) {
        // Shared cover edits also announce acts for topics outside the
        // outline. Refresh totals without widening unrelated root reads.
        const workspace = context.topics.get(id);
        if (workspace || kind === 'dossier_move') topicRows(workspace);
        else dirty.add('counts');
        if (item.new_post_act && kind === 'acts') stars(id);
        else { dirty.add('stars'); dirty.starTopics?.add(id); }
        if (kind === 'dossier_move') dirty.pictureTopics?.add(id);
      }
      else if (kind === 'image_star') { dirty.add('stars'); dirty.pictureTopics?.add(id); }
      else if (kind === 'memory_star') { dirty.add('pages'); dirty.pageTopics = null; }
      else if (kind === 'memory_read') page(id);
      else if (kind === 'delivery' && item.topic_id) {
        dirty.add('counts');
        if (context.topics.has(item.topic_id)) topic(item.topic_id);
        else stars(item.topic_id);
      }
      else if (['delivery', 'waiting', 'mark', 'whisper'].includes(kind)) {
        dirty.add('counts'); topic(id); stars(context.topics.has(id) ? id : null);
      } else if (['source_cover', 'source_cover_read'].includes(kind)) { topic(id); stars(); }
      else if (['edit', 'withdrawal', 'removal', 'reaction', 'question'].includes(kind)) stars();
      else if (!['draft', 'dossier_draft', 'note', 'submission', 'yours', 'edit_session', 'media', 'opening', 'assessment', 'rail_dimming', 'agent_execution', 'hosted_seat', 'message_design'].includes(kind)) return all();
      // Known private writing/session facts do not change outline projections.
    } else if (kind === 'workspace') return all();
    else if (kind === 'topic') topic(id, scope.kind === 'workspace' ? scope.id : context.topics.get(id));
    else if (kind === 'folder' || kind === 'pipeline') { dirty.add('topics'); dirty.add('counts'); dirty.topicWorkspaces?.add(scope.id); }
    else if (kind === 'memory') page(id);
    else if (kind === 'checks') dirty.add('counts');
    else if (!kind.startsWith('tool_') && !['workspace_link', 'hosted_seat'].includes(kind)) return all();
  }
  return dirty;
}

export class SidebarChanges {
  constructor({ live, bootstrap, read, current, context, outcomesKey = null, actorCheckpoint = null, workspaceCheckpoint = null, onMemoryStars = null, invalidatePreview = null }) {
    Object.assign(this, { live, bootstrap, readView: read, current, context, outcomesKey, actorCheckpoint, workspaceCheckpoint, onMemoryStars, invalidatePreview });
    this.enabled = supportsAdmission(bootstrap); this.cursors = new Map(); this.readOutcomesKey = outcomesKey; this.initialized = false;
  }
  // Only accept() publishes checkpoints. Never carry an in-flight window,
  // callbacks, or a page's (possibly newer) opening checkpoint across runs.
  snapshot() {
    if (!this.enabled || !this.cursors.size) return null;
    return { cursors: new Map(this.cursors), readOutcomesKey: this.readOutcomesKey, initialized: this.initialized };
  }
  resume(snapshot) {
    if (!this.enabled || !snapshot) return false;
    this.cursors = snapshot.cursors;
    this.readOutcomesKey = snapshot.readOutcomesKey;
    this.initialized = snapshot.initialized;
    // The previous run may have retired during a refresh. Even a quiet
    // snapshot cannot cover a commit between the two live listeners.
    this.pendingChange = Symbol();
    this.actorCheckpoint = this.workspaceCheckpoint = null;
    return true;
  }
  observe(event) {
    if (typeof event.outcomes === 'string') this.outcomesKey = event.outcomes;
    // An announcement can change a star in another topic before its row
    // knows it needs a reload. Keep it pending through the projection read.
    if (this.enabled && (refreshesContent(event) || refreshesReading(event))) this.pendingChange = Symbol();
  }
  confirmRows(pendingChange) {
    if (this.pendingChange === pendingChange) this.pendingChange = null;
  }
  hasNewScopes() { return this.enabled && this.context().scopes.some(scope => !this.cursors.has(JSON.stringify(scope))); }
  async next() {
    if (!this.enabled) return { dirty: null, accept() {} };
    const pendingChange = this.pendingChange;
    const context = this.context(), scopes = [{ kind: 'actor', id: this.bootstrap.actor }, ...context.scopes];
    const unique = [...new Map(scopes.map(scope => [JSON.stringify(scope), scope])).values()];
    const checkpoints = new Map(), windows = [], newScopes = [];
    const baseline = !this.cursors.size;
    try {
      const pages = !baseline && this.live?.changePages ? await this.live.changePages(
        unique.map(scope => ({ scope, cursor: this.cursors.get(JSON.stringify(scope)) }))) : null;
      if (!this.current()) return { dirty: new Set(), accept() {} };
      for (const scope of unique) {
        const key = JSON.stringify(scope); let cursor = this.cursors.get(key), page; const items = [];
        // Only the exact scopes read by the opening can share its baseline.
        const opening = scope.kind === 'actor' ? this.actorCheckpoint : this.workspaceCheckpoint;
        if (baseline && opening?.scope?.kind === scope.kind && opening.scope.id === scope.id) {
          checkpoints.set(key, structuredClone(opening));
          continue;
        }
        if (!cursor) newScopes.push(scope);
        do {
          const answer = pages?.(cursor) ?? await this.readView('changes', { scope, limit: 50, ...(cursor ? { cursor } : {}) }, 'background');
          if (!this.current()) return { dirty: new Set(), accept() {} };
          page = scopedChangesPage(answer, this.bootstrap, scope, cursor ?? null);
          items.push(...page.items); cursor = page.continuation;
        } while (page.has_more);
        checkpoints.set(key, structuredClone(page.checkpoint)); windows.push({ scope, items });
      }
    } catch (error) {
      if (readFailure(error).kind === 'resync') this.cursors.clear();
      throw error;
    }
    if (windows.some(({items}) => items.some(item =>
      ['participation', 'workspace', 'withdrawal', 'removal', 'edit'].includes(item.resource_kind))))
      this.invalidatePreview?.();
    const outcomesKey = this.outcomesKey, dirty = baseline ? null : sidebarInvalidation(windows, context);
    if (baseline) {
      if (this.initialized) void this.onMemoryStars?.(null);
      this.initialized = true;
    } else {
      const actorItems = windows.find(({ scope }) => scope.kind === 'actor')?.items ?? [];
      const workspaceItems = windows.filter(({ scope }) => scope.kind === 'workspace')
        .flatMap(({ items }) => items.filter(i => i?.resource_kind === 'workspace'));
      const memoryStars = memoryStarVersions([...actorItems, ...workspaceItems]);
      if (hasActorPageSignals(memoryStars)) void this.onMemoryStars?.(memoryStars);
    }
    // A scope discovered after its first projection needs one read after its
    // checkpoint, in case it changed between the projection and the checkpoint.
    for (const scope of dirty ? newScopes : []) {
      if (scope.kind === 'workspace') {
        dirty.add('topics'); dirty.add('counts'); dirty.topicWorkspaces?.add(scope.id);
      } else if (scope.kind === 'topic') {
        if (context.starredTopics.has(scope.id)) { dirty.add('stars'); dirty.starTopics?.add(scope.id); }
        if (context.pages.has(scope.id)) { dirty.add('pages'); dirty.pageTopics?.add(scope.id); }
      }
    }
    if (dirty && outcomesKey !== this.readOutcomesKey) dirty.add('outcomes');
    return { dirty, accept: () => {
      if (this.current()) {
        this.confirmRows(pendingChange);
        this.cursors = checkpoints; this.readOutcomesKey = outcomesKey; this.actorCheckpoint = this.workspaceCheckpoint = null;
      }
    } };
  }
}
