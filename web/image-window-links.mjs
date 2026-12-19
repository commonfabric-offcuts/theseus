import { routeHref } from './topic-navigation.mjs';
import { isPictureAttachment } from './api.mjs';

let presenter;
const hasModifier = event => event.metaKey || event.ctrlKey || event.shiftKey || event.altKey;

export const imageKey = ref => JSON.stringify([ref.source_ref.id, ref.attachment.id]);

export function messagePictures(attachments, source, topicId) {
  if (source?.kind !== 'message') return [];
  return attachments.filter(file => !file?.removal && isPictureAttachment(file))
    .map(attachment => ({ attachment, source_ref: source, topic_id: topicId }));
}

export function pictureRun(ref) {
  const key = imageKey(ref);
  const seen = new Set();
  const pictures = (ref.pictures ?? []).filter(picture => {
    if (picture?.source_ref?.kind !== 'message' || !picture.source_ref.id || !picture.attachment?.id) return false;
    const id = imageKey(picture);
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
  return seen.has(key) ? { pictures, files: Boolean(ref.files) } : { pictures: [ref], files: false };
}

export function pictureArrowKey(event) {
  if (event.defaultPrevented || hasModifier(event) ||
      event.target?.closest?.('input, textarea, select, [contenteditable], [role="menu"]')) return 0;
  if (event.key === 'ArrowLeft') return -1;
  if (event.key === 'ArrowRight') return 1;
  return 0;
}

export function pictureArrows(view, step) {
  const doc = view.ownerDocument;
  const control = (direction, text, label) => {
    const button = doc.createElement('button');
    button.type = 'button';
    button.className = direction < 0 ? 'picture-arrow picture-previous' : 'picture-arrow picture-next';
    button.textContent = text;
    button.setAttribute('aria-label', label);
    button.onclick = event => { event.stopPropagation(); step(direction); };
    button.ondblclick = event => event.stopPropagation();
    view.append(button);
    return button;
  };
  const previous = control(-1, '‹', 'Previous picture');
  const next = control(1, '›', 'Next picture');
  return {
    previous, next,
    paint(index, length, busy = false) {
      const start = index === 0 || busy, end = index >= length - 1 || busy;
      if ((start && doc.activeElement === previous) || (end && doc.activeElement === next))
        view.focus({ preventScroll: true });
      previous.hidden = length < 2 || index === 0;
      next.hidden = length < 2 || index >= length - 1;
      previous.disabled = start;
      next.disabled = end;
    },
  };
}

const pictureRunKey = bootstrap => 'theseus-picture-run:' + JSON.stringify([bootstrap.instance_id, bootstrap.actor]);

// A phone opens the verified image page in the same tab. Carry only the
// ordered references over that navigation, and consume them at the address
// that opened them. Each image is still read through its source message.
export function stashPictureRun(win, bootstrap, source) {
  const key = pictureRunKey(bootstrap), run = pictureRun(source);
  const value = JSON.stringify({
    at: Date.now(), address: imageKey(source), files: run.files, useMessagePictures: Boolean(source.useMessagePictures),
    pictures: run.pictures.map(({ source_ref, attachment }) => ({ source_ref, attachment: { id: attachment.id } })),
  });
  try { win.sessionStorage.setItem(key, value); } catch { /* Storage is optional. */ }
  return () => {
    try { if (win.sessionStorage.getItem(key) === value) win.sessionStorage.removeItem(key); }
    catch { /* Storage is optional. */ }
  };
}

export function takePictureRun(win, bootstrap, route) {
  const ref = { source_ref: { kind: 'message', id: route.message }, attachment: { id: route.id } };
  const key = pictureRunKey(bootstrap);
  try {
    const saved = JSON.parse(win.sessionStorage.getItem(key));
    win.sessionStorage.removeItem(key);
    if (saved?.address === imageKey(ref) && saved.at >= Date.now() - 30000 && Array.isArray(saved.pictures))
      return { ...ref, pictures: saved.pictures, files: saved.files, useMessagePictures: saved.useMessagePictures };
  } catch { /* Direct image links can open without a saved run. */ }
  return ref;
}

export function imageTabGesture(event) {
  if (event.type === 'auxclick') return event.button === 1;
  if (event.type === 'contextmenu') return event.button === 0 && Boolean(event.ctrlKey);
  return event.type === 'click' && event.button === 0 && Boolean(hasModifier(event));
}

export function configureImageWindows(open) { presenter = open; }

export function imageWindowHref({ attachment, source_ref: source }) {
  return routeHref({ kind: 'image', id: attachment.id, message: source.id });
}

export function openImageTab(source, opener, bootstrap = null) {
  const win = opener.ownerDocument.defaultView, href = imageWindowHref(source);
  if (!bootstrap || (!source.useMessagePictures && pictureRun(source).pictures.length < 2)) {
    win.open(href, '_blank', 'noopener');
    return;
  }
  const tab = win.open('about:blank', '_blank');
  if (!tab) return;
  tab.opener = null;
  stashPictureRun(tab, bootstrap, source);
  tab.location.replace(new URL(href, win.location.href));
}

export function presentImage(event, opener, source) {
  if (!presenter || source?.source_ref?.kind !== 'message' || !source.source_ref.id || !source.attachment?.id) return false;
  const middle = event.type === 'auxclick' && event.button === 1;
  if (!middle && event.button) return false;
  event.preventDefault();
  event.stopPropagation();
  if (middle || hasModifier(event)) openImageTab(source, opener);
  else presenter(source, opener);
  return true;
}

export function bindImageTile(tile, source) {
  if (!presenter || source.source_ref?.kind !== 'message' || !source.source_ref.id) return;
  tile.href = imageWindowHref(source);
  tile.imageWindowSource = source;
  tile.onclick = event => presentImage(event, tile, source);
  tile.onauxclick = event => { if (event.button === 1) presentImage(event, tile, source); };
  tile.oncontextmenu = event => { if (event.ctrlKey && event.button === 0) presentImage(event, tile, source); };
}
