import { pencilShortcut } from '../../web/pencil-keys.mjs';
import { openJournal } from '../../web/journal.mjs';
import { mountReply } from './reply.mjs';
import { replyContext, recoverTopicReply } from './writer.mjs';
import { completeReturn, pendingReturn } from './window-return.mjs';
import { editorKey } from '../../web/editor.mjs';

// The topic and the selected message have distinct journal keys. Switch
// between them only after the current writer has kept the last local edit.
export function mountWriting(host, { editor, ...options }, { write, published, resume, remember, closePanels }) {
  const { signal, selection, messages, bootstrap, topicId } = options;
  const page = document.getElementById('clew'), start = document.getElementById('new-thread');
  let target = selection.id, confirmAnswer;
  const canStart = !start.hidden;
  const leases = new Map();
  let journal, owner, keep, leaving = false, switching = false, creating = false, offset;
  signal.addEventListener('abort', () => {
    owner?.abort();
    for (const lease of leases.values()) {
      Promise.allSettled(lease.queues.values()).then(() => lease.close());
    }
    start.hidden = true;
    delete page.dataset.newThread;
  }, { once: true });

  // A popup takes the whole writer lock, including any other draft on it.
  // Keep replies in different threads on distinct writers from the outset.
  // New thread has a topic-wide writer, opened only when used.
  async function openLease(root) {
    const win = {
      get sessionStorage() { return window.sessionStorage; },
      performance,
      addEventListener: (type, listener) => window.addEventListener(type, listener, { signal }),
    };
    let expected = !creating && (options.transfer?.writer || root && pendingReturn(bootstrap, topicId, root)?.writer);
    // openJournal uses this argument only for the tab's return hint.
    // The editor, its persisted keys and all reads still use the real topic.
    const returnScope = [topicId, root];
    const switchKey = scope => 'aim-next-return-writing:' + JSON.stringify([bootstrap.instance_id, bootstrap.actor, scope]);
    const key = switchKey(returnScope), topicKey = switchKey(topicId);
    // An older Clew kept all this tab's replies and New thread under
    // one writer. Keep that ID for New thread and the replies still to
    // be visited. The old key can then follow the page on a rollback.
    const storage = win.sessionStorage, topicDraft = switchKey([topicId, null]);
    const prior = storage.getItem(topicKey);
    if (/^[0-9a-f-]{36}$/.test(prior ?? '') && !storage.getItem(topicDraft)) {
      storage.setItem(topicDraft, prior);
    }
    const previous = root && prior && storage.getItem(topicDraft);
    // The generic sign-in hint can name the same writer for every new
    // thread. Seed a fresh thread hint in that case, before taking a lock.
    const hint = storage.getItem(key);
    if (!expected && (root && bootstrap.person && !hint || options.windows?.reserved(hint))) {
      storage.setItem(key, crypto.randomUUID());
    }
    for (let attempt = 0; ; attempt++) {
      if (expected) storage.setItem(key, expected);
      journal = await openJournal({ instanceId: bootstrap.instance_id, actor: bootstrap.actor,
        topicId: returnScope, person: Boolean(bootstrap.person), win });
      if (signal.aborted) return journal.close();
      if (!expected || journal.writerId === expected) {
        if (!previous || previous === journal.writerId) break;
        // Do not strand an adopted draft if the tab cannot record its ID.
        try {
          journal.keepForTopicSwitch();
          journal.previousTopicWriter = previous;
          const item = messages().get(target);
          const editorId = item && editorKey(replyContext(bootstrap, topicId, item));
          const own = editorId && await journal.own(editorId);
          const moved = editorId && !own && await recoverTopicReply(journal, editorId, signal);
          if (signal.aborted) return journal.close();
          if (moved || own) storage.setItem(topicKey, journal.writerId);
          if (!moved) break;
          // Adoption holds the old lock until close. Reopen just our own
          // writer so another window can still recover a sibling draft.
          expected = journal.writerId;
          journal.close();
          journal = null;
          continue;
        } catch (error) {
          journal.close();
          journal = null;
          throw error;
        }
      }
      // A normal tab may start another writer. A move must resume the
      // exact one we saved, even when pagehide is still draining its queue.
      journal.close();
      journal = null;
      if (attempt >= 8) throw Error('This draft is still open. Close its other window and reload.');
      await new Promise(resolve => setTimeout(resolve, 80));
      if (signal.aborted) return;
    }
    leases.set(root, journal);
    try { journal.keepForTopicSwitch(); } catch { /* recovery can still discover unsaved writing */ }
  }

  async function show(create, initial = false, openingEditor = null, requested = target) {
    if (signal.aborted || switching || leaving || create && !canStart) return;
    // Close the full list through its own history entry before opening
    // the editor, so Back still returns to the original reading position.
    const list = document.getElementById('all-threads');
    if (create && !list.hidden) {
      if (start.disabled) return;
      start.disabled = true;
      list.addEventListener('toggle', () => {
        start.disabled = false;
        if (list.hidden) void show(true);
      }, { once: true, signal });
      list.dispatchEvent(new Event('dismiss'));
      return;
    }
    if (create && creating && keep) return host.querySelector('textarea').focus();
    switching = true;
    start.disabled = true;
    try {
      if (keep && !await keep()) return;
      if (signal.aborted) return;
      if (create) closePanels();
      const returning = creating && !create;
      if (create && !creating) {
        remember();
        offset = scrollY;
      }
      owner?.abort();
      owner = new AbortController();
      keep = null;
      creating = create;
      if (returning) {
        // WebKit can still scroll a just-focused textarea into view in
        // the next frame. Move focus before making history tall again.
        start.disabled = false;
        start.focus({ preventScroll: true });
      }
      host.replaceChildren();
      delete host.dataset.journal;
      page.toggleAttribute('data-new-thread', create);
      if (returning) {
        resume();
        window.scrollTo(0, offset);
      }
      target = requested;
      confirmAnswer = null;
      selection.id = target;
      if (!create && messages().size && !target) {
        host.dataset.journal = 'read-only';
        host.textContent = 'No public message to reply to in this thread.';
        return;
      }
      const root = create ? null : options.threadId ?? null;
      journal = leases.get(root);
      if (!journal) await openLease(root);
      if (signal.aborted) return;
      keep = await mountReply(host, {
        ...options, journal, shortcut, signal: owner.signal,
        confirmed(result) {
          if (result?.answered_ask?.id === target && !creating) confirmAnswer?.(result);
        },
        // The opening's topic draft predates any edits made in this visit.
        editor: openingEditor,
        selection: create ? { remember() {} } : selection,
        newThread: create ? {
          close: () => show(false),
          published(id) { if (!leaving && !switching) published(id, target); },
        } : null,
      });
      if (!signal.aborted && root && keep) completeReturn(bootstrap, topicId, root, journal.writerId, keep.target.id);
      const transfer = options.transfer;
      if (!signal.aborted && !create && transfer?.caret && keep?.target.id === transfer.target) {
        keep.field.setSelectionRange(...transfer.caret);
      }
    } catch (error) {
      if (signal.aborted) return;
      host.dataset.journal = 'unavailable';
      host.textContent = error.message || 'Couldn’t open the draft. Reload to try again.';
      if (create) {
        const close = document.createElement('button');
        close.textContent = 'Close';
        close.onclick = () => show(false);
        host.append(' ', close);
      }
      if (initial) throw error;
    } finally {
      switching = false;
      if (!signal.aborted) start.disabled = false;
    }
  }
  start.addEventListener('click', () => show(true), { signal });
  // Only our own writing field may surrender a text shortcut. Other
  // inputs, open menus and input methods keep their keystrokes.
  function shortcut(event, input) {
    if (event.defaultPrevented || event.isComposing || event.keyCode === 229 ||
        pencilShortcut(event) !== 'message' || page.hidden || start.hidden ||
        document.querySelector('dialog[open], .fold-menu:not([hidden])')) return;
    event.preventDefault();
    if (event.repeat || start.disabled || input?.take() === false) return;
    void show(true);
  }
  document.addEventListener('keydown', event => {
    if (!event.target.isContentEditable && !event.target.closest?.('input, textarea, select, [role=textbox]')) {
      shortcut(event);
    }
  }, { signal });
  const ready = show(write && canStart, true, editor);
  return {
    ready,
    async primary() { await ready.catch(() => {}); return creating || switching || leaving ? null : keep; },
    // No field exists while storage is opening (including Retry). Navigation
    // can retire that attempt, but must never skip a live field's strict save.
    handoff() {
      if (creating || leaving || switching && keep) return null;
      return { primary: keep, target };
    },
    async answer(id, done) {
      await ready;
      const current = () => !signal.aborted && !leaving && !creating && !switching &&
        messages().get(id)?.question?.waiting_on?.includes(bootstrap.actor);
      if (!current()) throw Error('Ask unavailable');
      if (id !== target) await show(false, false, null, id);
      const input = host.querySelector('textarea');
      if (!current() || target !== id || !input || !keep) throw Error('Reply unavailable');
      confirmAnswer = done;
      input.focus();
    },
    async keep() {
      // A late receipt cannot supersede an explicit navigation while
      // the final local write is in progress.
      leaving = true;
      if (keep && !await keep()) {
        leaving = false;
        return false;
      }
      return !signal.aborted;
    },
  };
}
