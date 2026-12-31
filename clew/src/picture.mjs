import { openWindow } from './popup.mjs';
import { pngPicture, shownSize } from '../../web/card-picture-layout.mjs';
import { reserveScroll } from './reading-place.mjs';

const references = new WeakMap();
let viewer, pending;

// Only mounted messages in this thread participate. Reader has its own
// rendering of one of them, possibly with a more complete source.
function inOrder(opener) {
  const doc = opener.ownerDocument;
  const room = opener.closest('.room');
  const refs = [];
  for (const card of doc.querySelectorAll('#messages > .message-card')) {
    const host = card.dataset.id === room?.dataset.message ? room.querySelector('.room-words') : card;
    for (const frame of host.querySelectorAll('button.message-picture:enabled')) {
      const ref = references.get(frame);
      if (ref && !ref.signal.aborted) refs.push(ref);
    }
  }
  return refs;
}

export function bindPicture(frame, item, attachment, read, signal, bootstrap) {
  const ref = { attachment, source_ref: { kind: 'message', id: item.id }, sent: item.sent_ms, signal, read };
  references.set(frame, ref);
  frame.type = 'button';
  frame.setAttribute('aria-label', 'Open picture ' + attachment.name);
  frame.setAttribute('aria-haspopup', 'dialog');
  frame.onclick = async event => {
    event.stopPropagation();
    frame.querySelector('.picture-error')?.remove();
    const doc = frame.ownerDocument;
    // A slow first import must not reopen after Escape or steal a later click.
    pending?.abort();
    const request = pending = new AbortController();
    const listen = { capture: true, signal: request.signal };
    const cancel = e => {
      if (e.key === 'Escape') e.preventDefault();
      request.abort();
    };
    doc.addEventListener('keydown', cancel, listen);
    doc.addEventListener('pointerdown', cancel, listen);
    signal.addEventListener('abort', cancel, listen);
    try {
      viewer ??= import('./picture-viewer.mjs').catch(error => { viewer = null; throw error; });
      const { viewPicture, loadStyles } = await viewer;
      if (request.signal.aborted) return;
      await loadStyles();
      if (!request.signal.aborted) viewPicture(frame, ref, inOrder(frame), bootstrap, openWindow, event.detail === 0);
    } catch {
      if (request.signal.aborted) return;
      const note = doc.createElement('span');
      note.className = 'picture-error';
      note.setAttribute('role', 'alert');
      note.textContent = 'Couldn’t open picture. Try again';
      frame.querySelector('.picture-error')?.remove();
      frame.append(note);
    } finally {
      request.abort();
      if (pending === request) pending = null;
    }
  };
}

export async function decodedPicture(doc, url, blob) {
  const image = doc.createElement('img');
  image.src = url;
  const [info] = await Promise.all([pngPicture(blob), image.decode()]);
  return { url, ...shownSize(image.naturalWidth, image.naturalHeight, info?.scale) };
}

export function sizeFrame(frame, width, height) {
  frame.style.width = Math.min(360, width, 420 * width / height) + 'px';
  frame.style.aspectRatio = width + ' / ' + height;
}

export function showPicture(frame, file, picture, place) {
  const doc = frame.ownerDocument, image = doc.createElement('img');
  image.alt = file.name;
  image.src = picture.url;
  // The reading-place observer anchors a whole message. Also protect
  // words below an unsized picture *within* that same long message.
  const room = frame.closest('.room');
  const win = doc.defaultView;
  const scrolled = room ? room.scrollTop > 0 : win.scrollY > 0;
  const before = scrolled && !frame.closest('[data-fold-lines]') && frame.getBoundingClientRect();
  sizeFrame(frame, picture.width, picture.height);
  image.style.width = frame.style.width;
  frame.replaceChildren(image);
  // Keep the reading line below a picture near the top of the view.
  // A picture farther down must not drag the preceding words upward.
  if (!before || !before.height || before.top >= win.innerHeight / 3) return;
  const delta = frame.getBoundingClientRect().bottom - before.bottom;
  if (!delta) return;
  if (room) room.scrollTop += delta;
  else {
    reserveScroll(doc.getElementById('reading-space'), delta);
    win.scrollBy({ top: delta, behavior: 'instant' });
    place?.settled();
  }
}
