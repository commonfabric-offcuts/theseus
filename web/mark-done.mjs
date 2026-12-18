import { attemptOf, notTaken } from './api.mjs';
import { showDossierUndo } from './dossier-undo-notice.mjs';
import { checkedView } from './freshness.mjs';
import { dossierPreview } from './message-preview.mjs';

export const matchesDone = (position, done) => {
  const saved = position?.aside_done;
  if (!position?.below || position.trashed || !saved) return false;
  return done.manual ? saved.manual === true && saved.operation_id === done.operation_id
    : saved.ask_id === done.ask_id && saved.reply_id === done.reply_id;
};

export async function readDonePosition(read, instanceId, topicId, messageId) {
  const page = checkedView(await read('stack_positions', { topic_id: topicId, message_ids: [messageId] }), instanceId);
  if (page.topic_id !== topicId) return null;
  return page.items?.find(item => item.message_id === messageId)?.stack_position ?? null;
}

// A same-Ask acknowledgement can advance the revision of this Done aside.
// A different archive, a restore or a returning reply must keep its place.
export async function restoreDone({ write, read, revision, root, done, current }) {
  if (!current()) return null;
  try { return await write(revision); }
  catch (error) {
    const refusal = error.receipt ?? attemptOf(error)?.details;
    if (notTaken({ error, receipt: refusal }).kind !== 'conflict' || !current()) throw error;
    const latest = await read();
    if (!current() || latest?.root_id !== root || latest.aside_revision <= revision || !matchesDone(latest, done)) throw error;
    return write(latest.aside_revision);
  }
}

// The Reader, For You and popped-out covers can show an Ask whose feed
// isn't drawn. Capture the Core position there, even without a card to fly.
export async function prepareDetachedDone({ api, instanceId, authority, current, refresh, row, group, doneFiling }) {
  const read = (name, args) => api.view(name, args, { readClass: 'foreground' });
  let source, before;
  try {
    source = checkedView(await read('source', { source_ref: { kind: 'message', id: row.ask_id } }), instanceId);
    if (!current() || source.source_ref?.id !== row.ask_id || !source.topic_id) return null;
    before = await readDonePosition(read, instanceId, source.topic_id, row.ask_id);
  } catch {
    // An unavailable placement doesn't prevent recording the requested answer.
    return null;
  }
  if (!current() || !before || before.below || before.trashed) return null;
  const doc = group?.ownerDocument, root = before.root_id, topicId = source.topic_id;
  const latestPosition = () => readDonePosition(read, instanceId, topicId, root);
  return async ({ archived, choice, topic_id: topic, wiki_offer: wikiOffer }) => {
    if (!doc || !current() || topic !== topicId || archived.root_id !== root ||
        !Number.isSafeInteger(archived.aside_revision) || archived.aside_revision <= before.aside_revision) return;
    const done = { ask_id: row.ask_id, reply_id: choice.reply_id };
    let latest;
    try { latest = await latestPosition(); } catch { return; }
    if (!current() || !matchesDone(latest, done)) return;
    const title = before.name?.text || (source.dossier?.first && dossierPreview(source.dossier.first)) ||
      dossierPreview(source) || 'Dossier';
    const onNotice = wikiOffer && doneFiling ? notice => doneFiling({ notice, root, title, wikiOffer, current }) : undefined;
    showDossierUndo(doc, `Marked done “${title}”`, async () => {
      const write = async revision => {
        const { authority_id, authority_epoch } = authority();
        const receipt = await api.command({ v: 1, instance_id: instanceId, operation_id: crypto.randomUUID(),
          kind: 'stack.aside', target: { message_id: root },
          expected: { aside_revision: revision, authority: { authority_id, authority_epoch } },
          args: { through: null, key: before.order_key } });
        if (receipt.status !== 'committed') throw Object.assign(Error(receipt.error?.message), { receipt });
        return receipt.result;
      };
      try {
        const result = await restoreDone({ write, read: latestPosition, revision: latest.aside_revision, root, done, current });
        if (current() && result) refresh(row.ask_id);
      } catch (error) {
        if (current()) {
          showDossierUndo(doc, error.message || 'The dossier could not be put back.',
            null, undefined, undefined, { tone: 'trouble' });
          refresh(row.ask_id);
        }
      }
    }, title, undefined, { onNotice });
  };
}
