import { passiveRead } from './passive-read.mjs';
import { arrangeItems, orderOf } from '../../web/outline-order.mjs';
import { changeWindows, checkedView, readFailure, scopedChangesPage } from '../../web/freshness.mjs';
import { readTopicOpening } from '../../web/topic-opening.mjs';
import { TopicViews } from '../../web/topic-views.mjs';
import { TOPIC_RECORD_BUDGET } from '../../web/topic-working-set.mjs';
import { reloader } from '../../web/live.mjs';
import { openingReadOptions } from './opening-retry.mjs';

// A topic opening is a sparse set of dossier previews. Its dossier cursor
// cannot be used as a cursor for a contiguous topic_messages read.
export function admitOpening(bootstrap, topicId, opening) {
  const page = opening?.feed;
  if (!page || opening.header.topic.id !== topicId || page.topic_id !== topicId ||
      !Number.isSafeInteger(page.newest_seq) || page.newest_seq < 0 ||
      page.items.some(item => item.seq > page.newest_seq)) throw Error('Invalid topic opening.');
  // The opening can already contain more than eight separate runs
  // (opener, six attention previews and two recent replies). Use the
  // same 300-record ceiling as subsequent sparse thread pages.
  const views = new TopicViews({ instanceId: bootstrap.instance_id, reader: bootstrap.actor,
    topicId, window: () => ({ maxRuns: TOPIC_RECORD_BUDGET }) });
  if (!views.messagesPage({ ...page, next_cursor: null }, { initial: true, sparse: true, draw: false })) {
    throw Error('Could not admit this topic.');
  }
  // A sparse preview can prove a lower bound without reading old replies.
  views.threadSizes = new Map((page.dossiers ?? []).map(row => [row.root_id,
    row.message_cursor == null ? 0 : (row.reply_total ?? Infinity) + 1]));
  views.threadCounts = page.counts;
  views.threadCursor = page.next_cursor;
  views.newest = page.newest_seq;
  views.topic = opening.header.topic;
  views.participants = opening.header.participants;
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
export function reader({ api, bootstrap, live, topicId, messageId, selection, signal: visit,
  changed, prepare, preview, pinsChanged, pinnedSource, confirmed, openingRetries, waiting, read = readTopicOpening }) {
  let state;
  async function update({ signal }, direct) {
    if (signal.aborted) return;
    const initial = !state;
    const account = api?.peopleCheckVersion;
    const options = initial || direct ? { signal, readClass: 'foreground',
      ...(initial && openingRetries && openingReadOptions) } : passiveRead(signal);
    if (state && !direct) {
      const follow = followOpening(api, bootstrap, live, topicId, options, pinsChanged, pinnedSource);
      const cursors = await follow(state);
      if (signal.aborted) return;
      if (cursors) {
        state.cursors = cursors;
        return;
      }
    }
    const opening = await read(api, bootstrap, topicId, initial || direct ? {
      ...options, ...(!options.singleRead && { retryBusy: 'opening', whileBusy: () => !signal.aborted }),
    } : options, undefined, messageId);
    if (signal.aborted) return;
    if (!Number.isSafeInteger(opening?.commit) || opening.commit < 0) throw Error('The topic could not be confirmed.');
    // A reload can skip the entire private window, or advance past its
    // right edge. Invalidate after the new snapshot, even on a resync.
    if (!initial) pinsChanged?.(new Set(['reload']));
    if (state && opening.commit <= state.commit) return;
    const views = admitOpening(bootstrap, topicId, opening);
    // The current visit can show a confirmed contiguous arrival while we
    // re-read held cards. Neither checkpoint moves until the full update.
    if (!initial && preview && !api.signedOut && !api.peopleChecking && account === api.peopleCheckVersion) {
      preview(views, opening);
    }
    // A selected reply stays in the sparse set, even when it has aged
    // out of the preview. Only the initial deep link moves the viewport.
    const pinned = messageId || (!initial || views.threadCounts?.open !== 0) && selection?.id;
    if (pinned && !views.messages.has(pinned)) {
      const page = checkedView(await api.view('topic_messages', { topic_id: topicId, message_ids: [pinned] },
        options), bootstrap.instance_id);
      if (signal.aborted) return;
      if (!messageId && page.items?.length === 0) {
        selection.remember(null);
      } else if (page.items?.length !== 1 || page.items[0].id !== pinned ||
          !views.messagesPage(page, { anchored: true, sparse: true, cursor: Number.MAX_SAFE_INTEGER, draw: false }) ||
          !views.messages.has(pinned)) throw Error('This message is unavailable.');
    }
    if (prepare) await prepare(views, initial, options);
    if (signal.aborted || state && opening.commit <= state.commit) return;
    changed({ views, opening, initial });
    state = { commit: opening.commit, version: views.topic.version, ids: views.messages,
      cursors: [opening.checkpoint, opening.actorCheckpoint] };
  }

  async function load(owner, direct) {
    const { signal } = owner;
    try {
      try { await update(owner, direct); }
      catch (error) {
        // Only retry once, after the same reader has been confirmed.
        if (signal.aborted || !error.renewal || !await error.renewal) throw error;
        await update(owner, direct);
      }
      if (!signal.aborted) confirmed?.();
    } catch (error) {
      if (!signal.aborted) throw error;
    }
  }

  function start() {
    const controller = new AbortController();
    const signal = AbortSignal.any([visit, controller.signal]);
    const owner = { controller, signal, opening: openingRetries?.(signal, waiting) };
    owner.load = direct => {
      if (state || !owner.opening) return load(owner, direct);
      if (owner.openingRefusal) throw owner.openingRefusal;
      return owner.opening.read(() => load(owner, direct)).catch(error => {
        owner.openingRefusal = error;
        throw error;
      });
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
  const refresh = () => current.openingRefusal ? Promise.resolve() : current.passive();
  refresh.foreground = () => {
    const pending = !state && current.opening?.retry();
    if (pending) return pending;
    current.controller.abort();
    current = start();
    current.direct = current.load(true);
    return current.direct;
  };
  return refresh;
}
