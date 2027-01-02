import { imagesReadyForSend } from '../../web/writing-helpers.mjs';
import { imageTypes } from '../../web/upload-state.mjs';

export const stopped = 'Not sent. Press Send when you’re ready.';

// Only an active upload can relax the ordinary Send guard. A refused paste,
// a lost receipt or an unsupported picture still requires a decision.
export function pictureWork(uploads) {
  if (!uploads.adding.size && !uploads.running.size) return null;
  const work = uploads.selectionWork();
  return work && work.selections.every(e => e.association || imageTypes.has(e.file?.type)) ? work : null;
}

// One queue per mounted writer. Never save a request to send in the journal.
// The first association can apply an offered address on a picture-only draft.
// As in Reader, subtract just those edits so even an edit followed by Undo counts.
export function queuedSend({ editor, uploads, signal, view, changed, mentions }) {
  const version = () => editor.localVersion - editor.draft.attachments.length;
  let request, message = '';
  function finish(reason) {
    clearTimeout(request.timer);
    request = null;
    message = reason;
  }
  function cancel() {
    mentions?.cancelSubmit();
    if (request) finish(stopped);
  }
  signal.addEventListener('abort', cancel, { once: true });

  function observe() {
    if (!request) return;
    const { work } = request;
    if (!request.view || view() !== request.view || version() !== request.version || !work.unchanged()) return cancel();
    // A failed transfer can resolve normally. Stop as soon as one is
    // stranded, even while a different picture or name is still pending.
    if (work.selections.some(e => !e.association &&
        !uploads.adding.has(e.selection_id) && !uploads.running.has(e.selection_id))) {
      mentions?.cancelSubmit();
      finish(''); // The affected picture carries its own recovery controls.
    }
  }
  async function submit(send, cancelled) {
    if (request || signal.aborted) return;
    message = '';
    const work = pictureWork(uploads);
    if (!work) return mentions ? mentions.whenChecked(send, () => editor.localVersion, cancelled) : send();
    const entry = request = { work, version: version(), view: view() };
    entry.timer = setTimeout(() => {
      if (request !== entry || !uploads.pending()) return;
      message = work.selections.length === 1 ? 'Sends when your picture is ready' : 'Sends when your pictures are ready';
      changed();
    }, 1000);
    changed();
    const images = imagesReadyForSend(editor, work).then(ready => {
      if (request === entry) {
        message = '';
        if (!ready) cancel();
        changed();
      }
      return ready;
    });
    const [ready, addressed] = await Promise.all([images, mentions ? mentions.whenChecked(() => true, version, cancelled) : true]);
    if (request !== entry) return;
    observe();
    if (request !== entry) return;
    if (!ready || !addressed || uploads.pending()) {
      cancel();
      changed();
      return;
    }
    finish('');
    return send();
  }
  return { cancel, observe, submit, get waiting() { return Boolean(request); }, get message() { return message; } };
}

export function uncertain(entry) {
  return ['begin-unknown', 'publish-unknown'].includes(entry.attempts[entry.choice]?.phase);
}

// The shared checker can set retry_allowed after finding the begin
// receipt. A recorded refusal is final even if that flag is set.
export function refused(attempt) {
  return [attempt?.begin_response, attempt?.publish_response].some(
    receipt => receipt?.recorded === true && receipt.status !== 'committed');
}

// A lost response may already be a successful publication. Look it up first.
// A reload only checks. Only an explicit retry may continue the same operation.
export async function recoverPicture(uploads, entry, retry) {
  const id = entry.selection_id;
  const attempt = entry.attempts[entry.choice];
  if (uncertain(entry) && (!retry || !attempt.retry_allowed)) await uploads.check(id);
  if (!retry || !uploads.selected(entry) || entry.ready_descriptor || refused(attempt)) return;
  if (entry.bytes_state === 'memory-only' || attempt?.retry_allowed ||
      ['captured', 'prepared', 'begun'].includes(attempt?.phase) ||
      attempt?.phase === 'refused' && (attempt.publish_response ?? attempt.begin_response)?.recorded === false) {
    await uploads.retry(id);
  }
}
