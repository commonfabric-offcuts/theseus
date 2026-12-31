// One request at a time. The opening is private until publication. A lost
// response at either step must replay only that step, with the same identity.
export function creation({ bootstrap, api }, signal, { workspace, name, folder }) {
  const { instance_id, authority: { authority_id, authority_epoch } } = bootstrap;
  const request = (kind, target, args, expected = {}) => ({
    v: 1, instance_id, kind, target, args, operation_id: crypto.randomUUID(),
    expected: { ...expected, authority: { authority_id, authority_epoch } },
  });
  const identity = prefix => prefix + crypto.randomUUID().replaceAll('-', '');
  const topic = !folder && identity('t-');
  let step = folder
    ? request('folder.create', { workspace_id: workspace }, { name })
    : request('opening.save', { opening_id: identity('o-') }, {
      topic_id: topic, workspace_id: workspace, title: name, body: '', participants: [], attachments: [],
    }, { opening_revision: 0 });

  async function send() {
    signal.throwIfAborted();
    let answer;
    try { answer = await api.command(step, { signal, boundedBusy: true }); }
    catch (error) { answer = error.details; }
    if (answer?.instance_id !== instance_id || answer.operation_id !== step.operation_id ||
        answer.kind !== step.kind) throw Error('No receipt');
    // Core deliberately leaves INVALID_ARGUMENT unrecorded. It is safe
    // to correct the input, unlike a missing or mismatched response.
    if (answer.status === 'rejected' && answer.result === null && answer.error?.code &&
        (answer.recorded === true || answer.error.code === 'INVALID_ARGUMENT')) {
      throw Object.assign(Error('Creation refused'), { refused: true });
    }
    if (answer.recorded !== true || answer.status !== 'committed' || answer.error || !answer.result) throw Error('No confirmation');
    return answer.result;
  }
  return async () => {
    if (folder) {
      const saved = await send();
      if (saved.workspace_id !== workspace || !saved.folder?.id) throw Error('Wrong folder');
      return saved.folder.id;
    }
    if (step.kind === 'opening.save') {
      const saved = await send();
      if (saved.opening_id !== step.target.opening_id || saved.opening_revision !== 1 || saved.state !== 'open') {
        throw Error('Wrong opening');
      }
      step = request('opening.publish', step.target, {}, { opening_revision: saved.opening_revision });
    }
    const saved = await send();
    if (saved.opening_id !== step.target.opening_id || saved.topic?.id !== topic) throw Error('Wrong topic');
    return topic;
  };
}
