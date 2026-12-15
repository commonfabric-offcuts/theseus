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
