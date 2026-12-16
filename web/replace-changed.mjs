// An unchanged refresh leaves the actual controls (and any held press) in place.
export function replaceChanged(host, rows) {
  const shown = [...host.children];
  if (shown.length === rows.length && shown.every((row, index) => row.isEqualNode(rows[index]))) return false;
  host.replaceChildren(...rows);
  return true;
}
