// A message's images in its card (item 474, docs/topic-reading.md "Images in
// a card"): on the topic page, in the Conversation and in a dossier, each
// supported picture a message carries shows as a thumbnail after its
// words, the right rail's size, in the order it was sent. A press on the card
// outside an image control opens the Reader. A thumbnail expands in the card, and a press on the expanded image
// opens it in a new tab. A message
// with no image draws nothing new.
//
// Each thumbnail reads its bytes through its own message (read), so Theseus
// gives them only to someone who may read that message, and the reads take
// turns with every other image read on the page (image-pick.mjs, paintThumb),
// behind the composer's own and the right rail's. A thumbnail is read only
// once its square is drawn near the window (whenNear): a card shown as one
// row (folded, between others, behind an earlier-messages row) or far from
// the window reads nothing until it is drawn as a card and comes near.
// A thumbnail holds its place, blank, from the moment its square is made: one
// not yet near is marked as coming (data-coming), so the square never draws
// the image's name before its picture is asked for. Once asked for, the hidden
// picture holds it while it loads; one whose read brings nothing (refused, or
// the message no longer readable) shows the image's name.
import { paintThumb } from './image-pick.mjs';
import { isPictureAttachment } from './api.mjs';
import { pictureRows } from './card-picture-layout.mjs';
import { keepTop } from './reveal.mjs';

// How near the window a square is read: half a window above and below, so a
// card scrolled to has its pictures on the way before it shows.
const NEAR = '50% 0px';
// The squares drawn and not yet near, each with the paint that reads it. A
// square with no box (display:none: its card a row, or hidden) never
// intersects, so it waits until it is drawn and near (IntersectionObserver).
const waiting = new Map();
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
const sizeOf = ({ width, height }) => Number.isSafeInteger(width) && width > 0 &&
  Number.isSafeInteger(height) && height > 0 ? { width, height } : null;

function wholePictures(strip, withLayout) {
  const existing = layouts.get(strip);
  if (!withLayout) {
    existing?.dispose();
    return;
  }
  if (existing) { existing.schedule(); return; }
  const win = strip.ownerDocument.defaultView;
  if (!win?.ResizeObserver) return;
  strip.dataset.wholePictures = '';
  let frame = 0, previousWidth = 0, previous = '';
  const schedule = () => { if (!frame) frame = win.requestAnimationFrame(draw); };
  function draw() {
    frame = 0;
    if (!strip.isConnected || !strip.clientWidth) return;
    const width = strip.clientWidth, style = win.getComputedStyle(strip);
    const minimum = parseFloat(style.getPropertyValue('--picture-minimum'));
    const rem = parseFloat(win.getComputedStyle(strip.ownerDocument.documentElement).fontSize);
    const gap = parseFloat(style.columnGap);
    const tiles = [...strip.children];
    const measured = tiles.map(tile => dimensions.get(tile) ?? sizeOf(tile.cardAttachment));
    const key = JSON.stringify([width, win.innerHeight, rem, minimum, gap,
      tiles.map((tile, index) => [tile.dataset.key, measured[index], dimensions.has(tile)])]);
    if (key === previous) return;
    previous = key;
    previousWidth = width;
    if (!measured.some(Boolean)) return;
    const unknown = { width: rem * 4.2, height: rem * 4.2 };
    const rows = pictureRows(measured.map(size => size ?? unknown), {
      width, height: Math.min(.8 * win.innerHeight, 46 * rem), gap, minimum, tallWidth: 26 * rem,
    });
    withLayout(() => {
      let index = 0;
      for (const row of rows) {
        const unused = Math.max(0, width - row.reduce((total, entry) => total + entry.width, 0) - gap * (row.length - 1));
        for (const [i, entry] of row.entries()) {
          const tile = tiles[index++];
          tile.style.setProperty('--picture-width', `${entry.width}px`);
          tile.style.setProperty('--picture-height', `${entry.height}px`);
          tile.style.marginInlineEnd = i === row.length - 1 ? `${Math.max(0, unused - .25)}px` : '';
          tile.toggleAttribute('data-picture-loaded', dimensions.has(tile));
          paintTallPicture(tile, entry);
        }
      }
    });
  }
  const loaded = event => {
    const image = event.target, tile = image.parentElement;
    if (!image.matches?.('img.image-thumb') || tile?.parentElement !== strip) return;
    if (event.type === 'error') image.remove();
    else dimensions.set(tile, { width: image.naturalWidth, height: image.naturalHeight });
    schedule();
  };
  const observer = new win.ResizeObserver(() => { if (strip.clientWidth !== previousWidth) schedule(); });
  observer.observe(strip);
  win.addEventListener('resize', schedule);
  strip.addEventListener('load', loaded, true);
  strip.addEventListener('error', loaded, true);
  layouts.set(strip, { schedule, dispose() {
    observer.disconnect();
    win.cancelAnimationFrame(frame);
    win.removeEventListener('resize', schedule);
    strip.removeEventListener('load', loaded, true);
    strip.removeEventListener('error', loaded, true);
    delete strip.dataset.wholePictures;
    for (const tile of strip.children) {
      tile.style.removeProperty('--picture-width');
      tile.style.removeProperty('--picture-height');
      tile.style.marginInlineEnd = '';
      paintTallPicture(tile, {});
    }
    layouts.delete(strip);
  } });
  schedule();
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

// Puts card's thumbnails in place after its words (and the excerpt's cue): one
// strip, each image a square named for a screen reader and under the pointer
// by its file's name. read(attachment) gives the image's bytes, read through
// the message, once the square is drawn near the window. Painted again (an
// edit, a hold lifted), a thumbnail kept stays the same element and is not
// read again.
export function paintCardImages(card, item, read, persisted = true, withLayout = null) {
  const images = cardImages(item), doc = card.ownerDocument;
  let strip = card.querySelector(':scope > .card-images');
  if (!images.length) { if (strip) dropStrip(strip); return; }
  if (!strip) { strip = doc.createElement('span'); strip.className = 'card-images'; }
  const after = card.querySelector(':scope > .message-preview-cue') ?? card.querySelector(':scope > .message-preview');
  if (after ? after.nextElementSibling !== strip : strip.parentElement !== card) { if (after) after.after(strip); else card.append(strip); }
  const keys = images.map(attachment => `${item.id}:${attachment.id}`);
  for (const host of [...strip.children]) if (!keys.includes(host.dataset.key)) { forget(host); host.remove(); }
  images.forEach((attachment, index) => {
    const key = keys[index], name = attachment.name || 'Image';
    let host = [...strip.children].find(each => each.dataset.key === key);
    if (!host) {
      host = doc.createElement('span'); host.className = 'card-image'; host.dataset.key = key; host.setAttribute('role', 'group');
      host.cardAttachment = structuredClone(attachment);
      const words = doc.createElement('span'); words.className = 'card-image-name'; words.setAttribute('aria-hidden', 'true');
      host.append(words); host.dataset.coming = '';
      whenNear(host, () => { delete host.dataset.coming; paintThumb(host, key, () => read(attachment), undefined, { later: true, alt: name, cardControl: true }); });
    }
    if (persisted && item.topic_id) {
      host.imageWindowSource = { attachment, source_ref: { kind: 'message', id: item.id }, topic_id: item.topic_id };
      const shown = host.querySelector('img');
      if (shown) shown.title = 'Open image';
    }
    if (strip.children[index] !== host) strip.insertBefore(host, strip.children[index] ?? null);
    host.setAttribute('aria-label', `Image: ${name}`); host.title = name;
    host.querySelector('.card-image-name').textContent = name;
  });
  wholePictures(strip, item.author_kind === 'human' && !item.design ? withLayout : null);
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
    forget(host); host.dataset.key = key; host.cardAttachment = structuredClone(attachment);
    if (image?.src && !image.hidden) image.dataset.key = key;
    else {
      image?.remove(); host.dataset.coming = '';
      whenNear(host, () => { delete host.dataset.coming; paintThumb(host, key, () => read(attachment), undefined,
        { later: true, alt: attachment.name || 'Image', cardControl: true }); });
    }
  }
}

// A topic the reader can no longer read keeps none of its pictures (docs/topic-reading.md): its cards' thumbnails
// go at once, and with their images their bytes (image-pick.mjs lets a picture go when none of its images is in the
// page). A card painted again paints them again.
export function dropCardImages(list) {
  for (const strip of list.querySelectorAll('.card-images')) dropStrip(strip);
}

function dropStrip(strip) {
  layouts.get(strip)?.dispose();
  for (const host of strip.children) forget(host);
  strip.remove();
}
