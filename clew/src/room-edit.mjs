// Imported only by Edit. Keep the Reader's reply, selection and draft
// independent from the message edit's lock, journal and recovery state.
import { unconfirmed } from '../../web/api.mjs';
import { mountMentions } from './mentions.mjs';
import { MessageEdit, focusMessageEdit } from '../../web/message-edit.mjs';
import { mayEdit, MessageEditWriting, messageEditStore } from '../../web/message-edit-writing.mjs';
import { currentImages } from '../../web/upload-state.mjs';
import { RuntimeAuthority } from '../../web/session.mjs';
import { checkedView } from '../../web/freshness.mjs';
import { actorId, actorName, nameForId } from '../../web/actor-names.mjs';

export async function editWords(room, message, host, words, signal, done, blocked) {
  const { bootstrap, api } = room;
  const { id, topic_id } = message;
  const current = () => {
    const live = room.views.messages.get(id);
    return !signal.aborted && !api.peopleChecking && live?.topic_id === topic_id &&
      live.revision === message.revision && mayEdit(live, { actor: bootstrap.actor, actorKind: bootstrap.actor_kind });
  };
  if (!current() || message.preview) throw Error('This message is no longer available to edit.');
  const store = await messageEditStore({ instance_id: bootstrap.instance_id, actor_id: bootstrap.actor, message_id: id });
  let writing, view, mentions, saving, stored, coreDraft, coreRevision = 0;
  const outstanding = new Map();
  // Only a successful strict transaction replaces the device copy. An
  // older write may commit even if the one queued behind it fails.
  const journal = {
    ...store,
    async get() {
      stored = await store.get();
      return stored;
    },
    async put(row) {
      // Before a fresh open answers, only the holder is established.
      // Published words here would look like a local edit on retry.
      if (!writing.started && !writing.fromDevice && !row.pending) delete row.value;
      await store.put(row);
      stored = row;
    },
  };
  // Only an image selection that reopens from storage can make a
  // clean text row take precedence over Core. Captures can fail with
  // a chip still in memory. Observe this edit's serialized journal.
  let storedImages = false, switchingImages = false;
  const images = store.images.journal, backend = images.backend;
  const observe = method => async (row, ...args) => {
    const selected = currentImages(row.snapshot).length > 0;
    switchingImages = selected !== storedImages;
    try {
      const result = await backend[method](row, ...args);
      if (result !== false) storedImages = selected;
      return result;
    } finally { switchingImages = false; }
  };
  images.backend = { ...backend, put: observe('put'), capture: observe('capture'), releaseBytes: observe('releaseBytes') };
  function unsafe() {
    // Opening can show a Core draft whose device write just failed.
    // Check which words will reopen even before the first keystroke.
    if (writing.over) return false;
    if (saving) return true;
    // Mirror MessageEditWriting.start(): a clean device row defers to
    // Core. An older draft in flight can still change what reopens.
    if (typeof stored?.value === 'string') {
      const differs = stored.value !== writing.value;
      if (stored.pending || stored.value !== stored.kept || stored.value !== stored.base.body) return differs;
      // While the selection can still flip, both paths must be safe.
      if (switchingImages && differs) return true;
      if (!switchingImages && storedImages) return differs;
    }
    // Losing the session does not put unchanged, published text at
    // risk. A non-base draft still needs a reliable copy on this device.
    if (coreDraft !== writing.value) return true;
    if ((writing.elsewhere || writing.draftClosed) && writing.value !== writing.base.body) return true;
    for (const { body } of outstanding.values()) if (body !== writing.value) return true;
    return false;
  }
  const warn = event => {
    if (!unsafe()) return;
    event.preventDefault();
    event.returnValue = '';
  };
  const canLeave = () => {
    if (!unsafe()) return true;
    blocked();
    return false;
  };
  const stopWarning = () => window.removeEventListener('beforeunload', warn);
  const close = () => {
    if (room.canLeaveEdit === canLeave) delete room.canLeaveEdit;
    view?.dispose();
    if (writing) {
      writing.changed = () => {};
      // Keep protecting a pending write during Reader teardown.
      writing.close(writing.sending).then(stopWarning, stopWarning);
    } else store.close();
  };
  async function read() {
    const source = checkedView(await api.view('source', { kind: 'message', id },
      { signal, readClass: 'foreground' }), bootstrap.instance_id);
    if (source.source_ref?.kind !== 'message' || source.source_ref.id !== id ||
        source.topic_id !== topic_id || source.preview || source.removal || source.withheld ||
        !Number.isSafeInteger(source.revision) || typeof source.body !== 'string') throw Error();
    return { revision: source.revision, body: source.body, attachments: source.attachments ?? [],
      added_edit_asks: source.added_edit_asks ?? [] };
  }
  try {
    const runtime = new RuntimeAuthority({ api, authority: bootstrap.authority, instanceId: bootstrap.instance_id });
    // Only a request stopped locally before dispatch may resume after
    // the same reader is confirmed. The edit journal owns lost receipts.
    const editApi = {
      view: (...args) => api.view(...args),
      async command(request, options) {
        // A busy replay tells us nothing about an earlier attempt that
        // lost its answer. A later session revision can also fence it out.
        const draft = request.kind === 'message.edit_draft', operation = request.operation_id;
        const replay = outstanding.has(operation);
        if (draft) outstanding.set(operation, { body: request.args.body, revision: request.expected.session_revision });
        let receipt;
        try {
          receipt = await api.command(request, {
            ...options, waitForReader: () => api.waitForPeople(signal),
          });
        } catch (error) {
          if (draft && !replay && !unconfirmed(error)) outstanding.delete(operation);
          throw error;
        }
        if (writing.exact(receipt, request)) {
          if (draft && (!replay || receipt.recorded === true)) outstanding.delete(operation);
          const revision = receipt.result?.session_revision;
          if (receipt.status === 'committed' && (draft || request.kind === 'message.edit_open') &&
              Number.isSafeInteger(revision) && revision >= coreRevision) {
            coreDraft = draft ? request.args.body : receipt.result.draft;
            coreRevision = revision;
            // A retake or a newer draft supersedes every operation
            // whose expected session revision can no longer commit.
            for (const [id, attempt] of outstanding) if (attempt.revision < revision) outstanding.delete(id);
          }
        }
        return receipt;
      },
    };
    writing = new MessageEditWriting({ message: { ...message }, bootstrap, api: editApi, store: journal, read, authority: () => runtime.current,
      imageRegistry: { api, bootstrap, runtime, get disposed() { return signal.aborted; } } });
    await writing.load();
    storedImages = writing.images.hasImages;
    if (!current()) throw Error('This message changed. Please reopen it.');
    await writing.start();
    if (!current()) throw Error('This message changed. Please reopen it.');
    const names = new Map(room.views.participants.map(person => [actorId(person), actorName(person)]));
    view = new MessageEdit({ host, writing, words, nameOf: key => names.get(key) ?? nameForId(key),
      submit: action => mentions.whenChecked(action, () => writing.images?.uploads?.editor.localVersion),
      done: state => done(state, writing.result) });
    mentions = mountMentions(view.field, { ...room, signal }, message);
    view.cancel.textContent = 'Cancel';
    view.cancel.title = 'Discard this edit. Escape keeps the draft.';
    const shortcut = document.createElement('span');
    shortcut.textContent = '⌘↵';
    view.save.replaceChildren('Save', shortcut);
    view.save.setAttribute('aria-keyshortcuts', 'Meta+Enter Control+Enter');
    room.canLeaveEdit = canLeave;
    window.addEventListener('beforeunload', warn);
    const paint = writing.changed;
    let text = writing.value;
    writing.changed = () => {
      if (!writing.over && text !== writing.value) {
        text = writing.value;
        // edit() queues before notifying. Even undo can have an older
        // write in front of it. Wait through the newest queued snapshot.
        const write = saving = writing.serial.catch(() => {});
        write.then(() => { if (saving === write) saving = null; });
      }
      host.toggleAttribute('data-changed', writing.dirty);
      paint();
    };
    host.toggleAttribute('data-changed', writing.dirty);
    host.addEventListener('keydown', event => {
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
      if (event.key === 'Enter' && event.target === view.field && (event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        view.save.click();
      }
    }, { signal });
    signal.addEventListener('abort', close, { once: true });
    words.hidden = true;
    host.hidden = false;
    if (!CSS.supports('field-sizing: content')) {
      const fit = () => {
        view.field.style.height = 'auto';
        view.field.style.height = view.field.scrollHeight + 'px';
      };
      let width = 0;
      const resize = new ResizeObserver(([entry]) => {
        if (entry.contentRect.width && entry.contentRect.width !== width) {
          width = entry.contentRect.width;
          fit();
        }
      });
      resize.observe(host);
      signal.addEventListener('abort', () => resize.disconnect(), { once: true });
      view.field.addEventListener('input', fit, { signal });
      fit();
    }
    focusMessageEdit(view.field);
    await writing.resume();
    // Both Back and Escape promise to keep the edit. A failed write
    // leaves the field available to retry, save or explicitly discard.
    return async () => {
      const value = writing.value;
      if (saving) await saving;
      return !signal.aborted && value === writing.value && canLeave();
    };
  } catch (error) {
    signal.removeEventListener('abort', close);
    close();
    throw error;
  }
}
