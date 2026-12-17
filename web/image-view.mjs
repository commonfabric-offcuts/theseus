import { pngInfo } from './card-picture-layout.mjs';

// TIFF offsets are relative to the byte-order marker, and must stay inside
// this APP1 segment. Only the primary image's resolution matters.
function exifDpi(tiff) {
  if (tiff.byteLength < 8) return;
  const endian = tiff.getUint16(0);
  if (endian !== 0x4949 && endian !== 0x4d4d) return;
  const little = endian === 0x4949;
  const short = at => tiff.getUint16(at, little);
  const long = at => tiff.getUint32(at, little);
  if (short(2) !== 42) return;
  const directory = long(4);
  if (directory < 8 || directory + 2 > tiff.byteLength) return;
  const end = directory + 2 + short(directory) * 12;
  if (end > tiff.byteLength) return;
  let resolution, unit;
  for (let at = directory + 2; at < end; at += 12) {
    if (long(at + 4) !== 1) continue;
    if (short(at) === 0x128 && short(at + 2) === 3) unit = short(at + 8);
    if (short(at) === 0x11a && short(at + 2) === 5) {
      const offset = long(at + 8);
      if (offset >= 8 && offset + 8 <= tiff.byteLength && long(offset + 4))
        resolution = long(offset) / long(offset + 4);
    }
  }
  if (unit === 2 || unit === 3) return resolution * (unit === 3 ? 2.54 : 1);
}

async function jpegDpi(file) {
  // One segment is at most 64 KiB. Skip over profiles without reading
  // the entire picture and stop at the start of compressed image data.
  const read = async at => new DataView(await file.slice(at, at + 65538).arrayBuffer());
  let bytes = await read(0), start = 0, jfif;
  if (bytes.byteLength < 2 || bytes.getUint16(0) !== 0xffd8) return;
  for (let at = 2; at + 4 <= file.size;) {
    if (at + 4 > start + bytes.byteLength) {
      start = at;
      bytes = await read(at);
    }
    const index = at - start;
    if (bytes.getUint8(index) !== 255) break;
    const marker = bytes.getUint8(index + 1);
    if (marker === 255) { at++; continue; }
    if (marker === 0xda || marker === 0xd9) break;
    const length = bytes.getUint16(index + 2);
    if (length < 2 || at + 2 + length > file.size) break;
    if (marker === 0xe0 || marker === 0xe1) {
      if (index + 2 + length > bytes.byteLength) {
        start = at;
        bytes = await read(at);
      }
      const data = at - start + 4;
      if (marker === 0xe1 && length >= 16 && bytes.getUint32(data) === 0x45786966 && bytes.getUint16(data + 4) === 0) {
        const dpi = exifDpi(new DataView(bytes.buffer, data + 6, length - 8));
        if (dpi) return dpi;
      }
      if (marker === 0xe0 && length >= 16 && bytes.getUint32(data) === 0x4a464946 && !bytes.getUint8(data + 4)) {
        const unit = bytes.getUint8(data + 7);
        if (unit === 1 || unit === 2) jfif = bytes.getUint16(data + 8) * (unit === 2 ? 2.54 : 1);
      }
    }
    at += length + 2;
  }
  return jfif;
}

export async function imageDensity(file) {
  try {
    const png = await pngInfo(file);
    if (png) {
      // pHYs stores whole pixels per metre. Undo that rounding for integer
      // dpi (5669 pixels/metre is a 144 dpi screenshot).
      const { dpi } = png;
      if (!dpi) return 1;
      return (Math.abs(dpi - Math.round(dpi)) <= .0127 ? Math.round(dpi) : dpi) / 72;
    }
    if (file.type && file.type !== 'image/jpeg') return 1;
    const dpi = await jpegDpi(file);
    if (dpi > 0 && Number.isFinite(dpi)) return dpi / 72;
  } catch { /* Missing file metadata does not prevent viewing the picture. */ }
  return 1;
}

const steps = [.25, .33, .5, .67, 1, 1.5, 2, 3, 4];
export function stepZoom(zoom, direction) {
  return (direction > 0 ? steps.find(value => value > zoom) : steps.findLast(value => value < zoom)) ?? zoom;
}

export function zoomKey(event) {
  if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || event.isComposing) return;
  switch (event.key) {
    case '=': case '+': return 'in';
    case '-': case '−': return 'out';
    case '0': return 'fit';
    case '1': return 'screen';
  }
}
