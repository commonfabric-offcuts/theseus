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

export function available(person, views) {
  return person?.kind === 'agent' && person.enabled && person.receiving !== false && !person.seat_ended &&
    !views.topic.archived && !views.topic.replaced_by && views.outcomeTarget?.word !== 'reached';
}

// Pin summaries carry the refresh revision, not the current cover revision.
// A Done mark can advance the latter while leaving this exact request quiet.
export function currentCover(target, current, topic) {
  if (current.topic_id !== topic || current.message_id !== target.id || current.root_id !== target.id ||
      current.refresh?.request_id !== target.refresh?.request_id || !Number.isSafeInteger(current.cover_revision)) return null;
  return { ...target, revision: current.cover_revision, refresh: current.refresh, refresh_revision: current.refresh_revision };
}

export function refreshActions(signal, { api, bootstrap }, views, tell, redraw) {
  const read = async (name, args) => checkedView(await api.view(name, args,
    { signal, readClass: 'foreground', whileBusy: () => !signal.aborted }), bootstrap.instance_id);
  let checked;
  function permitted(person) {
    const view = views();
    if (!available(person, view)) return false;
    // Only quiet lines need this read. Share it across the visit's copies
    // and invalidate it when the topic header changes.
    if (checked?.topic !== view.topic) {
      const entry = checked = { topic: view.topic, open: false };
      const workspace_id = view.topic.workspace_id;
      read('workspace', { workspace_id }).then(({ workspace }) => {
        if (signal.aborted || checked !== entry) return;
        entry.open = workspace.id === workspace_id && workspace.end === null;
        if (entry.open) redraw();
      }).catch(() => { if (checked === entry) checked = null; });
    }
    return checked.open;
  }
  async function send(doc, target, stillQuiet) {
    if (!target || signal.aborted) return;
    try {
      if (target.type === 'cover' && target.revision == null) {
        const current = await read('dossier_cover', { message_id: target.id });
        if (signal.aborted) return;
        target = currentCover(target, current, views().topic.id);
        if (!target) return tell('The cover changed. Read the current cover before asking again.');
      }
      if (signal.aborted || !target || stillQuiet && !stillQuiet(target)) return;
      const request = clewRequest(doc, target);
      if (!request) return tell('Read the current revision before asking for an update.');
      await request.send();
      const { error } = request.state();
      if (error && !signal.aborted) tell(error);
    } catch {
      if (!signal.aborted) tell('Could not confirm the current request. Please try again.');
    }
  }
  return { permitted, send };
}
