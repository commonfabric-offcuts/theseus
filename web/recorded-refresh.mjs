// Secondary topic projections. Resource keys are authorized by changes; a
// local command name never proves that another recorded consequence is absent.
import { scopedChangesPage, supportsAdmission, readFailure, bindingOf, memoryStarVersions, hasActorPageSignals } from './freshness.mjs';

export const recordedReads = () => new Set(['pipeline', 'topics', 'conversation', 'marks', 'unread', 'tagRows', 'read', 'shown', 'wakes', 'participants']);

export function recordedInvalidation(windows, markedHere) {
  const dirty = new Set(), add = (...names) => names.forEach(name => dirty.add(name));
  // A clear followed by a move can name the destination (or hide it)
  // by the time this page reads changes. The source still needs to drop
  // that particular mark. Older servers omit topic_id on every mark.
  const topic = windows.find(({ scope }) => scope.kind === 'topic')?.scope.id;
  const marked = windows.some(({ scope, items }) => scope.kind === 'actor' && items.some(item =>
    item.resource_kind === 'mark' && (item.topic_id === undefined || item.topic_id === topic || markedHere?.(item.resource_id)) ||
    item.resource_kind === 'moved_marks' && item.resource_id === topic));
  if (marked) add('marks');
  const all = () => {
    const names = recordedReads();
    if (!marked) names.delete('marks');
    if (windows.some(({ items }) => items.some(item => item.resource_kind === 'hosted_seat'))) names.add('seatPeople');
    return names;
  };
  for (const { scope, items } of windows) for (const item of items) {
    const { resource_kind: kind, resource_id: id } = item;
    // A sibling's row can change without touching the open topic. Keep
    // cross-topic moves, unlocated deliveries and unknown signals broad.
    const target = scope.kind === 'workspace' && kind === 'topic' ? id
      : scope.kind !== 'actor' ? null : kind === 'delivery' ? item.topic_id
      : ['acts', 'waiting', 'whisper', 'source_cover'].includes(kind) ? id : null;
    if (topic && target && target !== topic) {
      add('topics');
      if (['topic', 'delivery', 'waiting', 'whisper'].includes(kind)) add('wakes');
      continue;
    }
    if (scope.kind === 'actor') {
      if (['workspace', 'participation'].includes(kind)) return all();
      if (['moved_marks', 'actors', 'draft', 'dossier_draft', 'submission', 'note', 'edit_session', 'yours', 'media', 'opening', 'color', 'assessment', 'rail_dimming', 'reaction', 'edit', 'message_design'].includes(kind)) continue;
      if (kind === 'memory_read') add('read', 'shown');
      else if (['image_star', 'memory_star', 'outcome_order', 'outcome_color', 'unfollowed_outcomes'].includes(kind)) continue; // Shell owns these projections.
      else if (kind === 'topic_order') add('topics');
      else if (kind === 'mark') add('unread', 'tagRows', 'read', 'topics', 'conversation');
      else if (kind === 'delivery') add('unread', 'tagRows', 'read', 'topics', 'conversation', 'wakes');
      else if (['waiting', 'whisper'].includes(kind)) add('unread', 'read', 'topics', 'conversation', 'wakes');
      else if (['acts', 'dossier_move', 'source_cover', 'source_cover_read', 'question', 'withdrawal', 'removal'].includes(kind)) add('topics', 'conversation', 'unread', 'read');
      else if (kind === 'hosted_seat') add('wakes', 'participants', 'seatPeople');
      else if (kind === 'agent_execution') add('wakes', 'participants');
      else return all();
    } else {
      if (kind === 'workspace') return all();
      if (kind === 'topic') add('pipeline', 'topics', 'conversation', 'unread', 'read', 'participants', 'wakes');
      else if (kind === 'folder') add('topics');
      else if (kind === 'memory') add('read', 'shown');
      else if (kind === 'pipeline' || kind === 'checks') add('pipeline', 'topics');
      else if (kind === 'hosted_seat') add('participants', 'seatPeople', 'wakes', 'topics');
      else if (kind === 'workspace_link' || kind.startsWith('tool_')) continue;
      else return all();
    }
  }
  return dirty;
}

export class RecordedActionChanges {
  constructor({ live, bootstrap, workspaceId, topicId, read, current, shown = () => false, hasConversation = () => true, binding = () => bootstrap, onMemoryStars = null, markedHere }) {
    Object.assign(this, { live, bootstrap, readView: read, current, shown, hasConversation, binding, onMemoryStars, markedHere });
    this.scopes = [{ kind: 'workspace', id: workspaceId }, { kind: 'topic', id: topicId }, { kind: 'actor', id: bootstrap.actor }];
    this.enabled = supportsAdmission(bootstrap); this.cursors = null; this.bindingKey = null;
    this.opening = true; this.openingChanged = false; this.initialized = false;
  }
  // A returned stream with a changed commit goes through a fresh baseline
  // and full views. Quiet repeated state notices do not start a new producer.
  observe(event) {
    if (event.state === 'live') this.cursors = null;
    if (this.opening && event.kind === 'commit' && event.contentChanged !== false) this.openingChanged = true;
  }
  identity() { return JSON.stringify(bindingOf(this.binding())); }
  async read(scope, cursor = null) {
    const binding = this.binding();
    return scopedChangesPage(await this.readView('changes', { scope, limit: 50, ...(cursor ? { cursor } : {}) }), binding, scope, cursor);
  }
  async baseline(checkpoints = {}) {
    if (!this.enabled) return false;
    const identity = this.identity();
    const cursors = await Promise.all(this.scopes.map(async scope =>
      checkpoints[scope.kind] ?? (await this.read(scope)).checkpoint));
    if (!this.current() || identity !== this.identity()) return false;
    this.cursors = cursors.map(cursor => structuredClone(cursor));
    this.bindingKey = identity;
    this.opening = false;
    this.initialized = true;
    return true;
  }
  reading() {
    const dirty = new Set(['topics', 'unread', 'tagRows']);
    if (this.hasConversation()) dirty.add('conversation');
    return dirty;
  }
  async next() {
    if (!this.enabled) return { dirty: null, accept() {} };
    if (this.openingChanged) {
      this.openingChanged = false;
      return { dirty: null, accept() {} };
    }
    if (this.bindingKey !== this.identity()) this.cursors = null;
    if (!this.cursors) {
      const reconnecting = this.initialized;
      await this.baseline();
      if (reconnecting) void this.onMemoryStars?.(null);
      return { dirty: null, accept() {} };
    }
    const identity = this.identity();
    const checkpoints = [], windows = [];
    try {
      const start = this.cursors;
      const windowsAtStart = this.scopes.map((scope, i) => ({
        scope, cursor: start[i], ...(scope.kind === 'actor' && { include_wakes: true }),
      }));
      const pages = this.live?.changePages ? await this.live.changePages(windowsAtStart) : null;
      if (!this.current() || identity !== this.identity() || start !== this.cursors) return { dirty: new Set(), accept() {} };
      let shared = true, wakes;
      for (const [index, scope] of this.scopes.entries()) {
        let cursor = start[index], page; const items = [];
        do {
          page = pages?.(cursor);
          if (!page) {
            shared = false;
            page = await this.read(scope, cursor);
          }
          if (!this.current() || identity !== this.identity()) return { dirty: new Set(), accept() {} };
          items.push(...page.items); cursor = page.continuation;
        } while (page.has_more);
        if (scope.kind === 'actor') wakes = page.wakes;
        checkpoints.push(structuredClone(page.checkpoint)); windows.push({ scope, items });
      }
      // Never apply a projection from an older batch alongside separate
      // cursor reads or continuations. Those use the normal wakes owner.
      if (shared && wakes?.instance_id === this.bootstrap.instance_id && Array.isArray(wakes.quiet) && wakes.runner)
        windows.find(w => w.scope.kind === 'actor').wakes = wakes;
    } catch (error) {
      if (readFailure(error).kind === 'resync') this.cursors = null;
      throw error;
    }
    const actorItems = windows.find(({ scope }) => scope.kind === 'actor')?.items ?? [];
    const workspaceItems = (windows.find(({ scope }) => scope.kind === 'workspace')?.items ?? []).filter(i => i?.resource_kind === 'workspace');
    const memoryStars = memoryStarVersions([...actorItems, ...workspaceItems]);
    if (hasActorPageSignals(memoryStars)) void this.onMemoryStars?.(memoryStars);
    const dirty = recordedInvalidation(windows, this.markedHere);
    // A Reader source can live outside the open topic/outcome. Keep its
    // current-revision check rather than infer absence from these scopes.
    if (this.shown()) dirty.add('shown');
    return { dirty, windows, accept: () => { if (this.current() && this.cursors && identity === this.identity()) this.cursors = checkpoints; } };
  }
}

export function recordedActionRefresh({ follow, live, bootstrap, workspaceId, topicId, read, current, shown, hasConversation, binding, owners, checkpoints, onMemoryStars = null }) {
  const changes = new RecordedActionChanges({ live, bootstrap, workspaceId, topicId, read, current, shown, hasConversation, binding, onMemoryStars, markedHere: owners.markedHere });
  const before = changes.baseline(checkpoints).catch(() => false);
  const reload = follow(async (dirty, _outlineReturn, openingTrigger, windows) => {
    if (!current()) return false;
    const selected = dirty ?? recordedReads(), results = [];
    globalThis[Symbol.for('theseus.chatTrace1907')]?.('recorded', Boolean(dirty), [...selected]);
    if (selected.has('pipeline') || selected.has('topics')) results.push(await owners.sections(dirty, openingTrigger));
    for (const name of ['conversation', 'marks', 'unread', 'tagRows', 'read', 'shown', 'wakes', 'participants']) {
      if (!current()) return false;
      if (selected.has(name)) results.push(await (name === 'participants'
        ? owners.participants(!dirty || selected.has('seatPeople')) : name === 'unread'
          ? owners.unread(openingTrigger, windows) : name === 'wakes'
            ? owners.wakes(windows?.find(w => w.scope.kind === 'actor')?.wakes) : owners[name](openingTrigger)));
    }
    return current() && results.every(value => value !== false);
  }, changes, before, false, !checkpoints);
  // Only local recorded notifications default to scoped. followCommits still
  // owns its full manual/visibility refresh and socket retry/coalescing path.
  return (all = false) => reload(all);
}
