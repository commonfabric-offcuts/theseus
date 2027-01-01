import { pinTarget } from './pin-targets.mjs';

// All entry points for a pin share the same uncertain command receipt.
const attempts = new Map(), inFlight = new Set();
const unconfirmed = 'Unconfirmed. Choose the same action to check it again.';

export async function writePin({ bootstrap, api }, signal, current, topicId, pin, pinned) {
  if (!current()) return;
  const { instance_id, actor, authority: binding } = bootstrap;
  const authority = { authority_id: binding.authority_id, authority_epoch: binding.authority_epoch };
  const target = pinTarget(topicId, pin), args = { kind: pin.kind, pinned };
  const scope = JSON.stringify([instance_id, actor, authority, target, pin.kind]);
  if (inFlight.has(scope)) return;
  const key = JSON.stringify([scope, pinned]);
  const request = attempts.get(key) ?? { v: 1, instance_id, kind: 'topic_pin.set',
    target, args, operation_id: crypto.randomUUID(), expected: { authority } };
  inFlight.add(scope);
  attempts.set(key, request);
  try {
    let receipt;
    try { receipt = await api.command(request, { signal, whileBusy: current }); }
    catch { throw Error(unconfirmed); }
    if (receipt?.operation_id !== request.operation_id || receipt.instance_id !== instance_id ||
        receipt.kind !== request.kind || receipt.recorded !== true) throw Error(unconfirmed);
    if (receipt.status === 'rejected' && receipt.error?.code && receipt.result === null) {
      attempts.delete(key);
      throw Error(receipt.error.message || 'Couldn’t save the pin change.');
    }
    if (receipt.status !== 'committed' || receipt.error || typeof receipt.result?.changed !== 'boolean' ||
        Object.entries({ ...target, ...args }).some(([field, value]) => receipt.result[field] !== value)) {
      throw Error(unconfirmed);
    }
    attempts.delete(key);
    attempts.delete(JSON.stringify([scope, !pinned]));
    if (current() && globalThis.window) {
      const event = new CustomEvent('clew:pins', { detail: topicId });
      event.pinChange = { pin, pinned, changed: receipt.result.changed };
      window.dispatchEvent(event);
    }
    return receipt.result;
  } finally {
    inFlight.delete(scope);
  }
}
