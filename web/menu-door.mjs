// The rail's capture listener runs before its menu owners' click guards.
const selectedMenuPresses = new WeakMap();
export function followsRailMenuPress(row, event) {
  return selectedMenuPresses.get(row)?.(event) ?? false;
}

// Shared doors for rail menus. A hold owns only its subsequent synthetic click;
// moving, scrolling or lifting before the threshold leaves navigation alone.
export function menuDoor(root, locate, open, {
  doc = root.ownerDocument, clock = globalThis, context = true, touchHold = true, clearSecondarySelection = false,
} = {}) {
  let hold = null, timer = null, suppress = null, secondary = null;
  const cancel = () => { if (timer !== null) clock.clearTimeout(timer); timer = null; hold = null; };
  const samePointer = (press, event) => event.pointerId == null || event.pointerId === press.pointerId;
  const followsContext = (row, event) => secondary?.contextMenu && secondary.row === row &&
    samePointer(secondary, event) && event.button === 0 && event.detail > 0 && row.contains(event.target);
  const show = (event, row, at) => {
    event.preventDefault();
    event.stopPropagation();
    cancel();
    if (/^(contextmenu|keydown)$/.test(event.type) && row.getAttribute('aria-selected') === 'true') {
      const request = new doc.defaultView.CustomEvent('dossier-set-menu', { bubbles: true, cancelable: true, detail: { at } });
      if (!row.dispatchEvent(request)) {
        if (secondary?.row === row) selectedMenuPresses.set(row, click => followsContext(row, click));
        return;
      }
    }
    open(row, at);
  };
  if (context) root.addEventListener('contextmenu', event => {
    const row = locate(event.target);
    if (!row) return;
    const press = secondary?.row === row && samePointer(secondary, event) ? secondary : null;
    if (press?.opened) { event.preventDefault(); event.stopPropagation(); return; }
    if (press) press.contextMenu = true;
    const selection = doc.getSelection?.();
    if (selection?.isCollapsed === false) {
      // Safari can select a rail name after the secondary press starts.
      // Preserve a selection the person made before that press.
      if (!press?.clearSelection || Math.hypot(event.clientX - press.x, event.clientY - press.y) > 8) return;
      selection.removeAllRanges();
    }
    if (suppress === row) { event.preventDefault(); event.stopPropagation(); return; }
    if (press) press.opened = true;
    show(event, row, event.clientX || event.clientY ? { x: event.clientX, y: event.clientY } : null);
  });
  root.addEventListener('keydown', event => {
    secondary = null;
    if (!(event.key === 'ContextMenu' || event.key === 'F10' && event.shiftKey) || event.ctrlKey || event.altKey || event.metaKey) return;
    const row = locate(event.target); if (row) show(event, row, null);
  });
  root.addEventListener('pointerdown', event => {
    cancel(); suppress = null; secondary = null;
    if (context && event.pointerType === 'mouse' && (event.button === 2 || event.button === 0 && event.ctrlKey)) {
      const row = locate(event.target);
      if (row) secondary = { row, pointerId: event.pointerId, x: event.clientX, y: event.clientY,
        clearSelection: clearSecondarySelection && doc.getSelection?.()?.isCollapsed === true };
    }
    if (!touchHold || event.pointerType !== 'touch' || event.isPrimary === false) return;
    const row = locate(event.target); if (!row) return;
    hold = { row, x: event.clientX, y: event.clientY };
    timer = clock.setTimeout(() => {
      const pending = hold; cancel();
      if (!pending || pending.row.isConnected === false || doc.getSelection?.()?.isCollapsed === false) return;
      suppress = pending.row; open(pending.row, { x: pending.x, y: pending.y });
    }, 500);
  });
  root.addEventListener('pointermove', event => { if (hold && Math.hypot(event.clientX - hold.x, event.clientY - hold.y) > 8) cancel(); });
  root.addEventListener('pointerup', cancel, true);
  for (const kind of ['pointercancel', 'scroll']) root.addEventListener(kind, () => { cancel(); secondary = null; }, true);
  root.addEventListener('click', event => {
    // WebKit can emit a primary click after the contextmenu from this mouse press.
    const trailing = followsContext(secondary?.row, event);
    if (secondary) selectedMenuPresses.delete(secondary.row);
    secondary = null;
    if (trailing || suppress?.contains(event.target)) {
      event.preventDefault(); event.stopPropagation(); suppress = null;
    }
  }, true);
  return () => { cancel(); suppress = null; secondary = null; };
}
