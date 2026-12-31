// Keep feedback outside the lazy chunk. A failed download must leave a way
// back to the same target, even over a phone panel or in the Reader dialog.
export function menuNote(anchor, point, failed, retry, keepDraft) {
  const doc = anchor.ownerDocument, win = doc.defaultView;
  const note = doc.createElement('div');
  note.className = 'menu-recovery';
  const status = doc.createElement('span');
  status.setAttribute('role', 'status');
  note.append(status);
  const button = (text, action) => {
    const node = doc.createElement('button');
    node.type = 'button';
    node.textContent = text;
    node.addEventListener('click', action);
    note.append(node);
  };
  if (failed) {
    if (retry) button('Try again', retry);
    button('Reload', async event => {
      const reload = event.currentTarget;
      if (reload.hasAttribute('aria-disabled')) return;
      reload.setAttribute('aria-disabled', 'true');
      if (await keepDraft().catch(() => false)) {
        if (note.isConnected) win.location.reload();
      } else {
        status.textContent = 'Couldn’t save your draft. This page stayed open.';
        reload.removeAttribute('aria-disabled');
        position();
      }
    });
  }
  (anchor.closest('dialog[open]') ?? doc.body).append(note);
  status.textContent = failed ? "The menu didn't open." : 'Opening the menu…';
  function position() {
    if (win.matchMedia('(max-width: 760px)').matches) return;
    const rect = anchor.getBoundingClientRect();
    const x = point?.x ?? rect.right, y = point?.y ?? rect.bottom;
    note.style.left = Math.max(8, Math.min(x + 6, win.innerWidth - note.offsetWidth - 8)) + 'px';
    note.style.top = Math.max(8, Math.min(y + 6, win.innerHeight - note.offsetHeight - 8)) + 'px';
  }
  position();
  return note;
}
