import { routeHref } from './topic-navigation.mjs';

let presenter;

export function configureImageWindows(open) { presenter = open; }

export function imageWindowHref({ attachment, source_ref: source }) {
  return routeHref({ kind: 'image', id: attachment.id, message: source.id });
}

export function openImageTab(source, opener) {
  opener.ownerDocument.defaultView.open(imageWindowHref(source), '_blank', 'noopener');
}

export function presentImage(event, opener, source) {
  if (!presenter || source?.source_ref?.kind !== 'message' || !source.source_ref.id || !source.attachment?.id) return false;
  const middle = event.type === 'auxclick' && event.button === 1;
  if (!middle && event.button) return false;
  if (event.shiftKey || event.altKey) {
    if (!opener.closest('a[href]')?.imageWindowSource) {
      event.preventDefault();
      event.stopPropagation();
    }
    return true;
  }
  event.preventDefault();
  event.stopPropagation();
  if (middle || event.metaKey || event.ctrlKey) openImageTab(source, opener);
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
