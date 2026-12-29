const views = ['cards', 'chat'];
const counts = [5, 7, 15, 30];

export function learnDefaults(paging, value) {
  if (!value || !views.includes(value.default_view) || !counts.includes(value.reply_count) ||
      !Number.isSafeInteger(value.default_revision) ||
      value.default_revision < (paging.preferences?.default_revision ?? 0)) return false;
  const { default_view, default_revision, reply_count } = value;
  paging.preferences = { default_view, default_revision, reply_count };
  paging.chatFill?.changed();
  return true;
}

export function defaultChoices({ default_view, reply_count }, save) {
  return [
    ...views.map(view => ({ key: 'new-' + view, label: view === 'chat' ? 'New dossiers as Chat' : 'New dossiers as Cards',
      glyph: view === 'chat' ? 'conversation' : 'stack', checked: view === default_view,
      act: () => view !== default_view && save({ view }) })),
    ...counts.map(count => ({ key: 'recent-' + count, label: 'Show ' + count + ' recent replies in Chat',
      glyph: 'latest', checked: count === reply_count, act: () => count !== reply_count && save({ count }) })),
  ];
}

// Retain an unanswered operation for a retry of the same choice. A different
// choice still competes at the original revision, so it cannot overwrite a
// commitment whose receipt we lost.
export function defaultRequest(paging, args, instance_id, { authority_id, authority_epoch }, operationId) {
  const { default_revision } = paging.preferences;
  const last = paging.pendingDefault;
  if (last?.expected.default_revision === default_revision && last.args.view === args.view &&
      last.args.count === args.count && last.expected.authority.authority_id === authority_id &&
      last.expected.authority.authority_epoch === authority_epoch) return last;
  return paging.pendingDefault = {
    v: 1, instance_id, operation_id: operationId(), kind: 'dossier_defaults.set',
    target: { topic_id: paging.topicId }, args, expected: { default_revision, authority: { authority_id, authority_epoch } },
  };
}

export function receiveDefault(paging, request, receipt) {
  if (request !== paging.pendingDefault || receipt?.instance_id !== request.instance_id ||
      receipt.operation_id !== request.operation_id || receipt.kind !== request.kind ||
      receipt.recorded !== true || !['committed', 'rejected'].includes(receipt.status)) return false;
  const result = receipt.result;
  if (receipt.status === 'rejected') { paging.pendingDefault = null; return false; }
  if (!result || result.default_revision !== request.expected.default_revision + Number(result.changed) ||
      request.args.view && result.default_view !== request.args.view ||
      request.args.count && result.reply_count !== request.args.count || !learnDefaults(paging, result)) return false;
  paging.pendingDefault = null;
  return true;
}
