// Imported only by Edit. Keep the Reader's reply, selection and draft
// independent from the message edit's lock, journal and recovery state.
import { mountWritingField } from './mentions.mjs';
import { MessageEdit, focusMessageEdit } from '../../web/message-edit.mjs';
import { mayEdit, MessageEditWriting, messageEditStore } from '../../web/message-edit-writing.mjs';
import { RuntimeAuthority } from '../../web/session.mjs';
import { checkedView } from '../../web/freshness.mjs';
import { actorId, actorName, nameForId } from '../../web/actor-names.mjs';

export async function editWords(room, message, host, words, signal, done) {
  const { bootstrap, api } = room;
  const { id, topic_id } = message;
  const current = () => {
    const live = room.views.messages.get(id);
    return !signal.aborted && !api.peopleChecking && live?.topic_id === topic_id &&
      live.revision === message.revision && mayEdit(live, { actor: bootstrap.actor, actorKind: bootstrap.actor_kind });
  };
  if (!current() || message.preview) throw Error('This message is no longer available to edit.');
  const store = await messageEditStore({ instance_id: bootstrap.instance_id, actor_id: bootstrap.actor, message_id: id });
  let writing, view, mentions;
  const close = () => {
    view?.dispose();
    if (writing) {
      writing.changed = () => {};
      writing.close(writing.sending);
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
      command: (request, options) => api.command(request, {
        ...options, waitForReader: () => api.waitForPeople(signal),
      }),
    };
    writing = new MessageEditWriting({ message: { ...message }, bootstrap, api: editApi, store, read, authority: () => runtime.current,
      imageRegistry: { api, bootstrap, runtime, get disposed() { return signal.aborted; } } });
    await writing.load();
    if (!current()) throw Error('This message changed. Please reopen it.');
    await writing.start();
    if (!current()) throw Error('This message changed. Please reopen it.');
    const names = new Map(room.views.participants.map(person => [actorId(person), actorName(person)]));
    view = new MessageEdit({ host, writing, words, nameOf: key => names.get(key) ?? nameForId(key),
      submit: action => mentions.whenChecked(action, () => writing.images?.uploads?.editor.localVersion),
      done: state => done(state, writing.result) });
    mentions = mountWritingField(view.field, { ...room, signal }, message);
    view.cancel.textContent = 'Cancel';
    view.cancel.title = 'Discard this edit. Escape keeps the draft.';
    const shortcut = document.createElement('span');
    shortcut.textContent = '⌘↵';
    view.save.replaceChildren('Save', shortcut);
    view.save.setAttribute('aria-keyshortcuts', 'Meta+Enter Control+Enter');
    const paint = writing.changed;
    writing.changed = () => {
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
  } catch (error) {
    signal.removeEventListener('abort', close);
    close();
    throw error;
  }
}
