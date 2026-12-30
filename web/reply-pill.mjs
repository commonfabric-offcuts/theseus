import { glyph } from './glyphs.mjs';

export function replyPill(card) {
  const foot = card?.querySelector?.(':scope > .message-reactions');
  const slot = foot?.querySelector(':scope > .message-reply-slot');
  return slot?.firstElementChild ?? null;
}

function paintEditBesideReply(pill, visible) {
  const slot = pill.parentElement;
  const edit = slot.querySelector(':scope > [data-card-tool="edit"]');
  if (Boolean(edit) === visible) return;
  slot.toggleAttribute('data-reply-pair', visible);
  const doc = pill.ownerDocument;
  if (!visible) {
    if (doc.activeElement === edit) {
      const target = pill.getClientRects().length ? pill : slot.closest('.message-card');
      target?.focus({ preventScroll: true });
    }
    edit.remove();
    return;
  }
  const button = doc.createElement('button'), label = doc.createElement('span');
  button.type = 'button';
  button.className = 'message-card-reply';
  button.setAttribute('data-reply-pill', '');
  button.setAttribute('data-edit-pill', '');
  button.dataset.cardTool = 'edit';
  button.setAttribute('aria-label', 'Edit');
  label.className = 'message-reply-label';
  label.textContent = 'Edit';
  button.append(glyph('pencil', doc, 14), label);
  slot.append(button);
}

export function paintReplyPill(card, edit) {
  const pill = replyPill(card);
  if (!pill) return;
  const draft = card.hasAttribute('data-reply-draft');
  const label = pill.querySelector('.message-reply-label');
  const pencil = pill.hasAttribute('data-edit-pill');
  // An editable final message keeps Reply and gets a separate Edit button.
  const replaceWithEdit = edit === true;
  // A draft repaint does not decide edit rights. Keep the action under a
  // stationary pointer until it leaves, even if the next paint changes it.
  if (edit !== undefined) {
    pill.onpointerleave = null;
    // A touch browser can keep :hover long after the finger lifted.
    if (replaceWithEdit !== pencil && label.textContent && (pill.matches(':active') ||
        pill.matches(':hover') && pill.ownerDocument.defaultView.matchMedia('(hover: hover)').matches)) {
      pill.onpointerleave = () => paintReplyPill(card, edit);
      return;
    }
  }
  if (edit !== undefined && replaceWithEdit !== pencil) {
    pill.toggleAttribute('data-edit-pill', replaceWithEdit);
    const key = pill.querySelector('kbd');
    key.hidden = replaceWithEdit;
    pill.replaceChildren(glyph(replaceWithEdit ? 'pencil' : 'reply', pill.ownerDocument, 14), label, key);
    if (replaceWithEdit) {
      pill.removeAttribute('aria-keyshortcuts');
      pill.removeAttribute('aria-expanded');
      pill.setAttribute('aria-label', 'Edit');
      label.textContent = 'Edit';
    } else pill.setAttribute('aria-keyshortcuts', 'R');
  }
  if (edit !== undefined) paintEditBesideReply(pill, edit === 'beside');
  if (edit === undefined ? pencil : replaceWithEdit) return;
  const words = draft ? 'Draft' : 'Reply';
  const accessible = (draft ? 'Draft reply to ' : 'Reply to ') + pill.dataset.author;
  const expanded = String(card.hasAttribute('data-card-reply'));
  if (label.textContent !== words) label.textContent = words;
  if (pill.getAttribute('aria-label') !== accessible) pill.setAttribute('aria-label', accessible);
  if (pill.getAttribute('aria-expanded') !== expanded) pill.setAttribute('aria-expanded', expanded);
}

export function replyMorphStart(element) {
  const win = element?.ownerDocument?.defaultView;
  if (!element?.isConnected || !win || win.matchMedia('(prefers-reduced-motion: reduce)').matches) return null;
  const box = element.getBoundingClientRect();
  return box.width && box.height ? { box, x: win.scrollX, y: win.scrollY } : null;
}

export function morphReply(from, to, opening) {
  if (!from || !to?.isConnected || !to.animate || !to.getClientRects().length) return;
  const end = to.getBoundingClientRect();
  if (!end.width || !end.height) return;
  const doc = to.ownerDocument, win = doc.defaultView;
  if (win.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const ghost = doc.createElement('span');
  ghost.className = 'reply-pill-transition';
  ghost.setAttribute('aria-hidden', 'true');
  doc.body.append(ghost);
  const frame = (box, borderRadius, opacity, x = 0, y = 0) => ({
    left: `${box.left + x}px`, top: `${box.top + y}px`, width: `${box.width}px`,
    height: `${box.height}px`, borderRadius, opacity,
  });
  const duration = opening ? 220 : 200;
  const border = win.getComputedStyle(to).borderRadius;
  const movement = ghost.animate([
    frame(from.box, opening ? '8px' : '14px', 1, from.x - win.scrollX, from.y - win.scrollY),
    frame(end, border, 1),
  ], { duration, easing: 'cubic-bezier(.2,.8,.2,1)' });
  const remove = () => ghost.remove();
  movement.finished.then(remove, remove);
  if (opening) to.animate([{ opacity: 0 }, { opacity: 1 }], { delay: duration, duration: 120, fill: 'backwards' });
}
