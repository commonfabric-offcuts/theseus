import { timingCall } from '../../web/action-timing.mjs';
import { pencilShortcut } from '../../web/pencil-keys.mjs';
import { openJournal } from '../../web/journal.mjs';
import { mountReply, quoteText } from './reply.mjs';
import { replyContext, recoverTopicReply } from './writer.mjs';
import { completeReturn, pendingReturn } from './window-return.mjs';
import { editorKey } from '../../web/editor.mjs';

// Window listeners at the event target can run in registration order.
// Flush and close each live writer before app teardown aborts their signals.
const departure = new EventTarget();
const reloading = () => performance.getEntriesByType('navigation')[0]?.type === 'reload';
export function closeWriting() {
  departure.dispatchEvent(new Event('pagehide'));
}

async function openAttempt(bootstrap, topicId, signal) {
  // Even a failed attempt registers pagehide. Retire its listener before Retry.
  const attempt = new AbortController();
  const lifetime = AbortSignal.any([signal, attempt.signal]);
  const win = {
    get sessionStorage() { return window.sessionStorage; },
    performance,
    addEventListener: (type, listener, options) => departure.addEventListener(type, listener,
      { ...options, signal: lifetime }),
  };
  try {
    const journal = await openJournal({ instanceId: bootstrap.instance_id, actor: bootstrap.actor,
      topicId, person: Boolean(bootstrap.person), win });
    const close = journal.close.bind(journal);
    journal.close = () => { attempt.abort(); close(); };
    return journal;
  } catch (error) {
    attempt.abort();
    throw error;
  }
}

// A popup takes the whole writer lock, including any other draft on it.
// Keep replies in different threads on distinct writers from the outset.
// New thread has a topic-wide writer, opened only when used.
export async function writingJournal({ bootstrap, windows, windowView, transfer }, topicId, root, item, signal, expected) {
  let journal;
  // openJournal uses this argument only for the tab's return hint.
  // The editor, its persisted keys and all reads still use the real topic.
  const returnScope = [topicId, root];
  const switchKey = scope => 'aim-next-return-writing:' + JSON.stringify([bootstrap.instance_id, bootstrap.actor, scope]);
  const key = switchKey(returnScope), topicKey = switchKey(topicId);
  // An older Clew kept all this tab's replies and New thread under
  // one writer. Keep that ID for New thread and the replies still to
  // be visited. The old key can then follow the page on a rollback.
  const storage = window.sessionStorage, topicDraft = switchKey([topicId, null]);
  const prior = storage.getItem(topicKey);
  if (/^[0-9a-f-]{36}$/.test(prior ?? '') && !storage.getItem(topicDraft)) {
    storage.setItem(topicDraft, prior);
  }
  const previous = root && prior && storage.getItem(topicDraft);
  // The generic sign-in hint can name the same writer for every new
  // thread. Seed a fresh thread hint in that case, before taking a lock.
  const hint = storage.getItem(key);
  const reserved = !expected && windows?.reserved(hint);
  if (!expected && (root && bootstrap.person && !hint || reserved)) {
    storage.setItem(key, crypto.randomUUID());
  }
  // A thread can own pictures on more than one reply. A reload or a
  // pop-out opened from the thread list inherits the tab's writer hint.
  // Its native close can return the same thread without a new writer ID.
  // Let the old page drain its queue before exposing any other writer.
  const recover = (!expected || expected === hint) && !reserved && /^[0-9a-f-]{36}$/.test(hint ?? '') &&
    (reloading() || !expected && (windowView?.ticket.root === root || transfer?.root === root));
  if (recover) expected = hint;
  for (let attempt = 0; ; attempt++) {
    if (expected) storage.setItem(key, expected);
    journal = await openAttempt(bootstrap, returnScope, signal);
    if (signal.aborted) return journal.close();
    if (recover && expected === hint && journal.writerId !== hint && attempt >= 8) {
      // Never hand off this temporary writer or replace the original
      // pointer. The saved words can still be shown while it is locked.
      journal.heldWriter = hint;
      return journal;
    }
    if (!expected || journal.writerId === expected) {
      if (!previous || previous === journal.writerId) break;
      // Do not strand an adopted draft if the tab cannot record its ID.
      try {
        journal.keepForTopicSwitch();
        journal.previousTopicWriter = previous;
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
  try { journal.keepForTopicSwitch(); } catch { /* recovery can still discover unsaved writing */ }
  return journal;
}

// The topic and the selected message have distinct journal keys. Switch
// between them only after the current writer has kept the last local edit.
export function mountWriting(host, { editor, replyEditor, ...options }, { write, published, resume, remember, closePanels }) {
  const { signal, selection, messages, bootstrap, topicId } = options;
  const page = document.getElementById('clew'), start = document.getElementById('new-thread');
  let target = selection.id, confirmAnswer, openingReply, switchToNew;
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

  function unavailable(error, create, retrying, recipient) {
    host.dataset.journal = 'unavailable';
    if (!host.querySelector('[data-retry]')) {
      host.replaceChildren(document.getElementById('reply-unavailable').content.cloneNode(true));
    }
    host.querySelector('#draft-error').textContent = journal
      ? error?.message || 'Couldn’t open the draft.'
      : "Drafts can't be saved in this browser right now, so writing is off.";
    const retry = host.querySelector('[data-retry]'), close = host.querySelector('[data-close]');
    close.hidden = !create;
    retry.disabled = close.disabled = false;
    retry.textContent = 'Retry';
    close.onclick = () => show(false);
    retry.onclick = () => {
      retry.disabled = close.disabled = true;
      retry.textContent = 'Trying…';
      void show(create, { retrying: true, recipient });
    };
    if (retrying) retry.focus({ preventScroll: true });
  }

  function confirmed(result) {
    if (result?.answered_ask?.id === target && !creating) confirmAnswer?.(result);
  }

  async function show(create, { initial, openingEditor, requested = target, retrying, recipient } = {}) {
    if (signal.aborted || leaving || create && !canStart) return;
    // No writing is mounted yet. A slow reply read must not
    // prevent opening a topic draft which already has a local source.
    if (switching) {
      if (create && openingReply && !switchToNew) {
        switchToNew = { recipient };
        start.disabled = true;
        owner.abort();
      }
      return;
    }
    // Close the full list through its own history entry before opening
    // the editor, so Back still returns to the original reading position.
    const list = document.getElementById('all-threads');
    if (create && !list.hidden) {
      if (start.disabled) return;
      start.disabled = true;
      list.addEventListener('toggle', () => {
        start.disabled = false;
        if (list.hidden) void show(true, { recipient });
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
      // Leave the notice and disabled button in place until the writer is ready.
      if (!retrying) {
        host.replaceChildren();
        delete host.dataset.journal;
        confirmAnswer = null;
      }
      page.toggleAttribute('data-new-thread', create);
      if (returning) {
        resume();
        window.scrollTo(0, offset);
      }
      target = requested;
      selection.id = target;
      if (!create && !options.threadId) {
        if (returning) document.getElementById('topic-new').focus({ preventScroll: true });
        return;
      }
      if (!create && messages().size && !target) {
        host.dataset.journal = 'read-only';
        host.textContent = 'No public message to reply to in this thread.';
        return;
      }
      const root = create ? null : options.threadId ?? null;
      journal = leases.get(root);
      if (!journal) {
        journal = await writingJournal(options, topicId, root, !create && messages().get(target),
          signal, !create && (options.transfer?.writer || root && pendingReturn(bootstrap, topicId, root)?.writer));
        if (!signal.aborted) leases.set(root, journal);
      }
      if (signal.aborted) return;
      openingReply = !create && target;
      if (openingReply) start.disabled = false;
      keep = await mountReply(host, {
        ...options, journal, shortcut, retrying, signal: owner.signal,
        confirmed,
        // Keep using the scoped topic snapshot with the local journal.
        // A selected reply can use its opening editor only on first mount.
        editor: create && !retrying ? editor : openingEditor,
        selection: create ? { remember() {} } : selection,
        newThread: create ? {
          recipient,
          close: () => show(false),
          published(id, timing) {
            if (leaving || switching) return timingCall(timing, 'finish', 'incomplete', 'retired');
            published(id, target, timing);
          },
        } : null,
      });
      if (!signal.aborted && root && keep) completeReturn(bootstrap, topicId, root, journal.writerId, keep.target.id);
      const transfer = options.transfer;
      if (!signal.aborted && !create && transfer?.caret && keep?.target.id === transfer.target) {
        keep.field.setSelectionRange(...transfer.caret);
      }
    } catch (error) {
      if (signal.aborted || switchToNew) return;
      unavailable(error, create, retrying, recipient);
      if (initial) throw error;
    } finally {
      openingReply = false;
      switching = false;
      if (!signal.aborted) start.disabled = false;
      if (switchToNew) {
        const request = switchToNew;
        switchToNew = null;
        return show(true, request);
      }
    }
  }
  start.addEventListener('click', () => show(true), { signal });
  document.getElementById('topic-new').addEventListener('click', () => show(true), { signal });
  // Only our own writing field may surrender a text shortcut. Other
  // inputs, open menus and input methods keep their keystrokes.
  function shortcut(event, input) {
    if (event.defaultPrevented || event.isComposing || event.keyCode === 229 ||
        pencilShortcut(event) !== 'message' || page.hidden || start.hidden ||
        document.documentElement.matches('.show-team, .show-knowledge, .show-pins') ||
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
  // Spend the selected reply snapshot only on the initial attempt.
  const create = write && canStart;
  const ready = show(create, { initial: true, openingEditor: create ? undefined : replyEditor });
  // Preserve the first failure for opening timing. Reader, For you and
  // Ask need the current writer, which may have recovered through Retry.
  const settled = ready.catch(() => {});
  return {
    ready,
    async message(actor) {
      if (!openingReply) await settled;
      if (!creating && !signal.aborted) return show(true, { recipient: actor });
    },
    async primary() { await settled; return signal.aborted || creating || switching || leaving ? null : keep; },
    // For you shares this visit's journal. Hand off a matching draft
    // only after its final local write, and restore it after panel edits.
    async borrow(id, root) {
      await settled;
      if (leaving || switching || signal.aborted) throw Error('Reply unavailable');
      const loan = leases.get(root);
      if (!loan) return null;
      if (creating || !keep || target !== id || loan !== journal) return { journal: loan, release() {} };
      if (!await keep()) throw Error('Couldn’t keep your current reply.');
      signal.throwIfAborted();
      owner.abort();
      keep = null;
      await Promise.allSettled(journal.queues.values());
      return { journal, release: () => show(false, { requested: id }) };
    },
    // No field exists while storage is opening (including Retry). Navigation
    // can retire that attempt, but must never skip a live field's strict save.
    handoff() {
      // A new window must not take a temporary ID or outrun the reload
      // that is still waiting to find the original writer.
      if (creating || leaving || switching && keep || journal?.heldWriter || !keep && reloading()) return null;
      return { primary: keep, target };
    },
    async quote(item, excerpt) {
      await settled;
      if (switching || !keep || keep.field.readOnly) return;
      const version = keep.editor.localVersion, revision = item.revision;
      const current = () => {
        const live = !signal.aborted && !leaving && !creating && messages().get(item.id);
        return live && live.revision === revision && !live.removal && !live.withheld &&
          !live.withdrawal && !live.whisper && !document.querySelector('dialog[open]') &&
          !keep.field.readOnly && !keep.field.hasAttribute('data-following') && keep.editor.localVersion === version;
      };
      if (!current()) return;
      if (item.id === target) return quoteText(keep, item, excerpt);

      // Leave the original field usable until the new draft is ready. A
      // stale destination or more typing during either wait cancels the switch.
      switching = true;
      const next = new AbortController();
      try {
        if (!await keep() || !current()) return;
        const reply = await mountReply(host, {
          ...options, journal, shortcut, confirmed, signal: AbortSignal.any([signal, next.signal]),
          quoteSwitch: { item, install() {
            if (!current()) return false;
            owner.abort();
            owner = next;
            confirmAnswer = null;
            target = selection.id = item.id;
            return true;
          } },
        });
        if (reply) {
          keep = reply;
          quoteText(keep, item, excerpt);
        }
      } catch (error) {
        if (signal.aborted) return;
        if (owner !== next) keep.failed(error);
        else {
          keep = null;
          unavailable(error, false);
        }
      } finally {
        if (owner !== next) next.abort();
        switching = false;
      }
    },
    async answer(id, done) {
      await settled;
      const current = () => !signal.aborted && !leaving && !creating && !switching &&
        messages().get(id)?.question?.waiting_on?.includes(bootstrap.actor);
      if (!current()) throw Error('Ask unavailable');
      if (id !== target && journal) await show(false, { requested: id });
      const retry = host.querySelector('[data-retry]');
      if (current() && retry) {
        target = selection.id = id;
        confirmAnswer = done;
        return retry.focus();
      }
      const input = host.querySelector('textarea');
      if (!current() || target !== id || !input || !keep) throw Error('Reply unavailable');
      confirmAnswer = done;
      input.focus();
    },
    // An offered reload can still be dismissed during the strict save.
    // Keep the writer active until the browser actually leaves.
    async flush() {
      const active = keep;
      return !leaving && !switching && (!active || await active()) &&
        !signal.aborted && !switching && active === keep;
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
