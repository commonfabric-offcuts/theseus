export function tearPoint(event, { grabX, grabY }) {
  return { x: event.clientX, y: event.clientY, grabX, grabY };
}

export function outsideTearBounds({ left, right, top, bottom }, { x, y }, margin = 0) {
  return x < left - margin || x > right + margin || y < top - margin || y > bottom + margin;
}

export function moveTearGhost(layer, ghost, { x, y, grabX, grabY }) {
  const bounds = layer.getBoundingClientRect();
  const left = Math.round(x - grabX - bounds.left);
  const top = Math.round(y - grabY - bounds.top);
  ghost.style.transform = `translate3d(${left}px,${top}px,0)`;
}
