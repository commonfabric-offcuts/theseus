// Keep compact labels and values such as “~1–2 h” intact without
// imposing a minimum width on a whole column. Never measure layout.
export function markTableCells(host) {
  const cells = host.querySelectorAll('.md-cell');
  for (const cell of cells) {
    if (cell.textContent.length <= 12) cell.classList.add('short-cell');
  }
  return cells.length > 0;
}
