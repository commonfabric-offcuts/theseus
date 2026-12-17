// Core can commit an invitation before the local sign-in file is written.
// In that case we know which card to show, but still owe the same request.
export const confirmedAgent = record => record?.receipts?.agent?.result ?? record?.invitation;

// The Team page can resume a confirmed card without loading the creation
// editor on every visit. Keep the same per-tab, authority and topic boundary.
export function agentCreationRecord(bootstrap, workspace, topicId, storage = sessionStorage) {
  const { authority_id, authority_epoch } = bootstrap.authority;
  const scope = { instance: bootstrap.instance_id, actor: bootstrap.actor, authority: { authority_id, authority_epoch } };
  const keyFor = (...place) => 'theseus-agent-creation:' + JSON.stringify([scope, workspace, ...place]);
  const teamKey = keyFor();
  const key = topicId ? keyFor(topicId) : teamKey;
  const record = JSON.parse(storage.getItem(key) ?? 'null');
  // Earlier topic views saved drafts under the outcome key alone.
  if (topicId && !record) {
    const legacy = JSON.parse(storage.getItem(teamKey) ?? 'null');
    if (legacy && (!legacy.topicId || legacy.topicId === topicId)) return { scope, key: teamKey, record: legacy };
  }
  return { scope, key, record };
}
