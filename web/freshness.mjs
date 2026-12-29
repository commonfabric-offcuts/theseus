// Scoped read state only. This module owns no editor, operation or delivery.
import { attemptOf, busyCode, isReadCancellation, unreached } from './api.mjs';
import { refreshCause } from './read-cause.mjs';
import { LiveReads } from './read-notices.mjs';
const copy = structuredClone;
const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const integer = x => Number.isSafeInteger(x) && x >= 0;
const diagnostic = message => Object.assign(Error(message), { code: 'INVALID_FRESHNESS_VIEW' });
export const bindingOf = b => ({ instance_id: b?.instance_id, actor_id: b?.actor,
  authority_id: b?.authority?.authority_id, authority_epoch: b?.authority?.authority_epoch });
const sameBinding = (a, b) => Object.keys(a).every(k => a[k] === b[k]);

export function supportsAdmission(bootstrap) {
  const a = bootstrap?.transport?.read_admission;
  return a?.version === 1 && a.header === 'X-AIM-Read-Class' &&
    a.foreground?.slots === 1 && a.foreground.max_waiters === 8 && a.foreground.queue_timeout_ms === 5000 &&
    a.background?.slots === 1 && a.background.max_waiters === 2 && a.background.queue_timeout_ms === 500;
}

export function readFailure(value) {
  const error = value?.details?.error ?? value?.error ?? value;
  const code = error?.code, status = value?.status ?? 0;
  // A cancelled read is asked again quietly, including a cancellation while
  // the transport was reading a response body. An explicit Core refusal keeps its words.
  const attempt = attemptOf(value);
  const cancelled = isReadCancellation(value) ||
    (!code && attempt?.details === null && isReadCancellation(attempt.cause));
  const result = kind => ({ kind, code: code ?? 'READ_FAILED', ...(unreached(value) ? { unreached: true } : {}), message: cancelled || busyCode(code) ? '' : error?.message ?? value?.message ?? 'The view could not be read.' });
  if (['AUTHORITY_CHANGED', 'INVALID_BINDING'].includes(code)) return result('authority');
  if (code === 'READ_SUPERSEDED') return result('superseded');
  if (code === 'CLEANUP_DEFERRED') return result('defer');
  if (code === 'RESYNC_REQUIRED') return result('resync');
  if (['FORBIDDEN','PAGE_DELETED'].includes(code)) return result('forbidden');
  if (status === 401 || status === 403 || ['SESSION_REQUIRED', 'ORIGIN_REFUSED'].includes(code)) return result('reconnect');
  if (['VIEW_TOO_LARGE', 'INVALID_ARGUMENT', 'INVALID_READ_CLASS', 'INVALID_FRESHNESS_VIEW'].includes(code)) return result('diagnostic');
  if (busyCode(code) || code === 'RESOURCE_NOT_CURRENT' || error?.retryable === true ||
      status >= 500 && ['REQUEST_UNCONFIRMED', 'CAPABILITIES_UNAVAILABLE'].includes(code)) return result('retry');
  if (!code && status >= 500 && status < 600) return result('retry');
  if (cancelled || !code && (value?.name === 'AttemptError' && status === 0 || value instanceof TypeError)) return result('retry');
  return result('diagnostic');
}

export function checkedView(answer, instance) {
  if (answer?.error) throw Object.assign(Error(answer.error.message ?? answer.error.code), { details: answer });
  if (!answer || answer.instance_id !== instance) throw diagnostic('The view belongs to another instance or is malformed.');
  return answer;
}

function validateCursor(value, bootstrap, scope, kind) {
  const versions = scopeVersions(scope);
  const identity = bindingOf(bootstrap);
  if (!value || value.v !== 1 || value.kind !== kind || !integer(value.after_seq) ||
      !sameBinding(identity, value) || !equal(value.scope, scope)) throw diagnostic('The changes cursor has a different binding or scope.');
  const keys = ['v', 'kind', ...Object.keys(identity), 'scope', 'after_seq', ...(kind === 'continuation' ? ['through_seq', 'covered_versions'] : [])];
  if (Object.keys(value).length !== keys.length || keys.some(key => !Object.hasOwn(value, key))) throw diagnostic('The changes cursor fields are malformed.');
  if (kind === 'continuation' && (!integer(value.through_seq) || value.through_seq < value.after_seq || !versions(value.covered_versions))) throw diagnostic('The changes window is malformed.');
}
const topicVersions = v => v && Object.keys(v).length === 2 && integer(v.topic) && integer(v.notebook);
const scopeVersions = scope => scope.kind === 'actor' ? v => v && Object.keys(v).length === 0
  : scope.kind === 'workspace' ? v => v && Object.keys(v).length === 2 && integer(v.workspace) && integer(v.notebook) : topicVersions;
export function scopedChangesPage(answer, bootstrap, scope, input = null) {
  checkedView(answer, bootstrap.instance_id);
  const versions = scopeVersions(scope);
  if (!equal(answer.scope, scope) || answer.baseline !== (input === null) || !Array.isArray(answer.items) || answer.items.length > 50 ||
      typeof answer.has_more !== 'boolean') throw diagnostic('The changes page is malformed.');
  const end = answer.has_more ? answer.continuation : answer.checkpoint;
  validateCursor(end, bootstrap, scope, answer.has_more ? 'continuation' : 'checkpoint');
  const privateScope = scope.kind === 'actor';
  if (answer.has_more ? answer.checkpoint !== null || answer.covered_versions !== null || (!privateScope && !answer.items.length)
    : answer.continuation !== null || !versions(answer.covered_versions)) throw diagnostic('A partial changes page cannot be a checkpoint.');
  if (input === null && (answer.items.length || answer.has_more)) throw diagnostic('The baseline must precede view loading.');
  const start = input?.after_seq ?? 0;
  let previous = start;
  const upper = answer.has_more ? end.through_seq : end.after_seq;
  if (upper < previous || input?.kind === 'continuation' && upper !== input.through_seq) throw diagnostic('The changes window moved backwards or changed.');
  const covered = answer.has_more ? end.covered_versions : answer.covered_versions;
  if (input?.kind === 'continuation' && Object.keys(covered).some(key => covered[key] !== input.covered_versions[key])) {
    throw diagnostic('The captured changes version window changed.');
  }
  for (const item of answer.items) {
    if (!integer(item.seq) || item.seq <= previous || item.seq > upper || !integer(item.version) || item.version < 1 ||
        typeof item.resource_id !== 'string' || !item.resource_id || typeof item.resource_kind !== 'string' || !item.resource_kind ||
        scope.kind === 'topic' && (!['topic', 'memory', 'workspace', 'workspace_link', 'topic_knowledge', 'topic_knowledge_uses', 'topic_pulse', 'topic_pulse_refresh', 'topic_pulse_cadence'].includes(item.resource_kind) ||
          ['topic', 'topic_knowledge', 'topic_knowledge_uses', 'topic_pulse', 'topic_pulse_refresh', 'topic_pulse_cadence'].includes(item.resource_kind) && item.resource_id !== scope.id) ||
        scope.kind === 'workspace' && item.resource_kind === 'workspace' && item.resource_id !== scope.id) throw diagnostic('The change key is malformed or outside this topic.');
    previous = item.seq;
  }
  if (answer.has_more) {
    const advances = privateScope ? end.after_seq > start && end.after_seq >= previous && end.after_seq < upper
      : end.after_seq === previous;
    if (!advances) throw diagnostic('The continuation does not follow its keys.');
  }
  return answer;
}
export const changesPage = (answer, bootstrap, topicId, input = null) => scopedChangesPage(answer, bootstrap, { kind: 'topic', id: topicId }, input);

// Collect the first pages owed by listeners in this turn. The batch is closed
// before the request starts. A subsequent invalidation always gets a new read.
// Each listener still owns its own continuation, checkpoint and dirty state.
export function changeWindows(live, bootstrap, read, defer = f => setTimeout(f, 0)) {
  let collecting;
  async function dispatch(batch) {
    if (collecting === batch) collecting = null;
    const windows = [...batch.windows.values()];
    if (!live.connected || live.opened !== batch.opened || !windows.length || windows.length > 100) return null;
    let answer;
    try {
      answer = checkedView(await read({ windows, limit: 50 }), bootstrap.instance_id);
    } catch (error) {
      // A stale or denied auxiliary scope must not retire a different topic.
      // Older servers can also refuse the optional per-window fields.
      const code = readFailure(error).code;
      if (['INVALID_ARGUMENT', 'RESYNC_REQUIRED', 'FORBIDDEN', 'NOT_FOUND', 'VIEW_TOO_LARGE'].includes(code)) return null;
      throw error;
    }
    if (!live.connected || live.opened !== batch.opened) return null;
    if (!Array.isArray(answer.windows) || answer.windows.length !== windows.length)
      throw diagnostic('The server returned an incomplete set of change windows.');
    const pages = new Map();
    for (const [i, { scope, cursor }] of windows.entries()) {
      const page = scopedChangesPage(answer.windows[i], bootstrap, scope, cursor);
      pages.set(JSON.stringify(cursor), page);
    }
    return cursor => pages.get(JSON.stringify(cursor));
  }
  return requests => {
    if (!live.connected || !requests.length) return null;
    if (!collecting || collecting.seq !== live.seq || collecting.opened !== live.opened) {
      const batch = collecting = { seq: live.seq, opened: live.opened, windows: new Map() };
      batch.answer = new Promise(resolve => defer(() => resolve(dispatch(batch))));
    }
    for (const { scope, cursor, topic_knowledge, include_wakes, pin_topic } of requests) {
      if (!cursor || cursor.kind !== 'checkpoint' || !equal(cursor.scope, scope)) continue;
      const key = JSON.stringify(scope);
      let window = collecting.windows.get(key);
      // Never synthesize a new cursor or borrow one from a different reader.
      // A listener behind or ahead of the group reads its own original window.
      if (!window) {
        window = { scope, cursor, ...(scope.kind === 'actor' && { delivery_topics: true }) };
        collecting.windows.set(key, window);
      }
      if (!equal(window.cursor, cursor)) continue;
      if (topic_knowledge) window.topic_knowledge = true;
      if (include_wakes) window.include_wakes = true;
      if (pin_topic) window.pin_topic = pin_topic;
    }
    return collecting.answer;
  };
}

export async function initialViews({ api, bootstrap, topicId, load }) {
  let checkpoint = null;
  if (supportsAdmission(bootstrap)) {
    const answer = changesPage(await api.view('changes', { scope: { kind: 'topic', id: topicId }, limit: 50 }), bootstrap, topicId);
    checkpoint = copy(answer.checkpoint);
  }
  await load();
  return checkpoint;
}

// The reader's own private changes, followed beside the topic's so a whisper
// in the open topic shows as it arrives (docs/whispers.md): a whisper changes
// nothing in the topic's scope. The baseline is null where it cannot be read,
// and the page then shows whispers when it next reads the topic.
const actorScope = bootstrap => ({ kind: 'actor', id: bootstrap.actor });
const actorPage = (answer, bootstrap, input = null) => scopedChangesPage(answer, bootstrap, actorScope(bootstrap), input);
export async function actorBaseline({ api, bootstrap }) {
  if (!supportsAdmission(bootstrap)) return null;
  try { return copy(actorPage(await api.view('changes', { scope: actorScope(bootstrap), limit: 50 }), bootstrap).checkpoint); }
  catch { return null; }
}

export class RevisionTargets {
  constructor() { this.values = new Map(); this.relevant = new Set(); }
  retain(ids) {
    this.relevant = new Set(ids);
    for (const id of this.values.keys()) if (!this.relevant.has(id)) this.values.delete(id);
  }
  observe(id, revision) {
    if (this.relevant.has(id) && integer(revision)) this.values.set(id, Math.max(this.values.get(id) ?? 0, revision));
  }
  offer(ref, currentRevision) {
    if (ref?.kind !== 'memory') return null;
    this.observe(ref.id, currentRevision);
    const target = Math.max(this.values.get(ref.id) ?? 0, ref.revision);
    return target > ref.revision ? target : null;
  }
}

const timers = { setTimeout: (f, ms) => setTimeout(f, ms), clearTimeout: t => clearTimeout(t) };
const LAG_NOTICE_MS = 20_000;
export class Freshness {
  constructor({ api, bootstrap, topicId, checkpoint, actorCheckpoint = null, read, keys, refresh, binding = () => bootstrap,
    status = () => {}, contentPending = () => {}, lagStatus = null, authorityLost = async () => {}, denied = async () => {}, rebuild = async () => {},
    refreshKeys = () => [], timers: clock = timers, random = Math.random, yieldRead = () => new Promise(resolve => setTimeout(resolve, 0)),
    live = null, actorTarget = 0, fileChange = () => {}, fileWorkspaceChange = () => {}, messageChange = () => {}, tagChange = () => {},
    actorRead = () => {}, actorChanges = () => {}, changeGap = () => {}, watchPins = () => false, topicKnowledge = false }) {
    Object.assign(this, { api, bootstrap: copy(bootstrap), topicId, read, keys, refresh, binding, status, contentPending, lagStatus, authorityLost, denied, rebuild,
      refreshKeys, timers: clock, random, yieldRead, live, actorTarget, fileChange, fileWorkspaceChange, messageChange, tagChange, actorRead, actorChanges, changeGap,
      watchPins, topicKnowledge });
    // settled: the last pass ran to its end and found nothing left to read.
    this.settled = false;
    this.checkpoint = copy(checkpoint); this.continuation = null; this.actorCheckpoint = copy(actorCheckpoint);
    this.announcedContent = 0; this.classifyingContent = 0; this.classifiedContent = 0;
    this.dirty = new Map(); this.serial = 0; this.epoch = 0; this.visible = true;
    this.reads = new Map();
    this.enabled = supportsAdmission(bootstrap) && Boolean(checkpoint);
    this.disposed = false; this.stopped = false; this.requested = false; this.running = null; this.timer = null; this.failures = 0;
    this.lagTimer = null; this.lagging = false;
  }
  forget(key) {
    const old = this.dirty.get(key);
    this.reads.get(old)?.stop();
    this.reads.delete(old);
    this.dirty.delete(key);
  }
  invalidate(key, version = 0, force = false, actsVersion = key === 'acts' ? version : null) {
    const old = this.dirty.get(key);
    // Waiting carries the same actor version as the act that changed it.
    // A mixed or forced refresh must still check every dependent list.
    const combined = old?.actsVersion && old.actsVersion !== actsVersion;
    if (!old || force || combined || version > old.version) {
      this.reads.get(old)?.stop();
      this.reads.delete(old);
      this.dirty.set(key, { version: Math.max(version, old?.version ?? 0), serial: ++this.serial,
        ...(!old && !force && actsVersion && { actsVersion }) });
      if (!old && !this.hasUnclassifiedContent()) this.contentPending();
    }
  }
  // Live announces a commit before the scoped reads can say what changed.
  // A private move is announced to the actor, so both scopes must catch up.
  hasUnclassifiedContent() {
    const through = this.continuation?.through_seq ?? this.checkpoint?.after_seq;
    return this.announcedContent > this.classifiedContent || !this.actorCheckpoint ||
      this.actorCheckpoint.after_seq < through;
  }
  clearTimer() { if (this.timer !== null) this.timers.clearTimeout(this.timer); this.timer = null; }
  trackLag() {
    if (!this.lagStatus || this.lagging || this.lagTimer !== null) return;
    this.lagTimer = this.timers.setTimeout(() => {
      this.lagTimer = null;
      if (this.disposed || this.stopped || !this.visible || this.settled || !this.bindingMatches()) return;
      this.lagging = true;
      this.lagStatus(true);
    }, LAG_NOTICE_MS);
  }
  clearLag() {
    if (this.lagTimer !== null) this.timers.clearTimeout(this.lagTimer);
    this.lagTimer = null;
    if (this.lagging) {
      this.lagging = false;
      this.lagStatus(false);
    }
  }
  restartLag() {
    this.clearLag();
    if (!this.settled && (this.running || this.requested || this.continuation || this.dirty.size)) this.trackLag();
  }
  schedule(delay = 500) {
    this.clearTimer();
    // While the live stream is up, each new commit asks for a pass, so no timer
    // is needed once a pass has settled with nothing asked for since. Every
    // other ending (a failure, a retry, an interrupted or superseded pass, work
    // left over) keeps the timer.
    if (this.live?.connected && this.settled && !this.requested && !this.dirty.size && !this.continuation) return;
    if (this.enabled && this.visible && !this.stopped && !this.disposed) this.timer = this.timers.setTimeout(() => {
      this.timer = null;
      // A slow drain can outlive the fallback poll. While connected, a real
      // commit already requests another pass. The drain's finally rearms
      // polling on failure, interruption or disconnect, even without a commit.
      if (!this.running || !this.live?.connected) this.request();
    }, delay);
  }
  start() { if (this.visible) return this.request(); }
  setVisible(visible, options) {
    this.visible = visible; this.clearTimer();
    if (visible) return this.request(options);
    if (options?.contentChanged) ++this.announcedContent;
    this.interrupt(); this.clearLag();
  }
  // A foreground read can supersede a pass without making the page current.
  interrupt() {
    ++this.epoch;
    for (const reads of this.reads.values()) reads.stop();
    this.reads.clear();
  }
  dispose() { this.disposed = true; this.interrupt(); this.clearTimer(); this.clearLag(); }
  bindingMatches() { return sameBinding(bindingOf(this.bootstrap), bindingOf(this.binding())); }
  current(epoch) { return !this.disposed && !this.stopped && epoch === this.epoch && this.bindingMatches(); }
  async stopAuthority(failure) {
    this.stopped = true; this.interrupt(); this.clearTimer(); this.clearLag();
    const parked = this.authorityLost(bindingOf(this.bootstrap), failure);
    this.status(failure); await parked;
  }
  async stopDenied(failure, read, current) {
    this.clearTimer();
    let result = failure;
    try { await this.denied(read, current); if (!current()) return; }
    catch (error) {
      if (!current()) return;
      const recheck = readFailure(error);
      // The topic denial is confirmed even when source access cannot yet be
      // checked. A stopped controller must not promise an automatic retry.
      result = ['retry', 'defer'].includes(recheck.kind) ? { ...failure, cause: recheck } : { ...recheck, cause: failure };
      if (result.kind === 'authority') { await this.stopAuthority(result); return; }
    }
    this.stopped = true; this.status(result);
  }
  actorWindow(cursor) {
    return { scope: actorScope(this.bootstrap), cursor, ...(this.watchPins() && { pin_topic: this.topicId }) };
  }

  // A whisper in the open topic, from the reader's own scope: its key loads
  // the topic's newest messages down to it (TopicViews.refresh). A checkpoint
  // stands at the newest commit anywhere when it was read, so while the
  // topic's is no further on than the reader's own, nothing can have been
  // whispered since, and an idle page reads one scope a pass, as before.
  async readWhispers(read, current, pages) {
    let input = this.actorCheckpoint;
    if (!input || this.continuation || Math.max(this.checkpoint.after_seq, this.actorTarget) <= input.after_seq) return;
    while (input && current()) {
      const answer = actorPage(pages?.(input) ?? await read('changes', { ...this.actorWindow(input), limit: 50 }), this.bootstrap, input);
      if (!current()) return;
      this.actorChanges(answer.items);
      const files = new Map(), fileWorkspaces = new Map(), taggedTopics = new Set(), taggedWorkspaces = new Set();
      for (const item of answer.items) {
        if (item.resource_kind === 'actors' && item.resource_id === this.bootstrap.instance_id && integer(item.version))
          this.invalidate('actors', item.version);
        if (item.resource_kind === 'dossier_move' && item.resource_id === this.topicId && integer(item.version)) this.invalidate('dossier_move', item.version);
        // Archive and Trash change which of this reader's asks can be reached from the topic bar.
        if (item.resource_kind === 'waiting' && item.resource_id === this.topicId) this.invalidate('topic', 0, false, item.version);
        if (item.resource_kind === 'whisper' && item.resource_id === this.topicId && integer(item.version)) this.invalidate('whisper:' + item.version, item.version);
        if (item.resource_kind === 'topic_links' && item.resource_id === this.topicId) this.invalidate('topic_links', item.seq);
        // A thumbs-up or go-ahead answer on a message (docs/thumbs.md): its key names the message.
        if (item.resource_kind === 'reaction' && typeof item.resource_id === 'string' && integer(item.version)) this.invalidate('reaction:' + item.resource_id, item.version);
        // A star, a stack's name, a join or a place in this topic (docs/reply-stacks.md): the topic's acts are read again.
        if (item.resource_kind === 'source_cover' && item.resource_id === this.topicId) this.invalidate('acts', 0, true);
        // A picture can become unavailable or come back without a cover write.
        if (item.resource_kind === 'file_carriers' && item.resource_id === this.topicId) this.invalidate('acts', 0, true);
        if (item.resource_kind === 'acts' && item.resource_id === this.topicId && integer(item.version)) this.invalidate('acts', item.version);
        // A message edited, by the person here or on another device (docs/message-edit.md): its key names the
        // message and the revision; a message this page has not loaded is read with its page.
        if (item.resource_kind === 'question' && typeof item.resource_id === 'string' && integer(item.version)) this.invalidate('question:' + item.resource_id, item.version);
        if (item.resource_kind === 'withdrawal' && typeof item.resource_id === 'string' && integer(item.version)) this.invalidate('withdrawal:' + item.resource_id, item.version);
        if (item.resource_kind === 'removal' && typeof item.resource_id === 'string' && integer(item.version)) this.invalidate('removal:' + item.resource_id, item.version);
        if (item.resource_kind === 'edit' && typeof item.resource_id === 'string' && integer(item.version)) this.invalidate('edit:' + item.resource_id, item.version);
        // Design-only changes leave the words and files cached by the rail intact.
        if (item.resource_kind === 'message_design' && typeof item.resource_id === 'string' && integer(item.version))
          this.invalidate('design:' + item.resource_id, item.version);
        if (item.resource_kind === 'edit_placement' && typeof item.resource_id === 'string' &&
            item.resource_id.startsWith(this.topicId + '/') && integer(item.version))
          this.invalidate('edit_placement:' + item.resource_id.slice(this.topicId.length + 1), item.version);
        if (item.resource_kind === 'answered_in') this.invalidate('answered_in:' + item.resource_id, item.seq);
        if (['edit', 'removal', 'withdrawal'].includes(item.resource_kind)) this.messageChange(item.resource_id, item.seq);
        // The person's private note or saved reply on a message changed, here or on another device (item 127,
        // docs/topic-reading.md): its key names the message, whose card says whether it has them.
        if (item.resource_kind === 'yours' && typeof item.resource_id === 'string' && integer(item.version)) this.invalidate('yours:' + item.resource_id, item.version);
        if (item.resource_kind === 'dossier_draft' && item.resource_id === this.topicId && integer(item.version))
          this.invalidate('dossier_draft', item.version);
        // The same bounded pair supplies links from messages, including whispers and moved dossiers.
        if (['file_tags', 'file_carriers', 'whisper', 'dossier_move'].includes(item.resource_kind)) files.set(item.resource_id, item.seq);
        if (['file_tags', 'memory_tags'].includes(item.resource_kind)) taggedTopics.add(item.resource_id);
        if (item.resource_kind === 'link_tags') taggedWorkspaces.add(item.resource_id);
        // A reader can miss file carrier events while outside a workspace.
        if (item.resource_kind === 'workspace') fileWorkspaces.set(item.resource_id, item.seq);
        // The edit session of one of the person's messages moved: a page editing it learns another device took it.
        if (item.resource_kind === 'edit_session' && typeof item.resource_id === 'string' && integer(item.version)) this.invalidate('edit_session:' + item.resource_id, item.version);
      }
      for (const [topic, seq] of files) this.fileChange(topic, seq);
      for (const [workspace, seq] of fileWorkspaces) this.fileWorkspaceChange(workspace, seq);
      if (taggedTopics.size || taggedWorkspaces.size) this.tagChange(taggedTopics, taggedWorkspaces);
      input = answer.has_more ? answer.continuation : null;
      if (!answer.has_more) {
        this.actorCheckpoint = copy(answer.checkpoint);
        this.actorRead(this.actorCheckpoint);
      }
    }
  }
  async readAt(epoch, name, args, readCause) {
    if (!this.current(epoch)) throw Object.assign(Error('Freshness read was superseded.'), { code: 'CLEANUP_DEFERRED' });
    let answer;
    try {
      answer = await this.read(options => {
        const request = readCause ? { ...options, readCause } : options;
        return name === 'bootstrap' ? this.api.bootstrap(request) : this.api.view(name, args, request);
      });
    } catch (error) {
      // Cleanup retains its normal deferral semantics. This read-only consumer
      // still needs the server refusal for visible delay and bounded backoff.
      throw error.code === 'CLEANUP_DEFERRED' && error.cause ? error.cause : error;
    }
    if (!this.current(epoch)) throw Object.assign(Error('Freshness read was superseded.'), { code: 'CLEANUP_DEFERRED' });
    return checkedView(answer, this.bootstrap.instance_id);
  }
  request({ refresh = false, retry = false, changes = true, contentChanged = false } = {}) {
    // A visible total can lose its proof before even the first read returns.
    if (contentChanged) {
      ++this.announcedContent;
      if (!this.disposed) this.contentPending();
    }
    if (!this.enabled || !this.visible || this.disposed || this.stopped && !retry) return Promise.resolve();
    if (retry) { this.stopped = false; this.failures = 0; }
    if (refresh) for (const { key, version } of this.refreshKeys()) this.invalidate(key, version, true);
    this.requested ||= changes; this.clearTimer();
    if (this.requested || this.continuation || this.dirty.size) this.trackLag();
    if (!this.running) {
      this.running = this.drain().finally(() => { this.running = null; this.schedule(this.delay ?? 500); });
    }
    this.schedule(this.delay ?? 500);
    return this.running;
  }
  retryLater(failure) {
    this.delay = failure.kind !== 'retry' ? 500 : Math.min(5000, 500 * 2 ** Math.min(this.failures++, 4) + Math.floor(this.random() * 100));
    if (failure.kind === 'retry' && this.failures === 1) this.contentPending();
    // Initial attempt plus two automatic retries precede a visible delay.
    if (failure.kind === 'defer' || failure.kind === 'retry' && this.failures >= 3) this.status(failure);
  }
  async refreshResource(key, captured, readView, current) {
    const cause = refreshCause(key);
    const read = (name, args) => readView(name, args, cause);
    if (!this.api?.readNotices) return this.refresh(key, captured.version, read, current, captured.actsVersion);
    let reads = this.reads.get(captured);
    if (!reads) {
      reads = new LiveReads(this.api.readNotices, read, () => current() && this.dirty.get(key) === captured);
      this.reads.set(captured, reads);
    }
    try {
      return await reads.run(view => this.refresh(key, captured.version, view, () => reads.active(), captured.actsVersion));
    } finally {
      if (!reads.waiting.size || this.dirty.get(key) !== captured || !current()) {
        reads.stop();
        this.reads.delete(captured);
      }
    }
  }
  async drain() {
    const epoch = this.epoch;
    const read = (name, args, cause) => this.readAt(epoch, name, args, cause);
    const current = () => this.current(epoch);
    this.delay = 500; this.settled = false;
    // Resources whose read failed in this pass with a failure worth retrying:
    // each waits for the next pass while the others are read, so one that
    // keeps failing never holds the rest up (item 54).
    const failed = new Map();
    let readingActor = false;
    try {
      while (current() && (this.requested || this.continuation || this.dirty.size)) {
        if (this.requested || this.continuation) {
          // An older continuation cannot classify an announcement that came
          // after its first read. Leave the next pass owed in that case.
          if (!this.continuation) {
            this.requested = false;
            this.classifyingContent = this.announcedContent;
          }
          const input = this.continuation ?? this.checkpoint;
          const args = { scope: { kind: 'topic', id: this.topicId }, limit: 50, cursor: input };
          if (this.topicKnowledge) args.topic_knowledge = true;
          const pages = !this.continuation && this.live?.changePages
            ? await this.live.changePages([args, this.actorWindow(this.actorCheckpoint)]) : null;
          if (!current()) return;
          const answer = changesPage(pages?.(input) ?? await read('changes', args), this.bootstrap, this.topicId, input);
          for (const item of answer.items) for (const entry of this.keys(item)) this.invalidate(entry.key, entry.version);
          // Recording every invalidation precedes checkpoint progress; resource
          // success is independent and failures remain in the dirty map.
          const unclassified = this.hasUnclassifiedContent();
          if (answer.has_more) this.continuation = copy(answer.continuation);
          else { this.checkpoint = copy(answer.checkpoint); this.continuation = null; }
          // A poll can advance ahead of the actor cursor without a Live announcement.
          if (!unclassified && this.hasUnclassifiedContent()) this.contentPending();
          readingActor = true;
          await this.readWhispers(read, current, pages);
          readingActor = false;
          if (!this.continuation && current() && this.actorCheckpoint?.after_seq >= this.checkpoint.after_seq) {
            this.classifiedContent = this.classifyingContent;
          }
          await this.yieldRead();
        }
        if (!current()) return;
        const entry = [...this.dirty.entries()].find(([key]) => !failed.has(key));
        if (!entry && failed.size) throw failed.values().next().value;
        if (entry) {
          const [key, captured] = entry;
          let complete;
          try { complete = await this.refreshResource(key, captured, read, current); }
          catch (error) {
            if (current() && this.dirty.get(key) !== captured) continue;
            if (!current() || readFailure(error).kind !== 'retry') throw error;
            failed.set(key, error); continue;
          }
          if (!current()) return;
          if (this.dirty.get(key) === captured) {
            this.dirty.delete(key);
            if (complete === false) this.dirty.set(key, captured);
          }
          await this.yieldRead();
        }
      }
      if (current()) {
        this.failures = 0; this.settled = true;
        this.clearLag();
        this.status({ kind: 'current', message: '' });
      }
    } catch (error) {
      if (!current()) return;
      const failure = readFailure(error);
      if (failure.kind === 'authority') {
        await this.stopAuthority(failure);
      } else if (failure.kind === 'resync') {
        this.changeGap();
        try {
          const b = await read('bootstrap');
          if (!sameBinding(bindingOf(b), bindingOf(this.bootstrap))) {
            await this.stopAuthority({ ...failure, kind: 'authority' }); return;
          }
          if (!supportsAdmission(b)) { this.stopped = true; this.status({ kind: 'diagnostic', message: 'Automatic updates need the updated server. Reload this page to see newer messages.' }); return; }
          const baseline = changesPage(await read('changes', { scope: { kind: 'topic', id: this.topicId }, limit: 50 }), this.bootstrap, this.topicId);
          // A topic-only refusal does not erase still-available private
          // changes, such as edits to messages the page already shows.
          let actor = this.actorCheckpoint;
          if (actor && (readingActor || actor.after_seq > baseline.checkpoint.after_seq))
            actor = actorPage(await read('changes', { scope: actorScope(this.bootstrap), limit: 50 }), this.bootstrap).checkpoint;
          await this.rebuild(read, current);
          if (!current()) return;
          this.checkpoint = copy(baseline.checkpoint); this.continuation = null; this.requested = true;
          if (actor) {
            this.actorCheckpoint = copy(actor);
            this.actorRead(this.actorCheckpoint);
          }
        } catch (resyncError) {
          if (!current()) return;
          const result = readFailure(resyncError);
          if (result.kind === 'forbidden') { await this.stopDenied(result, read, current); return; }
          if (result.kind === 'authority') { await this.stopAuthority(result); return; }
          if (['retry', 'defer', 'superseded'].includes(result.kind)) this.retryLater(result);
          else { this.stopped = true; this.status(result); }
        }
      } else if (failure.kind === 'forbidden') {
        await this.stopDenied(failure, read, current);
      } else if (['retry', 'defer', 'superseded'].includes(failure.kind)) {
        this.retryLater(this.reads.size ? { ...failure, message: '' } : failure);
      } else { this.stopped = true; this.clearTimer(); this.status(failure); }
    } finally {
      if (this.stopped) { this.interrupt(); this.clearLag(); }
      // A command/recovery probe may have learned the new authority first.
      // Epoch cancellation stays quiet; an actual changed binding does not.
      if (!this.disposed && !this.stopped && !this.bindingMatches()) {
        await this.stopAuthority({ kind: 'authority', code: 'AUTHORITY_CHANGED', message: 'The runtime authority changed.' });
      }
    }
  }
}

export function memoryStarVersions(items) {
  const stars = new Map();
  let statusAll = false;
  for (const item of items ?? []) {
    if (!item || typeof item.resource_id !== 'string' || !item.resource_id) continue;
    if (item.resource_kind === 'memory_star' && integer(item.version) && item.version > 0) {
      stars.set(item.resource_id, Math.max(stars.get(item.resource_id) ?? 0, item.version));
    } else if (item.resource_kind === 'workspace') {
      statusAll = true;
    }
  }
  if (statusAll) stars.statusAll = true;
  return stars;
}

export const hasActorPageSignals = stars =>
  stars === null || Boolean(stars && (stars.size || stars.statusAll));

export class ActorStarChanges {
  constructor({ bootstrap, read, current = () => true, binding = () => bootstrap }) {
    Object.assign(this, { bootstrap, readView: read, current, binding });
    this.enabled = supportsAdmission(bootstrap);
    this.cursor = null;
    this.bindingKey = null;
    this.initialized = false;
  }
  observe(event) {
    if (event?.state === 'live') this.cursor = null;
  }
  identity() { return JSON.stringify(bindingOf(this.binding())); }
  async read(cursor = null) {
    const binding = this.binding(), scope = { kind: 'actor', id: binding.actor };
    return scopedChangesPage(await this.readView('changes', { scope, limit: 50, ...(cursor ? { cursor } : {}) }), binding, scope, cursor);
  }
  async baseline() {
    if (!this.enabled) return false;
    this.baselining ??= (async () => {
      const identity = this.identity();
      const page = await this.read();
      if (!this.current() || identity !== this.identity()) return false;
      this.cursor = copy(page.checkpoint);
      this.bindingKey = identity;
      this.initialized = true;
      return true;
    })().finally(() => { this.baselining = null; });
    return this.baselining;
  }
  async next() {
    if (!this.enabled) return { stars: undefined, accept() {} };
    if (this.bindingKey !== this.identity()) this.cursor = null;
    if (!this.cursor) {
      await this.baseline();
      return { stars: null, accept() {} };
    }
    const identity = this.identity(), items = [];
    let cursor = this.cursor, page;
    try {
      do {
        page = await this.read(cursor);
        if (!this.current() || identity !== this.identity()) return { stars: new Map(), accept() {} };
        items.push(...page.items);
        cursor = page.continuation;
      } while (page.has_more);
    } catch (error) {
      if (readFailure(error).kind === 'resync') {
        this.cursor = null;
        await this.baseline().catch(() => false);
        return { stars: null, accept() {} };
      }
      throw error;
    }
    const checkpoint = copy(page.checkpoint);
    return {
      stars: memoryStarVersions(items),
      accept: () => { if (this.current() && identity === this.identity()) this.cursor = checkpoint; },
    };
  }
}
