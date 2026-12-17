import { routeHref } from './topic-navigation.mjs';

let presenter;
const hasModifier = event => event.metaKey || event.ctrlKey || event.shiftKey || event.altKey;

export function imageTabGesture(event) {
  if (event.type === 'auxclick') return event.button === 1;
  if (event.type === 'contextmenu') return event.button === 0 && Boolean(event.ctrlKey);
  return event.type === 'click' && event.button === 0 && Boolean(hasModifier(event));
}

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
