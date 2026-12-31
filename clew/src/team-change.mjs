// Hold an uncertain command, including its original revision, across
// same-session visits. Checking a lost receipt must not issue a new add.
const pending = new Map();

export function membershipChanges({ api, bootstrap, topicId, signal }) {
  const { instance_id, actor } = bootstrap;
  const { authority_id, authority_epoch } = bootstrap.authority;
  const authority = { authority_id, authority_epoch };
  const scope = JSON.stringify([instance_id, actor, authority, topicId]);
  async function change(header, id, present, epoch) {
    let request = pending.get(scope);
    const checking = Boolean(request);
    if (!request) {
      const { topic, participants } = header;
      const existing = participants.find(person => person.actor_id === id);
      if (topic.id !== topicId || !Number.isSafeInteger(topic.version) ||
          (present ? existing : !topic.reader_manages || !Number.isSafeInteger(epoch) || existing?.epoch !== epoch))
        throw Error('The team changed. Check the list before trying again.');
      request = { v: 1, instance_id, operation_id: crypto.randomUUID(), kind: 'participation.set',
        target: { topic_id: topicId }, expected: { authority, topic_revision: topic.version },
        args: { actor_id: id, present } };
      pending.set(scope, request);
    } else if (id !== request.args.actor_id || present !== request.args.present) {
      throw Error('Check the previous change first.');
    }
    const check = () => api.view('operation', { operation_id: request.operation_id }, { signal }).catch(() => null);
    let receipt = checking ? await check() : null;
    if (!receipt?.recorded) {
      signal.throwIfAborted();
      try { receipt = await api.command(request, { signal }); }
      catch (error) { receipt = error.details; }
    }
    signal.throwIfAborted();
    if (receipt?.instance_id !== instance_id || receipt.kind !== request.kind ||
        receipt.operation_id !== request.operation_id || receipt.recorded !== true) throw Error('Missing receipt.');
    if (receipt.status === 'rejected' && receipt.error?.code && receipt.result === null) {
      pending.delete(scope);
      throw Error(receipt.error.code === 'REVISION_CONFLICT' ?
        'The team changed. Check the list before trying again.' : 'This change wasn’t allowed.');
    }
    const result = receipt.result;
    if (receipt.status !== 'committed' || receipt.error || result?.topic_id !== topicId ||
        result.actor_id !== id || result.present !== present || !Number.isSafeInteger(result.epoch) ||
        !(result.version > request.expected.topic_revision)) throw Error('Invalid receipt.');
    pending.delete(scope);
    return result;
  }
  return { change, outstanding: () => pending.get(scope)?.args };
}
