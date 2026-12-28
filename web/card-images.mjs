// Pictures follow the words in a message card. Full cards from people can
// use the available width. Other cards keep a compact strip of squares.
// Each picture is read through the message that carries it, queued behind
// the composer's and right rail's reads, once it comes near the viewport.
// The strip reserves room as it waits. An unavailable picture leaves its
// file name, and a loaded picture opens the viewer on press.
import { onLayout } from './after-paint.mjs';
import { paintThumb, pictureSize } from './image-pick.mjs';
import { isPictureAttachment } from './api.mjs';
import { pictureRows } from './card-picture-layout.mjs';
import { keepTop } from './reveal.mjs';
import { foldedPictures } from './message-preview.mjs';
import { messagePictures } from './image-window-links.mjs';

// How near the window a square is read: half a window above and below, so a
// card scrolled to has its pictures on the way before it shows.
const NEAR = '50% 0px';
// The squares drawn and not yet near, each with the paint that reads it. A
// square with no box (display:none: its card a row, or hidden) never
// intersects, so it waits until it is drawn and near (IntersectionObserver).
const waiting = new Map();
const cardReaders = new WeakMap();
let near = null;
function whenNear(host, paint) {
  near ??= new IntersectionObserver(seen => {
    for (const each of seen) if (each.isIntersecting && waiting.has(each.target)) { const go = waiting.get(each.target); forget(each.target); go(); }
  }, { rootMargin: NEAR });
  waiting.set(host, paint); near.observe(host);
}
function forget(host) { if (waiting.delete(host)) near.unobserve(host); }

// The attachments a card shows as thumbnails: the supported picture types, in
// the order sent. Other files keep the Reader's Open/Download affordance on
// the card (app.mjs,1117).
export const cardImages = item => (item?.attachments ?? []).filter(file => !file?.removal && isPictureAttachment(file));

const layouts = new WeakMap();
const dimensions = new WeakMap();
const unavailable = new WeakSet();
const sizeOf = ({ width, height } = {}) => Number.isSafeInteger(width) && width > 0 &&
  Number.isSafeInteger(height) && height > 0 ? { width, height } : null;

function wholePictures(strip, withLayout, fillSingleRow = false) {
  const existing = layouts.get(strip);
  if (!withLayout) {
    existing?.dispose();
    return;
  }
  if (existing) { existing.schedule(); return; }
  const win = strip.ownerDocument.defaultView;
  if (!win?.ResizeObserver || typeof win.requestAnimationFrame !== 'function') return;
  strip.dataset.wholePictures = '';
  let cancel = null, previous = '', disposed = false;
  const schedule = () => { if (!disposed) cancel ??= onLayout(win, draw); };
  function draw() {
    cancel = null;
    if (disposed || !strip.isConnected || !strip.clientWidth) return;
    const width = strip.clientWidth, style = win.getComputedStyle(strip);
    const minimum = parseFloat(style.getPropertyValue('--picture-minimum'));
    const upright = parseFloat(style.getPropertyValue('--picture-upright'));
    const rem = parseFloat(win.getComputedStyle(strip.ownerDocument.documentElement).fontSize);
    const gap = parseFloat(style.columnGap);
    const tiles = [...strip.querySelectorAll(':scope > .card-image')];
    const measured = tiles.map(tile => unavailable.has(tile) ? null : dimensions.get(tile) ?? sizeOf(tile.cardAttachment));
    const photos = tiles.map(tile => /^image\/(?:jpeg|hei[cf])$/i.test(tile.cardAttachment?.content_type ?? ''));
    // Keep a pixel of room for rounding when a row can contain several tiles.
    // One picture inside a Design frame can use the measured content width.
    const rowWidth = fillSingleRow && tiles.length === 1 ? parseFloat(style.width) : Math.max(0, width - 1);
    const key = JSON.stringify([rowWidth, win.innerHeight, rem, minimum, upright, gap,
      tiles.map((tile, index) => [tile.dataset.key, measured[index], photos[index], dimensions.has(tile)])]);
    if (key === previous) return;
    previous = key;
    if (!measured.some(Boolean) && !tiles.some(tile => tile.style.getPropertyValue('--picture-width'))) return;
    const unknown = { width: rem * 4.2, height: rem * 4.2 };
    const rows = pictureRows(measured.map((size, index) => ({ ...(size ?? unknown), photo: photos[index] })), {
      width: rowWidth, height: Math.min(.8 * win.innerHeight, 46 * rem), gap, minimum, upright, tallWidth: 26 * rem,
    });
    // The page can retire between the layout batch's read and write.
    return () => !disposed && withLayout(() => {
      // A picture smaller than its place: a Design look gives it room (designed-card.css).
      strip.toggleAttribute('data-picture-small', tiles.length === 1 && rows[0][0].width < rowWidth - 2);
      let index = 0;
      for (const row of rows) {
        const unused = Math.max(0, rowWidth - row.reduce((total, entry) => total + entry.width, 0) - gap * (row.length - 1));
        for (const [i, entry] of row.entries()) {
          const tile = tiles[index++];
          tile.style.setProperty('--picture-width', `${entry.width}px`);
          tile.style.setProperty('--picture-height', `${entry.height}px`);
          tile.style.marginInlineEnd = i === row.length - 1 ? `${unused}px` : '';
          tile.toggleAttribute('data-picture-loaded', dimensions.has(tile));
          paintTallPicture(tile, entry);
        }
      }
    }, null, { incoming: true, pictureStrip: strip });
  }
  const loaded = event => {
    const image = event.target, tile = image.parentElement;
    if (!image.matches?.('img.image-thumb') || tile?.parentElement !== strip) return;
    if (event.type === 'error') {
      pictureUnavailable(tile);
      image.remove();
    } else {
      unavailable.delete(tile);
      dimensions.set(tile, pictureSize(image));
    }
    schedule();
  };
  const observer = new win.ResizeObserver(schedule);
  observer.observe(strip);
  win.addEventListener('resize', schedule);
  strip.addEventListener('load', loaded, true);
  strip.addEventListener('error', loaded, true);
  layouts.set(strip, { schedule, dispose(retiring = false) {
    disposed = true;
    observer.disconnect();
    cancel?.();
    win.removeEventListener('resize', schedule);
    strip.removeEventListener('load', loaded, true);
    strip.removeEventListener('error', loaded, true);
    layouts.delete(strip);
    if (retiring) return;
    delete strip.dataset.wholePictures;
    delete strip.dataset.pictureSmall;
    for (const tile of strip.children) {
      tile.style.removeProperty('--picture-width');
      tile.style.removeProperty('--picture-height');
      tile.style.marginInlineEnd = '';
      tile.removeAttribute('data-picture-loaded');
      paintTallPicture(tile, {});
    }
  } });
  for (const tile of strip.querySelectorAll(':scope > .card-image')) {
    const image = tile.querySelector('img.image-thumb');
    if (image?.complete && image.naturalWidth)
      dimensions.set(tile, pictureSize(image));
  }
  schedule();
}

function pictureUnavailable(tile) {
  dimensions.delete(tile);
  unavailable.add(tile);
  layouts.get(tile.parentElement)?.schedule();
}

function readCardPicture(host, key, read, name) {
  whenNear(host, () => {
    paintThumb(host, key, read, undefined, { later: true, alt: name, cardControl: true,
      onUnavailable: () => { delete host.dataset.coming; pictureUnavailable(host); } });
    const image = host.querySelector(':scope > img.image-thumb');
    // Adoption can retain this image under a new key or replace it outright.
    const complete = () => {
      if (image.parentElement === host || host.dataset.key === key) delete host.dataset.coming;
    };
    image.addEventListener('load', complete, { once: true });
    image.addEventListener('error', complete, { once: true });
  });
}

function paintTallPicture(tile, { height, foldAt }) {
  let toggle = tile.querySelector(':scope > .card-picture-toggle');
  if (!(foldAt < height)) {
    toggle?.remove();
    delete tile.dataset.pictureFolded;
    return;
  }
  tile.style.setProperty('--picture-fold', `${foldAt}px`);
  if (toggle) return;
  toggle = tile.ownerDocument.createElement('button');
  toggle.type = 'button'; toggle.className = 'card-picture-toggle';
  const show = expanded => {
    toggle.setAttribute('aria-expanded', String(expanded));
    toggle.textContent = expanded ? 'Show less ⌃' : 'Show all ⌄';
    tile.toggleAttribute('data-picture-folded', !expanded);
  };
  toggle.onclick = event => {
    event.stopPropagation();
    keepTop(tile, () => show(toggle.getAttribute('aria-expanded') !== 'true'));
  };
  toggle.onkeydown = event => { if (event.key === ' ' || event.key === 'Enter') event.stopPropagation(); };
  show(false);
  tile.append(toggle);
}

// Keep the existing image element for an attachment that survives a repaint.
// The tile is named for screen readers and its image is read through the
// given message only once the tile is drawn near the window.
export function paintCardImages(card, item, read, persisted = true) {
  cardReaders.set(card, read);
  const images = cardImages(item), doc = card.ownerDocument;
  let strip = card.querySelector(':scope > .card-images');
  if (!images.length) { if (strip) dropStrip(strip); return; }
  if (!strip) { strip = doc.createElement('span'); strip.className = 'card-images'; }
  const after = card.querySelector(':scope > .message-preview-cue') ?? card.querySelector(':scope > .message-preview');
  if (after ? after.nextElementSibling !== strip : strip.parentElement !== card) { if (after) after.after(strip); else card.append(strip); }
  const keys = images.map(attachment => `${item.id}:${attachment.id}`);
  const source = persisted && item.topic_id ? { kind: 'message', id: item.id } : null;
  const pictures = messagePictures(images, source, item.topic_id);
  for (const host of [...strip.children]) if (!keys.includes(host.dataset.key)) { forget(host); host.remove(); }
  images.forEach((attachment, index) => {
    const key = keys[index], name = attachment.name || 'Image';
    let host = [...strip.children].find(each => each.dataset.key === key);
    if (!host) {
      host = doc.createElement('span'); host.className = 'card-image'; host.dataset.key = key; host.setAttribute('role', 'group');
      const words = doc.createElement('span'); words.className = 'card-image-name'; words.setAttribute('aria-hidden', 'true');
      host.append(words); host.dataset.coming = '';
      readCardPicture(host, key, () => read(attachment), name);
    }
    const known = sizeOf(attachment) ?? sizeOf(host.cardAttachment);
    host.cardAttachment = { ...structuredClone(attachment), ...known };
    if (source) host.imageWindowSource = { attachment, source_ref: source, topic_id: item.topic_id, pictures };
    else delete host.imageWindowSource;
    if (strip.children[index] !== host) strip.insertBefore(host, strip.children[index] ?? null);
    host.setAttribute('aria-label', `Image: ${name}`);
    host.querySelector('.card-image-name').textContent = name;
  });
}

export function layoutCardPictures(card, item, holdLayout) {
  const strip = card.querySelector(':scope > .card-images');
  if (strip) wholePictures(strip, item.author_kind === 'human' ? holdLayout : null);
}

export function layoutDesignedPictures(figure, holdLayout = paint => paint()) {
  const strip = figure.querySelector(':scope > .card-images');
  if (strip) wholePictures(strip, holdLayout, true);
}

// The folded row shares the card's admitted image reader and viewport queue.
export function paintFoldPicture(row, item, card) {
  const attachment = foldedPictures(item)[0], read = cardReaders.get(card);
  const current = row.querySelector(':scope > .fold-picture');
  const key = attachment && `${item.id}:${attachment.id}`;
  if (current && current.dataset.key === key) return;
  clearFoldPicture(row);
  if (!read || !attachment) return;
  const host = row.ownerDocument.createElement('span');
  host.className = 'fold-picture';
  host.dataset.key = key;
  host.setAttribute('aria-hidden', 'true');
  const words = row.querySelector(':scope > .folded-words, :scope > .fold-words');
  if (words) words.after(host);
  else row.append(host);
  whenNear(host, () => paintThumb(host, key, () => read(attachment), undefined, { later: true, decorative: true }));
}

export function clearFoldPicture(row) {
  const host = row?.querySelector(':scope > .fold-picture');
  if (host) { forget(host); host.remove(); }
}

// A local submission has now been matched to an authorized canonical record.
// Preserve an already displayed identical picture; an unread square switches
// to the canonical message's byte owner. Changed files use ordinary repaint.
export function adoptCardImages(card, item, read) {
  const images = cardImages(item), fields = ['id', 'name', 'content_type', 'size_bytes', 'sha256', 'inline'];
  for (const host of card.querySelector(':scope > .card-images')?.children ?? []) {
    const old = host.cardAttachment, attachment = images.find(each => fields.every(key => each[key] === old?.[key]));
    if (!attachment) continue;
    const key = `${item.id}:${attachment.id}`, image = host.querySelector(':scope > img.image-thumb');
    const known = sizeOf(attachment) ?? sizeOf(old);
    forget(host); host.dataset.key = key; host.cardAttachment = { ...structuredClone(attachment), ...known };
    if (image?.src && !image.hidden) image.dataset.key = key;
    else {
      image?.remove();
      dimensions.delete(host);
      unavailable.delete(host);
      host.removeAttribute('data-picture-loaded');
      host.dataset.coming = '';
      readCardPicture(host, key, () => read(attachment), attachment.name || 'Image');
    }
  }
}

// A topic the reader can no longer read keeps none of its pictures (docs/topic-reading.md): its cards' thumbnails
// go at once, and with their images their bytes (image-pick.mjs lets a picture go when none of its images is in the
// page). A card painted again paints them again.
export function dropCardImages(list, { retiring = false } = {}) {
  for (const strip of list.querySelectorAll('.card-images')) dropStrip(strip, retiring);
  for (const host of list.querySelectorAll('.fold-picture')) {
    forget(host);
    if (!retiring) host.remove();
  }
}

function dropStrip(strip, retiring = false) {
  layouts.get(strip)?.dispose(retiring);
  for (const host of strip.children) forget(host);
  if (!retiring) strip.remove();
}
