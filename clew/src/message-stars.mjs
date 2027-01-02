// Reader and the message menu can both act on the same card. Keep a pending
// choice out of the feed's confirmed acts (including its folding decisions).
const sessions = new WeakMap();
function session(bootstrap) {
  if (!sessions.has(bootstrap)) sessions.set(bootstrap, { changes: new Map(), latest: new Map(), listeners: new Set() });
  return sessions.get(bootstrap);
}

export function watchStars(bootstrap, signal, paint) {
  const { listeners } = session(bootstrap);
  listeners.add(paint);
  signal.addEventListener('abort', () => listeners.delete(paint), { once: true });
}

export function starState(bootstrap, { id, acts }) {
  const changes = sessions.get(bootstrap)?.changes;
  const change = changes?.get(id);
  if (!change) return acts;
  // The live read can arrive before the receipt, including a newer choice
  // from another tab. A late refusal must never roll that choice back.
  if (acts?.star_revision > change.confirmed.star_revision ||
      (!change.request && acts?.star_revision === change.confirmed.star_revision)) {
    changes.delete(id);
    return acts;
  }
  return change.preview ?? change.confirmed;
}

export async function toggleStar({ bootstrap, api }, item, signal, current, tell, refresh) {
  const { id, topic_id } = item;
  const state = starState(bootstrap, item);
  if (!current() || state?.pending) return;
  if (!Number.isSafeInteger(state?.star_revision) || state.star_revision < 0 || typeof state.starred !== 'boolean') {
    return tell('Couldn’t verify the star. Refresh the message.');
  }
  const { instance_id, authority: { authority_id, authority_epoch } } = bootstrap;
  const { changes, latest, listeners } = session(bootstrap);
  const prior = changes.get(id)?.request;
  // Reuse the exact operation only on retry after an uncertain save.
  const request = prior?.expected.star_revision === state.star_revision ? prior :
    { v: 1, instance_id, operation_id: crypto.randomUUID(), kind: 'message.star', target: { message_id: id },
      args: { starred: !state.starred }, expected: { authority: { authority_id, authority_epoch }, star_revision: state.star_revision } };
  const change = { request, confirmed: state, preview: { starred: request.args.starred, pending: true } };
  const paint = () => { for (const listener of listeners) listener(id); };
  // A live read can settle the preview and enable another press before
  // this receipt arrives. Only the latest press owns the status message.
  latest.set(id, change);
  changes.set(id, change);
  paint();
  try {
    const receipt = await api.command(request, { signal, whileBusy: current });
    if (receipt?.operation_id !== request.operation_id || receipt.instance_id !== instance_id ||
        receipt.kind !== request.kind || receipt.recorded !== true) throw Error('No receipt');
    const result = receipt.result;
    if (receipt.status === 'committed' && !receipt.error && result?.message_id === id &&
        result.topic_id === topic_id && result.starred === request.args.starred &&
        result.star_revision === state.star_revision + 1) {
      change.confirmed = result;
    } else if (receipt.status !== 'rejected' || !receipt.error?.code || result !== null) {
      throw Error('Wrong receipt');
    }
    change.request = null;
    if (current() && latest.get(id) === change) {
      tell(result ? 'Saved' : 'Couldn’t save the star. ' + (receipt.error.message || 'Check the latest version.'));
      void refresh();
    }
  } catch {
    if (current() && changes.get(id) === change) tell('Unconfirmed. Couldn’t verify the star. Try again to check.');
  } finally {
    if (latest.get(id) === change) latest.delete(id);
    change.preview = null;
    paint();
  }
}
