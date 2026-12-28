// The rail's capture listener runs before its menu owners' click guards.
const selectedMenuPresses = new WeakMap();
export function followsRailMenuPress(row, event) {
  return selectedMenuPresses.get(row)?.(event) ?? false;
}

// A link can be styled user-select: none and still contain a selected range.
// Check the actual boundaries, including partial and multi-range selections.
function intersectsRow(selection, row) {
  for (let i = 0; i < selection.rangeCount; ++i) {
    if (selection.getRangeAt(i).intersectsNode(row)) return true;
  }
  return false;
}

// A range spanning paragraphs includes whole element boxes, even the
// empty space after short lines. Measure only selected text at the target.
function* selectedTextRects(range, target) {
  if (range.startContainer === range.endContainer && range.startContainer.nodeType === 3) {
    yield* range.getClientRects();
    return;
  }
  const doc = target.ownerDocument;
  const walker = doc.createTreeWalker(target, 4 /* SHOW_TEXT */);
  const part = doc.createRange();
  for (let text; (text = walker.nextNode());) {
    if (!range.intersectsNode(text)) continue;
    part.setStart(text, text === range.startContainer ? range.startOffset : 0);
    part.setEnd(text, text === range.endContainer ? range.endOffset : text.length);
    if (!part.collapsed) yield* part.getClientRects();
  }
}

// A wrapped selection can leave the point between two highlighted lines.
function selectedAt(selection, { target, clientX: x, clientY: y }) {
  if (!selection || selection.isCollapsed) return false;
  for (let i = 0; i < selection.rangeCount; ++i) {
    const range = selection.getRangeAt(i);
    if (!range.intersectsNode(target)) continue;
    for (const rect of selectedTextRects(range, target)) {
      if (x >= rect.left && x < rect.right && y >= rect.top && y < rect.bottom) return true;
    }
  }
  return false;
}

// WebKit can select a word between pointerdown and contextmenu. Chrome
// may keep text highlighted elsewhere. Only the original press decides.
export function messageMenuAtPress(root, open) {
  const doc = root.ownerDocument;
  let press;
  const reset = () => { press = null; };
  root.addEventListener('pointerdown', event => {
    reset();
    if (event.pointerType !== 'mouse' || !(event.button === 2 || event.button === 0 && event.ctrlKey)) return;
    press = { target: event.target, id: event.pointerId, x: event.clientX, y: event.clientY,
      selected: selectedAt(doc.getSelection(), event) };
  }, true);
  // Some platforms dispatch contextmenu after pointerup.
  for (const kind of ['keydown', 'pointercancel', 'scroll', 'click', 'auxclick']) root.addEventListener(kind, reset, true);
  return event => {
    const prior = press;
    reset();
    if (!prior || prior.target !== event.target || (event.pointerType && event.pointerType !== 'mouse') ||
        (event.pointerId != null && event.pointerId !== prior.id) ||
        Math.hypot(event.clientX - prior.x, event.clientY - prior.y) > 8) return open(event);
    if (prior.selected || event.defaultPrevented) return;
    open(event, false);
    // Remove a word selected by this press only when the app took the menu.
    const selection = doc.getSelection();
    if (event.defaultPrevented && selectedAt(selection, event)) selection.removeAllRanges();
  };
}

// Shared doors for rail menus. A hold owns only its subsequent synthetic click;
// moving, scrolling or lifting before the threshold leaves navigation alone.
export function menuDoor(root, locate, open, {
  doc = root.ownerDocument, clock = globalThis, context = true, keyboard = true, touchHold = true, clearSecondarySelection = false,
  ignoreOutsideSelection = null, guardSheetRelease = false,
} = {}) {
  let hold = null, timer = null, suppress = null, secondary = null;
  const cancel = () => { if (timer !== null) clock.clearTimeout(timer); timer = null; hold = null; };
  const clearSuppression = () => {
    if (suppress) selectedMenuPresses.delete(suppress.row);
    suppress = null;
  };
  // The rail can use a child link as the menu anchor for a hold on its
  // parent's padding. Touchend and touchcancel keep the original target.
  const heldPress = event => suppress && (event.target === suppress.target || suppress.row.contains(event.target));
  const samePointer = (press, event) => event.pointerId == null || event.pointerId === press.pointerId;
  const followsContext = (row, event) => secondary?.contextMenu && secondary.row === row &&
    samePointer(secondary, event) && event.button === 0 && event.detail > 0 && row.contains(event.target);
  const setMenu = (row, at) => {
    const request = new doc.defaultView.CustomEvent('dossier-set-menu', { bubbles: true, cancelable: true, detail: { at } });
    return !row.dispatchEvent(request);
  };
  const show = (event, row, at) => {
    event.preventDefault();
    event.stopPropagation();
    cancel();
    if (/^(contextmenu|keydown)$/.test(event.type) && row.getAttribute('aria-selected') === 'true') {
      if (secondary?.row === row) selectedMenuPresses.set(row, click => followsContext(row, click));
      if (setMenu(row, at)) return;
    }
    open(row, at);
  };
  if (context) root.addEventListener('contextmenu', event => {
    const row = locate(event.target);
    if (!row) return;
    const press = secondary?.row === row && samePointer(secondary, event) ? secondary : null;
    if (press?.opened) { event.preventDefault(); event.stopPropagation(); return; }
    if (press) press.contextMenu = true;
    // WebKit can replace the Feed selection with the link during this press.
    // Respect text already selected in the row, even if it has since collapsed.
    if (press?.rowOnly && !press.clearSelection) return;
    const selection = doc.getSelection?.();
    if (selection?.isCollapsed === false) {
      if (!press?.clearSelection || Math.hypot(event.clientX - press.x, event.clientY - press.y) > 8) return;
      if (!press.rowOnly || intersectsRow(selection, row)) selection.removeAllRanges();
    }
    if (suppress?.row === row) { event.preventDefault(); event.stopPropagation(); return; }
    if (press) press.opened = true;
    show(event, row, event.clientX || event.clientY ? { x: event.clientX, y: event.clientY } : null);
  });
  if (keyboard) root.addEventListener('keydown', event => {
    secondary = null;
    if (!(event.key === 'ContextMenu' || event.key === 'F10' && event.shiftKey) || event.ctrlKey || event.altKey || event.metaKey) return;
    const row = locate(event.target); if (row) show(event, row, null);
  });
  root.addEventListener('pointerdown', event => {
    cancel();
    clearSuppression();
    secondary = null;
    if (context && event.pointerType === 'mouse' && (event.button === 2 || event.button === 0 && event.ctrlKey)) {
      const row = locate(event.target);
      if (row) {
        const selection = clearSecondarySelection && doc.getSelection?.();
        const rowOnly = selection && ignoreOutsideSelection?.(row);
        const clearSelection = selection?.isCollapsed === true || (rowOnly && !intersectsRow(selection, row));
        secondary = { row, pointerId: event.pointerId, x: event.clientX, y: event.clientY, rowOnly, clearSelection };
      }
    }
    if (event.pointerType !== 'touch' || event.isPrimary === false ||
        !(typeof touchHold === 'function' ? touchHold(event) : touchHold)) return;
    const row = locate(event.target); if (!row) return;
    hold = { row, target: event.target, x: event.clientX, y: event.clientY };
    timer = clock.setTimeout(() => {
      const pending = hold; cancel();
      if (!pending || pending.row.isConnected === false || doc.getSelection?.()?.isCollapsed === false) return;
      suppress = pending;
      const row = pending.row, at = { x: pending.x, y: pending.y };
      selectedMenuPresses.set(row, heldPress);
      if ((context || keyboard) && row.getAttribute('aria-selected') === 'true' &&
          doc.defaultView.matchMedia?.('(max-width: 760px)').matches && setMenu(row, at)) return;
      open(row, at);
    }, 500);
  });
  root.addEventListener('pointermove', event => { if (hold && Math.hypot(event.clientX - hold.x, event.clientY - hold.y) > 8) cancel(); });
  root.addEventListener('pointerup', cancel, true);
  // A sheet can now cover the original finger position. Cancel the held
  // touch's compatibility click before it can land on a newly shown action
  // outside the root. Ordinary taps and scrolls have no suppressed row.
  if (guardSheetRelease) {
    const finishHold = event => {
      if (!heldPress(event)) return;
      if (event.type === 'touchend') event.preventDefault();
      // No compatibility click will follow to clear this guard. The next
      // activation may come from a keyboard without another pointerdown.
      clearSuppression();
    };
    root.addEventListener('touchend', finishHold, { capture: true, passive: false });
    root.addEventListener('touchcancel', finishHold, true);
  }
  for (const kind of ['pointercancel', 'scroll']) root.addEventListener(kind, () => { cancel(); secondary = null; }, true);
  root.addEventListener('mousedown', event => {
    // The compatibility mouse press after a hold must leave focus in the menu.
    if (heldPress(event)) event.preventDefault();
  }, true);
  root.addEventListener('click', event => {
    // WebKit can emit a primary click after the contextmenu from this mouse press.
    const trailing = followsContext(secondary?.row, event);
    if (secondary) selectedMenuPresses.delete(secondary.row);
    secondary = null;
    if (trailing || heldPress(event)) {
      clearSuppression();
      event.preventDefault(); event.stopPropagation();
    }
  }, true);
  return () => {
    cancel();
    clearSuppression();
    secondary = null;
  };
}
