// This tab has one active Clew visit. Lazy readers pass stable identifiers,
// never a URL, a command to retry, or a copy of the reply text.
let failed, gesture = 0, lastButton;

// Capture who requested a view before starting a slow import. A later
// press can open a different view without changing the current thread.
export function latestPress(signal, opener) {
  const start = gesture;
  return () => !signal.aborted && (start === gesture || Boolean(opener && lastButton === opener));
}

export function pieceFailed(name, signal, detail = {}) {
  if (!signal.aborted) failed?.({ name, ...detail }, signal);
}

function scope({ instance_id, actor }) {
  return JSON.stringify([instance_id, actor, location.href]);
}

export function takeReturn(bootstrap) {
  const saved = history.state?.clewReload;
  if (!saved) return;
  const { clewReload, ...rest } = history.state;
  try { history.replaceState(rest, ''); } catch { return; }
  if (saved.scope === scope(bootstrap) && typeof saved.piece?.name === 'string') return saved;
}

export function watchPieces(page, session, signal, keep) {
  const doc = page.ownerDocument;
  let current;
  function clear() {
    current?.controller.abort();
    current?.note.remove();
    current = null;
  }
  const active = () => !signal.aborted && !session.api.signedOut && !page.hidden;
  failed = async (piece, owner) => {
    if (!active()) return;
    clear();
    const note = doc.createElement('div');
    const controller = new AbortController();
    const attempt = current = { note, controller };
    owner.addEventListener('abort', clear, { once: true, signal: controller.signal });
    const valid = () => current === attempt && active() && !owner.aborted;
    const updated = await session.updated().catch(() => false);
    if (!valid() || session.api.peopleChecking) return;
    note.className = 'piece-failure';
    note.setAttribute('role', 'alert');
    const text = doc.createElement('span');
    const label = piece.name === 'Menu' ? 'the menu' : piece.name === 'Picture' ? 'the picture' : piece.name;
    text.textContent = updated ? 'Clew was updated. Reload to open ' + label + '.' :
      'Couldn’t open ' + label + '. Try again.';
    note.append(text);
    if (updated) {
      const reload = doc.createElement('button');
      reload.type = 'button';
      reload.textContent = 'Reload';
      reload.onclick = async () => {
        if (!valid() || reload.disabled || session.api.peopleChecking) return;
        reload.disabled = true;
        try {
          const saved = await keep();
          if (!saved || !valid() || session.api.peopleChecking) {
            if (!saved && valid()) text.textContent = 'Couldn’t keep your draft. Check it, then press Reload.';
            reload.disabled = false;
            return;
          }
          const clewReload = { scope: scope(session.bootstrap), piece,
            thread: doc.getElementById('messages').dataset.threadId, writing: page.hasAttribute('data-new-thread') };
          history.replaceState({ ...history.state, clewReload }, '');
          location.reload();
        } catch {
          text.textContent = 'Couldn’t keep your place. Please try again.';
          reload.disabled = false;
        }
      };
      note.append(reload);
    }
    const close = doc.createElement('button');
    close.type = 'button';
    close.className = 'dismiss';
    close.setAttribute('aria-label', 'Dismiss');
    close.textContent = '×';
    close.onclick = clear;
    note.append(close);
    const dialog = [...page.querySelectorAll('dialog[open]')].at(-1);
    (dialog || page).append(note);
    dialog?.addEventListener('close', clear, { once: true, signal: controller.signal });
  };
  // The next gesture supersedes a pending check as well as an old prompt.
  const outside = event => {
    if (event.key === 'Tab' || current?.note.contains(event.target)) return;
    // A second activation on the same busy button still wants its view.
    const activate = event.type === 'pointerdown' || event.key === 'Enter' || event.key === ' ';
    lastButton = activate ? event.target.closest?.('button') : null;
    gesture++;
    if (!current) return;
    if (event.key !== 'Escape' && event.target.closest?.('textarea, [contenteditable=true]')) return;
    clear();
  };
  for (const type of ['pointerdown', 'keydown']) doc.addEventListener(type, outside, { signal, capture: true });
  signal.addEventListener('abort', () => { failed = lastButton = undefined; clear(); }, { once: true });
}

// Only reopen a view. In particular never resubmit New, edit text, toggle
// a reaction or repeat a command that happened to need the menu module.
export async function reopen(piece, room, menus, signal) {
  const get = id => document.getElementById(id);
  const card = [...get('messages').children].find(node => node.dataset.id === piece.id);
  switch (piece.name) {
    case 'Team': return document.querySelector('.topic-tabs .open-team')?.click();
    case 'Team cards':
      // The Team tab restores its own child after its link is mounted.
      if (!history.state?.clewTeam) get('open-team-cards').click();
      return;
    case 'Knowledge': return document.querySelector('.topic-tabs [data-knowledge]')?.click();
    case 'Settings': return get('you').click();
    case 'Search': return get('clew-search').click();
    case 'For you': return get('for-you').click();
    case 'Pinned': return get('open-pins').click();
    case 'Threads':
      if (piece.group && !history.state?.clewThreads) {
        const row = [...get('threads').querySelectorAll('button')].find(button =>
          button.dataset.more === piece.group ||
          button.dataset.group === piece.group && button.getAttribute('aria-expanded') === 'false');
        if (row) return row.click();
      }
      // The overview usually still owns its history entry.
      if (!history.state?.clewThreads) document.querySelector('[aria-controls=all-threads]')?.click();
      return;
    case 'Menu':
    case 'Reactions':
      return menus.resume(piece, card);
    case 'Reader':
    case 'Edit':
    case 'Picture': {
      if (!card || !room) return;
      if (piece.name !== 'Picture' || piece.reader) await room.openReader(card);
      if (signal.aborted || !card.isConnected) return;
      const reader = document.querySelector('dialog.room[open]');
      if (piece.name === 'Edit' && reader?.dataset.message === piece.id) {
        reader.querySelector('.room-edit-button:not([hidden])')?.click();
      }
      if (piece.name === 'Picture') {
        const host = piece.reader ? reader : card;
        const picture = [...host?.querySelectorAll('button.message-picture') ?? []]
          .find(button => button.dataset.picture === piece.picture);
        picture?.click();
      }
    }
  }
}
