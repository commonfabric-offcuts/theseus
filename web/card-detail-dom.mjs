// Presentation only. Callers still derive current facts and action bindings.
export function detailText(node, words) {
  if (node.textContent !== words) node.textContent = words;
  return node;
}

// Insert byline notices before the time, or before its star group if it ends the metadata.
export function authorTimeAnchor(author) {
  const time = author.querySelector(':scope > .message-time');
  if (time) return time;
  const tail = author.querySelector(':scope > .message-header-tail');
  return tail?.querySelector(':scope > .message-time') ? tail : null;
}

// Element-only rows: leave retained children connected and in place.
export function detailChildren(host, desired) {
  const wanted = new Set(desired);
  for (const child of [...host.children]) if (!wanted.has(child)) child.remove();
  let index = 0;
  for (const child of desired) {
    const next = host.children[index++] ?? null;
    if (child !== next) host.insertBefore(child, next);
  }
}
