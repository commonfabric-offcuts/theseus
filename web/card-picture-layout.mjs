// A Retina PNG can put its original screen density in pHYs, in pixels per
// metre. Only known screen densities change the logical size.
const screenScales = new Map([[144, 2], [192, 2], [216, 3]]);
const PNG_PREFIX_BYTES = 64 * 1024;
async function pngMetadata(file, bytes) {
  let start = 0;
  let dpi, exif = false, animated = false;
  for (let at = 33; at + 12 <= file.size;) {
    // Ancillary chunks can precede pHYs. Skip their contents, reading the
    // next header when the chunk runs past this window.
    if (at - start + 21 > bytes.byteLength) {
      start = at;
      bytes = new DataView(await file.slice(at, at + PNG_PREFIX_BYTES).arrayBuffer());
    }
    const offset = at - start;
    const length = bytes.getUint32(offset);
    const kind = bytes.getUint32(offset + 4);
    const next = at + 12 + length;
    if (next > file.size || kind === 0x49444154 || kind === 0x49454e44) break;
    if (kind === 0x70485973 && dpi === undefined) { // pHYs
      dpi = 0;
      if (length === 9 && bytes.getUint8(offset + 16) === 1) {
        const across = bytes.getUint32(offset + 8);
        if (across === bytes.getUint32(offset + 12)) dpi = across * .0254;
      }
    }
    if (kind === 0x65584966) exif = true; // eXIf
    if (kind === 0x6163544c) animated = true; // acTL, before the first IDAT
    at = next;
  }
  return { dpi, exif, ...(animated ? { animated } : {}) };
}

export async function pngInfo(file) {
  if (file.type && file.type !== 'image/png' && file.type !== 'image/apng') return null;
  try {
    const bytes = new DataView(await file.slice(0, PNG_PREFIX_BYTES).arrayBuffer());
    if (bytes.byteLength < 33 || bytes.getUint32(0) !== 0x89504e47 || bytes.getUint32(4) !== 0x0d0a1a0a ||
        bytes.getUint32(8) !== 13 || bytes.getUint32(12) !== 0x49484452) return null;
    const width = bytes.getUint32(16), height = bytes.getUint32(20);
    return width && height ? { width, height, ...await pngMetadata(file, bytes) } : null;
  } catch { return null; }
}

// Thumbnails recognize just the known screen scales. A standalone image
// can instead use the physical resolution directly.
export async function pngPicture(file) {
  const info = await pngInfo(file);
  if (!info) return null;
  const { width, height, dpi, exif, animated } = info;
  return { width, height, scale: screenScales.get(Math.round(dpi)) ?? 1, exif, ...(animated ? { animated } : {}) };
}

export const shownSize = (width, height, scale = 1) => ({
  width: Math.max(1, Math.round(width / scale)), height: Math.max(1, Math.round(height / scale)),
});

// Size the painted picture, not just its element. Cover can crop an axis,
// while contain can leave room beside it. Round up to keep device-pixel detail.
export function displayPictureSize(picture, box, scale = 1, fit = 'fill') {
  if (!(box.width > 0 && box.height > 0)) return null;
  const width = box.width * scale, height = box.height * scale;
  const across = width / picture.width, down = height / picture.height;
  const factor = fit === 'none' ? 1 : fit === 'contain' || fit === 'scale-down'
    ? Math.min(across, down) : Math.max(across, down);
  if (factor >= 1) return picture;
  return {
    width: Math.ceil(factor === across ? width : picture.width * factor),
    height: Math.ceil(factor === down ? height : picture.height * factor),
  };
}

// Keep the send order. Grow a row only while every picture can keep its
// aspect ratio, its minimum tile width and its native pixel limit. Photos
// group at thumbnail sizes. Portrait screenshots share only at readable widths.
export function pictureRows(pictures, { width, height, minimum, upright, gap, tallWidth }) {
  const least = picture => picture.photo ? minimum : upright;
  const rows = [];
  let row = [], previousRowHeight = null;
  const heightFor = group => Math.min(height,
    (width - gap * (group.length - 1)) / group.reduce((sum, picture) => sum + picture.ratio, 0),
    ...group.map(picture => picture.height));
  const finish = (last = false) => {
    if (!row.length) return;
    let size = heightFor(row);
    if (last && row.length === 1 && previousRowHeight !== null) {
      const picture = row[0];
      const minimumHeight = Math.min(width, picture.width, least(picture)) / picture.ratio;
      size = Math.min(size, Math.max(minimumHeight, previousRowHeight));
    }
    rows.push(row.map(({ ratio }) => ({ width: ratio * size, height: size })));
    previousRowHeight = row.length > 1 ? size : null;
    row = [];
  };
  for (const picture of pictures) {
    const ratio = picture.width / picture.height;
    if (ratio < 1 / 3 || ratio > 2.2 || (!picture.photo && ratio >= 1) || picture.width < least(picture)) {
      finish();
      if (ratio < 1 / 3) {
        const shownWidth = Math.min(width, picture.width, tallWidth);
        const shownHeight = shownWidth / ratio;
        rows.push([{ width: shownWidth, height: shownHeight, foldAt: Math.min(height, shownHeight) }]);
      } else {
        const size = heightFor([{ ...picture, ratio }]);
        rows.push([{ width: ratio * size, height: size }]);
      }
      // Icons, tall previews and panoramas size independently of photo rows.
      previousRowHeight = null;
      continue;
    }
    const next = [...row, { ...picture, ratio }], nextHeight = heightFor(next);
    if (row.length && next.some(each => each.ratio * nextHeight < least(each))) finish();
    row.push({ ...picture, ratio });
  }
  finish(true);
  return rows;
}
