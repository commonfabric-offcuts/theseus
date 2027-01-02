import { nameForId } from '../../web/actor-names.mjs';
import { mountMentions } from './mentions.mjs';
import { PencilInput } from '../../web/pencil-keys.mjs';
import { holdsWriting, keyAction, written } from '../../web/editor.mjs';
import { imageChoices, namedPastedImage, pasteImages } from '../../web/writing-helpers.mjs';
import { pngPicture, shownSize } from '../../web/card-picture-layout.mjs';
import { readInTurn } from '../../web/image-pick.mjs';
import { imageTypes, rejectedPaste } from '../../web/upload-state.mjs';
import { pictureWork, queuedSend, recoverPicture, refused, uncertain } from './queued-send.mjs';
import { timingCall } from '../../web/action-timing.mjs';
import { timeSend } from './send-timing.mjs';
import { sendPreview, keepFollowing, settleFollowing } from './send-preview.mjs';
import { draftNotice } from './reply-notice.mjs';
import { flushReply, openWriter, pendingReply, visibleQuote } from './writer.mjs';

// A selection keeps its picture while the upload status and buttons change.
// Restored drafts may need a media read. Queue those with the other images
// and never install a late response into a new selection or visit.
function replyPictures(uploads, signal, missing, keep, repaint) {
  function size(image, { width, height }) {
    // Only the outgoing bubble uses these dimensions. The draft keeps
    // its cropped thumbnails even when the send is refused.
    image.style.setProperty('--sent-width', Math.min(360, width, 420 * width / height) + 'px');
    image.style.setProperty('--sent-ratio', width + ' / ' + height);
    image.toggleAttribute('data-sized', true);
  }
  const pictures = new Map();
  function discard(id) {
    const image = pictures.get(id);
    missing.delete(id);
    pictures.delete(id);
    if (image.src) URL.revokeObjectURL(image.src);
  }
  signal.addEventListener('abort', () => pictures.forEach((_, id) => discard(id)), { once: true });
  return rows => {
    const ids = new Set();
    for (const { id, rejected, file, checkingRetained, submission, ref } of rows) {
      if (file || rejected || checkingRetained) continue;
      const entry = uploads.find(id);
      if (!imageTypes.has(entry.file?.type ?? entry.ready_descriptor?.content_type)) continue;
      ids.add(id);
      // A lost local preview can still have a confirmed upload. Give
      // it a fresh preview attempt once the receipt arrives.
      if (missing.has(id) && entry.ready_descriptor) discard(id);
      const known = submission ? uploads.previewSubmissionSize(submission, ref) : uploads.previewSelectionSize(id);
      if (pictures.has(id)) {
        if (known) size(pictures.get(id), known);
        continue;
      }
      const image = document.createElement('img');
      if (known) size(image, known);
      image.alt = '';
      image.decoding = 'async';
      pictures.set(id, image);
      const current = () => pictures.get(id) === image;
      const unavailable = () => { image.alt = 'Preview unavailable'; };
      const unreadable = () => {
        if (!current()) return;
        unavailable();
        // A missing thumbnail alone says nothing about a confirmed upload.
        if (!submission && !entry.ready_descriptor && entry.origin === 'file') {
          missing.add(id);
          repaint();
        }
      };
      image.onerror = unavailable;
      readInTurn(() => {
        if (!current()) return null;
        return submission ? uploads.previewSubmission(submission, ref) : uploads.preview(id);
      }).then(async blob => {
        if (!current()) return;
        if (!blob) return unreadable();
        image.src = URL.createObjectURL(blob);
        // A restored draft may only have the bytes, including the
        // original screen density. Its preview can finish after Send.
        if (known) return;
        const [info] = await Promise.all([pngPicture(blob), image.decode()]);
        if (!current()) return;
        const apply = () => size(image, shownSize(image.naturalWidth, image.naturalHeight, info?.scale));
        if (image.closest('.send-preview')) keep(apply);
        else apply();
      }).catch(unreadable);
    }
    for (const id of pictures.keys()) if (!ids.has(id)) discard(id);
    return pictures;
  };
}

function revealBox(host, field) {
  if (document.activeElement !== field) return;
  if (host.closest('dialog')) {
    field.scrollIntoView({ block: 'nearest', behavior: 'instant' });
    return;
  }
  const viewport = window.visualViewport;
  const top = viewport?.offsetTop ?? 0, height = viewport?.height ?? innerHeight;
  const rect = host.querySelector('.reply-box').getBoundingClientRect();
  let { top: start, bottom: end } = rect;
  // Keep the topic in view when starting a reply that already fits.
  const clearance = rect.height < height ? 0 : 8;
  if (rect.height + 2 * clearance >= height) {
    // A long draft can span several screens. Follow the line being edited,
    // not the end of the draft. Only measure a prefix for a non-final caret.
    const area = field.getBoundingClientRect();
    end = area.bottom;
    if (field.selectionEnd !== field.value.length) {
      const prefix = field.cloneNode();
      prefix.removeAttribute('id');
      prefix.style.cssText = 'position: fixed; visibility: hidden; min-height: 0; height: 0; field-sizing: fixed';
      prefix.style.width = area.width + 'px';
      prefix.value = field.value.slice(0, field.selectionEnd);
      field.after(prefix);
      end = area.top + prefix.scrollHeight;
      prefix.remove();
    }
    start = end - parseFloat(getComputedStyle(field).lineHeight);
  }
  if (end > top + height - clearance) window.scrollBy(0, end - top - height + clearance);
  else if (start < top) window.scrollBy(0, start - top - 8);
}

export function replyTarget(bootstrap, topicId, messageId) {
  const key = 'clew-reply:' + JSON.stringify([bootstrap.instance_id, bootstrap.actor, topicId]);
  let remembered;
  try { remembered = sessionStorage.getItem(key); } catch { /* optional */ }
  return {
    id: messageId || remembered,
    remember(id) {
      if (remembered === id) return;
      remembered = id;
      try {
        if (id) sessionStorage.setItem(key, id);
        else sessionStorage.removeItem(key);
      } catch { /* the draft still belongs to the store */ }
    },
  };
}

export function quoteText(writer, item, excerpt) {
  const { field, editor } = writer;
  if (field.readOnly || field.hasAttribute('data-following') || !excerpt.trim() || writer.target?.id !== item.id ||
      !Number.isSafeInteger(item.revision) || item.revision < 1) return;
  const source = { kind: 'message', id: item.id, revision: item.revision };
  const prefix = !field.value || field.value.endsWith('\n\n') ? '' : field.value.endsWith('\n') ? '\n' : '\n\n';
  const quote = excerpt.split('\n').map(line => '> ' + line).join('\n');
  editor.edit({ quotes: [...editor.draft.quotes, { source, excerpt }] });
  field.ownerDocument.getSelection()?.removeAllRanges();
  field.focus({ preventScroll: true });
  field.setRangeText(prefix + quote + '\n\n', field.value.length, field.value.length, 'end');
  field.dispatchEvent(new Event('input', { bubbles: true }));
}

// Read exactly the addressed draft.
// Session storage keeps only a pointer, never text, file data or credentials.
export async function mountReply(host, options) {
  const { journal, signal, refresh, messages, selection, newThread } = options;
  const target = options.quoteSwitch?.item ?? (selection.id ? messages().get(selection.id) : null);
  if (selection.id && !target) {
    selection.remember(null);
    throw Error('This reply target is unavailable. Reload to choose a new one.');
  }
  signal.throwIfAborted();
  let installed = !options.quoteSwitch;
  let retryVersion, sendingItem, answered, session, timer;
  let busy = false, waitingForTab = false, composing = false, notice = '';
  const cancelSave = () => clearTimeout(timer);
  function schedule() {
    cancelSave();
    if (!signal.aborted) timer = setTimeout(save, 500);
  }
  function save() {
    cancelSave();
    if (signal.aborted || journal.heldWriter || busy || pendingReply(editor) || !(editor.dirty || session.unsettledSave()) || editor.sendConflict || session.recovery) return;
    void drafts.save().catch(failed).finally(changed);
  }
  signal.addEventListener('abort', () => {
    cancelSave();
    for (const upload of session?.uploads.aborters.values() ?? []) upload.abort();
    if (installed) setWriting(false);
  }, { once: true });

  function published(_, item, timing) {
    if (signal.aborted) return;
    // The receipt can retire this writer synchronously. The destination
    // owns the trace from here until its read and paint finish.
    timingCall(timing, 'watch', null);
    preview.finish(item.receipt.result.message_id);
    fileState = undefined;
    const following = editor.journalExtras?.clewFollowing;
    if (following) {
      settleFollowing(editor, item);
      void persistInput();
    }
    if (newThread) {
      const id = item.receipt.result.message_id;
      if (id && (following?.body || editor.journalExtras?.clewCopies?.length)) {
        notice = 'Sent.';
        const link = find('[data-view-sent]');
        link.hidden = false;
        link.onclick = () => newThread.published(id);
        timingCall(timing, 'finish', 'incomplete', 'unknown');
        void refresh();
      } else if (typeof id === 'string' && id) newThread.published(id, timing);
      else {
        timingCall(timing, 'finish', 'incomplete', 'unknown');
        notice = 'Sent. Reload to find the thread.';
      }
      return;
    }
    if (!following?.body) selection.remember(null);
    notice = 'Sent.';
    // These surfaces normally close immediately. Keep the saved copy
    // within reach until the writer dismisses the card or leaves.
    const copied = editor.journalExtras?.clewCopies?.length;
    if ((copied || following?.body) && host.classList.contains('for-you-write')) {
      // Done closes the original Ask even after a later ordinary reply.
      if (item.receipt.result.answered_ask?.id === target?.id) answered = item.receipt.result;
      find('.reply-box').hidden = !following?.body;
      const done = find('[data-view-sent]');
      done.textContent = 'Done';
      done.hidden = false;
      done.onclick = async () => {
        if (await keepReply()) options.confirmed(answered ?? item.receipt.result);
      };
      if (!following?.body) done.focus();
      void refresh(item.receipt.result, timing);
      return;
    }
    options.confirmed?.(answered ?? item.receipt.result);
    const follow = !host.closest('dialog') && host.hasAttribute('data-writing');
    if (!copied && !following?.body) host.dispatchEvent(new Event('clew-sent'));
    // A pointer send can move focus off the textarea. Follow this receipt
    // once, after its row is painted, without focusing or reopening a draft.
    void Promise.resolve(refresh(item.receipt.result, timing)).then(() => {
      if (!follow || signal.aborted || document.hidden ||
          !host.hasAttribute('data-writing') || host.closest('dialog, [inert], [hidden]') ||
          field.value || (document.activeElement !== document.body && !host.contains(document.activeElement))) return;
      const box = find('.reply-box').getBoundingClientRect(), viewport = window.visualViewport;
      const height = viewport?.height ?? innerHeight;
      const bottom = (viewport?.offsetTop ?? 0) + height;
      const sent = document.querySelector('#messages .message-card[data-id="' +
        CSS.escape(item.receipt.result.message_id) + '"]');
      if (!sent || sent.getBoundingClientRect().top >= bottom) return;
      const overflow = box.bottom - bottom;
      if (overflow > 0 && box.height + 8 <= height) {
        window.scrollBy({ top: Math.ceil(overflow + 8), behavior: 'instant' });
      }
    });
  }
  session = await openWriter({ ...options, journal, target, changed, published, schedule, cancelSave });
  if (signal.aborted) return;
  const { editor, uploads } = session;
  let heldWarning = '';
  if (journal.heldWriter) {
    const id = JSON.stringify([editor.key, journal.heldWriter]);
    const [row] = await journal.current(editor.key, [id]);
    if (signal.aborted) return;
    const picture = row?.id === id && (row.uploadPresent || row.snapshot?.uploadState?.entries?.some(e => e.selected));
    heldWarning = (picture ? "The picture wasn’t restored." : 'This draft is still open.') +
      ' Close the other copy and reload.';
  }
  const missingPictures = new Set();
  let pasteWarning = '';
  if (options.quoteSwitch) {
    if (heldWarning || pendingReply(editor) || editor.sendConflict || session.recovery || !options.quoteSwitch.install()) return;
    installed = true;
  }
  // Replacing a focused notice can clamp the page to a shorter layout
  // before the new field and its controls have been measured.
  const readingY = options.retrying && !newThread ? scrollY : null;
  // Capture stamps the snapshot as durable before it reads the file.
  // The in-memory copy stays until the device transaction commits.
  const keepingFile = () => uploads.current().some(entry => uploads.memory.has(entry.selection_id) ||
    ['capturing', 'memory-only'].includes(entry.bytes_state));
  let localSave;
  window.addEventListener('beforeunload', event => {
    if (!localSave && !keepingFile() && !(editor.journalError && editor.dirty)) return;
    event.preventDefault();
    event.returnValue = '';
  }, { signal });
  host.replaceChildren(document.getElementById('reply-controls').content.cloneNode(true));
  const find = selector => host.querySelector(selector);
  const field = find('textarea'), send = find('[data-send]'), check = find('[data-check]');
  const status = find('[role=status]'), add = find('[data-add]'), picker = find('input'), files = find('.reply-files');
  if (host.classList.contains('room-writer')) field.id = 'reader-writing-body';
  if (host.classList.contains('for-you-write')) field.id = 'for-you-writing-body';
  const mentions = mountMentions(field, options, target);
  const preview = sendPreview(host, options, files);
  const recipients = find('.reply-to strong');
  const shortcut = send.querySelector('span');
  const queue = queuedSend({ editor, uploads, signal, changed, mentions,
    // Reader can borrow the same reply box and return it to the thread.
    view: () => field.isConnected && host.hasAttribute('data-writing') && !field.readOnly && !composing &&
      !host.closest('[hidden], dialog:not([open])') && host.parentElement,
  });
  const drafts = draftNotice(session, options, find, changed, failed, schedule);
  if (newThread) {
    field.rows = 3;
    field.placeholder = 'Start with what you want…';
    field.setAttribute('aria-label', 'Write a new thread');
  }
  const text = (node, value) => { if (node.textContent !== value) node.textContent = value; };
  // Older phone browsers lack content-sized form controls. Keep the page
  // as the scroller there too, without measuring on modern browsers.
  let fitText;
  if (!CSS.supports('field-sizing: content')) {
    fitText = () => {
      field.style.height = '0px';
      field.style.height = field.scrollHeight + 'px';
    };
    field.addEventListener('input', fitText);
    window.addEventListener('resize', fitText, { signal });
    document.fonts.ready.then(() => { if (!signal.aborted) fitText(); });
  }
  const previews = replyPictures(uploads, signal, missingPictures, preview.keep, () => {
    fileState = undefined;
    changed();
  });
  const checking = new Set();
  async function recover(entry, retry) {
    if (checking.has(entry.selection_id)) return;
    checking.add(entry.selection_id);
    changed();
    try { await recoverPicture(uploads, entry, retry); }
    catch (error) { failed(error); }
    finally {
      checking.delete(entry.selection_id);
      changed();
      if (!signal.aborted && editor.dirty) schedule();
    }
  }
  let fileState;
  function showFiles() {
    // Preparing a send moves the selections out of the draft. Only show
    // that submission's frozen files until its public receipt settles.
    const submission = pendingReply(editor);
    const rows = submission ? submission.snapshot.attachments.map(ref => {
      const entry = uploads.submissionEntry(submission, ref);
      const name = entry?.file?.name ?? entry?.ready_descriptor?.name ?? 'Attachment';
      return { id: entry?.selection_id ?? ref.id, file: !entry, text: name + ' · Attached',
        submission, ref, view: submission.id, actions: [] };
    }) : imageChoices(uploads, !field.readOnly);
    for (const row of rows) {
      if (row.rejected || row.submission || row.file) continue;
      const entry = uploads.find(row.id), attempt = entry.attempts[entry.choice];
      if (checking.has(row.id) && !uploads.running.has(row.id)) {
        row.text = entry.file.name + ' · Checking the picture…';
        row.actions = row.actions.filter(action => action.method === 'remove');
      } else if (row.needsAttention && !entry.ready_descriptor && attempt?.role === 'image' &&
          !entry.local_error && attempt.phase !== 'authority-blocked' &&
          !refused(attempt)) {
        row.text = entry.file.name + ' · Couldn’t upload your picture.';
        row.actions = [{ method: 'recover', label: 'Try again' }, { method: 'remove', label: 'Remove' }];
      } else if (refused(attempt)) {
        row.actions = row.actions.filter(action => action.method !== 'retry');
      }
    }
    const next = JSON.stringify(rows.map(row => [row.id, row.view, row.text, row.actions]));
    if (next === fileState) return;
    fileState = next;
    const pictures = previews(rows);
    files.replaceChildren(...rows.map(({ id, text, actions, needsAttention, rejected }) => {
      const row = document.createElement('div');
      const name = rejected ? 'failed paste' : text.slice(0, text.lastIndexOf(' · '));
      const picture = !missingPictures.has(id) && pictures.get(id);
      if (picture) {
        row.className = 'reply-picture';
        row.append(picture);
      }
      const caption = document.createElement('span');
      if (rejected) caption.textContent = rejectedPaste(editor).message;
      else {
        const state = document.createElement('span');
        state.className = 'reply-file-status';
        state.textContent = picture && uploads.adding.has(id) ? ' · Uploading' : text.slice(name.length);
        caption.append(name, state);
      }
      row.append(caption);
      for (const { method, label } of actions) {
        if (!needsAttention && method !== 'remove') continue;
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = label;
        button.disabled = field.readOnly;
        button.setAttribute('aria-label', label + ' ' + name);
        button.onclick = async () => {
          if (signal.aborted || field.readOnly || preview.sending || !button.isConnected) return;
          queue.cancel();
          button.disabled = true;
          notice = '';
          if (method === 'recover') return recover(uploads.find(id), true);
          try { await uploads[method](id); }
          catch (error) { failed(error); }
          finally { button.disabled = field.readOnly; changed(); }
        };
        row.append(button);
      }
      return row;
    }));
  }
  function failed(error) {
    notice = error.message || 'Couldn’t save this draft. Keep this page open.';
    changed();
  }
  function changed() {
    if (signal.aborted) return;
    const pending = pendingReply(editor), locked = Boolean(heldWarning || busy || pending || editor.sendConflict || session.recovery);
    if (locked || composing) queue.cancel();
    else queue.observe();
    const disabled = locked || composing || (!written(editor.draft) || uploads.pending()) && !pictureWork(uploads);
    if (queue.waiting !== send.hasAttribute('aria-busy')) {
      if (queue.waiting) {
        send.setAttribute('aria-busy', 'true');
        send.replaceChildren('Sending…');
      } else {
        send.removeAttribute('aria-busy');
        send.replaceChildren('Send', shortcut);
      }
    }
    const waiting = busy && options.api.peopleChecking;
    const retry = retryVersion === editor.localVersion && written(editor.draft) && !uploads.pending();
    const hideCheck = !waiting && (busy || !pending && !retry || Boolean(session.recovery || editor.sendConflict));
    // The receipt can arrive while the journal is still writing it. Keep
    // the submission identity through that interval, even on a first edit.
    if (preview.sending && pending && !sendingItem) {
      sendingItem = pending;
      if (editor.journalExtras?.clewFollowing) editor.journalExtras.clewFollowing.submission = pending.id;
    }
    check.disabled = busy;
    text(check, waiting ? 'Checking session…' : 'Try again');
    const readOnly = locked && !preview.sending;
    if (field.readOnly !== readOnly) field.readOnly = readOnly;
    add.disabled = locked;
    field.toggleAttribute('data-following', preview.sending);
    if (send.disabled !== disabled) send.disabled = disabled;
    if (check.hidden !== hideCheck) check.hidden = hideCheck;
    const names = [...editor.draft.addressees, ...editor.offeredAddressees]
      .map(id => id === newThread?.recipient?.id ? newThread.recipient.label : nameForId(id));
    text(recipients, names.join(', ') || (newThread ? 'everyone here' : 'this thread'));
    const recovery = drafts.paint(busy);
    const message = recovery ? recovery :
      editor.sendConflict ? 'This draft needs review. Copy your words before opening the full editor.' :
      editor.journalError ? 'Couldn’t keep this draft on this device. Keep this page open.' :
      busy && waitingForTab ? 'Waiting for another tab to finish sending.' :
      busy ? '' : pending ? 'Send unconfirmed. Try again to check whether it arrived.' :
      queue.message || (session.unsettledSave()?.error ? 'Draft saved on this device only.' : notice);
    const restoreWarning = missingPictures.size && uploads.current().some(e =>
      missingPictures.has(e.selection_id) && !checking.has(e.selection_id) && !e.ready_descriptor)
        ? "The picture wasn’t restored. Remove it and paste it again." : '';
    text(status, [pasteWarning, heldWarning, restoreWarning, message].filter(Boolean).join(' '));
    if (!preview.sending && (editor.uploadState || editor.rejectedPaste || files.childElementCount)) showFiles();
  }
  function showWriting() {
    const draft = preview.sending ? editor.journalExtras?.clewFollowing ?? { body: '' } :
      pendingReply(editor)?.snapshot ?? editor.draft;
    if (field.value !== draft.body) {
      field.value = draft.body;
      fitText?.();
      if (draft.caret) field.setSelectionRange(draft.caret.start, draft.caret.end);
    }
    changed();
  }
  async function resumeAfterCheck(item) {
    const attempt = session.heldAttempt(item);
    if (!options.bootstrap.person || !['PERSON_SESSION_REQUIRED', 'SESSION_REQUIRED', 'CONNECTION_UNKNOWN']
      .includes(attempt?.error?.code)) return;
    // The check may have finished while the journal persisted this hold.
    // Never dispatch on the strength of the socket reconnecting alone.
    if (!await options.confirm() || signal.aborted || busy || pendingReply(editor) !== item) return;
    await submit();
  }
  function submit() {
    if (busy || composing || signal.aborted || queue.waiting || mentions.waiting) return;
    const prior = pendingReply(editor);
    if (prior) return mentions.whenChecked(() => sendDraft(prior), () => editor.localVersion);
    if (send.disabled) return;
    notice = '';
    // Keep one timing for the original press across both pending checks.
    return timeSend(options.sendClock, signal, timing => queue.submit(
      () => sendDraft(prior, timing), () => timingCall(timing, 'finish', 'incomplete', 'cancelled')));
  }
  async function sendDraft(prior, timing) {
    if (busy || composing || signal.aborted || pendingReply(editor) !== prior ||
        !prior && (send.disabled || uploads.pending() || !written(editor.draft))) return;
    busy = true;
    retryVersion = undefined;
    cancelSave();
    try {
      preview.keep(() => {
        preview.begin(prior?.snapshot ?? editor.draft, target?.id);
        showWriting();
      });
      if (document.activeElement === field) revealBox(host, field);
      // For you rechecks the source before publication. The local
      // preview and next edit need not wait for that read.
      if (!prior && options.beforeSubmit) {
        if (options.api.peopleChecking && !await options.confirm()) return;
        signal.throwIfAborted();
        await options.beforeSubmit(timing, answered?.answered_ask);
        signal.throwIfAborted();
      }
      const item = await drafts.send(prior, waiting => { waitingForTab = waiting; changed(); }, timing);
      if (!item) return;
      if (!prior && !signal.aborted && pendingReply(editor) === item) void resumeAfterCheck(item).catch(failed);
      if (item.status === 'refused') notice = item.receipt?.error?.message ?? 'Couldn’t send. Review your draft.';
      return item;
    } catch (error) {
      timingCall(timing, 'finish', 'failed', 'unknown');
      failed(error);
    } finally {
      busy = waitingForTab = false;
      sendingItem = null;
      if (!signal.aborted) {
        if (preview.sending) {
          // Both the preview and the local copy notice sit above the
          // field. Restore the failed draft in one anchored change.
          preview.keep(() => {
            preview.finish();
            fileState = undefined;
            retryVersion = editor.localVersion;
            if (editor.journalExtras?.clewFollowing) {
              settleFollowing(editor);
              void persistInput();
            }
            showWriting();
          });
        } else showWriting();
        if (editor.dirty && !pendingReply(editor)) schedule();
      }
    }
  }
  function setWriting(open) {
    host.toggleAttribute('data-writing', open);
    if (open && target) host.dataset.replyTarget = target.id;
    else delete host.dataset.replyTarget;
    selection.id = open ? target?.id : null;
  }
  function cancelSend() {
    const waiting = queue.waiting;
    queue.cancel();
    if (waiting) changed();
  }
  function close() {
    cancelSend();
    if (options.close) return void options.close();
    if (newThread) return newThread.close();
    setWriting(false);
    field.blur();
    save();
  }
  field.addEventListener('focus', () => {
    if (signal.aborted) return;
    setWriting(true);
    fitText?.();
    requestAnimationFrame(() => revealBox(host, field));
  });
  // Native content sizing follows wrapping and restored text without
  // measuring every keystroke. Only follow actual changes in line count.
  let previousHeight;
  const growth = new ResizeObserver(([entry]) => {
    const height = entry.contentRect.height;
    // WebKit can retain the old document offset after deleting many lines,
    // then move the controls between touchend and click when focus changes.
    if (height < previousHeight && document.activeElement === field) {
      const end = document.documentElement.scrollHeight - document.documentElement.clientHeight;
      if (scrollY > end) window.scrollTo(0, end);
    }
    if (previousHeight !== undefined && previousHeight !== height) revealBox(host, field);
    previousHeight = height;
  });
  growth.observe(field);
  signal.addEventListener('abort', () => growth.disconnect(), { once: true });
  // Shrinking browser chrome during a scroll is not a request to jump
  // back to the field. Only follow a keyboard covering a visible editor.
  const viewport = window.visualViewport;
  let lastHeight = viewport?.height;
  viewport?.addEventListener('resize', () => {
    const previous = lastHeight;
    lastHeight = viewport.height;
    if (document.activeElement !== field || lastHeight >= previous) return;
    const rect = field.getBoundingClientRect();
    if (rect.top < viewport.offsetTop + previous && rect.bottom > viewport.offsetTop) revealBox(host, field);
  }, { signal });
  function persistInput() {
    const saving = localSave = session.persist(undefined, true);
    return saving.catch(failed).finally(() => { if (localSave === saving) localSave = null; });
  }
  field.addEventListener('input', () => {
    if (signal.aborted || field.readOnly) return;
    pasteWarning = '';
    notice = '';
    selection.remember(target?.id);
    const patch = { body: field.value, caret: { start: field.selectionStart, end: field.selectionEnd } };
    if (preview.sending) {
      keepFollowing(editor, patch, sendingItem);
      void persistInput();
      return;
    }
    if (editor.draft.quotes.length) patch.quotes = editor.draft.quotes.filter(quote =>
      visibleQuote(quote, editor.context.sourceRef, field.value));
    editor.edit(patch);
    void persistInput();
    schedule();
    changed();
  });
  field.addEventListener('compositionstart', () => { composing = true; changed(); });
  field.addEventListener('compositionend', () => { composing = false; changed(); });
  // Discard only a residual Option glyph from a consumed shortcut.
  const input = new PencilInput({ root: host, editor, field, get disposed() { return signal.aborted; } });
  signal.addEventListener('abort', () => input.dispose(), { once: true });
  field.addEventListener('keydown', event => {
    if (event.isComposing || event.keyCode === 229 || composing) return;
    if (event.altKey || event.metaKey) options.shortcut?.(event, input);
    if (event.defaultPrevented) return;
    if (event.key === 'Escape') { event.preventDefault(); close(); }
    if (keyAction(event, { context: 'reply' }).startsWith('send-')) {
      event.preventDefault();
      if (!send.disabled) void submit();
    }
  });
  add.onclick = () => { cancelSend(); picker.click(); };
  field.addEventListener('paste', event => {
    if (signal.aborted) return;
    const images = pasteImages(event, files => files);
    // Keep native text paste, including whitespace. WebKit can offer both
    // a picture and its string representation in a single event.
    if (!images && event.clipboardData?.getData?.('text/plain')) return;
    cancelSend();
    const warning = 'The picture wasn’t added.';
    if (field.readOnly || preview.sending) {
      pasteWarning = warning;
      changed();
      return;
    }
    pasteWarning = '';
    if (!images || images.some(image => !image)) {
      // Match a refused upload: keep Send blocked until the writer
      // acknowledges the failed paste, scoped to this writing cycle.
      editor.rejectedPaste = { id: crypto.randomUUID(), cycle: editor.clientCycleId, message: warning };
      changed();
    }
    if (!images) return;
    selection.remember(target?.id);
    for (const image of images) {
      if (image) void uploads.add(namedPastedImage(image), { pasted: true }).catch(failed);
    }
  });
  picker.onchange = () => {
    const file = picker.files[0];
    picker.value = '';
    if (!signal.aborted && file && !add.disabled && !preview.sending) {
      cancelSend();
      selection.remember(target?.id);
      void uploads.add(file, { fromFilePicker: true }).catch(failed);
    }
  };
  find('[data-close]').onclick = close;
  // A pointer press must not dismiss a phone keyboard during the wait.
  send.onmousedown = event => {
    if (document.activeElement === field) event.preventDefault();
  };
  send.onclick = event => {
    // Return the caret as the user clicks. A late receipt must never
    // steal it back from a different field or a newly opened dialog.
    if (event.detail && host.id === 'reply' && !newThread &&
        !host.closest('dialog') && matchMedia('(min-width: 761px) and (pointer: fine)').matches) {
      field.focus({ preventScroll: true });
    }
    void submit();
  };
  check.onclick = submit;
  if (newThread?.recipient) {
    // A Team action may offer a name on a blank public thread. It must
    // never change the audience of recovered writing or a pending send.
    if (holdsWriting(editor.draft) || pendingReply(editor) || editor.uploadState || session.recovery || editor.conflict) {
      notice = 'Your earlier draft is open. Its recipients haven’t changed.';
    } else {
      editor.offerAddressing([newThread.recipient.id], 'tell');
      notice = 'Everyone in this topic can read this message.';
    }
  }
  setWriting(Boolean(newThread || options.retrying || heldWarning || pendingReply(editor) || editor.holdsReplyWriting));
  showWriting();
  host.dataset.journal = 'ready';
  if (newThread || options.retrying) field.focus({ preventScroll: !newThread });
  if (readingY !== null && scrollY !== readingY) window.scrollTo(0, readingY);
  if (editor.dirty || session.unsettledSave()) schedule();
  if (!field.readOnly) {
    for (const entry of uploads.current()) {
      if (uncertain(entry) && uploads.selected(entry) && uploads.pinned(entry)) void recover(entry, false);
    }
  }
  if (editor.draft.attachments.length) void uploads.validateRetained({ signal }).then(changed, failed);

  // The journal can replace queued typing while this visit owns the
  // editor. Before retiring it, put a strict write after the last edit.
  // Navigation never waits for the network or the autosave delay.
  async function keepReply() {
    cancelSend();
    if (heldWarning) return !signal.aborted;
    try {
      if (keepingFile()) {
        throw Error('Wait for the file to save on this device or remove it before leaving.');
      }
      await flushReply(session, signal, localSave);
      return !signal.aborted;
    } catch (error) {
      failed(error);
      return false;
    }
  }
  return Object.assign(keepReply, { target, journal, field, editor, host, save, failed });
}
