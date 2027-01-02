import { pieceFailed } from './recovery.mjs';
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
      pieceFailed('Picture', signal, { id: item.id, picture: attachment.id, reader: !!frame.closest('.room') });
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
  frame.style.setProperty('--picture-width', Math.min(600, width, 420 * width / height) + 'px');
  frame.style.setProperty('--picture-ratio', width + ' / ' + height);
  frame.classList.add('picture-sized');
}

// A visible selection tells us exactly where the reader is, even when
// the picture is halfway down the screen. Keep the two scroll roots apart.
function selectedLine(frame) {
  const doc = frame.ownerDocument, selection = doc.getSelection();
  if (!selection?.rangeCount || selection.isCollapsed) return;
  const range = selection.getRangeAt(0);
  if (!frame.closest('.room-words, #messages')?.contains(range.commonAncestorContainer)) return;
  const { top, bottom } = range.getBoundingClientRect();
  if (bottom > 0 && top < doc.defaultView.innerHeight) return { range, top };
}

// A narrow picture can shrink a right-aligned bubble and move its
// caption sideways. Hold the text width only while it is selected.
function holdCaption(frame, line) {
  const words = frame.closest('.own .message-words');
  if (!words?.contains(line.range.commonAncestorContainer) || words.style.width) return;
  const { signal } = references.get(frame);
  words.style.width = words.getBoundingClientRect().width + 'px';
  const release = () => {
    words.style.width = '';
    words.ownerDocument.removeEventListener('selectionchange', check);
    signal.removeEventListener('abort', release);
  };
  const check = () => {
    const selection = words.ownerDocument.getSelection();
    if (selection.isCollapsed || !words.contains(selection.anchorNode)) release();
  };
  signal.addEventListener('abort', release, { once: true });
  words.ownerDocument.addEventListener('selectionchange', check);
}

// Short Reader messages may have no scroll range. Extend only the bottom
// of this visit, without changing the grid or pushing the reply field.
function scrollReader(room, frame, delta) {
  const top = room.scrollTop + delta, end = room.clientHeight + top;
  if (end > room.scrollHeight) {
    const space = room.ownerDocument.createElement('span');
    space.className = 'picture-space';
    space.style.cssText = 'position:absolute;left:0;width:1px;height:1px;visibility:hidden';
    space.style.top = Math.ceil(end) + 'px';
    room.append(space);
    references.get(frame).signal.addEventListener('abort', () => space.remove(), { once: true });
  }
  room.scrollTop = top;
}

export function showPicture(frame, file, picture, place) {
  const doc = frame.ownerDocument, image = doc.createElement('img');
  image.alt = file.name;
  image.src = picture.url;
  const slot = frame.querySelector('.picture-slot');
  // A stored size already reserved this part of the reading surface.
  // The browser can decode a different orientation or screen scale.
  // Fit that image inside the reserved frame without moving the caption.
  if (frame.classList.contains('picture-sized')) {
    slot.replaceChildren(image);
    return;
  }
  // The reading-place observer anchors a whole message. Also protect
  // words below an unsized picture *within* that same long message.
  const room = frame.closest('.room');
  const win = doc.defaultView;
  const scrolled = room ? room.scrollTop > 0 : win.scrollY > 0;
  const open = !frame.closest('[data-fold-lines]');
  const line = open && selectedLine(frame);
  const before = open && (scrolled || line) && frame.getBoundingClientRect();
  if (line && before.height && !room) holdCaption(frame, line);
  sizeFrame(frame, picture.width, picture.height);
  slot.replaceChildren(image);
  // Keep the reading line below a picture near the top of the view.
  // A picture farther down must not drag the preceding words upward.
  if (!before?.height || (!line && before.top >= win.innerHeight / 3)) return;
  const delta = line ? line.range.getBoundingClientRect().top - line.top
    : frame.getBoundingClientRect().bottom - before.bottom;
  if (!delta) return;
  if (room) scrollReader(room, frame, delta);
  else {
    reserveScroll(doc.getElementById('reading-space'), delta);
    win.scrollBy({ top: delta, behavior: 'instant' });
    place?.settled();
  }
}
