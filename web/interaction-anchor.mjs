import { caretRect } from './notebook-caret.mjs';
import { typingField } from './writing-input.mjs';
import { afterPaint, onLayout, swipeLanding } from './after-paint.mjs';

const CARD = '.message-card, .dossier-cover, .for-you-list-row';
const REST_MS = 500;
const reading = new WeakMap();
const scrollRoom = new WeakMap();

// Pointer events synthesized when the page scrolls keep their coordinates.
// Only a real move restarts the clock or takes the keyboard's selection.
export function watchReadingIntent(doc) {
  if (reading.has(doc) || !doc?.defaultView || !doc.addEventListener) return;
  const state = { pointer: null, settledAt: 0, keyboard: null, revision: 0 };
  reading.set(doc, state);
  const now = () => doc.defaultView.performance?.now() ?? Date.now();
  doc.addEventListener('pointermove', event => {
    if (event.pointerType === 'touch') return;
    if (state.pointer?.x === event.clientX && state.pointer?.y === event.clientY) return;
    state.pointer = { x: event.clientX, y: event.clientY };
    state.settledAt = now() + REST_MS;
    state.keyboard = false;
    state.revision++;
  }, { passive: true, capture: true });
  doc.addEventListener('pointerout', event => {
    if (!event.relatedTarget && state.pointer) {
      state.pointer = null;
      state.revision++;
    }
  }, { passive: true, capture: true });
  doc.addEventListener('pointerdown', event => {
    state.pointer = event.pointerType === 'touch' ? null : { x: event.clientX, y: event.clientY };
    state.settledAt = now() + REST_MS;
    state.keyboard = false;
    state.revision++;
  }, { passive: true, capture: true });
  doc.addEventListener('wheel', () => {
    state.settledAt = now() + REST_MS;
    state.revision++;
  }, { passive: true, capture: true });
  doc.addEventListener('keydown', event => {
    if (event.isComposing || ['Alt', 'Control', 'Meta', 'Shift'].includes(event.key)) return;
    state.keyboard = true;
    state.revision++;
  }, true);
}

export function interactionTarget(scope, { writesHere = node => scope.contains(node), port = scope, lit = null } = {}) {
  const doc = scope?.ownerDocument, win = doc?.defaultView;
  if (!win || !scope.isConnected || scope.hidden) return null;
  const visible = node => {
    if (!node?.getBoundingClientRect) return false;
    const rect = port === doc.scrollingElement ? null : port?.getBoundingClientRect();
    const visual = win.visualViewport, offset = visual?.offsetTop ?? 0;
    const top = Math.max(offset, rect?.top ?? 0);
    const bottom = Math.min(offset + (visual?.height ?? win.innerHeight), rect?.bottom ?? Infinity);
    const bounds = node.getBoundingClientRect();
    return bounds.height > 0 && bounds.top < bottom && bounds.bottom > top;
  };
  const at = doc.activeElement;
  if (typingField(at) && writesHere(at) && visible(at)) return { node: at, writing: true };
  const find = node => {
    const card = (node?.nodeType === 3 ? node.parentElement : node)?.closest?.(CARD);
    return card && scope.contains(card) && visible(card) ? card : null;
  };
  const selection = doc.getSelection?.();
  const selected = selection?.isCollapsed === false ? find(selection.focusNode) : null;
  let card = selected;
  const state = reading.get(doc);
  if (!card && (state?.keyboard ?? at?.matches?.(':focus-visible'))) card = find(at) ?? find(lit);
  if (!card && state?.pointer && !state.keyboard && (win.performance?.now() ?? Date.now()) >= state.settledAt)
    card = find(doc.elementFromPoint?.(state.pointer.x, state.pointer.y));
  return card ? { node: card, writing: false, selection: selected ? selection : null } : null;
}

export function captureInteraction(target) {
  if (!target) return null;
  const { node, writing } = target, doc = node.ownerDocument;
  const intent = reading.get(doc), revision = intent?.revision;
  const { value, selectionStart, selectionEnd, selectionDirection, scrollTop } = node;
  const selection = writing && node.isContentEditable ? doc.getSelection() : target.selection;
  const focus = selection?.focusNode, offset = selection?.focusOffset;
  const span = selection && { anchor: selection.anchorNode, start: selection.anchorOffset };
  // A later image resize can retain this hold. A subsequent reading gesture
  // or an edit owns its own position and must not restore the older line.
  const current = () => intent?.revision === revision && (!selection ||
    selection.focusNode === focus && selection.focusOffset === offset &&
    selection.anchorNode === span.anchor && selection.anchorOffset === span.start) && (!writing || (
    doc.activeElement === node && node.value === value && node.selectionStart === selectionStart &&
    node.selectionEnd === selectionEnd && node.selectionDirection === selectionDirection && node.scrollTop === scrollTop));
  const position = () => {
    const bounds = node.getBoundingClientRect();
    if (writing && node.tagName === 'TEXTAREA' && Number.isInteger(node.selectionEnd))
      return caretRect(node)?.top ?? bounds.top;
    if (selection && node.contains(selection.focusNode)) {
      const range = doc.createRange();
      range.setStart(selection.focusNode, selection.focusOffset);
      range.collapse(true);
      const caret = range.getClientRects()[0];
      if (caret) return caret.top;
      // A selection can end between elements, where a collapsed range has
      // no rectangle. Use the visible selection at that end of the passage.
      if (!selection.isCollapsed && selection.rangeCount) {
        const passage = selection.getRangeAt(0), rects = passage.getClientRects();
        const atStart = selection.focusNode === passage.startContainer && selection.focusOffset === passage.startOffset;
        return rects[atStart ? 0 : rects.length - 1]?.top ?? bounds.top;
      }
    }
    return bounds.top;
  };
  return { node, writing, scrollTop, top: position(), position, current };
}

// A refresh can grow the list above the anchor and remove room below it.
// Keep just enough padding to hold the anchor until the next refresh or scroll.
function makeScrollRoom(port, side, amount, wantedEnd = null, pad = port) {
  const before = pad.style.getPropertyValue(side), priority = pad.style.getPropertyPriority(side);
  const style = port.ownerDocument.defaultView.getComputedStyle(pad);
  const padding = parseFloat(style.getPropertyValue(side)) || 0;
  const set = extra => pad.style.setProperty(side, `${padding + Math.ceil(extra)}px`, priority);
  set(amount);
  if (wantedEnd !== null && port.scrollHeight - port.clientHeight < Math.floor(wantedEnd)) {
    // scrollHeight is at least clientHeight, even when the rows fill only
    // part of the port. Measure with enough room to expose the actual end.
    const probe = amount + port.clientHeight;
    set(probe);
    set(probe + wantedEnd - (port.scrollHeight - port.clientHeight));
  }
  const value = pad.style.getPropertyValue(side);
  const release = () => {
    if (pad.style.getPropertyValue(side) === value) {
      if (before) pad.style.setProperty(side, before, priority);
      else pad.style.removeProperty(side);
    }
    port.removeEventListener('wheel', release);
    port.removeEventListener('touchmove', release);
    port.removeEventListener('scroll', releaseIfMoved);
    scrollRoom.delete(port);
  };
  const room = { release, top: port.scrollTop };
  const releaseIfMoved = () => { if (port.scrollTop !== room.top) release(); };
  scrollRoom.set(port, room);
  port.addEventListener('wheel', release, { passive: true });
  port.addEventListener('touchmove', release, { passive: true });
  port.addEventListener('scroll', releaseIfMoved, { passive: true });
  return room;
}

export function holdInteraction(port, target = interactionTarget(port), endPadding = port) {
  const place = captureInteraction(target);
  if (!place) {
    scrollRoom.get(port)?.release();
    return null;
  }
  return () => restorePortInteraction(port, place, endPadding);
}

function restorePortInteraction(port, place, endPadding = port) {
  scrollRoom.get(port)?.release();
  if (!port.contains(place.node) || !place.node.getClientRects().length) return false;
  const delta = place.position() - place.top;
  if (Math.abs(delta) < 0.5) return true;
  const wanted = port.scrollTop + Math.round(delta);
  const end = Math.max(0, port.scrollHeight - port.clientHeight);
  let room;
  if (wanted < 0) room = makeScrollRoom(port, 'padding-top', -wanted);
  else if (wanted > end) room = makeScrollRoom(port, 'padding-bottom', wanted - end, wanted, endPadding);
  port.scrollTop += Math.round(place.position() - place.top);
  if (room) room.top = port.scrollTop;
  return true;
}

// A fixed-height scroller can change how much fits without changing its own
// box. Track the flow inside it as children arrive, move or leave.
export function observeFlowChildren(flow, sizes) {
  const observed = new Set();
  const refresh = () => {
    for (const child of observed) if (child.parentElement !== flow) {
      sizes.unobserve(child);
      observed.delete(child);
    }
    for (const child of flow.children) if (!observed.has(child)) {
      sizes.observe(child, { box: 'border-box' });
      observed.add(child);
    }
  };
  const changes = new flow.ownerDocument.defaultView.MutationObserver(refresh);
  changes.observe(flow, { childList: true });
  refresh();
  return () => {
    changes.disconnect();
    for (const child of observed) sizes.unobserve(child);
  };
}

// The scroll surface's size observer calls settle after layout. Gestures,
// viewport changes and synchronous paints supply a fresh baseline.
export function trackInteractionLayout(port, {
  target = () => interactionTarget(port), enabled = () => true,
  restore = place => restorePortInteraction(port, place),
} = {}) {
  const doc = port.ownerDocument, win = doc.defaultView, viewport = win.visualViewport;
  const scrollTarget = port === doc.scrollingElement ? win : port;
  const controller = new AbortController(), { signal } = controller;
  let saved = null, cancelGesture = null, restTimer = 0, pointer = null, cancelRebase = null;
  const portTop = () => scrollTarget === win ? 0 : port.getBoundingClientRect().top;
  const viewportSize = () => [viewport?.width, viewport?.height, viewport?.scale, viewport?.offsetTop,
    port.clientWidth].join('/');
  function rebase({ afterFrame = false } = {}) {
    saved = null;
    // The reading timer starts at the gesture. A busy lift can put its
    // 500 ms callback inside the 440 ms move. Rebase on the landed card.
    if (afterFrame || swipeLanding(win)) {
      cancelRebase ??= afterPaint(win, rebase);
      return;
    }
    cancelRebase?.();
    cancelRebase = null;
    if (!enabled()) return;
    const place = captureInteraction(target());
    if (place) saved = { place, top: portTop(), y: port.scrollTop,
      fieldTop: place.writing ? place.node.getBoundingClientRect().top : null,
      end: port.scrollHeight - port.clientHeight, size: viewportSize() };
  }
  function settle() {
    if (!saved || !enabled()) return;
    if (swipeLanding(win)) return rebase({ afterFrame: true });
    let { place } = saved;
    const { y, end, size } = saved, { node } = place;
    if (viewportSize() !== size || !node.isConnected || !node.getClientRects().length) {
      rebase();
      return;
    }
    const scrolled = port.scrollTop, scrollEnd = port.scrollHeight - port.clientHeight;
    const portShift = portTop() - saved.top;
    const fieldTop = place.writing ? node.getBoundingClientRect().top : null;
    // A short-lived layout can clamp the old end, then grow again before
    // ResizeObserver delivers either size. The target moved in the content
    // in that case. A scroll on its own only changes its viewport position.
    const layoutMoved = () => {
      const currentTop = fieldTop ?? place.position(), previousTop = saved.fieldTop ?? place.top;
      return Math.abs(currentTop - previousTop - portShift + scrolled - y) >= 0.5;
    };
    const clamped = scrolled < y && (y > scrollEnd && scrolled === Math.max(0, scrollEnd) ||
      y === Math.max(0, end) && layoutMoved());
    if (!clamped && scrolled !== y) {
      rebase();
      return;
    }
    if (!place.current()) {
      if (!place.writing || doc.activeElement !== node || node.scrollTop !== place.scrollTop) {
        rebase();
        return;
      }
      // Accept the new caret within the same field while keeping the field's
      // place. Content can resize above it in the frame that also edits it.
      place = captureInteraction({ node, writing: true });
      place.top += saved.fieldTop - fieldTop;
      saved.place = place;
    }
    const top = place.top + portShift;
    if (Math.abs(place.position() - top) >= 0.5) restore({ ...place, top });
    saved.y = port.scrollTop;
    saved.end = port.scrollHeight - port.clientHeight;
  }
  const afterGesture = event => {
    const place = saved?.place;
    const editing = place?.writing && doc.activeElement === place.node &&
      (event?.type === 'selectionchange' || event?.type === 'input' ||
        event?.type === 'keydown' && !event.metaKey && !event.ctrlKey && !event.altKey &&
          (event.key.length === 1 || ['Enter', 'Backspace', 'Delete', 'Process', 'Dead'].includes(event.key)));
    if (!editing) saved = null;
    cancelGesture ??= onLayout(win, () => {
      cancelGesture = null;
      if (saved) settle();
      else rebase();
    });
  };
  for (const kind of ['focusin', 'focusout', 'selectionchange', 'click', 'keydown', 'input', 'touchstart', 'touchmove', 'touchend'])
    doc.addEventListener(kind, afterGesture, { signal, capture: true, passive: true });
  const afterPointerGesture = () => {
    afterGesture();
    win.clearTimeout(restTimer);
    restTimer = win.setTimeout(rebase, REST_MS);
  };
  for (const kind of ['pointerdown', 'wheel'])
    doc.addEventListener(kind, afterPointerGesture, { signal, capture: true, passive: true });
  doc.addEventListener('pointermove', event => {
    if (event.pointerType === 'touch' || pointer?.x === event.clientX && pointer?.y === event.clientY) return;
    pointer = { x: event.clientX, y: event.clientY };
    afterPointerGesture();
  }, { signal, capture: true, passive: true });
  scrollTarget.addEventListener('scroll', () => {
    if (swipeLanding(win)) return rebase({ afterFrame: true });
    if (saved?.y !== port.scrollTop) settle();
    if (!saved || saved.y !== port.scrollTop) afterGesture();
  }, { signal, passive: true });
  doc.addEventListener('scroll', event => {
    const node = saved?.place.node;
    if (node && event.target !== port && event.target !== doc &&
        (node.contains(event.target) || event.target.contains?.(node))) afterGesture();
  }, { signal, capture: true, passive: true });
  win.addEventListener('resize', afterGesture, { signal });
  viewport?.addEventListener('resize', afterGesture, { signal });
  return { rebase, settle, stop: () => {
    controller.abort();
    cancelRebase?.();
    cancelGesture?.();
    win.clearTimeout(restTimer);
    saved = null;
  } };
}
