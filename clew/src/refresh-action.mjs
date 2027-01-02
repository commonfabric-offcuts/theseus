import { refreshRequest } from '../../web/cover-refresh.mjs';
import { checkedView } from '../../web/freshness.mjs';

export function messageTarget(item) {
  if (!item || item.withdrawal || item.removal || item.withheld) return null;
  return { type: 'message', id: item.id, revision: item.revision,
    refresh: item.acts?.message_refresh, refresh_revision: item.acts?.message_refresh_revision };
}

export function pinRequest(pin) {
  if (pin.gone || pin.moved) return null;
  if (pin.kind === 'picture') return messageTarget(pin.update_message);
  if (pin.kind === 'message' && pin.sent_ms != null) return { type: 'message', id: pin.id,
    revision: pin.refresh?.observed_revision, refresh: pin.refresh, refresh_revision: pin.refresh_revision };
  if (pin.kind === 'cover' || pin.kind === 'dossier') return { type: 'cover', id: pin.root_id,
    refresh: pin.refresh, refresh_revision: pin.refresh_revision };
  return null;
}

// All Clew entry points share the web journal's single flight, persisted
// envelope and receipt checks. Give it the observed confirmation identity.
// Clew owns the pending phase because a quiet pending request can be retried.
export function clewRequest(doc, target) {
  const owner = refreshRequest(doc, { ...target, refresh: { operation_id: target.refresh?.operation_id } });
  if (!owner) return null;
  return { send: owner.send, state() {
    const state = owner.state();
    return { ...state, pending: state.pending || target.refresh?.state === 'pending' };
  } };
}

export function openForRefresh({ topic, outcomeTarget }) {
  return !topic.archived && !topic.replaced_by && outcomeTarget?.word !== 'reached';
}

function available(person) {
  return person?.kind === 'agent' && person.enabled && person.receiving !== false && !person.seat_ended;
}

// Pin summaries carry the refresh revision, not the current cover revision.
// A Done mark can advance the latter while leaving this exact request quiet.
export function currentCover(target, current, topic) {
  if (current.topic_id !== topic || current.message_id !== target.id || current.root_id !== target.id ||
      current.refresh?.request_id !== target.refresh?.request_id || !Number.isSafeInteger(current.cover_revision)) return null;
  return { ...target, revision: current.cover_revision, refresh: current.refresh, refresh_revision: current.refresh_revision };
}

export function refreshActions(signal, { api, bootstrap }, views, tell, redraw) {
  const read = async (name, args, background = false) => checkedView(await api.view(name, args, background ?
    { signal, readClass: 'background', quietBusy: true, retryBusy: false } :
    { signal, readClass: 'foreground', retryBusy: 'opening', whileBusy: () => !signal.aborted }), bootstrap.instance_id);
  // The topic header is readable by topic-only participants. They cannot
  // necessarily read the parent workspace. Outcome closure archives its
  // topics, and reaching a target is reported separately in that header.
  const checked = new Map(), covers = new Map(), authors = new Map();
  async function eligible(ids, cover, background) {
    const topic_id = views().topic.id;
    if (cover) {
      const result = await read('dossier_selection', { topic_id, message_ids: ids }, background);
      return new Map(result.items.filter(item => result.topic_id === topic_id && item.cover_refresh_eligible)
        .map(item => [item.message_id, item.cover_revision]));
    }
    // A global directory entry doesn't establish the author's topic access.
    const result = await read('topic_mention_recipients', { topic_id, tokens: ids, excluded: [] }, background);
    return new Map(result.actors.filter(item => item.kind === 'agent' && item.reachable).map(item => [item.id, true]));
  }
  const check = async (batch, cover) => {
    if (signal.aborted) return;
    const rows = [...batch.values()];
    batch.clear();
    while (!signal.aborted && rows.length) {
      const group = rows.splice(0, 32);
      const ids = group.map(entry => entry.id);
      try {
        const allowed = await eligible(ids, cover, true);
        if (signal.aborted) return;
        for (const entry of group) {
          entry.allowed = allowed.has(entry.id);
          entry.until = Date.now() + 60_000;
        }
        redraw();
      } catch {
        // A failed background check cannot authorize a write. Try on a
        // later live update or clock tick, never loop on a busy response.
        for (const entry of group) {
          entry.allowed = false;
          entry.until = Date.now() + 5000;
        }
        if (!signal.aborted) redraw();
      }
    }
  };
  const coverKey = request => 'cover:' + request.request_id + ':' + request.state;
  function permitted(target, person) {
    const { topic } = views();
    if (!openForRefresh(views())) return false;
    const cover = target.type === 'cover';
    if (!cover && person) return available(person);
    // An agent outside the active roster can still be the writer. For
    // covers, Core resolves the writer and any coordinator fallback.
    const id = cover ? target.id : target.refresh.recipient;
    const batch = cover ? covers : authors;
    const key = cover ? coverKey(target.refresh) : 'agent:' + id;
    const stamp = JSON.stringify([topic.coordinator_id, person?.enabled, person?.receiving, person?.seat_ended]);
    let entry = checked.get(key);
    if (entry?.stamp !== stamp || entry.until <= Date.now()) {
      const allowed = entry?.stamp === stamp && entry.allowed;
      // Paged menus can await the same batched check as the visible status lines.
      const ready = batch.values().next().value?.ready ?? Promise.resolve().then(() => check(batch, cover));
      entry = { id, stamp, allowed, until: Infinity, ready };
      checked.set(key, entry);
      batch.set(id, entry);
    }
    return entry.allowed;
  }
  async function send(doc, target, stillCurrent, reload) {
    if (!target || signal.aborted) return;
    try {
      if (target.type === 'cover' && target.revision == null) {
        const current = await read('dossier_cover', { message_id: target.id });
        if (signal.aborted) return;
        target = currentCover(target, current, views().topic.id);
        if (!target) return tell('The cover changed. Read the current cover before asking again.');
      }
      if (target.refresh) {
        const cover = target.type === 'cover';
        const id = cover ? target.id : target.refresh.recipient;
        const allowed = await eligible([id], cover, false);
        if (signal.aborted) return;
        if (!allowed.has(id) || cover && allowed.get(id) !== target.revision) {
          checked.clear();
          redraw();
          return tell('The piece or its writer changed. Please check the latest version.');
        }
      }
      if (reload && !await reload()) return;
      if (signal.aborted || !openForRefresh(views()) || !stillCurrent(target)) return;
      const request = clewRequest(doc, target);
      if (!request) return tell('Read the current revision before asking for an update.');
      await request.send();
      const { error } = request.state();
      if (error && !signal.aborted) tell(error);
    } catch {
      if (!signal.aborted) tell('Could not confirm the current request. Please try again.');
    }
  }
  return { permitted, send, coverCheck: request => request && checked.get(coverKey(request))?.ready };
}
