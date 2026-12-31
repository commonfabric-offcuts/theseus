import { pencilShortcut } from '../../web/pencil-keys.mjs';
import { openJournal } from '../../web/journal.mjs';
import { mountReply } from './reply.mjs';

export function writingJournal(bootstrap, topicId, signal) {
  const win = {
    get sessionStorage() { return window.sessionStorage; },
    performance,
    addEventListener: (type, listener) => window.addEventListener(type, listener, { signal }),
  };
  return openJournal({ instanceId: bootstrap.instance_id, actor: bootstrap.actor,
    topicId, person: Boolean(bootstrap.person), win });
}

// The topic and the selected message have distinct journal keys. Switch
// between them only after the current writer has kept the last local edit.
export function mountWriting(host, { editor, ...options }, { write, published, resume, remember, closePanels }) {
  const { signal, selection, messages, bootstrap, topicId } = options;
  const page = document.getElementById('clew'), start = document.getElementById('new-thread');
  let target = selection.id, confirmAnswer;
  const canStart = !start.hidden;
  let journal, owner, keep, leaving = false, switching = false, creating = false, offset;
  signal.addEventListener('abort', () => {
    owner?.abort();
    if (journal) Promise.allSettled(journal.queues.values()).then(() => journal.close());
    start.hidden = true;
    delete page.dataset.newThread;
  }, { once: true });

  // Keep a single lease across editor changes, including a quick
  // Close and reopen before a picture or an autosave has reached Core.
  async function openLease() {
    journal = await writingJournal(bootstrap, topicId, signal);
    if (signal.aborted) return journal.close();
    try { journal.keepForTopicSwitch(); } catch { /* recovery can still discover unsaved writing */ }
  }

  async function show(create, initial = false, openingEditor = null, requested = target, recipient) {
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
      if (!journal) await openLease();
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
          recipient,
          close: () => show(false),
          published(id) { if (!leaving && !switching) published(id, target); },
        } : null,
      });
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
        document.documentElement.classList.contains('show-team') ||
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
    async message(actor) {
      await ready;
      if (!creating && !signal.aborted) return show(true, false, null, target, actor);
    },
    async primary() { await ready; return creating || switching || leaving ? null : keep; },
    // For you shares this visit's journal. Hand off a matching draft
    // only after its final local write, and restore it after panel edits.
    async borrow(id) {
      await ready;
      if (!journal || leaving || switching || signal.aborted) throw Error('Reply unavailable');
      if (creating || !keep || target !== id) return { journal, release() {} };
      if (!await keep()) throw Error('Couldn’t keep your current reply.');
      signal.throwIfAborted();
      owner.abort();
      keep = null;
      await Promise.allSettled(journal.queues.values());
      return { journal, release: () => show(false, false, null, id) };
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
