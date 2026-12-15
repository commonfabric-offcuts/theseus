// Keep the send order. Grow a row only while every picture can keep its
// aspect ratio, its minimum tile width and its native pixel limit.
export function pictureRows(pictures, { width, height, minimum, gap, tallWidth }) {
  const rows = [];
  let row = [];
  const heightFor = group => Math.min(height,
    (width - gap * (group.length - 1)) / group.reduce((sum, picture) => sum + picture.ratio, 0),
    ...group.map(picture => picture.height));
  const finish = (last = false) => {
    if (!row.length) return;
    let size = heightFor(row);
    const preceding = rows[rows.length - 1]?.[0];
    if (last && row.length === 1 && preceding) {
      const picture = row[0];
      const minimumHeight = Math.min(width, picture.width, minimum) / picture.ratio;
      size = Math.min(size, Math.max(minimumHeight, preceding.foldAt ?? preceding.height));
    }
    rows.push(row.map(({ ratio }) => ({ width: ratio * size, height: size })));
    row = [];
  };
  for (const picture of pictures) {
    const ratio = picture.width / picture.height;
    if (ratio < 1 / 3 || ratio > 2.2 || picture.width < minimum) {
      finish();
      if (ratio < 1 / 3) {
        const shownWidth = Math.min(width, picture.width, tallWidth);
        const shownHeight = shownWidth / ratio;
        rows.push([{ width: shownWidth, height: shownHeight, foldAt: Math.min(height, shownHeight) }]);
      } else {
        row = [{ ...picture, ratio }];
        finish();
      }
      continue;
    }
    const next = [...row, { ...picture, ratio }], nextHeight = heightFor(next);
    if (row.length && next.some(each => each.ratio * nextHeight < minimum)) finish();
    row.push({ ...picture, ratio });
  }
  finish(true);
  return rows;
}
