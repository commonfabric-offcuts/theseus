import { refreshQueue } from './refresh.mjs';
import { timingCall } from '../../web/action-timing.mjs';
import { arrangeItems, orderOf } from '../../web/outline-order.mjs';
import { changeWindows, checkedView, readFailure, scopedChangesPage } from '../../web/freshness.mjs';
import { readTopicOpening } from '../../web/topic-opening.mjs';
import { TopicViews } from '../../web/topic-views.mjs';
import { TOPIC_RECORD_BUDGET } from '../../web/topic-working-set.mjs';
import { reloader } from '../../web/live.mjs';
import { openingReadOptions } from './opening-retry.mjs';

// A busy server, broken connection or access refusal is not evidence
// that the combined view is unusable. Keep the original retry/guard path.
function unusable(error) {
  if (!error || error.status >= 500 || [401, 403, 404, 429].includes(error.status) || error.renewal) return false;
  return ['UNKNOWN_VIEW', 'INVALID_ARGUMENT', 'VIEW_TOO_LARGE', 'INVALID_FRESHNESS_VIEW',
    'INVALID_DOSSIER_POSITIONS'].includes(readFailure(error).code) ||
    error.status === 200 && error.cause instanceof SyntaxError;
}

// These reads do not share a transaction. Start BOTH windows before
// asking for content. The next Live or polling pass replays from here,
// including private deliveries between the feed read and its arrival.
async function ordinaryOpening(api, bootstrap, topicId, options) {
  const read = async (name, args, readOptions = options) =>
    checkedView(await api.view(name, args, readOptions), bootstrap.instance_id);
  const baselines = new AbortController();
  const baselineOptions = { ...options, signal: AbortSignal.any([options.signal, baselines.signal]) };
  const baseline = async scope =>
    scopedChangesPage(await read('changes', { scope, limit: 50 }, baselineOptions), bootstrap, scope);
  const windows = [
    baseline({ kind: 'topic', id: topicId }), baseline({ kind: 'actor', id: bootstrap.actor }),
  ];
  let topic, actor;
  try {
    [topic, actor] = await Promise.all(windows);
  } catch (error) {
    // Retire the sibling before a retry starts another pair of windows.
    baselines.abort();
    await Promise.allSettled(windows);
    throw error;
  }
  options.signal.throwIfAborted();
  const header = await read('topic', { topic_id: topicId });
  if (header.topic?.id !== topicId || !['topic', 'conversation'].includes(header.topic.kind) ||
      typeof header.topic.workspace_id !== 'string' || !Number.isSafeInteger(header.topic.version) ||
      header.summary?.topic_id !== topicId ||
      !Array.isArray(header.participants)) throw invalidOpening('Invalid topic header.');
  options.signal.throwIfAborted();
  const feed = await read('topic_dossiers', { topic_id: topicId, limit: 8 });
  if (!Number.isSafeInteger(feed.commit_seq) || feed.commit_seq < 0 ||
      feed.relevant_versions?.topic !== header.topic.version || !Array.isArray(feed.dossiers) ||
      feed.dossiers.length > 8 || !Array.isArray(feed.items) || feed.items.length > bootstrap.limits.page_max ||
      feed.items.some(item => item?.topic_id !== topicId) ||
      feed.next_cursor != null && (!Array.isArray(feed.next_cursor) || !feed.dossiers.length) ||
      feed.dossiers.some(row => !row?.root_id || typeof row.root_id !== 'string' ||
        row.message_cursor != null && (!Number.isSafeInteger(row.message_cursor) || row.message_cursor < 1))) {
    throw invalidOpening('Invalid topic feed.');
  }
  return { header, feed, commit: feed.commit_seq, checkpoint: topic.checkpoint, actorCheckpoint: actor.checkpoint };
}

const invalidOpening = message => Object.assign(Error(message), { code: 'INVALID_FRESHNESS_VIEW' });

// A topic opening is a sparse set of dossier previews. Its dossier cursor
// cannot be used as a cursor for a contiguous topic_messages read.
export function admitOpening(bootstrap, topicId, opening, rememberedIds) {
  const page = opening?.feed;
  if (!page || opening.header.topic.id !== topicId || page.topic_id !== topicId ||
      !Number.isSafeInteger(page.newest_seq) || page.newest_seq < 0 ||
      page.items.some(item => item.seq > page.newest_seq)) throw invalidOpening('Invalid topic opening.');
  // The opening can already contain more than eight separate runs
  // (opener, six attention previews and two recent replies). Use the
  // same 300-record ceiling as subsequent sparse thread pages.
  const views = new TopicViews({ instanceId: bootstrap.instance_id, reader: bootstrap.actor,
    topicId, window: () => ({ maxRuns: TOPIC_RECORD_BUDGET }) });
  if (!views.messagesPage({ ...page, next_cursor: null }, { initial: true, sparse: true, draw: false })) {
    throw invalidOpening('Could not admit this topic.');
  }
  // A sparse preview can prove a lower bound without reading old replies.
  views.threadSizes = new Map((page.dossiers ?? []).map(row => [row.root_id,
    row.message_cursor == null ? 0 : (row.reply_total ?? Infinity) + 1]));
  views.threadCounts = page.counts;
  views.threadCursor = page.next_cursor;
  views.newest = page.newest_seq;
  views.topic = opening.header.topic;
  views.participants = opening.header.participants;
  if (rememberedIds?.length && opening.remembered && views.threadCounts?.open !== 0) {
    try {
      const extra = opening.remembered;
      const allowed = new Set(rememberedIds), inFeed = new Set(page.items.map(item => item.seq));
      for (const item of extra.items) {
        if (rememberedIds.includes(item.id) || item.seq === views.newest) {
          allowed.add(item.id);
          allowed.add(item.stack_position?.root_id);
        }
      }
      if (extra.relevant_versions?.topic === views.topic.version &&
          (extra.membership_revision ?? 0) === views.membershipRevision && extra.next_cursor === null &&
          extra.items.every(item => allowed.has(item.id) && !views.messages.has(item.id) &&
            !inFeed.has(item.seq) && item.seq <= views.newest) &&
          views.messagesPage(extra, { anchored: true, sparse: true, cursor: Number.MAX_SAFE_INTEGER, draw: false })) return views;
    } catch { /* A bad optional page cannot invalidate the confirmed feed. */ }
    // Admission can mutate reading state before detecting a malformed card.
    return admitOpening(bootstrap, topicId, opening);
  }
  return views;
}

export function workingSet(views, count) {
  return { budget: TOPIC_RECORD_BUDGET, fullRecords: views.messages.size, canonicalDOM: count,
    loaded: [...views.messages.keys()], runs: new Set(views.runs.values()).size,
    gaps: views.windowGaps.length, hints: views.windowHints.size, pressure: views.windowPressure };
}

// Follow both of Core's opening cursors. Whispers and edits can arrive
// through the reader's private scope without moving the topic version.
// Advance the pair only after both windows finish. On a relevant change,
// the next confirmed opening itself supplies both new checkpoints.
function followOpening(api, bootstrap, live, topicId, options, pinsChanged, pinnedSource) {
  const { signal } = options;
  const windowFor = cursor => ({ scope: cursor.scope, cursor,
    ...(pinsChanged && cursor.scope.kind === 'actor' && { pin_topic: topicId }) });
  const read = args => api.view('changes', args, options);
  const batch = live && changeWindows(live, bootstrap, read);
  return async ({ cursors, version, ids }) => {
    const next = [], hits = new Set();
    try {
      const pages = await batch?.(cursors.map(windowFor));
      for (let cursor of cursors) {
        const { scope } = cursor;
        for (;;) {
          signal.throwIfAborted();
          const page = pages?.(cursor) ?? scopedChangesPage(
            await read({ ...windowFor(cursor), limit: 50 }), bootstrap, scope, cursor);
          for (const item of page.items) {
            if (item.pin_hit === true || pinnedSource?.(item)) hits.add(item.resource_kind);
            if (item.resource_kind === 'pin_workspace' && item.resource_id === topicId) hits.add('pin_workspace');
          }
          if (scope.kind === 'topic') {
            if (page.items.some(item => ['topic', 'workspace'].includes(item.resource_kind)) ||
                !page.has_more && page.covered_versions.topic !== version) return null;
          } else if (page.items.some(({ resource_id: id, resource_kind: kind }) =>
            // The editor owns draft receipts. Clew displays no note or
            // saved-reply marker ("yours") in its feed or thread lists.
            !['draft', 'dossier_draft', 'yours', 'pin_workspace'].includes(kind) &&
            (id === topicId || ids.has(id) || kind === 'edit_placement' && id.startsWith(topicId + '/')))) return null;
          if (!page.has_more) {
            next.push(page.checkpoint);
            break;
          }
          cursor = page.continuation;
        }
      }
      if (hits.size && !signal.aborted) pinsChanged?.(hits);
      return next;
    } catch (error) {
      if (readFailure(error).kind === 'resync') return null;
      throw error;
    }
  };
}

// Each save or Retry starts a new set of reads for this visit. Keep the
// last confirmed snapshot, but retire the old reads and their queued pass.
export function reader({ api, bootstrap, live, topicId, messageId, selection, remembered = [], signal: visit,
  changed, prepare, preview, pinsChanged, pinnedSource, refreshes = refreshQueue(api), warn, confirmed, openingRetries, waiting, read = readTopicOpening }) {
  let state;
  async function update(owner, direct, timing) {
    const { signal, passiveOwner } = owner;
    if (signal.aborted) return;
    if (owner.refusal) throw owner.refusal;
    owner.recovering = false;
    const initial = !state;
    const account = api?.peopleCheckVersion;
    const options = initial || direct ? { signal, readClass: 'foreground',
      ...(initial && openingRetries && openingReadOptions) } : passiveOwner.options;
    if (timing) options.timing = timing;
    if (state && !direct) {
      const follow = followOpening(api, bootstrap, live, topicId, options, pinsChanged, pinnedSource);
      const cursors = await follow(state);
      if (signal.aborted) return;
      if (cursors) {
        state.cursors = cursors;
        return;
      }
    }
    // Match the API's full-argument in-flight key for equal sets of saved IDs.
    // Explicit links still need the separate landing proof.
    const ids = initial ? [...new Set([selection?.id, ...remembered].filter(id =>
      typeof id === 'string' && id && id !== messageId && [...id].length <= 200 && !/[\x00-\x1f]/.test(id)))].slice(0, 8).sort() : [];
    let opening, views;
    try {
      opening = await read(api, bootstrap, topicId, { ...options, propagateOpeningErrors: true,
        ...(!options.singleRead && (initial || direct) ? { retryBusy: 'opening', whileBusy: () => !signal.aborted } : {}),
      }, undefined, messageId, ids);
    } catch (error) {
      if (!unusable(error)) throw error;
    }
    if (signal.aborted) return;
    if (Number.isSafeInteger(opening?.commit) && opening.commit >= 0) {
      try { views = admitOpening(bootstrap, topicId, opening, ids); }
      catch { /* The sparse preview did not pass message admission. */ }
    }
    const fallback = !views;
    if (fallback) {
      owner.recovering = true;
      opening = await ordinaryOpening(api, bootstrap, topicId, options);
      if (signal.aborted) return;
      views = admitOpening(bootstrap, topicId, opening);
    }
    // A reload can skip the entire private window, or advance past its
    // right edge. Invalidate after the new snapshot, even on a resync.
    if (!initial) pinsChanged?.(new Set(['reload']));
    if (state && opening.commit < state.commit) return;
    if (state && opening.commit === state.commit) {
      // An ordinary read's baselines can predate a delivery already
      // reflected in its feed. Retire them even when no repaint is due.
      state.cursors = [opening.checkpoint, opening.actorCheckpoint];
      return;
    }
    // The current visit can show a confirmed contiguous arrival while we
    // re-read held cards. Neither checkpoint moves until the full update.
    if (!fallback && !initial && preview && !api.signedOut && !api.peopleChecking && account === api.peopleCheckVersion) {
      preview(views, opening);
    }
    // A selected reply stays in the sparse set, even when it has aged
    // out of the preview. Only the initial deep link moves the viewport.
    const pinned = messageId || (!initial || views.threadCounts?.open !== 0) && selection?.id;
    // The ordinary feed has no landing proof. Confirm the link even
    // when a preview happens to contain a card with the requested ID.
    if (pinned && ((fallback && messageId) || !views.messages.has(pinned))) {
      const page = checkedView(await api.view('topic_messages', { topic_id: topicId, message_ids: [pinned] },
        options), bootstrap.instance_id);
      if (signal.aborted) return;
      if (!messageId && page.items?.length === 0) {
        selection.remember(null);
      } else if (page.items?.length !== 1 || page.items[0]?.id !== pinned ||
          page.items[0].topic_id !== topicId ||
          !views.messages.has(pinned) && !views.messagesPage(page, { anchored: true, sparse: true, cursor: Number.MAX_SAFE_INTEGER, draw: false }) ||
          !views.messages.has(pinned)) throw invalidOpening('This message is unavailable.');
    }
    if (prepare) await prepare(views, initial, options);
    if (signal.aborted || state && opening.commit <= state.commit) return;
    changed({ views, opening, initial });
    state = { commit: opening.commit, version: views.topic.version, ids: views.messages,
      cursors: [opening.checkpoint, opening.actorCheckpoint] };
  }

  async function load(owner, direct, timing) {
    const { signal } = owner;
    try {
      try { await update(owner, direct, timing); }
      catch (error) {
        // Only retry once, after the same reader has been confirmed.
        if (signal.aborted || owner.recovering || !error.renewal || !await error.renewal) throw error;
        await update(owner, direct, timing);
      }
      if (!signal.aborted) confirmed?.();
    } catch (error) {
      // A refused recovery must not restart on every Live echo.
      // Explicit Retry creates a new owner with fresh reads.
      const { kind, code } = readFailure(error);
      const denied = ['authority', 'forbidden', 'reconnect'].includes(kind) || code === 'NOT_FOUND' || error?.status === 404;
      if (owner.recovering && unusable(error) || (!state || owner.recovering) && denied) owner.refusal = error;
      if (!signal.aborted) {
        timingCall(timing, 'finish', 'failed', readFailure(error).unreached ? 'transport' : 'refused');
        throw error;
      }
    } finally { owner.passiveOwner.finish(); }
  }

  function start() {
    const controller = new AbortController();
    const signal = AbortSignal.any([visit, controller.signal]);
    const owner = { controller, signal, passiveOwner: refreshes.owner(signal, warn), opening: openingRetries?.(signal, waiting) };
    owner.load = (direct, timing) => {
      if (owner.refusal) throw owner.refusal;
      if (state || !owner.opening) return load(owner, direct, timing);
      return owner.opening.read(() => load(owner, direct, timing));
    };
    owner.passive = reloader(async () => {
      // A later arrival follows the new opening's checkpoints. The person
      // waiting for their receipt never waits for that background pass.
      if (owner.direct) await owner.direct.catch(() => {});
      if (!signal.aborted) await owner.load(false);
    });
    return owner;
  }
  let current = start();
  const refresh = () => current.passive();
  refresh.foreground = timing => {
    const pending = !state && current.opening?.retry();
    if (pending) return pending;
    current.controller.abort();
    current = start();
    timingCall(timing, 'watch', current.signal);
    current.direct = current.load(true, timing);
    return current.direct;
  };
  return refresh;
}
