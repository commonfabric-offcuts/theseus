import { attemptOf, notTaken } from './api.mjs';
import { dossierNoticeWords, showDossierUndo } from './dossier-undo-notice.mjs';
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

// Give the press an Undo immediately. Only its exact receipt can supply
// the action. A press while the write is in flight queues a single Undo.
export function choiceUndo(doc, current, archive, recording) {
  let notice, dismiss, action, focus, pressed = false;
  const take = () => {
    if (pressed || !current()) return false;
    pressed = true;
    focus = doc?.activeElement;
    dismiss?.();
    if (action) void action(focus);
    return false;
  };
  const undo = archive?.remember?.(take) ?? take;
  const title = archive?.title;
  dismiss = showDossierUndo(doc, recording ? 'Recorded' : title ? 'Marked done “' + title + '”' : 'Marked done',
    undo, title, archive?.remember ? 'Undo ⌘Z' : 'Undo', {
      onNotice: node => {
        notice = node;
        if (recording) node.classList.add('wiki-record-notice');
      },
    });
  return {
    cancel() { undo.discard?.(); dismiss?.(); },
    confirm(run) {
      if (!current()) return;
      action = run;
      if (pressed) void action(focus);
    },
    label(words, title) {
      if (notice && !pressed && current()) dossierNoticeWords(notice.querySelector('[role=status]'), words, title);
    },
    get pressed() { return pressed; },
    get notice() { return pressed ? null : notice; },
  };
}

// Use Core's pre-archive position even if a loaded feed has since moved,
// or the original Reader, For you row or feed no longer exists.
export function confirmDone({ api, instanceId, authority, current, refresh, row, doc, doneFiling, archive, toast }, result) {
  const { archived, choice, topic_id: topicId, wiki_offer: wikiOffer } = result;
  const before = archived.before, root = archived.root_id;
  if (before?.below !== false || !Number.isFinite(before.order_key) || !root || !topicId ||
      !Number.isSafeInteger(archived.aside_revision)) return toast.cancel();
  const read = (name, args) => api.view(name, args, { readClass: 'foreground' });
  const done = { ask_id: row.ask_id, reply_id: choice.reply_id };
  toast.confirm(async focus => {
    const write = async revision => {
      const receipt = await api.command({ v: 1, instance_id: instanceId, operation_id: crypto.randomUUID(),
        kind: 'stack.aside', target: { message_id: root }, expected: { aside_revision: revision, authority },
        args: { through: null, key: before.order_key } });
      if (receipt.status !== 'committed') throw Object.assign(Error(receipt.error?.message), { receipt });
      return receipt.result;
    };
    try {
      const restored = await restoreDone({ write, read: () => readDonePosition(read, instanceId, topicId, root),
        revision: archived.aside_revision, root, done, current });
      if (current() && restored?.through === null) archive?.restored?.(root, before.order_key, restored, focus);
    } catch (error) {
      if (current()) showDossierUndo(doc, error.message || 'The dossier could not be put back.',
        null, undefined, undefined, { tone: 'trouble' });
    } finally {
      if (current()) refresh(row.ask_id);
    }
  });
  const label = title => {
    if (!current() || !toast.notice) return;
    toast.label('Marked done “' + title + '”', title);
    if (wikiOffer) doneFiling?.({ notice: toast.notice, root, title, wikiOffer, current });
  };
  if (archive?.title && archive.root === root) label(archive.title);
  else if (toast.notice) {
    void read('source', { source_ref: { kind: 'message', id: root } }).then(page => {
      const source = checkedView(page, instanceId);
      if (source.topic_id !== topicId || source.source_ref?.id !== root) return;
      label(source.stack_position?.name?.text || (source.dossier?.first && dossierPreview(source.dossier.first)) ||
        dossierPreview(source) || 'Dossier');
    }).catch(() => label('Dossier'));
  }
}
