import { openJournal } from '../../web/journal.mjs';
import { keyAction, written } from '../../web/editor.mjs';
import { checkReply, openWriter, pendingReply } from './writer.mjs';

// Only compensate a refresh while writing in view. Someone scrolling back
// through the source should stay where they are, even with the keyboard up.
export function holdReply(host) {
  if (!host.contains(document.activeElement)) return;
  const box = host.querySelector('textarea');
  const { top, bottom } = box.getBoundingClientRect();
  const viewport = window.visualViewport, offset = viewport?.offsetTop ?? 0;
  if (bottom <= offset || top >= offset + (viewport?.height ?? innerHeight)) return;
  return () => {
    const moved = box.getBoundingClientRect().top - top;
    if (moved) window.scrollBy(0, moved);
  };
}

function revealBox(host, field) {
  if (document.activeElement !== field) return;
  const viewport = window.visualViewport;
  const top = viewport?.offsetTop ?? 0, height = viewport?.height ?? innerHeight;
  const rect = host.querySelector('.reply-box').getBoundingClientRect();
  const end = rect.height < height ? rect.bottom : field.getBoundingClientRect().bottom;
  const clearance = height >= 600 ? 120 : 8;
  if (end > top + height - clearance) window.scrollBy(0, end - top - height + clearance);
  else if (rect.top < top) window.scrollBy(0, rect.top - top - 8);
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

// One writer lease per visit. Read exactly the addressed message's draft.
// Session storage keeps only a pointer, never text, file data or credentials.
export async function mountReply(host, options) {
  const { bootstrap, topicId, signal, refresh, views, selection } = options;
  const target = selection.id ? views.messages.get(selection.id) :
    [...views.messages.values()].filter(item => !item.whisper && !item.withheld && !item.removal)
      .sort((a, b) => b.seq - a.seq)[0];
  if (selection.id && !target) {
    selection.remember(null);
    throw Error('This reply target is unavailable. Reload to choose a new one.');
  }
  signal.throwIfAborted();
  const win = {
    get sessionStorage() { return window.sessionStorage; },
    performance,
    addEventListener: (type, listener) => window.addEventListener(type, listener, { signal }),
  };
  const journal = await openJournal({ instanceId: bootstrap.instance_id, actor: bootstrap.actor,
    topicId, person: Boolean(bootstrap.person), win });
  if (signal.aborted) return journal.close();
  let session, timer, currentSave, busy = false, composing = false, notice = '';
  const cancelSave = () => clearTimeout(timer);
  function schedule() {
    cancelSave();
    if (!signal.aborted) timer = setTimeout(save, 500);
  }
  function save() {
    cancelSave();
    if (signal.aborted || busy || pendingReply(editor) || !(editor.dirty || session.unsettledSave()) || editor.conflict) return;
    currentSave = session.save().catch(failed).finally(changed);
  }
  signal.addEventListener('abort', () => {
    cancelSave();
    for (const upload of session?.uploads.aborters.values() ?? []) upload.abort();
    setWriting(false);
    // Allow strict local writes already queued by the last keystroke to
    // finish. Never dispatch another operation for a retired visit.
    Promise.allSettled([currentSave, session?.queue, ...journal.queues.values()]).then(() => journal.close());
  }, { once: true });
  try { journal.keepForTopicSwitch(); } catch { /* recovery can still discover unsaved writing */ }

  function published() {
    if (signal.aborted) return;
    selection.remember(null);
    notice = 'Sent.';
    void refresh();
  }
  session = await openWriter({ ...options, journal, target, changed, published, schedule, cancelSave });
  if (signal.aborted) return;
  const { editor, uploads } = session;
  host.replaceChildren(document.getElementById('reply-controls').content.cloneNode(true));
  const find = selector => host.querySelector(selector);
  const field = find('textarea'), send = find('[data-send]'), check = find('[data-check]');
  const status = find('[role=status]'), add = find('[data-add]'), picker = find('input'), files = find('.reply-files');
  const recipients = find('.reply-to strong');
  const text = (node, value) => { if (node.textContent !== value) node.textContent = value; };
  let fileState;
  function showFiles() {
    const rows = uploads.current().map(entry => [entry.selection_id, entry.file?.name ??
      entry.ready_descriptor?.name ?? 'File', uploads.status(entry.selection_id)]);
    const next = JSON.stringify(rows);
    if (next === fileState) return;
    fileState = next;
    files.replaceChildren(...rows.map(([id, name, state]) => {
      const row = document.createElement('div');
      row.append(name + ' · ' + state);
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.textContent = 'Remove';
      remove.setAttribute('aria-label', 'Remove ' + name);
      remove.onclick = () => { if (!busy) void uploads.remove(id).catch(failed); };
      row.append(remove);
      return row;
    }));
  }
  function failed(error) {
    notice = error.message || 'Couldn’t save this reply. Keep this page open.';
    changed();
  }
  function changed() {
    if (signal.aborted) return;
    const pending = pendingReply(editor), locked = Boolean(busy || pending || editor.conflict || session.recovery);
    const disabled = locked || composing || !written(editor.draft) || Boolean(uploads.pending());
    const hideCheck = busy || !pending || Boolean(session.recovery);
    if (field.readOnly !== locked) field.readOnly = add.disabled = locked;
    if (send.disabled !== disabled) send.disabled = disabled;
    if (check.hidden !== hideCheck) check.hidden = hideCheck;
    const names = [...editor.draft.addressees, ...editor.offeredAddressees];
    text(recipients, names.join(', ') || 'this thread');
    text(status, session.recovery || editor.conflict ? 'This draft changed. Review it in the full editor.' :
      editor.journalError ? 'Couldn’t keep this draft on this device. Keep this page open.' :
      busy ? 'Sending…' : pending ? 'Send unconfirmed. Check before trying again.' :
      session.unsettledSave()?.error ? 'Draft saved on this device only.' : notice);
    if (editor.uploadState || files.childElementCount) showFiles();
  }
  function showWriting() {
    const draft = pendingReply(editor)?.snapshot ?? editor.draft;
    if (field.value !== draft.body) {
      field.value = draft.body;
      if (draft.caret) field.setSelectionRange(draft.caret.start, draft.caret.end);
    }
    changed();
  }
  async function submit() {
    if (busy || composing || signal.aborted) return;
    const prior = pendingReply(editor);
    if (!prior && send.disabled) return;
    busy = true;
    cancelSave();
    changed();
    try {
      const item = prior ? await checkReply(session, prior) : await session.send();
      if (item.status === 'refused') notice = item.receipt?.error?.message ?? 'Couldn’t send. Review your reply.';
    } catch (error) { failed(error); }
    finally {
      busy = false;
      if (!signal.aborted) {
        showWriting();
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
  function close() {
    setWriting(false);
    field.blur();
    save();
  }
  field.addEventListener('focus', () => {
    if (signal.aborted) return;
    setWriting(true);
    requestAnimationFrame(() => revealBox(host, field));
  });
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
  field.addEventListener('input', () => {
    if (signal.aborted || field.readOnly) return;
    notice = '';
    selection.remember(target?.id);
    editor.edit({ body: field.value, caret: { start: field.selectionStart, end: field.selectionEnd } });
    void session.persist(undefined, true).catch(failed);
    schedule();
    changed();
  });
  field.addEventListener('compositionstart', () => { composing = true; changed(); });
  field.addEventListener('compositionend', () => { composing = false; changed(); });
  field.addEventListener('keydown', event => {
    if (event.isComposing || event.keyCode === 229 || composing) return;
    if (event.key === 'Escape') { event.preventDefault(); close(); }
    if (keyAction(event, { context: 'reply' }).startsWith('send-')) {
      event.preventDefault();
      if (!send.disabled) void submit();
    }
  });
  add.onclick = () => picker.click();
  picker.onchange = () => {
    const file = picker.files[0];
    picker.value = '';
    if (!signal.aborted && file && !add.disabled) {
      selection.remember(target?.id);
      void uploads.add(file, { fromFilePicker: true }).catch(failed);
    }
  };
  find('[data-close]').onclick = close;
  send.onclick = check.onclick = submit;
  setWriting(Boolean(pendingReply(editor) || editor.holdsReplyWriting));
  showWriting();
  host.dataset.journal = 'ready';
  if (editor.dirty || session.unsettledSave()) schedule();
  if (editor.draft.attachments.length) void uploads.validateRetained({ signal }).then(changed, failed);

  // The journal can replace queued typing while this visit owns the
  // editor. Before retiring it, put a strict write after the last edit.
  // Navigation never waits for the network or the autosave delay.
  return async function keepReply() {
    try {
      if (uploads.current().some(entry => ['capturing', 'memory-only'].includes(entry.bytes_state))) {
        throw Error('Wait for the file to save on this device or remove it before leaving.');
      }
      if (editor.dirty || editor.journalError || editor.uploadState || pendingReply(editor)) {
        let version;
        do {
          version = editor.localVersion;
          await session.persist();
        } while (!signal.aborted && version !== editor.localVersion);
      }
      return !signal.aborted;
    } catch (error) {
      failed(error);
      return false;
    }
  };
}
