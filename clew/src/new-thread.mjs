import { openJournal } from '../../web/journal.mjs';
import { mountReply } from './reply.mjs';

// The topic and the selected message have distinct journal keys. Switch
// between them only after the current writer has kept the last local edit.
export function mountWriting(host, { editor, ...options }, { write, published, resume, remember }) {
  const { signal, selection, messages, bootstrap, topicId } = options;
  const page = document.getElementById('clew'), start = document.getElementById('new-thread');
  const target = selection.id;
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
    const win = {
      get sessionStorage() { return window.sessionStorage; },
      performance,
      addEventListener: (type, listener) => window.addEventListener(type, listener, { signal }),
    };
    journal = await openJournal({ instanceId: bootstrap.instance_id, actor: bootstrap.actor,
      topicId, person: Boolean(bootstrap.person), win });
    if (signal.aborted) return journal.close();
    try { journal.keepForTopicSwitch(); } catch { /* recovery can still discover unsaved writing */ }
  }

  async function show(create, initial = false, openingEditor = null) {
    if (signal.aborted || switching || leaving || create && !canStart) return;
    if (create && creating && keep) return host.querySelector('textarea').focus();
    switching = true;
    start.disabled = true;
    try {
      if (keep && !await keep()) return;
      if (signal.aborted) return;
      const returning = creating && !create;
      if (create && !creating) {
        remember();
        offset = scrollY;
      }
      owner?.abort();
      owner = new AbortController();
      keep = null;
      creating = create;
      page.toggleAttribute('data-new-thread', create);
      host.replaceChildren();
      delete host.dataset.journal;
      if (returning) {
        resume();
        window.scrollTo(0, offset);
        start.focus({ preventScroll: true });
      }
      selection.id = target;
      if (!create && messages().size && !target) {
        host.dataset.journal = 'read-only';
        host.textContent = 'No public message to reply to in this thread.';
        return;
      }
      if (!journal) await openLease();
      if (signal.aborted) return;
      keep = await mountReply(host, {
        ...options, journal, signal: owner.signal,
        // The opening's topic draft predates any edits made in this visit.
        editor: openingEditor,
        selection: create ? { remember() {} } : selection,
        newThread: create ? {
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
  document.addEventListener('keydown', event => {
    if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.ctrlKey || event.shiftKey ||
        event.target.isContentEditable || event.target.closest?.('input, textarea, select, [role=textbox]') ||
        page.hidden || start.hidden || start.disabled) return;
    if (event.metaKey && !event.altKey && event.code === 'KeyN' ||
        event.altKey && !event.metaKey && ['KeyD', 'KeyM'].includes(event.code)) {
      if (document.querySelector('dialog[open], .fold-menu:not([hidden])')) return;
      event.preventDefault();
      if (!event.repeat) void show(true);
    }
  }, { signal });
  return {
    ready: show(write && canStart, true, editor),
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
