import { Editor, editorKey, restoreEditor } from '../../web/editor.mjs';
import { same } from '../../web/cleanup.mjs';
import { EditorSession, RuntimeAuthority } from '../../web/session.mjs';
import { Uploads } from '../../web/uploads.mjs';

export function replyContext(bootstrap, topicId, target) {
  if (target && (target.topic_id !== topicId || !target.id || !target.author_id || target.whisper || target.withheld || target.removal)) {
    throw Error('Choose an available public message to reply.');
  }
  return { instanceId: bootstrap.instance_id, actor: bootstrap.actor, topicId, kind: 'reply',
    sourceRef: target ? { kind: 'message', id: target.id } : { kind: 'topic', id: topicId } };
}

// Follow only the old writer named by this tab for this topic, never
// a newer candidate belonging to a different editor or another tab.
export async function recoverTopicReply(journal, key, signal) {
  const previous = journal.previousTopicWriter;
  if (!previous || previous === journal.writerId || signal?.aborted) return;
  const id = JSON.stringify([key, previous]);
  const [row] = await journal.current(key, [id]);
  if (!row || row.id !== id || row.editorKey !== key) return;
  if (row.availability !== 'available') throw Error('Close the other copy of this draft and try again.');
  if (row.writerId !== previous) return;
  return journal.adopt(key, row, () => !signal?.aborted);
}

// Do not open a different actor's recovery row, a private note, or a draft
// containing choices this small public reply surface cannot show.
export async function restoreReply(context, state, journal, signal) {
  const { instanceId, actor, sourceRef, topicId } = context;
  const remote = state?.draft, page = state?.submissions;
  if (state?.error || state?.instance_id !== instanceId || !same(state.source_ref, sourceRef) ||
      !same(state.destination, { topic_id: topicId }) || !state.source_available || !state.destination_available ||
      page?.instance_id !== instanceId || !Array.isArray(page.items) ||
      remote && (!remote.id || !remote.generation || !Number.isSafeInteger(remote.revision) ||
        remote.revision < 1 || !same(remote.source_ref, sourceRef))) {
    throw Error('Could not confirm the reply destination.');
  }
  const key = editorKey(context);
  const initial = { ...(remote ?? { id: crypto.randomUUID(), revision: 0, generation: crypto.randomUUID() }) };
  if (Number.isSafeInteger(page.reply_through)) initial.reply_through = page.reply_through;
  // Reader can select a different reply after the main field opens.
  const row = journal.heldWriter ? null :
    await journal.own(key) ?? await recoverTopicReply(journal, key, signal)
    ?? await journal.resumeInterruptedSend?.(key) ?? await journal.resumeUnsaved(key, initial);
  const snapshot = row?.snapshot;
  if (row && (row.scope !== JSON.stringify([instanceId, actor]) || row.editorKey !== key ||
      snapshot?.key !== key || !same(snapshot.context, context) || !same(snapshot.sourceRef, sourceRef))) {
    throw Error('The recovered writing belongs to another reply.');
  }
  const editor = snapshot ? restoreEditor(context, initial, snapshot) : new Editor(context, initial);
  // Text-only journals also retain copies verified before a peer draft was cleared.
  if (Array.isArray(snapshot?.clewCopies) && snapshot.clewCopies.every(body => typeof body === 'string')) {
    editor.journalExtras = { ...editor.journalExtras, clewCopies: snapshot.clewCopies };
  }
  const pending = pendingReply(editor);
  if (pending && (pending.topicId !== topicId || !same(pending.sourceRef, sourceRef) ||
      pending.snapshot?.whisper || pending.snapshot?.intent === 'ask')) {
    throw Error('Review the earlier send in the full editor.');
  }
  const draft = editor.draft;
  if (draft.whisper || draft.intent === 'ask' || draft.pencil_destination || draft.wiki_subject ||
      draft.quotes.some(quote => !visibleQuote(quote, sourceRef, draft.body)) ||
      draft.exchange_id || draft.reply_to && draft.reply_to !== sourceRef.id ||
      draft.source_ref && !same(draft.source_ref, sourceRef) || editor.uploadOpaque) {
    throw Error('This draft needs the full editor. Your writing is kept.');
  }
  return { editor, snapshot };
}

// Reader can restore only citations visible in this very reply, never a
// private or unrelated source's metadata hidden behind the text field.
export function visibleQuote(quote, ref, body) {
  const source = quote?.source;
  return ref.kind === 'message' && source?.kind === 'message' && source.id === ref.id &&
    Number.isSafeInteger(source.revision) && source.revision > 0 && !quote.withheld &&
    typeof quote.excerpt === 'string' && !!quote.excerpt.trim() &&
    ('\n' + body + '\n').includes('\n' + quote.excerpt.split('\n').map(line => '> ' + line).join('\n') + '\n');
}

export function pendingReply(editor) {
  return editor.submissions.find(item => !item.detached && ['preparing', 'prepared'].includes(item.status));
}

// Exactly one session owns the editor's operations. A missing public receipt
// must be looked up. Only the store may decide whether an act can continue.
export async function checkReply(session, item, beforeResume = () => true) {
  const attempt = session.heldAttempt(item);
  // Only a definite local hold or refusal can skip receipt lookup.
  const result = attempt && attempt.dispatched !== false ? await session.reconcile(item, { background: true }) : 'resume';
  if ((result === 'recorded' || result === 'resume') && pendingReply(session.editor) === item && await beforeResume()) {
    await session.resumeHeld(item);
  }
  return item;
}

export async function openWriter({ bootstrap, topicId, target, api, editor: opening, journal,
  signal, changed, published, schedule, cancelSave, commit, live }) {
  const context = replyContext(bootstrap, topicId, target);
  // Another tab can save while the opening or the journal is in flight.
  // A reading-only update cannot have changed this draft.
  const superseded = () => target && live?.seq > commit && !live.contentCurrentAt?.(commit);
  const matches = opening && !target?.withdrawal && same(opening.source_ref, context.sourceRef) &&
    opening.instance_id === context.instanceId && same(opening.destination, { topic_id: topicId });
  signal.throwIfAborted();
  let restored = matches && !superseded() ? await restoreReply(context, opening, journal, signal) : null;
  signal.throwIfAborted();
  if (!restored || superseded()) {
    const state = await api.view('editor_state', {
      source_ref: context.sourceRef, topic_id: topicId, limit: 1, unsent: true,
    }, { signal });
    signal.throwIfAborted();
    restored = await restoreReply(context, state, journal, signal);
    signal.throwIfAborted();
  }
  const { editor, snapshot } = restored;
  editor.observedReplyCommit = () => live?.seq ?? commit;
  if (target && target.author_id !== bootstrap.actor) editor.offerAddressees([target.author_id]);
  const authority = bootstrap.authority;
  const runtime = new RuntimeAuthority({ api, authority, instanceId: bootstrap.instance_id });
  const session = new EditorSession(editor, { api, journal, snapshot, authority, runtime, changed, published });
  session.registered = () => !signal.aborted;
  session.uploads = new Uploads(session, { bootstrap, runtime, sessions: new Map([[editor.key, session]]),
    get disposed() { return signal.aborted; }, changed, schedule, cancelSave });
  session.uploads.importRetained();
  return session;
}
