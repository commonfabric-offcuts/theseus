import { currentImages, imageBarrier, imageTypes, rejectedPaste } from './upload-state.mjs';
import { offeredAddressing, holdsWriting, written, WRITING_FIELDS } from './editor.mjs';
import { timeNode } from './times.mjs';

// Shared descriptions and admission decisions only. Each surface keeps its
// nodes, focus, events and captured presentation; sessions still own the work.
export const recipientChoices = names => names.map(name => ({ name, removeLabel: `Remove ${name}` }));

// Publishing the selected files changes attachments and the draft version.
// Only allow that change, and only for the exact selections present at Send.
const imageSendFields = [...WRITING_FIELDS, 'wiki_subject', 'pencil_destination']
  .filter(field => field !== 'attachments' && field !== 'caret');
export async function imagesReadyForSend(editor, work) {
  const cycle = editor.clientCycleId;
  const writing = draft => JSON.stringify(imageSendFields.map(field => draft[field]));
  // On an empty reply, Editor.edit takes the displayed offer when the first
  // attachment arrives. Compare against that recipient and intent at Send.
  const { draft, offeredAddressees, addressingOffer } = editor;
  const before = writing(offeredAddressees.length
    ? { ...draft, ...offeredAddressing(draft, offeredAddressees, addressingOffer) } : draft);
  const results = await Promise.allSettled(work.tasks);
  const selections = currentImages(editor);
  return results.every(result => result.status === 'fulfilled') && work.unchanged?.() !== false && !imageBarrier(editor) &&
    editor.clientCycleId === cycle && writing(editor.draft) === before &&
    selections.length === work.selections.length && selections.every((entry, index) => entry === work.selections[index]);
}

// active: every act on this writing is admitted. writable: typing is, which
// can hold while the acts wait (the Reader during a step). sign: the saving
// sign's state for the save status; other words in its place carry none.
export function writingState(editor, { active = true, writable = active, note = false, imageWork = false, status, sign } = {}) {
  const barrier = note ? null : imageBarrier(editor);
  const readOnly = Boolean(!writable || editor.adopting || editor.conflict?.error?.code === 'INVALID_TOPIC_COMPOSITION');
  const preparing = editor.submissions.some(item => item.status === 'preparing' && !item.detached);
  return {
    readOnly,
    message: barrier || (status ? status(editor) : editor.journalError ? 'Recovery copy unavailable — keep this page open'
      : editor.conflict ? 'Could not save — writing kept on this device' : editor.dirty ? 'Not yet saved to AIM' : 'Saved to AIM'),
    sign: barrier || !status ? '' : sign?.(editor) ?? '',
    sendDisabled: Boolean(!active || (barrier && !imageWork) || editor.adopting || editor.unavailable || editor.authorityRecovery ||
      (editor.sendConflict ?? editor.conflict) ||
      (!note && (preparing || editor.dossierSendPending || !editor.context.topicId || (!imageWork && !written(editor.draft))))),
    addDisabled: Boolean(!active || readOnly || editor.uploadOpaque || editor.unavailable || editor.authorityRecovery ||
      editor.uploadState?.entries.some(e => e.selected && e.owner.id === editor.clientCycleId && e.origin === 'retained-ref' && !e.ready_descriptor)),
  };
}

// When the writing was last saved, beside the saving sign's words: "Saved to
// Theseus · 4:40 AM" (item 61). A shown time (times.mjs), so the words follow
// the day at midnight; none until this page has seen a save.
export function paintSaveTime(status, ms) {
  const host = status.parentElement, doc = status.ownerDocument, old = host.querySelector(':scope > time.save-time');
  if (!Number.isSafeInteger(ms)) { old?.remove(); return; }
  if (old?.dataset.ms === String(ms)) return;
  const shown = timeNode(ms, doc); shown.className = 'save-time';
  if (old) old.replaceWith(shown); else host.append(shown);
}

// The line above a Notebook page when the person's writing is about another
// revision of it. Writing with nothing in it is about no revision.
export function sourceChange(editor, shown) {
  const pinned = editor?.sourceRef;
  if (pinned?.kind !== 'memory' || shown?.kind !== 'memory' || pinned.revision === shown.revision || !holdsWriting(editor.draft)) return '';
  const which = `Your writing refers to revision ${pinned.revision}; you are reading revision ${shown.revision}.`;
  return shown.revision > pinned.revision ? `This page has changed since you started writing. ${which}`
    : `You are reading an earlier revision than your writing. ${which}`;
}

export function pasteImageError(editor, mode, readOnly) {
  if (mode === 'note') return 'Images cannot be pasted into a private note. Switch to Reply to attach an image.';
  if (readOnly) return 'This writing is read-only. Review the saved version before pasting an image.';
  if (!editor || editor.authorityRecovery) return 'Review the runtime change before pasting an image.';
  if (editor.unavailable) return 'The source or destination is unavailable. Your writing is kept; the image was not added.';
  return null;
}

export function pasteImages(event, attach) {
  // WebKit can include a string representation alongside the actual image file.
  const items = [...(event.clipboardData?.items ?? [])].filter(item => item.kind === 'file' && item.type.startsWith('image/'));
  const files = items.length ? items.map(item => item.getAsFile())
    : [...(event.clipboardData?.files ?? [])].filter(file => file.type.startsWith('image/'));
  if (!files.length) return;
  event.preventDefault();
  return attach(files);
}

export function namedPastedImage(file) {
  if (file.name) return file;
  const extension = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' }[file.type] ?? 'bin';
  return new File([file], `pasted.${extension}`, { type: file.type, lastModified: file.lastModified });
}

export function imageChoices(uploads, active = true) {
  const choices = uploads.current().map(e => {
    const a = e.attempts[e.choice], running = uploads.running.has(e.selection_id) || uploads.adding?.has(e.selection_id) === true;
    const state = uploads.status(e.selection_id);
    const actions = [];
    if (!running && !e.remove_requested) {
      if (e.bytes_state === 'memory-only') actions.push({ label: 'Retry device save', method: 'retry' });
      else if (e.origin === 'retained-ref' || a && !['captured', 'prepared'].includes(a.phase)) actions.push({ label: 'Check confirmation', method: 'check' });
      if (a && (a.retry_allowed || ['captured', 'prepared', 'begun'].includes(a.phase))) actions.push({ label: ['begun', 'captured', 'prepared'].includes(a.phase) ? 'Continue upload' : 'Retry upload', method: 'retry' });
      if ((!a || a.publish_response?.error?.code === 'MEDIA_INVALID') && e.bytes_state === 'durable' && !e.local_error) actions.push({ label: 'Attach as download', method: 'asDownload' });
    }
    actions.push({ label: 'Remove', method: 'remove' });
    const name = e.file?.name ?? e.ready_descriptor?.name ?? 'Attachment';
    const type = e.ready_descriptor?.content_type ?? a?.content_type;
    const file = type && !imageTypes.has(type) ? { name, size: e.file?.size ?? e.ready_descriptor?.size_bytes } : null;
    const needsAttention = !running && !e.remove_requested && Boolean(e.local_error || e.bytes_state === 'memory-only' ||
      (!e.ready_descriptor && e.origin !== 'retained-ref') || (e.ready_descriptor && state !== 'Ready'));
    return { id: e.selection_id, text: `${name} · ${state}`, file, needsAttention,
      checkingRetained: e.origin === 'retained-ref' && !e.ready_descriptor,
      rememberPictureSize: (width, height) => uploads.rememberPictureSize?.(e, width, height),
      view: JSON.stringify([state, e.version, a?.phase, a?.retry_allowed, running, active]), actions };
  });
  const failed = rejectedPaste(uploads.editor);
  if (failed) choices.push({ id: failed.id, text: 'Paste failed · ' + failed.message,
    rejected: true, needsAttention: true, view: JSON.stringify([failed.id, active]),
    actions: [{ label: 'Remove', method: 'remove' }] });
  return choices;
}
